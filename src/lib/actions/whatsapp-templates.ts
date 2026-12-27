"use server";

import { z } from "zod";
import { and, eq, inArray, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { whatsappTemplates, campaigns } from "@/db/schema";
import { requireUser, assertCap } from "@/lib/guard";
import { canManageIntegrations } from "@/lib/integrations";
import { providerSubmitTemplate } from "@/lib/whatsapp/provider";
import { checkTemplateVars } from "@/lib/whatsapp/template-vars";
import { defaultConnectedChannel } from "@/lib/whatsapp/channels";
import { logAudit } from "@/lib/audit";

const base = "/configuracoes/whatsapp/modelos";
const ret = (err?: string) => redirect(`${base}${err ? `?err=${err}` : "?ok=1"}`);

async function guard() {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  if (!canManageIntegrations(user.role)) redirect("/sem-permissao");
  return user;
}

const createSchema = z.object({
  name: z
    .string()
    .trim()
    .min(3)
    .max(60)
    .regex(/^[a-z0-9_]+$/, "nome"), // padrão da Meta: minúsculas, números e _
  category: z.enum(["utility", "marketing", "authentication"]),
  bodyText: z.string().trim().min(5).max(1024),
});

// Cria um modelo (rascunho). O nome segue o padrão da Meta (minúsculas, _).
export async function createTemplate(formData: FormData): Promise<void> {
  const user = await guard();
  const parsed = createSchema.safeParse({
    name: String(formData.get("name") ?? "").trim().toLowerCase(),
    category: formData.get("category") ?? "utility",
    bodyText: formData.get("bodyText"),
  });
  if (!parsed.success) return ret("dados");
  const d = parsed.data;

  // Variáveis {{n}} válidas (sequenciais, começando em 1) — senão a Meta recusa.
  const varCheck = checkTemplateVars(d.bodyText);
  if (!varCheck.ok) return ret("variaveis");

  const dup = await db
    .select({ id: whatsappTemplates.id })
    .from(whatsappTemplates)
    .where(and(eq(whatsappTemplates.companyId, user.companyId), eq(whatsappTemplates.name, d.name)))
    .limit(1);
  if (dup[0]) return ret("nome");

  await db.insert(whatsappTemplates).values({
    companyId: user.companyId,
    name: d.name,
    category: d.category,
    bodyText: d.bodyText,
    status: "draft",
  });
  await logAudit(user, { action: "whatsapp.template.create", targetType: "whatsapp_template", targetLabel: d.name, detail: `Criou o modelo "${d.name}".` });
  revalidatePath(base);
  ret();
}

const idSchema = z.object({ id: z.string().uuid() });

// Submete um modelo para aprovação. Sandbox aprova na hora; live fica pendente.
export async function submitTemplate(formData: FormData): Promise<void> {
  const user = await guard();
  const parsed = idSchema.safeParse({ id: formData.get("id") });
  if (!parsed.success) return;
  const rows = await db
    .select()
    .from(whatsappTemplates)
    .where(and(eq(whatsappTemplates.id, parsed.data.id), eq(whatsappTemplates.companyId, user.companyId)))
    .limit(1);
  const t = rows[0];
  if (!t) return;
  // Modelo já APROVADO não se reenvia: na revisão da Meta (live) ele voltaria para
  // "pending", desaprovando um modelo do qual campanhas agendadas/em envio dependem
  // — a mesma quebra que o deleteTemplate barra. A UI já esconde o botão para
  // aprovados; o servidor fecha o furo (POST forjado, ou corrida entre o render da
  // página e o clique caso o modelo tenha sido aprovado nesse meio-tempo).
  if (t.status === "approved") return ret("estado");

  // Pré-reivindica a submissão ATOMICAMENTE antes de chamar o provedor: só um modelo
  // "draft"/"rejected" pode submeter, e a reivindicação o marca "pending" condicionada
  // ao status observado + RETURNING. O guard de leitura acima e a escrita final por id
  // (sem condição) deixavam dois furos: (1) duplo-clique/corrida chamava
  // providerSubmitTemplate DUAS vezes — duas submissões reais à Meta no modo live — e
  // auditava duas vezes; (2) se o modelo fosse APROVADO por uma submissão concorrente
  // entre a leitura e a escrita, o UPDATE incondicional sobrescrevia "approved" com o
  // resultado desta (ex.: "pending"), desaprovando um modelo do qual campanhas dependem
  // — exatamente a quebra que o comentário acima teme. Agora "pending" (em análise) é um
  // estado em-voo que bloqueia uma segunda submissão até o resultado chegar.
  const claimed = await db
    .update(whatsappTemplates)
    .set({ status: "pending", statusDetail: "Enviando para análise...", submittedAt: new Date(), approvedAt: null })
    .where(and(eq(whatsappTemplates.id, t.id), eq(whatsappTemplates.companyId, user.companyId), inArray(whatsappTemplates.status, ["draft", "rejected"])))
    .returning({ id: whatsappTemplates.id });
  if (!claimed[0]) return ret("estado"); // já pendente/aprovado: não re-submete

  let result: Awaited<ReturnType<typeof providerSubmitTemplate>>;
  try {
    const channel = await defaultConnectedChannel(user);
    const mode = channel?.mode ?? "sandbox";
    result = await providerSubmitTemplate({ mode }, { name: t.name, category: t.category, language: t.language, bodyText: t.bodyText });
  } catch {
    // Provedor falhou: devolve o modelo a um estado re-submetível em vez de deixá-lo
    // preso em "pending" sem resultado, e não audita um envio que não ocorreu.
    await db
      .update(whatsappTemplates)
      .set({ status: "rejected", statusDetail: "Falha ao enviar ao provedor. Tente novamente.", approvedAt: null })
      .where(and(eq(whatsappTemplates.id, t.id), eq(whatsappTemplates.status, "pending")));
    revalidatePath(base);
    return ret("provedor");
  }
  const now = new Date();
  // Grava o resultado SOBRE a reivindicação "pending" (condiciona a status="pending"
  // para não pisar numa transição posterior do mesmo modelo).
  await db
    .update(whatsappTemplates)
    .set({
      status: result.status,
      statusDetail: result.detail,
      submittedAt: now,
      approvedAt: result.status === "approved" ? now : null,
    })
    .where(and(eq(whatsappTemplates.id, t.id), eq(whatsappTemplates.status, "pending")));
  await logAudit(user, { action: "whatsapp.template.submit", targetType: "whatsapp_template", targetLabel: t.name, detail: `Enviou o modelo "${t.name}" para aprovação (${result.status}).` });
  revalidatePath(base);
  ret();
}

export async function deleteTemplate(formData: FormData): Promise<void> {
  const user = await guard();
  const parsed = idSchema.safeParse({ id: formData.get("id") });
  if (!parsed.success) return;
  const rows = await db
    .select({ id: whatsappTemplates.id, name: whatsappTemplates.name })
    .from(whatsappTemplates)
    .where(and(eq(whatsappTemplates.id, parsed.data.id), eq(whatsappTemplates.companyId, user.companyId)))
    .limit(1);
  if (!rows[0]) return;

  // §5.3: um broadcast de WhatsApp exige um modelo APROVADO (createAndSendCampaign
  // obriga). A FK campaigns.templateId é ON DELETE SET NULL, então apagar o modelo
  // aqui não quebra a tabela — mas uma campanha AGENDADA/EM ENVIO que ainda o
  // referencia ficaria sem modelo e, no disparo, cairia para texto livre (kind:text),
  // que a Meta recusa fora da janela de 24h (um broadcast é sempre frio). O envio
  // falharia silenciosamente. Bloqueamos a remoção enquanto houver campanha não
  // concluída usando o modelo, com um aviso que diz o que fazer.
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(campaigns)
    .where(
      and(
        eq(campaigns.companyId, user.companyId),
        eq(campaigns.templateId, rows[0].id),
        inArray(campaigns.status, ["scheduled", "sending"]),
      ),
    );
  if (n > 0) return ret("emuso");

  // DELETE condicionado via RETURNING: sem ele, um duplo-clique (ou dois admins ao
  // mesmo tempo) passava ambos pela checagem de uso e gravava duas trilhas "Removeu o
  // modelo" (o 2o DELETE não apaga nada). Só o vencedor audita — mesmo padrão dos
  // demais deletes gated (quick-replies, reminders, segments).
  const removed = await db
    .delete(whatsappTemplates)
    .where(eq(whatsappTemplates.id, rows[0].id))
    .returning({ id: whatsappTemplates.id });
  if (!removed[0]) return ret();
  await logAudit(user, { action: "whatsapp.template.delete", targetType: "whatsapp_template", targetLabel: rows[0].name, detail: `Removeu o modelo "${rows[0].name}".` });
  revalidatePath(base);
  ret();
}
