"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { and, eq, inArray, lt } from "drizzle-orm";
import { db } from "@/db";
import { automationRuns, platformMigrations, platformDataOps } from "@/db/schema";
import { requireOperator } from "@/lib/platform/auth";
import { canOp, type OperatorCapability } from "@/lib/platform/rbac";
import { logPlatformAudit } from "@/lib/platform/audit";
import { STUCK_RUNNING_MINUTES, canPauseMigration, canResumeMigration } from "@/lib/platform/ops";

const SAUDE = "/operador/saude";
type RunStatus = "success" | "failed" | "skipped" | "running";

async function requireCap(cap: OperatorCapability, label: string) {
  const op = await requireOperator();
  if (!canOp(op.role, cap)) {
    await logPlatformAudit(op, { action: "access.denied", targetType: "capability", targetLabel: label, detail: `Tentou ${label} sem permissão.` });
    throw new Error("Acesso negado.");
  }
  return op;
}

// Operação de dados guardada (spec 15.7): destrava execuções paradas. Exige
// motivo, grava o estado anterior (snapshot) para permitir desfazer, marca os
// jobs travados como "falhou" (saem do limbo e podem ser reprocessados pelo
// fluxo normal) e registra tudo na auditoria do back-office.
export async function clearStuckJobs(formData: FormData): Promise<void> {
  const op = await requireCap("platform.ops", "destravar execuções paradas");
  const reason = String(formData.get("reason") ?? "").trim();
  if (!reason) redirect(`${SAUDE}?err=motivo`);

  const cutoff = new Date(Date.now() - STUCK_RUNNING_MINUTES * 60 * 1000);
  const stuck = await db
    .select({ id: automationRuns.id, status: automationRuns.status })
    .from(automationRuns)
    .where(and(eq(automationRuns.status, "running"), lt(automationRuns.createdAt, cutoff)));
  if (stuck.length === 0) {
    redirect(`${SAUDE}?saved=sem-travados`);
  }

  const candidateIds = stuck.map((s) => s.id);
  // Transição atômica (status-gated + RETURNING): só vira "failed" o que AINDA
  // está "running". Entre o SELECT acima e este UPDATE um job travado pode concluir
  // (running -> success); sem o guard de status, o UPDATE por id sobrescreveria esse
  // job concluído para "failed", E o snapshot (montado do SELECT, prevStatus
  // "running") o restauraria como "running" num revert — corrompendo o resultado.
  // Com o guard, só os de fato destravados entram no snapshot e em affectedCount.
  const flipped = await db
    .update(automationRuns)
    .set({ status: "failed", reason: "Destravado pela operação da plataforma." })
    .where(and(inArray(automationRuns.id, candidateIds), eq(automationRuns.status, "running")))
    .returning({ id: automationRuns.id });
  if (flipped.length === 0) {
    redirect(`${SAUDE}?saved=sem-travados`);
  }
  // prevStatus é sempre "running" (o gate garante). Snapshot reflete só o que mudou.
  const snapshot = flipped.map((r) => ({ id: r.id, prevStatus: "running" }));
  await db.insert(platformDataOps).values({ kind: "clear_stuck", reason, operatorId: op.id, operatorName: op.name, affectedCount: flipped.length, snapshot });

  await logPlatformAudit(op, { action: "dataop.clear_stuck", targetType: "data_operation", targetLabel: `${flipped.length} execuções`, reason, detail: `Destravou ${flipped.length} execução(ões) parada(s).` });
  revalidatePath(SAUDE);
  redirect(`${SAUDE}?saved=destravado`);
}

