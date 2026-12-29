"use server";

import { z } from "zod";
import { randomUUID } from "crypto";
import { and, eq, or, inArray } from "drizzle-orm";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { clinics, services, users, serviceProfessionals, appointments, patients, payments, type ApptStatus } from "@/db/schema";
import { checkBooking, withDoctorBookingLock, VALID_TRANSITIONS, DEFAULT_DURATION_MIN } from "@/lib/availability";
import { syncAppointmentToCalendar, removeAppointmentFromCalendar } from "@/lib/calendar/sync";
import { enqueueCapiEvent } from "@/lib/marketing/capi";
import { logAudit } from "@/lib/audit";
import { logContactEvent } from "@/lib/contact-events";
import { reopenWaitlistForCanceledAppointment } from "@/lib/waitlist";
import { clearPendingAppointmentReminders } from "@/lib/reminders-server";
import { cancelOpenChargesForAppointment, createProviderCharge } from "@/lib/actions/payments";
import { tenantSuspended } from "@/lib/entitlements";
import { withContactLock } from "@/lib/inbox/contact-lock";
import { emitNotificationByCap } from "@/lib/notify";
import { rateLimit, clientIp } from "@/lib/rate-limit";
import { headers } from "next/headers";
import type { TenantScope } from "@/lib/guard";

const ONLINE_ACTOR = (companyId: string) => ({ id: null, name: "Agendamento online", companyId });
const onlyDigits = (s: string) => s.replace(/\D+/g, "");

// Resolve a clínica pública pelo slug (agendamento online ativo). Sem usuário.
async function loadClinicBySlug(slug: string) {
  const rows = await db
    .select({ id: clinics.id, companyId: clinics.companyId, name: clinics.name, onlineAutoConfirm: clinics.onlineAutoConfirm, publicBooking: clinics.publicBooking })
    .from(clinics)
    .where(eq(clinics.publicSlug, slug))
    .limit(1);
  const c = rows[0];
  if (!c || !c.publicBooking) return null;
  // Inquilino suspenso não aceita novos agendamentos online (defesa em
  // profundidade: a página já esconde o formulário, isto barra um POST tardio).
  if (await tenantSuspended(c.companyId)) return null;
  return c;
}

const bookSchema = z.object({
  slug: z.string().min(1),
  doctorId: z.string().uuid("Escolha um profissional."),
  serviceId: z.string().uuid().optional(),
  startsAt: z.string().min(1, "Escolha um horário."),
  name: z.string().trim().min(2, "Informe seu nome completo.").max(160),
  phone: z.string().trim().min(8, "Informe um telefone válido.").max(40),
  email: z.string().trim().email("E-mail inválido.").optional().or(z.literal("")),
});

// slotTaken: a falha veio da re-checagem de disponibilidade sob o lock (o horário
// escolhido foi ocupado entre a busca dos slots e o envio). O formulário usa isso
// para recarregar só a grade de horários, sem apagar os dados já preenchidos.
export type PublicBookState = { error?: string; slotTaken?: boolean } | undefined;

