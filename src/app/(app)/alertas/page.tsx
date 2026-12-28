import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, requireCap } from "@/lib/guard";
import { getClinicalAlerts, alertCounts, type ClinicalAlert } from "@/lib/clinical-alerts";
import { IconActivity } from "@/components/icons";

export const metadata = { title: "Alertas clínicos" };

const CLINICAL = new Set(["doctor", "admin", "owner"]);

const SEV_BADGE: Record<string, string> = {
  critical: "badge-danger",
  warn: "badge-warn",
  info: "badge-muted",
};
const SEV_LABEL: Record<string, string> = { critical: "Crítico", warn: "Atenção", info: "Informação" };

function timeAgo(d: Date): string {
  const s = Math.floor((Date.now() - d.getTime()) / 1000);
  if (s < 60) return "agora";
  const m = Math.floor(s / 60);
  if (m < 60) return `há ${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `há ${h} h`;
  const days = Math.floor(h / 24);
  return `há ${days} d`;
}

function AlertRow({ a }: { a: ClinicalAlert }) {
  const body = (
    <div className="flex items-start gap-3">
      <span className={`mt-0.5 badge ${SEV_BADGE[a.severity]}`}>{SEV_LABEL[a.severity]}</span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-ink">{a.title}</span>
          {a.patientName ? <span className="text-xs text-faint">· {a.patientName}</span> : null}
          <span className="text-xs text-faint">· {timeAgo(a.at)}</span>
        </div>
        <p className="mt-0.5 text-sm text-muted">{a.detail}</p>
      </div>
      {a.href ? (
        <span className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-brand">
          {a.actionLabel ?? "Abrir"} <span className="transition-transform duration-150 group-hover:translate-x-0.5">&rarr;</span>
        </span>
      ) : null}
    </div>
  );
  return (
    <li className="py-3">
      {a.href ? (
        <Link
          href={a.href}
          className="group -mx-1 block rounded-lg px-2 py-0.5 transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-1 focus-visible:ring-offset-canvas"
        >
          {body}
        </Link>
      ) : (
        <div className="px-1">{body}</div>
      )}
    </li>
  );
}

export default async function AlertasPage() {
  const user = await requireUser();
  await requireCap(user, "patients.view");
  if (!CLINICAL.has(user.role)) notFound();

  const alerts = await getClinicalAlerts(user);
  const counts = alertCounts(alerts);
  const actionNeeded = alerts.filter((a) => a.severity !== "info");
  const infos = alerts.filter((a) => a.severity === "info");

  return (
    <div className="stagger">
      <div className="page-title flex items-center gap-2">
        <IconActivity className="h-6 w-6 text-[#dc2626]" /> Alertas clínicos
      </div>
      <p className="mt-1 text-sm text-muted">
        Sinais clínicos vivos do seu escopo: atendimentos a assinar, assinaturas de receita, resultados alterados/críticos, arquivos recebidos do paciente e acessos fora do time clínico. Nada é entregue ao paciente automaticamente.
      </p>

      <div className="stagger-cards mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
        <div className="card card-pad text-center">
          <div className="text-2xl font-bold text-ink">{counts.total}</div>
          <div className="text-xs text-faint">Alertas</div>
        </div>
        <div className="card card-pad text-center">
          <div className="text-2xl font-bold text-warn">{counts.actionNeeded}</div>
          <div className="text-xs text-faint">Precisam de ação</div>
        </div>
        <div className="card card-pad text-center">
          <div className="text-2xl font-bold text-danger">{counts.critical}</div>
          <div className="text-xs text-faint">Críticos</div>
        </div>
      </div>

      {alerts.length === 0 ? (
        <div className="empty mt-5">
          <IconActivity className="mb-2 h-6 w-6 text-faint" />
          <p className="text-sm font-medium text-ink">Nenhum alerta pendente</p>
          <p className="mt-1 text-xs text-muted">Quando houver um atendimento a assinar, uma assinatura pendente ou um resultado a revisar, aparece aqui.</p>
        </div>
      ) : (
        <div className="mt-5 space-y-5">
          <section className="card card-pad" aria-labelledby="alertas-acao-h">
            <h2 id="alertas-acao-h" className="section-title">Precisa de ação ({actionNeeded.length})</h2>
            {actionNeeded.length === 0 ? (
              <p className="mt-2 text-sm text-muted">Nada pendente de ação.</p>
            ) : (
              <ul className="mt-2 divide-y divide-line">{actionNeeded.map((a) => <AlertRow key={a.id} a={a} />)}</ul>
            )}
          </section>

          {infos.length > 0 ? (
            <section className="card card-pad" aria-labelledby="alertas-info-h">
              <h2 id="alertas-info-h" className="section-title">Informações ({infos.length})</h2>
              <ul className="mt-2 divide-y divide-line">{infos.map((a) => <AlertRow key={a.id} a={a} />)}</ul>
            </section>
          ) : null}
        </div>
      )}
    </div>
  );
}
