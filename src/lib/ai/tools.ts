import "server-only";
import { randomUUID } from "crypto";
import { and, asc, eq, gt, inArray, isNull } from "drizzle-orm";
import { db } from "@/db";
import {
  users,
  availabilityRules,
  appointments,
  patients,
  clinics,
  tasks,
  pipelines,
  pipelineStages,
  services,
  payments,
} from "@/db/schema";
import { formatBRL } from "@/lib/ai-cost";
import { createProviderCharge } from "@/lib/actions/payments";
import { freeSlots, checkBooking, DEFAULT_DURATION_MIN, VALID_TRANSITIONS, type Slot } from "@/lib/availability";
import { logAudit } from "@/lib/audit";
import { logContactEvent } from "@/lib/contact-events";
import { planAllowsTool } from "@/lib/ai-agents";
import { toolByKey } from "@/lib/ai-agents";
import type { PlanId } from "@/lib/billing";
import type { TenantScope } from "@/lib/guard";
import type { PlannedTool } from "@/lib/ai/agent-plan";

// Executor de ferramentas do agente (spec 11.3). O princípio central: a IA NUNCA
// grava a partir de texto livre. Ela só pode pedir uma destas ferramentas com
// argumentos estruturados; aqui o backend valida concessão (least privilege),
// plano, escopo do inquilino e as regras de negócio, EXECUTA a ação real e
// devolve um resultado confirmado — ou um erro específico (nunca um sucesso
// inventado). Toda chamada de ferramenta é auditada (agente, ferramenta,
// entradas e resultado).

export type ToolContext = {
  companyId: string;
  clinicId: string;
  agentId: string;
  agentName: string;
  agentRole: string;
  grantedTools: string[];
  plan: PlanId;
  patientId: string;
  patientName: string;
  // §1 — teto de desconto do agente (0–100%); 0 = sem desconto autorizado.
  discountCeilingPct: number;
};

export type ToolResult = {
  ok: boolean;
  // Mensagem curta de confirmação para compor a resposta ao paciente.
  confirmation?: string;
  // Erro/limitação específico (exibido ao paciente de forma amigável pelo runtime).
  error?: string;
  // true quando a ferramenta não foi concedida/permitida → o runtime passa a humano.
  blocked?: boolean;
  // true quando a ação ainda não é executável no runtime → o runtime passa a humano.
  deferred?: boolean;
  // Dados estruturados do resultado (ex.: id da consulta criada), para auditoria/teste.
  data?: Record<string, unknown>;
};

const agentActor = (ctx: ToolContext) => ({ id: null, name: `Agente: ${ctx.agentName}`, companyId: ctx.companyId });

// §1 — Teto de desconto por agente. O agente só pode conceder um desconto até o
// teto que o dono configurou (sem programador). Acima do teto, a cobrança é
// BARRADA e o runtime encaminha a um humano — o agente nunca autoriza mais do que
// o permitido. Dentro do teto, devolve o valor já com o desconto aplicado.
function applyDiscountCeiling(
  ctx: ToolContext,
  call: PlannedTool,
  baseCents: number,
): { ok: true; amountCents: number; discountPct: number } | { ok: false; result: ToolResult } {
  const pct = Math.max(0, Math.min(100, Math.round(call.discountPct ?? 0)));
  if (pct === 0) return { ok: true, amountCents: baseCents, discountPct: 0 };
  const ceiling = Math.max(0, Math.min(100, Math.round(ctx.discountCeilingPct ?? 0)));
  if (pct > ceiling) {
    return {
      ok: false,
      result: { ok: false, blocked: true, error: "Esse desconto está acima do que posso autorizar. Vou chamar a equipe para avaliar com você." },
    };
  }
  return { ok: true, amountCents: Math.max(0, Math.round(baseCents * (1 - pct / 100))), discountPct: pct };
}

// Audita uma chamada de ferramenta com entradas e resultado (spec 3.7).
async function auditTool(ctx: ToolContext, key: string, inputs: string, result: string): Promise<void> {
  await logAudit(agentActor(ctx), {
    action: `ai.tool.${key}`,
    targetType: "ai_tool",
    targetId: ctx.agentId,
    targetLabel: ctx.agentName,
    detail: `${toolByKey[key]?.label ?? key} — entrada: ${inputs} · resultado: ${result}`,
  });
}

