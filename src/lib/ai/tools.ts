import "server-only";
import { randomUUID } from "crypto";
import { and, asc, desc, eq, gt, inArray, isNull } from "drizzle-orm";
import { db } from "@/db";
import { saoPauloWallNow, saoPauloCalendarDateUtc } from "@/lib/tz";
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
  serviceProfessionals,
  payments,
} from "@/db/schema";
import { formatBRL } from "@/lib/ai-cost";
import { createProviderCharge, cancelOpenChargesForAppointment } from "@/lib/actions/payments";
import { reopenWaitlistForCanceledAppointment } from "@/lib/waitlist";
import { clearPendingAppointmentReminders } from "@/lib/reminders-server";
import { syncAppointmentToCalendar, removeAppointmentFromCalendar } from "@/lib/calendar/sync";
import { enqueueCapiEvent } from "@/lib/marketing/capi";
import { freeSlots, checkBooking, withDoctorBookingLock, DEFAULT_DURATION_MIN, VALID_TRANSITIONS, type Slot } from "@/lib/availability";
import { logAudit } from "@/lib/audit";
import { logContactEvent } from "@/lib/contact-events";
import { emitNotificationByCap } from "@/lib/notify";
import { withContactLock } from "@/lib/inbox/contact-lock";
import { planAllowsTool } from "@/lib/ai-agents";
import { toolByKey } from "@/lib/ai-agents";
import { tenantSuspended } from "@/lib/entitlements";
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

// Ferramentas que GRAVAM/transacionam no dado do inquilino. Barradas quando a
// clínica está suspensa por inadimplência (ver o gate em executeAgentTool). As
// demais (check_availability, check_payment_status, lookup_service_info) são
// leitura e handoff_human apenas escala — essas seguem mesmo suspensas.
const AGENT_WRITE_TOOLS = new Set<string>([
  "create_appointment",
  "reschedule_appointment",
  "cancel_appointment",
  "generate_payment_link",
  "qualify_lead",
  "move_stage",
  "create_task",
]);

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

// Dia-alvo (hoje/amanhã) ANCORADO no dia-calendário da clínica (Brasília), como
// meia-noite UTC dessa data — o mesmo referencial flutuante que freeSlots usa como
// base. Antes usava o dia LOCAL do servidor (UTC): à noite em SP (21h-23h59 = 00h-
// 02h59 UTC do dia seguinte) "hoje" virava o dia seguinte e a IA consultava a
// agenda do dia errado. De dia os dois coincidem; só a borda da meia-noite muda.
function targetDate(dayOffset: number): Date {
  return new Date(saoPauloCalendarDateUtc().getTime() + dayOffset * 86400000);
}

