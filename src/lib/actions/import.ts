"use server";

import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { clinics, patients, services, users } from "@/db/schema";
import { requireUser, assertCap } from "@/lib/guard";
import { hashPassword } from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { importSpec, type ImportType } from "@/lib/import-spec";

export type RowIssue = { line: number; reason: string };
export type ImportResult = {
  ok: boolean;
  error?: string;
  type?: ImportType;
  total?: number;
  imported?: number;
  skipped?: RowIssue[];
  failed?: RowIssue[];
};

export type ImportInput = { type: string; mapping: Record<string, number>; rows: string[][] };

const MAX_ROWS = 5000;

function cell(row: string[], mapping: Record<string, number>, key: string): string {
  const idx = mapping[key];
  if (idx == null || idx < 0 || idx >= row.length) return "";
  return (row[idx] ?? "").trim();
}

const digits = (s: string) => s.replace(/\D+/g, "");

// Normaliza data em "YYYY-MM-DD" a partir de ISO ou "DD/MM/AAAA"; vazio se inválida.
function normDate(raw: string): string | null {
  if (!raw) return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (iso) return raw;
  const br = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(raw);
  if (br) return `${br[3]}-${br[2]}-${br[1]}`;
  return null;
}

export async function runImport(input: ImportInput): Promise<ImportResult> {
  const user = await requireUser();
  await assertCap(user, "settings.view");

  const spec = importSpec(input.type);
  if (!spec) return { ok: false, error: "Tipo de importação inválido." };
  const type = spec.type;

  const rows = Array.isArray(input.rows) ? input.rows : [];
  if (rows.length === 0) return { ok: false, error: "Nenhuma linha para importar." };
  if (rows.length > MAX_ROWS) return { ok: false, error: `Limite de ${MAX_ROWS} linhas por importação.` };

  // Toda gravação é presa à empresa da sessão (nunca a um companyId do cliente).
  const companyId = user.companyId;
  const clinicRow = await db
    .select({ id: clinics.id })
    .from(clinics)
    .where(eq(clinics.companyId, companyId))
    .orderBy(asc(clinics.createdAt))
    .limit(1);
  const clinicId = clinicRow[0]?.id ?? null;

  const skipped: RowIssue[] = [];
  const failed: RowIssue[] = [];
  let imported = 0;

  if (type === "patients") {
    if (!clinicId) return { ok: false, error: "Cadastre uma clínica antes de importar pacientes." };
    // Índice de deduplicação da empresa (telefone, e-mail e nome normalizados).
    const existing = await db
      .select({ name: patients.name, phone: patients.phone, email: patients.email })
      .from(patients)
      .where(eq(patients.companyId, companyId));
    const seenPhone = new Set(existing.map((e) => digits(e.phone ?? "")).filter(Boolean));
    const seenEmail = new Set(existing.map((e) => (e.email ?? "").toLowerCase()).filter(Boolean));
    const seenName = new Set(existing.map((e) => e.name.trim().toLowerCase()));

    for (let i = 0; i < rows.length; i++) {
      const line = i + 2; // +1 cabeçalho, +1 base-1
      const name = cell(rows[i], input.mapping, "name");
      if (!name) { failed.push({ line, reason: "Nome em branco." }); continue; }
      const phone = digits(cell(rows[i], input.mapping, "phone"));
      const email = cell(rows[i], input.mapping, "email").toLowerCase();
      const birthRaw = cell(rows[i], input.mapping, "birthDate");
      const birth = normDate(birthRaw);
      if (birthRaw && !birth) { failed.push({ line, reason: `Data de nascimento inválida: "${birthRaw}".` }); continue; }

      // Dedupe: telefone, depois e-mail, depois nome (quando não há contato).
      if (phone && seenPhone.has(phone)) { skipped.push({ line, reason: `Já existe contato com o telefone ${phone}.` }); continue; }
      if (email && seenEmail.has(email)) { skipped.push({ line, reason: `Já existe contato com o e-mail ${email}.` }); continue; }
      if (!phone && !email && seenName.has(name.toLowerCase())) { skipped.push({ line, reason: `Já existe contato chamado "${name}".` }); continue; }

      try {
        await db.insert(patients).values({
          companyId,
          clinicId,
          name,
          phone: phone || null,
          email: email || null,
          document: digits(cell(rows[i], input.mapping, "document")) || null,
          birthDate: birth,
          notes: cell(rows[i], input.mapping, "notes") || null,
          stage: "lead",
          source: "importação",
        });
        imported++;
        if (phone) seenPhone.add(phone);
        if (email) seenEmail.add(email);
        seenName.add(name.toLowerCase());
      } catch {
        failed.push({ line, reason: "Falha ao gravar a linha." });
      }
    }
  } else if (type === "services") {
    const existing = await db
      .select({ name: services.name })
      .from(services)
      .where(eq(services.companyId, companyId));
    const seen = new Set(existing.map((e) => e.name.trim().toLowerCase()));

    for (let i = 0; i < rows.length; i++) {
      const line = i + 2;
      const name = cell(rows[i], input.mapping, "name");
      if (!name) { failed.push({ line, reason: "Nome do serviço em branco." }); continue; }
      if (seen.has(name.toLowerCase())) { skipped.push({ line, reason: `Já existe o serviço "${name}".` }); continue; }

      const durRaw = cell(rows[i], input.mapping, "durationMin");
      const priceRaw = cell(rows[i], input.mapping, "price").replace(/[R$\s.]/g, "").replace(",", ".");
      const dur = durRaw ? Number(digits(durRaw)) : 30;
      const price = priceRaw ? Number(priceRaw) : 0;
      if (!Number.isFinite(dur) || dur < 5 || dur > 480) { failed.push({ line, reason: `Duração inválida: "${durRaw}".` }); continue; }
      if (!Number.isFinite(price) || price < 0) { failed.push({ line, reason: `Preço inválido.` }); continue; }

      try {
        await db.insert(services).values({
          companyId,
          name,
          durationMin: Math.round(dur),
          priceCents: Math.round(price * 100),
        });
        imported++;
        seen.add(name.toLowerCase());
      } catch {
        failed.push({ line, reason: "Falha ao gravar a linha." });
      }
    }
  } else if (type === "professionals") {
    if (!clinicId) return { ok: false, error: "Cadastre uma clínica antes de importar profissionais." };
    // E-mail é único global; dedupe contra todos os usuários cujo e-mail já existe.
    const emailsInFile = rows
      .map((r) => cell(r, input.mapping, "email").toLowerCase())
      .filter(Boolean);
    const existing = emailsInFile.length
      ? await db.select({ email: users.email }).from(users).where(inArray(users.email, emailsInFile))
      : [];
    const seen = new Set(existing.map((e) => e.email.toLowerCase()));

    for (let i = 0; i < rows.length; i++) {
      const line = i + 2;
      const name = cell(rows[i], input.mapping, "name");
      const email = cell(rows[i], input.mapping, "email").toLowerCase();
      if (!name) { failed.push({ line, reason: "Nome em branco." }); continue; }
      if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { failed.push({ line, reason: "E-mail inválido ou em branco." }); continue; }
      if (seen.has(email)) { skipped.push({ line, reason: `Já existe conta com o e-mail ${email}.` }); continue; }

      try {
        // Senha provisória aleatória; o profissional a redefine no primeiro acesso.
        const tempHash = await hashPassword(`Temp-${Math.random().toString(36).slice(2)}-${Date.now()}`);
        await db.insert(users).values({
          companyId,
          clinicId,
          name,
          email,
          passwordHash: tempHash,
          role: "doctor",
          specialty: cell(rows[i], input.mapping, "specialty") || null,
        });
        imported++;
        seen.add(email);
      } catch {
        failed.push({ line, reason: `Falha ao gravar (e-mail ${email} pode já existir).` });
      }
    }
  }

  await logAudit(user, {
    action: "data.import",
    targetType: "import",
    targetLabel: spec.label,
    detail: `Importou ${spec.label}: ${imported} adicionados, ${skipped.length} ignorados (duplicados), ${failed.length} com erro.`,
  });

  return { ok: true, type, total: rows.length, imported, skipped, failed };
}
