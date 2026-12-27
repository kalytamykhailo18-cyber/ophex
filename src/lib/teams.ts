import "server-only";
import { and, asc, eq, isNotNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { teams, teamMembers, users, clinics, whatsappChannels, waConversations } from "@/db/schema";
import type { CurrentUser } from "@/lib/auth";

export type TeamUsage = { numbers: number; conversations: number };

export type TeamMemberLite = { id: string; name: string; role: string };
export type TeamListItem = {
  id: string;
  name: string;
  description: string | null;
  clinicId: string | null;
  clinicName: string | null;
  forDistribution: boolean;
  members: TeamMemberLite[];
};

// Equipes da empresa (com seus membros), respeitando o escopo de inquilino. Um
// usuário preso a uma clínica vê as equipes daquela clínica e as da empresa toda
// (clinicId nulo); dono/admin sem clínica fixa veem todas da empresa.
export async function listTeams(user: CurrentUser): Promise<TeamListItem[]> {
  const teamRows = await db
    .select({
      id: teams.id,
      name: teams.name,
      description: teams.description,
      clinicId: teams.clinicId,
      clinicName: clinics.name,
      forDistribution: teams.forDistribution,
    })
    .from(teams)
    .leftJoin(clinics, eq(teams.clinicId, clinics.id))
    .where(eq(teams.companyId, user.companyId))
    .orderBy(asc(teams.name));

  const scoped = user.clinicId
    ? teamRows.filter((t) => t.clinicId === null || t.clinicId === user.clinicId)
    : teamRows;

  if (scoped.length === 0) return [];

  const memberRows = await db
    .select({
      teamId: teamMembers.teamId,
      userId: users.id,
      name: users.name,
      role: users.role,
      active: users.active,
    })
    .from(teamMembers)
    .innerJoin(users, eq(teamMembers.userId, users.id))
    .where(eq(teamMembers.companyId, user.companyId))
    .orderBy(asc(users.name));

  const byTeam = new Map<string, TeamMemberLite[]>();
  for (const m of memberRows) {
    if (!m.active) continue; // só pessoas ativas contam na equipe exibida
    const list = byTeam.get(m.teamId) ?? [];
    list.push({ id: m.userId, name: m.name, role: m.role });
    byTeam.set(m.teamId, list);
  }

  return scoped.map((t) => ({
    id: t.id,
    name: t.name,
    description: t.description,
    clinicId: t.clinicId,
    clinicName: t.clinicName,
    forDistribution: t.forDistribution,
    members: byTeam.get(t.id) ?? [],
  }));
}

// O que depende de cada equipe, para que excluir não quebre roteamento em
// silêncio: quantos números de WhatsApp roteiam para ela (horário comercial ou
// fora dele) e quantas conversas estão atribuídas a ela. Mapa teamId -> uso.
export async function teamUsage(user: CurrentUser): Promise<Map<string, TeamUsage>> {
  const nums = await db
    .select({ b: whatsappChannels.businessTeamId, a: whatsappChannels.afterTeamId })
    .from(whatsappChannels)
    .where(eq(whatsappChannels.companyId, user.companyId));
  const convs = await db
    .select({ t: waConversations.assignedTeamId, n: sql<number>`count(*)::int` })
    .from(waConversations)
    .where(and(eq(waConversations.companyId, user.companyId), isNotNull(waConversations.assignedTeamId)))
    .groupBy(waConversations.assignedTeamId);

  const m = new Map<string, TeamUsage>();
  const cell = (id: string | null): TeamUsage | null => {
    if (!id) return null;
    let cur = m.get(id);
    if (!cur) { cur = { numbers: 0, conversations: 0 }; m.set(id, cur); }
    return cur;
  };
  for (const r of nums) {
    const cb = cell(r.b);
    if (cb) cb.numbers += 1;
    if (r.a && r.a !== r.b) { const ca = cell(r.a); if (ca) ca.numbers += 1; } // mesmo número não conta duas vezes
  }
  for (const r of convs) { const c = cell(r.t); if (c) c.conversations += r.n; }
  return m;
}

// Pessoas ativas da empresa que podem compor uma equipe (o pool do editor).
export async function companyMembers(companyId: string): Promise<TeamMemberLite[]> {
  const rows = await db
    .select({ id: users.id, name: users.name, role: users.role })
    .from(users)
    .where(and(eq(users.companyId, companyId), eq(users.active, true)))
    .orderBy(asc(users.name));
  return rows.map((r) => ({ id: r.id, name: r.name, role: r.role }));
}
