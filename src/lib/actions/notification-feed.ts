"use server";

// §4.4 Ações da caixa de avisos no app: marcar um aviso como lido e marcar todos.
// Sempre no escopo da própria pessoa — ninguém lê nem limpa o aviso de outra.
import { and, eq, inArray, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { notifications } from "@/db/schema";
import { requireUser } from "@/lib/guard";

export async function markNotificationRead(formData: FormData): Promise<void> {
  const user = await requireUser();
  const id = String(formData.get("id") ?? "");
  if (!id) return;
  await db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(and(eq(notifications.id, id), eq(notifications.companyId, user.companyId), eq(notifications.userId, user.id), isNull(notifications.readAt)));
  revalidatePath("/notificacoes");
}

// Abrir um aviso: marca como lido (no escopo da pessoa) e leva ao destino.
// Assim o contador do sino não fica desatualizado por o paciente/colega só clicar
// em "Abrir". Só aceita caminho interno (evita open-redirect).
export async function openNotification(formData: FormData): Promise<void> {
  const user = await requireUser();
  const id = String(formData.get("id") ?? "");
  const hrefRaw = String(formData.get("href") ?? "");
  if (id) {
    await db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(and(eq(notifications.id, id), eq(notifications.companyId, user.companyId), eq(notifications.userId, user.id), isNull(notifications.readAt)));
  }
  // Só caminho interno (evita open-redirect). Além de "//", bloqueia "/\\": o
  // navegador normaliza "\\" para "/", então "/\\evil.com" (e "/\\/evil.com") vira
  // URL protocol-relative e redirecionaria para fora do app. O href vem do formData
  // (forjável), então a validação precisa cobrir esses bypasses, não só "//".
  const href = /^\/(?![/\\])/.test(hrefRaw) ? hrefRaw : "/notificacoes";
  redirect(href);
}

// Marca TODOS os não lidos como lidos e devolve os ids que acabou de virar, para
// o botão poder oferecer "Desfazer" (§146): sem isto, um clique acidental limpa
// toda a fila de triagem e não há como recuperar o que ainda precisava de atenção.
// Só reverte o que ESTA ação mudou, nunca avisos já lidos de antes.
export async function markAllNotificationsRead(): Promise<string[]> {
  const user = await requireUser();
  const flipped = await db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(and(eq(notifications.companyId, user.companyId), eq(notifications.userId, user.id), isNull(notifications.readAt)))
    .returning({ id: notifications.id });
  revalidatePath("/notificacoes");
  return flipped.map((r) => r.id);
}

// Desfaz um "marcar tudo como lido": devolve ao estado não lido só os avisos
// listados (os que a ação anterior virou), sempre no escopo da própria pessoa.
export async function markNotificationsUnread(formData: FormData): Promise<void> {
  const user = await requireUser();
  let raw: unknown;
  try {
    raw = JSON.parse(String(formData.get("ids") ?? "[]"));
  } catch {
    return;
  }
  const ids = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string").slice(0, 500) : [];
  if (ids.length === 0) return;
  await db
    .update(notifications)
    .set({ readAt: null })
    .where(and(inArray(notifications.id, ids), eq(notifications.companyId, user.companyId), eq(notifications.userId, user.id)));
  revalidatePath("/notificacoes");
}
