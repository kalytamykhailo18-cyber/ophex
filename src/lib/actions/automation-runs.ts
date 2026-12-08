"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { automationRuns } from "@/db/schema";
import { requireUser, assertCap } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { canRetryRun, MAX_RETRIES } from "@/lib/automation-runs";
import type { CurrentUser } from "@/lib/auth";
import type { RunStep } from "@/db/schema";

const CAP = "automations.view" as const; // admin/manager/owner (ou concessão)

function audit(user: CurrentUser) {
  return { id: user.id, name: user.name, companyId: user.companyId };
}

async function loadRun(user: CurrentUser, id: string) {
  if (!id) return null;
  const [row] = await db
    .select()
    .from(automationRuns)
    .where(and(eq(automationRuns.id, id), eq(automationRuns.companyId, user.companyId)))
    .limit(1);
  return row ?? null;
}

function revalidate(id: string) {
  revalidatePath("/automacoes/execucoes");
  revalidatePath(`/automacoes/execucoes/${id}`);
}

// Reprocessar um passo falho onde é seguro (spec 12.4). Nunca entra em laço: a
// cada tentativa incrementa o contador e, ao atingir o limite, escala para um
// aviso humano em vez de repetir. No ambiente de desenvolvimento não há motor de
// envio, então a ação registra o reprocessamento/escala (não dispara de verdade).
export async function retryRunStep(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const id = String(formData.get("id") ?? "");
  const run = await loadRun(user, id);
  if (!run) return;
  if (!canRetryRun(run)) return; // motivo não reprocessável, ou limite atingido

  const next = run.retryCount + 1;
  const steps = [...(run.steps ?? [])];
  if (next >= MAX_RETRIES) {
    // Limite atingido: escala para a equipe, não repete.
    steps.push({ kind: "notify", label: "Escalar para a equipe", result: "created", reason: `Falha persistente após ${MAX_RETRIES} tentativas; avisada a equipe.`, at: new Date().toISOString() });
    await db.update(automationRuns).set({ retryCount: next, escalated: true, steps, updatedAt: new Date() }).where(eq(automationRuns.id, id));
    await logAudit(audit(user), { action: "automation_run.escalate", targetType: "automation_run", targetId: id, targetLabel: run.contactLabel, detail: `Reprocessamento esgotado (${MAX_RETRIES}); execução escalada para a equipe` });
  } else {
    steps.push({ kind: "message", label: "Reprocessar", result: "waiting", reason: `Reprocessamento agendado (tentativa ${next} de ${MAX_RETRIES}).`, at: new Date().toISOString() });
    await db.update(automationRuns).set({ retryCount: next, steps, updatedAt: new Date() }).where(eq(automationRuns.id, id));
    await logAudit(audit(user), { action: "automation_run.retry", targetType: "automation_run", targetId: id, targetLabel: run.contactLabel, detail: `Reprocessou um passo falho (tentativa ${next} de ${MAX_RETRIES})` });
  }
  revalidate(id);
}

// Tirar um contato da sequência (spec 12.4): encerra a inscrição sem mais passos.
export async function removeFromSequence(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const id = String(formData.get("id") ?? "");
  const run = await loadRun(user, id);
  if (!run) return;
  if (run.status !== "running") return; // só faz sentido para quem está em andamento
  const steps: RunStep[] = [...(run.steps ?? []), { kind: "stop_sequence", label: "Remover da sequência", result: "skipped", reason: `Removido por ${user.name}.`, at: new Date().toISOString() }];
  await db
    .update(automationRuns)
    .set({ status: "skipped", position: null, summary: "Removido da sequência manualmente", steps, updatedAt: new Date() })
    .where(eq(automationRuns.id, id));
  await logAudit(audit(user), { action: "automation_run.remove_contact", targetType: "automation_run", targetId: id, targetLabel: run.contactLabel, detail: `Removeu ${run.contactLabel} da sequência` });
  revalidate(id);
}
