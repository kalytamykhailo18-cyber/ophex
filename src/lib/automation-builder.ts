// §12.2 Construtor de automação — helpers puros (sem efeito de servidor).
// Catálogos de gatilho/condição/passo, validação (plano, saída, laço de
// reinscrição) e o motor de teste em dry-run (mostra o que CADA passo faria,
// sem executar). Nada aqui lê banco.
import type { AutomationStep, AutomationCondition, AutomationTrigger, AutomationSnapshot } from "@/db/schema";
import type { PlanId } from "@/lib/billing";
import { STEP_KINDS } from "@/lib/automations";

const PLAN_RANK: Record<PlanId, number> = { essencial: 0, profissional: 1, premium: 2 };

export const TRIGGER_CATALOG: { key: AutomationTrigger; label: string; contextNote: string }[] = [
  { key: "appointment_reminder", label: "Hora do lembrete da consulta", contextNote: "Usa a consulta, o horário e o profissional." },
  { key: "post_visit_followup", label: "Após a consulta", contextNote: "Usa a consulta recém-atendida e o paciente." },
  { key: "birthday", label: "Aniversário do contato", contextNote: "Usa a data de nascimento do contato." },
  { key: "lead_reactivation", label: "Lead parado", contextNote: "Usa a última interação e a etapa do funil." },
  { key: "no_show_recovery", label: "Falta na consulta", contextNote: "Usa a consulta marcada como falta." },
  { key: "payment_overdue", label: "Cobrança vencida", contextNote: "Usa a cobrança vencida e o contato. Ex.: lembrete de pagamento." },
  { key: "payment_paid", label: "Pagamento confirmado", contextNote: "Usa o pagamento confirmado pelo webhook. Ex.: confirmar e agradecer." },
  { key: "new_lead", label: "Novo lead", contextNote: "Usa o contato recém-criado como lead. Ex.: boas-vindas e qualificação." },
  { key: "stage_change", label: "Mudança de etapa", contextNote: "Usa a mudança de etapa no funil. Ex.: acionar ao chegar em uma etapa." },
];
export const triggerCatalogLabel = (t: string) => TRIGGER_CATALOG.find((x) => x.key === t)?.label ?? t;

// Campos de condição, em linguagem de clínica. Operadores simples (é / não é).
export const CONDITION_FIELDS: { key: string; label: string; values?: string[] }[] = [
  { key: "stage", label: "Etapa no funil" },
  { key: "tag", label: "Etiqueta" },
  { key: "source", label: "Origem do contato" },
  { key: "service", label: "Serviço" },
  { key: "insurance", label: "Pagamento", values: ["Particular", "Convênio"] },
  { key: "consent", label: "Consentimento", values: ["Autorizado", "Não autorizado"] },
];
export const CONDITION_OPS = [
  { key: "is", label: "é" },
  { key: "is_not", label: "não é" },
];
const fieldLabel = (k: string) => CONDITION_FIELDS.find((f) => f.key === k)?.label ?? k;
const opLabel = (k: string) => CONDITION_OPS.find((o) => o.key === k)?.label ?? k;
export function conditionReadout(field: string, op: string, value: string): string {
  return `${fieldLabel(field)} ${opLabel(op)} ${value}`;
}

// Passos que o usuário pode adicionar, com configuração padrão + risco/plano.
export const ADDABLE_STEPS: { kind: AutomationStep["kind"]; label: string; defaultDetail: string; needsDelay?: boolean; minPlan?: PlanId }[] = [
  { kind: "message", label: "Enviar mensagem", defaultDetail: "Escreva a mensagem" },
  { kind: "wait", label: "Esperar", defaultDetail: "", needsDelay: true },
  { kind: "task", label: "Criar tarefa", defaultDetail: "Descreva a tarefa" },
  { kind: "notify", label: "Avisar a equipe", defaultDetail: "O que avisar" },
  { kind: "move_stage", label: "Mover etapa no funil", defaultDetail: "Para qual etapa" },
  { kind: "tag", label: "Adicionar/remover etiqueta", defaultDetail: "Qual etiqueta" },
  { kind: "payment_link", label: "Enviar link de pagamento", defaultDetail: "Qual cobrança", minPlan: "profissional" },
  { kind: "stop_sequence", label: "Encerrar a sequência", defaultDetail: "" },
];
export const addableByKind = Object.fromEntries(ADDABLE_STEPS.map((s) => [s.kind, s]));

export function stepMinPlan(step: AutomationStep): PlanId | null {
  return (step.minPlan as PlanId) ?? addableByKind[step.kind]?.minPlan ?? null;
}
export function planAllowsStep(plan: PlanId, step: AutomationStep): boolean {
  const min = stepMinPlan(step);
  return !min || PLAN_RANK[plan] >= PLAN_RANK[min];
}

const PATIENT_FACING: AutomationStep["kind"][] = ["message", "payment_link"];
export const isPatientFacing = (s: AutomationStep) => PATIENT_FACING.includes(s.kind);

export const EXIT_OPTIONS = [
  { key: "booked", label: "quando agendar" },
  { key: "paid", label: "quando pagar" },
  { key: "replied", label: "quando responder" },
  { key: "canceled", label: "quando cancelar" },
  { key: "opted_out", label: "quando pedir para sair" },
];

export type ValidationIssue = { code: string; message: string };