// Médicos da clínica com disponibilidade configurada (ordem estável por nome).
async function clinicDoctors(ctx: ToolContext): Promise<string[]> {
  const withRules = await db
    .selectDistinct({ doctorId: availabilityRules.doctorId })
    .from(availabilityRules)
    .where(and(eq(availabilityRules.companyId, ctx.companyId), eq(availabilityRules.clinicId, ctx.clinicId)));
  const ids = withRules.map((r) => r.doctorId);
  if (ids.length === 0) return [];
  const docs = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.companyId, ctx.companyId), eq(users.role, "doctor"), eq(users.active, true), inArray(users.id, ids)))
    .orderBy(asc(users.name));
  return docs.map((d) => d.id);
}

// Início do dia (hora local do servidor), alvo + deslocamento (hoje/amanhã).
function targetDate(dayOffset: number): Date {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + dayOffset);
  return d;
}

// Consulta a agenda REAL: reúne horários livres dos médicos da clínica no dia
// alvo (mesmo motor da agenda interna), deduplica por horário e devolve os
// primeiros. Nenhuma reserva é feita.
async function doCheckAvailability(ctx: ToolContext, call: PlannedTool): Promise<ToolResult> {
  const scope: TenantScope = { companyId: ctx.companyId, clinicId: ctx.clinicId };
  const date = targetDate(call.dayOffset ?? 1);
  const doctors = await clinicDoctors(ctx);
  const byLabel = new Map<string, Slot>();
  for (const doctorId of doctors) {
    const slots = await freeSlots(scope, { doctorId, date });
    for (const s of slots) if (!byLabel.has(s.label)) byLabel.set(s.label, s);
  }
  const labels = [...byLabel.keys()].sort().slice(0, 3);
  const dayText = (call.dayOffset ?? 1) === 0 ? "hoje" : (call.dayOffset ?? 1) === 1 ? "amanhã" : "no dia pedido";
  if (labels.length === 0) {
    await auditTool(ctx, "check_availability", `dia=${date.toISOString().slice(0, 10)}`, "sem horários livres");
    return { ok: true, confirmation: `Não encontrei horários livres ${dayText}. Posso verificar outro dia?`, data: { slots: [] } };
  }
  await auditTool(ctx, "check_availability", `dia=${date.toISOString().slice(0, 10)}`, `${labels.length} horário(s): ${labels.join(", ")}`);
  return { ok: true, confirmation: `Tenho estes horários ${dayText}: ${labels.join(", ")}. Qual prefere?`, data: { slots: labels } };
}

const normName = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

// Resolve o serviço que o paciente quer marcar a partir da menção reconhecida
// pela compreensão (Fase 8 §1). Sem menção que case, devolve null (marca sem
// serviço, como antes). Serve para resolver preço e regra de pré-pagamento.
async function resolveService(ctx: ToolContext, hint: string | null | undefined) {
  if (!hint || hint.trim().length < 3) return null;
  const rows = await db
    .select({ id: services.id, name: services.name, priceCents: services.priceCents, insurancePriceCents: services.insurancePriceCents, prepayRule: services.prepayRule, durationMin: services.durationMin })
    .from(services)
    .where(and(eq(services.companyId, ctx.companyId), eq(services.active, true)));
  const h = normName(hint);
  return rows.find((r) => normName(r.name) === h || normName(r.name).includes(h) || h.includes(normName(r.name))) ?? null;
}

// Tipo de pagador do paciente (particular x convênio) e o plano, para precificar.
async function patientPayer(ctx: ToolContext): Promise<{ payerType: "private" | "insurance"; insurancePlanId: string | null }> {
  const rows = await db.select({ payerType: patients.payerType, insurancePlanId: patients.insurancePlanId }).from(patients).where(eq(patients.id, ctx.patientId)).limit(1);
  return { payerType: rows[0]?.payerType ?? "private", insurancePlanId: rows[0]?.insurancePlanId ?? null };
}

// Preço aplicável: convênio usa o preço de convênio quando houver; senão o particular.
function priceForPayer(svc: { priceCents: number; insurancePriceCents: number | null }, payerType: string): number {
  if (payerType === "insurance" && svc.insurancePriceCents != null) return svc.insurancePriceCents;
  return svc.priceCents;
}

