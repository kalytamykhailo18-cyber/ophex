"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { companies, subscriptions, platformOperators } from "@/db/schema";
import { verifyOperatorPassword, createOperatorSession, destroyOperatorSession, getCurrentOperator, requireOperator } from "@/lib/platform/auth";
import { canOp, type OperatorCapability } from "@/lib/platform/rbac";
import { logPlatformAudit } from "@/lib/platform/audit";
import { PLANS, isPlan } from "@/lib/billing";

// --- Login / logout do operador --------------------------------------------

export async function operatorLoginAction(formData: FormData): Promise<void> {
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const password = String(formData.get("password") ?? "");
  if (!email || !password) redirect("/operador/login?err=1");

  const rows = await db
    .select({ id: platformOperators.id, name: platformOperators.name, role: platformOperators.role, hash: platformOperators.passwordHash, active: platformOperators.active, ver: platformOperators.tokenVersion })
    .from(platformOperators)
    .where(eq(platformOperators.email, email))
    .limit(1);
  const o = rows[0];
  if (!o || !o.active || !(await verifyOperatorPassword(password, o.hash))) {
    redirect("/operador/login?err=1");
  }

  await createOperatorSession(o.id, o.ver);
  await logPlatformAudit({ id: o.id, name: o.name, email, role: o.role }, { action: "operator.login", detail: `Operador ${o.name} entrou no back-office.` });
  redirect("/operador");
}

export async function operatorLogoutAction(): Promise<void> {
  const op = await getCurrentOperator();
  if (op) await logPlatformAudit(op, { action: "operator.logout", detail: `Operador ${op.name} saiu do back-office.` });
  await destroyOperatorSession();
  redirect("/operador/login");
}

// --- Guarda das ações --------------------------------------------------------

async function requireCap(cap: OperatorCapability, label: string) {
  const op = await requireOperator();
  if (!canOp(op.role, cap)) {
    await logPlatformAudit(op, { action: "access.denied", targetType: "capability", targetLabel: label, detail: `Tentou ${label} sem permissão.` });
    throw new Error("Acesso negado.");
  }
  return op;
}

// Garante uma assinatura para a empresa (cria o padrão se ainda não existir).
async function ensureSubscription(companyId: string) {
  const existing = await db.select({ id: subscriptions.id }).from(subscriptions).where(eq(subscriptions.companyId, companyId)).limit(1);
  if (existing[0]) return;
  await db
    .insert(subscriptions)
    .values({ companyId, plan: "profissional", status: "trialing", priceCents: PLANS.profissional.priceCents })
    .onConflictDoNothing({ target: subscriptions.companyId });
}

async function tenantName(companyId: string): Promise<string | null> {
  const r = await db.select({ name: companies.name }).from(companies).where(eq(companies.id, companyId)).limit(1);
  return r[0]?.name ?? null;
}

// --- Ciclo de vida do inquilino ---------------------------------------------

export async function suspendTenant(formData: FormData): Promise<void> {
  const op = await requireCap("tenants.suspend", "suspender um inquilino");
  const id = String(formData.get("id") ?? "");
  const reason = String(formData.get("reason") ?? "").trim();
  if (!id) redirect("/operador");
  const name = await tenantName(id);
  if (!name) redirect("/operador");
  if (!reason) redirect(`/operador/tenants/${id}?err=motivo`);

  await ensureSubscription(id);
  await db.update(subscriptions).set({ status: "suspended", updatedAt: new Date() }).where(eq(subscriptions.companyId, id));

  await logPlatformAudit(op, { action: "tenant.suspend", targetType: "tenant", targetCompanyId: id, targetLabel: name, reason, detail: `Suspendeu o inquilino ${name}.` });
  revalidatePath(`/operador/tenants/${id}`);
  revalidatePath("/operador");
  redirect(`/operador/tenants/${id}?saved=suspend`);
}

