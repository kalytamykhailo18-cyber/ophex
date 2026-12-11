"use server";

import { z } from "zod";
import { and, asc, eq, sql } from "drizzle-orm";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { companies, clinics, users, services, availabilityRules } from "@/db/schema";
import { requireUser, assertCap } from "@/lib/guard";
import { hashPassword } from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { isSpecialty, specialtyByKey, TOTAL_ONBOARDING_STEPS } from "@/lib/onboarding";

export type OnbState = { error?: string; ok?: boolean } | undefined;

// Dono/admin de uma empresa ainda em onboarding. Centraliza a checagem de acesso.
async function requireOnboarder() {
  const user = await requireUser();
  await assertCap(user, "settings.view"); // owner/admin têm; manager/doctor/secretary não
  return user;
}

async function firstClinicId(companyId: string): Promise<string | null> {
  const r = await db
    .select({ id: clinics.id })
    .from(clinics)
    .where(eq(clinics.companyId, companyId))
    .orderBy(asc(clinics.createdAt))
    .limit(1);
  return r[0]?.id ?? null;
}

async function setStep(companyId: string, step: number) {
  await db
    .update(companies)
    .set({ onboardingStep: Math.max(0, Math.min(step, TOTAL_ONBOARDING_STEPS)) })
    .where(eq(companies.id, companyId));
}

// ---- Step 0: clinic identity ----------------------------------------------
const clinicSchema = z.object({
  clinicName: z.string().trim().min(2, "Informe o nome da clínica.").max(80),
  phone: z.string().trim().max(40).optional(),
  addressText: z.string().trim().max(200).optional(),
  timezone: z.string().trim().min(1).max(60),
});

