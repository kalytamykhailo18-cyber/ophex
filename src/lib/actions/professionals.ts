"use server";

import { z } from "zod";
import { and, eq, gte, inArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { users, services, serviceProfessionals, appointments } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";

export type ProfState = { error?: string; ok?: boolean } | undefined;

// Gestão de profissionais é owner/admin (spec 14.7). settings.view = owner/admin.
async function requireOwnerAdmin() {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  return user;
}

async function loadDoctor(user: Awaited<ReturnType<typeof requireUser>>, doctorId: string) {
  const rows = await db
    .select({ id: users.id, name: users.name, active: users.active })
    .from(users)
    .where(and(eq(users.id, doctorId), eq(users.companyId, user.companyId), eq(users.role, "doctor")))
    .limit(1);
  return rows[0] ?? null;
}

async function futureApptIds(user: Awaited<ReturnType<typeof requireUser>>, doctorId: string): Promise<string[]> {
  const rows = await db
    .select({ id: appointments.id, status: appointments.status })
    .from(appointments)
    .where(and(eq(appointments.doctorId, doctorId), gte(appointments.startsAt, new Date()), tenantFilter(user, appointments.companyId, appointments.clinicId)));
  return rows.filter((r) => r.status !== "canceled").map((r) => r.id);
}

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

const updateSchema = z.object({
  doctorId: z.string().uuid(),
  specialty: z.string().trim().max(120).optional(),
  registration: z.string().trim().max(60).optional(),
  agendaColor: z.string().trim().optional(),
});

export async function updateProfessional(_prev: ProfState, formData: FormData): Promise<ProfState> {
  const user = await requireOwnerAdmin();
  const parsed = updateSchema.safeParse({
    doctorId: formData.get("doctorId"),
    specialty: formData.get("specialty") || undefined,
    registration: formData.get("registration") || undefined,
    agendaColor: formData.get("agendaColor") || undefined,
  });
  if (!parsed.success) return { error: "Dados inválidos." };

  const doc = await loadDoctor(user, parsed.data.doctorId);
  if (!doc) return { error: "Profissional inválido." };

  const color = parsed.data.agendaColor;
  if (color && !COLOR_RE.test(color)) return { error: "Cor inválida (use #RRGGBB)." };

  // Serviços que este profissional realiza (vínculo compartilhado com 14.6).
  const serviceIds = [...new Set(formData.getAll("services").map(String).filter(Boolean))];
  let validServiceIds: string[] = [];
  if (serviceIds.length > 0) {
    const rows = await db
      .select({ id: services.id })
      .from(services)
      .where(and(eq(services.companyId, user.companyId), inArray(services.id, serviceIds)));
    validServiceIds = rows.map((r) => r.id);
  }

  await db
    .update(users)
    .set({
      specialty: parsed.data.specialty?.trim() || null,
      registration: parsed.data.registration?.trim() || null,
      agendaColor: color || null,
    })
    .where(and(eq(users.id, doc.id), eq(users.companyId, user.companyId)));

  await db.delete(serviceProfessionals).where(eq(serviceProfessionals.doctorId, doc.id));
  if (validServiceIds.length > 0) {
    await db.insert(serviceProfessionals).values(validServiceIds.map((serviceId) => ({ serviceId, doctorId: doc.id })));
  }

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "professional.update", targetType: "professional", targetLabel: doc.name, detail: `Atualizou o perfil de agenda de ${doc.name}.` },
  );
  revalidatePath("/configuracoes/profissionais");
  revalidatePath("/agenda");
  return { ok: true };
}

const deactivateSchema = z.object({
  doctorId: z.string().uuid(),
  mode: z.enum(["reassign", "cancel"]).optional(),
  targetDoctorId: z.string().uuid().optional(),
});

// Desativar um profissional com consultas futuras NÃO as descarta em silêncio
// (spec 14.7): é preciso reatribuir a outro profissional ou cancelá-las.
export async function deactivateProfessional(formData: FormData): Promise<void> {
  const user = await requireOwnerAdmin();
  const parsed = deactivateSchema.safeParse({
    doctorId: formData.get("doctorId"),
    mode: formData.get("mode") || undefined,
    targetDoctorId: formData.get("targetDoctorId") || undefined,
  });
  if (!parsed.success) return;

  const doc = await loadDoctor(user, parsed.data.doctorId);
  if (!doc) return;

  const future = await futureApptIds(user, doc.id);
  if (future.length > 0) {
    if (parsed.data.mode === "reassign") {
      if (!parsed.data.targetDoctorId || parsed.data.targetDoctorId === doc.id) return;
      const target = await loadDoctor(user, parsed.data.targetDoctorId);
      if (!target || !target.active) return;
      await db
        .update(appointments)
        .set({ doctorId: target.id })
        .where(and(inArray(appointments.id, future), tenantFilter(user, appointments.companyId, appointments.clinicId)));
      await logAudit(
        { id: user.id, name: user.name, companyId: user.companyId },
        { action: "professional.reassign", targetType: "professional", targetLabel: doc.name, detail: `Reatribuiu ${future.length} consulta(s) de ${doc.name} para ${target.name}.` },
      );
    } else if (parsed.data.mode === "cancel") {
      await db
        .update(appointments)
        .set({ status: "canceled", canceledReason: "Profissional desativado" })
        .where(and(inArray(appointments.id, future), tenantFilter(user, appointments.companyId, appointments.clinicId)));
      await logAudit(
        { id: user.id, name: user.name, companyId: user.companyId },
        { action: "professional.cancel_appts", targetType: "professional", targetLabel: doc.name, detail: `Cancelou ${future.length} consulta(s) ao desativar ${doc.name}.` },
      );
    } else {
      // Sem resolução escolhida: não desativa (a UI exige reatribuir ou cancelar).
      return;
    }
  }

  await db.update(users).set({ active: false }).where(and(eq(users.id, doc.id), eq(users.companyId, user.companyId)));
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "professional.deactivate", targetType: "professional", targetLabel: doc.name, detail: `Desativou o profissional ${doc.name}.` },
  );
  revalidatePath("/configuracoes/profissionais");
  revalidatePath("/agenda");
}

export async function reactivateProfessional(formData: FormData): Promise<void> {
  const user = await requireOwnerAdmin();
  const id = String(formData.get("doctorId") ?? "");
  const doc = id ? await loadDoctor(user, id) : null;
  if (!doc) return;
  await db.update(users).set({ active: true }).where(and(eq(users.id, doc.id), eq(users.companyId, user.companyId)));
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "professional.reactivate", targetType: "professional", targetLabel: doc.name, detail: `Reativou o profissional ${doc.name}.` },
  );
  revalidatePath("/configuracoes/profissionais");
  revalidatePath("/agenda");
}