// Agendamento online do paciente (spec 8.x). Sem autenticação: valida a clínica
// pública, o profissional, o serviço e o horário pelas MESMAS regras da agenda,
// casa ou cria um único contato e cria a consulta (confirmada ou solicitada).
export async function publicBook(_prev: PublicBookState, formData: FormData): Promise<PublicBookState> {
  // Endpoint público e sem login: cada chamada aceita cria lead/consulta e pode
  // emitir cobrança real (Asaas). Sem um teto por IP, um script poderia encher a
  // agenda de uma clínica e gerar cobranças em massa. Teto generoso para nunca
  // atrapalhar um paciente real (que agenda uma ou duas vezes): 12 tentativas por
  // 5 min por IP. Verificado ANTES do parse para também conter spam malformado.
  const ip = clientIp(await headers());
  const rl = rateLimit(`publicBook:${ip}`, 12, 5 * 60_000);
  if (!rl.ok) return { error: "Muitas tentativas de agendamento. Aguarde alguns minutos e tente novamente." };

  const parsed = bookSchema.safeParse({
    slug: formData.get("slug"),
    doctorId: formData.get("doctorId"),
    serviceId: formData.get("serviceId") || undefined,
    startsAt: formData.get("startsAt"),
    name: formData.get("name"),
    phone: formData.get("phone"),
    email: formData.get("email") || "",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  const data = parsed.data;

  const clinic = await loadClinicBySlug(data.slug);
  if (!clinic) return { error: "Esta página de agendamento não está disponível." };
  const companyId = clinic.companyId;
  const clinicId = clinic.id;
  const scope: TenantScope = { companyId, clinicId };

  const phone = onlyDigits(data.phone);
  if (phone.length < 8) return { error: "Informe um telefone válido." };
  const email = (data.email || "").toLowerCase();

  const start = new Date(data.startsAt);
  if (Number.isNaN(start.getTime())) return { error: "Horário inválido." };

  // Profissional: médico ativo da empresa com disponibilidade (checkBooking
  // confirma a janela). Valida pertencimento à empresa.
  const doc = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, data.doctorId), eq(users.companyId, companyId), eq(users.role, "doctor"), eq(users.active, true)))
    .limit(1);
  if (!doc[0]) return { error: "Profissional indisponível." };

  // Serviço (opcional): define duração. Precisa ser ativo e da empresa; se tem
  // profissionais vinculados, o escolhido precisa estar na lista.
  let serviceId: string | null = null;
  let serviceName = "Consulta";
  let duration = DEFAULT_DURATION_MIN;
  // Pré-pagamento exigido pelo serviço: valor a reter online (0 = sem retenção).
  // Paridade com a assistente (ai/tools.ts §2/§3): antes, o formulário público
  // ignorava prepayRule e confirmava/agendava sem cobrar — um serviço marcado
  // "pré-pagamento obrigatório" era reservado de graça pelo site (furo de receita
  // e inconsistência entre canais). Agendamento público não coleta convênio, logo
  // usa o preço particular (priceCents).
  let prepayCents = 0;
  if (data.serviceId) {
    const svc = await db
      .select({ id: services.id, name: services.name, durationMin: services.durationMin, active: services.active, priceCents: services.priceCents, prepayRule: services.prepayRule })
      .from(services)
      .where(and(eq(services.id, data.serviceId), eq(services.companyId, companyId)))
      .limit(1);
    if (!svc[0] || !svc[0].active) return { error: "Serviço indisponível." };
    const linked = await db.select({ doctorId: serviceProfessionals.doctorId }).from(serviceProfessionals).where(eq(serviceProfessionals.serviceId, svc[0].id));
    if (linked.length > 0 && !linked.some((l) => l.doctorId === data.doctorId)) {
      return { error: "O profissional escolhido não realiza este serviço." };
    }
    serviceId = svc[0].id;
    serviceName = svc[0].name;
    duration = svc[0].durationMin;
    prepayCents = svc[0].prepayRule === "required" && svc[0].priceCents > 0 ? svc[0].priceCents : 0;
  }

  // Casa um contato existente por telefone OU e-mail dentro da clínica; senão
  // cria um único novo contato (lead), sem duplicar (spec 8.2). Sob o advisory
  // lock por (empresa, telefone): dois agendamentos online concorrentes do MESMO
  // contato novo não criam dois leads (o 2o espera e reaproveita). Separado da
  // seção crítica do horário (o lock de profissional, mais abaixo).
  const resolvedPatient = await withContactLock(companyId, `wa:${phone}`, async (tx) => {
    const matchConds = [eq(patients.phone, phone)];
    if (email) matchConds.push(eq(patients.email, email));
    const existing = await tx
      .select({ id: patients.id })
      .from(patients)
      .where(and(eq(patients.companyId, companyId), eq(patients.clinicId, clinicId), or(...matchConds)!))
      .limit(1);
    if (existing[0]) return { patientId: existing[0].id, isNew: false };
    const [created] = await tx
      .insert(patients)
      .values({ companyId, clinicId, name: data.name.trim(), phone, email: email || null, stage: "lead", source: "Agendamento online" })
      .returning({ id: patients.id });
    return { patientId: created.id, isNew: true };
  });
  const patientId = resolvedPatient.patientId;
  const isNew = resolvedPatient.isNew;

  // Pré-pagamento exigido retém a consulta (pending_payment) até o webhook do
  // provedor confirmar o pagamento — nunca confirma/agenda de graça, mesmo com
  // autoconfirmação ligada. Sem prepay, segue a regra da clínica (autoconfirma ou
  // fica aguardando o balcão).
  const prepay = prepayCents > 0;
  const autoConfirm = clinic.onlineAutoConfirm && !prepay;
  const bookedStatus: ApptStatus = prepay ? "pending_payment" : autoConfirm ? "confirmed" : "scheduled";
  const token = randomUUID().replace(/-/g, "");
  // Seção crítica: re-checa a disponibilidade e grava a consulta sob o advisory
  // lock por profissional, fechando a janela de double-booking (spec 7.0).
  const reserved = await withDoctorBookingLock(data.doctorId, async (tx) => {
    const check = await checkBooking(scope, { doctorId: data.doctorId, startsAt: start, durationMin: duration });
    if (!check.ok) return { ok: false as const, reason: check.reason };
    const [row] = await tx
      .insert(appointments)
      .values({
        companyId,
        clinicId,
        patientId,
        doctorId: data.doctorId,
        serviceId,
        startsAt: start,
        endsAt: new Date(start.getTime() + duration * 60000),
        status: bookedStatus,
        bookedOnline: true,
        publicToken: token,
        reason: prepay ? "Agendamento online (pré-pagamento)" : "Agendamento online",
      })
      .returning({ id: appointments.id });
    return { ok: true as const, id: row.id };
  });
  if (!reserved.ok) return { error: reserved.reason, slotTaken: true };
  const appt = { id: reserved.id };

  // Fase 7 §1.4: agendamento online também espelha na agenda do Google do profissional.
  await syncAppointmentToCalendar(companyId, appt.id);

  // Pré-pagamento: cria a cobrança real (Asaas) vinculada à consulta retida. O
  // link fica guardado no pagamento e aparece na página /consulta/<token> para o
  // paciente pagar; a consulta só vira confirmada pelo webhook do pagamento. Se a
  // conta Asaas não estiver conectada, a consulta fica retida para o balcão tratar
  // (melhor do que confirmar sem pagamento).
  let linkFailed = false;
  if (prepay) {
    const [pay] = await db
      .insert(payments)
      .values({
        companyId,
        clinicId,
        patientId,
        appointmentId: appt.id,
        description: `${serviceName} (agendamento online)`,
        amountCents: prepayCents,
        method: "pix",
        status: "pending",
        sentAt: new Date(),
        sentChannel: "online",
        sentResult: "Link gerado no agendamento online; a confirmação do pagamento é feita pelo webhook do provedor.",
      })
      .returning({ id: payments.id });
    const charge = await createProviderCharge({ companyId, paymentId: pay.id, method: "pix", amountCents: prepayCents, dueDate: null, description: `${serviceName} (agendamento online)`, customerName: data.name.trim() });
    // O resultado era ignorado: se o link não é gerado (Asaas desconectado ou erro
    // do provedor), a reserva fica em "pending_payment" SEM link para o paciente
    // pagar e sem sinal para o balcão — o paciente, sozinho, não tem como seguir.
    // Registra honestamente na linha do tempo e abre um pedido para o balcão tratar.
    linkFailed = !charge.ok;
  }

  // Fase 7 §1.5: atribuição de anúncios (Meta CAPI). Contato novo vindo do site = Lead.
  // O Schedule só conta quando a consulta efetivamente agenda/confirma; numa reserva
  // de pré-pagamento ela ainda está retida, então o Schedule fica para o webhook do
  // pagamento (confirmLinkedAppointment), evitando conversão inflada por reservas não pagas.
  if (isNew) await enqueueCapiEvent(companyId, { eventName: "Lead", patientId, sourceType: "contact", sourceId: patientId });
  if (!prepay) await enqueueCapiEvent(companyId, { eventName: "Schedule", patientId, sourceType: "appointment", sourceId: appt.id });

  await logAudit(ONLINE_ACTOR(companyId), {
    action: "appointment.online_book",
    targetType: "appointment",
    targetId: appt.id,
    detail: `${data.name.trim()} agendou online (${prepay ? "aguardando pré-pagamento" : autoConfirm ? "confirmado" : "aguardando confirmação"})${isNew ? "; novo contato criado" : ""}.`,
  });
  await logContactEvent({
    companyId,
    clinicId,
    patientId,
    actor: { id: null, name: "Agendamento online" },
    kind: "lifecycle",
    detail: prepay
      ? `Agendou online (aguardando pré-pagamento de ${(prepayCents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}).${linkFailed ? " Link de pagamento não pôde ser gerado; o balcão precisa tratar." : ""}`
      : `Agendou online${autoConfirm ? " (confirmado)" : " (aguardando confirmação do balcão)"}.`,
  });

  // Aviso "appointment_request": um agendamento online que NÃO é autoconfirmado é
  // um pedido aguardando ação do balcão. Leque por capability (agenda.view) para a
  // equipe da unidade (helper do INC302); autoconfirmado não gera pedido. A reserva
  // de pré-pagamento não vira pedido do balcão (o paciente é quem precisa pagar).
  if (!autoConfirm && !prepay) {
    await emitNotificationByCap({
      companyId,
      clinicId,
      event: "appointment_request",
      title: "Novo pedido de agendamento",
      body: `${data.name.trim()} agendou online e aguarda confirmação do balcão.`,
      href: "/agenda",
      entityType: "appointment",
      entityId: appt.id,
      dedupeKey: `appointment_request:${appt.id}`,
    });
  }
  // Reserva de pré-pagamento sem link gerado: o paciente não consegue pagar
  // sozinho, então o balcão precisa gerar/cobrar manualmente (ou liberar o
  // horário). Mesmo leque de "pedido de agendamento" para a equipe da unidade.
  if (prepay && linkFailed) {
    await emitNotificationByCap({
      companyId,
      clinicId,
      event: "appointment_request",
      title: "Pré-pagamento online sem link",
      body: `${data.name.trim()} agendou online com pré-pagamento, mas o link não pôde ser gerado. Gere a cobrança ou libere o horário.`,
      href: "/agenda",
      entityType: "appointment",
      entityId: appt.id,
      dedupeKey: `prepay_link_failed:${appt.id}`,
    });
  }

  revalidatePath("/agenda");
  revalidatePath("/dashboard");
  redirect(`/consulta/${token}?novo=1`);
}

