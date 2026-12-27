"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { aiChannelAssignments, aiAgents, chatbotFlows } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { isMode, isChannel, modeByKey, modeLabel, channelLabel } from "@/lib/ai-channels";
import { okResult, errResult, type FormResult } from "@/lib/form-result";
import type { CurrentUser } from "@/lib/auth";
import type { AiChannelMode, AiUsageChannel } from "@/db/schema";

const AI = "ai.view" as const;

// Canais cujo inbound executa a assistente automaticamente HOJE. Só o WhatsApp
// dispara o runtime de IA/menu na entrada (runInboundAgent/runMenuChatbot em
// whatsapp/inbound.ts; runtime.ts fixa channel="whatsapp"). Instagram e e-mail
// entram no MESMO inbox, mas o handler de entrada deles ainda não chama o runtime,
// então são atendidos pela fila humana. Sem este guarda, atribuir um modo
// automático (IA/menu/revisão) a esses canais gravaria uma cobertura "configurada
// e muda": passaria pelos guardas de publicação/alvo, devolveria "salvo" e
// mostraria o selo de IA ativa, mas nunca responderia — exatamente a falha que
// esta ação se esforça para impedir. Recusamos com uma explicação honesta.
const RUNTIME_CHANNELS: AiUsageChannel[] = ["whatsapp"];
const isAutomatedMode = (m: AiChannelMode) => !!(modeByKey[m]?.needsAgent || modeByKey[m]?.needsFlow);

function audit(user: CurrentUser) {
  return { id: user.id, name: user.name, companyId: user.companyId };
}

// Confirma que um agente pertence ao tenant (senão descarta o id) e diz se ele
// está PUBLICADO — o runtime só dispara com status "published" e publishedVersion>0
// (ai/runtime.ts), então o estado de publicação importa para a atribuição.
async function tenantAgent(user: CurrentUser, id: string | null): Promise<{ id: string; live: boolean } | null> {
  if (!id) return null;
  const [row] = await db
    .select({ id: aiAgents.id, status: aiAgents.status, publishedVersion: aiAgents.publishedVersion })
    .from(aiAgents)
    .where(and(eq(aiAgents.id, id), tenantFilter(user, aiAgents.companyId, aiAgents.clinicId)))
    .limit(1);
  if (!row) return null;
  return { id: row.id, live: row.status === "published" && row.publishedVersion > 0 };
}
async function tenantFlow(user: CurrentUser, id: string | null): Promise<{ id: string; live: boolean } | null> {
  if (!id) return null;
  const [row] = await db
    .select({ id: chatbotFlows.id, status: chatbotFlows.status, publishedVersion: chatbotFlows.publishedVersion })
    .from(chatbotFlows)
    .where(and(eq(chatbotFlows.id, id), tenantFilter(user, chatbotFlows.companyId, chatbotFlows.clinicId)))
    .limit(1);
  if (!row) return null;
  return { id: row.id, live: row.status === "published" && row.publishedVersion > 0 };
}

// Resolve o alvo (agente/fluxo) conforme o que o modo exige; zera o que não se
// aplica, para a linha não guardar referências órfãs. Carrega também o estado de
// publicação (live) para o chamador recusar atribuir um alvo que nunca rodaria.
async function resolveCell(user: CurrentUser, mode: AiChannelMode, agentId: string | null, flowId: string | null) {
  const def = modeByKey[mode];
  const agent = def?.needsAgent ? await tenantAgent(user, agentId) : null;
  const flow = def?.needsFlow ? await tenantFlow(user, flowId) : null;
  return {
    agentId: agent?.id ?? null,
    agentLive: agent?.live ?? false,
    flowId: flow?.id ?? null,
    flowLive: flow?.live ?? false,
  };
}

