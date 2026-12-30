"use server";

import { z } from "zod";
import { and, eq, isNull, or } from "drizzle-orm";
import { headers } from "next/headers";
import { db } from "@/db";
import { clinics, patients } from "@/db/schema";
import { tenantSuspended } from "@/lib/entitlements";
import { withContactLock } from "@/lib/inbox/contact-lock";
import { logContactEvent } from "@/lib/contact-events";
import { emitNotification } from "@/lib/notify";
import { rateLimit, clientIp } from "@/lib/rate-limit";
import { defaultIntakeStageKey, resolveLeadTarget } from "@/lib/pipelines-server";
import { resolveInboundAssignment } from "@/lib/assignment-server";
import { enqueueCapiEvent } from "@/lib/marketing/capi";

const LEAD_SOURCE = "Formulário de captação";
const onlyDigits = (s: string) => s.replace(/\D+/g, "");

// Resolve a clínica pública de captação pelo slug (captação de leads ativa). Sem
// usuário autenticado — defesa em profundidade: a página já esconde o formulário,
// isto barra um POST tardio ou de um inquilino suspenso.
async function loadLeadClinicBySlug(slug: string) {
  const rows = await db
    .select({ id: clinics.id, companyId: clinics.companyId, name: clinics.name, publicLeadForm: clinics.publicLeadForm, leadPipelineId: clinics.publicLeadPipelineId, leadStageKey: clinics.publicLeadStageKey })
    .from(clinics)
    .where(eq(clinics.publicSlug, slug))
    .limit(1);
  const c = rows[0];
  if (!c || !c.publicLeadForm) return null;
  if (await tenantSuspended(c.companyId)) return null;
  return c;
}

const leadSchema = z.object({
  slug: z.string().min(1),
  name: z.string().trim().min(2, "Informe seu nome completo.").max(160),
  phone: z.string().trim().min(8, "Informe um telefone válido.").max(40),
  email: z.string().trim().email("E-mail inválido.").optional().or(z.literal("")),
  // Mensagem/interesse opcional: entra na linha do tempo do contato para a equipe
  // saber o que a pessoa procura antes do primeiro atendimento.
  message: z.string().trim().max(1000).optional().or(z.literal("")),
  // Rastreio de campanha (spec 2): preenchidos a partir dos parâmetros do link
  // público (utm_source/utm_medium → channel, utm_campaign → campaign). Opcionais e
  // limitados; nunca exibidos ao visitante, só gravados no contato.
  channel: z.string().trim().max(120).optional().or(z.literal("")),
  campaign: z.string().trim().max(120).optional().or(z.literal("")),
});

export type PublicLeadState = { ok?: boolean; error?: string } | undefined;

