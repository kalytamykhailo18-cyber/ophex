import Link from "next/link";
import { notFound } from "next/navigation";
import { and, eq, asc } from "drizzle-orm";
import { db } from "@/db";
import { payments, paymentEvents, patients, appointments } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { brl, paymentMethodLabel, paymentStatusLabel, paymentStatusBadge } from "@/lib/format";
import { daysOverdue } from "@/lib/books";
import {
  markPaid,
  sendChargeLink,
  markViewed,
  simulatePaidWebhook,
  recordPartialPayment,
  simulateCardDeclined,
  expireCharge,
  cancelCharge,
  openDispute,
  resolveDispute,
} from "@/lib/actions/payments";
import RefundChargeForm from "@/components/financeiro/RefundChargeForm";
import PageHeader from "@/components/PageHeader";
import { SubmitButton } from "@/components/ui/SubmitButton";
import ConfirmReasonButton from "@/components/ui/ConfirmReasonButton";
import ConfirmSubmitButton from "@/components/ui/ConfirmSubmitButton";
import { IconArrowRight } from "@/components/icons";

export const metadata = { title: "Cobrança" };

const OPEN = new Set(["pending", "sent", "awaiting", "partially_paid", "failed"]);
// Floating appointment slot: render in process UTC to match the agenda (no timeZone).
const dt = (d: Date) => d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" });
// True instant (event timestamps): render in the clinic timezone.
const dtInstant = (d: Date) => d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });

