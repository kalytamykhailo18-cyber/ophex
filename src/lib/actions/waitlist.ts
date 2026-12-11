"use server";

import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { appointmentWaitlist, patients, users, services } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";

export type WaitlistState = { error?: string; ok?: boolean } | undefined;

const addSchema = z.object({
  patientId: z.string().uuid("Selecione um paciente."),
  doctorId: z.string().uuid().optional(),
  serviceId: z.string().uuid().optional(),
  preference: z.string().max(200).optional(),
  note: z.string().max(500).optional(),
});

// Adiciona um contato à fila de espera (spec 7). Profissional e serviço são
// preferências opcionais; a clínica da entrada herda a do paciente.
export async function addToWaitlist(_prev: WaitlistState, formData: FormData): Promise<WaitlistState> {
  const user = await requireUser();
  await assertCap(user, "agenda.view");

  const parsed = addSchema.safeParse({
    patientId: formData.get("patientId"),
    doctorId: formData.get("doctorId") || undefined,
    serviceId: formData.get("serviceId") || undefined,
    preference: formData.get("preference")?.toString().trim() || undefined,
    note: formData.get("note")?.toString().trim() || undefined,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };

  // Paciente precisa estar no escopo; a clínica da entrada vem do paciente.
  const pt = await db
    .select({ id: patients.id, clinicId: patients.clinicId, name: patients.name })
    .from(patients)
    .where(and(eq(patients.id, parsed.data.patientId), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  if (!pt[0]) return { error: "Paciente fora do seu acesso." };

  // Profissional preferido (se escolhido) precisa ser médico da empresa.
  let doctorId: string | null = null;
  if (parsed.data.doctorId) {
    const d = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, parsed.data.doctorId), eq(users.companyId, user.companyId), eq(users.role, "doctor")))
      .limit(1);
    if (!d[0]) return { error: "Profissional inválido." };
    doctorId = d[0].id;
  }

  // Serviço preferido (se escolhido) precisa ser da empresa.
  let serviceId: string | null = null;
  if (parsed.data.serviceId) {
    const s = await db
      .select({ id: services.id })
      .from(services)
      .where(and(eq(services.id, parsed.data.serviceId), eq(services.companyId, user.companyId)))
      .limit(1);
    if (!s[0]) return { error: "Serviço inválido." };
    serviceId = s[0].id;
  }

  // Evita duplicar: mesmo paciente já aguardando na fila.
  const dup = await db
    .select({ id: appointmentWaitlist.id })
    .from(appointmentWaitlist)
    .where(
      and(
        eq(appointmentWaitlist.patientId, pt[0].id),
        eq(appointmentWaitlist.status, "waiting"),
        tenantFilter(user, appointmentWaitlist.companyId, appointmentWaitlist.clinicId),
      ),
    )
    .limit(1);
  if (dup[0]) return { error: "Este contato já está na lista de espera." };

  await db.insert(appointmentWaitlist).values({
    companyId: user.companyId,
    clinicId: pt[0].clinicId,
    patientId: pt[0].id,
    doctorId,
    serviceId,
    preference: parsed.data.preference ?? null,
    note: parsed.data.note ?? null,
    status: "waiting",
    createdBy: user.id,
  });

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "waitlist.add", targetType: "patient", targetId: pt[0].id, detail: `Adicionou ${pt[0].name} à lista de espera` },
  );
  revalidatePath("/agenda/espera");
  revalidatePath("/agenda");
  return { ok: true };
}

const idSchema = z.object({ id: z.string().uuid() });

// Remove um contato da fila (desistiu ou não é mais necessário).
export async function removeFromWaitlist(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "agenda.view");
  const parsed = idSchema.safeParse({ id: formData.get("id") });
  if (!parsed.success) return;

  const rows = await db
    .select({ id: appointmentWaitlist.id, patientId: appointmentWaitlist.patientId })
    .from(appointmentWaitlist)
    .where(and(eq(appointmentWaitlist.id, parsed.data.id), tenantFilter(user, appointmentWaitlist.companyId, appointmentWaitlist.clinicId)))
    .limit(1);
  if (!rows[0]) return;

  await db
    .update(appointmentWaitlist)
    .set({ status: "removed", resolvedAt: new Date() })
    .where(and(eq(appointmentWaitlist.id, parsed.data.id), tenantFilter(user, appointmentWaitlist.companyId, appointmentWaitlist.clinicId)));

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "waitlist.remove", targetType: "patient", targetId: rows[0].patientId, detail: "Removeu da lista de espera" },
  );
  revalidatePath("/agenda/espera");
  revalidatePath("/agenda");
}