// --- Autoatendimento do paciente pelo token (/consulta/<token>) -------------

async function loadApptByToken(token: string) {
  const rows = await db
    .select({ id: appointments.id, companyId: appointments.companyId, clinicId: appointments.clinicId, status: appointments.status, doctorId: appointments.doctorId, startsAt: appointments.startsAt, endsAt: appointments.endsAt, patientId: appointments.patientId, patientName: patients.name })
    .from(appointments)
    .innerJoin(patients, eq(appointments.patientId, patients.id))
    .where(eq(appointments.publicToken, token))
    .limit(1);
  return rows[0] ?? null;
}

export type PublicManageState = { error?: string; ok?: string } | undefined;

// Estados a partir dos quais uma transição é válida (derivado de VALID_TRANSITIONS),
// usado como predicado atômico no UPDATE para a baixa online não correr com uma
// ação da clínica (ou um duplo-clique do paciente).
const STATUSES = Object.keys(VALID_TRANSITIONS) as ApptStatus[];
// Confirmação PELO PACIENTE (link público): exclui "pending_payment". A transição
// pending_payment->confirmed é válida no mapa, mas reservada ao webhook do pagamento
// (confirmLinkedAppointment) e ao balcão (que registra o pagamento) — NUNCA ao botão
// do paciente. Sem este recorte, um paciente com reserva de pré-pagamento NÃO PAGA
// podia clicar "Confirmar" no /consulta/<token> e virar pending_payment->confirmed,
// pulando o pré-pagamento (o mesmo furo de receita que o publicBook fecha ao reter a
// reserva). O balcão/webhook seguem confirmando pela via própria (eq status pending_payment).
const CONFIRMABLE_FROM = STATUSES.filter((s) => s !== "pending_payment" && VALID_TRANSITIONS[s].includes("confirmed"));
const CANCELABLE_FROM = STATUSES.filter((s) => VALID_TRANSITIONS[s].includes("canceled"));
// Estados ainda remarcáveis: tudo menos cancelada/realizada. Usado como predicado
// atômico no UPDATE da remarcação (o estado lido antes do lock pode estar velho).
const RESCHEDULABLE_FROM = STATUSES.filter((s) => s !== "canceled" && s !== "done");

