import "server-only";
import { and, asc, eq, gte, inArray } from "drizzle-orm";
import { db } from "@/db";
import { appointmentWaitlist, patients, users, services, clinics, appointments } from "@/db/schema";
import { saoPauloWallNow } from "@/lib/tz";
import { tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import type { CurrentUser } from "@/lib/auth";

export type WaitlistEntry = {
  id: string;
  patientId: string;
  patientName: string;
  patientPhone: string | null;
  doctorName: string | null;
  serviceName: string | null;
  clinicName: string | null;
  preference: string | null;
  note: string | null;
  createdAt: Date;
  // Já existe uma consulta futura para este paciente? Evita oferecer uma vaga a
  // quem já está agendado e sinaliza entradas esquecidas na fila.
  upcomingApptId: string | null;
  upcomingApptAt: Date | null;
};

// Fila de espera ativa da clínica (spec 7): contatos aguardando uma vaga mais
// cedo. Escopo por empresa/clínica via tenantFilter.
export async function listWaitlist(user: CurrentUser): Promise<WaitlistEntry[]> {
  const rows = await db
    .select({
      id: appointmentWaitlist.id,
      patientId: appointmentWaitlist.patientId,
      patientName: patients.name,
      patientPhone: patients.phone,
      doctorName: users.name,
      serviceName: services.name,
      clinicName: clinics.name,
      preference: appointmentWaitlist.preference,
      note: appointmentWaitlist.note,
      createdAt: appointmentWaitlist.createdAt,
    })
    .from(appointmentWaitlist)
    .innerJoin(patients, eq(appointmentWaitlist.patientId, patients.id))
    .leftJoin(users, eq(appointmentWaitlist.doctorId, users.id))
    .leftJoin(services, eq(appointmentWaitlist.serviceId, services.id))
    .leftJoin(clinics, eq(appointmentWaitlist.clinicId, clinics.id))
    .where(
      and(
        eq(appointmentWaitlist.status, "waiting"),
        tenantFilter(user, appointmentWaitlist.companyId, appointmentWaitlist.clinicId),
      ),
    )
    .orderBy(asc(appointmentWaitlist.createdAt));
  if (rows.length === 0) return rows.map((r) => ({ ...r, upcomingApptId: null, upcomingApptAt: null }));

  // Consultas futuras (não canceladas/faltas) dos pacientes na fila: a mais
  // próxima por paciente, para avisar quem já tem horário marcado.
  const patientIds = [...new Set(rows.map((r) => r.patientId))];
  const upcoming = await db
    .select({ patientId: appointments.patientId, id: appointments.id, startsAt: appointments.startsAt })
    .from(appointments)
    .where(
      and(
        inArray(appointments.patientId, patientIds),
        gte(appointments.startsAt, saoPauloWallNow()),
        inArray(appointments.status, ["scheduled", "pending_payment", "confirmed"]),
        tenantFilter(user, appointments.companyId, appointments.clinicId),
      ),
    )
    .orderBy(asc(appointments.startsAt));
  const nextByPatient = new Map<string, { id: string; startsAt: Date }>();
  for (const a of upcoming) if (!nextByPatient.has(a.patientId)) nextByPatient.set(a.patientId, { id: a.id, startsAt: a.startsAt });

  return rows.map((r) => {
    const next = nextByPatient.get(r.patientId);
    return { ...r, upcomingApptId: next?.id ?? null, upcomingApptAt: next?.startsAt ?? null };
  });
}

export async function waitlistCount(user: CurrentUser): Promise<number> {
  const rows = await listWaitlist(user);
  return rows.length;
}

// Chamada pela createAppointment quando um agendamento encaixa uma vaga da fila:
// marca a entrada como atendida e aponta a consulta criada. Best-effort: nunca
// derruba a criação da consulta se a entrada não existir mais ou mudou de estado.
export async function resolveWaitlistEntry(user: CurrentUser, waitlistId: string, apptId: string): Promise<void> {
  const rows = await db
    .select({ id: appointmentWaitlist.id, patientId: appointmentWaitlist.patientId })
    .from(appointmentWaitlist)
    .where(
      and(
        eq(appointmentWaitlist.id, waitlistId),
        eq(appointmentWaitlist.status, "waiting"),
        tenantFilter(user, appointmentWaitlist.companyId, appointmentWaitlist.clinicId),
      ),
    )
    .limit(1);
  if (!rows[0]) return;
  // O waitlistId e o paciente chegam independentes no formulário de agendamento.
  // Uma entrada da fila só é marcada como atendida pela consulta que é do MESMO
  // paciente — senão, encaixar o paciente B com o waitlistId do paciente A tirava
  // A da fila ativa sem nunca tê-lo agendado. Best-effort: silenciosa no conflito.
  const appt = await db
    .select({ patientId: appointments.patientId })
    .from(appointments)
    .where(and(eq(appointments.id, apptId), tenantFilter(user, appointments.companyId, appointments.clinicId)))
    .limit(1);
  if (!appt[0] || appt[0].patientId !== rows[0].patientId) return;
  // Resolução atômica: condiciona a virada a entrada AINDA "waiting". Sem isto,
  // dois encaixes concorrentes da mesma entrada (ou um encaixe correndo com uma
  // reabertura) liam "waiting" e os dois escreviam, um sobrescrevendo o
  // scheduledApptId do outro (a consulta perdedora ficava sem vínculo com a fila).
  // Só quem de fato virou (RETURNING com linha) registra a auditoria.
  const won = await db
    .update(appointmentWaitlist)
    .set({ status: "scheduled", scheduledApptId: apptId, resolvedAt: new Date() })
    .where(and(eq(appointmentWaitlist.id, waitlistId), eq(appointmentWaitlist.status, "waiting"), tenantFilter(user, appointmentWaitlist.companyId, appointmentWaitlist.clinicId)))
    .returning({ id: appointmentWaitlist.id });
  if (won.length === 0) return; // outra ação já resolveu/reabriu a entrada
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "waitlist.scheduled", targetType: "patient", targetId: rows[0].patientId, detail: "Encaixou uma vaga da lista de espera" },
  );
}

