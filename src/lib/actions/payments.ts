"use server";

import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { payments, patients, paymentMethodEnum } from "@/db/schema";
import { requireUser, tenantFilter, assertClinicInScope } from "@/lib/guard";

const schema = z.object({
  patientId: z.string().uuid(),
  description: z.string().min(2, "Descreva a cobrança."),
  amount: z.string().min(1, "Informe o valor."),
  method: z.enum(paymentMethodEnum.enumValues),
});

export type PaymentState = { error?: string; ok?: boolean } | undefined;

export async function createPayment(
  _prev: PaymentState,
  formData: FormData,
): Promise<PaymentState> {
  const user = await requireUser();
  const parsed = schema.safeParse({
    patientId: formData.get("patientId"),
    description: formData.get("description"),
    amount: formData.get("amount"),
    method: formData.get("method"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };

  const amountCents = Math.round(parseFloat(parsed.data.amount.replace(",", ".")) * 100);
  if (!Number.isFinite(amountCents) || amountCents <= 0) return { error: "Valor inválido." };

  const rows = await db
    .select({ id: patients.id, clinicId: patients.clinicId })
    .from(patients)
    .where(
      and(
        eq(patients.id, parsed.data.patientId),
        tenantFilter(user, patients.companyId, patients.clinicId),
      ),
    )
    .limit(1);
  const patient = rows[0];
  if (!patient || !assertClinicInScope(user, patient.clinicId)) {
    return { error: "Paciente fora do seu acesso." };
  }

  await db.insert(payments).values({
    companyId: user.companyId,
    clinicId: patient.clinicId,
    patientId: patient.id,
    description: parsed.data.description.trim(),
    amountCents,
    method: parsed.data.method,
    status: "pending",
  });

  revalidatePath("/financeiro");
  return { ok: true };
}

export async function setPaymentStatus(formData: FormData): Promise<void> {
  const user = await requireUser();
  const id = String(formData.get("id") ?? "");
  const status = String(formData.get("status") ?? "");
  if (!id || !["paid", "pending", "canceled"].includes(status)) return;

  await db
    .update(payments)
    .set({
      status: status as "paid" | "pending" | "canceled",
      paidAt: status === "paid" ? new Date() : null,
    })
    .where(
      and(eq(payments.id, id), tenantFilter(user, payments.companyId, payments.clinicId)),
    );
  revalidatePath("/financeiro");
}