// Paciente confirma a própria consulta pelo link.
export async function publicConfirm(formData: FormData): Promise<void> {
  const token = String(formData.get("token") ?? "");
  const a = await loadApptByToken(token);
  if (!a) return;
  // Usa o conjunto RECORTADO (sem pending_payment): o paciente não confirma pelo link
  // uma reserva de pré-pagamento não paga — essa confirmação é do webhook/balcão.
  if (!CONFIRMABLE_FROM.includes(a.status as ApptStatus)) {
    revalidatePath(`/consulta/${token}`);
    return;
  }
  // Confirmação atômica: condiciona ao estado de origem válido (RETURNING). Se a
  // clínica cancelou/realizou entre a leitura e a escrita, não ressuscita para
  // "confirmada"; e só o vencedor registra auditoria/evento (sem duplo-clique).
  const done = await db
    .update(appointments)
    .set({ status: "confirmed" })
    .where(and(eq(appointments.id, a.id), inArray(appointments.status, CONFIRMABLE_FROM)))
    .returning({ id: appointments.id });
  if (!done[0]) {
    revalidatePath(`/consulta/${token}`);
    return;
  }
  await logAudit(ONLINE_ACTOR(a.companyId), { action: "appointment.online_confirm", targetType: "appointment", targetId: a.id, detail: `${a.patientName} confirmou a consulta pelo link.` });
  await logContactEvent({ companyId: a.companyId, clinicId: a.clinicId, patientId: a.patientId, actor: { id: null, name: "Agendamento online" }, kind: "lifecycle", detail: "Confirmou a consulta pelo link." });
  revalidatePath("/agenda");
  revalidatePath(`/consulta/${token}`);
}

