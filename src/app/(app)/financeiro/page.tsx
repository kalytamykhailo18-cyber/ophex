import Link from "next/link";
import { and, count, desc, eq, gte, inArray, isNotNull, isNull, lt, ne, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { payments, patients } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { brl, paymentMethodLabel, paymentStatusLabel, paymentStatusBadge } from "@/lib/format";
import { daysOverdue, AR_OPEN_STATUSES } from "@/lib/books";
import { saoPauloMonthStart, saoPauloCalendarDateUtc } from "@/lib/tz";
import { markPaid } from "@/lib/actions/payments";
import PaymentForm from "@/components/PaymentForm";
import AutofocusHashTarget from "@/components/ui/AutofocusHashTarget";
import FinanceFilters from "@/components/financeiro/FinanceFilters";
import LinkPending from "@/components/ui/LinkPending";
import PageHeader from "@/components/PageHeader";
import { IconWallet, IconClock, IconCheck, IconArrowRight, IconChevron } from "@/components/icons";
import ConfirmSubmitButton from "@/components/ui/ConfirmSubmitButton";

export const metadata = { title: "Financeiro" };

export default async function FinanceiroPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; period?: string; pg?: string }>;
}) {
  const user = await requireUser();
  await requireCap(user, "finance.view");
  const { status: statusParam, period: periodParam, pg } = await searchParams;
  const status = ["open", "pending", "overdue", "paid", "partially_paid", "canceled", "refunded", "partially_refunded"].includes(statusParam ?? "") ? statusParam! : "all";
  const period = ["month", "last"].includes(periodParam ?? "") ? periodParam! : "all";

  const base = tenantFilter(user, payments.companyId, payments.clinicId);

  // Conjunto canônico de cobranças "em aberto" (a receber) — idêntico ao
  // OPEN_STATUSES das ações de pagamento e ao AR_OPEN_STATUSES dos livros. Uma
  // cobrança deixa de ser "só pendente" assim que o link é enviado (vira "sent"),
  // mas continua a ser dinheiro a receber: o resumo e os filtros tratavam só
  // "pending", então enviar o link fazia a cobrança sumir de "A receber" e dos
  // filtros. Agora todo o fluxo em aberto conta junto.
  const openList = sql.join(AR_OPEN_STATUSES.map((s) => sql`${s}`), sql`, `);
  const openSet = new Set<string>(AR_OPEN_STATUSES);
  // "Marcar pago" só nas abertas de saldo cheio; a parcial tem fluxo próprio de
  // quitação no detalhe (não sobrescrever o valor já recebido num clique).
  const canMarkPaid = (s: string) => openSet.has(s) && s !== "partially_paid";

  // "Hoje" no calendário de Brasília (a coluna dueDate é uma data YYYY-MM-DD; o
  // servidor roda em UTC, então a meia-noite local adiantava a virada ~3h). Mesmo
  // critério de vencimento do resto do financeiro (daysOverdue, INC337/345) e de
  // bucketing de mês do dashboard/relatórios.
  const now = new Date();
  const spToday = saoPauloCalendarDateUtc(now); // meia-noite UTC da data-calendário SP
  const pad = (n: number) => String(n).padStart(2, "0");
  const todayStr = `${spToday.getUTCFullYear()}-${pad(spToday.getUTCMonth() + 1)}-${pad(spToday.getUTCDate())}`;

  // isOverdue para renderizar cada linha (mesma regra usada nas somas em SQL):
  // vencida quando a data de vencimento é anterior a hoje no fuso de Brasília.
  const isOverdue = (p: { status: string; dueDate: string | null }) =>
    openSet.has(p.status) && p.dueDate != null && daysOverdue(new Date(`${p.dueDate}T00:00:00`)) > 0;

  // Resumo (posição da clínica, todo o período) direto no banco, sem carregar
  // todas as cobranças na memória. overdue é um subconjunto das abertas (vencidas).
  const summaryPromise = db
    .select({
      received: sql<number>`coalesce(sum(case when ${payments.status} = 'paid' then ${payments.amountCents} else 0 end), 0)`,
      receivable: sql<number>`coalesce(sum(case when ${payments.status} in (${openList}) then ${payments.amountCents} else 0 end), 0)`,
      overdue: sql<number>`coalesce(sum(case when ${payments.status} in (${openList}) and ${payments.dueDate} is not null and ${payments.dueDate} < ${todayStr} then ${payments.amountCents} else 0 end), 0)`,
      refunded: sql<number>`coalesce(sum(case when ${payments.status} = 'refunded' then ${payments.amountCents} else 0 end), 0)`,
      total: count(),
    })
    .from(payments)
    .where(base);

  // Filtros da tabela, aplicados em SQL para que a paginação seja correta.
  // Início do mês atual e do anterior no fuso de Brasília (não na virada UTC do
  // servidor): sem isso, um recebimento perto da virada do mês em SP caía no mês
  // errado no filtro "Mês atual"/"Mês passado". 1ms antes do início deste mês cai
  // no mês anterior em SP.
  const monthStart = saoPauloMonthStart(now);
  const lastMonthStart = saoPauloMonthStart(new Date(monthStart.getTime() - 1));
  const conds: SQL[] = [base];
  if (status === "open") conds.push(inArray(payments.status, [...AR_OPEN_STATUSES]));
  else if (status === "overdue") conds.push(inArray(payments.status, [...AR_OPEN_STATUSES]), isNotNull(payments.dueDate), lt(payments.dueDate, todayStr));
  else if (status !== "all") conds.push(eq(payments.status, status as "pending" | "paid" | "partially_paid" | "canceled" | "refunded" | "partially_refunded"));
  if (period === "month") conds.push(gte(payments.createdAt, monthStart));
  else if (period === "last") conds.push(and(gte(payments.createdAt, lastMonthStart), lt(payments.createdAt, monthStart))!);
  const listWhere = and(...conds);

  const filteredPromise = db
    .select({ n: count(), total: sql<number>`coalesce(sum(${payments.amountCents}), 0)` })
    .from(payments)
    .where(listWhere);

  const patientOptsPromise = db
    .select({ id: patients.id, name: patients.name })
    .from(patients)
    // Nova cobrança só para contato ativo: arquivado/anonimizado (LGPD) não recebem
    // cobranças novas (paridade com createPayment e com os seletores de agenda/espera).
    .where(and(tenantFilter(user, patients.companyId, patients.clinicId), isNull(patients.archivedAt), ne(patients.lgpdStatus, "anonymized")))
    .orderBy(patients.name);

  const [summaryRows, filteredRows, patientOpts] = await Promise.all([summaryPromise, filteredPromise, patientOptsPromise]);

  const received = Number(summaryRows[0]?.received ?? 0);
  const receivable = Number(summaryRows[0]?.receivable ?? 0);
  const overdue = Number(summaryRows[0]?.overdue ?? 0);
  const refunded = Number(summaryRows[0]?.refunded ?? 0);
  const totalCount = Number(summaryRows[0]?.total ?? 0);

  const filteredCount = Number(filteredRows[0]?.n ?? 0);
  const listTotal = Number(filteredRows[0]?.total ?? 0);

  const PAGE_SIZE = 25;
  const pgParam = Math.max(1, parseInt(pg ?? "1", 10) || 1);
  const pageCount = Math.max(1, Math.ceil(filteredCount / PAGE_SIZE));
  const page = Math.min(pgParam, pageCount);

  const list = await db
    .select({
      id: payments.id,
      description: payments.description,
      amountCents: payments.amountCents,
      method: payments.method,
      status: payments.status,
      dueDate: payments.dueDate,
      createdAt: payments.createdAt,
      appointmentId: payments.appointmentId,
      patientName: patients.name,
    })
    .from(payments)
    .leftJoin(patients, eq(payments.patientId, patients.id))
    .where(listWhere)
    .orderBy(desc(payments.createdAt))
    .limit(PAGE_SIZE)
    .offset((page - 1) * PAGE_SIZE);

  const pageHref = (n: number) => {
    const params = new URLSearchParams();
    if (status !== "all") params.set("status", status);
    if (period !== "all") params.set("period", period);
    if (n > 1) params.set("pg", String(n));
    const s = params.toString();
    return s ? `/financeiro?${s}` : "/financeiro";
  };

  const fmtDue = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit" });

  return (
    <div>
      <PageHeader Icon={IconWallet} iconColor="#15935f" title="Financeiro" subtitle="Cobranças e recebimentos da clínica." />

      {/* Os cartões de resumo (todo o período) agora filtram a lista: clicar em
          "Vencido" leva direto às cobranças vencidas. Como o número é de todo o
          período, o link zera o filtro de período para a lista bater com o valor. */}
      <div className="stagger grid grid-cols-2 gap-4 xl:grid-cols-4">
        <SummaryTile statusKey="paid" active={status === "paid"} tone="success" Icon={IconWallet} value={brl(received)} label="Recebido" />
        <SummaryTile statusKey="open" active={status === "open"} tone="warn" Icon={IconClock} value={brl(receivable)} label="A receber" />
        <SummaryTile statusKey="overdue" active={status === "overdue"} tone="danger" Icon={IconClock} value={brl(overdue)} label="Vencido" />
        <SummaryTile statusKey="refunded" active={status === "refunded"} tone="muted" Icon={IconWallet} value={brl(refunded)} label="Estornado" />
      </div>

      <div className="mt-6 grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div className="lg:col-span-2">
          {totalCount > 0 ? <FinanceFilters status={status} period={period} /> : null}

          {totalCount === 0 ? (
            <div className="empty">
              <IconWallet className="mb-2 h-6 w-6 text-faint" />
              <p className="text-sm font-medium text-ink">Nenhuma cobrança ainda</p>
              <p className="mt-1 text-xs text-muted">Registre a primeira cobrança no formulário ao lado.</p>
            </div>
          ) : list.length === 0 ? (
            <div className="empty">
              <IconWallet className="mb-2 h-6 w-6 text-faint" />
              <p className="text-sm font-medium text-ink">Nenhuma cobrança neste filtro</p>
              <p className="mt-1 text-xs text-muted">Ajuste o status ou o período.</p>
              {(status !== "all" || period !== "all") ? (
                <Link href="/financeiro" className="btn btn-sm btn-outline mt-3" data-finance-clear>Ver todas as cobranças<LinkPending /></Link>
              ) : null}
            </div>
          ) : (
            <>
            <div className="table-wrap hidden md:block">
              <table className="w-full">
                <thead className="t-head">
                  <tr>
                    <th>Descrição</th>
                    <th>Vencimento</th>
                    <th>Valor</th>
                    <th>Status</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((p) => {
                    const over = isOverdue(p);
                    return (
                      <tr key={p.id} className="t-row">
                        <td>
                          <div className="font-medium text-ink">{p.description}</div>
                          <div className="text-xs text-faint">{p.patientName ?? "—"} · {paymentMethodLabel[p.method]}{p.appointmentId ? " · vinculada a consulta" : ""}</div>
                        </td>
                        <td className={`text-sm ${over ? "font-semibold text-danger" : "text-muted"}`}>
                          {p.dueDate ? fmtDue(p.dueDate) : "—"}
                        </td>
                        <td className="font-semibold text-ink">{brl(p.amountCents)}</td>
                        <td>
                          {over ? (
                            <span className="badge badge-danger"><span className="dot" /> Vencida</span>
                          ) : (
                            <span className={`badge ${paymentStatusBadge[p.status] ?? "badge-muted"}`}>{paymentStatusLabel[p.status] ?? p.status}</span>
                          )}
                        </td>
                        <td className="text-right">
                          <div className="flex items-center justify-end gap-2">
                            {canMarkPaid(p.status) ? (
                              <ConfirmSubmitButton
                                action={markPaid}
                                fields={{ id: p.id }}
                                danger={false}
                                triggerLabel={<><IconCheck className="h-4 w-4" /> Marcar pago</>}
                                triggerClassName="btn btn-sm btn-outline"
                                triggerProps={{ "data-mark-paid": p.id }}
                                title="Registrar recebimento?"
                                description={<>Marcar a cobrança de <strong>{brl(p.amountCents)}</strong>{p.patientName ? <> de <strong>{p.patientName}</strong></> : null} como paga? Confira se é a cobrança certa: isto confirma a consulta vinculada e não se desfaz num clique.</>}
                                confirmLabel="Marcar pago"
                                cancelLabel="Voltar"
                                successMessage="Recebimento registrado."
                              />
                            ) : null}
                            <Link href={`/financeiro/${p.id}`} className="btn btn-sm btn-outline">Detalhes <IconArrowRight className="h-4 w-4" /></Link>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="border-t border-line bg-surface-2 text-sm">
                    <td className="px-4 py-3 font-medium text-muted" colSpan={2}>
                      {filteredCount} {filteredCount === 1 ? "cobrança" : "cobranças"}
                    </td>
                    <td className="px-4 py-3 font-bold text-ink">{brl(listTotal)}</td>
                    <td colSpan={2} />
                  </tr>
                </tfoot>
              </table>
            </div>

            {/* Celular: cada cobrança vira um cartão empilhado (§ responsivo:
                tabelas→cartões), sem rolar a tabela de lado. */}
            <div className="md:hidden" data-finance-cards>
              <ul className="stagger-cards space-y-2">
                {list.map((p) => {
                  const over = isOverdue(p);
                  return (
                    <li key={p.id} className="card card-pad">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="truncate font-medium text-ink" title={p.description}>{p.description}</div>
                          <div className="text-xs text-faint">{p.patientName ?? "—"} · {paymentMethodLabel[p.method]}{p.appointmentId ? " · consulta" : ""}</div>
                        </div>
                        <div className="shrink-0 text-right font-semibold text-ink">{brl(p.amountCents)}</div>
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                        {over ? (
                          <span className="badge badge-danger"><span className="dot" /> Vencida</span>
                        ) : (
                          <span className={`badge ${paymentStatusBadge[p.status] ?? "badge-muted"}`}>{paymentStatusLabel[p.status] ?? p.status}</span>
                        )}
                        <span className={over ? "font-semibold text-danger" : "text-muted"}>
                          {p.dueDate ? fmtDue(p.dueDate) : "sem vencimento"}
                        </span>
                      </div>
                      <div className="mt-3 flex items-center gap-2">
                        {canMarkPaid(p.status) ? (
                          <ConfirmSubmitButton
                            action={markPaid}
                            fields={{ id: p.id }}
                            danger={false}
                            triggerLabel={<><IconCheck className="h-4 w-4" /> Marcar pago</>}
                            triggerClassName="btn btn-sm btn-outline w-full flex-1"
                            triggerProps={{ "data-mark-paid": p.id }}
                            title="Registrar recebimento?"
                            description={<>Marcar a cobrança de <strong>{brl(p.amountCents)}</strong>{p.patientName ? <> de <strong>{p.patientName}</strong></> : null} como paga? Confira se é a cobrança certa: isto confirma a consulta vinculada e não se desfaz num clique.</>}
                            confirmLabel="Marcar pago"
                            cancelLabel="Voltar"
                            successMessage="Recebimento registrado."
                          />
                        ) : null}
                        <Link href={`/financeiro/${p.id}`} className={`btn btn-sm btn-outline ${canMarkPaid(p.status) ? "" : "flex-1"}`}>Detalhes <IconArrowRight className="h-4 w-4" /></Link>
                      </div>
                    </li>
                  );
                })}
              </ul>
              <div className="mt-3 flex items-center justify-between rounded-xl bg-surface-2 px-4 py-3 text-sm">
                <span className="font-medium text-muted">{filteredCount} {filteredCount === 1 ? "cobrança" : "cobranças"}</span>
                <span className="font-bold text-ink">{brl(listTotal)}</span>
              </div>
            </div>

            {pageCount > 1 ? (
              <nav className="mt-4 flex items-center justify-between gap-3 text-sm" aria-label="Paginação de cobranças" data-finance-pagination>
                <span className="text-muted">
                  {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, filteredCount)} de {filteredCount}
                </span>
                <div className="flex items-center gap-2">
                  {page > 1 ? (
                    <Link href={pageHref(page - 1)} className="btn btn-sm btn-outline" data-page-prev>Anterior<LinkPending /></Link>
                  ) : (
                    <span className="btn btn-sm btn-outline pointer-events-none opacity-50">Anterior</span>
                  )}
                  <span className="text-faint">Página {page} de {pageCount}</span>
                  {page < pageCount ? (
                    <Link href={pageHref(page + 1)} className="btn btn-sm btn-outline" data-page-next>Próxima<LinkPending /></Link>
                  ) : (
                    <span className="btn btn-sm btn-outline pointer-events-none opacity-50">Próxima</span>
                  )}
                </div>
              </nav>
            ) : null}
            </>
          )}
        </div>

        <div id="novo" className="space-y-3 scroll-mt-24">
          <AutofocusHashTarget id="novo" />
          <PaymentForm patients={patientOpts} />
          <p className="rounded-xl border border-dashed border-line-strong bg-surface-2 px-4 py-3 text-xs text-muted">
            Nesta demonstração a cobrança é registrada no sistema. A emissão real de PIX, boleto
            e cartão conecta a um provedor (Asaas, Mercado Pago ou Stripe) na fase de pagamentos.
          </p>
        </div>
      </div>
    </div>
  );
}

const TILE_TONE = {
  success: { chip: "bg-success-50 text-success", value: "text-success" },
  warn: { chip: "bg-warn-50 text-warn", value: "text-warn" },
  danger: { chip: "bg-danger-50 text-danger", value: "text-danger" },
  muted: { chip: "bg-surface-2 text-muted", value: "text-ink" },
} as const;

function SummaryTile({
  statusKey,
  active,
  tone,
  Icon,
  value,
  label,
}: {
  statusKey: string;
  active: boolean;
  tone: keyof typeof TILE_TONE;
  Icon: (p: { className?: string }) => React.ReactNode;
  value: string;
  label: string;
}) {
  const t = TILE_TONE[tone];
  // Alterna: clicar um cartão já ativo limpa o filtro (volta a "Todos") em vez de
  // ser um clique morto na mesma URL — coerente com o selo "Filtrando".
  const href = active ? "/financeiro" : `/financeiro?status=${statusKey}`;
  return (
    <Link
      href={href}
      aria-current={active || undefined}
      data-summary-tile={label}
      title={active ? `Remover o filtro ${label}` : `Filtrar por ${label}`}
      className={`group card card-pad card-hover min-w-0 block ${active ? "border-brand ring-2 ring-brand" : ""}`}
    >
      <div className="mb-3 flex items-start justify-between gap-2">
        <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${t.chip}`}><Icon className="h-5 w-5" /></span>
        <span
          className={`inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[10px] font-semibold uppercase tracking-wide transition-colors duration-150 ${
            active
              ? "border-brand bg-brand text-white"
              : "border-line bg-surface-2 text-muted group-hover:border-brand group-hover:bg-brand-50 group-hover:text-brand"
          }`}
        >
          {active ? <><IconCheck className="h-3 w-3" /> Filtrando</> : <>Filtrar <IconChevron className="h-3 w-3 transition-transform group-hover:translate-x-0.5" /></>}
        </span>
      </div>
      <div className={`font-display text-lg font-bold sm:text-2xl xl:text-xl ${t.value}`}>{value}</div>
      <div className="text-sm text-muted">{label}</div>
    </Link>
  );
}
