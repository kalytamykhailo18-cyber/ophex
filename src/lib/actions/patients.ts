"use server";

import { z } from "zod";
import { and, eq, ilike, inArray, isNull, isNotNull, ne, or, asc, sql } from "drizzle-orm";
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
  users,
  procedures,
  dentalEntries,
  sessionPackages,
  documents,
  encounterAiDrafts,
  referrals,
  metaCapiEvents,
  tissGuides,
  patientTags,
  appointmentWaitlist,
  prescriptions,
  clinicalDocuments,
  examRequests,
  problems,
  medications,
  campaignRecipients,
  tasks,
} from "@/db/schema";
import { requireUser, assertCap, assertClinicInScope, tenantFilter } from "@/lib/guard";
import { likeContains } from "@/lib/sql-like";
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

  // Evita duplicar um contato sem querer: se já existe um paciente ativo com o
  // mesmo WhatsApp (comparando só os dígitos), avisa e exige confirmação — em vez
  // de criar um cadastro paralelo que racha o histórico. Famílias às vezes
  // dividem o número, então é confirmação, não bloqueio.
  const digitsPhone = (parsed.data.phone ?? "").replace(/\D/g, "");
  const force = String(formData.get("force") ?? "") === "1";
  if (digitsPhone && !force) {
    const [dupe] = await db
      .select({ name: patients.name })
      .from(patients)
      .where(
        and(
          eq(patients.companyId, user.companyId),
          isNull(patients.archivedAt),
          sql`regexp_replace(coalesce(${patients.phone}, ''), '[^0-9]', '', 'g') = ${digitsPhone}`,
        ),
      )
      .limit(1);
    if (dupe) {
      return {
        error: `Já existe um contato com este WhatsApp: "${dupe.name}". Se for a mesma pessoa, abra o cadastro dela em vez de criar outro. Se for outra pessoa (mesmo telefone da família), marque "Cadastrar mesmo assim".`,
      };
    }
  }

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
    .select({ stage: patients.stage, companyId: patients.companyId, clinicId: patients.clinicId, pipelineId: patients.pipelineId, lossReason: patients.lossReason })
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
  // Motivo da perda, SEM apagar o já registrado num re-set sem transição. Destino
  // de perda: usa o motivo informado; se nenhum veio E o contato JÁ está nessa mesma
  // etapa (re-drop no mesmo card, POST repetido sem o campo), preserva o motivo atual
  // em vez de zerá-lo (antes, um re-set sem motivo apagava em silêncio o motivo já
  // gravado, contaminando o relatório de perdas). Entrou em perda sem motivo: nulo.
  // Destino fora de perda: limpa o motivo para não contaminar o relatório.
  let lossReason: string | null;
  if (targetKind === "lost") {
    if (reason) lossReason = reason;
    else if (row.stage === stage.data) lossReason = row.lossReason ?? null;
    else lossReason = null;
  } else {
    lossReason = null;
  }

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
      detail: `Etapa alterada de ${nameOf(row.stage)} para ${nameOf(stage.data)}.${lossReason ? ` Motivo: ${lossReason}.` : ""}`,
    });
  }

  revalidatePath("/funil");
  revalidatePath(`/pacientes/${id}`);
}

