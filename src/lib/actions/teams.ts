"use server";

import { z } from "zod";
import { and, eq, inArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { teams, teamMembers, users, clinics } from "@/db/schema";
import { requireUser, assertCap } from "@/lib/guard";
import { logAudit } from "@/lib/audit";

export type TeamState = { error?: string; ok?: boolean } | undefined;

const nameSchema = z
  .string()
  .trim()
  .min(2, "Dê um nome à equipe.")
  .max(60, "Nome muito longo.");

const descSchema = z.string().trim().max(200, "Descrição muito longa.").optional();

// Resolve o clinicId do formulário garantindo que pertence à empresa (vazio = todas).
async function resolveClinic(
  companyId: string,
  raw: FormDataEntryValue | null,
): Promise<{ ok: true; value: string | null } | { ok: false }> {
  const v = String(raw ?? "").trim();
  if (!v) return { ok: true, value: null };
  const owned = await db
    .select({ id: clinics.id })
    .from(clinics)
    .where(and(eq(clinics.id, v), eq(clinics.companyId, companyId)))
    .limit(1);
  if (!owned[0]) return { ok: false };
  return { ok: true, value: v };
}

// Lê os ids de membros marcados (checkboxes name="member") e mantém só os que
// pertencem à empresa e estão ativos. Nunca confia no que o cliente manda.
async function resolveMembers(companyId: string, formData: FormData): Promise<string[]> {
  const raw = formData.getAll("member").map((v) => String(v)).filter(Boolean);
  if (raw.length === 0) return [];
  const unique = Array.from(new Set(raw));
  const owned = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.companyId, companyId), eq(users.active, true), inArray(users.id, unique)));
  return owned.map((r) => r.id);
}

export async function createTeam(_prev: TeamState, formData: FormData): Promise<TeamState> {
  const user = await requireUser();
  await assertCap(user, "settings.view");

  const name = nameSchema.safeParse(formData.get("name"));
  if (!name.success) return { error: name.error.issues[0]?.message ?? "Nome inválido." };
  const desc = descSchema.safeParse(formData.get("description") ?? undefined);
  if (!desc.success) return { error: desc.error.issues[0]?.message ?? "Descrição inválida." };

  const clinic = await resolveClinic(user.companyId, formData.get("clinicId"));
  if (!clinic.ok) return { error: "Clínica inválida." };
  const forDistribution = String(formData.get("forDistribution") ?? "") === "on";
  const memberIds = await resolveMembers(user.companyId, formData);

  // Equipe + vínculos de integrantes numa ÚNICA transação: a gestão escolheu os
  // integrantes ao criar, então se a inserção dos vínculos falhar a equipe NÃO deve
  // ficar gravada sem ninguém — uma equipe de distribuição vazia some das filas de
  // atribuição (o mesmo risco que o updateTeam alerta logo abaixo). Antes eram dois
  // INSERTs soltos: o da equipe comitava e, se o dos integrantes falhasse, a equipe
  // ficava sem a composição escolhida e o erro saía sem desfazer o insert. Tudo-ou-nada,
  // espelhando addService (INC469) e o reconcile transacional do updateTeam. O catch
  // cobre o índice único (empresa, nome); usuários não são apagados no app (só no seed),
  // então o insert de integrantes não viola FK no uso normal.
  let teamId: string;
  try {
    teamId = await db.transaction(async (tx) => {
      const inserted = await tx
        .insert(teams)
        .values({
          companyId: user.companyId,
          clinicId: clinic.value,
          name: name.data,
          description: desc.data || null,
          forDistribution,
        })
        .returning({ id: teams.id });
      const tid = inserted[0]!.id;
      if (memberIds.length > 0) {
        await tx.insert(teamMembers).values(
          memberIds.map((userId) => ({ companyId: user.companyId, teamId: tid, userId })),
        );
      }
      return tid;
    });
  } catch {
    // Índice único (empresa, nome).
    return { error: "Já existe uma equipe com esse nome." };
  }

  await logAudit(user, {
    action: "team.create",
    targetType: "team",
    targetId: teamId,
    targetLabel: name.data,
    detail: `Criou a equipe "${name.data}" com ${memberIds.length} ${
      memberIds.length === 1 ? "integrante" : "integrantes"
    }${forDistribution ? ", para distribuição" : ""}.`,
  });
  revalidatePath("/configuracoes/equipes");
  return { ok: true };
}

