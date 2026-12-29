import Link from "next/link";
import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { payments, payables, settlements, patients, clinics } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { brl, paymentStatusLabel, paymentStatusBadge } from "@/lib/format";
import {
  AR_OPEN_STATUSES,
  PAYABLE_CATEGORIES,
  payableStatusLabel,
  payableStatusBadge,
  recurrenceLabel,
  agingBucket,
  AGING_LABEL,
  daysOverdue,
  type AgingBucket,
} from "@/lib/books";
import {
  createPayable,
  markPayablePaid,
  cancelPayable,
  generateNextPayable,
  addManualReceivable,
  createSettlement,
  reconcilePayment,
  unreconcilePayment,
} from "@/lib/actions/books";
import PageHeader from "@/components/PageHeader";
import { SubmitButton } from "@/components/ui/SubmitButton";
import LinkPending from "@/components/ui/LinkPending";
import ConfirmReasonButton from "@/components/ui/ConfirmReasonButton";
import ConfirmSubmitButton from "@/components/ui/ConfirmSubmitButton";
import { IconArrowRight, IconWallet } from "@/components/icons";

export const metadata = { title: "Contas e conciliação" };

type Tab = "ar" | "ap" | "rec";
const fmtDue = (d: string | null) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString("pt-BR") : "—");

