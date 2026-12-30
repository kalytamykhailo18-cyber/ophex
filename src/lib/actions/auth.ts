"use server";

import { z } from "zod";
import { and, eq, gte, count } from "drizzle-orm";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { db } from "@/db";
import { users, companies, auditLogs, roles } from "@/db/schema";
import { verifyPassword, dummyVerifyPassword, createSession, destroySession, getCurrentUser, resolveCapabilities } from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { landingPathFor } from "@/lib/landing";
import { rateLimit, clientIp } from "@/lib/rate-limit";

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

// Proteção contra força bruta: após muitas falhas recentes na MESMA conta, o login
// entra em espera por uma janela curta — antes mesmo de conferir a senha, para não
// servir de oráculo de tentativas. Limiar alto o bastante para erros de digitação
// não travarem o usuário real; a janela desliza (as falhas antigas expiram
// sozinhas), então a conta se libera sem intervenção. A contagem vem da própria
// trilha de auditoria (auth.login_failed), sem nova tabela nem novo caminho de
// escrita; o bloqueio é registrado como ação distinta para não realimentar a janela.
const MAX_FAILED_ATTEMPTS = 10;
const FAIL_WINDOW_MINUTES = 15;

// Em erro devolvemos o e-mail digitado (nunca a senha) para repovoar o campo: no
// React 19 o <form action> reseta os campos não controlados ao fim da ação, então
// sem isto um erro de senha errada apagaria o e-mail já digitado e a pessoa teria
// de redigitá-lo. Mesmo padrão do cadastro (signup).
export type LoginValues = { email: string };
export type LoginState = { error?: string; values?: LoginValues } | undefined;

export async function loginAction(
  _prev: LoginState,
  formData: FormData,
): Promise<LoginState> {
  const typedEmail = String(formData.get("email") ?? "");
  const parsed = loginSchema.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
  });
  if (!parsed.success) return { error: "Informe um email e uma senha válidos.", values: { email: typedEmail } };

  // Teto de VOLUME por IP, ANTES de qualquer busca ou verificação de senha: o
  // contador de força-bruta por conta (abaixo) não limita quem varre muitos
  // e-mails diferentes de um mesmo IP, nem o custo de CPU do bcrypt disparado a
  // cada tentativa (inclusive em e-mail inexistente, via dummyVerifyPassword).
  // Limite folgado para não travar uma clínica atrás de um único IP/NAT, mas
  // ordens de grandeza abaixo de um ataque automatizado. Mesma mensagem genérica
  // do throttle por conta, para não revelar qual limite foi atingido.
  const ip = clientIp(await headers());
  if (!rateLimit(`login:${ip}`, 50, 5 * 60_000).ok) {
    return { error: "Muitas tentativas de login. Aguarde alguns minutos e tente novamente.", values: { email: typedEmail } };
  }

  const email = parsed.data.email.toLowerCase().trim();
  const rows = await db.select().from(users).where(eq(users.email, email)).limit(1);
  const u = rows[0];

  // Mensagem genérica em todos os casos de falha (não revela se o e-mail existe,
  // se a conta está inativa ou se a senha está errada). A distinção fica só no
  // registro interno de auditoria.
  const genericError = { error: "Email ou senha incorretos.", values: { email: typedEmail } };

  // E-mail desconhecido: não há inquilino a quem atribuir o evento, então não há
  // como registrá-lo nesta trilha (por empresa). As demais falhas são atribuídas
  // à conta real. Verificação fantasma antes de responder: equaliza o tempo com o
  // caminho de senha errada (bcrypt), senão o tempo de resposta revelaria quais
  // e-mails têm conta (enumeração).
  if (!u) {
    await dummyVerifyPassword(parsed.data.password);
    return genericError;
  }

  const actor = { id: u.id, name: u.name, companyId: u.companyId };

  if (!u.active) {
    await logAudit(actor, {
      action: "auth.login_failed",
      targetType: "auth",
      targetLabel: email,
      detail: "Tentativa de login em uma conta inativa.",
    });
    // Mesma equalização de tempo do caminho de e-mail inexistente: sem conferir a
    // senha, uma conta inativa responderia mais rápido que uma senha errada.
    await dummyVerifyPassword(parsed.data.password);
    return genericError;
  }

  // Espera por força bruta: conta as falhas recentes desta conta e bloqueia antes
  // de conferir a senha quando passam do limiar (o atacante não ganha tentativas
  // ilimitadas; o usuário real espera a janela deslizar).
  const since = new Date(Date.now() - FAIL_WINDOW_MINUTES * 60000);
  const [failWindow] = await db
    .select({ n: count() })
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.companyId, u.companyId),
        eq(auditLogs.action, "auth.login_failed"),
        eq(auditLogs.targetLabel, email),
        gte(auditLogs.createdAt, since),
      ),
    );
  if (Number(failWindow?.n ?? 0) >= MAX_FAILED_ATTEMPTS) {
    await logAudit(actor, {
      action: "auth.login_throttled",
      targetType: "auth",
      targetLabel: email,
      detail: `Login bloqueado temporariamente após ${MAX_FAILED_ATTEMPTS}+ tentativas falhas em ${FAIL_WINDOW_MINUTES} min.`,
    });
    return { error: "Muitas tentativas de login. Aguarde alguns minutos e tente novamente.", values: { email: typedEmail } };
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
  // Destino inicial pela capability do usuário, não /dashboard fixo: um papel
  // PERSONALIZADO sem dashboard.view cairia em /sem-permissao logo após entrar (um
  // "Acesso restrito" na cara de quem só tem um escopo mais estreito). Resolve as
  // capabilities como o getCurrentUser (owner=tudo; papel custom=caps sanitizadas;
  // senão o padrão do papel) e manda para a 1ª área que ele consegue abrir. A busca
  // do papel custom honra o mesmo cuidado com customRoleId pendente (role apagada).
  let customCaps: string[] | null = null;
  if (u.customRoleId) {
    const [cr] = await db.select({ caps: roles.capabilities }).from(roles).where(eq(roles.id, u.customRoleId)).limit(1);
    customCaps = cr?.caps ?? null;
  }
  redirect(landingPathFor(resolveCapabilities(u.role, customCaps)));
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
