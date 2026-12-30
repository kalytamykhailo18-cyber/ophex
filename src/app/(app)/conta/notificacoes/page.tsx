import Link from "next/link";
import PageHeader from "@/components/PageHeader";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { requireUser } from "@/lib/guard";
import { resolveUserNotifications, getRolePrefRow } from "@/lib/notifications-server";
import { resolvePrefs, allSilenced, DEFAULT_QUIET, EMAIL_DELIVERY_ENABLED, type NotifPrefMap } from "@/lib/notifications";
import { defaultCapabilitiesFor } from "@/lib/rbac";
import { saveNotificationPrefs, resetNotificationPrefs, saveRoleNotificationDefault } from "@/lib/actions/notifications";
import { pushDeliveryEnabled, vapidPublicKey } from "@/lib/push";
import PushSubscribeCard from "@/components/conta/PushSubscribeCard";
import type { Role } from "@/db/schema";

export const metadata = { title: "Notificações" };

const ROLE_LABELS: Record<string, string> = { owner: "Dono", admin: "Administrador", manager: "Gerente", doctor: "Médico", secretary: "Secretária" };
const EDITABLE_ROLES = ["admin", "manager", "doctor", "secretary"];

type SP = { role?: string; saved?: string; reset?: string; savedrole?: string };
type Resolved = { event: { key: string; label: string; desc: string }; pref: { inapp: boolean; email: boolean }; critical: boolean }[];