export default async function ContasPage({ searchParams }: { searchParams: Promise<{ tab?: string; ar?: string; ap?: string }> }) {
  const user = await requireUser();
  // Contas a pagar/receber e conciliação são financeiro restrito (spec 9.2):
  // não o balcão. finance.books não é concedido a secretária/médico.
  await requireCap(user, "finance.books");
  const { tab: tabParam, ar: arParam, ap: apParam } = await searchParams;
  const tab: Tab = tabParam === "ap" ? "ap" : tabParam === "rec" ? "rec" : "ar";
  const arOverdueOnly = arParam === "overdue";
  const apOverdueOnly = apParam === "overdue";

  const clinicList = user.clinicId
    ? []
    : await db.select({ id: clinics.id, name: clinics.name }).from(clinics).where(eq(clinics.companyId, user.companyId)).orderBy(clinics.name);

  // Dados por aba (consulta só o necessário).
  const arRows =
    tab === "ar"
      ? await db
          .select({ id: payments.id, description: payments.description, patientName: patients.name, isManual: payments.isManual, amountCents: payments.amountCents, amountPaidCents: payments.amountPaidCents, dueDate: payments.dueDate, status: payments.status })
          .from(payments)
          .leftJoin(patients, eq(payments.patientId, patients.id))
          .where(and(tenantFilter(user, payments.companyId, payments.clinicId), inArray(payments.status, [...AR_OPEN_STATUSES])))
          .orderBy(desc(payments.createdAt))
      : [];

  const apRows =
    tab === "ap"
      ? await db.select().from(payables).where(tenantFilter(user, payables.companyId, payables.clinicId)).orderBy(desc(payables.createdAt))
      : [];

  const [settleRows, paidRows] =
    tab === "rec"
      ? await Promise.all([
          db.select().from(settlements).where(tenantFilter(user, settlements.companyId, settlements.clinicId)).orderBy(desc(settlements.settledAt)),
          db
            .select({ id: payments.id, description: payments.description, patientName: patients.name, amountCents: payments.amountCents, settlementId: payments.settlementId, isManual: payments.isManual })
            .from(payments)
            .leftJoin(patients, eq(payments.patientId, patients.id))
            .where(and(tenantFilter(user, payments.companyId, payments.clinicId), eq(payments.status, "paid")))
            .orderBy(desc(payments.paidAt)),
        ])
      : [[], []];

  const clinicSelect = !user.clinicId ? (
    <div>
      <label className="label">Clínica</label>
      <select name="clinicId" required className="select">
        <option value="">— Escolha a clínica —</option>
        {clinicList.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
    </div>
  ) : null;

  const tabLink = (t: Tab, label: string) => (
    <Link href={`/financeiro/contas?tab=${t}`} role="tab" aria-selected={tab === t} aria-current={tab === t || undefined} className="vtab">{label}{tab === t ? null : <LinkPending />}</Link>
  );

  return (
    <div className="stagger">
      <PageHeader Icon={IconWallet} iconColor="#0d9488" title="Contas e conciliação" subtitle="Contas a receber, a pagar e conciliação com o provedor (base caixa).">
        <Link href="/financeiro" className="btn btn-outline">Cobranças</Link>
      </PageHeader>

      <div className="vtabs mb-4" role="tablist" aria-label="Contas e conciliação">
        {tabLink("ar", "A receber")}
        {tabLink("ap", "A pagar")}
        {tabLink("rec", "Conciliação")}
      </div>

      {tab === "ar" ? <ReceivablesTab rows={arRows} clinicSelect={clinicSelect} overdueOnly={arOverdueOnly} /> : null}
      {tab === "ap" ? <PayablesTab rows={apRows} clinicSelect={clinicSelect} overdueOnly={apOverdueOnly} /> : null}
      {tab === "rec" ? <ReconcileTab settleRows={settleRows} paidRows={paidRows} clinicSelect={clinicSelect} /> : null}
    </div>
  );
}

// ---- A receber (AR) + aging -------------------------------------------------
function ReceivablesTab({ rows, clinicSelect, overdueOnly }: { rows: { id: string; description: string; patientName: string | null; isManual: boolean; amountCents: number; amountPaidCents: number; dueDate: string | null; status: string }[]; clinicSelect: React.ReactNode; overdueOnly: boolean }) {
  const outstanding = (r: (typeof rows)[number]) => Math.max(0, r.amountCents - r.amountPaidCents);
  // Buckets de envelhecimento sempre sobre TODOS os recebíveis em aberto (contexto),
  // mesmo quando a lista abaixo está filtrada só nas vencidas.
  const buckets: Record<AgingBucket, number> = { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90plus: 0 };
  for (const r of rows) buckets[agingBucket(r.dueDate ? new Date(`${r.dueDate}T00:00:00`) : null)] += outstanding(r);
  const isOverdue = (r: (typeof rows)[number]) => daysOverdue(r.dueDate ? new Date(`${r.dueDate}T00:00:00`) : null) > 0 && outstanding(r) > 0;
  const overdueCount = rows.filter(isOverdue).length;
  const shown = overdueOnly ? rows.filter(isOverdue) : rows;
  const total = shown.reduce((s, r) => s + outstanding(r), 0);
  const arHref = (over: boolean) => `/financeiro/contas?tab=ar${over ? "&ar=overdue" : ""}`;

  return (
    <div className="space-y-5">
      <div className="stagger-cards grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {(Object.keys(buckets) as AgingBucket[]).map((b) => (
          <div key={b} className="card card-pad min-w-0">
            <div className="whitespace-nowrap text-xs text-faint">{AGING_LABEL[b]}</div>
            <div className={`font-display text-lg font-bold ${b === "current" ? "text-ink" : "text-danger"}`}>{brl(buckets[b])}</div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div className="lg:col-span-2 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="section-title">Contas a receber em aberto</h2>
            <a href="/financeiro/contas/export?kind=ar" className="btn btn-sm btn-outline">Exportar CSV</a>
          </div>
          <div className="flex flex-wrap items-center gap-1.5" data-ar-filters>
            <Link href={arHref(false)} aria-current={!overdueOnly || undefined} className="chip" data-ar-all>Todas ({rows.length})</Link>
            <Link href={arHref(true)} aria-current={overdueOnly || undefined} className="chip" data-ar-overdue>Vencidas ({overdueCount})</Link>
          </div>
        {shown.length === 0 ? (
          <div className="empty">
            <p className="text-sm font-medium text-ink">{overdueOnly ? "Nenhum recebível vencido" : "Nenhum recebível em aberto"}</p>
            {overdueOnly ? <Link href={arHref(false)} className="link mt-2 inline-block text-xs" data-ar-clear>Ver todos</Link> : null}
          </div>
        ) : (
          <div className="table-wrap">
            <table className="w-full">
              <thead className="t-head"><tr><th>Descrição</th><th>Vencimento</th><th>Idade</th><th>Saldo</th><th></th></tr></thead>
              <tbody>
                {shown.map((r) => {
                  const d = daysOverdue(r.dueDate ? new Date(`${r.dueDate}T00:00:00`) : null);
                  return (
                    <tr key={r.id} className="t-row" data-ar-row>
                      <td>
                        <div className="font-medium text-ink">{r.description}</div>
                        <div className="text-xs text-faint">{r.isManual ? <span className="badge badge-muted">Manual</span> : (r.patientName ?? "—")} · <span className={`badge ${paymentStatusBadge[r.status] ?? "badge-muted"}`}>{paymentStatusLabel[r.status] ?? r.status}</span></div>
                      </td>
                      <td className="text-sm text-muted">{fmtDue(r.dueDate)}</td>
                      <td className={`text-sm ${d > 0 ? "font-semibold text-danger" : "text-faint"}`}>{d > 0 ? `${d}d` : "em dia"}</td>
                      <td className="font-semibold text-ink">{brl(outstanding(r))}</td>
                      <td className="text-right"><Link href={`/financeiro/${r.id}`} className="btn btn-sm btn-outline">Abrir <IconArrowRight className="h-4 w-4" /></Link></td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot><tr className="border-t border-line bg-surface-2 text-sm"><td className="px-4 py-3 font-medium text-muted" colSpan={3}>{shown.length} {overdueOnly ? "vencida(s)" : "em aberto"}</td><td className="px-4 py-3 font-bold text-ink">{brl(total)}</td><td /></tr></tfoot>
            </table>
          </div>
        )}
      </div>

      <div className="space-y-3">
        <form action={addManualReceivable} className="card card-pad space-y-2">
          <h3 className="text-sm font-semibold text-ink">Lançar recebível manual</h3>
          <p className="text-[11px] text-faint">Um recebível que não vem do provedor (ex.: repasse de convênio). É marcado como manual.</p>
          {clinicSelect}
          <div><label className="label">Descrição</label><input name="description" required className="input" placeholder="Ex.: Repasse convênio Unimed" /></div>
          <div><label className="label">Valor</label><input name="amount" required inputMode="decimal" className="input" placeholder="0,00" /></div>
          <div><label className="label">Vencimento</label><input name="dueDate" type="date" className="input" /></div>
          <SubmitButton className="btn btn-sm btn-primary w-full" pendingLabel="Lançando...">Lançar recebível</SubmitButton>
        </form>
      </div>
      </div>
    </div>
  );
}

// ---- A pagar (AP) -----------------------------------------------------------
function PayablesTab({ rows, clinicSelect, overdueOnly }: { rows: (typeof payables.$inferSelect)[]; clinicSelect: React.ReactNode; overdueOnly: boolean }) {
  // Vencida pelo calendário de Brasília (mesmo critério do AR nesta página, via
  // daysOverdue): sem isto, "hoje" saía da meia-noite do servidor (UTC) e uma
  // conta a pagar com vencimento HOJE aparecia vencida ~3h antes da virada SP.
  const isOverdue = (p: (typeof rows)[number]) => p.status === "open" && p.dueDate != null && daysOverdue(new Date(`${p.dueDate}T00:00:00`)) > 0;
  // Totais sempre sobre TODAS as contas (contexto), mesmo com a lista filtrada.
  const openTotal = rows.filter((p) => p.status === "open").reduce((s, p) => s + p.amountCents, 0);
  const overdueTotal = rows.filter(isOverdue).reduce((s, p) => s + p.amountCents, 0);
  const overdueCount = rows.filter(isOverdue).length;
  const shown = overdueOnly ? rows.filter(isOverdue) : rows;
  const apHref = (over: boolean) => `/financeiro/contas?tab=ap${over ? "&ap=overdue" : ""}`;

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
      <div className="lg:col-span-2 space-y-4">
        <div className="stagger-cards grid grid-cols-2 gap-3">
          <div className="card card-pad"><div className="text-xs text-faint">Em aberto</div><div className="font-display text-xl font-bold text-warn">{brl(openTotal)}</div></div>
          <div className="card card-pad"><div className="text-xs text-faint">Vencidas</div><div className="font-display text-xl font-bold text-danger">{brl(overdueTotal)}</div></div>
        </div>
        <div className="flex items-center justify-between">
          <h2 className="section-title">Contas a pagar</h2>
          <a href="/financeiro/contas/export?kind=ap" className="btn btn-sm btn-outline">Exportar CSV</a>
        </div>
        <div className="flex flex-wrap items-center gap-1.5" data-ap-filters>
          <Link href={apHref(false)} aria-current={!overdueOnly || undefined} className="chip" data-ap-all>Todas ({rows.length})</Link>
          <Link href={apHref(true)} aria-current={overdueOnly || undefined} className="chip" data-ap-overdue>Vencidas ({overdueCount})</Link>
        </div>
        {shown.length === 0 ? (
          <div className="empty">
            <p className="text-sm font-medium text-ink">{overdueOnly ? "Nenhuma conta vencida" : "Nenhuma conta a pagar"}</p>
            {overdueOnly ? <Link href={apHref(false)} className="link mt-2 inline-block text-xs" data-ap-clear>Ver todas</Link> : null}
          </div>
        ) : (
          <div className="space-y-3">
            {shown.map((p) => {
              const over = isOverdue(p);
              return (
                <div key={p.id} className="card card-pad" data-ap-row>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="font-medium text-ink">{p.description}</div>
                      <div className="text-xs text-faint">{p.category}{p.supplier ? ` · ${p.supplier}` : ""} · venc. {fmtDue(p.dueDate)}{p.recurrence !== "none" ? ` · ${recurrenceLabel[p.recurrence]}` : ""}</div>
                    </div>
                    <div className="text-right">
                      <div className="font-semibold text-ink">{brl(p.amountCents)}</div>
                      {over ? <span className="badge badge-danger"><span className="dot" /> Vencida</span> : <span className={`badge ${payableStatusBadge[p.status]}`}>{payableStatusLabel[p.status]}</span>}
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {p.status === "open" ? (
                      <>
                        <ConfirmSubmitButton
                          action={markPayablePaid}
                          fields={{ id: p.id }}
                          danger={false}
                          triggerLabel="Marcar paga"
                          triggerClassName="btn btn-sm btn-outline"
                          triggerProps={{ "data-pay-payable": p.id }}
                          title="Registrar pagamento da conta?"
                          description={<>Marcar a conta <strong>{p.description}</strong> de <strong>{brl(p.amountCents)}</strong> como paga? Ela entra no caixa como saída e não há como reabrir pela tela.</>}
                          confirmLabel="Marcar paga"
                          cancelLabel="Voltar"
                          successMessage="Conta marcada como paga."
                        />
                        <ConfirmReasonButton
                          action={cancelPayable}
                          fields={{ id: p.id }}
                          triggerLabel="Cancelar"
                          triggerClassName="btn btn-sm btn-danger-ghost"
                          title="Cancelar esta conta a pagar?"
                          description={<>A conta de <strong>{brl(p.amountCents)}</strong> passa a Cancelada e deixa de entrar no fluxo de caixa. O registro é mantido. Informe o motivo.</>}
                          confirmLabel="Cancelar conta"
                          successMessage="Conta cancelada."
                        />
                      </>
                    ) : null}
                    {p.recurrence !== "none" && p.nextRunDate && p.status !== "canceled" ? (
                      <form action={generateNextPayable}><input type="hidden" name="id" value={p.id} /><SubmitButton className="btn btn-sm btn-outline" pendingLabel="Gerando...">Gerar próxima ({fmtDue(p.nextRunDate)})</SubmitButton></form>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="space-y-3">
        <form action={createPayable} className="card card-pad space-y-2">
          <h3 className="text-sm font-semibold text-ink">Nova conta a pagar</h3>
          {clinicSelect}
          <div><label className="label">Categoria</label><select name="category" className="select">{PAYABLE_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}</select></div>
          <div><label className="label">Fornecedor</label><input name="supplier" className="input" placeholder="Ex.: Imobiliária Centro" /></div>
          <div><label className="label">Descrição</label><input name="description" required className="input" placeholder="Ex.: Aluguel da unidade" /></div>
          <div><label className="label">Valor</label><input name="amount" required inputMode="decimal" className="input" placeholder="0,00" /></div>
          <div><label className="label">Vencimento</label><input name="dueDate" type="date" className="input" /></div>
          <div><label className="label">Recorrência</label><select name="recurrence" className="select"><option value="none">Sem recorrência</option><option value="monthly">Mensal</option><option value="weekly">Semanal</option></select></div>
          <SubmitButton className="btn btn-sm btn-primary w-full" pendingLabel="Criando...">Criar conta</SubmitButton>
        </form>
      </div>
    </div>
  );
}

// ---- Conciliação ------------------------------------------------------------
function ReconcileTab({ settleRows, paidRows, clinicSelect }: { settleRows: (typeof settlements.$inferSelect)[]; paidRows: { id: string; description: string; patientName: string | null; amountCents: number; settlementId: string | null; isManual: boolean }[]; clinicSelect: React.ReactNode }) {
  const matched = paidRows.filter((p) => p.settlementId);
  const unmatched = paidRows.filter((p) => !p.settlementId);
  const confirmedInApp = paidRows.reduce((s, p) => s + p.amountCents, 0);
  const settledTotal = settleRows.reduce((s, r) => s + r.amountCents, 0);
  const matchedTotal = matched.reduce((s, p) => s + p.amountCents, 0);
  const gap = confirmedInApp - matchedTotal; // ainda não conciliado no app

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
      <div className="lg:col-span-2 space-y-4">
        <div className="stagger-cards grid grid-cols-2 gap-3 sm:grid-cols-3">
          <div className="card card-pad"><div className="text-xs text-faint">Confirmado no app</div><div className="font-display text-lg font-bold text-ink">{brl(confirmedInApp)}</div></div>
          <div className="card card-pad"><div className="text-xs text-faint">Repassado (provedor)</div><div className="font-display text-lg font-bold text-ink">{brl(settledTotal)}</div></div>
          <div className="card card-pad"><div className="text-xs text-faint">A conciliar</div><div className={`font-display text-lg font-bold ${gap > 0 ? "text-warn" : "text-success"}`}>{brl(gap)}</div></div>
        </div>

        {unmatched.length > 0 ? (
          <div className="rounded-xl border border-warn/30 bg-warn-50 px-4 py-3 text-sm text-warn">
            {unmatched.length} pagamento(s) confirmado(s) no app ainda sem repasse conciliado. Nada é escondido: concilie abaixo quando o repasse chegar.
          </div>
        ) : (
          <div className="rounded-xl border border-success/30 bg-success-50 px-4 py-3 text-sm text-success">Todos os pagamentos confirmados estão conciliados a um repasse.</div>
        )}

        <div>
          <h2 className="section-title mb-2">Repasses do provedor</h2>
          {settleRows.length === 0 ? (
            <div className="empty"><p className="text-sm font-medium text-ink">Nenhum repasse registrado</p></div>
          ) : (
            <div className="space-y-2">
              {settleRows.map((s) => {
                const linked = matched.filter((p) => p.settlementId === s.id);
                const linkedTotal = linked.reduce((a, p) => a + p.amountCents, 0);
                const diff = s.amountCents - linkedTotal;
                return (
                  <div key={s.id} className="card card-pad">
                    <div className="flex items-center justify-between">
                      <div><div className="font-medium text-ink">{s.reference}</div><div className="text-xs text-faint">{s.provider} · repassado {fmtDue(s.settledAt)}</div></div>
                      <div className="text-right"><div className="font-semibold text-ink">{brl(s.amountCents)}</div><div className={`text-xs ${diff === 0 ? "text-success" : "text-warn"}`}>{diff === 0 ? "conciliado" : `diferença ${brl(diff)}`}</div></div>
                    </div>
                    {linked.length > 0 ? (
                      <ul className="mt-2 space-y-1 border-t border-line pt-2 text-sm">
                        {linked.map((p) => (
                          <li key={p.id} className="flex items-center justify-between gap-2">
                            <span className="text-muted">{p.description} · {brl(p.amountCents)}</span>
                            <form action={unreconcilePayment}><input type="hidden" name="paymentId" value={p.id} /><SubmitButton className="link text-xs" pendingLabel="desfazendo...">desfazer</SubmitButton></form>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {unmatched.length > 0 && settleRows.length > 0 ? (
          <form action={reconcilePayment} className="card card-pad space-y-2">
            <h3 className="text-sm font-semibold text-ink">Conciliar pagamento a um repasse</h3>
            <div><label className="label">Pagamento confirmado (sem repasse)</label>
              <select name="paymentId" required className="select"><option value="">— Escolha —</option>{unmatched.map((p) => <option key={p.id} value={p.id}>{p.description} · {brl(p.amountCents)}</option>)}</select>
            </div>
            <div><label className="label">Repasse</label>
              <select name="settlementId" required className="select"><option value="">— Escolha —</option>{settleRows.map((s) => <option key={s.id} value={s.id}>{s.reference} · {brl(s.amountCents)}</option>)}</select>
            </div>
            <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Conciliando...">Conciliar</SubmitButton>
          </form>
        ) : null}
      </div>

      <div className="space-y-3">
        <form action={createSettlement} className="card card-pad space-y-2">
          <h3 className="text-sm font-semibold text-ink">Registrar repasse</h3>
          <p className="text-[11px] text-faint">Na Fase 4 os lotes chegam do Asaas automaticamente. Aqui você registra um lote para conciliar.</p>
          {clinicSelect}
          <div><label className="label">Referência</label><input name="reference" required className="input" placeholder="Ex.: Repasse Asaas 2026-12-05" /></div>
          <div><label className="label">Valor repassado</label><input name="amount" required inputMode="decimal" className="input" placeholder="0,00" /></div>
          <div><label className="label">Data do repasse</label><input name="settledAt" type="date" required className="input" /></div>
          <SubmitButton className="btn btn-sm btn-primary w-full" pendingLabel="Registrando...">Registrar repasse</SubmitButton>
        </form>
      </div>
    </div>
  );
}