// Captação pública de lead (plano §2): sem login, valida a clínica pública, casa
// ou cria UM único contato (lead) por telefone/e-mail dentro da clínica e registra
// o interesse na linha do tempo. Não marca horário nem cobra — só alimenta o funil.
export async function submitLead(_prev: PublicLeadState, formData: FormData): Promise<PublicLeadState> {
  // Endpoint público e sem login: um teto generoso por IP contém spam/scripts sem
  // atrapalhar uma pessoa real (que envia uma ou duas vezes). Verificado ANTES do
  // parse para conter também envios malformados.
  const ip = clientIp(await headers());
  const rl = rateLimit(`publicLead:${ip}`, 15, 5 * 60_000);
  if (!rl.ok) return { error: "Muitas tentativas. Aguarde alguns minutos e tente novamente." };

  const parsed = leadSchema.safeParse({
    slug: formData.get("slug"),
    name: formData.get("name"),
    phone: formData.get("phone"),
    email: formData.get("email") || "",
    message: formData.get("message") || "",
    channel: formData.get("channel") || "",
    campaign: formData.get("campaign") || "",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  const data = parsed.data;

  const clinic = await loadLeadClinicBySlug(data.slug);
  if (!clinic) return { error: "Esta página não está disponível. Entre em contato com a clínica." };
  const companyId = clinic.companyId;
  const clinicId = clinic.id;

  const phone = onlyDigits(data.phone);
  if (phone.length < 8) return { error: "Informe um telefone válido." };
  const email = (data.email || "").toLowerCase();
  const message = (data.message || "").trim();
  const channel = (data.channel || "").trim().toLowerCase() || null;
  const campaign = (data.campaign || "").trim() || null;

  // Destino do lead (spec 2 "chosen pipeline and stage"): se a clínica configurou um
  // funil + etapa de captação E essa etapa ainda existe e está ativa naquele funil,
  // cai lá; senão degrada para o funil padrão + 1a etapa (nunca numa etapa órfã).
  let targetPipelineId: string | null = null;
  let stageKey: string | null = null;
  if (clinic.leadPipelineId && clinic.leadStageKey) {
    const valid = await resolveLeadTarget(companyId, clinic.leadPipelineId, clinic.leadStageKey);
    if (valid) {
      targetPipelineId = clinic.leadPipelineId;
      stageKey = clinic.leadStageKey;
    }
  }
  if (!stageKey) {
    // Padrão: etapa de entrada REAL do funil padrão (não a chave fixa "lead", que a
    // empresa pode ter renomeado/arquivado — o que faria o lead sumir do board).
    stageKey = await defaultIntakeStageKey(companyId);
    targetPipelineId = null;
  }

  // Casa um contato existente por telefone OU e-mail dentro da clínica; senão cria
  // um único lead novo — sem duplicar (mesma regra do agendamento público). Sob o
  // advisory lock por (empresa, telefone): dois envios concorrentes do MESMO contato
  // novo não criam dois leads (o 2o espera e reaproveita). Um contato já existente
  // NÃO é rebaixado de etapa — só registra o novo interesse.
  const resolved = await withContactLock(companyId, `wa:${phone}`, async (tx) => {
    const matchConds = [eq(patients.phone, phone)];
    if (email) matchConds.push(eq(patients.email, email));
    const existing = await tx
      .select({ id: patients.id })
      .from(patients)
      .where(and(eq(patients.companyId, companyId), eq(patients.clinicId, clinicId), or(...matchConds)!))
      .limit(1);
    if (existing[0]) return { patientId: existing[0].id, isNew: false };
    const [created] = await tx
      .insert(patients)
      .values({ companyId, clinicId, name: data.name.trim(), phone, email: email || null, pipelineId: targetPipelineId, stage: stageKey, source: LEAD_SOURCE, sourceChannel: channel, sourceCampaign: campaign })
      .returning({ id: patients.id });
    return { patientId: created.id, isNew: true };
  });

  // Distribuição de leads (spec 2 "distribute contacts across a team"): um lead novo
  // capturado por página pública não tem conversa (a regra de inbox nunca dispara),
  // então aplicamos aqui a MESMA regra de atribuição (manual/rodízio/fixo) para dar um
  // responsável. Sem canal → fila geral da empresa. Fora do lock de contato (o rodízio
  // tem o próprio lock "assignment"); só para o contato novo e só se ainda não tem
  // dono. Manual devolve null → fica sem responsável até alguém assumir (igual ao inbox).
  if (resolved.isNew) {
    try {
      const { assigneeId } = await resolveInboundAssignment(companyId, null, { businessTeamId: null, afterTeamId: null });
      if (assigneeId) {
        const done = await db
          .update(patients)
          .set({ ownerId: assigneeId })
          .where(and(eq(patients.id, resolved.patientId), eq(patients.companyId, companyId), isNull(patients.ownerId)))
          .returning({ id: patients.id });
        // Avisa o responsável que recebeu um lead novo (§13 "avisos de atribuição";
        // §2 "distribuir contatos pela equipe"). Sem conversa no inbox, o evento
        // new_conversation nunca dispara — sem este aviso a distribuição seria
        // silenciosa e o lead ficaria parado até alguém olhar o funil por acaso.
        // Só quando o UPDATE de fato atribuiu (RETURNING não-vazio): se o contato já
        // tinha dono, nada muda e não se inventa um aviso. Idempotente pela dedupeKey.
        // Best-effort: emitNotification nunca lança, mas o try externo já cobre.
        if (done[0]) {
          await emitNotification({
            userId: assigneeId,
            companyId,
            clinicId,
            event: "new_lead",
            title: "Novo lead atribuído a você",
            body: `${data.name.trim()} deixou o contato pela página de captação.`,
            href: `/pacientes/${resolved.patientId}`,
            entityType: "patient",
            entityId: resolved.patientId,
            dedupeKey: `new_lead:${resolved.patientId}`,
          });
        }
      }
    } catch {
      // Best-effort: uma falha na distribuição nunca derruba a captação do lead.
    }
  }

  // Fase 7 §1.5: atribuição de anúncios (Meta CAPI). Um lead NOVO capturado pela
  // página pública é a conversão "Lead" canônica de um anúncio (o formulário até
  // carrega utm_source/utm_campaign no channel/campaign) — mesma paridade do
  // agendamento online, que já enfileira "Lead" para contato novo. Sem isto, a
  // atribuição do anúncio existia no caminho de agendamento mas faltava justamente
  // no principal caminho de captação de lead. Só para contato novo (evita conversão
  // inflada por reenvio de quem já existe). Best-effort: enqueueCapiEvent nunca lança
  // e só age se o CAPI estiver conectado.
  if (resolved.isNew) await enqueueCapiEvent(companyId, { eventName: "Lead", patientId: resolved.patientId, sourceType: "contact", sourceId: resolved.patientId });

  // Linha do tempo do contato: registra a chegada e o interesse informado, para a
  // equipe atender com contexto. Best-effort — nunca derruba a captação.
  const detail = resolved.isNew
    ? `Novo lead pela página pública de captação.${message ? ` Interesse: "${message}"` : ""}`
    : `Contato existente enviou o formulário público de captação.${message ? ` Interesse: "${message}"` : ""}`;
  await logContactEvent({
    companyId,
    clinicId,
    patientId: resolved.patientId,
    actor: { id: null, name: LEAD_SOURCE },
    kind: "note",
    detail,
  });

  return { ok: true };
}
