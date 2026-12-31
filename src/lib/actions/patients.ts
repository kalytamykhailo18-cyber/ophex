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
  automationRuns,
} from "@/db/schema";
import { requireUser, assertCap, assertClinicInScope, tenantFilter } from "@/lib/guard";
import { likeContains } from "@/lib/sql-like";
import { hasCap } from "@/lib/rbac";
import { logContactEvent } from "@/lib/contact-events";
import { logAudit } from "@/lib/audit";
import { activeStagesForPipeline, stageLabelMap, getDefaultPipeline, defaultIntakeStageKey, listPipelines, listStages } from "@/lib/pipelines-server";
import { type FormResult, okResult, errResult } from "@/lib/form-result";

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
    // Casa pelos ÚLTIMOS 8 dígitos quando há pelo menos 8 (mesma convenção do
    // matchPatient do inbox e do indicador de duplicados): um lead do WhatsApp
    // guarda o número com o código do país (55…) e um cadastro manual costuma vir
    // sem — por igualdade exata, o aviso não disparava justo no caso mais comum
    // (re-cadastro de um lead que já chegou pelo WhatsApp), criando a duplicata
    // que esta guarda existe para evitar. É confirmação (não bloqueio) com a
    // saída "cadastrar mesmo assim", então um aviso a mais é barato.
    const phoneDupCond =
      digitsPhone.length >= 8
        ? sql`right(regexp_replace(coalesce(${patients.phone}, ''), '[^0-9]', '', 'g'), 8) = ${digitsPhone.slice(-8)}`
        : sql`regexp_replace(coalesce(${patients.phone}, ''), '[^0-9]', '', 'g') = ${digitsPhone}`;
    const [dupe] = await db
      .select({ name: patients.name })
      .from(patients)
      .where(
        and(
          eq(patients.companyId, user.companyId),
          isNull(patients.archivedAt),
          phoneDupCond,
        ),
      )
      .limit(1);
    if (dupe) {
      return {
        error: `Já existe um contato com este WhatsApp: "${dupe.name}". Se for a mesma pessoa, abra o cadastro dela em vez de criar outro. Se for outra pessoa (mesmo telefone da família), marque "Cadastrar mesmo assim".`,
      };
    }
  }

  // Etapa de entrada REAL do funil padrão (primeira etapa aberta ativa), não a
  // chave fixa "lead" do default da coluna. Os caminhos públicos (public-lead,
  // public-booking) já resolvem assim; só o cadastro manual da equipe caía no
  // default "lead" do banco. Se o dono ARQUIVOU a etapa "lead" (archiveStage
  // remaneja os contatos existentes, mas não alcança inserts futuros), um contato
  // novo criado depois nascia numa chave de etapa arquivada e sumia do quadro do
  // funil — órfão invisível. Resolver a etapa de entrada dinâmica fecha esse furo e
  // alinha o cadastro manual aos demais pontos de criação.
  const intakeStage = await defaultIntakeStageKey(user.companyId);
  await db.insert(patients).values({
    companyId: user.companyId,
    clinicId,
    name: parsed.data.name.trim(),
    phone: parsed.data.phone?.trim() || null,
    notes: parsed.data.notes?.trim() || null,
    stage: intakeStage,
    // Rastreio de origem (spec 2 "lead source ... on each contact"): o cadastro
    // manual pela equipe era o ÚNICO ponto de criação sem `source` — todos os
    // outros (importação, WhatsApp, agendamento online, formulário, e-mail,
    // Instagram) já marcam a origem. Um contato sem origem some do filtro de
    // público por origem, não mostra "Origem:" na ficha nem no cartão do funil,
    // e cai num balde nulo invisível nas métricas por origem. Marca explícito.
    source: "Cadastro manual",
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

  // Lê a etapa atual (dentro do escopo do inquilino) para registrar a transição
  // na linha do tempo e evitar um evento ruidoso quando nada muda.
  const current = await db
    .select({ stage: patients.stage, companyId: patients.companyId, clinicId: patients.clinicId, pipelineId: patients.pipelineId, lossReason: patients.lossReason, lgpdStatus: patients.lgpdStatus })
    .from(patients)
    .where(and(eq(patients.id, id), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  const row = current[0];
  if (!row) return;
  // Contato anonimizado (LGPD) sai do funil ativo (o board já o exclui); não aceita
  // nova movimentação de etapa — seria atividade nova de CRM num titular apagado.
  // Rede de segurança para POST direto, já que a UI não mostra mais o cartão.
  if (row.lgpdStatus === "anonymized") return;

  // Valida o destino no FUNIL DO CONTATO (padrão quando sem funil), não na empresa
  // inteira: uma chave válida de OUTRO funil deixaria o cartão órfão no board. O kind
  // do destino (perda ou não, §6.2) sai da mesma leitura.
  const pipelineId = row.pipelineId ?? (await getDefaultPipeline(user))?.id ?? null;
  const stagesOfPipeline = pipelineId ? await activeStagesForPipeline(user.companyId, pipelineId) : new Map<string, string>();
  if (!stagesOfPipeline.has(stage.data)) return;
  const targetKind = stagesOfPipeline.get(stage.data) ?? null;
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

// Move o contato para OUTRO funil (§2 "runs more than one pipeline — sales funnel,
// clinical funnel"). As etapas são únicas por funil, então trocar de funil NÃO pode
// manter a etapa atual (ela não existe no destino e deixaria o cartão órfão no
// board): entra sempre na PRIMEIRA etapa ativa do funil de destino. Antes disto, um
// contato já atendido não tinha como sair do funil de vendas e entrar no funil
// clínico — o segundo funil só recebia leads novos por formulário de captura. Devolve
// FormResult (§52 sem sucesso falso): o destino pode recusar (funil sumiu, sem etapas,
// já está lá, anonimizado) e o cliente mostra o motivo exato, nunca um sucesso cego.
export async function setPatientPipeline(_prev: FormResult, formData: FormData): Promise<FormResult> {
  const user = await requireUser();
  await assertCap(user, "crm.view");
  const id = String(formData.get("id") ?? "");
  const targetPipelineId = String(formData.get("pipelineId") ?? "");
  if (!id || !targetPipelineId) return errResult("Movimento inválido. Atualizamos a tela.");

  const cur = await db
    .select({ stage: patients.stage, companyId: patients.companyId, clinicId: patients.clinicId, pipelineId: patients.pipelineId, lgpdStatus: patients.lgpdStatus })
    .from(patients)
    .where(and(eq(patients.id, id), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  const row = cur[0];
  if (!row) return errResult("Esse contato não está mais disponível. Atualizamos a tela.");
  if (row.lgpdStatus === "anonymized") return errResult("Este contato foi anonimizado (LGPD) e não pode ser movido. Atualizamos a tela.");

  // Funis ativos do inquilino. O destino tem de ser um deles (um id de outro inquilino
  // ou de um funil arquivado simplesmente não casa — defesa em profundidade além do RBAC).
  const pipes = await listPipelines(user);
  const target = pipes.find((p) => p.id === targetPipelineId);
  if (!target) return errResult("Esse funil não existe mais. Atualizamos a tela.");

  const def = await getDefaultPipeline(user);
  // Funil atual EFETIVO: sem funil definido, o contato vive no padrão (igual ao board,
  // que agrupa os sem-funil no padrão). Mover para o próprio funil atual é no-op honesto.
  const currentPipelineId = row.pipelineId ?? def?.id ?? null;
  if (currentPipelineId === target.id) return okResult(`O contato já está no funil "${target.name}".`);

  const targetStages = await listStages(user, target.id, { activeOnly: true });
  if (targetStages.length === 0) {
    return errResult(`O funil "${target.name}" não tem etapas ativas. Configure as etapas antes de mover contatos para ele.`);
  }
  const entry = targetStages[0];

  await db
    .update(patients)
    .set({ pipelineId: target.id, stage: entry.key, lossReason: null })
    .where(and(eq(patients.id, id), tenantFilter(user, patients.companyId, patients.clinicId)));

  const fromName = (currentPipelineId && pipes.find((p) => p.id === currentPipelineId)?.name) || def?.name || "funil padrão";
  await logContactEvent({
    companyId: row.companyId,
    clinicId: row.clinicId,
    patientId: id,
    actor: { id: user.id, name: user.name },
    kind: "stage_change",
    detail: `Contato movido do funil "${fromName}" para "${target.name}" (etapa "${entry.label}").`,
  });

  revalidatePath("/funil");
  revalidatePath(`/pacientes/${id}`);
  return okResult(`Contato movido para o funil "${target.name}".`);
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
    .select({ companyId: patients.companyId, clinicId: patients.clinicId, ownerId: patients.ownerId, lgpdStatus: patients.lgpdStatus })
    .from(patients)
    .where(and(eq(patients.id, id), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  const row = current[0];
  if (!row) return;
  // Contato anonimizado (LGPD): não recebe responsável de CRM — atividade nova num
  // titular apagado. O board já o oculta; rede de segurança para POST direto.
  if (row.lgpdStatus === "anonymized") return;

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
    .select({ id: patients.id, lgpdStatus: patients.lgpdStatus })
    .from(patients)
    .where(and(eq(patients.id, d.id), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  if (!owned[0]) return { error: "Paciente não encontrado." };
  // Contato anonimizado (LGPD): regravar nome/telefone/e-mail/CPF/convênio aqui
  // reintroduziria exatamente o PII que anonymizePatient apagou. As ações clínicas e o
  // setPatientInsurance já barram atividade em anonimizado; este cadastro detalhado é
  // alcançável pela própria tela (canEditDetails não exclui anonimizado) e por POST
  // direto. Recusa com erro visível em vez de aceitar a reidentificação.
  if (owned[0].lgpdStatus === "anonymized") return { error: "Este contato foi anonimizado (LGPD). Os dados cadastrais não podem ser alterados." };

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
    .select({ name: patients.name, companyId: patients.companyId, clinicId: patients.clinicId, lgpdStatus: patients.lgpdStatus })
    .from(patients)
    .where(and(eq(patients.id, parsed.data.id), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  const p = owned[0];
  if (!p) return;
  // Contato anonimizado (LGPD): consentimento fica PERMANENTEMENTE retirado (a
  // anonimização já zera consentStatus=withdrawn — o titular exerceu o apagamento).
  // Sem esta trava, alternar o consentimento de volta para "granted" num titular
  // apagado reabriria o portão `consentStatus === "granted"` que libera TODO envio
  // ao paciente (receita/exame/documento/IA) — reengajamento de um contato congelado.
  // Rede de segurança para POST direto (a ficha anonimizada é somente leitura), e
  // paridade com setPatientStage/setContactOwner neste mesmo arquivo, que já barram
  // anonimizado. Mesma classe de furo de INC 1678/1685/1701.
  if (p.lgpdStatus === "anonymized") return;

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
  // Só id/nome/escopo aqui — os campos do backfill são relidos sob a trava dentro da
  // transação (ver mais abaixo), não deste snapshot pré-transação; nome/escopo bastam
  // para validar acesso e rotular a auditoria/evento no fim.
  const both = await db
    .select({
      id: patients.id,
      name: patients.name,
      companyId: patients.companyId,
      clinicId: patients.clinicId,
      lgpdStatus: patients.lgpdStatus,
    })
    .from(patients)
    .where(and(inArray(patients.id, [survivorId, duplicateId]), tenantFilter(user, patients.companyId, patients.clinicId)));
  const survivor = both.find((x) => x.id === survivorId);
  const duplicate = both.find((x) => x.id === duplicateId);
  if (!survivor || !duplicate) return { error: "Contato não encontrado no seu acesso." };
  // Contato anonimizado (LGPD) não entra em mesclagem, nos DOIS sentidos: (1) mesclar
  // para dentro de um sobrevivente anonimizado faria o backfill reintroduzir no
  // titular apagado o telefone/e-mail/CPF/alergias do duplicado — reidentificação;
  // (2) mesclar um duplicado anonimizado religaria o histórico clínico/financeiro que
  // foi deliberadamente de-identificado (mantido só por retenção legal) a uma pessoa
  // IDENTIFICADA e ainda apagaria a casca anonimizada. Recusa antes de tocar em dados.
  if (survivor.lgpdStatus === "anonymized" || duplicate.lgpdStatus === "anonymized") {
    return { error: "Contato anonimizado (LGPD) não pode ser mesclado." };
  }

  // O backfill dos campos vazios do sobrevivente (preencher com o que só o duplicado
  // tinha — telefone, e-mail, CPF, nascimento e, criticamente, alergias/sinalizadores
  // de risco) é calculado DENTRO da transação, a partir das linhas RELIDAS sob a trava
  // (ver abaixo), não do snapshot `both` pré-transação. Antes, a leitura era a de
  // `both` (sem trava): uma edição concorrente que preenchesse um campo vazio do
  // sobrevivente na janela entre o `both` e a aquisição da trava era SOBRESCRITA pelo
  // valor do duplicado — perda de atualização, justo a classe de corrida que o resto
  // desta função já blinda. keep() é puro e fica aqui para uso no cálculo sob a trava.
  const keep = (v: string | null) => !!(v && v.trim());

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
      .select({ id: patients.id, phone: patients.phone, email: patients.email, document: patients.document, birthDate: patients.birthDate, allergies: patients.allergies, riskFlags: patients.riskFlags, responsibleName: patients.responsibleName, responsiblePhone: patients.responsiblePhone, customValues: patients.customValues })
      .from(patients)
      .where(and(inArray(patients.id, [survivorId, duplicateId]), eq(patients.companyId, survivor.companyId)))
      .for("update");
    const lsurv = live.find((r) => r.id === survivorId);
    const ldup = live.find((r) => r.id === duplicateId);
    if (!lsurv || !ldup) return false;

    // Backfill calculado a partir das linhas TRAVADAS: preenche só onde o sobrevivente
    // está vazio AGORA; NUNCA sobrescreve um valor já preenchido dele (o sobrevivente é
    // a fonte da verdade quando os dois divergem). customValues (JSONB) funde por chave
    // com a mesma regra. Aplicado logo antes do delete do duplicado, então nenhum dado
    // exclusivo do duplicado se perde — e sem clobberar uma edição concorrente do
    // sobrevivente, por ser lido sob a trava desta transação.
    const patch: Partial<typeof patients.$inferInsert> = {};
    if (!keep(lsurv.phone) && keep(ldup.phone)) patch.phone = ldup.phone;
    if (!keep(lsurv.email) && keep(ldup.email)) patch.email = ldup.email;
    if (!keep(lsurv.document) && keep(ldup.document)) patch.document = ldup.document;
    if (!lsurv.birthDate && ldup.birthDate) patch.birthDate = ldup.birthDate;
    if (!keep(lsurv.allergies) && keep(ldup.allergies)) patch.allergies = ldup.allergies;
    if (!keep(lsurv.riskFlags) && keep(ldup.riskFlags)) patch.riskFlags = ldup.riskFlags;
    if (!keep(lsurv.responsibleName) && keep(ldup.responsibleName)) patch.responsibleName = ldup.responsibleName;
    if (!keep(lsurv.responsiblePhone) && keep(ldup.responsiblePhone)) patch.responsiblePhone = ldup.responsiblePhone;
    {
      const sv = (lsurv.customValues ?? {}) as Record<string, string>;
      const dv = (ldup.customValues ?? {}) as Record<string, string>;
      const mergedCv: Record<string, string> = { ...sv };
      let cvChanged = false;
      for (const [k, val] of Object.entries(dv)) {
        if (val != null && val !== "" && (mergedCv[k] == null || mergedCv[k] === "")) {
          mergedCv[k] = val;
          cvChanged = true;
        }
      }
      if (cvChanged) patch.customValues = mergedCv;
    }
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
    // Execuções de automação apontam o contato por contactId (sem FK forte, então
    // NÃO entram no cascade do delete — não há perda de dado — mas tampouco são
    // movidas por ele). Sem reapontar: uma sequência EM ANDAMENTO do duplicado fica
    // presa a um contactId apagado — a cada passo o motor (sequences.ts) relê o
    // paciente por run.contactId, não acha e a sequência morre em silêncio no
    // contato unificado, em vez de continuar; e a deduplicação de inscrição
    // (contactId = paciente, status running) deixa de ver essa execução órfã, então
    // o sobrevivente pode ser reinscrito. Reaponta para manter a sequência viva e o
    // histórico de execuções sob o contato que sobrevive. Seguro quanto ao índice
    // único (companyId, automationId, sourceKey): contactId não faz parte dele.
    await tx.update(automationRuns).set({ contactId: survivorId }).where(eq(automationRuns.contactId, duplicateId));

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
    .select({ companyId: patients.companyId, clinicId: patients.clinicId, lgpdStatus: patients.lgpdStatus })
    .from(patients)
    .where(and(eq(patients.id, parsed.data.id), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  const p = owned[0];
  if (!p) return { error: "Paciente não encontrado." };
  // Contato anonimizado (LGPD): uma anotação de texto livre quase sempre traz dado
  // pessoal do titular (nome, queixa, combinado) e é atividade NOVA no histórico —
  // justo o que a anonimização congela. Espelha o bloqueio de novos encaminhamentos
  // (referrals.ts) e das ações clínicas. Recusa com mensagem visível (toast no cliente).
  if (p.lgpdStatus === "anonymized") return { error: "Este contato foi anonimizado (LGPD). Não é possível adicionar anotações." };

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
// Resultado discriminado: mover um cartão no funil é otimista no cliente (o
// quadro já mostra o destino). Se o servidor recusar — etapa de destino que já
// não existe no funil, ou contato que saiu do acesso (apagado/mesclado numa
// outra aba) — o cliente precisa saber para desfazer a posição otimista, em vez
// de toastar "movido" sobre um movimento que não aconteceu (§52 sem sucesso falso).
export type ReorderResult = { ok: true } | { ok: false; error: string };

export async function reorderPatients(formData: FormData): Promise<ReorderResult> {
  const user = await requireUser();
  await assertCap(user, "crm.view");
  let parsedIds: unknown;
  try {
    parsedIds = JSON.parse(String(formData.get("ids") ?? "[]"));
  } catch {
    return { ok: false, error: "Não foi possível mover o contato. Atualize a página e tente de novo." };
  }
  const parsed = reorderSchema.safeParse({
    id: formData.get("id"),
    stage: formData.get("stage"),
    ids: parsedIds,
    reason: formData.get("reason") ?? undefined,
  });
  if (!parsed.success) return { ok: false, error: "Movimento inválido. Atualizamos a tela." };

  const { id, stage, ids } = parsed.data;
  const reason = (parsed.data.reason ?? "").trim().slice(0, 120);

  // Estado atual do cartão (no escopo do inquilino) para registrar a transição e
  // decidir o motivo da perda — igual ao setPatientStage, para o board e o 360
  // gravarem a mesma coisa.
  const [row] = await db
    .select({ stage: patients.stage, companyId: patients.companyId, clinicId: patients.clinicId, pipelineId: patients.pipelineId, lossReason: patients.lossReason, lgpdStatus: patients.lgpdStatus })
    .from(patients)
    .where(and(eq(patients.id, id), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  if (!row) return { ok: false, error: "Esse contato não está mais disponível. Atualizamos a tela." };
  // Contato anonimizado (LGPD): este é o mesmo movimento de etapa do setPatientStage,
  // só que pelo arraste. O board já exclui anonimizados (funil/page.tsx ne lgpdStatus),
  // então o cartão nem aparece; mas por POST direto mover a etapa, regravar lossReason e
  // logar um stage_change seria atividade NOVA de CRM num titular apagado. Recusa com
  // resultado discriminado para o cliente desfazer a posição otimista (paridade com
  // setPatientStage, §52 sem sucesso falso).
  if (row.lgpdStatus === "anonymized") return { ok: false, error: "Este contato foi anonimizado (LGPD) e não pode ser movido no funil. Atualizamos a tela." };

  // Valida o destino no FUNIL DO CONTATO (padrão quando sem funil), não na empresa
  // inteira: as chaves são únicas por funil, então uma chave válida de OUTRO funil
  // passaria aqui e deixaria o cartão órfão no board. O kind do destino (perda ou não,
  // §6.2/§442) sai da mesma leitura.
  const pipelineId = row.pipelineId ?? (await getDefaultPipeline(user))?.id ?? null;
  const stagesOfPipeline = pipelineId ? await activeStagesForPipeline(user.companyId, pipelineId) : new Map<string, string>();
  if (!stagesOfPipeline.has(stage)) return { ok: false, error: "Essa etapa não existe mais no funil. Atualizamos a tela." };
  const targetKind = stagesOfPipeline.get(stage) ?? null;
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
  return { ok: true };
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
