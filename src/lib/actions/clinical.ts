"use server";

import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { problems, medications, patients } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { logContactEvent } from "@/lib/contact-events";
import type { CurrentUser } from "@/lib/auth";

export type ClinicalState = { error?: string; ok?: boolean } | undefined;

// onset_date/started_on são colunas `date` do Postgres, que REJEITA uma data
// impossível ('2026-02-30'::date estoura). Os schemas tratavam a data como string
// livre, então um valor malformado/impossível (submit forjado, formato BR, navegador
// fora do padrão) derrubava o insert com 500 em vez de um erro amigável. Valida o
// calendário por round-trip em UTC (mesmo critério de import normDate / custom-fields).
function isCalendarDate(v: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const y = +m[1], mo = +m[2], d = +m[3];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}
const optionalCalendarDate = z
  .string()
  .trim()
  .optional()
  .refine((v) => v == null || v === "" || isCalendarDate(v), { message: "Data inválida. Use o formato AAAA-MM-DD." });

// Autoria clínica é só do médico (spec 8.1/8.2: "doctor only to create"; nem o
// dono escreve no prontuário). Visualização é mais ampla e é tratada na página.
async function requireClinicalAuthor(): Promise<CurrentUser> {
  const user = await requireUser();
  await assertCap(user, "patients.view");
  if (user.role !== "doctor") {
    throw new Error("Apenas o profissional de saúde registra no prontuário.");
  }
  return user;
}

// Carrega o paciente dentro do acesso do usuário (isolamento multi-tenant).
async function ownedPatient(user: CurrentUser, patientId: string) {
  const rows = await db
    .select({ id: patients.id, clinicId: patients.clinicId, name: patients.name, lgpd: patients.lgpdStatus })
    .from(patients)
    .where(
      and(eq(patients.id, patientId), tenantFilter(user, patients.companyId, patients.clinicId)),
    )
    .limit(1);
  return rows[0];
}

function revalidatePatient(id: string) {
  revalidatePath(`/pacientes/${id}/prontuario`);
  revalidatePath(`/pacientes/${id}`);
}

const problemSchema = z.object({
  patientId: z.string().uuid(),
  code: z.string().optional(),
  label: z.string().min(1, "Descreva o problema ou condição."),
  onsetDate: optionalCalendarDate,
  note: z.string().optional(),
});

export async function addProblem(_prev: ClinicalState, formData: FormData): Promise<ClinicalState> {
  const user = await requireClinicalAuthor();
  const parsed = problemSchema.safeParse({
    patientId: formData.get("patientId"),
    code: formData.get("code") || undefined,
    label: formData.get("label"),
    onsetDate: formData.get("onsetDate") || undefined,
    note: formData.get("note") || undefined,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };

  const patient = await ownedPatient(user, parsed.data.patientId);
  if (!patient) return { error: "Paciente fora do seu acesso." };
  // Titular anonimizado (LGPD §12): prontuário em leitura, sem novos registros numa
  // ficha apagada (a página já esconde a autoria; isto cobre POST direto).
  if (patient.lgpd === "anonymized") return { error: "Titular anonimizado (LGPD): o prontuário fica em leitura e não aceita novos registros." };

  const label = parsed.data.label.trim();
  await db.insert(problems).values({
    companyId: user.companyId,
    clinicId: patient.clinicId,
    patientId: patient.id,
    code: parsed.data.code?.trim() || null,
    label,
    note: parsed.data.note?.trim() || null,
    onsetDate: parsed.data.onsetDate || null,
    createdBy: user.id,
  });

  await logContactEvent({
    companyId: user.companyId,
    clinicId: patient.clinicId,
    patientId: patient.id,
    actor: { id: user.id, name: user.name },
    kind: "note",
    detail: `Problema adicionado ao prontuário: ${label}`,
  });
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    {
      action: "clinical.problem.add",
      targetType: "patient",
      targetId: patient.id,
      targetLabel: patient.name,
      detail: `Adicionou o problema "${label}" ao prontuário`,
    },
  );

  revalidatePatient(patient.id);
  return { ok: true };
}

// Alterna um problema entre ativo e resolvido (mantém o registro, não apaga).
export async function toggleProblem(formData: FormData): Promise<void> {
  const user = await requireClinicalAuthor();
  const id = String(formData.get("id") ?? "");
  if (!id) return;

  const rows = await db
    .select({
      id: problems.id,
      patientId: problems.patientId,
      status: problems.status,
      label: problems.label,
    })
    .from(problems)
    .where(and(eq(problems.id, id), tenantFilter(user, problems.companyId, problems.clinicId)))
    .limit(1);
  const row = rows[0];
  if (!row) return;

  const nextStatus = row.status === "active" ? "resolved" : "active";
  // Transição condicionada ao status OBSERVADO (eq status + RETURNING): o status lido
  // acima é anterior à escrita. Sem isto, dois cliques (ou duas abas) recomputavam a
  // mesma transição e gravavam DUAS trilhas de auditoria clínica para uma única
  // mudança; sob corrida, podiam até alternar o estado duas vezes. Só o vencedor da
  // transição escreve e audita — mesmo padrão dos toggles gated do app (INC621).
  const flipped = await db
    .update(problems)
    .set({ status: nextStatus, resolvedAt: nextStatus === "resolved" ? new Date() : null })
    .where(and(eq(problems.id, row.id), eq(problems.status, row.status)))
    .returning({ id: problems.id });
  if (flipped.length === 0) {
    revalidatePatient(row.patientId);
    return;
  }

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    {
      action: nextStatus === "resolved" ? "clinical.problem.resolve" : "clinical.problem.reopen",
      targetType: "patient",
      targetId: row.patientId,
      targetLabel: row.label,
      detail: nextStatus === "resolved" ? `Resolveu o problema "${row.label}"` : `Reabriu o problema "${row.label}"`,
    },
  );

  revalidatePatient(row.patientId);
}

