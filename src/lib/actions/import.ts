"use server";

import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { clinics, patients, services, users } from "@/db/schema";
import { requireUser, assertCap } from "@/lib/guard";
import { hashPassword } from "@/lib/auth";
import { seatCheck, underSeatCap } from "@/lib/entitlements";
import { logAudit } from "@/lib/audit";
import { importSpec, type ImportType } from "@/lib/import-spec";
import { defaultIntakeStageKey } from "@/lib/pipelines-server";
import { isValidCPF } from "@/lib/client-validators";
import { parseAmountCents } from "@/lib/format";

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

// Papéis de gestão, como em services.ts: o cadastro manual de serviço exige
// gestão (requireManagement), então a importação de serviços precisa do mesmo.
const MANAGEMENT = new Set(["owner", "admin", "manager"]);

function cell(row: string[], mapping: Record<string, number>, key: string): string {
  const idx = mapping[key];
  if (idx == null || idx < 0 || idx >= row.length) return "";
  return (row[idx] ?? "").trim();
}

const digits = (s: string) => s.replace(/\D+/g, "");

// Normaliza data em "YYYY-MM-DD" a partir de ISO ou "DD/MM/AAAA"; vazio se inválida.
function normDate(raw: string): string | null {
  if (!raw) return null;
  let y: number, mo: number, d: number;
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  const br = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(raw);
  if (iso) { y = +iso[1]; mo = +iso[2]; d = +iso[3]; }
  else if (br) { y = +br[3]; mo = +br[2]; d = +br[1]; }
  else return null;
  // O shape bate, mas a data pode não existir (31/02, 30/02, 29/02 em ano não
  // bissexto, mês 13). birth_date é uma coluna `date` do Postgres: uma data
  // impossível estoura o insert e cai no catch genérico ("Falha ao gravar a
  // linha."), confuso numa importação em massa. Valida o calendário com um
  // round-trip em UTC (sem rollover de fuso) e devolve null — aí o guard existente
  // no laço (birthRaw && !birth) marca a linha com "Data de nascimento inválida".
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${y}-${pad(mo)}-${pad(d)}`;
}

export async function runImport(input: ImportInput): Promise<ImportResult> {
  const user = await requireUser();
  await assertCap(user, "settings.view");

  const spec = importSpec(input.type);
  if (!spec) return { ok: false, error: "Tipo de importação inválido." };
  const type = spec.type;

  // A importação roda nas telas de Administração (settings.view acima), mas gravar
  // em massa não pode conceder MAIS do que o cadastro manual de cada tipo: exige
  // também a MESMA autorização de domínio que a tela manual exige. Sem isto, um
  // papel custom só com "Administração" (settings.view, sem patients.view nem
  // agenda.view/gestão) criaria pacientes e serviços por CSV sem ter a permissão
  // do módulo — uma escalada de privilégio por importação. Tightening puro: dono
  // e admin têm tudo; só restringe papéis custom mal configurados.
  if (type === "patients") {
    await assertCap(user, "patients.view"); // paridade com createPatient
  } else if (type === "services") {
    await assertCap(user, "agenda.view"); // paridade com addService (cap + gestão)
    if (!MANAGEMENT.has(user.role)) throw new Error("Acesso negado para esta ação.");
  }
  // "professionals": createUser exige settings.view, já garantido pelo gate acima.

  const rows = Array.isArray(input.rows) ? input.rows : [];
  if (rows.length === 0) return { ok: false, error: "Nenhuma linha para importar." };
  if (rows.length > MAX_ROWS) return { ok: false, error: `Limite de ${MAX_ROWS} linhas por importação.` };

  // Toda gravação é presa à empresa da sessão (nunca a um companyId do cliente).
  const companyId = user.companyId;
  // Clínica-alvo: paridade com createPatient (patients.ts) — um usuário preso a uma
  // clínica (user.clinicId) importa PARA a clínica dele, não para a mais antiga da
  // empresa. Sem isto, um gerente de clínica com Administração+Pacientes gravava os
  // contatos importados na clínica errada (a mais antiga), onde o próprio
  // tenantFilter depois os esconderia da lista dele — some do importador e polui
  // outra clínica. Dono/admin (sem clinicId) seguem no padrão da empresa.
  const clinicRow = await db
    .select({ id: clinics.id })
    .from(clinics)
    .where(eq(clinics.companyId, companyId))
    .orderBy(asc(clinics.createdAt))
    .limit(1);
  const clinicId = user.clinicId ?? clinicRow[0]?.id ?? null;

  const skipped: RowIssue[] = [];
  const failed: RowIssue[] = [];
  let imported = 0;

  if (type === "patients") {
    if (!clinicId) return { ok: false, error: "Cadastre uma clínica antes de importar pacientes." };
    // Índice de deduplicação da empresa (telefone, e-mail e nome normalizados).
    const existing = await db
      .select({ name: patients.name, phone: patients.phone, email: patients.email, document: patients.document })
      .from(patients)
      .where(eq(patients.companyId, companyId));
    const seenPhone = new Set(existing.map((e) => digits(e.phone ?? "")).filter(Boolean));
    const seenEmail = new Set(existing.map((e) => (e.email ?? "").toLowerCase()).filter(Boolean));
    const seenDoc = new Set(existing.map((e) => digits(e.document ?? "")).filter(Boolean));
    const seenName = new Set(existing.map((e) => e.name.trim().toLowerCase()));

    // Etapa de entrada REAL do funil padrão, resolvida UMA vez (não por linha): os
    // contatos importados nascem na primeira etapa aberta ativa, não na chave fixa
    // "lead". Se o dono arquivou a etapa "lead", importar com "lead" cru deixaria
    // cada contato numa etapa arquivada, órfão do quadro — mesmo furo que o cadastro
    // manual (createPatient) e resolvido do mesmo jeito.
    const intakeStage = await defaultIntakeStageKey(companyId);

    for (let i = 0; i < rows.length; i++) {
      const line = i + 2; // +1 cabeçalho, +1 base-1
      const name = cell(rows[i], input.mapping, "name");
      if (!name) { failed.push({ line, reason: "Nome em branco." }); continue; }
      const phone = digits(cell(rows[i], input.mapping, "phone"));
      const email = cell(rows[i], input.mapping, "email").toLowerCase();
      // Paridade com o cadastro manual (patients.ts detailsSchema valida o e-mail
      // com z.string().email()): a importação não pode gravar um e-mail malformado
      // que a tela recusaria — ele sujaria o índice de deduplicação e nunca casaria
      // no canal de e-mail (matchPatientByEmail). Mesmo critério da importação de
      // profissionais. E-mail é opcional; só valida quando preenchido.
      if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { failed.push({ line, reason: `E-mail inválido: "${email}".` }); continue; }
      const birthRaw = cell(rows[i], input.mapping, "birthDate");
      const birth = normDate(birthRaw);
      if (birthRaw && !birth) { failed.push({ line, reason: `Data de nascimento inválida: "${birthRaw}".` }); continue; }
      // Paridade com o cadastro manual (patients.ts detailsSchema): o CPF é
      // validado por checksum lá, então a importação em massa não pode gravar um
      // CPF inválido que a tela recusaria (quebraria TISS/NFS-e a jusante).
      const docRaw = cell(rows[i], input.mapping, "document");
      const document = digits(docRaw);
      if (document && !isValidCPF(document)) { failed.push({ line, reason: `CPF inválido: "${docRaw}".` }); continue; }

      // Dedupe: CPF (identidade forte), depois telefone, e-mail e, por fim, nome
      // (quando não há nenhum contato). O CPF é único por pessoa, então dois
      // cadastros com o mesmo CPF e telefones diferentes (ou em branco) são a mesma
      // pessoa — importá-los como pacientes distintos racharia o histórico clínico,
      // exatamente o que o dedupe existe para evitar.
      if (document && seenDoc.has(document)) { skipped.push({ line, reason: `Já existe contato com o CPF ${docRaw}.` }); continue; }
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
          document: document || null,
          birthDate: birth,
          notes: cell(rows[i], input.mapping, "notes") || null,
          stage: intakeStage,
          source: "importação",
        });
        imported++;
        if (phone) seenPhone.add(phone);
        if (email) seenEmail.add(email);
        if (document) seenDoc.add(document);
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
      const priceRaw = cell(rows[i], input.mapping, "price");
      const dur = durRaw ? Number(digits(durRaw)) : 30;
      // Preço pelo parser ÚNICO (parseAmountCents), igual ao cadastro manual
      // (services.ts) e ao livro-caixa (books.ts). O parser ad-hoc anterior removia
      // TODO ponto como se fosse milhar, então "120.50" (decimal em ponto, comum em
      // export de planilha) virava 12050 -> R$ 12.050,00 (100x), divergindo da tela
      // manual que aceita o mesmo CSV. Vazio = serviço grátis (0).
      const priceCents = priceRaw ? parseAmountCents(priceRaw) : 0;
      // Faixa de duração em paridade com o cadastro manual (services.ts baseSchema:
      // min 5, max 600). Antes o teto aqui era 480: um serviço de 481–600 min que a
      // tela manual aceita era recusado na importação com "Duração inválida", furando
      // a paridade que este módulo mantém de propósito (CPF/email/preço acima).
      if (!Number.isFinite(dur) || dur < 5 || dur > 600) { failed.push({ line, reason: `Duração inválida: "${durRaw}".` }); continue; }
      if (!Number.isFinite(priceCents) || priceCents < 0) { failed.push({ line, reason: `Preço inválido: "${priceRaw}".` }); continue; }

      try {
        await db.insert(services).values({
          companyId,
          name,
          durationMin: Math.round(dur),
          priceCents,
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

    // Limite de assentos do plano (Fase 7 §6.2): a criação avulsa (roles.ts
    // createUser) já barra acima do teto; a importação em massa precisa do mesmo
    // limite, senão subir um CSV burla o plano. Importa até preencher as vagas
    // restantes e bloqueia o excedente com um motivo claro.
    const seat = await seatCheck(companyId);
    const seatLimit = seat.limit;
    let seatBlocked = 0;

    for (let i = 0; i < rows.length; i++) {
      const line = i + 2;
      const name = cell(rows[i], input.mapping, "name");
      const email = cell(rows[i], input.mapping, "email").toLowerCase();
      if (!name) { failed.push({ line, reason: "Nome em branco." }); continue; }
      if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { failed.push({ line, reason: "E-mail inválido ou em branco." }); continue; }
      if (seen.has(email)) { skipped.push({ line, reason: `Já existe conta com o e-mail ${email}.` }); continue; }

      try {
        // Consome o assento sob a MESMA trava+recontagem do cadastro avulso (roles.ts
        // createUser) e do onboarding (underSeatCap, INC661). Antes a importação lia o
        // teto UMA vez (seatCheck) e contava localmente (seatsUsed++), SEM a trava: duas
        // importações simultâneas — ou uma importação concorrente com um cadastro avulso
        // ou com o onboarding — furavam o teto do plano, pois cada caminho só enxergava
        // os próprios inserts. Agora cada inserção reconta os ativos sob o advisory lock
        // por empresa e barra o excedente; o recount cobre inclusive as linhas já
        // importadas neste mesmo arquivo (cada consume comita antes do próximo recount).
        // A senha provisória só é gerada DENTRO do consume (quando há vaga), então uma
        // linha barrada não paga o custo do hash.
        const over = await underSeatCap(companyId, seatLimit, async (tx) => {
          const tempHash = await hashPassword(`Temp-${Math.random().toString(36).slice(2)}-${Date.now()}`);
          await tx.insert(users).values({
            companyId,
            clinicId,
            name,
            email,
            passwordHash: tempHash,
            role: "doctor",
            specialty: cell(rows[i], input.mapping, "specialty") || null,
          });
        });
        if (over) {
          seatBlocked++;
          failed.push({ line, reason: `Limite de ${seatLimit} usuário(s) do plano atingido. Faça upgrade ou desative alguém para importar o restante.` });
          continue;
        }
        imported++;
        seen.add(email);
      } catch {
        failed.push({ line, reason: `Falha ao gravar (e-mail ${email} pode já existir).` });
      }
    }

    if (seatBlocked > 0) {
      await logAudit(user, {
        action: "plan.seat_blocked",
        targetType: "subscription",
        targetLabel: "usuarios",
        detail: `Importação de profissionais barrou ${seatBlocked} acima do limite de ${seatLimit} usuário(s) do plano.`,
      });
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
