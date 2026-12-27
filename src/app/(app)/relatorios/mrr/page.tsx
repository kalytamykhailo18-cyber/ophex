import Link from "next/link";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { clinics as clinicsTable } from "@/db/schema";
import { requireUser, requireCap } from "@/lib/guard";
import { recordRecent, recurringRevenue } from "@/lib/reports-server";
import { reportHref } from "@/lib/reports";
import { brl } from "@/lib/format";
import PageHeader from "@/components/PageHeader";
import { IconArrowRight } from "@/components/icons";
import FilterLink from "@/components/relatorios/FilterLink";

export const metadata = { title: "Receita recorrente (MRR)" };
const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 100) : 0);

type SP = { clinic?: string };

export default async function MrrReportPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireUser();
  await requireCap(user, "finance.view");
  await recordRecent(user, "financeiro-mrr");
  const { clinic: clinicP } = await searchParams;
  const clinicFilter = user.clinicId ? null : clinicP || null;

  const { months, mrrRunRate, completeMonthsUsed, totalReceived, payingPatients, recurringPatients } = await recurringRevenue(user, { clinicFilter, monthsBack: 12 });
  const maxNet = Math.max(1, ...months.map((m) => m.netCents));
  const clinicList = user.clinicId ? [] : await db.select({ id: clinicsTable.id, name: clinicsTable.name }).from(clinicsTable).where(eq(clinicsTable.companyId, user.companyId));

  return (
    <div>
      <PageHeader backHref="/relatorios" backLabel="Relatórios" title="Receita recorrente (MRR)" subtitle="A receita que entra mês a mês e o quanto dela é recorrente, para a gestão comercial da clínica.">
        <div className="flex items-center gap-2">
          <a href={`/relatorios/mrr/export${clinicFilter ? `?clinic=${clinicFilter}` : ""}`} className="btn btn-sm btn-outline">Exportar CSV</a>
          <Link href="/relatorios" className="btn btn-sm btn-ghost">Relatórios</Link>
        </div>
      </PageHeader>

      {!user.clinicId && clinicList.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2 text-xs">
          <span className="opacity-50">Clínica:</span>
          <FilterLink href={reportHref("/relatorios/mrr", undefined, null)} active={!clinicFilter}>Todas</FilterLink>
          {clinicList.map((c) => (
            <FilterLink key={c.id} href={reportHref("/relatorios/mrr", undefined, c.id)} active={clinicFilter === c.id}>{c.name}</FilterLink>
          ))}
        </div>
      )}

      <p className="mb-4 text-xs opacity-60">Últimos 12 meses · fuso de Brasília · regime de caixa (conta quando o pagamento entra), líquido de estorno, pelo mês do pagamento.</p>

      {/* Destaques */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label={`MRR estimado (média de ${completeMonthsUsed || 0} ${completeMonthsUsed === 1 ? "mês" : "meses"})`} value={brl(mrrRunRate)} />
        <Stat label="Recebido (12 meses)" value={brl(totalReceived)} />
        <Stat label="Pacientes recorrentes" value={recurringPatients} hint={`${pct(recurringPatients, payingPatients)}% dos pagantes`} />
        <Stat label="Pacientes pagantes" value={payingPatients} />
      </div>

      {/* Receita mês a mês */}
      <div className="card mt-5 p-5">
        <h2 className="text-sm font-medium">Recebido mês a mês</h2>
        <p className="mt-1 text-xs opacity-60">O mês em curso é parcial. O MRR estimado usa só os meses já fechados.</p>
        <ul className="mt-4 space-y-2.5" data-mrr-months>
          {months.map((m, i) => {
            const isCurrent = i === months.length - 1;
            const prevNet = i > 0 ? months[i - 1].netCents : null;
            // Variação mês a mês só entre meses JÁ FECHADOS (nunca sobre o mês
            // parcial em curso, que enganaria a leitura) e com base positiva.
            const momPct = !isCurrent && prevNet != null && prevNet > 0 ? Math.round(((m.netCents - prevNet) / prevNet) * 100) : null;
            return (
              <li key={m.ym} data-ym={m.ym}>
                <div className="flex items-center justify-between text-sm">
                  <span>
                    {m.label}
                    {isCurrent && <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-800">em curso</span>}
                  </span>
                  <span className="flex items-center gap-2">
                    {momPct != null && (
                      <span className={`rounded px-1.5 py-0.5 text-[10px] tabular-nums ${momPct > 0 ? "bg-emerald-100 text-emerald-800" : momPct < 0 ? "bg-red-100 text-red-800" : "bg-black/5 opacity-70"}`} data-mom={momPct} title="Variação frente ao mês anterior">
                        {momPct > 0 ? "+" : ""}{momPct}%
                      </span>
                    )}
                    <span className="font-semibold tabular-nums" data-net>{brl(m.netCents)}</span>
                  </span>
                </div>
                <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-black/5">
                  <div className={`h-full rounded-full ${isCurrent ? "bg-brand/40" : "bg-brand"}`} style={{ width: `${pct(m.netCents, maxNet)}%` }} />
                </div>
              </li>
            );
          })}
        </ul>
      </div>

      {/* Honestidade (13.0) */}
      <div className="card mt-4 border-dashed p-5">
        <h2 className="text-sm font-medium">Como ler este MRR</h2>
        <p className="mt-2 text-xs opacity-70">
          A clínica cobra por atendimento, sem assinatura ou pacote recorrente do paciente, então não existe um MRR contratado. Esta visão estima a receita recorrente pela média dos meses já fechados (run-rate) e mede a recorrência real pelos pacientes que pagaram em mais de um mês. Quando houver cobrança recorrente de verdade (pacotes ou mensalidades), o MRR passa a sair dos contratos ativos, e não da média do recebido.
        </p>
      </div>

      <Link href="/relatorios/financeiro" className="mt-4 inline-flex items-center gap-1 text-sm text-brand hover:underline">
        Ver o relatório financeiro completo <IconArrowRight className="h-4 w-4" />
      </Link>
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: number | string; hint?: string }) {
  return (
    <div className="card p-4">
      <p className="text-xs opacity-60">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
      {hint && <p className="mt-0.5 text-xs opacity-60">{hint}</p>}
    </div>
  );
}