export default async function ChargeDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  await requireCap(user, "finance.view");
  const { id } = await params;

  const rows = await db
    .select({
      id: payments.id,
      description: payments.description,
      amountCents: payments.amountCents,
      amountPaidCents: payments.amountPaidCents,
      amountRefundedCents: payments.amountRefundedCents,
      method: payments.method,
      status: payments.status,
      dueDate: payments.dueDate,
      createdAt: payments.createdAt,
      sentAt: payments.sentAt,
      sentChannel: payments.sentChannel,
      sentResult: payments.sentResult,
      viewedAt: payments.viewedAt,
      paidAt: payments.paidAt,
      refundedAt: payments.refundedAt,
      canceledAt: payments.canceledAt,
      expiredAt: payments.expiredAt,
      disputedAt: payments.disputedAt,
      failureReason: payments.failureReason,
      statusReason: payments.statusReason,
      appointmentId: payments.appointmentId,
      patientId: patients.id,
      patientName: patients.name,
      apptStart: appointments.startsAt,
      apptStatus: appointments.status,
    })
    .from(payments)
    .leftJoin(patients, eq(payments.patientId, patients.id))
    .leftJoin(appointments, eq(payments.appointmentId, appointments.id))
    .where(and(eq(payments.id, id), tenantFilter(user, payments.companyId, payments.clinicId)))
    .limit(1);

  const c = rows[0];
  if (!c) notFound();

  const eventRows = await db
    .select({ type: paymentEvents.type, label: paymentEvents.label, detail: paymentEvents.detail, actorName: paymentEvents.actorName, result: paymentEvents.result, createdAt: paymentEvents.createdAt })
    .from(paymentEvents)
    .where(eq(paymentEvents.paymentId, id))
    .orderBy(asc(paymentEvents.createdAt));

  // Vencida pelo calendário de Brasília (daysOverdue), não pela meia-noite do
  // servidor (UTC): perto da virada do dia em SP a cobrança com vencimento hoje
  // não deve constar como vencida antes da hora.
  const isOpen = OPEN.has(c.status);
  // "Vencida" vale para qualquer cobrança AINDA em aberto cujo vencimento passou
  // (não só "pending"): enviar o link (pending→sent) não deve apagar o atraso. Em
  // paridade com a lista (INC1023), que marca "Vencida" para todo o conjunto aberto.
  const overdue = isOpen && c.dueDate != null && daysOverdue(new Date(`${c.dueDate}T00:00:00`)) > 0;
  const isManagement = user.role === "owner" || user.role === "admin" || user.role === "manager";
  const balanceCents = Math.max(0, c.amountCents - c.amountPaidCents);

  // Linha do tempo auditada (spec 9.1): usa o log de eventos quando existe
  // (mostra quem/o-quê), com um "Cobrança criada" sintetizado se faltar; cai
  // para marcos derivados em cobranças antigas sem log.
  type TLE = { at: Date; label: string; note?: string | null; who?: string | null };
  let events: TLE[];
  if (eventRows.length > 0) {
    events = eventRows.map((e) => ({ at: e.createdAt, label: e.label, note: e.detail, who: e.actorName }));
    if (!eventRows.some((e) => e.type === "created")) events.unshift({ at: c.createdAt, label: "Cobrança criada" });
  } else {
    events = [{ at: c.createdAt, label: "Cobrança criada" }];
    if (c.sentAt) events.push({ at: c.sentAt, label: "Link registrado como enviado" });
    if (c.viewedAt) events.push({ at: c.viewedAt, label: "Link visualizado pelo paciente" });
    if (c.paidAt) events.push({ at: c.paidAt, label: "Pagamento recebido", note: c.statusReason });
    if (c.refundedAt) events.push({ at: c.refundedAt, label: "Estornada", note: c.statusReason });
    if (c.canceledAt) events.push({ at: c.canceledAt, label: "Cancelada", note: c.statusReason });
    events.sort((a, b) => a.at.getTime() - b.at.getTime());
  }

  // Alerta específico do estado atual (spec 9.4: razão + próxima ação, nunca
  // uma falha genérica).
  // Estado específico primeiro (razão + próxima ação), depois o aviso genérico de
  // vencimento. A ordem importa: uma cobrança recusada/expirada/em disputa que
  // também passou do vencimento mostra a mensagem acionável do seu estado, não o
  // "vencida" genérico. "pending"/"sent"/"awaiting" vencidas caem no aviso de
  // vencimento (nenhum estado específico se aplica).
  let banner: { tone: string; text: string } | null = null;
  if (c.status === "failed") banner = { tone: "danger", text: `Cartão recusado: ${c.failureReason ?? "motivo não informado"}. Oriente o paciente a tentar outro método; a reserva segue até expirar.` };
  else if (c.status === "expired") banner = { tone: "muted", text: "Reserva expirada: o pagamento não foi concluído na janela e o horário foi liberado na agenda." };
  else if (c.status === "in_dispute") banner = { tone: "danger", text: "Disputa/chargeback aberta. A consulta foi sinalizada, não cancelada — a decisão é humana. Verifique o prazo do provedor." };
  else if (c.status === "partially_paid") banner = { tone: "warn", text: `Pagamento parcial. Saldo restante ${brl(balanceCents)}; a consulta segue pendente até a quitação.` };
  else if (c.status === "partially_refunded") banner = { tone: "warn", text: `Estorno parcial. Estornado ${brl(c.amountRefundedCents)} de ${brl(c.amountCents)}.` };
  else if (overdue) banner = { tone: "danger", text: "Cobrança vencida. Reenvie o link ou registre o recebimento." };
  else if (c.sentResult === "failed" && isOpen) banner = { tone: "warn", text: "A última tentativa de envio do link falhou. Corrija o contato ou use outro canal." };

  const bannerClass: Record<string, string> = {
    danger: "border-danger/30 bg-danger-50 text-danger",
    warn: "border-warn/30 bg-warn-50 text-warn",
    muted: "border-line bg-surface-2 text-muted",
  };

  return (
    <div className="stagger">
      <PageHeader backHref="/financeiro" backLabel="Voltar ao financeiro" title={c.description} subtitle={`${brl(c.amountCents)} · ${paymentMethodLabel[c.method]}`}>
      </PageHeader>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        {overdue ? <span className="badge badge-danger"><span className="dot" /> Vencida</span> : <span className={`badge ${paymentStatusBadge[c.status] ?? "badge-muted"}`}>{paymentStatusLabel[c.status] ?? c.status}</span>}
        {c.dueDate ? <span className="text-xs text-faint">Vencimento {new Date(`${c.dueDate}T00:00:00`).toLocaleDateString("pt-BR")}</span> : null}
        {c.amountPaidCents > 0 && c.amountPaidCents < c.amountCents ? <span className="text-xs text-faint">Recebido {brl(c.amountPaidCents)} · saldo {brl(balanceCents)}</span> : null}
      </div>

      {banner ? <div className={`mb-4 rounded-xl border px-4 py-3 text-sm ${bannerClass[banner.tone]}`}>{banner.text}</div> : null}

      <div className="grid gap-5 lg:grid-cols-3">
        <div className="lg:col-span-2 space-y-5">
          <div className="card card-pad">
            <h2 className="section-title mb-3">Dados da cobrança</h2>
            <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 text-sm">
              <div><dt className="text-faint">Paciente</dt><dd className="text-ink">{c.patientName ? <Link href={`/pacientes/${c.patientId}`} className="link">{c.patientName}</Link> : "—"}</dd></div>
              <div><dt className="text-faint">Valor</dt><dd className="font-semibold text-ink">{brl(c.amountCents)}</dd></div>
              <div><dt className="text-faint">Forma</dt><dd className="text-ink">{paymentMethodLabel[c.method]}</dd></div>
              <div>
                <dt className="text-faint">Consulta vinculada</dt>
                <dd className="text-ink">
                  {c.appointmentId && c.apptStart ? (
                    <Link href={`/agenda/${c.appointmentId}`} className="link inline-flex items-center gap-1">{dt(c.apptStart)} <IconArrowRight className="inline h-3.5 w-3.5" /></Link>
                  ) : "Nenhuma"}
                </dd>
              </div>
            </dl>
          </div>

          <div className="card card-pad">
            <h2 className="section-title mb-3">Linha do tempo</h2>
            <ol className="space-y-3">
              {events.map((e, i) => (
                <li key={i} className="flex gap-3">
                  <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-brand" aria-hidden />
                  <div>
                    <div className="text-sm text-ink">{e.label}</div>
                    <div className="text-xs text-faint">{dtInstant(e.at)}{e.note ? ` · ${e.note}` : ""}{e.who ? ` · ${e.who}` : ""}</div>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </div>

        <div className="space-y-5">
          <div className="card card-pad">
            <h2 className="section-title mb-3">Ações</h2>
            {isOpen ? (
              <div className="space-y-3">
                {/* Enviar o link (canal + resultado de entrega visível). */}
                <form action={sendChargeLink} className="space-y-2">
                  <input type="hidden" name="id" value={c.id} />
                  <label htmlFor="charge-channel" className="label">Enviar link de pagamento</label>
                  <select id="charge-channel" name="channel" className="select"><option value="whatsapp">WhatsApp</option><option value="email">E-mail</option></select>
                  <div className="flex gap-2">
                    <SubmitButton className="btn btn-sm btn-outline flex-1" pendingLabel="Enviando...">Enviar link</SubmitButton>
                    <SubmitButton name="simulate" value="fail" className="btn btn-sm btn-ghost" title="Demonstra o tratamento de falha de entrega" pendingLabel="Enviando...">Simular falha</SubmitButton>
                  </div>
                </form>
                <form action={markViewed} className="border-t border-line pt-3">
                  <input type="hidden" name="id" value={c.id} />
                  <SubmitButton className="btn btn-sm btn-ghost w-full" pendingLabel="Registrando...">Registrar visualização do paciente</SubmitButton>
                </form>

                {/* Recebimento manual + webhook pago (fonte da verdade). */}
                <form action={markPaid} className="space-y-2 border-t border-line pt-3">
                  <input type="hidden" name="id" value={c.id} />
                  <label htmlFor="pay-reason" className="label">Registrar recebimento</label>
                  <input id="pay-reason" name="reason" type="text" placeholder="Observação (opcional)" className="input" />
                  <SubmitButton className="btn btn-sm btn-primary w-full" pendingLabel="Registrando...">Marcar como pago</SubmitButton>
                  {c.appointmentId && c.apptStatus === "pending_payment" ? <p className="text-[11px] text-faint">Isto confirma automaticamente a consulta vinculada.</p> : null}
                </form>
                <form action={simulatePaidWebhook}>
                  <input type="hidden" name="id" value={c.id} />
                  <SubmitButton className="btn btn-sm btn-outline w-full" pendingLabel="Simulando...">Simular webhook pago (Asaas)</SubmitButton>
                </form>

                {/* Pagamento parcial. */}
                <form action={recordPartialPayment} className="space-y-2 border-t border-line pt-3">
                  <input type="hidden" name="id" value={c.id} />
                  <label htmlFor="partial-amount" className="label">Pagamento parcial</label>
                  <input id="partial-amount" name="amount" type="text" inputMode="decimal" required placeholder="Ex.: 50,00" className="input" />
                  <SubmitButton className="btn btn-sm btn-outline w-full" pendingLabel="Registrando...">Registrar pagamento parcial</SubmitButton>
                </form>

                {/* Cartão recusado (razão específica). */}
                <form action={simulateCardDeclined} className="space-y-2 border-t border-line pt-3">
                  <input type="hidden" name="id" value={c.id} />
                  <label htmlFor="decline-reason" className="label">Simular recusa de cartão</label>
                  <select id="decline-reason" name="reason" className="select">
                    <option value="declined_by_issuer">Recusado pelo emissor</option>
                    <option value="insufficient_funds">Saldo/limite insuficiente</option>
                    <option value="incorrect_data">Dados do cartão incorretos</option>
                    <option value="expired_card">Cartão expirado</option>
                  </select>
                  <SubmitButton className="btn btn-sm btn-ghost w-full" pendingLabel="Simulando...">Simular recusa</SubmitButton>
                </form>

                {/* Expirar reserva + cancelar. Expirar libera o horário reservado
                    na agenda — o mesmo efeito do cancelamento —, então confirma
                    antes (§137), em vez de liberar a vaga num clique só. */}
                <div className="border-t border-line pt-3">
                  <ConfirmSubmitButton
                    action={expireCharge}
                    fields={{ id: c.id }}
                    triggerLabel="Expirar reserva (liberar horário)"
                    triggerClassName="btn btn-sm btn-ghost w-full"
                    title="Expirar esta reserva?"
                    description={
                      c.appointmentId && c.apptStatus === "pending_payment"
                        ? <>A cobrança passa a <strong>expirada</strong> e o horário reservado para esta consulta é <strong>liberado na agenda</strong>. A ação fica registrada para auditoria.</>
                        : <>A cobrança passa a <strong>expirada</strong> e deixa de valer. A ação fica registrada para auditoria.</>
                    }
                    confirmLabel="Expirar reserva"
                    successMessage="Reserva expirada."
                  />
                </div>
                <div className="border-t border-line pt-3">
                  <ConfirmReasonButton
                    action={cancelCharge}
                    fields={{ id: c.id }}
                    triggerLabel="Cancelar cobrança"
                    triggerClassName="btn btn-sm btn-danger-ghost w-full"
                    title="Cancelar esta cobrança?"
                    description={<>A cobrança deixa de valer (e é cancelada no provedor, se houver). O registro é mantido para auditoria. Informe o motivo.</>}
                    confirmLabel="Cancelar cobrança"
                    successMessage="Cobrança cancelada."
                  />
                </div>
              </div>
            ) : c.status === "paid" || c.status === "partially_refunded" ? (
              isManagement ? (
                <div className="space-y-3">
                  <RefundChargeForm id={c.id} hasAppointment={!!c.appointmentId} remainingLabel={brl(c.amountCents - c.amountRefundedCents)} />
                  {c.status === "paid" ? (
                    <form action={openDispute} className="space-y-2 border-t border-line pt-3">
                      <input type="hidden" name="id" value={c.id} />
                      <label htmlFor="dispute-reason" className="label">Registrar disputa/chargeback</label>
                      <input id="dispute-reason" name="reason" type="text" placeholder="Motivo do provedor (opcional)" className="input" />
                      <SubmitButton className="btn btn-sm btn-ghost w-full" pendingLabel="Abrindo...">Abrir disputa</SubmitButton>
                    </form>
                  ) : null}
                </div>
              ) : (
                <p className="text-sm text-muted">Esta cobrança está paga. O estorno é uma ação da gestão.</p>
              )
            ) : c.status === "in_dispute" ? (
              isManagement ? (
                <div className="space-y-3">
                  <p className="text-sm text-muted">Quando o provedor encerrar a disputa, registre o desfecho para reconciliar o valor.</p>
                  <form action={resolveDispute} className="space-y-2">
                    <input type="hidden" name="id" value={c.id} />
                    <input type="hidden" name="outcome" value="won" />
                    <label htmlFor="dispute-won-reason" className="label">Disputa ganha (valor mantido)</label>
                    <input id="dispute-won-reason" name="reason" type="text" placeholder="Observação do provedor (opcional)" className="input" />
                    <SubmitButton className="btn btn-sm btn-primary w-full" pendingLabel="Reconciliando...">Marcar como ganha</SubmitButton>
                  </form>
                  <div className="border-t border-line pt-3">
                    <ConfirmReasonButton
                      action={resolveDispute}
                      fields={{ id: c.id, outcome: "lost" }}
                      triggerLabel="Marcar como perdida (chargeback)"
                      triggerClassName="btn btn-sm btn-danger w-full"
                      title="Confirmar disputa perdida"
                      description={`O valor recebido (${brl(c.amountPaidCents)}) foi revertido pelo provedor. A cobrança passará a estornada. Esta ação não pode ser desfeita aqui.`}
                      reasonLabel="Motivo do provedor (obrigatório)"
                      reasonPlaceholder="Motivo informado pelo provedor"
                      confirmLabel="Registrar perda"
                      successMessage="Disputa registrada como perdida."
                    />
                  </div>
                </div>
              ) : (
                <p className="text-sm text-muted">Disputa/chargeback em aberto. O desfecho é registrado pela gestão.</p>
              )
            ) : (
              <p className="text-sm text-faint">Cobrança {(paymentStatusLabel[c.status] ?? c.status).toLowerCase()}. Nenhuma ação disponível.</p>
            )}
          </div>

          <p className="rounded-xl border border-dashed border-line-strong bg-surface-2 px-4 py-3 text-xs text-muted">
            O envio real do link (PIX/boleto/cartão) e a confirmação por webhook conectam ao Asaas na fase de pagamentos. Aqui os marcos são simulados e auditados; o webhook pago é a única coisa que confirma a consulta.
          </p>
        </div>
      </div>
    </div>
  );
}
