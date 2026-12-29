import Link from "next/link";
import FilterLink from "@/components/relatorios/FilterLink";
import { and, eq, gte, lte } from "drizzle-orm";
import { db } from "@/db";
import { appointments, users as usersTable, clinics as clinicsTable } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { recordRecent } from "@/lib/reports-server";
import { rangeToDates, rangeLabel, isRange, reportHref } from "@/lib/reports";
import { saoPauloWallNow } from "@/lib/tz";
import { apptStatusLabel, apptStatusBadge } from "@/lib/stages";
import type { ApptStatus } from "@/db/schema";
import PageHeader from "@/components/PageHeader";
import { IconArrowRight } from "@/components/icons";

export const metadata = { title: "Agenda e ocupação" };
const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 100) : 0);
const STATUSES: ApptStatus[] = ["scheduled", "pending_payment", "confirmed", "done", "canceled", "no_show"];

type SP = { range?: string; clinic?: string };

export default async function AgendaReportPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireUser();
  await requireCap(user, "agenda.view");
  await recordRecent(user, "agenda-operacao");
  const { range: rangeP, clinic: clinicP } = await searchParams;
  const range = isRange(rangeP) ? rangeP! : "30d";
  const { start, end, partial } = rangeToDates(range);
  const isDoctor = user.role === "doctor";

  // appointments.startsAt é FLUTUANTE (parede SP gravada como UTC), mas os limites
  // de rangeToDates são instantes UTC REAIS (corretos p/ colunas reais como
  // payments.createdAt). Comparar os dois desloca o período ~3h e puxa consultas
  // futuras da manhã do mesmo dia para "últimos N dias". Converte os limites para o
  // referencial de parede (saoPauloWallNow) antes de comparar com startsAt.
  const startF = start ? saoPauloWallNow(start) : null;
  const endF = saoPauloWallNow(end);
  const clinicFilter = user.clinicId ? null : clinicP || null;
  const conds = [tenantFilter(user, appointments.companyId, appointments.clinicId)];
  if (clinicFilter) conds.push(eq(appointments.clinicId, clinicFilter));
  if (startF) conds.push(gte(appointments.startsAt, startF));
  conds.push(lte(appointments.startsAt, endF));
  if (isDoctor) conds.push(eq(appointments.doctorId, user.id)); // médico vê só a própria agenda

  const rows = await db
    .select({
      status: appointments.status,
      startsAt: appointments.startsAt,
      endsAt: appointments.endsAt,
      createdAt: appointments.createdAt,
      doctorId: appointments.doctorId,
      canceledReason: appointments.canceledReason,
    })
    .from(appointments)
    .where(and(...conds));

  const docs = await db.select({ id: usersTable.id, name: usersTable.name }).from(usersTable).where(eq(usersTable.companyId, user.companyId));
  const docName = (id: string | null) => (id ? docs.find((d) => d.id === id)?.name ?? "Profissional" : "Sem profissional");

  const total = rows.length;
  const byStatus: Record<string, number> = {};
  const reasons = new Map<string, number>();
  let leadSum = 0, leadN = 0;
  const perDoc = new Map<string, { total: number; done: number; noShow: number; canceled: number; hours: number }>();
  for (const r of rows) {
    byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
    if (r.status === "canceled" && r.canceledReason) reasons.set(r.canceledReason, (reasons.get(r.canceledReason) ?? 0) + 1);
    // Tempo até a consulta: startsAt é FLUTUANTE (parede SP como UTC) e createdAt é
    // instante REAL (UTC). Subtrair direto embute o offset de ~3h de SP em cada
    // registro (mesmo descasamento que este arquivo já corrige no filtro de período).
    // Converte createdAt para o referencial de parede antes — aí o offset se cancela.
    const lead = (new Date(r.startsAt).getTime() - saoPauloWallNow(new Date(r.createdAt)).getTime()) / 86400000;
    if (lead >= 0) { leadSum += lead; leadN += 1; }
    const key = r.doctorId ?? "none";
    const d = perDoc.get(key) ?? { total: 0, done: 0, noShow: 0, canceled: 0, hours: 0 };
    d.total += 1;
    if (r.status === "done") d.done += 1;
    if (r.status === "no_show") d.noShow += 1;
    if (r.status === "canceled") d.canceled += 1;
    if (r.endsAt) d.hours += Math.max(0, (new Date(r.endsAt).getTime() - new Date(r.startsAt).getTime()) / 3600000);
    perDoc.set(key, d);
  }
  const noShow = byStatus["no_show"] ?? 0;
  const canceled = byStatus["canceled"] ?? 0;
  const avgLead = leadN > 0 ? (leadSum / leadN) : 0;
  const docRows = [...perDoc.entries()].map(([id, v]) => ({ id, name: docName(id === "none" ? null : id), ...v })).sort((a, b) => b.total - a.total);
  const reasonRows = [...reasons.entries()].sort((a, b) => b[1] - a[1]);

  const clinicList = user.clinicId ? [] : await db.select({ id: clinicsTable.id, name: clinicsTable.name }).from(clinicsTable).where(eq(clinicsTable.companyId, user.companyId));

  return (
    <div>
      <PageHeader backHref="/relatorios" backLabel="Relatórios" title="Agenda e ocupação" subtitle={isDoctor ? "Como a sua agenda roda: status, faltas e tempo até a consulta." : "Como a agenda roda: status, faltas, cancelamentos e carga por profissional."}>
        <div className="flex items-center gap-2">
          <a href={`/relatorios/agenda/export${buildQs({ range, clinic: clinicFilter })}`} className="btn btn-sm btn-outline">Exportar CSV</a>
          <Link href="/relatorios" className="btn btn-sm btn-ghost">Relatórios</Link>
        </div>
      </PageHeader>

      {/* Período + clínica */}
      <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
        <span className="text-faint">Período:</span>
        {["7d", "30d", "90d", "mtd", "ytd", "all"].map((k) => (
          <FilterLink key={k} href={reportHref("/relatorios/agenda", k, clinicFilter)} active={range === k}>{rangeLabel(k)}</FilterLink>
        ))}
        {!user.clinicId && clinicList.length > 0 && (
          <>
            <span className="ml-2 text-faint">Clínica:</span>
            <FilterLink href={reportHref("/relatorios/agenda", range, null)} active={!clinicFilter}>Todas</FilterLink>
            {clinicList.map((c) => (
              <FilterLink key={c.id} href={reportHref("/relatorios/agenda", range, c.id)} active={clinicFilter === c.id}>{c.name}</FilterLink>
            ))}
          </>
        )}
      </div>

      <p className="mb-4 text-xs text-faint">
        {rangeLabel(range)} · fuso de Brasília · consultas com início no período; remarcações contam uma vez.
        {partial && <span className="ml-1 rounded badge badge-warn">período em curso (parcial)</span>}
      </p>

      {/* Destaques */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Consultas no período" value={total} />
        <Stat label="Taxa de falta" value={`${pct(noShow, total)}%`} tone={pct(noShow, total) >= 15 ? "danger" : undefined} />
        <Stat label="Taxa de cancelamento" value={`${pct(canceled, total)}%`} />
        <Stat label="Tempo médio até a consulta" value={`${avgLead.toFixed(1)} dias`} />
      </div>

      {/* Por status */}
      <div className="card mt-5 p-5">
        <h2 className="text-sm font-medium">Consultas por status</h2>
        <ul className="mt-3 space-y-3">
          {STATUSES.map((st) => {
            const n = byStatus[st] ?? 0;
            return (
              <li key={st}>
                <div className="flex items-center justify-between text-sm">
                  <span className={`badge ${apptStatusBadge[st]}`}>{apptStatusLabel[st]}</span>
                  <span className="tabular-nums"><span className="font-semibold">{n}</span><span className="ml-2 text-xs text-faint">{pct(n, total)}%</span></span>
                </div>
                <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-surface-2"><div className="h-full rounded-full bg-brand" style={{ width: `${n > 0 ? Math.max(6, pct(n, total)) : 0}%` }} /></div>
              </li>
            );
          })}
        </ul>
      </div>

      {/* Motivos de cancelamento */}
      {reasonRows.length > 0 && (
        <div className="card mt-4 p-5">
          <h2 className="text-sm font-medium">Motivos de cancelamento</h2>
          <ul className="mt-2 space-y-1 text-sm">
            {reasonRows.map(([r, n]) => (
              <li key={r} className="flex items-center justify-between"><span>{r}</span><span className="tabular-nums text-muted">{n}</span></li>
            ))}
          </ul>
        </div>
      )}

      {/* Por profissional */}
      {!isDoctor && (
        <div className="card mt-4 p-5">
          <h2 className="text-sm font-medium">Por profissional</h2>
          <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[32rem] text-sm">
            <thead>
              <tr className="text-left text-xs text-faint">
                <th className="pb-1 font-medium">Profissional</th>
                <th className="pb-1 text-right font-medium">Consultas</th>
                <th className="pb-1 text-right font-medium">Concluídas</th>
                <th className="pb-1 text-right font-medium">Faltas</th>
                <th className="pb-1 text-right font-medium">Horas em agenda</th>
              </tr>
            </thead>
            <tbody className="stagger">
              {docRows.map((d) => (
                <tr key={d.id} className="border-t border-line">
                  <td className="py-1.5">{d.name}</td>
                  <td className="py-1.5 text-right tabular-nums">{d.total}</td>
                  <td className="py-1.5 text-right tabular-nums">{d.done}</td>
                  <td className="py-1.5 text-right tabular-nums">{d.noShow}</td>
                  <td className="py-1.5 text-right tabular-nums text-muted">{d.hours.toFixed(1)}h</td>
                </tr>
              ))}
              {docRows.length === 0 && (
                <tr><td colSpan={5} className="py-4 text-center text-xs text-faint">Sem consultas no período.</td></tr>
              )}
            </tbody>
          </table>
          </div>
          <p className="mt-2 text-xs text-faint">Horas em agenda = soma da duração das consultas marcadas. A ocupação contra as horas disponíveis das regras de agenda entra numa próxima evolução deste relatório.</p>
        </div>
      )}

      <Link href="/agenda" className="mt-4 inline-flex items-center gap-1 text-sm link">Ver a agenda <IconArrowRight className="h-4 w-4" /></Link>
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: number | string; tone?: "danger" }) {
  return (
    <div className="card p-4">
      <p className="text-xs text-faint">{label}</p>
      <p className={`mt-1 text-xl font-semibold tabular-nums ${tone === "danger" ? "text-danger" : ""}`}>{value}</p>
    </div>
  );
}
function buildQs(o: { range: string; clinic: string | null }): string {
  const p = new URLSearchParams();
  if (o.range) p.set("range", o.range);
  if (o.clinic) p.set("clinic", o.clinic);
  const s = p.toString();
  return s ? `?${s}` : "";
}
