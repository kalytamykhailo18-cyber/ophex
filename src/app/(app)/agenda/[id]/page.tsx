import Link from "next/link";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { appointments, patients, clinics, users, rooms, payments, services, tissGuides } from "@/db/schema";
import type { ApptStatus } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { hasCap } from "@/lib/rbac";
import { apptStatusLabel, apptStatusBadge } from "@/lib/stages";
import { brl, formatPhone, paymentStatusLabel } from "@/lib/format";
import { waLink, confirmationMessage, reactivationMessage } from "@/lib/whatsapp";
import { freeSlots } from "@/lib/availability";
import { setAppointmentNote, setAppointmentInsurance } from "@/lib/actions/appointments";
import { generateTissGuide } from "@/lib/actions/tiss";
import { setAppointmentCustomValues } from "@/lib/actions/custom-fields";
import { listFieldDefs } from "@/lib/custom-fields-server";
import { listInsurers, listPlans } from "@/lib/insurers-server";
import PageHeader from "@/components/PageHeader";
import CustomFieldsCard from "@/components/CustomFieldsCard";
import RescheduleForm from "@/components/agenda/RescheduleForm";
import ApptActions, { type Act } from "@/components/agenda/ApptActions";
import ToastForm from "@/components/ui/ToastForm";
import AppointmentBillingFields from "@/components/agenda/AppointmentBillingFields";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { FilterSubmit } from "@/components/ui/FilterSubmit";
import { IconArrowRight, IconPhone } from "@/components/icons";
import CopyLinkButton from "@/components/ui/CopyLinkButton";

export const metadata = { title: "Consulta" };

const MANAGEMENT = new Set(["owner", "admin", "manager"]);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const hhmm = (d: Date) => d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
// checkInAt é um instante REAL (new Date() gravado na chegada), não a parede
// flutuante da consulta: formata no fuso da clínica (SP). Num servidor UTC, usar
// hhmm (sem timeZone) deixaria "Chegou às" ~3h adiantado (14:00 SP gravado como
// 17:00Z apareceria como 17:00). Mesma convenção dos instantes reais do produto.
const hhmmReal = (d: Date) => d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });

function parseDate(s?: string): Date | null {
  if (s && /^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const [y, m, d] = s.split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    if (!Number.isNaN(dt.getTime())) return dt;
  }
  return null;
}
const toISODate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

// Only valid transitions from the current state (mirrors the agenda, spec 7.1).
function actionsFor(status: ApptStatus, isManagement: boolean): { status: ApptStatus; label: string; danger?: boolean }[] {
  switch (status) {
    case "scheduled":
      return [{ status: "confirmed", label: "Confirmar" }, { status: "done", label: "Concluir" }, { status: "no_show", label: "Faltou" }];
    case "pending_payment":
      return isManagement ? [{ status: "confirmed", label: "Confirmar manualmente" }] : [];
    case "confirmed":
      return [{ status: "done", label: "Concluir" }, { status: "no_show", label: "Faltou" }];
    case "no_show":
    case "canceled":
      return [{ status: "scheduled", label: "Reabrir" }];
    case "done":
      return [];
  }
}

