// §17 (lead sem dono) — regras puras de distribuição de conversas/leads. Sem
// acesso a banco. O gating de quem pode assumir uma conversa segue o inbox.view
// do RBAC; aqui ficam os rótulos, o conjunto de papéis elegíveis e o rodízio.
import type { Role } from "@/db/schema";

export type AssignmentMode = "manual" | "round_robin" | "fixed";

export const ASSIGNMENT_MODE_LABEL: Record<AssignmentMode, string> = {
  manual: "Manual (cai sem responsável)",
  round_robin: "Rodízio automático",
  fixed: "Sempre a mesma pessoa",
};
export const ASSIGNMENT_MODE_HINT: Record<AssignmentMode, string> = {
  manual: "Todo lead novo chega sem responsável e fica na fila até alguém assumir.",
  round_robin: "Cada lead novo é distribuído em rodízio entre quem tem acesso ao inbox.",
  fixed: "Todo lead novo vai para a pessoa escolhida.",
};
export const ASSIGNMENT_MODES: AssignmentMode[] = ["manual", "round_robin", "fixed"];
export function isAssignmentMode(v: string): v is AssignmentMode {
  return (ASSIGNMENT_MODES as string[]).includes(v);
}

// Papéis-base que, por padrão, acessam o inbox (têm inbox.view na matriz). Quem
// pode ser responsável por uma conversa. Papéis personalizados são um refino
// futuro; o médico, sem inbox.view, nunca é distribuído automaticamente.
export const INBOX_ROLES: Role[] = ["owner", "admin", "manager", "secretary"];
export function canOwnConversations(role: Role): boolean {
  return INBOX_ROLES.includes(role);
}

// Escolhe o próximo responsável a partir da regra e da lista elegível (ordenada
// e estável). Retorna o id escolhido e o próximo cursor do rodízio. manual =>
// sem responsável. fixed => a pessoa escolhida, se ainda elegível.
export function pickAssignee(
  mode: AssignmentMode,
  eligibleIds: string[],
  cursor: number,
  fixedUserId: string | null,
): { assigneeId: string | null; nextCursor: number } {
  if (mode === "manual" || eligibleIds.length === 0) return { assigneeId: null, nextCursor: cursor };
  if (mode === "fixed") {
    return { assigneeId: fixedUserId && eligibleIds.includes(fixedUserId) ? fixedUserId : null, nextCursor: cursor };
  }
  // round_robin
  const idx = ((cursor % eligibleIds.length) + eligibleIds.length) % eligibleIds.length;
  return { assigneeId: eligibleIds[idx], nextCursor: idx + 1 };
}
