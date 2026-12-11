import "server-only";
import { db } from "@/db";
import { auditLogs } from "@/db/schema";

// Ator mínimo necessário para registrar um evento. Aceita o CurrentUser inteiro
// ou qualquer objeto com estes campos.
export type AuditActor = {
  id: string | null; // null = ação sem usuário autenticado (ex.: agendamento online)
  name: string;
  companyId: string;
};

export type AuditEntry = {
  action: string; // ex.: "role.create", "user.update", "access.denied"
  targetType?: string | null; // ex.: "role", "user", "capability"
  targetId?: string | null; // id do alvo, p/ consultar a trilha de um registro
  targetLabel?: string | null; // instantâneo legível do alvo
  detail: string; // frase curta em pt-BR, exibida na tela de auditoria
};

// Registra um evento de auditoria. É deliberadamente "best-effort": uma falha
// ao gravar o log NUNCA pode derrubar a ação do usuário, então engolimos o erro.
export async function logAudit(actor: AuditActor, entry: AuditEntry): Promise<void> {
  try {
    await db.insert(auditLogs).values({
      companyId: actor.companyId,
      actorId: actor.id,
      actorName: actor.name,
      action: entry.action,
      targetType: entry.targetType ?? null,
      targetId: entry.targetId ?? null,
      targetLabel: entry.targetLabel ?? null,
      detail: entry.detail,
    });
  } catch {
    // Silencioso de propósito: auditar não pode interromper o fluxo principal.
  }
}
