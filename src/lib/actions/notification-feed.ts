"use server";

// §4.4 Ações da caixa de avisos no app: marcar um aviso como lido e marcar todos.
// Sempre no escopo da própria pessoa — ninguém lê nem limpa o aviso de outra.
import { and, eq, isNull } from "drizzle-orm";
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
  const href = hrefRaw.startsWith("/") && !hrefRaw.startsWith("//") ? hrefRaw : "/notificacoes";
  redirect(href);
}

export async function markAllNotificationsRead(): Promise<void> {
  const user = await requireUser();
  await db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(and(eq(notifications.companyId, user.companyId), eq(notifications.userId, user.id), isNull(notifications.readAt)));
  revalidatePath("/notificacoes");
}
