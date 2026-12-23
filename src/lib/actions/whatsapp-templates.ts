"use server";

import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { whatsappTemplates } from "@/db/schema";
import { requireUser, assertCap } from "@/lib/guard";
import { canManageIntegrations } from "@/lib/integrations";
import { providerSubmitTemplate } from "@/lib/whatsapp/provider";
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

  const channel = await defaultConnectedChannel(user);
  const mode = channel?.mode ?? "sandbox";
  const result = await providerSubmitTemplate({ mode }, { name: t.name, category: t.category, language: t.language, bodyText: t.bodyText });
  const now = new Date();
  await db
    .update(whatsappTemplates)
    .set({
      status: result.status,
      statusDetail: result.detail,
      submittedAt: now,
      approvedAt: result.status === "approved" ? now : null,
    })
    .where(eq(whatsappTemplates.id, t.id));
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
  await db.delete(whatsappTemplates).where(eq(whatsappTemplates.id, rows[0].id));
  await logAudit(user, { action: "whatsapp.template.delete", targetType: "whatsapp_template", targetLabel: rows[0].name, detail: `Removeu o modelo "${rows[0].name}".` });
  // Sem redirect: o botão cliente confirma, dá o aviso e atualiza a página no lugar.
  revalidatePath(base);
}