// Validação que BLOQUEIA a ativação (spec 12.2 — segurança por construção).
export function validateAutomation(
  a: { actions: AutomationStep[]; exitOn: string[]; reEnroll: string },
  plan: PlanId,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const real = a.actions.filter((s) => s.kind !== "wait");
  if (real.length === 0) issues.push({ code: "no_actions", message: "Adicione pelo menos uma ação além de esperar." });

  for (const s of a.actions) {
    if (!planAllowsStep(plan, s)) {
      issues.push({ code: "step_plan", message: `O passo "${STEP_KINDS[s.kind]?.label ?? s.kind}" exige um plano superior. Remova o passo ou suba de plano.` });
    }
  }

  const hasPatientStep = a.actions.some(isPatientFacing);
  if (hasPatientStep && (!a.exitOn || a.exitOn.length === 0)) {
    issues.push({ code: "no_exit", message: "Defina quando o contato sai do fluxo (ex.: quando agendar, pagar ou responder) para ninguém receber mensagens sem motivo." });
  }
  // Prevenção de laço: reinscrição "reiniciar" sem condição de saída pode
  // reenviar mensagens sem fim.
  if (a.reEnroll === "restart" && (!a.exitOn || a.exitOn.length === 0)) {
    issues.push({ code: "reenroll_loop", message: "Com reinscrição definida como reiniciar e sem condição de saída, o mesmo contato pode ser reinscrito e receber mensagens repetidas sem fim." });
  }
  return issues;
}

// --- Teste em dry-run -------------------------------------------------------
export const SCENARIOS: { key: string; label: string }[] = [
  { key: "normal", label: "Fluxo normal" },
  { key: "rebooked", label: "O motivo foi resolvido (ex.: já reagendou/pagou)" },
  { key: "opted_out", label: "O contato pediu para sair" },
  { key: "quiet_hours", label: "Dentro do horário de silêncio" },
  { key: "window_closed", label: "Fora da janela de 24h do WhatsApp" },
];

export type StepResult = { label: string; status: "run" | "skipped" | "held" | "blocked" | "exit"; note: string };
export type DryRunResult = { scenario: string; steps: StepResult[]; summary: string };

export function simulateAutomationRun(
  a: { actions: AutomationStep[]; exitOn: string[]; quietHours: boolean },
  scenario: string,
  plan: PlanId,
): DryRunResult {
  const steps: StepResult[] = [];
  const canExit = (a.exitOn?.length ?? 0) > 0;
  let ended = false;

  for (const s of a.actions) {
    const label = s.kind === "wait" && s.delayHours != null
      ? s.delayHours % 24 === 0 ? `Esperar ${s.delayHours / 24} dia(s)` : `Esperar ${s.delayHours}h`
      : (STEP_KINDS[s.kind]?.label ?? s.kind) + (s.detail ? `: ${s.detail}` : "");

    if (ended) {
      steps.push({ label, status: "skipped", note: "Fluxo já encerrado para este contato." });
      continue;
    }

    const patient = isPatientFacing(s);

    // Opt-out encerra o FLUXO INTEIRO, não só as mensagens. No motor
    // (sequences.ts) o opt-out é uma condição de saída LGPD avaliada por exitMet
    // ANTES de cada passo e independentemente do exitOn configurado: um contato
    // que pediu para sair tem a inscrição encerrada e nenhum passo roda — nem os
    // internos (criar tarefa, mover etapa, avisar equipe). Antes o simulador
    // mostrava só os passos ao paciente como "pulados" e os internos como
    // "rodariam", dizendo errado que o CRM continuaria processando quem saiu.
    if (scenario === "opted_out") {
      steps.push({ label, status: "exit", note: "Sai do fluxo: o contato pediu para sair (opt-out encerra o fluxo inteiro — LGPD)." });
      ended = true;
      continue;
    }

    // Saída pelo motivo resolvido: para no primeiro passo ao paciente.
    if (scenario === "rebooked" && patient && canExit) {
      steps.push({ label, status: "exit", note: "Sai do fluxo: o motivo já foi resolvido (condição de saída atingida)." });
      ended = true;
      continue;
    }

    // Plano bloqueia o passo (dinheiro).
    if (!planAllowsStep(plan, s)) {
      steps.push({ label, status: "blocked", note: "Bloqueada: o plano atual não inclui este passo." });
      continue;
    }

    if (patient) {
      if (scenario === "quiet_hours" && a.quietHours) {
        steps.push({ label, status: "held", note: "Seguraria até o fim do horário de silêncio (não descarta)." });
        continue;
      }
      if (scenario === "window_closed" && s.kind === "message") {
        steps.push({ label, status: "held", note: "Fora da janela de 24h: usaria um modelo aprovado ou pausaria e avisaria a clínica." });
        continue;
      }
    }

    steps.push({ label, status: "run", note: patient ? "Enviaria normalmente." : "Executaria normalmente." });
  }

  const summary = ended
    ? scenario === "opted_out"
      ? "O contato pediu para sair: o fluxo inteiro é encerrado — nenhum passo roda, nem os internos (LGPD)."
      : "Neste cenário o contato sairia do fluxo no meio, como esperado."
    : "Nenhuma execução real aconteceu. Este é apenas o que o fluxo faria.";
  return { scenario, steps, summary };
}

export function snapshotOf(a: AutomationSnapshot): AutomationSnapshot {
  return {
    trigger: a.trigger,
    description: a.description,
    conditions: a.conditions,
    actions: a.actions,
    exitOn: a.exitOn,
    frequencyCapHours: a.frequencyCapHours,
    quietHours: a.quietHours,
    reEnroll: a.reEnroll,
  };
}
