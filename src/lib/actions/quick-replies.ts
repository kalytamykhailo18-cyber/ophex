"use server";

import { and, eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { quickReplies } from "@/db/schema";
import { requireUser, assertCap } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { canManageShared, canEditReply, slugifyShortcut, usedPlaceholders, PLACEHOLDERS } from "@/lib/quick-replies";
import { withContactLock } from "@/lib/inbox/contact-lock";
import { okResult, errResult, type FormResult } from "@/lib/form-result";

const CFG = "/configuracoes/respostas";
const text = (fd: FormData, k: string, max = 2000) => String(fd.get(k) ?? "").trim().slice(0, max);

// As variáveis {{...}} são preenchidas no envio; uma desconhecida é apagada
// (vira vazio) e some do texto que chega ao paciente. Recusamos antes disso,
// dizendo quais não valem e quais existem.
const VALID_PLACEHOLDERS = new Set(PLACEHOLDERS.map((p) => p.token));
function placeholderError(body: string): string | null {
  const unknown = usedPlaceholders(body).filter((t) => !VALID_PLACEHOLDERS.has(t));
  if (unknown.length === 0) return null;
  const bad = unknown.map((t) => `{{${t}}}`).join(", ");
  const ok = PLACEHOLDERS.map((p) => `{{${p.token}}}`).join(", ");
  return `Variáveis não reconhecidas: ${bad}. Use apenas: ${ok}.`;
}

export async function createQuickReply(_prev: FormResult, formData: FormData): Promise<FormResult> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const scope = text(formData, "scope", 10) === "shared" ? "shared" : "personal";
  if (scope === "shared" && !canManageShared(user.role)) redirect("/sem-permissao");

  const shortcut = slugifyShortcut(text(formData, "shortcut", 50));
  const body = text(formData, "body", 2000);
  if (!shortcut || !body) return errResult("Informe o atalho e o texto da resposta.");
  const phErr = placeholderError(body);
  if (phErr) return errResult(phErr);

  // Serializa a checagem de atalho + insert por (empresa, escopo, atalho) com
  // advisory lock. shortcutExists + insert eram separados (check-then-act) e não há
  // unique index no atalho: dois creates concorrentes do MESMO atalho (duplo-clique,
  // duas abas) passavam ambos pelo "não existe" e gravavam DUAS respostas com o mesmo
  // /atalho no mesmo escopo — a expansão no inbox fica ambígua. Sob o lock, o 2o relê
  // a recém-criada e é recusado. Chave inclui o dono no escopo pessoal (colidem por dono).
  const lockKey = scope === "shared" ? `qr:shared:${shortcut}` : `qr:personal:${user.id}:${shortcut}`;
  const created = await withContactLock(user.companyId, lockKey, async (tx) => {
    const scopeCond =
      scope === "shared"
        ? eq(quickReplies.scope, "shared")
        : and(eq(quickReplies.scope, "personal"), eq(quickReplies.ownerId, user.id))!;
    const dup = await tx
      .select({ id: quickReplies.id })
      .from(quickReplies)
      .where(and(eq(quickReplies.companyId, user.companyId), scopeCond, eq(quickReplies.shortcut, shortcut)))
      .limit(1);
    if (dup[0]) return false;
    await tx.insert(quickReplies).values({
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
    return true;
  });
  if (!created) return errResult("Já existe uma resposta com esse atalho neste escopo. Escolha outro.");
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
  const phErr = placeholderError(body);
  if (phErr) return errResult(phErr);

  // Mesma corrida check-then-act do create (INC465): shortcutExists + update
  // eram separados e não há unique index no atalho, então duas edições
  // concorrentes (ou uma edição correndo contra um create) para o MESMO atalho
  // no mesmo escopo passavam ambas pelo "não existe" e gravavam, deixando duas
  // respostas com o mesmo /atalho. Serializa o re-check (excluindo a própria
  // linha) + update sob o mesmo advisory lock por (empresa, escopo, atalho).
  const scope = r.scope as "shared" | "personal";
  const lockKey = scope === "shared" ? `qr:shared:${shortcut}` : `qr:personal:${user.id}:${shortcut}`;
  const updated = await withContactLock(user.companyId, lockKey, async (tx) => {
    const scopeCond =
      scope === "shared"
        ? eq(quickReplies.scope, "shared")
        : and(eq(quickReplies.scope, "personal"), eq(quickReplies.ownerId, user.id))!;
    const dup = await tx
      .select({ id: quickReplies.id })
      .from(quickReplies)
      .where(and(eq(quickReplies.companyId, user.companyId), scopeCond, eq(quickReplies.shortcut, shortcut), sql`${quickReplies.id} <> ${id}`))
      .limit(1);
    if (dup[0]) return false;
    await tx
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
    return true;
  });
  if (!updated) return errResult("Já existe uma resposta com esse atalho neste escopo. Escolha outro.");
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
  // DELETE condicionado via RETURNING: sem ele, um duplo-clique ou dois deletes
  // concorrentes passavam ambos pelo select/canEditReply e gravavam duas trilhas
  // "Removeu a resposta rápida" (o 2o delete não apaga nada). Só o vencedor audita.
  const removed = await db.delete(quickReplies).where(eq(quickReplies.id, id)).returning({ id: quickReplies.id });
  if (!removed[0]) return;
  await logAudit(user, { action: "quick_reply.delete", targetType: "quick_reply", targetId: id, targetLabel: r.shortcut, detail: `Removeu a resposta rápida "/${r.shortcut}".` });
  // Sem redirect: o botão cliente confirma, dá o aviso e atualiza a página no lugar.
  revalidatePath(CFG);
}
