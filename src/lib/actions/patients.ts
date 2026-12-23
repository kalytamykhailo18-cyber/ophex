"use server";

import { z } from "zod";
import { and, eq, ilike, isNull, or, asc } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import {
  patients,
  clinics,
  appointments,
  encounters,
  payments,
  waConversations,
  contactEvents,
  pipelineStages,
} from "@/db/schema";
import { requireUser, assertCap, assertClinicInScope, tenantFilter } from "@/lib/guard";
import { hasCap } from "@/lib/rbac";
import { logContactEvent } from "@/lib/contact-events";
import { logAudit } from "@/lib/audit";
import { activeStageKeys, stageLabelMap, getDefaultPipeline } from "@/lib/pipelines-server";

// Chave de etapa: slug minúsculo (casa com pipeline_stages.key).
const stageSlug = z.string().min(1).max(40).regex(/^[a-z0-9_]+$/);

// Arquivar e mesclar são ações administrativas de alto impacto; médico não as faz.
function isManagement(role: string): boolean {
  return role === "owner" || role === "admin" || role === "manager";
}

const schema = z.object({
  name: z.string().min(2, "Nome muito curto."),
  phone: z.string().optional(),
  clinicId: z.string().uuid().optional(),
  notes: z.string().optional(),
});

export type PatientState = { error?: string; ok?: boolean } | undefined;