// Núcleo compartilhado: quando uma consulta que encaixou uma vaga da fila é
// CANCELADA, devolve a entrada à lista ativa ("waiting"), para o paciente não
// sumir sem ter sido atendido (a entrada "scheduled" ficaria apontando uma
// consulta cancelada, fora da lista ativa). Escopo por empresa + scheduledApptId
// (o apptId já identifica unicamente a entrada; a consulta chega autorizada pelo
// caminho que a cancelou). `actor` registra quem cancelou — um usuário, o
// paciente (online/lembrete) ou o sistema. Best-effort: silenciosa se nenhuma
// entrada apontar a consulta. Todos os caminhos de cancelamento devem chamá-la.
export async function reopenWaitlistForCanceledAppointment(
  companyId: string,
  apptId: string,
  actor: { id: string | null; name: string },
): Promise<void> {
  const rows = await db
    .select({ id: appointmentWaitlist.id, patientId: appointmentWaitlist.patientId })
    .from(appointmentWaitlist)
    .where(
      and(
        eq(appointmentWaitlist.scheduledApptId, apptId),
        eq(appointmentWaitlist.status, "scheduled"),
        eq(appointmentWaitlist.companyId, companyId),
      ),
    )
    .limit(1);
  if (!rows[0]) return;
  // Reabertura atômica (mesmo padrão de resolveWaitlistEntry): condiciona a
  // virada ao estado exato lido (status 'scheduled' E ainda apontando ESTA
  // consulta). Sem isto, duas reaberturas concorrentes do mesmo cancelamento
  // (um caminho de cancelamento correndo com uma retentativa, ou dois caminhos)
  // liam "scheduled" e ambas escreviam — gerando auditoria "reopened" duplicada
  // e podendo sobrescrever uma entrada que mudou de estado entre o read e o
  // write. Só quem de fato virou (RETURNING com linha) registra a auditoria.
  const won = await db
    .update(appointmentWaitlist)
    .set({ status: "waiting", scheduledApptId: null, resolvedAt: null })
    .where(and(
      eq(appointmentWaitlist.id, rows[0].id),
      eq(appointmentWaitlist.status, "scheduled"),
      eq(appointmentWaitlist.scheduledApptId, apptId),
      eq(appointmentWaitlist.companyId, companyId),
    ))
    .returning({ id: appointmentWaitlist.id });
  if (won.length === 0) return; // outra ação já reabriu/resolveu a entrada
  await logAudit(
    { id: actor.id, name: actor.name, companyId },
    { action: "waitlist.reopened", targetType: "patient", targetId: rows[0].patientId, detail: "Devolveu à lista de espera: a consulta encaixada foi cancelada" },
  );
}

// Atalho para os caminhos autenticados (cancelamento manual, desativação de
// profissional): usa a empresa e o nome do usuário como ator.
export async function reopenWaitlistForAppointment(user: CurrentUser, apptId: string): Promise<void> {
  return reopenWaitlistForCanceledAppointment(user.companyId, apptId, { id: user.id, name: user.name });
}