export async function saveClinicStep(_prev: OnbState, formData: FormData): Promise<OnbState> {
  const user = await requireOnboarder();
  const parsed = clinicSchema.safeParse({
    clinicName: formData.get("clinicName"),
    phone: formData.get("phone") ?? undefined,
    addressText: formData.get("addressText") ?? undefined,
    timezone: formData.get("timezone") || "America/Sao_Paulo",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };

  await db.update(companies).set({ name: parsed.data.clinicName }).where(eq(companies.id, user.companyId));
  const clinicId = await firstClinicId(user.companyId);
  if (clinicId) {
    await db
      .update(clinics)
      .set({
        name: parsed.data.clinicName,
        phone: parsed.data.phone || null,
        addressText: parsed.data.addressText || null,
        timezone: parsed.data.timezone,
      })
      .where(and(eq(clinics.id, clinicId), eq(clinics.companyId, user.companyId)));
  }
  await setStep(user.companyId, 1);
  redirect("/onboarding");
}

// ---- Step 1: specialty ------------------------------------------------------
export async function saveSpecialtyStep(_prev: OnbState, formData: FormData): Promise<OnbState> {
  const user = await requireOnboarder();
  const key = String(formData.get("specialty") ?? "");
  if (!isSpecialty(key)) return { error: "Escolha uma especialidade." };
  await db.update(companies).set({ specialty: key }).where(eq(companies.id, user.companyId));
  await setStep(user.companyId, 2);
  redirect("/onboarding");
}

// ---- Step 2: invite first users (list step) --------------------------------
const inviteSchema = z.object({
  name: z.string().trim().min(2, "Informe o nome."),
  email: z.string().trim().toLowerCase().email("E-mail inválido."),
  password: z.string().min(8, "A senha deve ter ao menos 8 caracteres."),
  role: z.enum(["admin", "manager", "doctor", "secretary"]),
});

export async function addUserStep(_prev: OnbState, formData: FormData): Promise<OnbState> {
  const user = await requireOnboarder();
  const parsed = inviteSchema.safeParse({
    name: formData.get("name"),
    email: formData.get("email"),
    password: formData.get("password"),
    role: formData.get("role"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };

  const clinicId = await firstClinicId(user.companyId);
  try {
    await db.insert(users).values({
      companyId: user.companyId,
      clinicId: parsed.data.role === "doctor" || parsed.data.role === "secretary" ? clinicId : null,
      name: parsed.data.name,
      email: parsed.data.email,
      passwordHash: await hashPassword(parsed.data.password),
      role: parsed.data.role,
    });
  } catch {
    return { error: "Já existe uma conta com esse e-mail." };
  }
  await logAudit(user, {
    action: "user.create",
    targetType: "user",
    targetLabel: parsed.data.email,
    detail: `Adicionou ${parsed.data.name} (${parsed.data.role}) durante o onboarding.`,
  });
  revalidatePath("/onboarding");
  return { ok: true };
}

// ---- Step 3: services (list step) ------------------------------------------
const serviceSchema = z.object({
  name: z.string().trim().min(2, "Informe o nome do serviço."),
  durationMin: z.coerce.number().int().min(5, "Duração mínima de 5 min.").max(480),
  price: z.coerce.number().min(0, "Preço inválido.").max(100000),
});

export async function addServiceStep(_prev: OnbState, formData: FormData): Promise<OnbState> {
  const user = await requireOnboarder();
  const parsed = serviceSchema.safeParse({
    name: formData.get("name"),
    durationMin: formData.get("durationMin"),
    price: formData.get("price"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };

  await db.insert(services).values({
    companyId: user.companyId,
    name: parsed.data.name,
    durationMin: parsed.data.durationMin,
    priceCents: Math.round(parsed.data.price * 100),
  });
  revalidatePath("/onboarding");
  return { ok: true };
}

// ---- Step 4: professionals + hours (list step) -----------------------------
const profSchema = z.object({
  name: z.string().trim().min(2, "Informe o nome."),
  email: z.string().trim().toLowerCase().email("E-mail inválido."),
  password: z.string().min(8, "A senha deve ter ao menos 8 caracteres."),
  specialty: z.string().trim().max(60).optional(),
  start: z.string().regex(/^\d{2}:\d{2}$/, "Horário inválido.").optional().or(z.literal("")),
  end: z.string().regex(/^\d{2}:\d{2}$/, "Horário inválido.").optional().or(z.literal("")),
});

function hmToMin(hm: string): number | null {
  const m = /^(\d{2}):(\d{2})$/.exec(hm);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

export async function addProfessionalStep(_prev: OnbState, formData: FormData): Promise<OnbState> {
  const user = await requireOnboarder();
  const parsed = profSchema.safeParse({
    name: formData.get("name"),
    email: formData.get("email"),
    password: formData.get("password"),
    specialty: formData.get("specialty") ?? undefined,
    start: formData.get("start") ?? "",
    end: formData.get("end") ?? "",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };

  const clinicId = await firstClinicId(user.companyId);
  if (!clinicId) return { error: "Nenhuma clínica encontrada." };

  // Horário opcional: se os dois vierem, cria a janela de seg a sex.
  let startMin: number | null = null;
  let endMin: number | null = null;
  if (parsed.data.start && parsed.data.end) {
    startMin = hmToMin(parsed.data.start);
    endMin = hmToMin(parsed.data.end);
    if (startMin == null || endMin == null || endMin <= startMin) {
      return { error: "O horário de fim deve ser depois do início." };
    }
  }

  let doctorId: string;
  try {
    const [doc] = await db
      .insert(users)
      .values({
        companyId: user.companyId,
        clinicId,
        name: parsed.data.name,
        email: parsed.data.email,
        passwordHash: await hashPassword(parsed.data.password),
        role: "doctor",
        specialty: parsed.data.specialty || null,
      })
      .returning({ id: users.id });
    doctorId = doc.id;
  } catch {
    return { error: "Já existe uma conta com esse e-mail." };
  }

  if (startMin != null && endMin != null) {
    await db.insert(availabilityRules).values(
      [1, 2, 3, 4, 5].map((weekday) => ({
        companyId: user.companyId,
        clinicId,
        doctorId,
        weekday,
        startMinute: startMin!,
        endMinute: endMin!,
        slotMinutes: 30,
      })),
    );
  }

  await logAudit(user, {
    action: "user.create",
    targetType: "user",
    targetLabel: parsed.data.email,
    detail: `Adicionou o profissional ${parsed.data.name} durante o onboarding.`,
  });
  revalidatePath("/onboarding");
  return { ok: true };
}

// ---- Navigation -------------------------------------------------------------
export async function goToStep(formData: FormData): Promise<void> {
  const user = await requireOnboarder();
  const to = Number(formData.get("to") ?? "0");
  await setStep(user.companyId, Number.isFinite(to) ? to : 0);
  redirect("/onboarding");
}

// ---- Finish: apply starter template + complete -----------------------------
export async function finishOnboarding(_formData?: FormData): Promise<void> {
  const user = await requireOnboarder();

  // Modelo inicial por especialidade: aplica os serviços sugeridos apenas se a
  // empresa ainda não tem nenhum serviço (idempotente — reconcluir não duplica).
  const existing = await db
    .select({ n: sql<number>`count(*)` })
    .from(services)
    .where(eq(services.companyId, user.companyId));
  const count = Number(existing[0]?.n ?? 0);

  const cRow = await db
    .select({ specialty: companies.specialty })
    .from(companies)
    .where(eq(companies.id, user.companyId))
    .limit(1);
  const spec = specialtyByKey(cRow[0]?.specialty);

  if (count === 0 && spec) {
    await db.insert(services).values(
      spec.services.map((s) => ({
        companyId: user.companyId,
        name: s.name,
        durationMin: s.durationMin,
        priceCents: s.priceCents,
      })),
    );
  }

  await db
    .update(companies)
    .set({ onboardingCompletedAt: new Date(), onboardingStep: TOTAL_ONBOARDING_STEPS })
    .where(eq(companies.id, user.companyId));

  await logAudit(user, {
    action: "company.onboarded",
    targetType: "company",
    targetId: user.companyId,
    targetLabel: user.companyName,
    detail: `Concluiu o assistente de configuração${
      count === 0 && spec ? ` e aplicou o modelo de ${spec.label}` : ""
    }.`,
  });
  redirect("/dashboard");
}