// Define o responsável pelo contato no CRM (spec 5.3 "change stage/owner/tags").
// ownerId vazio = remover o responsável. Só aceita um usuário ativo da própria
// empresa; registra a mudança na linha do tempo do contato.
export async function setContactOwner(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "crm.view");
  const id = String(formData.get("id") ?? "");
  const rawOwner = String(formData.get("ownerId") ?? "").trim();
  if (!id) return;
  if (rawOwner && !/^[0-9a-f-]{36}$/i.test(rawOwner)) return;

  const current = await db
    .select({ companyId: patients.companyId, clinicId: patients.clinicId, ownerId: patients.ownerId })
    .from(patients)
    .where(and(eq(patients.id, id), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  const row = current[0];
  if (!row) return;

  // Valida o novo responsável: usuário ativo da MESMA empresa (ou vazio = limpar).
  let newOwnerId: string | null = null;
  let newOwnerName: string | null = null;
  if (rawOwner) {
    const [u] = await db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(and(eq(users.id, rawOwner), eq(users.companyId, user.companyId), eq(users.active, true)))
      .limit(1);
    if (!u) return; // responsável inválido → não altera nada
    newOwnerId = u.id;
    newOwnerName = u.name;
  }

  if ((row.ownerId ?? null) === newOwnerId) {
    // Sem mudança: não grava evento ruidoso, só revalida.
    revalidatePath(`/pacientes/${id}`);
    return;
  }

  await db
    .update(patients)
    .set({ ownerId: newOwnerId })
    .where(and(eq(patients.id, id), tenantFilter(user, patients.companyId, patients.clinicId)));

  await logContactEvent({
    companyId: row.companyId,
    clinicId: row.clinicId,
    patientId: id,
    actor: { id: user.id, name: user.name },
    kind: "note",
    detail: newOwnerName ? `Responsável definido como ${newOwnerName}.` : "Responsável removido.",
  });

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

  // Unicidade de CPF: ao contrário do telefone (que famílias compartilham, por isso
  // lá é só confirmação), o CPF identifica uma ÚNICA pessoa — dois cadastros ativos
  // com o mesmo CPF são quase sempre o mesmo paciente com o histórico partido.
  // createPatient não pede CPF (quick-add só nome+telefone), então é aqui, no cadastro
  // detalhado, que o CPF entra; sem esta guarda, salvar um CPF que já é de outro
  // contato ativo criava a duplicata em silêncio. Bloqueia (não confirma) e aponta a
  // mesclagem. Normaliza por dígitos e exclui a própria linha; só contatos ativos.
  const digitsDoc = (d.document ?? "").replace(/\D/g, "");
  if (digitsDoc) {
    const [dupeDoc] = await db
      .select({ name: patients.name })
      .from(patients)
      .where(
        and(
          eq(patients.companyId, user.companyId),
          isNull(patients.archivedAt),
          sql`${patients.id} <> ${d.id}`,
          sql`regexp_replace(coalesce(${patients.document}, ''), '[^0-9]', '', 'g') = ${digitsDoc}`,
        ),
      )
      .limit(1);
    if (dupeDoc) {
      return { error: `Já existe um contato ativo com este CPF: "${dupeDoc.name}". O CPF identifica uma única pessoa — abra o cadastro dela, ou use "Mesclar duplicado" para unir os dois contatos.` };
    }
  }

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
    .select({ name: patients.name, companyId: patients.companyId, clinicId: patients.clinicId })
    .from(patients)
    .where(and(eq(patients.id, parsed.data.id), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  const p = owned[0];
  if (!p) return;

  // Paridade com a troca de consentimento pela tela de LGPD (setConsentFromLgpd):
  // (1) grava a DATA da decisão (consentAt) — a LGPD exige saber QUANDO o
  // consentimento foi dado/retirado; sem isto, alternar pela ficha do paciente
  // deixava o registro sem data. (2) ao RETIRAR, limpa a finalidade (não faz
  // sentido manter a finalidade de um consentimento retirado); ao conceder, não
  // mexe na finalidade (a ficha não a coleta, e não deve apagar a definida na LGPD).
  // (3) registra no log de AUDITORIA, não só na linha do tempo — mudança de
  // consentimento é sensível e precisa estar na trilha de auditoria por qualquer via.
  const now = new Date();
  // Compare-and-set no status OBSERVADO (ne + RETURNING): a ficha do paciente só
  // ALTERNA o status (não coleta finalidade, diferente da tela de LGPD). Reclicar o
  // MESMO status (ou duas abas) re-carimbava consentAt=now() POR CIMA da data REAL da
  // decisão — e a LGPD precisa saber QUANDO o consentimento foi dado/retirado, não
  // quando alguém reclicou — além de gravar evento de contato + auditoria duplicados
  // de uma decisão que não mudou. consent_status é NOT NULL (default 'unknown'), então
  // o ne cobre unknown->granted/withdrawn e as transições reais; só pula o no-op real.
  const changed = await db
    .update(patients)
    .set({
      consentStatus: parsed.data.status,
      consentAt: now,
      ...(parsed.data.status === "withdrawn" ? { consentPurpose: null } : {}),
    })
    .where(and(eq(patients.id, parsed.data.id), tenantFilter(user, patients.companyId, patients.clinicId), ne(patients.consentStatus, parsed.data.status)))
    .returning({ id: patients.id });
  if (changed.length === 0) {
    revalidatePath(`/pacientes/${parsed.data.id}`);
    return;
  }

  await logContactEvent({
    companyId: p.companyId,
    clinicId: p.clinicId,
    patientId: parsed.data.id,
    actor: { id: user.id, name: user.name },
    kind: "lifecycle",
    detail: parsed.data.status === "granted" ? "Consentimento LGPD registrado." : "Consentimento LGPD retirado.",
  });
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "lgpd.consent", targetType: "patient", targetId: parsed.data.id, targetLabel: p.name, detail: parsed.data.status === "granted" ? `Registrou o consentimento de ${p.name}.` : `Retirou o consentimento de ${p.name}.` },
  );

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

  // Só grava (e só registra evento/auditoria) na transição REAL: arquivar exige
  // archivedAt NULL, restaurar exige NÃO-NULL (RETURNING confirma). Sem este gate, o
  // flip incondicional (a) rearquivar um contato já arquivado sobrescrevia o
  // archivedAt ORIGINAL (perdendo quando foi arquivado) e (b) um re-clique/POST
  // repetido jogava um "Contato arquivado"/"Contato restaurado" FALSO na linha do
  // tempo visível do contato e na auditoria. Espelha os guardas de setPatientStage/
  // setContactOwner neste mesmo arquivo. O perdedor sai como no-op idempotente.
  const flipped = await db
    .update(patients)
    .set({ archivedAt: archived ? new Date() : null })
    .where(and(eq(patients.id, id), tenantFilter(user, patients.companyId, patients.clinicId), archived ? isNull(patients.archivedAt) : isNotNull(patients.archivedAt)))
    .returning({ id: patients.id });
  if (!flipped[0]) return { ok: true };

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

  // Ambos precisam estar no escopo do usuário. Filtra pelos DOIS ids (não carrega
  // a base inteira de pacientes só para validar dois): retorna no máximo 2 linhas.
  const both = await db
    .select({
      id: patients.id,
      name: patients.name,
      companyId: patients.companyId,
      clinicId: patients.clinicId,
      phone: patients.phone,
      email: patients.email,
      document: patients.document,
      birthDate: patients.birthDate,
      allergies: patients.allergies,
      riskFlags: patients.riskFlags,
      responsibleName: patients.responsibleName,
      responsiblePhone: patients.responsiblePhone,
      customValues: patients.customValues,
    })
    .from(patients)
    .where(and(inArray(patients.id, [survivorId, duplicateId]), tenantFilter(user, patients.companyId, patients.clinicId)));
  const survivor = both.find((x) => x.id === survivorId);
  const duplicate = both.find((x) => x.id === duplicateId);
  if (!survivor || !duplicate) return { error: "Contato não encontrado no seu acesso." };

  // Preenche os campos VAZIOS do sobrevivente com os do duplicado antes de apagá-lo.
  // Sem isto, mesclar perdia dados que só o duplicado tinha (telefone, e-mail, CPF,
  // nascimento e, criticamente, alergias/sinalizadores de risco — perda de segurança
  // clínica). Só preenche onde o sobrevivente está vazio; NUNCA sobrescreve um valor
  // já preenchido dele (o sobrevivente é a fonte da verdade quando os dois divergem).
  const keep = (v: string | null) => !!(v && v.trim());
  const patch: Partial<typeof patients.$inferInsert> = {};
  if (!keep(survivor.phone) && keep(duplicate.phone)) patch.phone = duplicate.phone;
  if (!keep(survivor.email) && keep(duplicate.email)) patch.email = duplicate.email;
  if (!keep(survivor.document) && keep(duplicate.document)) patch.document = duplicate.document;
  if (!survivor.birthDate && duplicate.birthDate) patch.birthDate = duplicate.birthDate;
  if (!keep(survivor.allergies) && keep(duplicate.allergies)) patch.allergies = duplicate.allergies;
  if (!keep(survivor.riskFlags) && keep(duplicate.riskFlags)) patch.riskFlags = duplicate.riskFlags;
  if (!keep(survivor.responsibleName) && keep(duplicate.responsibleName)) patch.responsibleName = duplicate.responsibleName;
  if (!keep(survivor.responsiblePhone) && keep(duplicate.responsiblePhone)) patch.responsiblePhone = duplicate.responsiblePhone;
  // Campos personalizados (customValues, JSONB): funde por CHAVE. Sem isto, um valor
  // de campo personalizado que só o duplicado tinha sumia ao apagá-lo — justo o "dado
  // exclusivo do duplicado" que a mesclagem promete não perder. Preenche só as chaves
  // que faltam (ou estão vazias) no sobrevivente; NUNCA sobrescreve uma que ele já tem
  // (o sobrevivente é a fonte da verdade quando os dois divergem, igual aos escalares).
  {
    const sv = (survivor.customValues ?? {}) as Record<string, string>;
    const dv = (duplicate.customValues ?? {}) as Record<string, string>;
    const merged: Record<string, string> = { ...sv };
    let cvChanged = false;
    for (const [k, val] of Object.entries(dv)) {
      if (val != null && val !== "" && (merged[k] == null || merged[k] === "")) {
        merged[k] = val;
        cvChanged = true;
      }
    }
    if (cvChanged) patch.customValues = merged;
  }

  const merged = await db.transaction(async (tx) => {
    // Trava as DUAS linhas de paciente e relê sob a trava antes de mover qualquer
    // histórico. A carga `both` acima é anterior à transação (sem trava): dois merges
    // simultâneos do MESMO duplicado (duplo-clique ou dois gestores) passavam os dois
    // pela checagem de existência e, no segundo, moviam 0 linhas (os filhos já tinham
    // sido reapontados pelo primeiro) e deletavam 0 — e mesmo assim auditavam
    // "Mesclou ..." + evento de contato e retornavam ok: uma mesclagem fantasma na
    // trilha clínica. Com a trava, o segundo espera o primeiro comitar, relê e vê o
    // duplicado já ausente, desistindo sem auditar. A query é idêntica nas duas
    // execuções concorrentes, então a ordem de aquisição das travas é a mesma (sem
    // deadlock entre instâncias deste merge).
    const live = await tx
      .select({ id: patients.id })
      .from(patients)
      .where(and(inArray(patients.id, [survivorId, duplicateId]), eq(patients.companyId, survivor.companyId)))
      .for("update");
    if (!live.some((r) => r.id === survivorId) || !live.some((r) => r.id === duplicateId)) return false;
    // Reaponta TODO registro do duplicado para o sobrevivente antes de apagá-lo.
    // Quase todas as tabelas filhas de patient_id são ON DELETE CASCADE: um filho
    // deixado para trás seria apagado em silêncio junto com o duplicado, destruindo
    // o histórico clínico e financeiro dele (prontuário, pacotes, receitas, exames,
    // documentos, guias TISS...). Mesclar precisa mover esse histórico, não perdê-lo.
    await tx.update(appointments).set({ patientId: survivorId }).where(eq(appointments.patientId, duplicateId));
    await tx.update(encounters).set({ patientId: survivorId }).where(eq(encounters.patientId, duplicateId));
    await tx.update(payments).set({ patientId: survivorId }).where(eq(payments.patientId, duplicateId));
    await tx.update(waConversations).set({ patientId: survivorId }).where(eq(waConversations.patientId, duplicateId));
    await tx.update(contactEvents).set({ patientId: survivorId }).where(eq(contactEvents.patientId, duplicateId));
    await tx.update(procedures).set({ patientId: survivorId }).where(eq(procedures.patientId, duplicateId));
    await tx.update(dentalEntries).set({ patientId: survivorId }).where(eq(dentalEntries.patientId, duplicateId));
    await tx.update(sessionPackages).set({ patientId: survivorId }).where(eq(sessionPackages.patientId, duplicateId));
    await tx.update(documents).set({ patientId: survivorId }).where(eq(documents.patientId, duplicateId));
    await tx.update(encounterAiDrafts).set({ patientId: survivorId }).where(eq(encounterAiDrafts.patientId, duplicateId));
    await tx.update(referrals).set({ patientId: survivorId }).where(eq(referrals.patientId, duplicateId));
    await tx.update(tissGuides).set({ patientId: survivorId }).where(eq(tissGuides.patientId, duplicateId));
    await tx.update(appointmentWaitlist).set({ patientId: survivorId }).where(eq(appointmentWaitlist.patientId, duplicateId));
    await tx.update(prescriptions).set({ patientId: survivorId }).where(eq(prescriptions.patientId, duplicateId));
    await tx.update(clinicalDocuments).set({ patientId: survivorId }).where(eq(clinicalDocuments.patientId, duplicateId));
    await tx.update(examRequests).set({ patientId: survivorId }).where(eq(examRequests.patientId, duplicateId));
    await tx.update(problems).set({ patientId: survivorId }).where(eq(problems.patientId, duplicateId));
    await tx.update(medications).set({ patientId: survivorId }).where(eq(medications.patientId, duplicateId));
    await tx.update(metaCapiEvents).set({ patientId: survivorId }).where(eq(metaCapiEvents.patientId, duplicateId));
    await tx.update(tasks).set({ linkContactId: survivorId }).where(eq(tasks.linkContactId, duplicateId));

    // Tabelas com UNIQUE sobre patient_id: antes de reapontar, remove as linhas do
    // duplicado que colidiriam com uma já existente no sobrevivente (senão o UPDATE
    // violaria o índice único e abortaria a mesclagem inteira).
    await tx
      .delete(patientTags)
      .where(
        and(
          eq(patientTags.patientId, duplicateId),
          inArray(
            patientTags.tagId,
            tx.select({ tagId: patientTags.tagId }).from(patientTags).where(eq(patientTags.patientId, survivorId)),
          ),
        ),
      );
    await tx.update(patientTags).set({ patientId: survivorId }).where(eq(patientTags.patientId, duplicateId));

    await tx
      .delete(campaignRecipients)
      .where(
        and(
          eq(campaignRecipients.patientId, duplicateId),
          inArray(
            campaignRecipients.campaignId,
            tx
              .select({ campaignId: campaignRecipients.campaignId })
              .from(campaignRecipients)
              .where(eq(campaignRecipients.patientId, survivorId)),
          ),
        ),
      );
    await tx.update(campaignRecipients).set({ patientId: survivorId }).where(eq(campaignRecipients.patientId, duplicateId));

    // Backfill dos campos vazios do sobrevivente (calculado acima) antes de apagar
    // o duplicado — assim nenhum dado exclusivo do duplicado se perde na mesclagem.
    if (Object.keys(patch).length > 0) {
      await tx.update(patients).set(patch).where(eq(patients.id, survivorId));
    }

    await tx.delete(patients).where(eq(patients.id, duplicateId));
    return true;
  });

  // Mesclagem perdida para um concorrente (duplicado já ausente sob a trava): não
  // audita uma mesclagem que não ocorreu nem reporta sucesso falso.
  if (!merged) return { error: "Não foi possível mesclar: um dos contatos não está mais disponível (pode já ter sido mesclado)." };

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
  // Motivo da perda (§6.2/§442): informado quando o destino é uma etapa de perda.
  reason: z.string().max(120).optional(),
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
    reason: formData.get("reason") ?? undefined,
  });
  if (!parsed.success) return;
  const valid = await activeStageKeys(user);
  if (!valid.has(parsed.data.stage)) return;

  const { id, stage, ids } = parsed.data;
  const reason = (parsed.data.reason ?? "").trim().slice(0, 120);

  // Estado atual do cartão (no escopo do inquilino) para registrar a transição e
  // decidir o motivo da perda — igual ao setPatientStage, para o board e o 360
  // gravarem a mesma coisa.
  const [row] = await db
    .select({ stage: patients.stage, companyId: patients.companyId, clinicId: patients.clinicId, pipelineId: patients.pipelineId, lossReason: patients.lossReason })
    .from(patients)
    .where(and(eq(patients.id, id), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  if (!row) return;

  // Tipo da etapa de destino no funil do contato: decide se capturamos o motivo
  // da perda (§6.2/§442) ou o limpamos ao sair de uma etapa de perda.
  const pipelineId = row.pipelineId ?? (await getDefaultPipeline(user))?.id ?? null;
  let targetKind: string | null = null;
  if (pipelineId) {
    const [tgt] = await db
      .select({ kind: pipelineStages.kind })
      .from(pipelineStages)
      .where(and(eq(pipelineStages.companyId, user.companyId), eq(pipelineStages.pipelineId, pipelineId), eq(pipelineStages.key, stage)))
      .limit(1);
    targetKind = tgt?.kind ?? null;
  }
  // Mesma regra do setPatientStage (INC593): NÃO apaga o motivo já gravado num
  // reordenar DENTRO da mesma coluna de perda (sem transição, sem motivo no POST) —
  // o caso típico aqui, já que esta via também reordena dentro da coluna. Destino de
  // perda: usa o motivo informado; sem motivo e mesma etapa, preserva; entrou em
  // perda sem motivo, nulo. Fora de perda: zera.
  let lossReason: string | null;
  if (targetKind === "lost") {
    if (reason) lossReason = reason;
    else if (row.stage === stage) lossReason = row.lossReason ?? null;
    else lossReason = null;
  } else {
    lossReason = null;
  }

  // Tudo numa transação e sempre com o filtro de inquilino: um id de fora do
  // acesso do usuário simplesmente não casa no WHERE e é ignorado.
  await db.transaction(async (tx) => {
    await tx
      .update(patients)
      .set({ stage, lossReason })
      .where(and(eq(patients.id, id), tenantFilter(user, patients.companyId, patients.clinicId)));

    for (let i = 0; i < ids.length; i++) {
      await tx
        .update(patients)
        .set({ sortOrder: i })
        .where(and(eq(patients.id, ids[i]), tenantFilter(user, patients.companyId, patients.clinicId)));
    }
  });

  // Registra a mudança de etapa na linha do tempo (como o 360 faz), só quando muda.
  if (row.stage !== stage) {
    const labels = await stageLabelMap(user);
    const nameOf = (k: string) => labels.get(k)?.label ?? k;
    await logContactEvent({
      companyId: row.companyId,
      clinicId: row.clinicId,
      patientId: id,
      actor: { id: user.id, name: user.name },
      kind: "stage_change",
      detail: `Etapa alterada de ${nameOf(row.stage)} para ${nameOf(stage)}.${lossReason ? ` Motivo: ${lossReason}.` : ""}`,
    });
  }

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
  const like = likeContains(term);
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