function EventRows({ resolved }: { resolved: Resolved }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-line">
      <table className="w-full text-sm">
        <thead><tr className="bg-surface-2 text-left text-xs text-muted"><th className="p-2.5 font-medium">Evento</th><th className="p-2.5 text-center font-medium">No app</th><th className="p-2.5 text-center font-medium">E-mail{!EMAIL_DELIVERY_ENABLED ? <span className="ml-1 font-normal text-faint">(ainda não ativo)</span> : null}</th></tr></thead>
        <tbody>
          {resolved.map(({ event, pref, critical }) => (
            <tr key={event.key} data-event={event.key} className="border-t border-line align-top">
              <td className="p-2.5 whitespace-normal">
                <div className="font-medium text-ink">{event.label}{critical ? <span className="badge badge-muted ml-2">crítico</span> : null}</div>
                <div className="text-xs text-faint">{event.desc}</div>
              </td>
              <td className="text-center">
                <label className="flex items-center justify-center p-2.5">
                  <input type="checkbox" name={`ev_${event.key}_inapp`} defaultChecked={pref.inapp} disabled={critical} aria-label={`${event.label} no app`} />
                </label>
              </td>
              <td className="text-center">
                <label className="flex items-center justify-center p-2.5">
                  <input type="checkbox" name={`ev_${event.key}_email`} defaultChecked={pref.email} aria-label={`${event.label} por e-mail`} />
                </label>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!EMAIL_DELIVERY_ENABLED ? (
        <p className="border-t border-line bg-surface-2 p-2.5 text-xs text-muted">
          Os avisos <strong>no app</strong> funcionam agora. O <strong>envio por e-mail</strong> ainda não está ativo nesta instalação — sua escolha fica salva e passa a valer assim que o e-mail for ligado.
        </p>
      ) : null}
    </div>
  );
}

function QuietHours({ quiet }: { quiet: { enabled: boolean; start: string; end: string } }) {
  return (
    <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
      <label className="flex items-center gap-2"><input type="checkbox" name="quietEnabled" defaultChecked={quiet.enabled} /> Horário de silêncio</label>
      <label className="flex items-center gap-1 text-xs">das <input type="time" name="quietStart" defaultValue={quiet.start} className="input input-sm w-28" /></label>
      <label className="flex items-center gap-1 text-xs">até <input type="time" name="quietEnd" defaultValue={quiet.end} className="input input-sm w-28" /></label>
    </div>
  );
}

export default async function NotificacoesPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireUser();
  const sp = await searchParams;

  const { resolved, quiet } = await resolveUserNotifications(user);
  const silenced = allSilenced(resolved);
  const pushKey = pushDeliveryEnabled() ? vapidPublicKey() : null;

  const isAdmin = user.role === "owner" || user.role === "admin";
  const role = isAdmin && sp.role && EDITABLE_ROLES.includes(sp.role) ? sp.role : "secretary";
  const roleCaps = defaultCapabilitiesFor(role as Role) as unknown as string[];
  const roleRow = isAdmin ? await getRolePrefRow(user, role) : null;
  const roleResolved = resolvePrefs((roleRow?.prefs as NotifPrefMap) ?? null, null, roleCaps, role);
  const roleQuiet = roleRow ? { enabled: roleRow.quietEnabled, start: roleRow.quietStart, end: roleRow.quietEnd } : DEFAULT_QUIET;

  return (
    <div className="mx-auto max-w-3xl stagger">
      <PageHeader backHref="/conta" backLabel="Minha conta" title="Notificações" subtitle="Escolha o que chega até você e por qual canal.">
        <Link href="/conta" className="btn btn-sm btn-ghost">Minha conta</Link>
      </PageHeader>

      {sp.saved && <div className="anim-field mb-4 rounded-lg border border-success/30 bg-success-50 p-3 text-sm text-success">Preferências salvas.</div>}
      {sp.reset && <div className="anim-field mb-4 rounded-lg border border-line bg-surface-2 p-3 text-sm text-muted">Preferências restauradas para o padrão.</div>}
      {sp.savedrole && <div className="anim-field mb-4 rounded-lg border border-success/30 bg-success-50 p-3 text-sm text-success">Padrão do papel salvo.</div>}

      {silenced && (
        <div className="anim-field mb-4 rounded-lg border border-warn/30 bg-warn-50 p-3 text-sm text-warn">
          Você silenciou quase tudo. Avisos importantes de segurança continuam chegando, mas você pode perder pedidos de agendamento, pagamentos e erros de automação.
        </div>
      )}

      <section className="card card-pad" aria-labelledby="notif-minhas-h">
        <h2 id="notif-minhas-h" className="mb-1 text-sm font-semibold">Minhas notificações</h2>
        <p className="mb-3 text-xs text-muted">Alguns avisos críticos (segurança) não podem ser totalmente desligados.</p>
        <form action={saveNotificationPrefs} data-prefs="user">
          <EventRows resolved={resolved} />
          <QuietHours quiet={quiet} />
          <div className="mt-3"><SubmitButton className="btn btn-sm btn-primary" pendingLabel="Salvando...">Salvar preferências</SubmitButton></div>
        </form>
        <form action={resetNotificationPrefs} className="mt-2 border-t border-line pt-2">
          <SubmitButton className="btn btn-xs btn-outline" pendingLabel="Restaurando...">Restaurar padrão</SubmitButton>
        </form>
      </section>

      {pushKey ? <div className="mt-5"><PushSubscribeCard vapidPublicKey={pushKey} /></div> : null}

      {isAdmin && (
        <section className="card card-pad mt-5" aria-labelledby="notif-papel-h">
          <h2 id="notif-papel-h" className="mb-1 text-sm font-semibold">Padrão por papel</h2>
          <p className="mb-3 text-xs text-muted">Define o que cada papel recebe por padrão. Cada pessoa ainda pode ajustar o seu.</p>
          <div className="mb-4 flex flex-wrap gap-2 text-xs">
            {EDITABLE_ROLES.map((r) => (
              <Link key={r} href={`/conta/notificacoes?role=${r}`} aria-current={role === r ? "true" : undefined} data-active={role === r ? "" : undefined} className="chip">{ROLE_LABELS[r]}</Link>
            ))}
          </div>
          <form action={saveRoleNotificationDefault} data-prefs="role">
            <input type="hidden" name="role" value={role} />
            <EventRows resolved={roleResolved} />
            <QuietHours quiet={roleQuiet} />
            <div className="mt-3"><SubmitButton className="btn btn-sm btn-primary" pendingLabel="Salvando...">Salvar padrão do papel</SubmitButton></div>
          </form>
        </section>
      )}
    </div>
  );
}
