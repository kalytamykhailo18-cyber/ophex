// Faturamento da plataforma (spec 15.3) — regras puras. A receita que a
// plataforma cobra das clínicas via Stripe: MRR, churn, estados de fatura e a
// escada de cobrança (dunning) de um pagamento que falha até a suspensão. Sem
// acesso a banco ou sessão. O Stripe real é da Fase 4; aqui o modelo é simulado
// e auditado, com a mesma forma que a integração vai assumir.

// Valor líquido mensal de uma assinatura (preço menos desconto/crédito aplicado).
export function netCents(priceCents: number, discountCents: number): number {
  return Math.max(0, (priceCents || 0) - (discountCents || 0));
}

// Só assinaturas pagantes (ativas) entram no MRR. Teste e cancelada não contam.
export function isPaying(status: string): boolean {
  return status === "active" || status === "past_due";
}

export type BillingTotals = {
  mrrCents: number;
  active: number;
  trialing: number;
  pastDue: number;
  suspended: number;
  canceled: number;
  total: number;
  churnRate: number; // 0..1, canceladas sobre o total
  outstandingCents: number; // faturas em aberto + falhas
};

// --- Faturas ----------------------------------------------------------------

export const INVOICE_LABEL: Record<string, string> = {
  open: "Em aberto",
  paid: "Paga",
  failed: "Falhou",
  void: "Cancelada",
};
export const INVOICE_BADGE: Record<string, string> = {
  open: "badge-warn",
  paid: "badge-success",
  failed: "badge-danger",
  void: "badge-muted",
};

// --- Dunning (cobrança de atraso) -------------------------------------------
// Sequência que um pagamento falho percorre antes da suspensão. Cada passo é um
// aviso ao dono; esgotada a escada, a conta é suspensa (liga com o caso de login
// de inquilino suspenso, spec 2.1).
export type DunningStep = { stage: number; label: string; detail: string };

export const DUNNING_STEPS: DunningStep[] = [
  { stage: 1, label: "1º aviso de atraso", detail: "Primeiro lembrete de pagamento ao dono da clínica." },
  { stage: 2, label: "2º aviso de atraso", detail: "Segundo lembrete; o acesso segue normal." },
  { stage: 3, label: "Último aviso", detail: "Aviso final antes da suspensão." },
];

// Depois deste estágio, o próximo passo suspende a conta.
export const SUSPEND_AFTER_STAGE = DUNNING_STEPS.length; // 3

export function dunningLabel(stage: number): string {
  if (stage <= 0) return "Em dia";
  const step = DUNNING_STEPS.find((s) => s.stage === stage);
  return step ? step.label : "Suspensão por inadimplência";
}

// Próximo estágio ao processar mais uma falha de pagamento.
export function nextDunningStage(stage: number): number {
  return Math.max(1, (stage || 0) + 1);
}

// O próximo passo a partir deste estágio deve suspender a conta?
export function dunningShouldSuspend(stage: number): boolean {
  return stage >= SUSPEND_AFTER_STAGE;
}

export const CREDIT_MAX_CENTS = 1_000_00; // teto de bom senso por aplicação

export function clampCredit(raw: number): number {
  if (!Number.isFinite(raw)) return 0;
  return Math.max(0, Math.min(CREDIT_MAX_CENTS, Math.trunc(raw)));
}