export async function reactivateTenant(formData: FormData): Promise<void> {
  const op = await requireCap("tenants.suspend", "reativar um inquilino");
  const id = String(formData.get("id") ?? "");
  if (!id) redirect("/operador");
  const name = await tenantName(id);
  if (!name) redirect("/operador");

  await ensureSubscription(id);
  await db.update(subscriptions).set({ status: "active", updatedAt: new Date() }).where(eq(subscriptions.companyId, id));

  await logPlatformAudit(op, { action: "tenant.reactivate", targetType: "tenant", targetCompanyId: id, targetLabel: name, detail: `Reativou o inquilino ${name}.` });
  revalidatePath(`/operador/tenants/${id}`);
  revalidatePath("/operador");
  redirect(`/operador/tenants/${id}?saved=reactivate`);
}

export async function extendTrial(formData: FormData): Promise<void> {
  const op = await requireCap("tenants.plan", "estender o teste de um inquilino");
  const id = String(formData.get("id") ?? "");
  const days = Math.trunc(Number(formData.get("days")));
  if (!id) redirect("/operador");
  const name = await tenantName(id);
  if (!name) redirect("/operador");
  if (!Number.isFinite(days) || days <= 0 || days > 180) redirect(`/operador/tenants/${id}?err=dias`);

  await ensureSubscription(id);
  const cur = (await db.select({ trialEndsAt: subscriptions.trialEndsAt }).from(subscriptions).where(eq(subscriptions.companyId, id)).limit(1))[0];
  const base = cur?.trialEndsAt && cur.trialEndsAt.getTime() > Date.now() ? cur.trialEndsAt : new Date();
  const next = new Date(base.getTime() + days * 24 * 60 * 60 * 1000);
  await db.update(subscriptions).set({ trialEndsAt: next, status: "trialing", updatedAt: new Date() }).where(eq(subscriptions.companyId, id));

  await logPlatformAudit(op, { action: "tenant.trial_extend", targetType: "tenant", targetCompanyId: id, targetLabel: name, detail: `Estendeu o teste de ${name} em ${days} dia(s), até ${next.toLocaleDateString("pt-BR")}.` });
  revalidatePath(`/operador/tenants/${id}`);
  redirect(`/operador/tenants/${id}?saved=trial`);
}

export async function changePlan(formData: FormData): Promise<void> {
  const op = await requireCap("tenants.plan", "trocar o plano de um inquilino");
  const id = String(formData.get("id") ?? "");
  const plan = String(formData.get("plan") ?? "");
  if (!id) redirect("/operador");
  const name = await tenantName(id);
  if (!name) redirect("/operador");
  if (!isPlan(plan)) redirect(`/operador/tenants/${id}?err=plano`);

  await ensureSubscription(id);
  const prev = (await db.select({ plan: subscriptions.plan }).from(subscriptions).where(eq(subscriptions.companyId, id)).limit(1))[0];
  await db.update(subscriptions).set({ plan, priceCents: PLANS[plan].priceCents, updatedAt: new Date() }).where(eq(subscriptions.companyId, id));

  await logPlatformAudit(op, { action: "tenant.plan_change", targetType: "tenant", targetCompanyId: id, targetLabel: name, detail: `Mudou o plano de ${name} de ${prev?.plan ?? "nenhum"} para ${PLANS[plan].name}.` });
  revalidatePath(`/operador/tenants/${id}`);
  revalidatePath("/operador");
  redirect(`/operador/tenants/${id}?saved=plan`);
}

// Acesso de suporte com motivo (spec 15.1/15.5): registra a abertura do acesso,
// auditada e com motivo. A impersonação com sessão em si vem em etapa posterior;
// aqui fica o registro do acesso, que é o que a LGPD e a trilha exigem.
export async function openSupportAccess(formData: FormData): Promise<void> {
  const op = await requireCap("support.access", "abrir acesso de suporte");
  const id = String(formData.get("id") ?? "");
  const reason = String(formData.get("reason") ?? "").trim();
  if (!id) redirect("/operador");
  const name = await tenantName(id);
  if (!name) redirect("/operador");
  if (!reason) redirect(`/operador/tenants/${id}?err=motivo`);

  await logPlatformAudit(op, { action: "support.access", targetType: "tenant", targetCompanyId: id, targetLabel: name, reason, detail: `Abriu acesso de suporte a ${name}.` });
  revalidatePath(`/operador/tenants/${id}`);
  redirect(`/operador/tenants/${id}?saved=support`);
}
