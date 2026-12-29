import Link from "next/link";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { clinics as clinicsTable } from "@/db/schema";
import { requireUser } from "@/lib/guard";
import { ensureReportPrefs } from "@/lib/reports-server";
import {
  visibleCategories,
  visibleReports,
  reportByKey,
  RANGES,
  reportHref,
} from "@/lib/reports";
import { pinReport, unpinReport, setDefaultRange, setDefaultClinic } from "@/lib/actions/reports";
import { canBuild } from "@/lib/report-builder";
import PageHeader from "@/components/PageHeader";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { IconChart, IconStar, IconClock, IconArrowRight, IconPlus } from "@/components/icons";

export const metadata = { title: "Relatórios" };

// Cor por categoria de relatório, alinhada às cores dos ícones do menu.
const CAT_COLOR: Record<string, string> = {
  comercial: "#c026d3",
  financeiro: "#15935f",
  agenda: "#2563eb",
  ia: "#7c3aed",
  clinico: "#dc2626",
  equipe: "#0891b2",
};

export default async function RelatoriosPage() {
  const user = await requireUser();
  const prefs = await ensureReportPrefs(user);
  const caps = user.capabilities as string[];
  const groups = visibleCategories(caps, user.role);
  const vis = visibleReports(caps, user.role);
  const visKeys = new Set(vis.map((r) => r.key));

  const range = prefs.defaultRange;
  const activeClinic = user.clinicId ?? prefs.defaultClinicId ?? null;
  const href = (base: string) => reportHref(base, range, activeClinic);

  // Clínicas para o filtro (só para quem é de nível empresa).
  const clinicList = user.clinicId
    ? []
    : await db.select({ id: clinicsTable.id, name: clinicsTable.name }).from(clinicsTable).where(eq(clinicsTable.companyId, user.companyId)).orderBy(asc(clinicsTable.name));
  const boundClinicName = user.clinicId ? (await db.select({ name: clinicsTable.name }).from(clinicsTable).where(eq(clinicsTable.id, user.clinicId)).limit(1))[0]?.name : null;

  const pinned = (prefs.pinned ?? []).map(reportByKey).filter((r): r is NonNullable<typeof r> => !!r && visKeys.has(r.key));
  const recent = (prefs.recent ?? []).map(reportByKey).filter((r): r is NonNullable<typeof r> => !!r && visKeys.has(r.key));

  if (groups.length === 0) {
    return (
      <div>
        <PageHeader Icon={IconChart} iconColor="#4338ca" title="Relatórios" subtitle="Indicadores da clínica." />
        <div className="card p-8 text-center text-sm text-muted">Você ainda não tem relatórios disponíveis para o seu perfil.</div>
      </div>
    );
  }

  return (
    <div>
      <PageHeader title="Relatórios" subtitle="Um lugar para chegar a todos os relatórios. O período e a clínica abaixo são levados para dentro de cada relatório que você abrir.">
        <div className="flex items-center gap-2">
          <Link href="/relatorios/agendamentos" className="btn btn-sm btn-outline"><IconClock className="h-4 w-4" /> Agendamentos e exportações</Link>
          {canBuild(user.role) && <Link href="/relatorios/novo" className="btn btn-sm btn-outline"><IconPlus className="h-4 w-4" /> Construir relatório</Link>}
        </div>
      </PageHeader>

      {/* Filtros globais: período + clínica */}
      <div className="card flex flex-wrap items-end justify-between gap-4 p-4">
        <div>
          <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-faint">Período padrão</p>
          <div className="flex flex-wrap gap-1.5">
            {RANGES.map((r) => (
              <form key={r.key} action={setDefaultRange}>
                <input type="hidden" name="range" value={r.key} />
                <SubmitButton aria-pressed={range === r.key} className={`btn btn-xs ${range === r.key ? "btn-primary" : "btn-outline"}`} pendingLabel={r.label}>{r.label}</SubmitButton>
              </form>
            ))}
          </div>
        </div>
        <div>
          <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-faint">Clínica</p>
          {user.clinicId ? (
            <span className="text-sm">{boundClinicName ?? "Sua clínica"} <span className="text-faint">(fixa pelo seu acesso)</span></span>
          ) : (
            <form action={setDefaultClinic} className="flex items-center gap-2">
              <select name="clinic" defaultValue={activeClinic ?? ""} className="input input-sm w-52">
                <option value="">Todas as clínicas</option>
                {clinicList.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
              <SubmitButton className="btn btn-sm btn-outline" pendingLabel="Aplicando...">Aplicar</SubmitButton>
            </form>
          )}
        </div>
      </div>

      {/* Fixados */}
      {pinned.length > 0 && (
        <section className="mt-5" aria-labelledby="rel-pinned-h">
          <h2 id="rel-pinned-h" className="mb-2 flex items-center gap-1.5 text-sm font-semibold"><IconStar className="h-4 w-4 text-amber-500" /> Fixados</h2>
          <div className="stagger-cards grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {pinned.map((r) => <ReportTile key={r.key} r={r} href={href} pinned />)}
          </div>
        </section>
      )}

      {/* Vistos recentemente */}
      {recent.length > 0 && (
        <section className="mt-5" aria-labelledby="rel-recent-h">
          <h2 id="rel-recent-h" className="mb-2 flex items-center gap-1.5 text-sm font-semibold"><IconClock className="h-4 w-4 text-faint" /> Vistos recentemente</h2>
          <div className="flex flex-wrap gap-2">
            {recent.map((r) => (
              <Link key={r.key} href={href(r.href)} className="btn btn-sm btn-outline">{r.title}</Link>
            ))}
          </div>
        </section>
      )}

      {/* Categorias */}
      <div className="mt-6 space-y-6">
        {groups.map(({ cat, reports }) => (
          <section key={cat.key} aria-labelledby={`relcat-${cat.key}-h`}>
            <div className="mb-2 flex items-center gap-2">
              <span style={{ color: CAT_COLOR[cat.key] ?? "#4338ca" }}><IconChart className="h-4 w-4" /></span>
              <h2 id={`relcat-${cat.key}-h`} className="text-sm font-semibold">{cat.title}</h2>
              <span className="text-xs text-faint">{cat.hint}</span>
            </div>
            <div className="stagger-cards grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {reports.map((r) => <ReportTile key={r.key} r={r} href={href} pinned={(prefs.pinned ?? []).includes(r.key)} />)}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

function ReportTile({
  r,
  href,
  pinned,
}: {
  r: NonNullable<ReturnType<typeof reportByKey>>;
  href: (base: string) => string;
  pinned: boolean;
}) {
  return (
    <div className="card flex flex-col gap-2 p-4" title={r.definition}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-ink">{r.title}</p>
          <p className="mt-1 line-clamp-2 text-xs text-muted">{r.definition}</p>
        </div>
        {r.available && (
          <form action={pinned ? unpinReport : pinReport}>
            <input type="hidden" name="key" value={r.key} />
            <SubmitButton pendingLabel="" aria-label={pinned ? "Desafixar" : "Fixar"} className={`shrink-0 rounded-lg p-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand ${pinned ? "text-amber-500 hover:bg-warn-50" : "text-faint hover:bg-warn-50 hover:text-amber-500"}`}>
              <IconStar className="h-4 w-4" />
            </SubmitButton>
          </form>
        )}
      </div>
      {r.available ? (
        <Link href={href(r.href)} className="btn btn-sm btn-outline mt-auto self-start">Abrir <IconArrowRight className="h-4 w-4" /></Link>
      ) : (
        <span className="badge badge-muted mt-auto self-start">Em breve</span>
      )}
    </div>
  );
}