// Paciente cancela a própria consulta pelo link.
export async function publicCancel(formData: FormData): Promise<void> {
  const token = String(formData.get("token") ?? "");
  const a = await loadApptByToken(token);
  if (!a) return;
  if (!VALID_TRANSITIONS[a.status as keyof typeof VALID_TRANSITIONS].includes("canceled")) {
    revalidatePath(`/consulta/${token}`);
    return;
  }
  // Cancelamento atômico (RETURNING): só o vencedor dispara os efeitos colaterais.
  // Antes, um duplo-clique (ou corrida com a clínica) rodava toda a cadeia duas
  // vezes — reabrir fila de espera, cancelar cobranças, remover do calendário.
  const done = await db
    .update(appointments)
    .set({ status: "canceled", canceledReason: "Cancelado pelo paciente (online)" })
    .where(and(eq(appointments.id, a.id), inArray(appointments.status, CANCELABLE_FROM)))
    .returning({ id: appointments.id });
  if (!done[0]) {
    revalidatePath(`/consulta/${token}`);
    return;
  }
  // Mesmo cuidado dos demais cancelamentos: se a consulta havia encaixado uma
  // vaga da fila de espera, o paciente volta à lista ativa em vez de sumir.
  await reopenWaitlistForCanceledAppointment(a.companyId, a.id, { id: null, name: "Agendamento online" });
  // Consulta cancelada libera o horário: tira o espelho da agenda do Google.
  await removeAppointmentFromCalendar(a.companyId, a.id);
  // Cancela cobrança(s) aberta(s) vinculada(s): o paciente não deve ser cobrado
  // por um horário que ele mesmo cancelou pelo link (espelho do cancelCharge).
  await cancelOpenChargesForAppointment(a.companyId, a.id, "Consulta cancelada pelo paciente (online)");
  await logAudit(ONLINE_ACTOR(a.companyId), { action: "appointment.online_cancel", targetType: "appointment", targetId: a.id, detail: `${a.patientName} cancelou a consulta pelo link.` });
  await logContactEvent({ companyId: a.companyId, clinicId: a.clinicId, patientId: a.patientId, actor: { id: null, name: "Agendamento online" }, kind: "lifecycle", detail: "Cancelou a consulta pelo link." });
  revalidatePath("/agenda");
  revalidatePath(`/consulta/${token}`);
}