export default async function AppointmentDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ rdate?: string; cfErr?: string; cfOk?: string; err?: string }>;
}) {
  const user = await requireUser();
  await requireCap(user, "agenda.view");
  const { id } = await params;
  const { rdate, cfErr, cfOk, err } = await searchParams;

  const rows = await db
    .select({
      id: appointments.id,
      status: appointments.status,
      startsAt: appointments.startsAt,
      endsAt: appointments.endsAt,
      publicToken: appointments.publicToken,
      reason: appointments.reason,
      canceledReason: appointments.canceledReason,
      checkInAt: appointments.checkInAt,
      adminNote: appointments.adminNote,
      customValues: appointments.customValues,
      payerType: appointments.payerType,
      insurancePlanId: appointments.insurancePlanId,
      authorizationCode: appointments.authorizationCode,
      doctorId: appointments.doctorId,
      roomId: appointments.roomId,
      clinicId: appointments.clinicId,
      seriesId: appointments.seriesId,
      patientId: patients.id,
      patientName: patients.name,
      patientPhone: patients.phone,
      patientNotes: patients.notes,
      clinicName: clinics.name,
      doctorName: users.name,
      roomName: rooms.name,
      serviceName: services.name,
    })
    .from(appointments)
    .innerJoin(patients, eq(appointments.patientId, patients.id))
    .innerJoin(clinics, eq(appointments.clinicId, clinics.id))
    .leftJoin(users, eq(appointments.doctorId, users.id))
    .leftJoin(rooms, eq(appointments.roomId, rooms.id))
    .leftJoin(services, eq(appointments.serviceId, services.id))
    .where(and(eq(appointments.id, id), tenantFilter(user, appointments.companyId, appointments.clinicId)))
    .limit(1);

  const a = rows[0];
  if (!a) notFound();

  // Link de autoatendimento que a recepção envia ao paciente (WhatsApp): precisa
  // ser ABSOLUTO para abrir fora do app. Copiar só /consulta/token gera um link
  // quebrado quando colado numa conversa (mesmo bug do link público da clínica).
  const h = await headers();
  const linkHost = h.get("x-forwarded-host") ?? h.get("host") ?? "";
  const linkProto = h.get("x-forwarded-proto") ?? "https";
  const patientLinkUrl = a.publicToken && linkHost ? `${linkProto}://${linkHost}/consulta/${a.publicToken}` : null;

  // Convênios ativos para marcar a consulta como particular x convênio (Fase 7 §2.2).
  const [insurerOpts, planOpts] = await Promise.all([listInsurers(user, { activeOnly: true }), listPlans(user, { activeOnly: true })]);

  const isManagement = MANAGEMENT.has(user.role);
  const isDoctor = user.role === "doctor";
  const duration = a.endsAt ? Math.round((a.endsAt.getTime() - a.startsAt.getTime()) / 60000) : 30;
  const canWa = a.status === "scheduled" || a.status === "confirmed" || a.status === "pending_payment";
  const link = canWa ? waLink(a.patientPhone, confirmationMessage({ patientName: a.patientName, clinicName: a.clinicName, startsAt: a.startsAt })) : null;
  // Faltou ou cancelou: oferece retomar o contato pelo WhatsApp para reagendar.
  const reactivateLink = (a.status === "no_show" || a.status === "canceled")
    ? waLink(a.patientPhone, reactivationMessage({ patientName: a.patientName, clinicName: a.clinicName, missed: a.status === "no_show" }))
    : null;
  const acts = actionsFor(a.status, isManagement);
  const canCancel = a.status !== "canceled" && a.status !== "done";
  const canCheckIn = (a.status === "scheduled" || a.status === "confirmed") && !a.checkInAt;
  // A agenda e o detalhe compartilham as mesmas ações (ApptActions): acrescenta
  // o "Cancelar consulta" (com confirmação + motivo, auditado) quando cabível.
  const actsAll: Act[] = canCancel ? [...acts, { status: "canceled", label: "Cancelar consulta", danger: true }] : acts;
  const apptTimeLabel = `${a.startsAt.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })} às ${hhmm(a.startsAt)}`;
  const canReschedule = a.status !== "canceled" && a.status !== "done" && !!a.doctorId;
  // A guia TISS é faturamento ao convênio (finance.view). O detalhe da consulta
  // abre com agenda.view, então o médico (agenda.view SEM finance.view) via o
  // seletor particular/convênio (que é agenda.view) mas também via "Gerar guia
  // TISS"/"Abrir guia" — controles que caíam em 403/sem-permissao (generateTissGuide
  // e a página /financeiro/guias exigem finance.view). Esconde o sub-bloco de guia
  // de quem não tem finance.view (§32/§36 visibilidade casa com o enforcement).
  const canFinance = hasCap(user.capabilities, "finance.view");

  // Linked charges (spec 7.2). Real rows only — no fabricated payment state.
  const charges = await db
    .select({ id: payments.id, description: payments.description, amountCents: payments.amountCents, status: payments.status, dueDate: payments.dueDate })
    .from(payments)
    .where(and(eq(payments.appointmentId, a.id), tenantFilter(user, payments.companyId, payments.clinicId)))
    .orderBy(asc(payments.createdAt));

  // Guia TISS já gerada para esta consulta (Fase 7 §2.3). Só convênio gera guia.
  const guideRows = await db
    .select({ id: tissGuides.id, number: tissGuides.number, status: tissGuides.status })
    .from(tissGuides)
    .where(and(eq(tissGuides.appointmentId, a.id), tenantFilter(user, tissGuides.companyId, tissGuides.clinicId)))
    .limit(1);
  const guide = guideRows[0] ?? null;

  // Reschedule preview: free slots for the chosen day (default = current day).
  const rDate = parseDate(rdate) ?? new Date(a.startsAt.getFullYear(), a.startsAt.getMonth(), a.startsAt.getDate());
  const rDurationMin = a.endsAt ? Math.round((a.endsAt.getTime() - a.startsAt.getTime()) / 60000) : undefined;
  const rSlots = canReschedule && a.doctorId ? await freeSlots(user, { doctorId: a.doctorId, date: rDate, durationMin: rDurationMin }) : [];
  const roomOpts = await db
    .select({ id: rooms.id, name: rooms.name })
    .from(rooms)
    .where(and(eq(rooms.active, true), eq(rooms.clinicId, a.clinicId), tenantFilter(user, rooms.companyId, rooms.clinicId)))
    .orderBy(asc(rooms.name));
  const rDateLabel = cap(rDate.toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit" }));

  // Campos personalizados do agendamento (Fase 6.1). Só mostra o cartão quando a
  // clínica definiu ao menos um campo para agendamentos.
  const apptFieldDefs = await listFieldDefs(user, { activeOnly: true, entity: "appointment" });

  // §4 (série recorrente) — quando a consulta faz parte de uma série, mostramos
  // as outras ocorrências para que confirmar/cancelar UMA não pareça afetar todas:
  // quem olha o detalhe vê que é recorrente e consegue abrir as demais. Cada
  // ocorrência é gerida individualmente (não há cancelamento em massa da série).
  const seriesSiblings = a.seriesId
    ? await db
        .select({ id: appointments.id, startsAt: appointments.startsAt, status: appointments.status })
        .from(appointments)
        .where(and(eq(appointments.seriesId, a.seriesId), tenantFilter(user, appointments.companyId, appointments.clinicId)))
        .orderBy(asc(appointments.startsAt))
    : [];
  const seriesIndex = seriesSiblings.findIndex((s) => s.id === a.id);

  return (
    <div className="stagger">
      <PageHeader
        backHref="/agenda"
        backLabel="Voltar à agenda"
        title={a.patientName}
        subtitle={`${cap(a.startsAt.toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "long" }))} · ${hhmm(a.startsAt)}–${hhmm(a.endsAt ?? new Date(a.startsAt.getTime() + duration * 60000))} · ${duration} min`}
      />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <span className={`badge ${apptStatusBadge[a.status]}`}><span className="dot" /> {apptStatusLabel[a.status]}</span>
        {a.checkInAt ? <span className="badge badge-success"><span className="dot" /> Chegou às {hhmmReal(a.checkInAt)}</span> : null}
      </div>

      {a.status === "canceled" && a.canceledReason ? (
        <p className="anim-field mb-4 rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">Cancelada: {a.canceledReason}</p>
      ) : null}

      {seriesSiblings.length > 1 ? (
        <div className="anim-field mb-4 rounded-lg border border-brand/30 bg-brand-50 px-3 py-2.5 text-sm" data-series-banner>
          <p className="font-medium text-ink">
            Consulta recorrente{seriesIndex >= 0 ? ` — ${seriesIndex + 1}ª de ${seriesSiblings.length}` : ` — série de ${seriesSiblings.length}`}
          </p>
          <p className="mt-0.5 text-xs text-muted">Cada data é tratada separadamente: confirmar ou cancelar esta não altera as outras.</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {seriesSiblings.map((s) => {
              const label = `${s.startsAt.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })} ${hhmm(s.startsAt)}`;
              // Ocorrências já encerradas (cancelada/falta/concluída) ficam visualmente
              // distintas das futuras, para a série mostrar de relance o que já passou.
              const spent = s.status === "canceled" || s.status === "no_show" || s.status === "done";
              return s.id === a.id ? (
                <span key={s.id} className="rounded-md bg-brand px-2 py-0.5 text-xs font-medium text-white" title="Esta consulta">{label}</span>
              ) : (
                <Link key={s.id} href={`/agenda/${s.id}`} className={`rounded-md border border-line px-2 py-0.5 text-xs font-medium transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand ${spent ? "bg-surface-2 text-muted line-through decoration-muted/50" : "bg-surface text-ink"}`} title={`Abrir ${label} — ${apptStatusLabel[s.status]}`}>{label}</Link>
              );
            })}
          </div>
        </div>
      ) : null}

      {a.patientNotes ? (
        <p className="anim-field mb-4 rounded-lg border border-warn/30 bg-warn-50 px-3 py-2 text-sm text-warn">Observações do paciente: {a.patientNotes}</p>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-3">
        <div className="stagger-cards lg:col-span-2 space-y-5">
          {/* Core details */}
          <div className="card card-pad">
            <h2 className="section-title mb-3">Detalhes</h2>
            <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 text-sm">
              <div><dt className="text-faint">Serviço</dt><dd className="text-ink">{a.serviceName ?? "Não definido"}</dd></div>
              <div><dt className="text-faint">Profissional</dt><dd className="text-ink">{a.doctorName ?? "Sem profissional"}</dd></div>
              <div><dt className="text-faint">Sala</dt><dd className="text-ink">{a.roomName ?? "Não definida"}</dd></div>
              <div><dt className="text-faint">Clínica</dt><dd className="text-ink">{a.clinicName}</dd></div>
              <div><dt className="text-faint">Telefone</dt><dd className="text-ink">{formatPhone(a.patientPhone) || "—"}</dd></div>
              <div className="sm:col-span-2"><dt className="text-faint">Motivo</dt><dd className="text-ink">{a.reason || "—"}</dd></div>
            </dl>
            <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-4">
              <Link href={`/pacientes/${a.patientId}`} className="btn btn-sm btn-outline">Ver contato 360 <IconArrowRight className="h-4 w-4" /></Link>
              {isDoctor ? <Link href={`/pacientes/${a.patientId}/prontuario`} className="btn btn-sm btn-outline">Abrir prontuário</Link> : null}
              {link ? <a href={link} target="_blank" rel="noopener noreferrer" className="btn btn-sm btn-wa"><IconPhone className="h-4 w-4" /> Mensagem no WhatsApp</a> : null}
              {reactivateLink ? <a href={reactivateLink} target="_blank" rel="noopener noreferrer" className="btn btn-sm btn-wa" data-reactivate-wa><IconPhone className="h-4 w-4" /> Reagendar no WhatsApp</a> : null}
            </div>
            {a.publicToken && canCancel ? (
              <div className="mt-3 rounded-lg bg-surface-2 px-3 py-2" data-patient-link>
                <p className="text-xs text-faint">Link de autoatendimento do paciente</p>
                <p className="mt-0.5 text-sm text-muted">Para o paciente confirmar, remarcar, cancelar ou adicionar à agenda.</p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <CopyLinkButton value={patientLinkUrl ?? `/consulta/${a.publicToken}`} label="Copiar link do paciente" />
                  <a href={`/consulta/${a.publicToken}`} target="_blank" rel="noopener noreferrer" className="btn btn-sm btn-outline">Abrir <IconArrowRight className="h-4 w-4" /></a>
                </div>
              </div>
            ) : null}
          </div>

          {/* Status + lifecycle actions */}
          <div className="card card-pad">
            <h2 className="section-title mb-3">Situação</h2>
            {a.status === "pending_payment" ? (
              <p className="mb-3 rounded-lg bg-surface-2 px-3 py-2 text-xs text-muted">
                Aguardando pagamento. A consulta confirma automaticamente quando o pagamento for recebido{isManagement ? "; a gestão pode confirmar manualmente como exceção." : "."}{charges.length > 0 ? " Para enviar o link de pagamento ao paciente, abra a cobrança vinculada abaixo." : ""}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <ApptActions
                id={a.id}
                patientName={a.patientName}
                timeLabel={apptTimeLabel}
                acts={actsAll}
                canCheckIn={canCheckIn}
              />
              {actsAll.length === 0 && !canCheckIn ? <span className="text-sm text-faint">Nenhuma ação disponível neste estado.</span> : null}
            </div>
          </div>

          {/* Faturamento: particular x convênio (Fase 7 §2.2) */}
          <div className="card card-pad" data-appt-insurance>
            <h2 className="section-title mb-3">Faturamento</h2>
            <ToastForm action={setAppointmentInsurance} className="space-y-3" data-appt-insurance-form>
              <input type="hidden" name="id" value={a.id} />
              <AppointmentBillingFields
                defaultPayerType={a.payerType}
                defaultPlanId={a.insurancePlanId ?? ""}
                defaultAuth={a.authorizationCode ?? ""}
                plans={planOpts.map((pl) => ({ id: pl.id, label: (insurerOpts.find((i) => i.id === pl.insurerId)?.name ?? "") + " — " + pl.name }))}
              />
              <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Salvando...">Salvar faturamento</SubmitButton>
            </ToastForm>

            {/* Guia TISS do convênio (Fase 7 §2.3). Só para finance.view: gerar/abrir
                guia exige finance.view, que o médico não tem. */}
            {canFinance ? (
            <div className="mt-4 border-t border-line pt-4" data-appt-guide>
              {err === "particular" ? (
                <p className="anim-field mb-2 rounded-lg border border-warn/30 bg-warn-50 px-3 py-2 text-xs text-warn" data-appt-guide-error>
                  A guia TISS é apenas para consultas de convênio. Esta consulta está como particular, então nenhuma guia foi gerada.
                </p>
              ) : null}
              {a.payerType !== "insurance" ? (
                <p className="text-xs text-muted">A guia TISS fica disponível quando a consulta é marcada como convênio.</p>
              ) : guide ? (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-muted" data-appt-guide-ref>
                    Guia TISS nº {guide.number} ({guide.status === "draft" ? "rascunho" : guide.status === "issued" ? "emitida" : "cancelada"})
                  </span>
                  <Link href={`/financeiro/guias/${guide.id}`} className="btn btn-sm btn-outline" data-appt-guide-open>Abrir guia</Link>
                </div>
              ) : (
                <form action={generateTissGuide} data-appt-guide-form>
                  <input type="hidden" name="appointmentId" value={a.id} />
                  <p className="mb-2 text-xs text-muted">Gere a guia TISS com os dados do beneficiário, do plano e da autorização desta consulta.</p>
                  <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Gerando..." data-appt-guide-generate>Gerar guia TISS</SubmitButton>
                </form>
              )}
            </div>
            ) : null}
          </div>

          {/* Administrative note */}
          <div className="card card-pad">
            <h2 className="section-title mb-3">Nota administrativa</h2>
            <ToastForm action={setAppointmentNote} className="space-y-2">
              <input type="hidden" name="id" value={a.id} />
              <textarea name="note" rows={3} defaultValue={a.adminNote ?? ""} placeholder="Anotações internas sobre esta consulta" className="textarea" />
              <SubmitButton className="btn btn-sm btn-outline" pendingLabel="Salvando...">Salvar nota</SubmitButton>
            </ToastForm>
          </div>

          {/* Campos personalizados do agendamento (Fase 6.1) */}
          {apptFieldDefs.length > 0 ? (
            <CustomFieldsCard
              defs={apptFieldDefs}
              values={a.customValues ?? {}}
              canEdit={true}
              action={setAppointmentCustomValues}
              hidden={{ name: "appointmentId", value: a.id }}
              err={cfErr}
              ok={cfOk === "1" ? "Campos personalizados salvos." : undefined}
              title="Campos personalizados do agendamento"
            />
          ) : null}
        </div>

        <div className="stagger-cards space-y-5">
          {/* Linked charge */}
          <div className="card card-pad">
            <h2 className="section-title mb-3">Cobrança vinculada</h2>
            {charges.length === 0 ? (
              <p className="text-sm text-faint">Nenhuma cobrança vinculada a esta consulta.</p>
            ) : (
              <ul className="space-y-2">
                {charges.map((c) => (
                  <li key={c.id}>
                    <Link href={`/financeiro/${c.id}`} className="group block rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm shadow-sm transition-colors hover:border-brand hover:bg-brand-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand" data-charge-link={c.id}>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-ink">{c.description}</span>
                        <span className="flex items-center gap-1 font-semibold text-ink">{brl(c.amountCents)} <IconArrowRight className="h-4 w-4 text-faint transition-transform group-hover:translate-x-0.5 group-hover:text-brand" /></span>
                      </div>
                      <div className="mt-0.5 text-xs text-muted">
                        {paymentStatusLabel[c.status] ?? c.status}{c.dueDate ? ` · vence ${c.dueDate.split("-").reverse().join("/")}` : ""}
                        {c.status !== "paid" ? " · abrir para enviar o link" : ""}
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Reschedule */}
          {canReschedule ? (
            <div className="card card-pad">
              <h2 className="section-title mb-3">Reagendar</h2>
              <form method="get" className="mb-3 flex items-end gap-2">
                <div className="flex-1">
                  <label htmlFor="rdate" className="label">Dia</label>
                  <input id="rdate" name="rdate" type="date" defaultValue={toISODate(rDate)} className="input" />
                </div>
                <FilterSubmit className="btn btn-sm btn-outline" pendingLabel="Buscando...">Ver horários</FilterSubmit>
              </form>
              <RescheduleForm apptId={a.id} slots={rSlots} rooms={roomOpts} currentRoomId={a.roomId} dateLabel={rDateLabel} />
            </div>
          ) : null}

          {/* Reminders (honest Phase 5 pointer) */}
          <div className="card card-pad">
            <h2 className="section-title mb-2">Lembretes</h2>
            <p className="text-sm text-muted">Os lembretes automáticos (ex.: 24h e 2h antes) são configurados em <Link href="/automacoes" className="link">Automações</Link>. O disparo e o resultado de entrega entram com o motor de lembretes (Fase 5).</p>
          </div>
        </div>
      </div>
    </div>
  );
}
