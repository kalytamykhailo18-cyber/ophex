"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { and, eq, ne, or, isNotNull } from "drizzle-orm";
import { db } from "@/db";
import { companies, subscriptions, platformOperators } from "@/db/schema";
import { verifyOperatorPassword, dummyVerifyOperatorPassword, createOperatorSession, destroyOperatorSession, getCurrentOperator, requireOperator } from "@/lib/platform/auth";
import { canOp, type OperatorCapability } from "@/lib/platform/rbac";
import { logPlatformAudit } from "@/lib/platform/audit";
import { rateLimit, clientIp } from "@/lib/rate-limit";
import { PLANS, isPlan } from "@/lib/billing";

// --- Login / logout do operador --------------------------------------------

export async function operatorLoginAction(formData: FormData): Promise<void> {
  // Teto de volume por IP ANTES do lookup/bcrypt. Este é o login mais privilegiado
  // do sistema (acesso de plataforma, a todos os inquilinos) e rodava verifyOperator-
  // Password (bcrypt) em cada tentativa sem limite nenhum — aberto a credential-
  // stuffing e a gasto de CPU. 30 tentativas / 5 min por IP é folgado para o uso
  // legítimo (operadores são poucos) e corta o abuso. (Mesma primitiva do login de
  // inquilino, INC487; limite menor porque a base de operadores é pequena.)
  const ip = clientIp(await headers());
  if (!rateLimit(`operator-login:${ip}`, 30, 5 * 60_000).ok) {
    redirect("/operador/login?err=rate");
  }

  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const password = String(formData.get("password") ?? "");
  if (!email || !password) redirect("/operador/login?err=1");

  const rows = await db
    .select({ id: platformOperators.id, name: platformOperators.name, role: platformOperators.role, hash: platformOperators.passwordHash, active: platformOperators.active, ver: platformOperators.tokenVersion })
    .from(platformOperators)
    .where(eq(platformOperators.email, email))
    .limit(1);
  const o = rows[0];
  // E-mail inexistente ou conta inativa: queima tempo equivalente ao bcrypt real
  // ANTES de responder, senão o tempo de resposta distingue essas falhas de uma
  // senha errada e vira um oráculo de enumeração de operadores (o login mais
  // privilegiado do sistema). Mesma equalização do login de inquilino (INC1563).
  if (!o || !o.active) {
    await dummyVerifyOperatorPassword(password);
    redirect("/operador/login?err=1");
  }
  if (!(await verifyOperatorPassword(password, o.hash))) {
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
  // Transição condicionada a NÃO estar já suspenso (ne + RETURNING): sem o gate, um
  // duplo clique/POST repetido em "Suspender" gravava DUAS entradas "Suspendeu o
  // inquilino X" na trilha do back-office (um artefato de compliance) para uma única
  // suspensão real. Só o vencedor audita; o estado final é idempotente de qualquer forma.
  const changed = await db
    .update(subscriptions)
    .set({ status: "suspended", updatedAt: new Date() })
    .where(and(eq(subscriptions.companyId, id), ne(subscriptions.status, "suspended")))
    .returning({ id: subscriptions.id });

  if (changed.length > 0) {
    await logPlatformAudit(op, { action: "tenant.suspend", targetType: "tenant", targetCompanyId: id, targetLabel: name, reason, detail: `Suspendeu o inquilino ${name}.` });
  }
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
  // Reativar devolve o acesso E zera a escada de cobrança (dunningStage/pastDueSince).
  // Sem isso, um inquilino reativado que estava no último aviso (stage 3) seria
  // suspenso de novo na PRIMEIRA falha de pagamento seguinte (dunningShouldSuspend
  // lê o estágio antigo), pulando os avisos — o retorno não daria carência nenhuma.
  // (Não quita faturas: isso é da resolveDunning, "o inquilino pagou". Aqui é só o
  // controle de ciclo de vida, que pode reativar uma suspensão feita por engano.)
  // Condicionada a haver algo REAL a reativar: status não-ativo, OU uma escada de
  // cobrança ainda armada (dunningStage>0 / pastDueSince) num inquilino já ativo.
  // Sem o gate, reativar um inquilino já plenamente ativo gravava um "Reativou o
  // inquilino X" falso na trilha do back-office. Só o vencedor audita.
  const changed = await db
    .update(subscriptions)
    .set({ status: "active", dunningStage: 0, pastDueSince: null, updatedAt: new Date() })
    .where(and(eq(subscriptions.companyId, id), or(ne(subscriptions.status, "active"), ne(subscriptions.dunningStage, 0), isNotNull(subscriptions.pastDueSince))))
    .returning({ id: subscriptions.id });

  if (changed.length > 0) {
    await logPlatformAudit(op, { action: "tenant.reactivate", targetType: "tenant", targetCompanyId: id, targetLabel: name, detail: `Reativou o inquilino ${name}.` });
  }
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

  await logPlatformAudit(op, { action: "tenant.trial_extend", targetType: "tenant", targetCompanyId: id, targetLabel: name, detail: `Estendeu o teste de ${name} em ${days} dia(s), até ${next.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}.` });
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
  // Só grava a troca (e a trilha) quando o plano realmente muda. Sem o gate, um
  // POST repetido/duplo-clique no mesmo plano registrava um "Mudou o plano" falso,
  // de X para o próprio X. Compare-and-set no plano observado; só o vencedor audita.
  const changed = await db
    .update(subscriptions)
    .set({ plan, priceCents: PLANS[plan].priceCents, updatedAt: new Date() })
    .where(and(eq(subscriptions.companyId, id), ne(subscriptions.plan, plan)))
    .returning({ id: subscriptions.id });

  if (changed.length > 0) {
    await logPlatformAudit(op, { action: "tenant.plan_change", targetType: "tenant", targetCompanyId: id, targetLabel: name, detail: `Mudou o plano de ${name} de ${prev?.plan ?? "nenhum"} para ${PLANS[plan].name}.` });
  }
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
