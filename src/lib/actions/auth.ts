"use server";

import { z } from "zod";
import { eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { users, companies } from "@/db/schema";
import { verifyPassword, createSession, destroySession, getCurrentUser } from "@/lib/auth";
import { logAudit } from "@/lib/audit";

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export type LoginState = { error?: string } | undefined;

export async function loginAction(
  _prev: LoginState,
  formData: FormData,
): Promise<LoginState> {
  const parsed = loginSchema.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
  });
  if (!parsed.success) return { error: "Informe um email e uma senha válidos." };

  const email = parsed.data.email.toLowerCase().trim();
  const rows = await db.select().from(users).where(eq(users.email, email)).limit(1);
  const u = rows[0];

  // Mensagem genérica em todos os casos de falha (não revela se o e-mail existe,
  // se a conta está inativa ou se a senha está errada). A distinção fica só no
  // registro interno de auditoria.
  const genericError = { error: "Email ou senha incorretos." };

  // E-mail desconhecido: não há inquilino a quem atribuir o evento, então não há
  // como registrá-lo nesta trilha (por empresa). As demais falhas são atribuídas
  // à conta real.
  if (!u) return genericError;

  const actor = { id: u.id, name: u.name, companyId: u.companyId };

  if (!u.active) {
    await logAudit(actor, {
      action: "auth.login_failed",
      targetType: "auth",
      targetLabel: email,
      detail: "Tentativa de login em uma conta inativa.",
    });
    return genericError;
  }

  if (!(await verifyPassword(parsed.data.password, u.passwordHash))) {
    await logAudit(actor, {
      action: "auth.login_failed",
      targetType: "auth",
      targetLabel: email,
      detail: "Tentativa de login com senha incorreta.",
    });
    return genericError;
  }

  await createSession(u.id, u.tokenVersion);
  await logAudit(actor, {
    action: "auth.login",
    targetType: "auth",
    targetLabel: email,
    detail: "Entrou no sistema.",
  });

  // Onboarding incompleto: o dono/admin vai direto ao assistente de configuração;
  // os demais papéis seguem para o painel (não têm acesso ao assistente).
  const cRows = await db
    .select({ done: companies.onboardingCompletedAt })
    .from(companies)
    .where(eq(companies.id, u.companyId))
    .limit(1);
  const onboardingDone = cRows[0]?.done != null;
  if (!onboardingDone && (u.role === "owner" || u.role === "admin")) {
    redirect("/onboarding");
  }
  redirect("/dashboard");
}

export async function logoutAction(): Promise<void> {
  // Captura o usuário antes de encerrar a sessão para poder registrar quem saiu.
  const user = await getCurrentUser();
  await destroySession();
  if (user) {
    await logAudit(
      { id: user.id, name: user.name, companyId: user.companyId },
      { action: "auth.logout", targetType: "auth", targetLabel: user.email, detail: "Saiu do sistema." },
    );
  }
  redirect("/login");
}