const medicationSchema = z.object({
  patientId: z.string().uuid(),
  name: z.string().min(1, "Informe o medicamento."),
  dose: z.string().optional(),
  frequency: z.string().optional(),
  startedOn: optionalCalendarDate,
  note: z.string().optional(),
});

export async function addMedication(
  _prev: ClinicalState,
  formData: FormData,
): Promise<ClinicalState> {
  const user = await requireClinicalAuthor();
  const parsed = medicationSchema.safeParse({
    patientId: formData.get("patientId"),
    name: formData.get("name"),
    dose: formData.get("dose") || undefined,
    frequency: formData.get("frequency") || undefined,
    startedOn: formData.get("startedOn") || undefined,
    note: formData.get("note") || undefined,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };

  const patient = await ownedPatient(user, parsed.data.patientId);
  if (!patient) return { error: "Paciente fora do seu acesso." };
  // Titular anonimizado (LGPD §12): prontuário em leitura, sem novos registros numa
  // ficha apagada (a página já esconde a autoria; isto cobre POST direto).
  if (patient.lgpd === "anonymized") return { error: "Titular anonimizado (LGPD): o prontuário fica em leitura e não aceita novos registros." };

  const name = parsed.data.name.trim();
  await db.insert(medications).values({
    companyId: user.companyId,
    clinicId: patient.clinicId,
    patientId: patient.id,
    name,
    dose: parsed.data.dose?.trim() || null,
    frequency: parsed.data.frequency?.trim() || null,
    startedOn: parsed.data.startedOn || null,
    note: parsed.data.note?.trim() || null,
    createdBy: user.id,
  });

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    {
      action: "clinical.medication.add",
      targetType: "patient",
      targetId: patient.id,
      targetLabel: patient.name,
      detail: `Adicionou a medicação "${name}" ao prontuário`,
    },
  );

  revalidatePatient(patient.id);
  return { ok: true };
}

// Alterna uma medicação entre em uso e suspensa.
export async function toggleMedication(formData: FormData): Promise<void> {
  const user = await requireClinicalAuthor();
  const id = String(formData.get("id") ?? "");
  if (!id) return;

  const rows = await db
    .select({
      id: medications.id,
      patientId: medications.patientId,
      status: medications.status,
      name: medications.name,
    })
    .from(medications)
    .where(and(eq(medications.id, id), tenantFilter(user, medications.companyId, medications.clinicId)))
    .limit(1);
  const row = rows[0];
  if (!row) return;

  const nextStatus = row.status === "current" ? "stopped" : "current";
  // Transição condicionada ao status OBSERVADO (eq status + RETURNING), igual ao
  // toggleProblem: só o vencedor da transição escreve e audita, sem trilha dupla de
  // "Suspendeu/Retomou a medicação" num reenvio nem alternância sob corrida.
  const flipped = await db
    .update(medications)
    .set({ status: nextStatus, stoppedAt: nextStatus === "stopped" ? new Date() : null })
    .where(and(eq(medications.id, row.id), eq(medications.status, row.status)))
    .returning({ id: medications.id });
  if (flipped.length === 0) {
    revalidatePatient(row.patientId);
    return;
  }

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    {
      action: nextStatus === "stopped" ? "clinical.medication.stop" : "clinical.medication.resume",
      targetType: "patient",
      targetId: row.patientId,
      targetLabel: row.name,
      detail: nextStatus === "stopped" ? `Suspendeu a medicação "${row.name}"` : `Retomou a medicação "${row.name}"`,
    },
  );

  revalidatePatient(row.patientId);
}

const safetySchema = z.object({
  patientId: z.string().uuid(),
  allergies: z.string().optional(),
  riskFlags: z.string().optional(),
  sex: z.enum(["female", "male", "other", "unspecified"]).optional(),
});

// Atualiza o cabeçalho de segurança clínica (alergias, sinalizadores de risco,
// sexo). É informação sensível e visível ao balcão por segurança, por isso a
// edição é do profissional de saúde e fica auditada.
export async function updateSafety(_prev: ClinicalState, formData: FormData): Promise<ClinicalState> {
  const user = await requireClinicalAuthor();
  const parsed = safetySchema.safeParse({
    patientId: formData.get("patientId"),
    allergies: formData.get("allergies") ?? undefined,
    riskFlags: formData.get("riskFlags") ?? undefined,
    sex: formData.get("sex") || undefined,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };

  const patient = await ownedPatient(user, parsed.data.patientId);
  if (!patient) return { error: "Paciente fora do seu acesso." };
  // Titular anonimizado (LGPD §12): prontuário em leitura, sem novos registros numa
  // ficha apagada (a página já esconde a autoria; isto cobre POST direto).
  if (patient.lgpd === "anonymized") return { error: "Titular anonimizado (LGPD): o prontuário fica em leitura e não aceita novos registros." };

  await db
    .update(patients)
    .set({
      allergies: parsed.data.allergies?.trim() || null,
      riskFlags: parsed.data.riskFlags?.trim() || null,
      ...(parsed.data.sex ? { sex: parsed.data.sex } : {}),
    })
    .where(eq(patients.id, patient.id));

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    {
      action: "clinical.safety.update",
      targetType: "patient",
      targetId: patient.id,
      targetLabel: patient.name,
      detail: "Atualizou o cabeçalho de segurança (alergias/risco)",
    },
  );

  revalidatePatient(patient.id);
  return { ok: true };
}
