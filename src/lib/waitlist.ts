import "server-only";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { appointmentWaitlist, patients, users, services, clinics } from "@/db/schema";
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
  return rows;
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
  await db
    .update(appointmentWaitlist)
    .set({ status: "scheduled", scheduledApptId: apptId, resolvedAt: new Date() })
    .where(and(eq(appointmentWaitlist.id, waitlistId), tenantFilter(user, appointmentWaitlist.companyId, appointmentWaitlist.clinicId)));
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "waitlist.scheduled", targetType: "patient", targetId: rows[0].patientId, detail: "Encaixou uma vaga da lista de espera" },
  );
}
