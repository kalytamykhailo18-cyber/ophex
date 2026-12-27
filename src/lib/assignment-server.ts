import "server-only";
import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { users, assignmentSettings, teamMembers } from "@/db/schema";
import { INBOX_ROLES, pickAssignee, type AssignmentMode } from "@/lib/assignment";
import { isWithinBusinessHours } from "@/lib/business-hours";
import { withContactLock } from "@/lib/inbox/contact-lock";
import type { BusinessHours } from "@/db/schema";

export type Assignee = { id: string; name: string; role: string };

export type ResolvedAssignmentSettings = { mode: AssignmentMode; fixedUserId: string | null; rrCursor: number };

export async function getAssignmentSettings(companyId: string): Promise<ResolvedAssignmentSettings> {
  const r = await db.select().from(assignmentSettings).where(eq(assignmentSettings.companyId, companyId)).limit(1);
  const s = r[0];
  if (!s) return { mode: "manual", fixedUserId: null, rrCursor: 0 };
  return { mode: s.mode, fixedUserId: s.fixedUserId, rrCursor: s.rrCursor };
}

// Usuários da empresa que podem ser responsáveis pelo inbox: ativos e com papel
// que dá acesso ao inbox. Ordem estável por id (o rodízio depende disso).
export async function eligibleAssignees(companyId: string): Promise<Assignee[]> {
  const rows = await db
    .select({ id: users.id, name: users.name, role: users.role })
    .from(users)
    .where(and(eq(users.companyId, companyId), eq(users.active, true), inArray(users.role, INBOX_ROLES)))
    .orderBy(asc(users.id));
  return rows.map((r) => ({ id: r.id, name: r.name, role: r.role }));
}

// Nome de um responsável pelo id (para exibir na lista), limitado à empresa.
export async function assigneeNames(companyId: string, ids: string[]): Promise<Map<string, string>> {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  if (unique.length === 0) return new Map();
  const rows = await db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(and(eq(users.companyId, companyId), inArray(users.id, unique)));
  return new Map(rows.map((r) => [r.id, r.name]));
}

// Ids dos membros de um setor/equipe (para rotear a distribuição para ele).
export async function teamMemberIds(companyId: string, teamId: string): Promise<string[]> {
  const rows = await db
    .select({ userId: teamMembers.userId })
    .from(teamMembers)
    .where(and(eq(teamMembers.companyId, companyId), eq(teamMembers.teamId, teamId)));
  return rows.map((r) => r.userId);
}

// Resolve a quem uma conversa recebida deve cair (§4.3/§4.4/§4.5): escolhe o
// setor do número conforme o horário comercial e aplica a regra de distribuição
// (manual/rodízio/fixo) entre os elegíveis desse setor (ou a empresa inteira).
// Avança o cursor do rodízio quando for o caso.
export async function resolveInboundAssignment(
  companyId: string,
  clinic: { businessHours: BusinessHours | null; timezone: string } | null,
  channel: { businessTeamId: string | null; afterTeamId: string | null },
): Promise<{ assigneeId: string | null; assignedTeamId: string | null }> {
  const business = clinic ? isWithinBusinessHours(clinic.businessHours, clinic.timezone) : true;
  const teamId = business ? channel.businessTeamId : channel.afterTeamId;

  const settings = await getAssignmentSettings(companyId);
  const eligible = await eligibleAssignees(companyId);
  let candidateIds = eligible.map((e) => e.id);
  if (teamId) {
    const members = new Set(await teamMemberIds(companyId, teamId));
    const inTeam = candidateIds.filter((id) => members.has(id));
    // Se o setor não tem ninguém elegível, cai na fila geral da empresa.
    if (inTeam.length) candidateIds = inTeam;
  }

  // round_robin: o rrCursor é um contador read-modify-write. Sem serialização, duas
  // mensagens de entrada concorrentes (webhook at-least-once da Meta, ou dois pacientes
  // ao mesmo tempo) liam o MESMO cursor, atribuíam ao MESMO atendente e avançavam o
  // cursor só +1 — quebrando o rodízio (um recebe em dobro, o próximo é pulado).
  // Serializa leitura+decisão+escrita por empresa (advisory lock), relendo o cursor
  // committed SOB a trava, para cada entrada concorrente ver o avanço da anterior.
  // manual/fixed não tocam o cursor e dispensam a trava.
  if (settings.mode === "round_robin" && candidateIds.length > 0) {
    return await withContactLock(companyId, "assignment", async (tx) => {
      const [cur] = await tx
        .select({ rrCursor: assignmentSettings.rrCursor })
        .from(assignmentSettings)
        .where(eq(assignmentSettings.companyId, companyId))
        .limit(1);
      const cursor = cur?.rrCursor ?? settings.rrCursor;
      const { assigneeId, nextCursor } = pickAssignee("round_robin", candidateIds, cursor, settings.fixedUserId);
      await tx
        .insert(assignmentSettings)
        .values({ companyId, mode: settings.mode, fixedUserId: settings.fixedUserId, rrCursor: nextCursor })
        .onConflictDoUpdate({ target: assignmentSettings.companyId, set: { rrCursor: nextCursor, updatedAt: new Date() } });
      return { assigneeId, assignedTeamId: teamId ?? null };
    });
  }
  const { assigneeId } = pickAssignee(settings.mode, candidateIds, settings.rrCursor, settings.fixedUserId);
  return { assigneeId, assignedTeamId: teamId ?? null };
}