// Cria uma consulta REAL respeitando a disponibilidade. Só marca um horário que
// o motor da agenda realmente oferece (prova de que a IA não inventa): procura o
// horário pedido entre os slots livres; se não existir, devolve alternativas.
// §2/§3: quando o serviço exige pré-pagamento, NÃO confirma — cria a consulta
// retida (pending_payment) + cobrança e manda o link; só o webhook confirma.
async function doCreateAppointment(ctx: ToolContext, call: PlannedTool): Promise<ToolResult> {
  const scope: TenantScope = { companyId: ctx.companyId, clinicId: ctx.clinicId };
  const date = targetDate(call.dayOffset ?? 1);
  const hint = call.timeHint;
  const wantLabel = hint ? `${String(hint.hour).padStart(2, "0")}:${String(hint.minute).padStart(2, "0")}` : null;
  if (!wantLabel) {
    return { ok: false, deferred: true, error: "Preciso de um horário específico para marcar." };
  }

  const doctors = await clinicDoctors(ctx);
  let chosen: { doctorId: string; slot: Slot } | null = null;
  const alternatives = new Set<string>();
  for (const doctorId of doctors) {
    const slots = await freeSlots(scope, { doctorId, date });
    for (const s of slots) {
      alternatives.add(s.label);
      if (!chosen && s.label === wantLabel) chosen = { doctorId, slot: s };
    }
  }

  if (!chosen) {
    const alt = [...alternatives].sort().slice(0, 3);
    await auditTool(ctx, "create_appointment", `horário=${wantLabel} dia=${date.toISOString().slice(0, 10)}`, "indisponível — não criado");
    const altText = alt.length ? ` Posso oferecer: ${alt.join(", ")}.` : " Posso verificar outro dia?";
    return { ok: false, error: `O horário ${wantLabel} não está disponível.${altText}` };
  }

  const start = new Date(chosen.slot.iso);
  // Defesa em profundidade: revalida contra o motor antes de gravar.
  const valid = await checkBooking(scope, { doctorId: chosen.doctorId, startsAt: start, durationMin: DEFAULT_DURATION_MIN });
  if (!valid.ok) {
    await auditTool(ctx, "create_appointment", `horário=${wantLabel}`, `recusado: ${valid.reason}`);
    return { ok: false, error: valid.reason };
  }

  const svc = await resolveService(ctx, call.serviceHint);
  const payer = await patientPayer(ctx);
  const prepayRequired = svc?.prepayRule === "required";
  const baseCents = svc ? priceForPayer(svc, payer.payerType) : 0;
  // §1 — aplica o desconto solicitado respeitando o teto do agente. Acima do
  // teto, não cria nada: barra e encaminha a um humano.
  const disc = applyDiscountCeiling(ctx, call, baseCents);
  if (!disc.ok) {
    await auditTool(ctx, "create_appointment", `desconto=${call.discountPct}% teto=${ctx.discountCeilingPct}%`, "desconto acima do teto — não criado, encaminhado");
    return disc.result;
  }
  const amountCents = disc.amountCents;
  const endsAt = new Date(start.getTime() + DEFAULT_DURATION_MIN * 60000);
  const whenText = start.toLocaleString("pt-BR", { weekday: "long", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  const token = randomUUID().replace(/-/g, "");

  // §2/§3 — PRÉ-PAGAMENTO EXIGIDO: não confirma o horário. Cria a consulta
  // RETIDA (pending_payment) e a cobrança (Asaas), reservando o horário durante
  // a retenção, e manda o link. A consulta só vira confirmada pelo WEBHOOK do
  // pagamento (confirmLinkedAppointment) — nunca pelo texto da conversa.
  if (prepayRequired && amountCents > 0 && svc) {
    const [appt] = await db
      .insert(appointments)
      .values({
        companyId: ctx.companyId,
        clinicId: ctx.clinicId,
        patientId: ctx.patientId,
        doctorId: chosen.doctorId,
        serviceId: svc.id,
        startsAt: start,
        endsAt,
        status: "pending_payment",
        bookedOnline: true,
        publicToken: token,
        payerType: payer.payerType,
        insurancePlanId: payer.payerType === "insurance" ? payer.insurancePlanId : null,
        reason: "Agendamento pela assistente virtual (pré-pagamento)",
      })
      .returning({ id: appointments.id });
    const [pay] = await db
      .insert(payments)
      .values({
        companyId: ctx.companyId,
        clinicId: ctx.clinicId,
        patientId: ctx.patientId,
        appointmentId: appt.id,
        description: `${svc.name} (via assistente virtual)`,
        amountCents,
        method: "pix",
        status: "pending",
        sentAt: new Date(),
        sentChannel: "whatsapp",
        sentResult: "Link gerado pela assistente virtual; confirmação do pagamento é feita pelo webhook do provedor.",
      })
      .returning({ id: payments.id });
    const charge = await createProviderCharge({ companyId: ctx.companyId, paymentId: pay.id, method: "pix", amountCents, dueDate: null, description: `${svc.name} (via assistente virtual)`, customerName: ctx.patientName });
    await logContactEvent({
      companyId: ctx.companyId,
      clinicId: ctx.clinicId,
      patientId: ctx.patientId,
      actor: { id: null, name: `Agente: ${ctx.agentName}` },
      kind: "lifecycle",
      detail: `Horário ${whenText} reservado para ${svc.name}, aguardando pagamento antecipado de ${formatBRL(amountCents)}.`,
    });
    await auditTool(ctx, "create_appointment", `paciente=${ctx.patientName} horário=${start.toISOString()} serviço=${svc.name}`, `consulta retida ${appt.id} (pending_payment) aguardando pagamento`);
    await auditTool(ctx, "generate_payment_link", `paciente=${ctx.patientName} valor=${amountCents}`, `cobrança pendente criada ${pay.id}${charge.ok ? ` · link ${charge.invoiceUrl}` : ""}`);
    const linkLine = charge.ok && charge.invoiceUrl ? ` Segue o link para pagar: ${charge.invoiceUrl}` : " Em instantes você recebe o link.";
    return {
      ok: true,
      confirmation: `Para garantir ${whenText} preciso do pagamento antecipado de ${formatBRL(amountCents)} via PIX.${linkLine} Assim que o pagamento for confirmado, sua consulta estará marcada.`,
      data: { appointmentId: appt.id, startsAt: start.toISOString(), status: "pending_payment", held: true, paymentId: pay.id, amountCents, invoiceUrl: charge.ok ? charge.invoiceUrl : null },
    };
  }

  // Sem pré-pagamento exigido: marca direto (confirmada ou a confirmar).
  const clinicRow = await db.select({ onlineAutoConfirm: clinics.onlineAutoConfirm }).from(clinics).where(eq(clinics.id, ctx.clinicId)).limit(1);
  const autoConfirm = clinicRow[0]?.onlineAutoConfirm ?? false;
  const [appt] = await db
    .insert(appointments)
    .values({
      companyId: ctx.companyId,
      clinicId: ctx.clinicId,
      patientId: ctx.patientId,
      doctorId: chosen.doctorId,
      serviceId: svc?.id ?? null,
      startsAt: start,
      endsAt,
      status: autoConfirm ? "confirmed" : "scheduled",
      bookedOnline: true,
      publicToken: token,
      payerType: payer.payerType,
      insurancePlanId: payer.payerType === "insurance" ? payer.insurancePlanId : null,
      reason: "Agendamento pela assistente virtual",
    })
    .returning({ id: appointments.id });

  await logContactEvent({
    companyId: ctx.companyId,
    clinicId: ctx.clinicId,
    patientId: ctx.patientId,
    actor: { id: null, name: `Agente: ${ctx.agentName}` },
    kind: "lifecycle",
    detail: `Consulta marcada pela assistente virtual para ${start.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}${autoConfirm ? " (confirmada)" : " (aguardando confirmação)"}.`,
  });
  await auditTool(ctx, "create_appointment", `paciente=${ctx.patientName} horário=${start.toISOString()}`, `consulta criada ${appt.id} (${autoConfirm ? "confirmada" : "solicitada"})`);

  return {
    ok: true,
    confirmation: autoConfirm
      ? `Pronto! Sua consulta está confirmada para ${whenText}.`
      : `Agendei para ${whenText}. A recepção vai confirmar em seguida.`,
    data: { appointmentId: appt.id, startsAt: start.toISOString(), status: autoConfirm ? "confirmed" : "scheduled" },
  };
}

// Próxima consulta futura do paciente (agendada/confirmada/aguardando pgto).
async function nextUpcomingAppt(ctx: ToolContext) {
  const rows = await db
    .select({ id: appointments.id, status: appointments.status, startsAt: appointments.startsAt, endsAt: appointments.endsAt, doctorId: appointments.doctorId })
    .from(appointments)
    .where(and(
      eq(appointments.companyId, ctx.companyId),
      eq(appointments.patientId, ctx.patientId),
      inArray(appointments.status, ["scheduled", "confirmed", "pending_payment"]),
      gt(appointments.startsAt, new Date()),
    ))
    .orderBy(asc(appointments.startsAt))
    .limit(1);
  return rows[0] ?? null;
}

function slotStart(dayOffset: number, hint: { hour: number; minute: number }): Date {
  const d = targetDate(dayOffset);
  return new Date(d.getTime() + (hint.hour * 60 + hint.minute) * 60000);
}

// Remarca a próxima consulta futura do paciente para um novo horário, validando
// a disponibilidade pelo mesmo motor da agenda (excluindo a própria consulta).
async function doReschedule(ctx: ToolContext, call: PlannedTool): Promise<ToolResult> {
  const appt = await nextUpcomingAppt(ctx);
  if (!appt) {
    await auditTool(ctx, "reschedule_appointment", `paciente=${ctx.patientName}`, "sem consulta futura");
    return { ok: false, error: "Não encontrei uma consulta futura para remarcar. Posso te ajudar a marcar uma nova, se quiser." };
  }
  if (!appt.doctorId) return { ok: false, deferred: true, error: "Preciso da equipe para remarcar esta consulta." };
  if (!call.timeHint) return { ok: false, error: "Para qual dia e horário você quer remarcar?" };

  const scope: TenantScope = { companyId: ctx.companyId, clinicId: ctx.clinicId };
  const start = slotStart(call.dayOffset ?? 1, call.timeHint);
  const duration = appt.endsAt ? Math.round((appt.endsAt.getTime() - appt.startsAt.getTime()) / 60000) : DEFAULT_DURATION_MIN;
  const valid = await checkBooking(scope, { doctorId: appt.doctorId, startsAt: start, durationMin: duration, excludeApptId: appt.id });
  if (!valid.ok) {
    const slots = await freeSlots(scope, { doctorId: appt.doctorId, date: targetDate(call.dayOffset ?? 1) });
    const alt = slots.map((s) => s.label).slice(0, 3);
    await auditTool(ctx, "reschedule_appointment", `consulta=${appt.id} novo=${start.toISOString()}`, `recusado: ${valid.reason}`);
    return { ok: false, error: `Não consigo remarcar para esse horário: ${valid.reason}${alt.length ? ` Posso oferecer: ${alt.join(", ")}.` : ""}` };
  }

  await db.update(appointments).set({ startsAt: start, endsAt: new Date(start.getTime() + duration * 60000) }).where(eq(appointments.id, appt.id));
  await logContactEvent({
    companyId: ctx.companyId,
    clinicId: ctx.clinicId,
    patientId: ctx.patientId,
    actor: { id: null, name: `Agente: ${ctx.agentName}` },
    kind: "lifecycle",
    detail: `Consulta remarcada pela assistente virtual para ${start.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}.`,
  });
  await auditTool(ctx, "reschedule_appointment", `consulta=${appt.id} novo=${start.toISOString()}`, "consulta remarcada");
  const whenText = start.toLocaleString("pt-BR", { weekday: "long", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  return { ok: true, confirmation: `Pronto, remarquei sua consulta para ${whenText}.`, data: { appointmentId: appt.id, startsAt: start.toISOString() } };
}

// Cancela a próxima consulta futura do paciente, respeitando as transições
// válidas de status (mesma regra da agenda interna).
async function doCancel(ctx: ToolContext): Promise<ToolResult> {
  const appt = await nextUpcomingAppt(ctx);
  if (!appt) {
    await auditTool(ctx, "cancel_appointment", `paciente=${ctx.patientName}`, "sem consulta futura");
    return { ok: false, error: "Não encontrei uma consulta futura para cancelar." };
  }
  const allowed = VALID_TRANSITIONS[appt.status as keyof typeof VALID_TRANSITIONS]?.includes("canceled");
  if (!allowed) {
    await auditTool(ctx, "cancel_appointment", `consulta=${appt.id} status=${appt.status}`, "transição inválida — encaminhado");
    return { ok: false, deferred: true, error: "Essa consulta não pode ser cancelada por aqui; vou passar para a equipe." };
  }
  await db.update(appointments).set({ status: "canceled", canceledReason: "Cancelado pela assistente virtual (a pedido do paciente)" }).where(eq(appointments.id, appt.id));
  await logContactEvent({
    companyId: ctx.companyId,
    clinicId: ctx.clinicId,
    patientId: ctx.patientId,
    actor: { id: null, name: `Agente: ${ctx.agentName}` },
    kind: "lifecycle",
    detail: "Consulta cancelada pela assistente virtual (a pedido do paciente).",
  });
  await auditTool(ctx, "cancel_appointment", `consulta=${appt.id}`, "consulta cancelada");
  return { ok: true, confirmation: "Pronto, cancelei sua consulta. Se quiser, posso ajudar a marcar outra.", data: { appointmentId: appt.id, status: "canceled" } };
}

// Etapas do funil padrão da empresa, em ordem, ignorando arquivadas.
async function defaultStages(ctx: ToolContext): Promise<{ key: string; label: string }[]> {
  const pipeRows = await db
    .select({ id: pipelines.id })
    .from(pipelines)
    .where(and(eq(pipelines.companyId, ctx.companyId), eq(pipelines.isDefault, true)))
    .limit(1);
  if (!pipeRows[0]) return [];
  const stages = await db
    .select({ key: pipelineStages.key, label: pipelineStages.label })
    .from(pipelineStages)
    .where(and(eq(pipelineStages.pipelineId, pipeRows[0].id), isNull(pipelineStages.archivedAt)))
    .orderBy(asc(pipelineStages.sortOrder));
  return stages;
}

// Move o contato para a PRÓXIMA etapa do funil (ou para uma etapa alvo válida).
// Valida que a etapa existe no funil da empresa; audita e registra no contato.
async function doMoveStage(ctx: ToolContext, targetKey?: string): Promise<ToolResult> {
  const stages = await defaultStages(ctx);
  if (stages.length === 0) return { ok: false, deferred: true, error: "Funil não configurado." };
  const patRows = await db.select({ stage: patients.stage }).from(patients).where(eq(patients.id, ctx.patientId)).limit(1);
  const current = patRows[0]?.stage ?? "lead";
  const idx = stages.findIndex((s) => s.key === current);
  let target = targetKey ? stages.find((s) => s.key === targetKey) : stages[idx + 1];
  if (!target && !targetKey && idx === -1) target = stages[1] ?? stages[0]; // etapa desconhecida → avança do início
  if (!target) {
    await auditTool(ctx, "move_stage", `de=${current}`, "sem etapa seguinte");
    return { ok: true, confirmation: "", data: { stage: current, moved: false } };
  }
  await db.update(patients).set({ stage: target.key }).where(eq(patients.id, ctx.patientId));
  await logContactEvent({
    companyId: ctx.companyId,
    clinicId: ctx.clinicId,
    patientId: ctx.patientId,
    actor: { id: null, name: `Agente: ${ctx.agentName}` },
    kind: "stage_change",
    detail: `Etapa movida pela assistente virtual: "${current}" → "${target.label}".`,
  });
  await auditTool(ctx, "move_stage", `de=${current}`, `para=${target.key}`);
  return { ok: true, confirmation: "", data: { stage: target.key, moved: true } };
}

// Registra a qualificação do lead (necessidade/urgência a partir da conversa)
// como evento no contato e nota do cadastro. Não move etapa aqui (isso é move_stage).
async function doQualifyLead(ctx: ToolContext, message: string): Promise<ToolResult> {
  const note = message.trim().slice(0, 240) || "Interesse registrado pela assistente virtual.";
  await logContactEvent({
    companyId: ctx.companyId,
    clinicId: ctx.clinicId,
    patientId: ctx.patientId,
    actor: { id: null, name: `Agente: ${ctx.agentName}` },
    kind: "note",
    detail: `Qualificação (assistente virtual): ${note}`,
  });
  await auditTool(ctx, "qualify_lead", `paciente=${ctx.patientName}`, `qualificação registrada: ${note.slice(0, 60)}`);
  return { ok: true, confirmation: "Anotei o que você precisa e já direciono para o melhor atendimento.", data: { note } };
}

// Prazo (em dias) sugerido pela mensagem: "em/daqui a N dias", "amanhã",
// "semana que vem". Sem pista → null (tarefa sem prazo).
function parseDueDays(msg: string): number | null {
  const m = /(?:em|daqui a)\s+(\d{1,3})\s*dias?/.exec(msg);
  if (m) return Math.min(365, Number(m[1]));
  if (/semana que vem|pr[oó]xima semana/.test(msg)) return 7;
  if (/depois de amanh[ãa]/.test(msg)) return 2;
  if (/amanh[ãa]/.test(msg)) return 1;
  return null;
}

// Abre uma tarefa/lembrete/follow-up REAL para a equipe humana (fila; sem
// responsável fixo). Vinculada ao contato. Palavras de lembrete/retorno marcam
// o tipo "follow_up"; um prazo na mensagem define o vencimento.
async function doCreateTask(ctx: ToolContext, message: string): Promise<ToolResult> {
  const msg = message.toLowerCase();
  const isFollowUp = /lembr|retorno|acompanh|follow/.test(msg);
  const dueDays = parseDueDays(msg);
  const dueAt = dueDays != null ? new Date(Date.now() + dueDays * 86400000) : null;
  const title = (isFollowUp ? `Retorno/acompanhamento — ${ctx.patientName}` : `Acompanhar ${ctx.patientName}`).slice(0, 160);
  const [t] = await db
    .insert(tasks)
    .values({
      companyId: ctx.companyId,
      clinicId: ctx.clinicId,
      title,
      description: message.trim().slice(0, 500) || null,
      status: "todo",
      type: isFollowUp ? "follow_up" : "internal",
      source: "system",
      sourceLabel: `Assistente virtual: ${ctx.agentName}`,
      dueAt,
      linkContactId: ctx.patientId,
    })
    .returning({ id: tasks.id });
  await auditTool(ctx, "create_task", `contato=${ctx.patientName} prazo=${dueDays ?? "sem"}`, `tarefa criada ${t.id} (${isFollowUp ? "follow_up" : "internal"})`);
  const whenText = dueAt ? ` para ${dueAt.toLocaleDateString("pt-BR")}` : "";
  return { ok: true, confirmation: `Registrei um acompanhamento com a nossa equipe${whenText}.`, data: { taskId: t.id, dueAt: dueAt?.toISOString() ?? null, type: isFollowUp ? "follow_up" : "internal" } };
}

// Gera uma cobrança (link de pagamento) para o paciente (spec 11.3 §3.6). A IA
// NUNCA inventa valor: usa o preço do serviço da próxima consulta do paciente.
// Sem valor determinável → não cria cobrança, passa para humano. Cria uma
// cobrança PENDENTE (PIX); o envio real do link e a confirmação por webhook são
// da Fase 4 (Asaas) — aqui a cobrança já fica rastreável no financeiro.
async function doGeneratePaymentLink(ctx: ToolContext, call: PlannedTool): Promise<ToolResult> {
  const appt = await nextUpcomingAppt(ctx);
  let amountCents = 0;
  let appointmentId: string | null = null;
  if (appt) {
    appointmentId = appt.id;
    const svc = await db
      .select({ price: services.priceCents, insurancePrice: services.insurancePriceCents })
      .from(appointments)
      .innerJoin(services, eq(appointments.serviceId, services.id))
      .where(eq(appointments.id, appt.id))
      .limit(1);
    if (svc[0]) {
      // §2 valor correto: convênio usa o preço de convênio quando houver.
      const payer = await patientPayer(ctx);
      amountCents = payer.payerType === "insurance" && svc[0].insurancePrice != null ? svc[0].insurancePrice : svc[0].price;
    }
  }
  // §1 — desconto respeitando o teto do agente (acima do teto: barra e encaminha).
  if (amountCents > 0) {
    const disc = applyDiscountCeiling(ctx, call, amountCents);
    if (!disc.ok) {
      await auditTool(ctx, "generate_payment_link", `desconto=${call.discountPct}% teto=${ctx.discountCeilingPct}%`, "desconto acima do teto — encaminhado");
      return disc.result;
    }
    amountCents = disc.amountCents;
  }
  if (amountCents <= 0) {
    await auditTool(ctx, "generate_payment_link", `paciente=${ctx.patientName}`, "sem valor confirmado — encaminhado");
    return { ok: false, deferred: true, error: "Para não passar um valor errado, vou pedir para a equipe confirmar o pagamento com você." };
  }
  const [p] = await db
    .insert(payments)
    .values({
      companyId: ctx.companyId,
      clinicId: ctx.clinicId,
      patientId: ctx.patientId,
      appointmentId,
      description: "Cobrança da consulta (via assistente virtual)",
      amountCents,
      method: "pix",
      status: "pending",
      sentAt: new Date(),
      sentChannel: "whatsapp",
      sentResult: "Link gerado pela assistente virtual; confirmação de pagamento é feita pelo webhook do provedor.",
    })
    .returning({ id: payments.id });
  // §7.1: o agente gera o link pela MESMA camada de ação (createProviderCharge),
  // confirmado no backend e auditado. O link real (quando a conta Asaas está
  // conectada) vai na mensagem ao paciente. A cobrança nasce e segue PENDENTE —
  // §7.2: o agente nunca marca como paga; só o webhook do Asaas confirma.
  const charge = await createProviderCharge({
    companyId: ctx.companyId,
    paymentId: p.id,
    method: "pix",
    amountCents,
    dueDate: null,
    description: "Cobrança da consulta (via assistente virtual)",
    customerName: ctx.patientName,
  });
  await auditTool(ctx, "generate_payment_link", `paciente=${ctx.patientName} valor=${amountCents}`, `cobrança pendente criada ${p.id}${charge.ok ? ` · link ${charge.invoiceUrl}` : ""}`);
  const linkLine = charge.ok && charge.invoiceUrl ? ` Segue o link para pagar: ${charge.invoiceUrl}` : " Em instantes você recebe o link.";
  return { ok: true, confirmation: `Preparei a cobrança de ${formatBRL(amountCents)} via PIX para garantir o seu horário.${linkLine}`, data: { paymentId: p.id, amountCents, status: "pending", invoiceUrl: charge.ok ? charge.invoiceUrl : null } };
}

// Sinaliza a passagem para humano. A transferência de fato para o inbox (atribuir
// a conversa, carregar o contexto) é feita pelo runtime; aqui só auditamos.
async function doHandoff(ctx: ToolContext, reason: string): Promise<ToolResult> {
  await auditTool(ctx, "handoff_human", `motivo=${reason.slice(0, 80)}`, "transferência solicitada");
  return { ok: true, confirmation: "Vou te passar para a nossa equipe para continuar o atendimento.", data: { handoff: true } };
}

// Despacha uma ferramenta pedida pelo planejador. Valida concessão e plano antes
// de qualquer execução; audita bloqueios. Ferramentas ainda não executáveis no
// runtime devolvem `deferred` (o runtime passa a conversa para um humano).
export async function executeAgentTool(ctx: ToolContext, call: PlannedTool, message: string): Promise<ToolResult> {
  const key = call.key;

  // Least privilege: a IA não pode usar uma ferramenta que não lhe foi concedida.
  if (!ctx.grantedTools.includes(key)) {
    await auditTool(ctx, "blocked", `ferramenta=${key}`, "não concedida ao agente");
    return { ok: false, blocked: true, error: "Ação não permitida para esta assistente." };
  }
  // Gating por plano.
  if (!planAllowsTool(ctx.plan, key)) {
    await auditTool(ctx, "blocked", `ferramenta=${key}`, "bloqueada pelo plano");
    return { ok: false, blocked: true, error: "Ação indisponível no plano atual." };
  }

  switch (key) {
    case "check_availability":
      return doCheckAvailability(ctx, call);
    case "create_appointment":
      return doCreateAppointment(ctx, call);
    case "reschedule_appointment":
      return doReschedule(ctx, call);
    case "cancel_appointment":
      return doCancel(ctx);
    case "qualify_lead":
      return doQualifyLead(ctx, message);
    case "move_stage":
      return doMoveStage(ctx);
    case "generate_payment_link":
      return doGeneratePaymentLink(ctx, call);
    case "create_task":
      return doCreateTask(ctx, message);
    case "handoff_human":
      return doHandoff(ctx, message);
    default:
      // reschedule/cancel/pagamento/estorno/move_stage: chegam em incrementos
      // seguintes. Nunca devolvemos sucesso inventado — passamos a humano.
      await auditTool(ctx, key, "n/d", "ação ainda não executável no runtime");
      return { ok: false, deferred: true, error: "Ainda não consigo concluir isso sozinha; vou passar para a equipe." };
  }
}