export async function saveChannelAssignment(
  _prev: FormResult,
  formData: FormData,
): Promise<FormResult> {
  const user = await requireUser();
  await assertCap(user, AI);

  const channel = String(formData.get("channel") ?? "");
  if (!isChannel(channel)) return errResult("Canal inválido.");

  const bModeRaw = String(formData.get("businessMode") ?? "");
  const aModeRaw = String(formData.get("afterMode") ?? "");
  const businessMode: AiChannelMode = isMode(bModeRaw) ? bModeRaw : "unassigned";
  const afterMode: AiChannelMode = isMode(aModeRaw) ? aModeRaw : "unassigned";

  // Só o WhatsApp roda a assistente na entrada hoje. Recusa um modo automático em
  // Instagram/e-mail antes de gravar: senão a cobertura ficaria "ativa" na tela e
  // muda na prática. Modos sem automação (Sem definição / Só humano) seguem
  // válidos — é o que de fato acontece: cai na fila humana.
  if (!RUNTIME_CHANNELS.includes(channel) && (isAutomatedMode(businessMode) || isAutomatedMode(afterMode))) {
    return errResult(`Por enquanto, só o WhatsApp responde automaticamente. ${channelLabel[channel]} entra no mesmo inbox, mas é atendido pela fila humana — use "Só humano" ou "Sem definição" aqui.`);
  }

  const b = await resolveCell(user, businessMode, strOrNull(formData.get("businessAgentId")), strOrNull(formData.get("businessFlowId")));
  const a = await resolveCell(user, afterMode, strOrNull(formData.get("afterAgentId")), strOrNull(formData.get("afterFlowId")));

  // Um modo que exige agente/fluxo precisa de um alvo válido. Sem este guarda, um
  // modo de IA (ou de fluxo) salvo com o alvo em branco gravaria uma cobertura
  // quebrada — o canal pareceria configurado mas rodaria sem agente — e ainda
  // devolveria "salvo". Recusa e explica em vez de mentir sucesso. (resolveCell já
  // zerou um id de outro tenant, então isto também cobre adulteração do id.)
  if (modeByKey[businessMode]?.needsAgent && !b.agentId) return errResult("Escolha um agente para o horário comercial.");
  if (modeByKey[businessMode]?.needsFlow && !b.flowId) return errResult("Escolha um fluxo para o horário comercial.");
  if (modeByKey[afterMode]?.needsAgent && !a.agentId) return errResult("Escolha um agente para fora do horário.");
  if (modeByKey[afterMode]?.needsFlow && !a.flowId) return errResult("Escolha um fluxo para fora do horário.");

  // O alvo precisa estar PUBLICADO: o runtime só responde com um agente/fluxo
  // publicado (status "published" + versão em produção). Sem este guarda, atribuir
  // um rascunho gravava uma cobertura que parece ativa mas nunca responde — o canal
  // ficava "configurado" e mudo. Recusa e diz para publicar antes.
  if (modeByKey[businessMode]?.needsAgent && !b.agentLive) return errResult("O agente do horário comercial ainda não está publicado. Publique-o antes de atribuí-lo ao canal.");
  if (modeByKey[businessMode]?.needsFlow && !b.flowLive) return errResult("O fluxo do horário comercial ainda não está publicado. Publique-o antes de atribuí-lo ao canal.");
  if (modeByKey[afterMode]?.needsAgent && !a.agentLive) return errResult("O agente de fora do horário ainda não está publicado. Publique-o antes de atribuí-lo ao canal.");
  if (modeByKey[afterMode]?.needsFlow && !a.flowLive) return errResult("O fluxo de fora do horário ainda não está publicado. Publique-o antes de atribuí-lo ao canal.");

  await db
    .insert(aiChannelAssignments)
    .values({
      companyId: user.companyId,
      channel,
      businessMode,
      businessAgentId: b.agentId,
      businessFlowId: b.flowId,
      afterMode,
      afterAgentId: a.agentId,
      afterFlowId: a.flowId,
      updatedBy: user.id,
      updatedByName: user.name,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [aiChannelAssignments.companyId, aiChannelAssignments.channel],
      set: {
        businessMode,
        businessAgentId: b.agentId,
        businessFlowId: b.flowId,
        afterMode,
        afterAgentId: a.agentId,
        afterFlowId: a.flowId,
        updatedBy: user.id,
        updatedByName: user.name,
        updatedAt: new Date(),
      },
    });

  await logAudit(audit(user), {
    action: "ai.channel.assign",
    targetType: "ai_channel",
    targetLabel: channelLabel[channel],
    detail: `Definiu a cobertura de ${channelLabel[channel]}: comercial = ${modeLabel(businessMode)}, fora do horário = ${modeLabel(afterMode)}`,
  });
  revalidatePath("/ia/canais");
  return okResult(`Cobertura de ${channelLabel[channel]} salva.`);
}

function strOrNull(v: FormDataEntryValue | null): string | null {
  const s = v == null ? "" : String(v);
  return s.trim() === "" ? null : s;
}
