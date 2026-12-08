import Link from "next/link";
import { notFound } from "next/navigation";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { appointments, patients, clinics, users, rooms, payments, services } from "@/db/schema";
import type { ApptStatus } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { apptStatusLabel, apptStatusBadge } from "@/lib/stages";
import { brl, formatPhone, paymentStatusLabel } from "@/lib/format";
import { waLink, confirmationMessage } from "@/lib/whatsapp";
import { freeSlots } from "@/lib/availability";
import { setAppointmentStatus, cancelAppointment, setCheckIn, setAppointmentNote } from "@/lib/actions/appointments";
import PageHeader from "@/components/PageHeader";
import RescheduleForm from "@/components/agenda/RescheduleForm";
import { IconArrowRight, IconCheck, IconPhone } from "@/components/icons";

export const metadata = { title: "Consulta" };

const MANAGEMENT = new Set(["owner", "admin", "manager"]);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const hhmm = (d: Date) => d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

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
  searchParams: Promise<{ rdate?: string }>;
}) {
  const user = await requireUser();
  await requireCap(user, "agenda.view");
  const { id } = await params;
  const { rdate } = await searchParams;

  const rows = await db
    .select({
      id: appointments.id,
      status: appointments.status,
      startsAt: appointments.startsAt,
      endsAt: appointments.endsAt,
      reason: appointments.reason,
      canceledReason: appointments.canceledReason,
      checkInAt: appointments.checkInAt,
      adminNote: appointments.adminNote,
      doctorId: appointments.doctorId,
      roomId: appointments.roomId,
      clinicId: appointments.clinicId,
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

  const isManagement = MANAGEMENT.has(user.role);
  const isDoctor = user.role === "doctor";
  const duration = a.endsAt ? Math.round((a.endsAt.getTime() - a.startsAt.getTime()) / 60000) : 30;
  const canWa = a.status === "scheduled" || a.status === "confirmed" || a.status === "pending_payment";
  const link = canWa ? waLink(a.patientPhone, confirmationMessage({ patientName: a.patientName, clinicName: a.clinicName, startsAt: a.startsAt })) : null;
  const acts = actionsFor(a.status, isManagement);
  const canCancel = a.status !== "canceled" && a.status !== "done";
  const canCheckIn = (a.status === "scheduled" || a.status === "confirmed") && !a.checkInAt;
  const canReschedule = a.status !== "canceled" && a.status !== "done" && !!a.doctorId;

  // Linked charges (spec 7.2). Real rows only — no fabricated payment state.
  const charges = await db
    .select({ id: payments.id, description: payments.description, amountCents: payments.amountCents, status: payments.status, dueDate: payments.dueDate })
    .from(payments)
    .where(and(eq(payments.appointmentId, a.id), tenantFilter(user, payments.companyId, payments.clinicId)))
    .orderBy(asc(payments.createdAt));

  // Reschedule preview: free slots for the chosen day (default = current day).
  const rDate = parseDate(rdate) ?? new Date(a.startsAt.getFullYear(), a.startsAt.getMonth(), a.startsAt.getDate());
  const rSlots = canReschedule && a.doctorId ? await freeSlots(user, { doctorId: a.doctorId, date: rDate }) : [];
  const roomOpts = await db
    .select({ id: rooms.id, name: rooms.name })
    .from(rooms)
    .where(and(eq(rooms.active, true), eq(rooms.clinicId, a.clinicId), tenantFilter(user, rooms.companyId, rooms.clinicId)))
    .orderBy(asc(rooms.name));
  const rDateLabel = cap(rDate.toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit" }));

  return (
    <div>
      <PageHeader
        title={a.patientName}
        subtitle={`${cap(a.startsAt.toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "long" }))} · ${hhmm(a.startsAt)}–${hhmm(a.endsAt ?? new Date(a.startsAt.getTime() + duration * 60000))} · ${duration} min`}
      >
        <Link href="/agenda" className="btn btn-outline">Voltar à agenda</Link>
      </PageHeader>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <span className={`badge ${apptStatusBadge[a.status]}`}><span className="dot" /> {apptStatusLabel[a.status]}</span>
        {a.checkInAt ? <span className="badge badge-success"><span className="dot" /> Chegou às {hhmm(a.checkInAt)}</span> : null}
      </div>

      {a.status === "canceled" && a.canceledReason ? (
        <p className="mb-4 rounded-lg bg-danger-50 px-3 py-2 text-sm text-danger">Cancelada: {a.canceledReason}</p>
      ) : null}

      {a.patientNotes ? (
        <p className="mb-4 rounded-lg bg-warn-50 px-3 py-2 text-sm text-warn">Observações do paciente: {a.patientNotes}</p>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-3">
        <div className="lg:col-span-2 space-y-5">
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
              {isDoctor ? <Link href={`/pacientes/${a.patientId}`} className="btn btn-sm btn-outline">Abrir prontuário</Link> : null}
              {link ? <a href={link} target="_blank" rel="noopener noreferrer" className="btn btn-sm btn-wa"><IconPhone className="h-4 w-4" /> Mensagem no WhatsApp</a> : null}
            </div>
          </div>

          {/* Status + lifecycle actions */}
          <div className="card card-pad">
            <h2 className="section-title mb-3">Situação</h2>
            {a.status === "pending_payment" ? (
              <p className="mb-3 rounded-lg bg-surface-2 px-3 py-2 text-xs text-muted">
                Aguardando pagamento. A consulta confirma automaticamente quando o pagamento for recebido{isManagement ? "; a gestão pode confirmar manualmente como exceção." : "."} O envio do link de pagamento entra com a integração Asaas (Fase 4).
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              {acts.map((act) => (
                <form key={act.status} action={setAppointmentStatus}>
                  <input type="hidden" name="id" value={a.id} />
                  <input type="hidden" name="status" value={act.status} />
                  <button type="submit" className="btn btn-sm btn-outline">{act.label}</button>
                </form>
              ))}
              {canCheckIn ? (
                <form action={setCheckIn}>
                  <input type="hidden" name="id" value={a.id} />
                  <button type="submit" className="btn btn-sm btn-outline"><IconCheck className="h-4 w-4" /> Registrar chegada</button>
                </form>
              ) : null}
              {acts.length === 0 && !canCheckIn ? <span className="text-sm text-faint">Nenhuma ação disponível neste estado.</span> : null}
            </div>

            {canCancel ? (
              <form action={cancelAppointment} className="mt-4 space-y-2 border-t border-line pt-4">
                <input type="hidden" name="id" value={a.id} />
                <label htmlFor="cancel-reason" className="label">Cancelar consulta</label>
                <input id="cancel-reason" name="reason" type="text" placeholder="Motivo do cancelamento" className="input" />
                <button type="submit" className="btn btn-sm btn-danger-ghost">Cancelar consulta</button>
              </form>
            ) : null}
          </div>

          {/* Administrative note */}
          <div className="card card-pad">
            <h2 className="section-title mb-3">Nota administrativa</h2>
            <form action={setAppointmentNote} className="space-y-2">
              <input type="hidden" name="id" value={a.id} />
              <textarea name="note" rows={3} defaultValue={a.adminNote ?? ""} placeholder="Anotações internas sobre esta consulta" className="textarea" />
              <button type="submit" className="btn btn-sm btn-outline">Salvar nota</button>
            </form>
          </div>
        </div>

        <div className="space-y-5">
          {/* Linked charge */}
          <div className="card card-pad">
            <h2 className="section-title mb-3">Cobrança vinculada</h2>
            {charges.length === 0 ? (
              <p className="text-sm text-faint">Nenhuma cobrança vinculada a esta consulta.</p>
            ) : (
              <ul className="space-y-2">
                {charges.map((c) => (
                  <li key={c.id} className="rounded-lg bg-surface-2 px-3 py-2 text-sm">
                    <div className="flex items-center justify-between">
                      <span className="text-ink">{c.description}</span>
                      <span className="font-semibold text-ink">{brl(c.amountCents)}</span>
                    </div>
                    <div className="mt-0.5 text-xs text-muted">
                      {paymentStatusLabel[c.status] ?? c.status}{c.dueDate ? ` · vence ${c.dueDate.split("-").reverse().join("/")}` : ""}
                    </div>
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
                <button type="submit" className="btn btn-sm btn-outline">Ver horários</button>
              </form>
              <RescheduleForm apptId={a.id} slots={rSlots} rooms={roomOpts} currentRoomId={a.roomId} dateLabel={rDateLabel} />
            </div>
          ) : null}

          {/* Reminders (honest Phase 5 pointer) */}
          <div className="card card-pad">
            <h2 className="section-title mb-2">Lembretes</h2>
            <p className="text-sm text-muted">Os lembretes automáticos (ex.: 24h e 2h antes) são configurados em <Link href="/automacoes" className="text-brand hover:underline">Automações</Link>. O disparo e o resultado de entrega entram com o motor de lembretes (Fase 5).</p>
          </div>
        </div>
      </div>
    </div>
  );
}