const rescheduleSchema = z.object({ token: z.string().min(1), startsAt: z.string().min(1, "Escolha um novo horário.") });

// Paciente remarca a própria consulta pelo link, respeitando a disponibilidade.
export async function publicReschedule(_prev: PublicManageState, formData: FormData): Promise<PublicManageState> {
  const parsed = rescheduleSchema.safeParse({ token: formData.get("token"), startsAt: formData.get("startsAt") });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  const a = await loadApptByToken(parsed.data.token);
  if (!a || !a.doctorId) return { error: "Não foi possível remarcar." };
  if (a.status === "canceled" || a.status === "done") return { error: "Esta consulta não pode ser remarcada." };

  const start = new Date(parsed.data.startsAt);
  if (Number.isNaN(start.getTime())) return { error: "Horário inválido." };
  // Mantém a duração original quando houver (endsAt - startsAt); senão, padrão.
  // Sem isto, remarcar encolhia a consulta para 30min e liberava a 2a metade do
  // horário para outro paciente (overbooking) e validava a janela errada.
  const originalMin = a.endsAt ? Math.round((a.endsAt.getTime() - a.startsAt.getTime()) / 60000) : 0;
  const duration = originalMin > 0 ? originalMin : DEFAULT_DURATION_MIN;
  const scope: TenantScope = { companyId: a.companyId, clinicId: a.clinicId };
  // Seção crítica: re-check + update do horário sob o advisory lock por
  // profissional, fechando a janela de double-booking na remarcação (spec 7.0).
  const moved = await withDoctorBookingLock(a.doctorId, async (tx) => {
    const check = await checkBooking(scope, { doctorId: a.doctorId!, startsAt: start, durationMin: duration, excludeApptId: a.id });
    if (!check.ok) return { ok: false as const, reason: check.reason };
    // Remarcação atômica: condiciona ao estado ainda remarcável (RETURNING). Se a
    // clínica cancelou/realizou a consulta entre a leitura (loadApptByToken) e esta
    // escrita, não move uma consulta cancelada/atendida para um novo horário — e
    // não dispara os efeitos colaterais (agenda do Google, lembretes, auditoria).
    const upd = await tx
      .update(appointments)
      .set({ startsAt: start, endsAt: new Date(start.getTime() + duration * 60000) })
      .where(and(eq(appointments.id, a.id), inArray(appointments.status, RESCHEDULABLE_FROM)))
      .returning({ id: appointments.id });
    if (!upd[0]) return { ok: false as const, reason: "Esta consulta não pode ser remarcada." };
    return { ok: true as const };
  });
  if (!moved.ok) return { error: moved.reason };
  // Fase 7 §1.4: o novo horário se reflete na agenda do Google do profissional —
  // mesma sincronização que a remarcação interna (appointments.ts) faz. Sem isto,
  // uma remarcação pelo link deixava o evento espelhado parado no horário antigo.
  await syncAppointmentToCalendar(a.companyId, a.id);
  // Remarcou: limpa os lembretes pendentes do horário antigo para recriá-los no novo.
  await clearPendingAppointmentReminders(a.companyId, a.id);
  await logAudit(ONLINE_ACTOR(a.companyId), { action: "appointment.online_reschedule", targetType: "appointment", targetId: a.id, detail: `${a.patientName} remarcou a consulta pelo link.` });
  await logContactEvent({ companyId: a.companyId, clinicId: a.clinicId, patientId: a.patientId, actor: { id: null, name: "Agendamento online" }, kind: "lifecycle", detail: "Remarcou a consulta pelo link." });
  revalidatePath("/agenda");
  revalidatePath(`/consulta/${parsed.data.token}`);
  return { ok: "Consulta remarcada." };
}
