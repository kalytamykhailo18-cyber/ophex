"use server";

import { z } from "zod";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { requireUser } from "@/lib/guard";
import { verifyPassword, hashPassword, revokeSessions, createSession } from "@/lib/auth";
import { logAudit } from "@/lib/audit";

export type AccountState = { error?: string; ok?: boolean } | undefined;

const schema = z.object({
  current: z.string().min(1, "Informe a senha atual."),
  next: z.string().min(8, "A nova senha deve ter ao menos 8 caracteres."),
  confirm: z.string().min(1, "Confirme a nova senha."),
});

// Troca de senha pelo próprio usuário: exige a senha atual, valida a nova e
// registra o evento na auditoria.
export async function changeOwnPassword(
  _prev: AccountState,
  formData: FormData,
): Promise<AccountState> {
  const user = await requireUser();

  const parsed = schema.safeParse({
    current: formData.get("current"),
    next: formData.get("next"),
    confirm: formData.get("confirm"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  if (parsed.data.next !== parsed.data.confirm) {
    return { error: "A confirmação não confere com a nova senha." };
  }

  const rows = await db
    .select({ hash: users.passwordHash })
    .from(users)
    .where(eq(users.id, user.id))
    .limit(1);
  const hash = rows[0]?.hash;
  if (!hash || !(await verifyPassword(parsed.data.current, hash))) {
    return { error: "A senha atual está incorreta." };
  }
  if (await verifyPassword(parsed.data.next, hash)) {
    return { error: "A nova senha deve ser diferente da atual." };
  }

  // Grava a nova senha E revoga todas as sessões (bump de tokenVersion) na MESMA
  // escrita atômica. Antes eram duas UPDATEs sequenciais na linha do usuário (senha,
  // depois revokeSessions); se a 2a falhasse entre elas, a senha trocava mas as
  // sessões antigas (outros dispositivos, possivelmente de quem se quer expulsar)
  // seguiam válidas — justamente o que a troca de senha deve invalidar. Uma UPDATE
  // só (passwordHash + tokenVersion+1, RETURNING a nova versão) torna o invariante
  // "trocar a senha derruba todas as sessões" atômico. Reemite o cookie deste
  // dispositivo com a nova versão para o próprio usuário continuar logado.
  const [updated] = await db
    .update(users)
    .set({ passwordHash: await hashPassword(parsed.data.next), tokenVersion: sql`${users.tokenVersion} + 1` })
    .where(eq(users.id, user.id))
    .returning({ tokenVersion: users.tokenVersion });
  await createSession(user.id, updated?.tokenVersion ?? 0);

  await logAudit(user, {
    action: "auth.password_change",
    targetType: "auth",
    targetLabel: user.email,
    detail: "Alterou a própria senha.",
  });
  return { ok: true };
}

// Encerra todas as outras sessões do próprio usuário (outros navegadores e
// dispositivos), mantendo este aqui conectado. Reutiliza o mesmo mecanismo de
// versão de token da troca de senha.
export async function signOutOtherSessions(): Promise<AccountState> {
  const user = await requireUser();

  const newVersion = await revokeSessions(user.id);
  await createSession(user.id, newVersion);

  await logAudit(user, {
    action: "auth.sessions_revoked",
    targetType: "auth",
    targetLabel: user.email,
    detail: "Encerrou as sessões dos outros dispositivos.",
  });
  return { ok: true };
}
