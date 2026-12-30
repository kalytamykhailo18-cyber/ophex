import Link from "next/link";
import { requireUser } from "@/lib/guard";
import { listNotifications, unreadNotificationCount } from "@/lib/notifications-server";
import { markNotificationRead, openNotification } from "@/lib/actions/notification-feed";
import { timeAgo } from "@/lib/format";
import { notifEvent } from "@/lib/notifications";
import FilterLink from "@/components/relatorios/FilterLink";
import PageHeader from "@/components/PageHeader";
import { SubmitButton } from "@/components/ui/SubmitButton";
import MarkAllReadButton from "@/components/notificacoes/MarkAllReadButton";
import { IconBell, IconCheck } from "@/components/icons";

export const metadata = { title: "Avisos" };

export default async function NotificacoesPage({ searchParams }: { searchParams: Promise<{ filter?: string }> }) {
  const user = await requireUser();
  const { filter } = await searchParams;
  const unreadOnly = filter === "unread";
  const [items, unread] = await Promise.all([
    listNotifications(user, 100, { unreadOnly }),
    unreadNotificationCount(user),
  ]);

  return (
    <div className="stagger">
      <PageHeader title="Avisos" subtitle="O que precisa da sua atenção, dentro do seu acesso: conversas e tarefas atribuídas, menções, pedidos de agendamento, pagamentos, prazos e segurança da conta. Nada se perde no meio do dia.">
        {unread > 0 ? <MarkAllReadButton /> : null}
      </PageHeader>

      <div className="mb-4 flex flex-wrap items-center gap-2 text-xs" data-notif-filters>
        <FilterLink href="/notificacoes" active={!unreadOnly} data-notif-filter="all">Todos</FilterLink>
        <FilterLink href="/notificacoes?filter=unread" active={unreadOnly} data-notif-filter="unread">
          Não lidos <span className="tabular-nums text-muted">{unread}</span>
        </FilterLink>
      </div>

      {items.length === 0 ? (
        unreadOnly ? (
          <div className="empty" data-notif-empty-unread>
            <IconCheck className="mx-auto h-8 w-8 text-faint" />
            <p className="mt-2 text-sm font-medium text-ink">Nenhum aviso não lido</p>
            <p className="text-xs text-faint">Você está em dia. <Link href="/notificacoes" className="link">Ver todos os avisos</Link>.</p>
          </div>
        ) : (
        <div className="empty">
          <IconBell className="mx-auto h-8 w-8 text-faint" />
          <p className="mt-2 text-sm font-medium text-ink">Nenhum aviso por aqui</p>
          <p className="text-xs text-faint">Quando algo precisar de você — uma conversa ou tarefa atribuída, uma menção, um pagamento ou um prazo — aparece nesta lista.</p>
        </div>
        )
      ) : (
        <div className="space-y-2 stagger-cards">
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
                            <SubmitButton className="link" pendingLabel="Abrindo..." data-open-notification>Abrir</SubmitButton>
                          </form>
                        ) : (
                          <Link href={n.href} className="link">Abrir</Link>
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
              {unreadOnly
                ? "Mostrando os 100 avisos não lidos mais recentes. Marque como lido para ver os anteriores."
                : "Mostrando os 100 avisos mais recentes. Marque como lido para manter a lista em dia."}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
