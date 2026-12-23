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
import type { AiChannelMode } from "@/db/schema";

const AI = "ai.view" as const;

function audit(user: CurrentUser) {
  return { id: user.id, name: user.name, companyId: user.companyId };
}

// Confirma que um agente pertence ao tenant (senão descarta o id).
async function tenantAgent(user: CurrentUser, id: string | null): Promise<string | null> {
  if (!id) return null;
  const [row] = await db
    .select({ id: aiAgents.id })
    .from(aiAgents)
    .where(and(eq(aiAgents.id, id), tenantFilter(user, aiAgents.companyId, aiAgents.clinicId)))
    .limit(1);
  return row?.id ?? null;
}
async function tenantFlow(user: CurrentUser, id: string | null): Promise<string | null> {
  if (!id) return null;
  const [row] = await db
    .select({ id: chatbotFlows.id })
    .from(chatbotFlows)
    .where(and(eq(chatbotFlows.id, id), tenantFilter(user, chatbotFlows.companyId, chatbotFlows.clinicId)))
    .limit(1);
  return row?.id ?? null;
}

// Resolve o alvo (agente/fluxo) conforme o que o modo exige; zera o que não se
// aplica, para a linha não guardar referências órfãs.
async function resolveCell(user: CurrentUser, mode: AiChannelMode, agentId: string | null, flowId: string | null) {
  const def = modeByKey[mode];
  return {
    agentId: def?.needsAgent ? await tenantAgent(user, agentId) : null,
    flowId: def?.needsFlow ? await tenantFlow(user, flowId) : null,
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

  const b = await resolveCell(user, businessMode, strOrNull(formData.get("businessAgentId")), strOrNull(formData.get("businessFlowId")));
  const a = await resolveCell(user, afterMode, strOrNull(formData.get("afterAgentId")), strOrNull(formData.get("afterFlowId")));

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
