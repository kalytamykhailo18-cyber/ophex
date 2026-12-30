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

  // Seção crítica sob trava de linha (SELECT ... FOR UPDATE): relê status/failCode/
  // retryCount/escalated/steps e só então muta, tudo na mesma transação. Antes era
  // read-modify-write em JS sobre o array JSON steps e sobre retryCount a partir de
  // uma leitura de FORA da transação: dois reprocessamentos simultâneos (ou um retry
  // concorrente com o motor) liam o mesmo steps/contador, ambos davam push e o último
  // write vencia — um passo somia do histórico e o retryCount podia ficar defasado
  // (os dois computavam o mesmo "next"). Sob a trava, o 2o relê o estado já avançado.
  const outcome = await db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ status: automationRuns.status, failCode: automationRuns.failCode, retryCount: automationRuns.retryCount, escalated: automationRuns.escalated, steps: automationRuns.steps })
      .from(automationRuns)
      .where(eq(automationRuns.id, id))
      .for("update");
    if (!locked || !canRetryRun(locked)) return { kind: "noop" as const, next: 0 };
    const next = locked.retryCount + 1;
    const steps = [...(locked.steps ?? [])];
    if (next >= MAX_RETRIES) {
      steps.push({ kind: "notify", label: "Escalar para a equipe", result: "created", reason: `Falha persistente após ${MAX_RETRIES} tentativas; avisada a equipe.`, at: new Date().toISOString() });
      await tx.update(automationRuns).set({ retryCount: next, escalated: true, steps, updatedAt: new Date() }).where(eq(automationRuns.id, id));
      return { kind: "escalated" as const, next };
    }
    steps.push({ kind: "message", label: "Reprocessar", result: "waiting", reason: `Reprocessamento agendado (tentativa ${next} de ${MAX_RETRIES}).`, at: new Date().toISOString() });
    await tx.update(automationRuns).set({ retryCount: next, steps, updatedAt: new Date() }).where(eq(automationRuns.id, id));
    return { kind: "retried" as const, next };
  });
  if (outcome.kind === "noop") return; // estado mudou sob a trava: não audita
  if (outcome.kind === "escalated") {
    await logAudit(audit(user), { action: "automation_run.escalate", targetType: "automation_run", targetId: id, targetLabel: run.contactLabel, detail: `Reprocessamento esgotado (${MAX_RETRIES}); execução escalada para a equipe` });
  } else {
    await logAudit(audit(user), { action: "automation_run.retry", targetType: "automation_run", targetId: id, targetLabel: run.contactLabel, detail: `Reprocessou um passo falho (tentativa ${outcome.next} de ${MAX_RETRIES})` });
  }
  revalidate(id);
}

// Tirar um contato da sequência (spec 12.4): encerra a inscrição sem mais passos.
export type RemoveFromSequenceResult = { ok: true } | { ok: false; error: string };

export async function removeFromSequence(formData: FormData): Promise<RemoveFromSequenceResult> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const id = String(formData.get("id") ?? "");
  const run = await loadRun(user, id);
  // Sem falso sucesso (§52-56): o botão é ciente-de-resultado. Antes era void — o
  // motor roda por tick de cron e pode avançar o run a um estado terminal
  // (concluído/saiu) entre carregar a página e confirmar; o retorno silencioso
  // deixava o botão afirmar "Contato removido da sequência." embora o contato
  // tivesse na verdade CONCLUÍDO a sequência sozinho (estado ≠ do aviso).
  if (!run) return { ok: false, error: "Execução não encontrada. Atualizamos a tela." };
  if (run.status !== "running") return { ok: false, error: "Esta execução não está mais em andamento (o contato concluiu ou saiu da sequência). Atualizamos a tela." }; // pré-check rápido fora da trava
  // Seção crítica sob trava de linha (SELECT ... FOR UPDATE), igual ao retryRunStep:
  // relê status E o array JSON steps DENTRO da transação e só então muta. Antes o
  // steps vinha de uma leitura de FORA da transação (loadRun) e o UPDATE só
  // condicionava o status; o motor roda por tick de cron e avança os runs "running"
  // passo a passo — se ele anexasse um passo mantendo o run AINDA "running" entre o
  // load e esta escrita, o UPDATE sobrescrevia o steps com o array velho + o passo de
  // remoção, sumindo com o passo recém-gravado do motor (o mesmo lost-update do array
  // JSON que o retryRunStep já fecha). Sob a trava, o 2o lê o steps já avançado; e a
  // re-checagem de status ainda impede sobrescrever um estado terminal do motor.
  const won = await db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ status: automationRuns.status, steps: automationRuns.steps })
      .from(automationRuns)
      .where(eq(automationRuns.id, id))
      .for("update");
    if (!locked || locked.status !== "running") return false;
    const steps: RunStep[] = [...(locked.steps ?? []), { kind: "stop_sequence", label: "Remover da sequência", result: "skipped", reason: `Removido por ${user.name}.`, at: new Date().toISOString() }];
    await tx
      .update(automationRuns)
      .set({ status: "skipped", position: null, summary: "Removido da sequência manualmente", steps, updatedAt: new Date() })
      .where(eq(automationRuns.id, id));
    return true;
  });
  if (!won) return { ok: false, error: "A execução mudou de estado antes da remoção (o contato concluiu ou saiu da sequência em paralelo). Atualizamos a tela." };
  await logAudit(audit(user), { action: "automation_run.remove_contact", targetType: "automation_run", targetId: id, targetLabel: run.contactLabel, detail: `Removeu ${run.contactLabel} da sequência` });
  revalidate(id);
  return { ok: true };
}