// Consulta a agenda REAL: reúne horários livres dos médicos da clínica no dia
// alvo (mesmo motor da agenda interna), deduplica por horário e devolve os
// primeiros. Nenhuma reserva é feita.
async function doCheckAvailability(ctx: ToolContext, call: PlannedTool): Promise<ToolResult> {
  const scope: TenantScope = { companyId: ctx.companyId, clinicId: ctx.clinicId };
  const date = targetDate(call.dayOffset ?? 1);
  // Quando o paciente já mencionou o procedimento, a oferta usa a duração REAL do
  // serviço (não o padrão): só sugere horários onde o procedimento inteiro cabe,
  // para não oferecer um horário que a criação (INC295) depois recusaria por não
  // caber. Sem menção de serviço, cai no padrão (comportamento anterior).
  const svc = await resolveService(ctx, call.serviceHint);
  const duration = svc?.durationMin && svc.durationMin > 0 ? svc.durationMin : DEFAULT_DURATION_MIN;
  const doctors = await clinicDoctors(ctx);
  const byLabel = new Map<string, Slot>();
  for (const doctorId of doctors) {
    const slots = await freeSlots(scope, { doctorId, date, durationMin: duration });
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

  // Resolve o serviço ANTES da busca de horários: a duração real do procedimento
  // (não o padrão de 30 min) rege a oferta de slots, a checagem de sobreposição e
  // o endsAt gravado. Sem isso, a assistente marcava um bloco de 30 min para um
  // procedimento mais longo — sub-reservando o horário e permitindo overlap com a
  // consulta seguinte (mesma paridade de duração do INC278, que faltava aqui).
  const svc = await resolveService(ctx, call.serviceHint);
  const duration = svc?.durationMin && svc.durationMin > 0 ? svc.durationMin : DEFAULT_DURATION_MIN;

  const doctors = await clinicDoctors(ctx);
  let chosen: { doctorId: string; slot: Slot } | null = null;
  const alternatives = new Set<string>();
  for (const doctorId of doctors) {
    const slots = await freeSlots(scope, { doctorId, date, durationMin: duration });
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
  const valid = await checkBooking(scope, { doctorId: chosen.doctorId, startsAt: start, durationMin: duration });
  if (!valid.ok) {
    await auditTool(ctx, "create_appointment", `horário=${wantLabel}`, `recusado: ${valid.reason}`);
    return { ok: false, error: valid.reason };
  }

  // Paridade com a marcação interna (createAppointment): se o serviço tem
  // profissionais vinculados, o profissional escolhido (aqui, por disponibilidade)
  // precisa realizá-lo. Sem esta guarda a assistente podia criar uma consulta
  // RETIDA + cobrança Asaas com um par serviço/profissional inválido. Encaminha a
  // um humano em vez de marcar e cobrar algo que aquele profissional não atende.
  if (svc) {
    const linked = await db
      .select({ doctorId: serviceProfessionals.doctorId })
      .from(serviceProfessionals)
      .where(eq(serviceProfessionals.serviceId, svc.id));
    if (linked.length > 0 && !linked.some((l) => l.doctorId === chosen.doctorId)) {
      await auditTool(ctx, "create_appointment", `serviço=${svc.name} profissional=${chosen.doctorId}`, "profissional não realiza o serviço — encaminhado");
      return { ok: false, deferred: true, error: "O profissional disponível nesse horário não realiza esse procedimento; vou passar para a equipe organizar a agenda certa." };
    }
  }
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
  const endsAt = new Date(start.getTime() + duration * 60000);
  // start é um horário FLUTUANTE (parede da clínica gravada como UTC). Renderiza
  // com timeZone:"UTC" para mostrar os dígitos crus (= hora de parede SP), robusto
  // ao fuso do servidor; sem isto, só acerta porque o servidor roda em UTC e um
  // deploy em outro fuso mostraria ao paciente o horário errado (vide INC400).
  const whenText = start.toLocaleString("pt-BR", { timeZone: "UTC", weekday: "long", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  const token = randomUUID().replace(/-/g, "");

  // §2/§3 — PRÉ-PAGAMENTO EXIGIDO: não confirma o horário. Cria a consulta
  // RETIDA (pending_payment) e a cobrança (Asaas), reservando o horário durante
  // a retenção, e manda o link. A consulta só vira confirmada pelo WEBHOOK do
  // pagamento (confirmLinkedAppointment) — nunca pelo texto da conversa.
  if (prepayRequired && amountCents > 0 && svc) {
    // Seção crítica sob o advisory lock por profissional: re-check + insert juntos,
    // para que dois pedidos concorrentes não reservem o mesmo horário.
    const reserved = await withDoctorBookingLock(chosen.doctorId, null, async (tx) => {
      const recheck = await checkBooking(scope, { doctorId: chosen.doctorId, startsAt: start, durationMin: duration });
      if (!recheck.ok) return { ok: false as const, reason: recheck.reason };
      const [row] = await tx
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
      return { ok: true as const, id: row.id };
    });
    if (!reserved.ok) {
      await auditTool(ctx, "create_appointment", `horário=${wantLabel}`, `recusado: ${reserved.reason}`);
      return { ok: false, error: reserved.reason };
    }
    const appt = { id: reserved.id };
    // Fase 7 §1.4: espelha o horário reservado na agenda do Google do profissional,
    // como os caminhos interno e online fazem na criação.
    await syncAppointmentToCalendar(ctx.companyId, appt.id);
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
    // Link não gerado (Asaas desconectado/erro): a reserva fica retida em
    // pending_payment sem link, e o paciente, pelo WhatsApp, não tem como pagar
    // sozinho. Mesma rede de segurança do agendamento online (INC526): abre um
    // pedido para o balcão gerar a cobrança ou liberar o horário, senão a reserva
    // fica presa sem ninguém saber.
    if (!charge.ok) {
      await emitNotificationByCap({
        companyId: ctx.companyId,
        clinicId: ctx.clinicId,
        event: "appointment_request",
        title: "Pré-pagamento da assistente sem link",
        body: `${ctx.patientName} reservou ${whenText} com a assistente virtual (pré-pagamento), mas o link não pôde ser gerado. Gere a cobrança ou libere o horário.`,
        href: "/agenda",
        entityType: "appointment",
        entityId: appt.id,
        dedupeKey: `prepay_link_failed:${appt.id}`,
      });
    }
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
  // Seção crítica sob o advisory lock por profissional: re-check + insert juntos.
  const booked = await withDoctorBookingLock(chosen.doctorId, null, async (tx) => {
    const recheck = await checkBooking(scope, { doctorId: chosen.doctorId, startsAt: start, durationMin: duration });
    if (!recheck.ok) return { ok: false as const, reason: recheck.reason };
    const [row] = await tx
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
    return { ok: true as const, id: row.id };
  });
  if (!booked.ok) {
    await auditTool(ctx, "create_appointment", `horário=${wantLabel}`, `recusado: ${booked.reason}`);
    return { ok: false, error: booked.reason };
  }
  const appt = { id: booked.id };
  // Fase 7 §1.4: espelha a consulta na agenda do Google do profissional (paridade
  // com os caminhos interno e online).
  await syncAppointmentToCalendar(ctx.companyId, appt.id);
  // Fase 7 §1.5: conversão "Schedule" (Meta CAPI) do agendamento pela assistente,
  // igual aos caminhos interno (appointments.ts) e online (publicBook) sem
  // pré-pagamento. Sem isto, as consultas marcadas pela IA (canal de commerce
  // conversacional, §8) não entravam no funil de atribuição de anúncio. O caminho
  // COM pré-pagamento adia o Schedule para a confirmação do pagamento
  // (confirmLinkedAppointment, reserva bookedOnline), evitando conversão inflada.
  await enqueueCapiEvent(ctx.companyId, { eventName: "Schedule", patientId: ctx.patientId, sourceType: "appointment", sourceId: appt.id });

  await logContactEvent({
    companyId: ctx.companyId,
    clinicId: ctx.clinicId,
    patientId: ctx.patientId,
    actor: { id: null, name: `Agente: ${ctx.agentName}` },
    kind: "lifecycle",
    detail: `Consulta marcada pela assistente virtual para ${start.toLocaleString("pt-BR", { timeZone: "UTC", dateStyle: "short", timeStyle: "short" })}${autoConfirm ? " (confirmada)" : " (aguardando confirmação)"}.`,
  });
  await auditTool(ctx, "create_appointment", `paciente=${ctx.patientName} horário=${start.toISOString()}`, `consulta criada ${appt.id} (${autoConfirm ? "confirmada" : "solicitada"})`);

  // Consulta marcada pela assistente que NÃO é autoconfirmada é um pedido
  // aguardando o balcão — e a mensagem ao paciente promete "a recepção vai
  // confirmar". Sem este aviso, ninguém no balcão sabia, e o pedido ficava parado
  // (a consulta já aparece na agenda, mas sem o empurrão ativo do aviso). Paridade
  // com o agendamento online (publicBook §8.2): mesmo evento/leque e dedupeKey.
  if (!autoConfirm) {
    await emitNotificationByCap({
      companyId: ctx.companyId,
      clinicId: ctx.clinicId,
      event: "appointment_request",
      title: "Novo pedido de agendamento",
      body: `${ctx.patientName} marcou ${whenText} pela assistente virtual e aguarda confirmação do balcão.`,
      href: "/agenda",
      entityType: "appointment",
      entityId: appt.id,
      dedupeKey: `appointment_request:${appt.id}`,
    });
  }

  return {
    ok: true,
    confirmation: autoConfirm
      ? `Pronto! Sua consulta está confirmada para ${whenText}.`
      : `Agendei para ${whenText}. A recepção vai confirmar em seguida.`,
    data: { appointmentId: appt.id, startsAt: start.toISOString(), status: autoConfirm ? "confirmed" : "scheduled" },
  };
}

// Próxima consulta futura do paciente (agendada/confirmada/aguardando pgto).
// Escopada à clínica do agente (ctx.clinicId), em paridade com a CRIAÇÃO, que só
// marca na própria clínica (clinicDoctors + clinicId: ctx.clinicId). Sem este
// filtro, numa empresa multi-clínica o agente da clínica A — ao atender o número
// de WhatsApp dela — podia CANCELAR/REMARCAR/COBRAR a próxima consulta do paciente
// mesmo quando ela é de OUTRA clínica (B); a remarcação era a pior (freeSlots
// rodava com as regras/escopo da clínica A para um médico da B, gerando horários
// incoerentes). O agente roda por canal, e o canal é atribuído a uma clínica, então
// a clínica do contexto é a fronteira correta — a mesma de toda a isolação por
// clínica no resto do sistema (tenantFilter com appointments.clinicId).
async function nextUpcomingAppt(ctx: ToolContext) {
  const rows = await db
    .select({ id: appointments.id, status: appointments.status, startsAt: appointments.startsAt, endsAt: appointments.endsAt, doctorId: appointments.doctorId })
    .from(appointments)
    .where(and(
      eq(appointments.companyId, ctx.companyId),
      eq(appointments.clinicId, ctx.clinicId),
      eq(appointments.patientId, ctx.patientId),
      inArray(appointments.status, ["scheduled", "confirmed", "pending_payment"]),
      gt(appointments.startsAt, saoPauloWallNow()),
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
    const slots = await freeSlots(scope, { doctorId: appt.doctorId, date: targetDate(call.dayOffset ?? 1), durationMin: duration });
    const alt = slots.map((s) => s.label).slice(0, 3);
    await auditTool(ctx, "reschedule_appointment", `consulta=${appt.id} novo=${start.toISOString()}`, `recusado: ${valid.reason}`);
    return { ok: false, error: `Não consigo remarcar para esse horário: ${valid.reason}${alt.length ? ` Posso oferecer: ${alt.join(", ")}.` : ""}` };
  }

  // Seção crítica sob o advisory lock por profissional: re-check + update juntos,
  // para que duas remarcações concorrentes não caiam no mesmo horário livre.
  const moved = await withDoctorBookingLock(appt.doctorId, null, async (tx) => {
    const recheck = await checkBooking(scope, { doctorId: appt.doctorId!, startsAt: start, durationMin: duration, excludeApptId: appt.id });
    if (!recheck.ok) return { ok: false as const, reason: recheck.reason };
    // Condiciona a um estado ainda ativo: se a consulta foi cancelada/concluída
    // entre a leitura (nextUpcomingAppt) e o lock, não remarca uma consulta morta.
    const upd = await tx
      .update(appointments)
      .set({ startsAt: start, endsAt: new Date(start.getTime() + duration * 60000) })
      .where(and(eq(appointments.id, appt.id), inArray(appointments.status, ["scheduled", "confirmed", "pending_payment"])))
      .returning({ id: appointments.id });
    if (upd.length === 0) return { ok: false as const, reason: "a consulta mudou de estado e não pode ser remarcada por aqui" };
    return { ok: true as const };
  });
  if (!moved.ok) {
    await auditTool(ctx, "reschedule_appointment", `consulta=${appt.id} novo=${start.toISOString()}`, `recusado: ${moved.reason}`);
    return { ok: false, error: `Não consigo remarcar para esse horário: ${moved.reason}` };
  }
  // Fase 7 §1.4: o novo horário reflete na agenda do Google (paridade com a
  // remarcação interna e online; sem isto o evento espelhado ficava no horário antigo).
  await syncAppointmentToCalendar(ctx.companyId, appt.id);
  // Remarcou: limpa os lembretes pendentes do horário antigo para recriá-los no novo.
  await clearPendingAppointmentReminders(ctx.companyId, appt.id);
  await logContactEvent({
    companyId: ctx.companyId,
    clinicId: ctx.clinicId,
    patientId: ctx.patientId,
    actor: { id: null, name: `Agente: ${ctx.agentName}` },
    kind: "lifecycle",
    detail: `Consulta remarcada pela assistente virtual para ${start.toLocaleString("pt-BR", { timeZone: "UTC", dateStyle: "short", timeStyle: "short" })}.`,
  });
  await auditTool(ctx, "reschedule_appointment", `consulta=${appt.id} novo=${start.toISOString()}`, "consulta remarcada");
  // §13 — a equipe precisa saber de uma remarcação feita pelo paciente (aqui, via
  // assistente): o horário mudou na agenda sem ninguém do balcão envolvido, espelho
  // do aviso de cancelamento. dedupeKey inclui o novo horário para que uma segunda
  // remarcação real avise de novo, mas uma repetição no mesmo horário não duplique.
  await emitNotificationByCap({
    companyId: ctx.companyId,
    clinicId: ctx.clinicId,
    event: "appointment_rescheduled",
    title: "Consulta remarcada",
    body: `${ctx.patientName} remarcou a consulta pela assistente virtual para ${start.toLocaleString("pt-BR", { timeZone: "UTC", dateStyle: "short", timeStyle: "short" })}.`,
    href: "/agenda",
    entityType: "appointment",
    entityId: appt.id,
    dedupeKey: `appointment_rescheduled:${appt.id}:${start.getTime()}`,
  });
  // start é um horário FLUTUANTE (parede da clínica gravada como UTC). Renderiza
  // com timeZone:"UTC" para mostrar os dígitos crus (= hora de parede SP), robusto
  // ao fuso do servidor; sem isto, só acerta porque o servidor roda em UTC e um
  // deploy em outro fuso mostraria ao paciente o horário errado (vide INC400).
  const whenText = start.toLocaleString("pt-BR", { timeZone: "UTC", weekday: "long", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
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
  // Cancelamento atômico: condiciona a um estado ainda cancelável (o mesmo
  // conjunto que nextUpcomingAppt retorna). Entre a leitura e aqui a consulta pode
  // ter sido cancelada/concluída por outro caminho; sem a condição, o UPDATE cego
  // refaria os efeitos (fila/agenda/cobrança/auditoria) numa consulta já terminal
  // ou furaria o VALID_TRANSITIONS (ex.: done→canceled). Só o vencedor segue.
  const won = await db
    .update(appointments)
    .set({ status: "canceled", canceledReason: "Cancelado pela assistente virtual (a pedido do paciente)" })
    .where(and(eq(appointments.id, appt.id), inArray(appointments.status, ["scheduled", "confirmed", "pending_payment"])))
    .returning({ id: appointments.id });
  if (won.length === 0) {
    await auditTool(ctx, "cancel_appointment", `consulta=${appt.id}`, "estado mudou durante o atendimento — encaminhado");
    return { ok: false, deferred: true, error: "Houve uma atualização nessa consulta; vou passar para a equipe confirmar." };
  }
  // Devolve à lista de espera quem havia sido encaixado nesta vaga (mesmo cuidado
  // dos demais cancelamentos).
  await reopenWaitlistForCanceledAppointment(ctx.companyId, appt.id, { id: null, name: "Assistente virtual" });
  // Consulta cancelada libera o horário: tira o espelho da agenda do Google.
  await removeAppointmentFromCalendar(ctx.companyId, appt.id);
  // Cancela cobrança(s) aberta(s) vinculada(s): sem isto o paciente seguia com um
  // link de pagamento vivo para uma consulta que a assistente acabou de cancelar
  // (espelho do cancelCharge; a consulta retida em pending_payment é o caso comum).
  await cancelOpenChargesForAppointment(ctx.companyId, appt.id, "Consulta cancelada pela assistente virtual");
  await logContactEvent({
    companyId: ctx.companyId,
    clinicId: ctx.clinicId,
    patientId: ctx.patientId,
    actor: { id: null, name: `Agente: ${ctx.agentName}` },
    kind: "lifecycle",
    detail: "Consulta cancelada pela assistente virtual (a pedido do paciente).",
  });
  await auditTool(ctx, "cancel_appointment", `consulta=${appt.id}`, "consulta cancelada");
  // §13 — a equipe precisa saber de um cancelamento feito pelo paciente (aqui, via
  // assistente): o horário foi liberado e pode exigir remarcação/encaixe. Mesmo
  // leque por agenda.view e dedupe por consulta do appointment_request.
  await emitNotificationByCap({
    companyId: ctx.companyId,
    clinicId: ctx.clinicId,
    event: "appointment_canceled",
    title: "Consulta cancelada",
    body: `${ctx.patientName} cancelou a consulta pela assistente virtual. O horário foi liberado.`,
    href: "/agenda",
    entityType: "appointment",
    entityId: appt.id,
    dedupeKey: `appointment_canceled:${appt.id}`,
  });
  return { ok: true, confirmation: "Pronto, cancelei sua consulta. Se quiser, posso ajudar a marcar outra.", data: { appointmentId: appt.id, status: "canceled" } };
}

// Etapas do funil padrão da empresa, em ordem, ignorando arquivadas.
async function defaultStages(ctx: ToolContext): Promise<{ key: string; label: string; kind: "open" | "won" | "lost" }[]> {
  const pipeRows = await db
    .select({ id: pipelines.id })
    .from(pipelines)
    .where(and(eq(pipelines.companyId, ctx.companyId), eq(pipelines.isDefault, true)))
    .limit(1);
  if (!pipeRows[0]) return [];
  const stages = await db
    .select({ key: pipelineStages.key, label: pipelineStages.label, kind: pipelineStages.kind })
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
  const patRows = await db.select({ stage: patients.stage, lossReason: patients.lossReason }).from(patients).where(eq(patients.id, ctx.patientId)).limit(1);
  const current = patRows[0]?.stage ?? "lead";
  const idx = stages.findIndex((s) => s.key === current);
  let target = targetKey ? stages.find((s) => s.key === targetKey) : stages[idx + 1];
  if (!target && !targetKey && idx === -1) target = stages[1] ?? stages[0]; // etapa desconhecida → avança do início
  if (!target) {
    await auditTool(ctx, "move_stage", `de=${current}`, "sem etapa seguinte");
    return { ok: true, confirmation: "", data: { stage: current, moved: false } };
  }
  // Mantém o motivo da perda coerente, igual aos outros dois movedores de etapa
  // (setPatientStage no 360 e reorderPatients no quadro — INC593/594): a assistente
  // não informa motivo, então destino de perda preserva o motivo atual só num re-set
  // da MESMA etapa (senão nulo); destino FORA de perda LIMPA o motivo. Sem isto, ao
  // tirar um lead PERDIDO da etapa de perda (ele voltou a responder no WhatsApp e a
  // assistente o avança), o lossReason antigo ficava grudado e contaminava o
  // relatório de perdas e o 360, mostrando como "perdido por X" um lead já reativo.
  let lossReason: string | null;
  if (target.kind === "lost") lossReason = current === target.key ? patRows[0]?.lossReason ?? null : null;
  else lossReason = null;
  // Destino igual à etapa atual: nada muda de valor (o lossReason preservado já é
  // o atual), então não há movimento a registrar — evita um "X → X" ruidoso na
  // timeline e uma auditoria de um movimento que não aconteceu.
  if (target.key === current) {
    await auditTool(ctx, "move_stage", `de=${current}`, "destino igual à etapa atual — sem movimento");
    return { ok: true, confirmation: "", data: { stage: current, moved: false } };
  }
  // Compare-and-set na etapa observada. A IA roda FORA do withContactLock da
  // entrada do inbox (vide doGeneratePaymentLink): duas execuções concorrentes
  // para o MESMO contato (o paciente mandando duas mensagens em sequência) liam a
  // mesma etapa e cada uma gravava + registrava a MESMA mudança — timeline e
  // auditoria em dobro de um único movimento, e numa sequência rápida o lead podia
  // pular duas etapas (a 2ª leitura via a etapa já avançada e avançava de novo).
  // Condiciona o UPDATE à etapa lida e devolve a linha: só o vencedor registra o
  // evento e audita; o perdedor enxerga o estado já mudado e não refaz nada.
  // Escopo por empresa no UPDATE (paridade com pipelines.ts e o quadro do funil
  // em patients.ts): ctx.patientId já é desta empresa, mas defende em profundidade.
  const movedStage = await db
    .update(patients)
    .set({ stage: target.key, lossReason })
    .where(and(eq(patients.id, ctx.patientId), eq(patients.companyId, ctx.companyId), eq(patients.stage, current)))
    .returning({ id: patients.id });
  if (movedStage.length === 0) {
    await auditTool(ctx, "move_stage", `de=${current}`, "etapa mudou durante o atendimento — sem novo movimento");
    return { ok: true, confirmation: "", data: { stage: target.key, moved: false } };
  }
  // Mostra o rótulo humano dos DOIS lados (o interno já fazia via nameOf): sem
  // isto a timeline do contato lia a chave crua à esquerda ("lead") e o rótulo à
  // direita ("Em avaliação"), um registro assimétrico para quem lê o histórico.
  const currentLabel = idx >= 0 ? stages[idx].label : current;
  await logContactEvent({
    companyId: ctx.companyId,
    clinicId: ctx.clinicId,
    patientId: ctx.patientId,
    actor: { id: null, name: `Agente: ${ctx.agentName}` },
    kind: "stage_change",
    detail: `Etapa movida pela assistente virtual: "${currentLabel}" → "${target.label}".`,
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
  const whenText = dueAt ? ` para ${dueAt.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}` : "";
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
  // Dedup: se a consulta já tem uma cobrança ABERTA (do fluxo de pré-pagamento ou
  // de uma chamada anterior desta mesma ferramenta), não cria uma segunda — o
  // paciente não deve receber dois links/duas cobranças pela mesma consulta.
  // Reaproveita a existente e reenvia o link. A checagem e o insert eram SEPARADOS
  // (read-then-act): duas execuções concorrentes desta ferramenta para a MESMA
  // consulta (reentrega at-least-once do webhook da Meta, ou o paciente mandando
  // duas mensagens em sequência — o runtime de IA roda FORA do withContactLock da
  // entrada do inbox) liam ambas "nenhuma cobrança aberta" e cada uma inseria um
  // pagamento + criava uma cobrança no Asaas: DOIS links vivos pela mesma consulta,
  // exatamente o que este dedup quer evitar. Serializa a seção crítica (re-check +
  // insert) por (empresa, consulta) com o advisory lock do inbox: o 2º pedido
  // espera o 1º comitar e o re-check já enxerga o pagamento recém-criado, então o
  // reaproveita em vez de duplicar. A createProviderCharge (chamada externa ao
  // Asaas) fica FORA do lock. Sem consulta vinculada não há chave de dedup — insere
  // direto, como antes.
  const paymentValues: typeof payments.$inferInsert = {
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
  };
  let p: { id: string };
  if (appointmentId) {
    const claim = await withContactLock(ctx.companyId, `pay:${appointmentId}`, async (tx) => {
      const [existing] = await tx
        .select({ id: payments.id, invoiceUrl: payments.asaasInvoiceUrl })
        .from(payments)
        .where(and(eq(payments.companyId, ctx.companyId), eq(payments.appointmentId, appointmentId), inArray(payments.status, ["pending", "sent", "awaiting", "partially_paid", "failed"])))
        .limit(1);
      if (existing) return { reused: true as const, id: existing.id, invoiceUrl: existing.invoiceUrl };
      const [created] = await tx.insert(payments).values(paymentValues).returning({ id: payments.id });
      return { reused: false as const, id: created.id };
    });
    if (claim.reused) {
      await auditTool(ctx, "generate_payment_link", `paciente=${ctx.patientName} consulta=${appointmentId}`, `cobrança aberta já existente ${claim.id} — link reenviado, sem duplicar`);
      const linkLine = claim.invoiceUrl ? ` Segue o link para pagar: ${claim.invoiceUrl}` : " Em instantes você recebe o link.";
      return { ok: true, confirmation: `Sua cobrança de ${formatBRL(amountCents)} via PIX já está preparada.${linkLine}`, data: { paymentId: claim.id, amountCents, status: "pending", invoiceUrl: claim.invoiceUrl ?? null, reused: true } };
    }
    p = { id: claim.id };
  } else {
    const [created] = await db.insert(payments).values(paymentValues).returning({ id: payments.id });
    p = created;
  }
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
  if (!charge.ok) {
    // Espelho do INC526/INC531: quando o provedor não devolve o link, o paciente
    // ouve "em instantes você recebe o link" mas nada chega. Sem um aviso ao
    // balcão a cobrança morre em silêncio — ninguém sabe que precisa enviar o
    // link manualmente. Avisa a equipe (mesma convenção dos dois irmãos), com
    // dedupe pela cobrança (p.id), pois aqui a consulta pode nem existir.
    await emitNotificationByCap({
      companyId: ctx.companyId,
      clinicId: ctx.clinicId,
      event: "appointment_request",
      title: "Cobrança da assistente sem link",
      body: `${ctx.patientName}: a assistente preparou uma cobrança de ${formatBRL(amountCents)} mas o provedor não retornou o link de pagamento. Envie o link manualmente para o paciente.`,
      href: `/financeiro/${p.id}`,
      entityType: "payment",
      entityId: p.id,
      dedupeKey: `payment_link_failed:${p.id}`,
    });
  }
  const linkLine = charge.ok && charge.invoiceUrl ? ` Segue o link para pagar: ${charge.invoiceUrl}` : " Em instantes você recebe o link.";
  return { ok: true, confirmation: `Preparei a cobrança de ${formatBRL(amountCents)} via PIX para garantir o seu horário.${linkLine}`, data: { paymentId: p.id, amountCents, status: "pending", invoiceUrl: charge.ok ? charge.invoiceUrl : null } };
}

// Consulta o status REAL da cobrança do paciente (spec §6 check_payment_status,
// §14.2 "acompanhar o status da cobrança"). SOMENTE LEITURA: nunca marca como
// pago — a confirmação é exclusiva do webhook do provedor (§7.2). É o par honesto
// do generate_payment_link: em vez de tratar "já paguei" como prova (isso é
// handoff), aqui a assistente lê o status gravado pelo backend. Lê a cobrança
// mais recente do paciente no escopo do inquilino e devolve uma mensagem segura.
async function doCheckPaymentStatus(ctx: ToolContext): Promise<ToolResult> {
  const [pay] = await db
    .select({ id: payments.id, status: payments.status, amountCents: payments.amountCents, invoiceUrl: payments.asaasInvoiceUrl })
    .from(payments)
    .where(and(eq(payments.companyId, ctx.companyId), eq(payments.patientId, ctx.patientId)))
    .orderBy(desc(payments.createdAt))
    .limit(1);
  if (!pay) {
    await auditTool(ctx, "check_payment_status", `paciente=${ctx.patientName}`, "sem cobrança no nome do paciente");
    return { ok: true, confirmation: "Não encontrei nenhuma cobrança no seu nome no momento. Se precisar, posso preparar uma para você.", data: { status: "none" } };
  }
  let confirmation: string;
  if (pay.status === "paid") {
    confirmation = "Seu pagamento está confirmado. Seu horário está garantido.";
  } else if (pay.status === "partially_paid") {
    confirmation = `Consta um pagamento parcial da sua cobrança de ${formatBRL(pay.amountCents)}. Ainda falta concluir o restante.`;
  } else if (pay.status === "pending" || pay.status === "sent" || pay.status === "awaiting") {
    const linkLine = pay.invoiceUrl ? ` Se ainda não pagou, aqui está o link: ${pay.invoiceUrl}` : "";
    confirmation = `Sua cobrança de ${formatBRL(pay.amountCents)} ainda consta como aguardando pagamento.${linkLine}`;
  } else if (pay.status === "failed" || pay.status === "expired") {
    confirmation = `A última cobrança de ${formatBRL(pay.amountCents)} não foi concluída. Posso gerar um novo link para você.`;
  } else if (pay.status === "canceled") {
    confirmation = "Sua última cobrança foi cancelada. Se precisar, posso preparar uma nova.";
  } else if (pay.status === "refunded" || pay.status === "partially_refunded") {
    confirmation = `Sua cobrança de ${formatBRL(pay.amountCents)} consta como estornada.`;
  } else {
    // in_dispute e quaisquer outros estados sensíveis: não arrisca uma leitura
    // errada ao paciente — encaminha para a equipe conferir na origem.
    await auditTool(ctx, "check_payment_status", `paciente=${ctx.patientName} status=${pay.status}`, "status requer revisão humana — encaminhado");
    return { ok: false, deferred: true, error: "Vou pedir para a equipe verificar o status do seu pagamento e já te retorno." };
  }
  await auditTool(ctx, "check_payment_status", `paciente=${ctx.patientName}`, `status consultado: ${pay.status}`);
  return { ok: true, confirmation, data: { paymentId: pay.id, status: pay.status, amountCents: pay.amountCents } };
}

// Consulta informações de um serviço (spec §6 lookup_service_info, SOMENTE
// LEITURA, a partir do catálogo REAL da clínica). Responde preço (ciente de
// convênio), duração e regra de pré-pagamento com autoridade — nunca inventa
// valor. Tenta casar o serviço citado (dica do planejador OU nome presente na
// mensagem); sem casar, apresenta os serviços ativos para o paciente escolher.
// É o par de venda do generate_payment_link: informa o valor e já oferece
// seguir para o agendamento.
async function doLookupServiceInfo(ctx: ToolContext, call: PlannedTool, message: string): Promise<ToolResult> {
  const rows = await db
    .select({ id: services.id, name: services.name, priceCents: services.priceCents, insurancePriceCents: services.insurancePriceCents, prepayRule: services.prepayRule, durationMin: services.durationMin })
    .from(services)
    .where(and(eq(services.companyId, ctx.companyId), eq(services.active, true)))
    .orderBy(asc(services.name));
  if (rows.length === 0) {
    await auditTool(ctx, "lookup_service_info", `dica=${call.serviceHint ?? "—"}`, "sem serviços no catálogo — encaminhado");
    return { ok: false, deferred: true, error: "Vou confirmar com a equipe os serviços e valores e já te retorno." };
  }
  const hint = call.serviceHint && call.serviceHint.trim().length >= 3 ? normName(call.serviceHint) : "";
  const msgN = normName(message);
  const match = rows.find((r) => {
    const n = normName(r.name);
    if (hint && (n === hint || n.includes(hint) || hint.includes(n))) return true;
    // Casa o nome do serviço presente na própria mensagem (caminho determinístico,
    // sem NLU por modelo); >=4 chars evita casamento espúrio de nomes curtos.
    return n.length >= 4 && msgN.includes(n);
  });
  if (match) {
    const payer = await patientPayer(ctx);
    const price = priceForPayer(match, payer.payerType);
    const priceLine = price > 0 ? `custa ${formatBRL(price)}` : "tem o valor confirmado pela nossa equipe";
    const durLine = match.durationMin && match.durationMin > 0 ? ` e dura cerca de ${match.durationMin} min` : "";
    const prepayLine = match.prepayRule === "required" ? " O pagamento é feito no momento do agendamento para garantir o horário." : "";
    await auditTool(ctx, "lookup_service_info", `serviço=${match.name} convênio=${payer.payerType}`, `consulta de serviço: ${match.name} valor=${price}`);
    return {
      ok: true,
      confirmation: `A ${match.name} ${priceLine}${durLine}.${prepayLine} Quer que eu veja um horário para você?`,
      data: { serviceId: match.id, name: match.name, amountCents: price, durationMin: match.durationMin, prepayRule: match.prepayRule },
    };
  }
  const names = rows.slice(0, 12).map((r) => r.name).join(", ");
  await auditTool(ctx, "lookup_service_info", `dica=${call.serviceHint ?? "—"}`, `serviço não identificado; listados ${Math.min(rows.length, 12)}`);
  return { ok: true, confirmation: `Atendemos: ${names}. Sobre qual você gostaria de saber o valor e a duração?`, data: { services: rows.map((r) => r.name) } };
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
  // Gating por inquilino suspenso (mesma defesa que assertCap em guard.ts e os
  // fluxos públicos public-booking/public-lead). Uma clínica suspensa por
  // inadimplência não pode seguir TRANSACIONANDO pela IA — agendando pacientes e
  // levantando cobranças no Asaas dela — a partir de um webhook de WhatsApp. Este
  // é o terceiro ponto de escrita no mesmo dado do inquilino e era o único sem o
  // gate. Só ferramentas que GRAVAM/transacionam são barradas; leituras
  // (check_availability, check_payment_status, lookup_service_info) e o handoff
  // seguem, para a conversa poder ser roteada a um humano. Nunca devolvemos
  // sucesso inventado — auditamos o bloqueio e passamos para a equipe.
  if (AGENT_WRITE_TOOLS.has(key) && (await tenantSuspended(ctx.companyId))) {
    await auditTool(ctx, "blocked", `ferramenta=${key}`, "inquilino suspenso");
    return { ok: false, deferred: true, error: "Não consigo concluir isso agora; vou passar para a equipe." };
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
    case "check_payment_status":
      return doCheckPaymentStatus(ctx);
    case "lookup_service_info":
      return doLookupServiceInfo(ctx, call, message);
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
