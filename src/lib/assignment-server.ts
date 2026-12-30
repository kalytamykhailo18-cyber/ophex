import "server-only";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { users, assignmentSettings, teamMembers } from "@/db/schema";
import { INBOX_ROLES, pickAssignee, type AssignmentMode } from "@/lib/assignment";
import { isWithinBusinessHours } from "@/lib/business-hours";
import { withContactLock, type ContactTx } from "@/lib/inbox/contact-lock";
import type { BusinessHours } from "@/db/schema";

export type Assignee = { id: string; name: string; role: string };

export type ResolvedAssignmentSettings = { mode: AssignmentMode; fixedUserId: string | null; rrCursor: number };

// Executor: a conexão do pool (`db`) OU a transação de um contact-lock já aberto.
// Quando o roteamento roda DENTRO do lock de contato do handler de entrada, todas
// as leituras e a escrita do cursor usam ESSA mesma conexão — ver nota em
// resolveInboundAssignment sobre por que não se pode abrir conexão nova ali.
type Exec = ContactTx | typeof db;

export async function getAssignmentSettings(companyId: string, exec: Exec = db): Promise<ResolvedAssignmentSettings> {
  const r = await exec.select().from(assignmentSettings).where(eq(assignmentSettings.companyId, companyId)).limit(1);
  const s = r[0];
  if (!s) return { mode: "manual", fixedUserId: null, rrCursor: 0 };
  return { mode: s.mode, fixedUserId: s.fixedUserId, rrCursor: s.rrCursor };
}

// Usuários da empresa que podem ser responsáveis pelo inbox: ativos e com papel
// que dá acesso ao inbox. Ordem estável por id (o rodízio depende disso).
export async function eligibleAssignees(companyId: string, exec: Exec = db): Promise<Assignee[]> {
  const rows = await exec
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
export async function teamMemberIds(companyId: string, teamId: string, exec: Exec = db): Promise<string[]> {
  const rows = await exec
    .select({ userId: teamMembers.userId })
    .from(teamMembers)
    .where(and(eq(teamMembers.companyId, companyId), eq(teamMembers.teamId, teamId)));
  return rows.map((r) => r.userId);
}

// Seção crítica do rodízio SOBRE `exec`: pega o advisory lock "assignment"
// (mesmo espaço de chave de withContactLock, para o caminho com tx e o caminho
// autônomo disputarem a MESMA trava e manterem o cursor consistente), relê o
// cursor committed sob a trava, escolhe e avança +1 atômico. No caminho com tx
// do handler de entrada a trava vive até o COMMIT do tx externo, serializando as
// atribuições novas da empresa sem jamais abrir uma segunda conexão.
async function pickRoundRobinOn(
  exec: Exec,
  companyId: string,
  candidateIds: string[],
  fallbackCursor: number,
  fixedUserId: string | null,
  mode: AssignmentMode,
  teamId: string | null,
): Promise<{ assigneeId: string | null; assignedTeamId: string | null }> {
  await exec.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`contact:${companyId}:assignment`}, 0))`);
  const [cur] = await exec
    .select({ rrCursor: assignmentSettings.rrCursor })
    .from(assignmentSettings)
    .where(eq(assignmentSettings.companyId, companyId))
    .limit(1);
  const cursor = cur?.rrCursor ?? fallbackCursor;
  const { assigneeId, nextCursor } = pickAssignee("round_robin", candidateIds, cursor, fixedUserId);
  await exec
    .insert(assignmentSettings)
    .values({ companyId, mode, fixedUserId, rrCursor: nextCursor })
    .onConflictDoUpdate({ target: assignmentSettings.companyId, set: { rrCursor: nextCursor, updatedAt: new Date() } });
  return { assigneeId, assignedTeamId: teamId ?? null };
}

// Resolve a quem uma conversa recebida deve cair (§4.3/§4.4/§4.5): escolhe o
// setor do número conforme o horário comercial e aplica a regra de distribuição
// (manual/rodízio/fixo) entre os elegíveis desse setor (ou a empresa inteira).
// Avança o cursor do rodízio quando for o caso.
//
// `tx`: quando o chamador JÁ está dentro de uma transação de contact-lock (os
// handlers de entrada WhatsApp/Instagram/e-mail resolvem o roteamento dentro do
// lock por telefone, para o insert da conversa ficar no mesmo tx), ele DEVE ser
// passado aqui. O pool tem poucas conexões (max 10): se o rodízio abrisse uma
// transação nova (ou fizesse leituras avulsas) enquanto a conexão do tx externo
// está presa, uma rajada concorrente de entradas novas (redelivery at-least-once
// da Meta, ou vários leads novos ao mesmo tempo) poderia prender todas as
// conexões em transações externas e travar o pool inteiro — para TODOS os
// tenants, não só o da rajada. Com o tx passado, leituras e escrita do cursor
// correm NA mesma conexão, sem checkout extra. Sem tx (captação pública, fora de
// qualquer transação), o rodízio abre o próprio lock "assignment".
export async function resolveInboundAssignment(
  companyId: string,
  clinic: { businessHours: BusinessHours | null; timezone: string } | null,
  channel: { businessTeamId: string | null; afterTeamId: string | null },
  tx?: ContactTx,
): Promise<{ assigneeId: string | null; assignedTeamId: string | null }> {
  const exec: Exec = tx ?? db;
  const business = clinic ? isWithinBusinessHours(clinic.businessHours, clinic.timezone) : true;
  const teamId = business ? channel.businessTeamId : channel.afterTeamId;

  const settings = await getAssignmentSettings(companyId, exec);
  const eligible = await eligibleAssignees(companyId, exec);
  let candidateIds = eligible.map((e) => e.id);
  if (teamId) {
    const members = new Set(await teamMemberIds(companyId, teamId, exec));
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
    if (tx) {
      // Já dentro do lock de contato: usa a MESMA conexão (sem transação aninhada).
      return pickRoundRobinOn(tx, companyId, candidateIds, settings.rrCursor, settings.fixedUserId, settings.mode, teamId ?? null);
    }
    // Autônomo: abre a própria transação com o lock "assignment".
    return await withContactLock(companyId, "assignment", (innerTx) =>
      pickRoundRobinOn(innerTx, companyId, candidateIds, settings.rrCursor, settings.fixedUserId, settings.mode, teamId ?? null),
    );
  }
  const { assigneeId } = pickAssignee(settings.mode, candidateIds, settings.rrCursor, settings.fixedUserId);
  return { assigneeId, assignedTeamId: teamId ?? null };
}