export async function createPatient(
  _prev: PatientState,
  formData: FormData,
): Promise<PatientState> {
  const user = await requireUser();
  await assertCap(user, "patients.view");
  const parsed = schema.safeParse({
    name: formData.get("name"),
    phone: formData.get("phone") || undefined,
    clinicId: formData.get("clinicId") || undefined,
    notes: formData.get("notes") || undefined,
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  }

  // Clínica alvo: a do usuário, se preso a uma; senão a escolhida no formulário.
  const clinicId = user.clinicId ?? parsed.data.clinicId;
  if (!clinicId) return { error: "Selecione uma clínica." };
  if (!assertClinicInScope(user, clinicId)) return { error: "Clínica fora do seu acesso." };

  // Confirma que a clínica pertence à empresa do usuário.
  const owned = await db
    .select({ id: clinics.id })
    .from(clinics)
    .where(and(eq(clinics.id, clinicId), eq(clinics.companyId, user.companyId)))
    .limit(1);
  if (!owned[0]) return { error: "Clínica inválida." };

  await db.insert(patients).values({
    companyId: user.companyId,
    clinicId,
    name: parsed.data.name.trim(),
    phone: parsed.data.phone?.trim() || null,
    notes: parsed.data.notes?.trim() || null,
  });

  revalidatePath("/pacientes");
  return { ok: true };
}

export async function setPatientStage(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "crm.view");
  const id = String(formData.get("id") ?? "");
  const stage = stageSlug.safeParse(formData.get("stage"));
  if (!id || !stage.success) return;
  const reason = String(formData.get("reason") ?? "").trim().slice(0, 120);
  // Só aceita uma etapa que existe e está ativa na empresa.
  const valid = await activeStageKeys(user);
  if (!valid.has(stage.data)) return;

  // Lê a etapa atual (dentro do escopo do inquilino) para registrar a transição
  // na linha do tempo e evitar um evento ruidoso quando nada muda.
  const current = await db
    .select({ stage: patients.stage, companyId: patients.companyId, clinicId: patients.clinicId, pipelineId: patients.pipelineId })
    .from(patients)
    .where(and(eq(patients.id, id), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  const row = current[0];
  if (!row) return;

  // Tipo da etapa de destino no funil do contato (padrão quando sem funil): decide
  // se capturamos ou limpamos o motivo da perda (§6.2).
  const pipelineId = row.pipelineId ?? (await getDefaultPipeline(user))?.id ?? null;
  let targetKind: string | null = null;
  if (pipelineId) {
    const [tgt] = await db
      .select({ kind: pipelineStages.kind })
      .from(pipelineStages)
      .where(and(eq(pipelineStages.companyId, user.companyId), eq(pipelineStages.pipelineId, pipelineId), eq(pipelineStages.key, stage.data)))
      .limit(1);
    targetKind = tgt?.kind ?? null;
  }
  // Entrou numa etapa de perda: guarda o motivo (nulo se não informado). Saiu de
  // perda: limpa o motivo para não contaminar o relatório.
  const lossReason = targetKind === "lost" ? (reason || null) : null;

  await db
    .update(patients)
    .set({ stage: stage.data, lossReason })
    .where(
      and(
        eq(patients.id, id),
        tenantFilter(user, patients.companyId, patients.clinicId),
      ),
    );

  if (row.stage !== stage.data) {
    const labels = await stageLabelMap(user);
    const nameOf = (k: string) => labels.get(k)?.label ?? k;
    await logContactEvent({
      companyId: row.companyId,
      clinicId: row.clinicId,
      patientId: id,
      actor: { id: user.id, name: user.name },
      kind: "stage_change",
      detail: `Etapa alterada de ${nameOf(row.stage)} para ${nameOf(stage.data)}.`,
    });
  }

  revalidatePath("/funil");
  revalidatePath(`/pacientes/${id}`);
}

// Valida um CPF pelos dígitos verificadores (entrada: só dígitos).
function isValidCPF(d: string): boolean {
  if (!/^\d{11}$/.test(d)) return false;
  if (/^(\d)\1{10}$/.test(d)) return false;
  const calc = (len: number) => {
    let sum = 0;
    for (let i = 0; i < len; i++) sum += Number(d[i]) * (len + 1 - i);
    const r = (sum * 10) % 11;
    return r === 10 ? 0 : r;
  };
  return calc(9) === Number(d[9]) && calc(10) === Number(d[10]);
}

const detailsSchema = z.object({
  id: z.string().uuid(),
  name: z.string().trim().min(2, "Informe o nome."),
  phone: z.string().trim().optional(),
  email: z
    .string()
    .trim()
    .optional()
    .refine((v) => !v || z.string().email().safeParse(v).success, "E-mail inválido."),
  document: z
    .string()
    .trim()
    .optional()
    .refine((v) => !v || isValidCPF(v.replace(/\D/g, "")), "CPF inválido."),
  birthDate: z
    .string()
    .trim()
    .optional()
    .refine((v) => !v || !Number.isNaN(new Date(v).getTime()), "Data inválida."),
  payerType: z.enum(["private", "insurance"]),
  insuranceName: z.string().trim().optional(),
  responsibleName: z.string().trim().optional(),
  responsiblePhone: z.string().trim().optional(),
});

// Edição inline dos dados administrativos do contato 360. Médico tem os dados
// comerciais somente-leitura (spec 5.3), então a edição é bloqueada para ele.
export async function updatePatientDetails(
  _prev: PatientState,
  formData: FormData,
): Promise<PatientState> {
  const user = await requireUser();
  await assertCap(user, "patients.view");
  if (user.role === "doctor") {
    return { error: "Médicos têm os dados cadastrais em modo leitura." };
  }

  const parsed = detailsSchema.safeParse({
    id: formData.get("id"),
    name: formData.get("name"),
    phone: formData.get("phone") || undefined,
    email: formData.get("email") || undefined,
    document: formData.get("document") || undefined,
    birthDate: formData.get("birthDate") || undefined,
    payerType: formData.get("payerType") || "private",
    insuranceName: formData.get("insuranceName") || undefined,
    responsibleName: formData.get("responsibleName") || undefined,
    responsiblePhone: formData.get("responsiblePhone") || undefined,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  const d = parsed.data;

  const owned = await db
    .select({ id: patients.id })
    .from(patients)
    .where(and(eq(patients.id, d.id), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  if (!owned[0]) return { error: "Paciente não encontrado." };

  await db
    .update(patients)
    .set({
      name: d.name,
      phone: d.phone?.replace(/\D/g, "") || null,
      email: d.email || null,
      document: d.document?.replace(/\D/g, "") || null,
      birthDate: d.birthDate || null,
      payerType: d.payerType,
      insuranceName: d.payerType === "insurance" ? d.insuranceName || null : null,
      responsibleName: d.responsibleName || null,
      responsiblePhone: d.responsiblePhone?.replace(/\D/g, "") || null,
    })
    .where(and(eq(patients.id, d.id), tenantFilter(user, patients.companyId, patients.clinicId)));

  revalidatePath(`/pacientes/${d.id}`);
  return { ok: true };
}

const consentSchema = z.object({
  id: z.string().uuid(),
  status: z.enum(["granted", "withdrawn"]),
});

// Registra ou retira o consentimento LGPD do contato.
export async function setConsent(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "patients.view");
  const parsed = consentSchema.safeParse({ id: formData.get("id"), status: formData.get("status") });
  if (!parsed.success) return;

  const owned = await db
    .select({ companyId: patients.companyId, clinicId: patients.clinicId })
    .from(patients)
    .where(and(eq(patients.id, parsed.data.id), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  const p = owned[0];
  if (!p) return;

  await db
    .update(patients)
    .set({ consentStatus: parsed.data.status })
    .where(and(eq(patients.id, parsed.data.id), tenantFilter(user, patients.companyId, patients.clinicId)));

  await logContactEvent({
    companyId: p.companyId,
    clinicId: p.clinicId,
    patientId: parsed.data.id,
    actor: { id: user.id, name: user.name },
    kind: "lifecycle",
    detail: parsed.data.status === "granted" ? "Consentimento LGPD registrado." : "Consentimento LGPD retirado.",
  });

  revalidatePath(`/pacientes/${parsed.data.id}`);
}

// --- Arquivar / restaurar ---------------------------------------------------

async function setArchived(user: Awaited<ReturnType<typeof requireUser>>, id: string, archived: boolean): Promise<PatientState> {
  if (user.role === "doctor") return { error: "Médicos não arquivam contatos." };
  const owned = await db
    .select({ name: patients.name, companyId: patients.companyId, clinicId: patients.clinicId })
    .from(patients)
    .where(and(eq(patients.id, id), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  const p = owned[0];
  if (!p) return { error: "Paciente não encontrado." };

  await db
    .update(patients)
    .set({ archivedAt: archived ? new Date() : null })
    .where(and(eq(patients.id, id), tenantFilter(user, patients.companyId, patients.clinicId)));

  await logContactEvent({
    companyId: p.companyId,
    clinicId: p.clinicId,
    patientId: id,
    actor: { id: user.id, name: user.name },
    kind: "lifecycle",
    detail: archived ? "Contato arquivado." : "Contato restaurado.",
  });
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: archived ? "patient.archive" : "patient.restore", targetType: "patient", targetLabel: p.name, detail: `${archived ? "Arquivou" : "Restaurou"} o contato ${p.name}.` },
  );

  revalidatePath("/pacientes");
  revalidatePath("/funil");
  revalidatePath(`/pacientes/${id}`);
  return { ok: true };
}

export async function archivePatient(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "patients.view");
  const id = String(formData.get("id") ?? "");
  if (id) await setArchived(user, id, true);
}

export async function restorePatient(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "patients.view");
  const id = String(formData.get("id") ?? "");
  if (id) await setArchived(user, id, false);
}

// --- Mesclar duplicado ------------------------------------------------------

const mergeSchema = z.object({
  survivorId: z.string().uuid(),
  duplicateId: z.string().uuid(),
});

// Mescla o contato "duplicado" no "sobrevivente": todo o histórico (consultas,
// atendimentos, cobranças, conversas, eventos) passa para o sobrevivente, com
// uma marca de proveniência na linha do tempo, e o duplicado é removido.
export async function mergePatients(
  _prev: PatientState,
  formData: FormData,
): Promise<PatientState> {
  const user = await requireUser();
  await assertCap(user, "patients.view");
  if (!isManagement(user.role)) return { error: "Apenas gestão pode mesclar contatos." };

  const parsed = mergeSchema.safeParse({
    survivorId: formData.get("survivorId"),
    duplicateId: formData.get("duplicateId"),
  });
  if (!parsed.success) return { error: "Selecione um contato para mesclar." };
  const { survivorId, duplicateId } = parsed.data;
  if (survivorId === duplicateId) return { error: "Escolha dois contatos diferentes." };

  // Ambos precisam estar no escopo do usuário.
  const both = await db
    .select({ id: patients.id, name: patients.name, companyId: patients.companyId, clinicId: patients.clinicId })
    .from(patients)
    .where(and(tenantFilter(user, patients.companyId, patients.clinicId)));
  const survivor = both.find((x) => x.id === survivorId);
  const duplicate = both.find((x) => x.id === duplicateId);
  if (!survivor || !duplicate) return { error: "Contato não encontrado no seu acesso." };

  await db.transaction(async (tx) => {
    await tx.update(appointments).set({ patientId: survivorId }).where(eq(appointments.patientId, duplicateId));
    await tx.update(encounters).set({ patientId: survivorId }).where(eq(encounters.patientId, duplicateId));
    await tx.update(payments).set({ patientId: survivorId }).where(eq(payments.patientId, duplicateId));
    await tx.update(waConversations).set({ patientId: survivorId }).where(eq(waConversations.patientId, duplicateId));
    await tx.update(contactEvents).set({ patientId: survivorId }).where(eq(contactEvents.patientId, duplicateId));
    await tx.delete(patients).where(eq(patients.id, duplicateId));
  });

  await logContactEvent({
    companyId: survivor.companyId,
    clinicId: survivor.clinicId,
    patientId: survivorId,
    actor: { id: user.id, name: user.name },
    kind: "lifecycle",
    detail: `Registro de "${duplicate.name}" mesclado neste contato.`,
  });
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "patient.merge", targetType: "patient", targetLabel: survivor.name, detail: `Mesclou "${duplicate.name}" em "${survivor.name}".` },
  );

  revalidatePath("/pacientes");
  revalidatePath("/funil");
  revalidatePath(`/pacientes/${survivorId}`);
  return { ok: true };
}

const noteSchema = z.object({
  id: z.string().uuid(),
  body: z.string().trim().min(1, "Escreva uma anotação.").max(2000, "Anotação muito longa."),
});

// Adiciona uma anotação manual à linha do tempo do contato.
export async function addContactNote(
  _prev: PatientState,
  formData: FormData,
): Promise<PatientState> {
  const user = await requireUser();
  await assertCap(user, "patients.view");

  const parsed = noteSchema.safeParse({
    id: formData.get("id"),
    body: formData.get("body"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };

  // Confirma que o paciente está no escopo do usuário antes de anexar a nota.
  const owned = await db
    .select({ companyId: patients.companyId, clinicId: patients.clinicId })
    .from(patients)
    .where(and(eq(patients.id, parsed.data.id), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  const p = owned[0];
  if (!p) return { error: "Paciente não encontrado." };

  await logContactEvent({
    companyId: p.companyId,
    clinicId: p.clinicId,
    patientId: parsed.data.id,
    actor: { id: user.id, name: user.name },
    kind: "note",
    detail: parsed.data.body,
  });

  revalidatePath(`/pacientes/${parsed.data.id}`);
  return { ok: true };
}

const reorderSchema = z.object({
  id: z.string().uuid(),
  stage: stageSlug,
  // Ordem final da coluna de destino (ids de cima para baixo), incluindo o cartão movido.
  ids: z.array(z.string().uuid()).min(1).max(500),
});

// Move um paciente para uma etapa e grava a ordem manual da coluna de destino.
// Atende tanto o arraste entre colunas quanto o reordenar dentro da mesma coluna.
export async function reorderPatients(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "crm.view");
  let parsedIds: unknown;
  try {
    parsedIds = JSON.parse(String(formData.get("ids") ?? "[]"));
  } catch {
    return;
  }
  const parsed = reorderSchema.safeParse({
    id: formData.get("id"),
    stage: formData.get("stage"),
    ids: parsedIds,
  });
  if (!parsed.success) return;
  const valid = await activeStageKeys(user);
  if (!valid.has(parsed.data.stage)) return;

  const { id, stage, ids } = parsed.data;

  // Tudo numa transação e sempre com o filtro de inquilino: um id de fora do
  // acesso do usuário simplesmente não casa no WHERE e é ignorado.
  await db.transaction(async (tx) => {
    await tx
      .update(patients)
      .set({ stage })
      .where(and(eq(patients.id, id), tenantFilter(user, patients.companyId, patients.clinicId)));

    for (let i = 0; i < ids.length; i++) {
      await tx
        .update(patients)
        .set({ sortOrder: i })
        .where(and(eq(patients.id, ids[i]), tenantFilter(user, patients.companyId, patients.clinicId)));
    }
  });

  revalidatePath("/funil");
  revalidatePath(`/pacientes/${id}`);
}

// Busca rápida de contatos para a paleta de comandos (⌘K). Somente leitura,
// escopada ao tenant e à visão do usuário; devolve [] se o papel não pode ver
// pacientes (a paleta ainda oferece navegação). Limite pequeno (foco em achar).
export async function searchContacts(
  q: string,
): Promise<{ id: string; name: string; phone: string | null; stage: string }[]> {
  const user = await requireUser();
  if (!hasCap(user.capabilities, "patients.view")) return [];
  const term = (q ?? "").trim();
  if (term.length < 2) return [];
  const like = `%${term}%`;
  return db
    .select({ id: patients.id, name: patients.name, phone: patients.phone, stage: patients.stage })
    .from(patients)
    .where(
      and(
        tenantFilter(user, patients.companyId, patients.clinicId),
        isNull(patients.archivedAt),
        or(ilike(patients.name, like), ilike(patients.phone, like), ilike(patients.email, like))!,
      ),
    )
    .orderBy(asc(patients.name))
    .limit(8);
}
