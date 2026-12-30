import { loadByToken } from "@/lib/public-booking";
import { VALID_TRANSITIONS } from "@/lib/availability";
import type { ApptStatus } from "@/db/schema";
import { apptStatusLabel } from "@/lib/stages";
import PublicManage from "@/components/public/PublicManage";

export const metadata = { title: "Sua consulta" };

export default async function PublicConsultaPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ novo?: string }>;
}) {
  const { token } = await params;
  const { novo } = await searchParams;
  const appt = await loadByToken(token);

  if (!appt) {
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center p-6 text-center">
        <h1 className="text-lg font-semibold text-ink">Consulta não encontrada</h1>
        <p className="mt-2 text-sm text-muted">Este link não é válido ou expirou. Entre em contato com a clínica.</p>
      </main>
    );
  }

  const brand = appt.brandColor || "#22385D";
  const status = appt.status as ApptStatus;
  const transitions = VALID_TRANSITIONS[status] ?? [];
  // canConfirm espelha o recorte do servidor (CONFIRMABLE_FROM em
  // actions/public-booking.ts): pending_payment->confirmed É transição válida no
  // mapa, mas RESERVADA ao webhook do pagamento/balcão — NUNCA ao botão do
  // paciente (senão uma reserva de pré-pagamento não paga confirmava de graça).
  // Sem este recorte, uma consulta retida (pending_payment) mostrava "Confirmar
  // presença" e o clique caía no decline silencioso do publicConfirm (sem toast,
  // sem erro, sem mudança) — botão morto e enganoso (§32 visibilidade≠enforcement,
  // §28/§52). Aqui o paciente vê o bloco de pagamento, não um confirmar inócuo.
  const canConfirm = status !== "pending_payment" && transitions.includes("confirmed");
  const canCancel = transitions.includes("canceled");
  const canReschedule = status !== "canceled" && status !== "done";

  // startsAt é um horário FLUTUANTE (parede da clínica gravada como UTC). Fixa
  // timeZone:"UTC" para exibir os dígitos crus (= hora de parede SP) ao paciente,
  // robusto ao fuso do servidor; sem isto só acerta porque o servidor roda em UTC
  // e um deploy noutro fuso mostraria ao PACIENTE o horário errado da sua consulta
  // nesta página pública (mesma classe do INC400/INC488).
  const when = appt.startsAt.toLocaleString("pt-BR", { timeZone: "UTC", weekday: "long", day: "2-digit", month: "long", hour: "2-digit", minute: "2-digit" });

  return (
    <main className="stagger mx-auto min-h-screen max-w-md p-4 sm:p-6">
      <header className="mb-5 rounded-2xl p-5 text-white" style={{ backgroundColor: brand }}>
        <div className="flex items-center gap-3">
          {appt.logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={appt.logoUrl} alt="" className="h-11 w-11 rounded-lg bg-white/20 object-contain" />
          ) : (
            <span className="flex h-11 w-11 items-center justify-center rounded-lg bg-white/20 text-base font-bold">{appt.clinicName.slice(0, 2).toUpperCase()}</span>
          )}
          <div>
            <p className="text-base font-semibold leading-tight">{appt.clinicName}</p>
            <p className="text-xs opacity-80">Sua consulta</p>
          </div>
        </div>
      </header>

      {novo ? (
        status === "pending_payment" ? (
          <div className="anim-field mb-4 rounded-lg border border-brand/20 bg-brand/10 px-3 py-2 text-sm text-ink">
            Horário reservado! Conclua o pagamento abaixo para confirmar.
          </div>
        ) : (
          <div className="anim-field mb-4 rounded-lg border border-success/30 bg-success-50 px-3 py-2 text-sm text-success">
            {status === "confirmed" ? "Consulta agendada e confirmada!" : "Consulta solicitada! A clínica vai confirmar em breve."}
          </div>
        )
      ) : null}

      <div className="card card-pad space-y-3">
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-faint">Paciente</p>
          <p className="text-sm font-semibold text-ink">{appt.patientName}</p>
        </div>
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-faint">Quando</p>
          <p className="text-sm font-semibold text-ink">{when[0].toUpperCase() + when.slice(1)}</p>
        </div>
        {appt.serviceName ? (
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-faint">Serviço</p>
            <p className="text-sm text-ink">{appt.serviceName}</p>
          </div>
        ) : null}
        {appt.doctorName ? (
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-faint">Profissional</p>
            <p className="text-sm text-ink">{appt.doctorName}</p>
          </div>
        ) : null}
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-faint">Situação</p>
          <p className="text-sm font-semibold text-ink">{apptStatusLabel[status]}</p>
        </div>
      </div>

      {status === "pending_payment" && appt.payAmountCents != null ? (
        <div className="anim-pop mt-4 rounded-2xl border p-4" style={{ borderColor: brand + "40", backgroundColor: brand + "0d" }}>
          <p className="text-xs font-medium uppercase tracking-wide text-faint">Pagamento antecipado</p>
          <p className="mt-1 text-sm text-ink">
            Para garantir este horário, conclua o pagamento de{" "}
            <span className="font-semibold">{(appt.payAmountCents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}</span>.
            Sua consulta é confirmada automaticamente assim que o pagamento for identificado.
          </p>
          {appt.payInvoiceUrl ? (
            <a
              href={appt.payInvoiceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-3 flex w-full items-center justify-center gap-2 rounded-lg px-3 py-2.5 text-sm font-semibold text-white transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2"
              style={{ backgroundColor: brand }}
              data-pay-now
            >
              Pagar agora
            </a>
          ) : (
            <p className="mt-2 text-xs text-muted">O link de pagamento será enviado pela clínica em instantes.</p>
          )}
        </div>
      ) : null}

      <div className="mt-4">
        {status === "canceled" ? (
          <p className="anim-field rounded-lg border border-line bg-surface-2 px-3 py-3 text-center text-sm text-muted">Esta consulta foi cancelada.</p>
        ) : status === "done" ? (
          <p className="anim-field rounded-lg border border-line bg-surface-2 px-3 py-3 text-center text-sm text-muted">Esta consulta já foi realizada.</p>
        ) : (
          <>
            <a
              href={`/consulta/${token}/ics`}
              className="mb-3 flex w-full items-center justify-center gap-2 rounded-lg border border-line bg-surface px-3 py-2.5 text-sm font-medium text-ink shadow-sm transition hover:border-brand hover:bg-brand-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-1"
              data-add-calendar
            >
              Adicionar à minha agenda
            </a>
            <PublicManage token={token} canConfirm={canConfirm} canCancel={canCancel} canReschedule={canReschedule} />
          </>
        )}
      </div>
    </main>
  );
}
