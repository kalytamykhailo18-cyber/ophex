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
    <div className="stagger">
      <PageHeader backHref="/relatorios" backLabel="Relatórios" title="Receita recorrente (MRR)" subtitle="A receita que entra mês a mês e o quanto dela é recorrente, para a gestão comercial da clínica.">
        <div className="flex items-center gap-2">
          <a href={`/relatorios/mrr/export${clinicFilter ? `?clinic=${clinicFilter}` : ""}`} className="btn btn-sm btn-outline">Exportar CSV</a>
          <Link href="/relatorios" className="btn btn-sm btn-ghost">Relatórios</Link>
        </div>
      </PageHeader>

      {!user.clinicId && clinicList.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2 text-xs">
          <span className="text-faint">Clínica:</span>
          <FilterLink href={reportHref("/relatorios/mrr", undefined, null)} active={!clinicFilter}>Todas</FilterLink>
          {clinicList.map((c) => (
            <FilterLink key={c.id} href={reportHref("/relatorios/mrr", undefined, c.id)} active={clinicFilter === c.id}>{c.name}</FilterLink>
          ))}
        </div>
      )}

      <p className="mb-4 text-xs text-faint">Últimos 12 meses · fuso de Brasília · regime de caixa (conta quando o pagamento entra), líquido de estorno, pelo mês do pagamento.</p>

      {/* Estado "sem dados ainda": uma clínica recém-criada veria só zeros e 12
          barras vazias, sem saber se o relatório está certo ou quebrado. Deixamos
          claro que ainda não há pagamentos, em vez de uma parede de R$ 0,00 muda. */}
      {totalReceived === 0 && (
        <div className="anim-field card mb-4 border-dashed p-5 text-sm text-muted" data-mrr-empty>
          Ainda não há pagamentos recebidos nos últimos 12 meses{clinicFilter ? " para esta clínica" : ""}. Assim que as cobranças forem pagas, a receita recorrente e a recorrência dos pacientes aparecem aqui.
        </div>
      )}

      {/* Destaques */}
      <div className="stagger-cards grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label={`MRR estimado (média de ${completeMonthsUsed || 0} ${completeMonthsUsed === 1 ? "mês" : "meses"})`} value={brl(mrrRunRate)} />
        <Stat label="Recebido (12 meses)" value={brl(totalReceived)} />
        <Stat label="Pacientes recorrentes" value={recurringPatients} hint={`${pct(recurringPatients, payingPatients)}% dos pagantes`} />
        <Stat label="Pacientes pagantes" value={payingPatients} />
      </div>

      {/* Receita mês a mês */}
      <div className="card mt-5 p-5">
        <h2 className="text-sm font-medium">Recebido mês a mês</h2>
        <p className="mt-1 text-xs text-faint">O mês em curso é parcial. O MRR estimado usa só os meses já fechados.</p>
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
                    {isCurrent && <span className="ml-2 rounded badge badge-warn">em curso</span>}
                  </span>
                  <span className="flex items-center gap-2">
                    {momPct != null && (
                      <span className={`rounded px-1.5 py-0.5 text-[10px] tabular-nums ${momPct > 0 ? "bg-success-50 text-success" : momPct < 0 ? "bg-danger-50 text-danger" : "bg-surface-2 text-muted"}`} data-mom={momPct} title="Variação frente ao mês anterior">
                        {momPct > 0 ? "+" : ""}{momPct}%
                      </span>
                    )}
                    <span className="font-semibold tabular-nums" data-net>{brl(m.netCents)}</span>
                  </span>
                </div>
                <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-surface-2">
                  <div className={`bar-grow h-full rounded-full ${isCurrent ? "bg-brand/40" : "bg-brand"}`} style={{ width: `${m.netCents > 0 ? Math.max(4, pct(m.netCents, maxNet)) : 0}%` }} />
                </div>
              </li>
            );
          })}
        </ul>
      </div>

      {/* Honestidade (13.0) */}
      <div className="card mt-4 border-dashed p-5">
        <h2 className="text-sm font-medium">Como ler este MRR</h2>
        <p className="mt-2 text-xs text-muted">
          A clínica cobra por atendimento, sem assinatura ou pacote recorrente do paciente, então não existe um MRR contratado. Esta visão estima a receita recorrente pela média dos meses já fechados (run-rate) e mede a recorrência real pelos pacientes que pagaram em mais de um mês. Quando houver cobrança recorrente de verdade (pacotes ou mensalidades), o MRR passa a sair dos contratos ativos, e não da média do recebido.
        </p>
      </div>

      <Link href="/relatorios/financeiro" className="mt-4 inline-flex items-center gap-1 text-sm link">
        Ver o relatório financeiro completo <IconArrowRight className="h-4 w-4" />
      </Link>
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: number | string; hint?: string }) {
  return (
    <div className="card p-4">
      <p className="text-xs text-faint">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
      {hint && <p className="mt-0.5 text-xs text-faint">{hint}</p>}
    </div>
  );
}