// Desfaz uma operação de dados (spec 15.7: reversível onde dá): restaura o
// estado anterior a partir do snapshot e marca a operação como revertida.
export async function revertDataOp(formData: FormData): Promise<void> {
  const op = await requireCap("platform.ops", "reverter uma operação de dados");
  const id = String(formData.get("id") ?? "");
  if (!id) redirect(SAUDE);
  const row = (await db.select().from(platformDataOps).where(eq(platformDataOps.id, id)).limit(1))[0];
  if (!row || row.reverted) redirect(`${SAUDE}?err=reverter`);

  // Reivindica a reversão ANTES de restaurar (compare-and-set em reverted false->true
  // + RETURNING). O "if (row.reverted)" acima é read-then-check: dois reverts
  // concorrentes (duplo-clique) passavam ambos, restauravam o snapshot duas vezes e
  // gravavam DUAS trilhas "Reverteu". Só quem reivindica (1 linha) restaura e audita;
  // a perdedora (0 linhas) sai sem reprocessar nada.
  const claimed = await db
    .update(platformDataOps)
    .set({ reverted: true, revertedAt: new Date() })
    .where(and(eq(platformDataOps.id, id), eq(platformDataOps.reverted, false)))
    .returning({ id: platformDataOps.id });
  if (claimed.length === 0) redirect(`${SAUDE}?err=reverter`);

  // Agrupa o snapshot por estado anterior e restaura cada grupo.
  const byStatus = new Map<string, string[]>();
  for (const item of row.snapshot) {
    const list = byStatus.get(item.prevStatus) ?? [];
    list.push(item.id);
    byStatus.set(item.prevStatus, list);
  }
  for (const [status, ids] of byStatus) {
    if (ids.length === 0) continue;
    await db.update(automationRuns).set({ status: status as RunStatus, reason: null }).where(inArray(automationRuns.id, ids));
  }

  await logPlatformAudit(op, { action: "dataop.revert", targetType: "data_operation", targetLabel: `${row.affectedCount} execuções`, detail: `Reverteu a operação ${row.kind} (${row.affectedCount} registro(s)).` });
  revalidatePath(SAUDE);
  redirect(`${SAUDE}?saved=revertido`);
}

// --- Migrações ---------------------------------------------------------------

export async function pauseMigration(formData: FormData): Promise<void> {
  const op = await requireCap("platform.ops", "pausar uma migração");
  const id = String(formData.get("id") ?? "");
  if (!id) redirect(SAUDE);
  const row = (await db.select().from(platformMigrations).where(eq(platformMigrations.id, id)).limit(1))[0];
  if (!row || !canPauseMigration(row.state)) redirect(`${SAUDE}?err=migracao`);

  // Compare-and-set no estado observado (só "running" pausa): sem o gate, um
  // duplo-clique gravava duas vezes "Pausou a migração". Só o vencedor audita.
  const paused = await db
    .update(platformMigrations)
    .set({ state: "paused", updatedAt: new Date() })
    .where(and(eq(platformMigrations.id, id), eq(platformMigrations.state, "running")))
    .returning({ id: platformMigrations.id });
  if (paused.length > 0) {
    await logPlatformAudit(op, { action: "migration.pause", targetType: "migration", targetLabel: row.name, detail: `Pausou a migração “${row.name}” em ${row.progress}%.` });
  }
  revalidatePath(SAUDE);
  redirect(`${SAUDE}?saved=migracao-pausada`);
}

export async function resumeMigration(formData: FormData): Promise<void> {
  const op = await requireCap("platform.ops", "retomar uma migração");
  const id = String(formData.get("id") ?? "");
  if (!id) redirect(SAUDE);
  const row = (await db.select().from(platformMigrations).where(eq(platformMigrations.id, id)).limit(1))[0];
  if (!row || !canResumeMigration(row.state)) redirect(`${SAUDE}?err=migracao`);

  // Compare-and-set no estado observado (só "paused" retoma): sem o gate, um
  // duplo-clique gravava duas vezes "Retomou a migração". Só o vencedor audita.
  const resumed = await db
    .update(platformMigrations)
    .set({ state: "running", updatedAt: new Date() })
    .where(and(eq(platformMigrations.id, id), eq(platformMigrations.state, "paused")))
    .returning({ id: platformMigrations.id });
  if (resumed.length > 0) {
    await logPlatformAudit(op, { action: "migration.resume", targetType: "migration", targetLabel: row.name, detail: `Retomou a migração “${row.name}” em ${row.progress}%.` });
  }
  revalidatePath(SAUDE);
  redirect(`${SAUDE}?saved=migracao-retomada`);
}
