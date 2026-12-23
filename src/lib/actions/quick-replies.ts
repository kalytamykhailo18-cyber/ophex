"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { quickReplies } from "@/db/schema";
import { requireUser, assertCap } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { canManageShared, canEditReply, slugifyShortcut } from "@/lib/quick-replies";
import { shortcutExists } from "@/lib/quick-replies-server";
import { okResult, errResult, type FormResult } from "@/lib/form-result";

const CFG = "/configuracoes/respostas";
const text = (fd: FormData, k: string, max = 2000) => String(fd.get(k) ?? "").trim().slice(0, max);

export async function createQuickReply(_prev: FormResult, formData: FormData): Promise<FormResult> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const scope = text(formData, "scope", 10) === "shared" ? "shared" : "personal";
  if (scope === "shared" && !canManageShared(user.role)) redirect("/sem-permissao");

  const shortcut = slugifyShortcut(text(formData, "shortcut", 50));
  const body = text(formData, "body", 2000);
  if (!shortcut || !body) return errResult("Informe o atalho e o texto da resposta.");
  if (await shortcutExists(user, scope, shortcut)) return errResult("Já existe uma resposta com esse atalho neste escopo. Escolha outro.");

  await db.insert(quickReplies).values({
    companyId: user.companyId,
    scope,
    ownerId: scope === "personal" ? user.id : null,
    folder: text(formData, "folder", 60) || null,
    shortcut,
    title: text(formData, "title", 120) || null,
    body,
    attachmentLabel: text(formData, "attachmentLabel", 120) || null,
    attachmentUrl: text(formData, "attachmentUrl", 500) || null,
  });
  await logAudit(user, { action: "quick_reply.create", targetType: "quick_reply", targetLabel: shortcut, detail: `Criou a resposta rápida "/${shortcut}" (${scope === "shared" ? "compartilhada" : "pessoal"}).` });
  revalidatePath(CFG);
  return okResult("Resposta adicionada.");
}

export async function updateQuickReply(_prev: FormResult, formData: FormData): Promise<FormResult> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const id = String(formData.get("id") ?? "");
  const [r] = await db.select().from(quickReplies).where(and(eq(quickReplies.id, id), eq(quickReplies.companyId, user.companyId))).limit(1);
  if (!r || !canEditReply(r, user)) return errResult("Não foi possível salvar esta resposta.");

  const shortcut = slugifyShortcut(text(formData, "shortcut", 50)) || r.shortcut;
  const body = text(formData, "body", 2000) || r.body;
  if (await shortcutExists(user, r.scope as "shared" | "personal", shortcut, id)) return errResult("Já existe uma resposta com esse atalho neste escopo. Escolha outro.");

  await db
    .update(quickReplies)
    .set({
      shortcut,
      body,
      folder: text(formData, "folder", 60) || null,
      title: text(formData, "title", 120) || null,
      attachmentLabel: text(formData, "attachmentLabel", 120) || null,
      attachmentUrl: text(formData, "attachmentUrl", 500) || null,
      updatedAt: new Date(),
    })
    .where(eq(quickReplies.id, id));
  await logAudit(user, { action: "quick_reply.update", targetType: "quick_reply", targetId: id, targetLabel: shortcut, detail: `Editou a resposta rápida "/${shortcut}".` });
  revalidatePath(CFG);
  return okResult("Alterações salvas.");
}

export async function deleteQuickReply(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const id = String(formData.get("id") ?? "");
  const [r] = await db.select().from(quickReplies).where(and(eq(quickReplies.id, id), eq(quickReplies.companyId, user.companyId))).limit(1);
  if (!r || !canEditReply(r, user)) return;
  await db.delete(quickReplies).where(eq(quickReplies.id, id));
  await logAudit(user, { action: "quick_reply.delete", targetType: "quick_reply", targetId: id, targetLabel: r.shortcut, detail: `Removeu a resposta rápida "/${r.shortcut}".` });
  // Sem redirect: o botão cliente confirma, dá o aviso e atualiza a página no lugar.
  revalidatePath(CFG);
}
