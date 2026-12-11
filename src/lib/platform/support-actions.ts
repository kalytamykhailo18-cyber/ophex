"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { companies, platformSupportNotes } from "@/db/schema";
import { requireOperator } from "@/lib/platform/auth";
import { canOp, type OperatorCapability } from "@/lib/platform/rbac";
import { logPlatformAudit } from "@/lib/platform/audit";

async function requireCap(cap: OperatorCapability, label: string) {
  const op = await requireOperator();
  if (!canOp(op.role, cap)) {
    await logPlatformAudit(op, { action: "access.denied", targetType: "capability", targetLabel: label, detail: `Tentou ${label} sem permissão.` });
    throw new Error("Acesso negado.");
  }
  return op;
}

async function tenantName(companyId: string): Promise<string | null> {
  const r = await db.select({ name: companies.name }).from(companies).where(eq(companies.id, companyId)).limit(1);
  return r[0]?.name ?? null;
}

// Registra uma nota de suporte (spec 15.5): metadados do atendimento, nunca
// conteúdo clínico. Fica gravada, atribuída ao operador e auditada.
export async function addSupportNote(formData: FormData): Promise<void> {
  const op = await requireCap("support.access", "registrar uma nota de suporte");
  const id = String(formData.get("id") ?? "");
  const body = String(formData.get("body") ?? "").trim();
  if (!id) redirect("/operador/suporte");
  const name = await tenantName(id);
  if (!name) redirect("/operador/suporte");
  if (!body) redirect(`/operador/suporte?tenant=${id}&err=nota`);

  await db.insert(platformSupportNotes).values({ companyId: id, operatorId: op.id, operatorName: op.name, body });
  await logPlatformAudit(op, { action: "support.note", targetType: "tenant", targetCompanyId: id, targetLabel: name, detail: `Registrou uma nota de suporte sobre ${name}.` });

  revalidatePath("/operador/suporte");
  redirect(`/operador/suporte?tenant=${id}&saved=nota`);
}

// Abre um acesso de suporte com motivo a partir do console (spec 15.5): mesma
// regra do detalhe do inquilino — exige motivo, é auditado e volta ao console.
export async function openSupportAccessFromConsole(formData: FormData): Promise<void> {
  const op = await requireCap("support.access", "abrir acesso de suporte");
  const id = String(formData.get("id") ?? "");
  const reason = String(formData.get("reason") ?? "").trim();
  if (!id) redirect("/operador/suporte");
  const name = await tenantName(id);
  if (!name) redirect("/operador/suporte");
  if (!reason) redirect(`/operador/suporte?tenant=${id}&err=motivo`);

  await logPlatformAudit(op, { action: "support.access", targetType: "tenant", targetCompanyId: id, targetLabel: name, reason, detail: `Abriu acesso de suporte a ${name}.` });

  revalidatePath("/operador/suporte");
  redirect(`/operador/suporte?tenant=${id}&saved=acesso`);
}