export async function updateTeam(_prev: TeamState, formData: FormData): Promise<TeamState> {
  const user = await requireUser();
  await assertCap(user, "settings.view");

  const id = String(formData.get("id") ?? "");
  if (!id) return { error: "Equipe inválida." };

  // A equipe precisa ser da mesma empresa.
  const existing = await db
    .select({ id: teams.id, name: teams.name })
    .from(teams)
    .where(and(eq(teams.id, id), eq(teams.companyId, user.companyId)))
    .limit(1);
  if (!existing[0]) return { error: "Equipe não encontrada." };

  const name = nameSchema.safeParse(formData.get("name"));
  if (!name.success) return { error: name.error.issues[0]?.message ?? "Nome inválido." };
  const desc = descSchema.safeParse(formData.get("description") ?? undefined);
  if (!desc.success) return { error: desc.error.issues[0]?.message ?? "Descrição inválida." };

  const clinic = await resolveClinic(user.companyId, formData.get("clinicId"));
  if (!clinic.ok) return { error: "Clínica inválida." };
  const forDistribution = String(formData.get("forDistribution") ?? "") === "on";
  const memberIds = await resolveMembers(user.companyId, formData);

  try {
    await db
      .update(teams)
      .set({
        name: name.data,
        description: desc.data || null,
        clinicId: clinic.value,
        forDistribution,
      })
      .where(and(eq(teams.id, id), eq(teams.companyId, user.companyId)));
  } catch {
    return { error: "Já existe uma equipe com esse nome." };
  }

  // Reconcilia a composição: apaga os vínculos atuais da equipe e reinsere o
  // conjunto escolhido, na MESMA transação. Sem a transação, uma falha na reinserção
  // (p.ex. um integrante desativado/removido em paralelo violando a FK, ou um erro
  // transitório) deixava o DELETE já comitado e a equipe SEM nenhum integrante — a
  // composição anterior era perdida (e uma equipe de distribuição vazia some das
  // filas de atribuição). Tudo ou nada: a reinserção que falha desfaz o DELETE.
  await db.transaction(async (tx) => {
    await tx
      .delete(teamMembers)
      .where(and(eq(teamMembers.teamId, id), eq(teamMembers.companyId, user.companyId)));
    if (memberIds.length > 0) {
      await tx.insert(teamMembers).values(
        memberIds.map((userId) => ({ companyId: user.companyId, teamId: id, userId })),
      );
    }
  });

  await logAudit(user, {
    action: "team.update",
    targetType: "team",
    targetId: id,
    targetLabel: name.data,
    detail: `Atualizou a equipe "${name.data}" (${memberIds.length} ${
      memberIds.length === 1 ? "integrante" : "integrantes"
    }${forDistribution ? ", para distribuição" : ""}).`,
  });
  revalidatePath("/configuracoes/equipes");
  return { ok: true };
}

export async function deleteTeam(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  const id = String(formData.get("id") ?? "");
  if (!id) return;
  // team_members tem FK ON DELETE CASCADE: os vínculos somem junto.
  const deleted = await db
    .delete(teams)
    .where(and(eq(teams.id, id), eq(teams.companyId, user.companyId)))
    .returning({ name: teams.name });
  if (deleted[0]) {
    await logAudit(user, {
      action: "team.delete",
      targetType: "team",
      targetId: id,
      targetLabel: deleted[0].name,
      detail: `Excluiu a equipe "${deleted[0].name}".`,
    });
  }
  revalidatePath("/configuracoes/equipes");
}
