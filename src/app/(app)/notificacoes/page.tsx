import Link from "next/link";
import { requireUser } from "@/lib/guard";
import { listNotifications } from "@/lib/notifications-server";
import { markNotificationRead, markAllNotificationsRead, openNotification } from "@/lib/actions/notification-feed";
import { timeAgo } from "@/lib/format";
import { notifEvent } from "@/lib/notifications";
import PageHeader from "@/components/PageHeader";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { IconBell, IconCheck } from "@/components/icons";

export const metadata = { title: "Avisos" };

export default async function NotificacoesPage() {
  const user = await requireUser();
  const items = await listNotifications(user, 100);
  const unread = items.filter((n) => !n.readAt).length;

  return (
    <div>
      <PageHeader title="Avisos" subtitle="O que precisa da sua atenção: tarefas atribuídas a você e prazos vencendo. Nada se perde no meio do dia.">
        {unread > 0 ? (
          <form action={markAllNotificationsRead}>
            <SubmitButton className="btn btn-outline" pendingLabel="Marcando..."><IconCheck className="h-4 w-4" /> Marcar tudo como lido</SubmitButton>
          </form>
        ) : null}
      </PageHeader>

      {items.length === 0 ? (
        <div className="empty">
          <IconBell className="mx-auto h-8 w-8 text-faint" />
          <p className="mt-2 text-sm font-medium text-ink">Nenhum aviso por aqui</p>
          <p className="text-xs text-faint">Quando algo precisar de você — uma tarefa atribuída ou um prazo vencido — aparece nesta lista.</p>
        </div>
      ) : (
        <div className="space-y-2">
          {items.map((n) => {
            const label = notifEvent(n.event)?.label ?? "Aviso";
            const unreadRow = !n.readAt;
            return (
              <div key={n.id} className={`card card-pad ${unreadRow ? "border-brand-50 bg-brand-50/30" : ""}`}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      {unreadRow ? <span className="h-2 w-2 shrink-0 rounded-full bg-brand" aria-label="Não lido" /> : null}
                      <span className="font-medium text-ink">{n.title}</span>
                      <span className="badge badge-muted">{label}</span>
                    </div>
                    {n.body ? <p className="mt-1 text-sm text-muted">{n.body}</p> : null}
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 text-xs text-faint">
                      <span>{timeAgo(n.createdAt)}</span>
                      {n.href ? (
                        unreadRow ? (
                          <form action={openNotification} className="contents">
                            <input type="hidden" name="id" value={n.id} />
                            <input type="hidden" name="href" value={n.href} />
                            <SubmitButton className="text-brand hover:underline" pendingLabel="Abrindo..." data-open-notification>Abrir</SubmitButton>
                          </form>
                        ) : (
                          <Link href={n.href} className="text-brand hover:underline">Abrir</Link>
                        )
                      ) : null}
                    </div>
                  </div>
                  {unreadRow ? (
                    <form action={markNotificationRead} className="shrink-0">
                      <input type="hidden" name="id" value={n.id} />
                      <SubmitButton className="btn btn-sm btn-ghost" pendingLabel="Marcando...">Marcar como lido</SubmitButton>
                    </form>
                  ) : null}
                </div>
              </div>
            );
          })}
          {items.length === 100 && (
            <p className="pt-1 text-xs text-faint" data-notifs-capped>
              Mostrando os 100 avisos mais recentes. Marque como lido para manter a lista em dia.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
