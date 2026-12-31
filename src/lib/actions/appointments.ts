"use server";

import { z } from "zod";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { appointments, patients, users, rooms, services, serviceProfessionals, payments, paymentEvents, insurancePlans } from "@/db/schema";
import { apptStatusEnum } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { checkBooking, withDoctorBookingLock, type BookingTx, VALID_TRANSITIONS, DEFAULT_DURATION_MIN } from "@/lib/availability";
import { resolveWaitlistEntry, reopenWaitlistForAppointment } from "@/lib/waitlist";
import { clearPendingAppointmentReminders } from "@/lib/reminders-server";
import { createProviderCharge, cancelOpenChargesForAppointment } from "@/lib/actions/payments";
import { syncAppointmentToCalendar, removeAppointmentFromCalendar } from "@/lib/calendar/sync";
import { enqueueCapiEvent } from "@/lib/marketing/capi";
import { logAudit } from "@/lib/audit";
import { emitNotification } from "@/lib/notify";
import { okResult, errResult, type FormResult } from "@/lib/form-result";

const createSchema = z.object({
  patientId: z.string().uuid("Selecione um paciente."),
  doctorId: z.string().uuid("Selecione o profissional."),
  startsAt: z.string().min(1, "Escolha um horário."),
  roomId: z.string().uuid().optional(),
  serviceId: z.string().uuid().optional(),
  prepay: z.boolean().optional(),
  reason: z.string().optional(),
  waitlistId: z.string().uuid().optional(),
  // Recorrência (spec 7 / 14.8): série semanal ou quinzenal a partir do primeiro
  // horário, por N ocorrências. "none" = agendamento único.
  repeat: z.enum(["none", "weekly", "biweekly"]).optional(),
  repeatCount: z.coerce.number().int().min(2).max(12).optional(),
});

export type ApptState = { error?: string; ok?: boolean; message?: string } | undefined;

// Todos os estados possíveis, para derivar de VALID_TRANSITIONS o conjunto de
// origens válidas de uma transição (usado como predicado atômico no UPDATE).
const APPT_STATUSES = apptStatusEnum.enumValues;

export async function createAppointment(
  _prev: ApptState,
  formData: FormData,
): Promise<ApptState> {
  const user = await requireUser();
  await assertCap(user, "agenda.view");
  const parsed = createSchema.safeParse({
    patientId: formData.get("patientId"),
    doctorId: formData.get("doctorId"),
    startsAt: formData.get("startsAt"),
    roomId: formData.get("roomId") || undefined,
    serviceId: formData.get("serviceId") || undefined,
    prepay: formData.get("prepay") === "on",
    reason: formData.get("reason") || undefined,
    waitlistId: formData.get("waitlistId") || undefined,
    repeat: formData.get("repeat") || undefined,
    repeatCount: formData.get("repeatCount") || undefined,
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  }

  const start = new Date(parsed.data.startsAt);
  if (Number.isNaN(start.getTime())) return { error: "Data e hora inválidas." };

  // O paciente precisa estar no escopo do usuário; a clínica da consulta herda a do paciente.
  const rows = await db
    .select({ id: patients.id, clinicId: patients.clinicId, payerType: patients.payerType, insurancePlanId: patients.insurancePlanId, lgpdStatus: patients.lgpdStatus })
    .from(patients)
    .where(and(eq(patients.id, parsed.data.patientId), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  const patient = rows[0];
  if (!patient) return { error: "Paciente fora do seu acesso." };
  // Contato anonimizado (LGPD) não aceita NOVO agendamento — é atividade clínica nova
  // num titular apagado, exatamente o que o invariante congela (mesma regra de
  // encaminhamentos/prontuário). O seletor da agenda já o oculta; rede para POST direto.
  if (patient.lgpdStatus === "anonymized") return { error: "Este contato foi anonimizado (LGPD). Não é possível criar novos agendamentos." };

  // O profissional precisa ser um médico da empresa, no escopo do usuário.
  const docRows = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, parsed.data.doctorId), eq(users.companyId, user.companyId), eq(users.role, "doctor")))
    .limit(1);
  if (!docRows[0]) return { error: "Profissional inválido." };

  // A sala (se escolhida) precisa pertencer à clínica do paciente e estar ativa.
  let roomId: string | null = null;
  if (parsed.data.roomId) {
    const roomRows = await db
      .select({ id: rooms.id })
      .from(rooms)
      .where(and(eq(rooms.id, parsed.data.roomId), eq(rooms.clinicId, patient.clinicId), eq(rooms.active, true), tenantFilter(user, rooms.companyId, rooms.clinicId)))
      .limit(1);
    if (!roomRows[0]) return { error: "Sala inválida para esta clínica." };
    roomId = roomRows[0].id;
  }

  // O serviço (se escolhido) define a duração, o preço e a regra de pré-pagamento
  // (spec 14.6). Serviço inativo não aceita novos agendamentos.
  let serviceId: string | null = null;
  let duration = DEFAULT_DURATION_MIN;
  let service: { id: string; name: string; durationMin: number; priceCents: number; insurancePriceCents: number | null; prepayRule: "none" | "optional" | "required" } | null = null;
  if (parsed.data.serviceId) {
    const svcRows = await db
      .select({ id: services.id, name: services.name, durationMin: services.durationMin, priceCents: services.priceCents, insurancePriceCents: services.insurancePriceCents, prepayRule: services.prepayRule, active: services.active })
      .from(services)
      .where(and(eq(services.id, parsed.data.serviceId), eq(services.companyId, user.companyId)))
      .limit(1);
    const svc = svcRows[0];
    if (!svc) return { error: "Serviço inválido." };
    if (!svc.active) return { error: "Este serviço está inativo e não aceita novos agendamentos." };

    // Se o serviço tem profissionais vinculados, o escolhido precisa estar na lista.
    const linked = await db
      .select({ doctorId: serviceProfessionals.doctorId })
      .from(serviceProfessionals)
      .where(eq(serviceProfessionals.serviceId, svc.id));
    if (linked.length > 0 && !linked.some((l) => l.doctorId === parsed.data.doctorId)) {
      return { error: "O profissional escolhido não realiza este serviço." };
    }
    serviceId = svc.id;
    duration = svc.durationMin;
    service = { id: svc.id, name: svc.name, durationMin: svc.durationMin, priceCents: svc.priceCents, insurancePriceCents: svc.insurancePriceCents, prepayRule: svc.prepayRule };
  }

  // Validação de disponibilidade e inserção acontecem juntas sob o advisory lock
  // por profissional (ver withDoctorBookingLock abaixo): spec 7.0 / 14.8, nunca um
  // encaixe impossível, e sem corrida de dupla-reserva entre dois operadores
  // gravando o mesmo horário ao mesmo tempo.

  // Regra de pré-pagamento: "exigido" sempre entra pendente; "opcional" entra
  // pendente se o operador marcou cobrar; sem serviço, a flag manual decide.
  const prepayRequired = service?.prepayRule === "required";
  const prepayOptional = service?.prepayRule === "optional" && parsed.data.prepay === true;
  const prepayManual = !service && parsed.data.prepay === true;
  const pending = prepayRequired || prepayOptional || prepayManual;

  // Monta a lista de horários da série. Sem recorrência, apenas o horário base.
  // Com recorrência, cada ocorrência seguinte é validada isoladamente contra a
  // disponibilidade; conflitos são pulados (relatados), nunca forçados.
  const input = parsed.data;
  const repeat = input.repeat ?? "none";
  const stepDays = repeat === "weekly" ? 7 : repeat === "biweekly" ? 14 : 0;
  const occurrences = repeat === "none" ? 1 : input.repeatCount ?? 2;
  const seriesId = repeat === "none" ? null : crypto.randomUUID();

  // Grava APENAS a linha da consulta (seção crítica do lock). Recebe o executor da
  // transação para que o INSERT aconteça sob o advisory lock por profissional.
  async function insertOccurrenceRow(tx: BookingTx, occStart: Date): Promise<string> {
    const [row] = await tx
      .insert(appointments)
      .values({
        companyId: user.companyId,
        clinicId: patient!.clinicId,
        patientId: patient!.id,
        doctorId: input.doctorId,
        roomId,
        serviceId,
        startsAt: occStart,
        endsAt: new Date(occStart.getTime() + duration * 60 * 1000),
        status: pending ? "pending_payment" : "scheduled",
        reason: input.reason?.trim() || null,
        // Fase 7 §2.2: a consulta herda o tipo de pagador do paciente (particular x
        // convênio) e, se convênio, o plano — a frente de caixa ajusta por consulta.
        payerType: patient!.payerType,
        insurancePlanId: patient!.payerType === "insurance" ? patient!.insurancePlanId : null,
        seriesId,
        // Toda consulta ganha um token de autoatendimento (único por ocorrência),
        // para o paciente abrir /consulta/<token>: confirmar, remarcar, cancelar e
        // adicionar à agenda — não só as agendadas online.
        publicToken: crypto.randomUUID().replace(/-/g, ""),
      })
      .returning({ id: appointments.id });
    return row.id;
  }

  // Efeitos colaterais de cada ocorrência (cobrança, calendário, CAPI). Rodam FORA
  // do lock: não precisam da serialização e envolvem chamadas externas lentas que
  // não podem segurar o advisory lock do profissional.
  async function applyOccurrenceSideEffects(apptId: string): Promise<void> {
    if (pending && service) {
      const amount = patient!.payerType === "insurance" && service.insurancePriceCents != null ? service.insurancePriceCents : service.priceCents;
      if (amount > 0) {
        const [charge] = await db
          .insert(payments)
          .values({
            companyId: user.companyId,
            clinicId: patient!.clinicId,
            patientId: patient!.id,
            appointmentId: apptId,
            description: service.name,
            amountCents: amount,
            method: "pix",
            status: "pending",
          })
          .returning({ id: payments.id });
        // §5.1: toda cobrança gera registro na sua linha do tempo (aqui, o
        // pré-pagamento nasce com o evento de criação, atribuído a quem agendou).
        await db.insert(paymentEvents).values({
          companyId: user.companyId,
          paymentId: charge.id,
          type: "created",
          label: "Cobrança criada (pré-pagamento)",
          detail: `${service.name} · pré-pagamento da consulta`,
          amountCents: amount,
          actorId: user.id,
          actorName: user.name,
        });
        // Fase 4 §3: gera o link real da cobrança no provedor (Asaas) para o
        // pré-pagamento, quando a conta está conectada. O webhook é que confirma.
        await createProviderCharge({
          companyId: user.companyId,
          paymentId: charge.id,
          method: "pix",
          amountCents: amount,
          dueDate: null,
          description: service.name,
        });
      }
    }
    // Fase 7 §1.4: espelha a consulta na agenda do Google do profissional (se conectada).
    await syncAppointmentToCalendar(user.companyId, apptId);
    // Fase 7 §1.5: evento de conversão Schedule para a Meta CAPI (respeita consentimento).
    await enqueueCapiEvent(user.companyId, { eventName: "Schedule", patientId: patient!.id, sourceType: "appointment", sourceId: apptId });
  }

  // Seção crítica única por profissional: re-checa a base e cada ocorrência e grava
  // as linhas sob o advisory lock. A base valida aqui (dentro do lock) para fechar a
  // janela de corrida; conflitos de ocorrências seguintes são pulados (relatados),
  // nunca forçados.
  const locked = await withDoctorBookingLock(input.doctorId, roomId, async (tx) => {
    const baseCheck = await checkBooking(user, { doctorId: input.doctorId, startsAt: start, durationMin: duration, roomId });
    if (!baseCheck.ok) return { ok: false as const, reason: baseCheck.reason };
    const baseId = await insertOccurrenceRow(tx, start);
    const createdIds = [baseId];
    let skipped = 0;
    for (let i = 1; i < occurrences; i++) {
      const occStart = new Date(start.getTime() + i * stepDays * 86400000);
      const occCheck = await checkBooking(user, { doctorId: input.doctorId, startsAt: occStart, durationMin: duration, roomId });
      if (occCheck.ok) {
        createdIds.push(await insertOccurrenceRow(tx, occStart));
      } else {
        skipped++;
      }
    }
    return { ok: true as const, baseId, createdIds, skipped };
  });
  if (!locked.ok) return { error: locked.reason };
  const { baseId, createdIds, skipped } = locked;
  const createdCount = createdIds.length;
  // Efeitos colaterais depois de comitada a seção crítica (lock já liberado).
  // Best-effort por ocorrência: uma falha inesperada numa ocorrência (ex.: o
  // provedor de cobrança fora do ar) NÃO impede as demais nem derruba a série já
  // gravada — as consultas existem e os efeitos (link de cobrança, espelho no
  // calendário, CAPI) são reaplicáveis depois. Mesmo tratamento best-effort já
  // usado para a lista de espera logo abaixo.
  for (const id of createdIds) {
    try {
      await applyOccurrenceSideEffects(id);
    } catch {
      // Silencioso: a consulta está criada; o efeito externo pode ser retentado.
    }
  }

  // Se este agendamento encaixou uma vaga da lista de espera, marca a entrada
  // como atendida (best-effort; não derruba a consulta já criada).
  if (parsed.data.waitlistId) {
    await resolveWaitlistEntry(user, parsed.data.waitlistId, baseId);
    revalidatePath("/agenda/espera");
  }

  revalidatePath("/agenda");
  revalidatePath("/dashboard");
  // O feedback precisa refletir o estado real: com pré-pagamento a consulta nasce
  // "aguardando pagamento", não agendada — o operador não pode achar que já está firmada.
  const pendingNote = pending ? " Aguardando pagamento." : "";
  if (repeat !== "none") {
    const base = `Série criada: ${createdCount} ${createdCount === 1 ? "consulta" : "consultas"}`;
    const skippedNote = skipped > 0 ? ` ${skipped} ${skipped === 1 ? "horário em conflito foi pulado" : "horários em conflito foram pulados"}.` : "";
    return { ok: true, message: `${base}.${skippedNote}${pendingNote}` };
  }
  return { ok: true, message: pending ? "Consulta criada. Aguardando pagamento." : undefined };
}

const statusSchema = z.enum(apptStatusEnum.enumValues);
const MANAGEMENT = new Set(["owner", "admin", "manager"]);

// Resultado das ações de situação da consulta. Antes todas devolviam void tanto no
// sucesso quanto nas falhas silenciosas (transição inválida, override de gestão
// negado, corrida perdida), então o cliente mostrava "sucesso" para algo que não
// aconteceu — ex.: confirmar uma consulta que outra aba acabou de cancelar exibia
// "Consulta confirmada" com a linha ainda cancelada. O resultado deixa o cliente
// dar o retorno certo (regra RBAC+UX: todo caso visível ao usuário).
//   invalid   = transição não permitida a partir do estado atual / dados inválidos
//   forbidden = o papel não tem permissão para esta mudança específica
//   stale     = o estado mudou entre a leitura e a escrita (outra aba/pessoa)
//   notfound  = consulta fora do acesso / inexistente
export type ApptActionResult =
  | { ok: true }
  | { ok: false; reason: "invalid" | "forbidden" | "stale" | "notfound" | "slot_taken" };

// Lê uma consulta no escopo do usuário (ou null). Base de todas as ações 7.2.
async function loadAppt(user: Awaited<ReturnType<typeof requireUser>>, id: string) {
  const rows = await db
    .select({ id: appointments.id, status: appointments.status, doctorId: appointments.doctorId, patientId: appointments.patientId, clinicId: appointments.clinicId, startsAt: appointments.startsAt, endsAt: appointments.endsAt, roomId: appointments.roomId, checkInAt: appointments.checkInAt })
    .from(appointments)
    .where(and(eq(appointments.id, id), tenantFilter(user, appointments.companyId, appointments.clinicId)))
    .limit(1);
  return rows[0] ?? null;
}

// §13 — avisa o PROFISSIONAL quando sua consulta é cancelada/remarcada pela equipe
// (recepção) e não por ele mesmo. Os caminhos do paciente (link) e da IA já avisam
// a agenda.view inteira; o caminho interno não avisava ninguém, então o médico só
// descobria a mudança abrindo a agenda. Aqui é dirigido (um aviso ao dono da
// consulta), não um leque — a equipe que fez a ação já sabe, e não repingamos quem
// agiu (doctorId === actorId). emitNotification revê a cap do evento (agenda.view) do
// destinatário e nunca lança; o aviso é efeito colateral da ação.
async function notifyProfessionalApptChange(args: {
  companyId: string;
  clinicId: string | null;
  doctorId: string | null;
  actorId: string;
  patientId: string;
  event: "appointment_canceled" | "appointment_rescheduled" | "appointment_no_show";
  title: string;
  bodyPrefix: string;
  apptId: string;
  dedupeKey: string;
}): Promise<void> {
  if (!args.doctorId || args.doctorId === args.actorId) return;
  const [pat] = await db.select({ name: patients.name }).from(patients).where(eq(patients.id, args.patientId)).limit(1);
  const who = pat?.name ? ` de ${pat.name}` : "";
  await emitNotification({
    userId: args.doctorId,
    companyId: args.companyId,
    clinicId: args.clinicId,
    event: args.event,
    title: args.title,
    body: `${args.bodyPrefix}${who}.`,
    href: "/agenda",
    entityType: "appointment",
    entityId: args.apptId,
    dedupeKey: args.dedupeKey,
  });
}

function revalidateAppt() {
  revalidatePath("/agenda");
  revalidatePath("/dashboard");
}

export async function setAppointmentStatus(formData: FormData): Promise<ApptActionResult> {
  const user = await requireUser();
  await assertCap(user, "agenda.view");
  const id = String(formData.get("id") ?? "");
  const status = statusSchema.safeParse(formData.get("status"));
  if (!id || !status.success) return { ok: false, reason: "invalid" };

  // Lê o estado atual (no escopo) para validar a transição.
  const cur = await db
    .select({ status: appointments.status })
    .from(appointments)
    .where(and(eq(appointments.id, id), tenantFilter(user, appointments.companyId, appointments.clinicId)))
    .limit(1);
  const current = cur[0]?.status;
  if (!current) return { ok: false, reason: "notfound" };

  // Só transições válidas a partir do estado atual.
  if (!VALID_TRANSITIONS[current].includes(status.data)) return { ok: false, reason: "invalid" };

  // Confirmar um "pendente de pagamento" à mão é um override de gestão; a
  // secretária não força a confirmação antes do pagamento (spec 7.1).
  if (current === "pending_payment" && status.data === "confirmed" && !MANAGEMENT.has(user.role)) {
    return { ok: false, reason: "forbidden" };
  }

  // Reativação de vaga (canceled/no_show -> scheduled, ex.: "Desfazer"). Uma
  // consulta CANCELADA libera a vaga para outras marcações (busyFor exclui
  // canceled); se, entre o cancelamento e o "Desfazer", alguém marcou esse mesmo
  // horário com o mesmo profissional/sala, reativar às cegas criaria
  // duplo-agendamento — o cenário de falha nº1 do cliente. Revalida a vaga sob o
  // lock por profissional (como o reagendamento) antes de reabrir, e recusa com
  // motivo claro se a vaga já foi ocupada. (no_show já bloqueia a vaga, então
  // para ele checkBooking passa — guarda uniforme, no-op seguro.)
  if (status.data === "scheduled") {
    const appt = await loadAppt(user, id);
    if (!appt) return { ok: false, reason: "notfound" };
    if (appt.doctorId && appt.startsAt && appt.endsAt) {
      const durationMin = Math.round((appt.endsAt.getTime() - appt.startsAt.getTime()) / 60000) || DEFAULT_DURATION_MIN;
      const outcome = await withDoctorBookingLock(appt.doctorId, appt.roomId, async (tx) => {
        const check = await checkBooking(user, { doctorId: appt.doctorId!, startsAt: appt.startsAt!, durationMin, roomId: appt.roomId, excludeApptId: appt.id });
        if (!check.ok) return "slot_taken" as const;
        // Condiciona ao estado ainda reativável (lido antes do lock): se outra
        // aba já reabriu/mudou a consulta, casa zero linhas e sai como corrida.
        const upd = await tx
          .update(appointments)
          .set({ status: "scheduled" })
          .where(and(eq(appointments.id, id), tenantFilter(user, appointments.companyId, appointments.clinicId), inArray(appointments.status, ["canceled", "no_show"])))
          .returning({ id: appointments.id });
        return upd[0] ? ("ok" as const) : ("stale" as const);
      });
      revalidateAppt();
      if (outcome === "ok") return { ok: true };
      return { ok: false, reason: outcome };
    }
    // Consulta sem profissional não ocupa a agenda de ninguém: nada a revalidar.
  }

  // Transição atômica: condiciona ao conjunto de estados de origem que permitem
  // ESTE destino (derivado de VALID_TRANSITIONS) + RETURNING. Se o estado mudou
  // entre a leitura e a escrita (outra aba/secretária), não aplica — e, no
  // cancelamento, só o vencedor roda a cadeia de efeitos colaterais (senão um
  // duplo-clique reabria a fila/cancelava cobrança/removia do calendário 2x).
  const fromSet = APPT_STATUSES.filter((s) => VALID_TRANSITIONS[s].includes(status.data));
  const done = await db
    .update(appointments)
    .set({ status: status.data })
    .where(and(eq(appointments.id, id), tenantFilter(user, appointments.companyId, appointments.clinicId), inArray(appointments.status, fromSet)))
    .returning({ id: appointments.id });
  if (!done[0]) {
    revalidateAppt();
    return { ok: false, reason: "stale" };
  }

  // Cancelar aqui também devolve à fila de espera quem havia sido encaixado nesta
  // vaga (mesmo tratamento do cancelAppointment com motivo).
  if (status.data === "canceled") {
    // Paridade de AUDITORIA com cancelAppointment: cancelar por este caminho (mudar
    // o status direto, sem o diálogo de motivo) roda a MESMA cadeia de efeitos
    // (fila/calendário/cobrança), inclusive cancelar cobrança ABERTA do paciente —
    // mas antes não deixava rastro. Um mesmo evento de negócio (cancelamento que
    // anula a cobrança e libera a vaga) ficava auditável por uma porta e invisível
    // pela outra. Sem motivo capturado aqui, registra como o cancelAppointment sem
    // motivo. Só o vencedor do UPDATE condicional (done[0]) chega até aqui.
    await logAudit(
      { id: user.id, name: user.name, companyId: user.companyId },
      { action: "appointment.cancel", targetType: "appointment", targetId: id, detail: "Cancelou uma consulta." },
    );
    await reopenWaitlistForAppointment(user, id);
    // Consulta cancelada libera o horário: tira o espelho da agenda do Google.
    await removeAppointmentFromCalendar(user.companyId, id);
    // E cancela cobrança(s) aberta(s) vinculada(s) — senão o paciente ainda
    // podia ser cobrado por um horário que não existe mais (espelho do cancelCharge).
    await cancelOpenChargesForAppointment(user.companyId, id, "Consulta cancelada");
  }

  // §13: falta registrada avisa o PROFISSIONAL (o horário está livre), em paridade
  // com cancelamento/remarcação (INC1331). O balcão costuma marcar a falta, então o
  // médico só saberia abrindo a agenda; o aviso é dirigido ao dono da consulta e
  // pula quem marcou (actor === doctor). A recuperação de falta (§8) continua pelo
  // motor (sequences.ts varre no_show); este é só o aviso à equipe. Só o vencedor
  // do UPDATE condicional chega aqui.
  if (status.data === "no_show") {
    const appt = await loadAppt(user, id);
    if (appt?.patientId) {
      await notifyProfessionalApptChange({
        companyId: user.companyId,
        clinicId: appt.clinicId,
        doctorId: appt.doctorId,
        actorId: user.id,
        patientId: appt.patientId,
        event: "appointment_no_show",
        title: "Falta registrada",
        bodyPrefix: "O balcão registrou falta na consulta",
        apptId: id,
        dedupeKey: `appointment_no_show:${id}`,
      });
    }
  }

  revalidateAppt();
  return { ok: true };
}

// Variante void para uso como action nativa de <form> (sem JS, ex.: dashboard):
// o resultado é ignorado e a re-renderização já reflete o estado real.
export async function setAppointmentStatusForm(formData: FormData): Promise<void> {
  await setAppointmentStatus(formData);
}

// ---- Cancel with a captured reason (spec 7.2) ---------------------------
export async function cancelAppointment(formData: FormData): Promise<ApptActionResult> {
  const user = await requireUser();
  await assertCap(user, "agenda.view");
  const id = String(formData.get("id") ?? "");
  const reason = String(formData.get("reason") ?? "").trim();
  if (!id) return { ok: false, reason: "invalid" };
  const appt = await loadAppt(user, id);
  if (!appt) return { ok: false, reason: "notfound" };
  if (!VALID_TRANSITIONS[appt.status].includes("canceled")) return { ok: false, reason: "invalid" };

  // Cancelamento atômico (RETURNING): só o vencedor registra auditoria e roda a
  // cadeia de efeitos (fila/calendário/cobrança). Antes, dois cancelamentos
  // simultâneos (duas secretárias, ou duplo-clique) rodavam tudo em dobro.
  const fromSet = APPT_STATUSES.filter((s) => VALID_TRANSITIONS[s].includes("canceled"));
  const done = await db
    .update(appointments)
    .set({ status: "canceled", canceledReason: reason || null })
    .where(and(eq(appointments.id, id), tenantFilter(user, appointments.companyId, appointments.clinicId), inArray(appointments.status, fromSet)))
    .returning({ id: appointments.id });
  if (!done[0]) {
    revalidateAppt();
    return { ok: false, reason: "stale" };
  }

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "appointment.cancel", targetType: "appointment", detail: reason ? `Cancelou uma consulta: ${reason}` : "Cancelou uma consulta." },
  );
  // Se esta consulta havia encaixado uma vaga da fila de espera, devolve o
  // paciente à lista ativa — senão ele sumiria da fila sem ter sido atendido.
  await reopenWaitlistForAppointment(user, id);
  // Consulta cancelada libera o horário: tira o espelho da agenda do Google.
  await removeAppointmentFromCalendar(user.companyId, id);
  // Cancela cobrança(s) aberta(s) vinculada(s) para o paciente não ser cobrado
  // por um horário cancelado (espelho do cancelCharge, que já libera a consulta).
  await cancelOpenChargesForAppointment(user.companyId, id, reason ? `Consulta cancelada: ${reason}` : "Consulta cancelada");
  await notifyProfessionalApptChange({
    companyId: user.companyId,
    clinicId: appt.clinicId ?? null,
    doctorId: appt.doctorId,
    actorId: user.id,
    patientId: appt.patientId,
    event: "appointment_canceled",
    title: "Consulta cancelada",
    bodyPrefix: "A equipe cancelou uma consulta sua",
    apptId: id,
    dedupeKey: `appointment_canceled:${id}`,
  });
  revalidateAppt();
  return { ok: true };
}

// ---- Reschedule (validated against availability/conflicts) --------------
const rescheduleSchema = z.object({
  id: z.string().uuid(),
  startsAt: z.string().min(1, "Escolha um horário."),
  roomId: z.string().uuid().optional(),
});

export async function rescheduleAppointment(_prev: ApptState, formData: FormData): Promise<ApptState> {
  const user = await requireUser();
  await assertCap(user, "agenda.view");
  const parsed = rescheduleSchema.safeParse({
    id: formData.get("id"),
    startsAt: formData.get("startsAt"),
    roomId: formData.get("roomId") || undefined,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };

  const appt = await loadAppt(user, parsed.data.id);
  if (!appt) return { error: "Consulta fora do seu acesso." };
  if (appt.status === "done" || appt.status === "canceled") return { error: "Esta consulta não pode ser reagendada." };
  if (!appt.doctorId) return { error: "A consulta não tem profissional para validar o horário." };

  const start = new Date(parsed.data.startsAt);
  if (Number.isNaN(start.getTime())) return { error: "Data e hora inválidas." };

  let roomId: string | null = appt.roomId;
  if (parsed.data.roomId !== undefined) roomId = parsed.data.roomId || null;

  // Preserva a DURAÇÃO real da consulta ao remarcar. Antes fixava em
  // DEFAULT_DURATION_MIN (30min): uma consulta de serviço mais longo (ex.: 60min)
  // encolhia para 30 ao ser remarcada, e a validação de conflito só checava um
  // intervalo de 30min, deixando remarcar para uma brecha que não comporta a
  // consulta inteira (overbooking).
  const durationMin =
    appt.startsAt && appt.endsAt
      ? Math.round((appt.endsAt.getTime() - appt.startsAt.getTime()) / 60000) || DEFAULT_DURATION_MIN
      : DEFAULT_DURATION_MIN;

  // Reagendável = qualquer estado menos concluída/cancelada (mesma regra do check
  // pré-lock acima e do caminho público publicReschedule).
  const RESCHEDULABLE_FROM = APPT_STATUSES.filter((s) => s !== "done" && s !== "canceled");

  // Seção crítica sob o advisory lock por profissional: re-check + update do horário
  // juntos, para que duas remarcações concorrentes não caiam no mesmo horário livre.
  const moved = await withDoctorBookingLock(appt.doctorId, roomId, async (tx) => {
    const check = await checkBooking(user, { doctorId: appt.doctorId!, startsAt: start, durationMin, roomId, excludeApptId: appt.id });
    if (!check.ok) return { ok: false as const, reason: check.reason };
    // Condiciona o movimento ao estado AINDA reagendável (RETURNING): o status foi
    // lido antes do lock (loadAppt); se outra aba/secretária cancelou ou concluiu a
    // consulta nesse intervalo, o UPDATE casa zero linhas e saímos sem mover nem
    // disparar os efeitos — senão uma consulta cancelada ganhava um novo horário e
    // voltava a ser espelhada no calendário do Google (ressuscitada).
    const upd = await tx
      .update(appointments)
      .set({ startsAt: start, endsAt: new Date(start.getTime() + durationMin * 60 * 1000), roomId })
      .where(and(eq(appointments.id, appt.id), tenantFilter(user, appointments.companyId, appointments.clinicId), inArray(appointments.status, RESCHEDULABLE_FROM)))
      .returning({ id: appointments.id });
    if (!upd[0]) return { ok: false as const, reason: "Esta consulta não pode ser reagendada." };
    return { ok: true as const };
  });
  if (!moved.ok) return { error: moved.reason };

  // Fase 7 §1.4: o novo horário se reflete na agenda do Google do profissional.
  await syncAppointmentToCalendar(user.companyId, appt.id);

  // Lembretes pendentes foram agendados para (horário ANTIGO - offset): depois do
  // reagendamento ficariam fora de hora. Limpa os pendentes para o enfileirador
  // recriá-los no horário certo (helper compartilhado por todos os caminhos de
  // remarcação — interno, online, IA).
  await clearPendingAppointmentReminders(user.companyId, appt.id);

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    // start é um horário FLUTUANTE (parede da clínica gravada como UTC). Fixa
    // timeZone:"UTC" para exibir os dígitos crus (= hora de parede SP), robusto ao
    // fuso do servidor; sem isto só acerta porque o servidor roda em UTC e um
    // deploy em outro fuso registraria na trilha o horário errado (paridade com o
    // caminho da IA e com os textos ao paciente, vide INC400).
    { action: "appointment.reschedule", targetType: "appointment", detail: `Reagendou uma consulta para ${start.toLocaleString("pt-BR", { timeZone: "UTC", dateStyle: "short", timeStyle: "short" })}.` },
  );
  // start é flutuante (parede SP gravada em UTC): timeZone:"UTC" mostra os dígitos
  // crus. dedupeKey inclui o novo horário para que remarcar de novo avise outra vez,
  // mas um duplo-clique no mesmo horário não gere dois avisos (espelho do link).
  const novoHorario = start.toLocaleString("pt-BR", { timeZone: "UTC", dateStyle: "short", timeStyle: "short" });
  await notifyProfessionalApptChange({
    companyId: user.companyId,
    clinicId: appt.clinicId ?? null,
    doctorId: appt.doctorId,
    actorId: user.id,
    patientId: appt.patientId,
    event: "appointment_rescheduled",
    title: "Consulta remarcada",
    bodyPrefix: `A equipe remarcou para ${novoHorario} uma consulta sua`,
    apptId: appt.id,
    dedupeKey: `appointment_rescheduled:${appt.id}:${start.getTime()}`,
  });
  revalidateAppt();
  return { ok: true };
}

// ---- Check-in / arrival -------------------------------------------------
export async function setCheckIn(formData: FormData): Promise<ApptActionResult> {
  const user = await requireUser();
  await assertCap(user, "agenda.view");
  const id = String(formData.get("id") ?? "");
  if (!id) return { ok: false, reason: "invalid" };
  const appt = await loadAppt(user, id);
  if (!appt) return { ok: false, reason: "notfound" };
  // Chegada numa consulta já cancelada/falta não faz sentido (antes devolvia void e
  // o cliente mostrava "Chegada registrada" para algo que não gravou).
  if (appt.status === "canceled" || appt.status === "no_show") return { ok: false, reason: "invalid" };
  // Condiciona a escrita ao status AINDA registrável (não cancelada/falta), em vez de
  // confiar só no status lido acima (anterior à escrita). Sem isto, um cancelamento/
  // falta concorrente (outra aba/secretária) entre o load e o UPDATE deixava a chegada
  // (checkInAt) cair numa consulta já morta — um registro contraditório (cancelada,
  // porém "chegou"), que a chegada em um toque e a grade do dia exibem. Espelha o
  // padrão condicional (inArray no status) das demais mutações deste módulo.
  const CHECKINABLE = APPT_STATUSES.filter((s) => s !== "canceled" && s !== "no_show");
  // Primeira chegada vence (isNull(checkInAt)): o horário de chegada é QUANDO o
  // paciente chegou. Sem este termo, um segundo toque em "chegada" (duplo-clique,
  // ou outra secretária) sobrescrevia o checkInAt já gravado por um horário mais
  // tarde, perdendo a chegada real que a chegada em um toque e a grade do dia exibem.
  // Não há caminho que limpe o checkInAt aqui, então o guard só evita o reescrever.
  const done = await db
    .update(appointments)
    .set({ checkInAt: new Date() })
    .where(and(eq(appointments.id, id), tenantFilter(user, appointments.companyId, appointments.clinicId), inArray(appointments.status, CHECKINABLE), isNull(appointments.checkInAt)))
    .returning({ id: appointments.id });
  revalidateAppt();
  // Gravou agora, ou já estava registrada (re-toque idempotente): sucesso. Zero
  // linhas sem chegada prévia = a consulta virou cancelada/falta entre a leitura e
  // a escrita (outra aba/pessoa): não registrou, avisa em vez de dizer "registrada".
  if (done[0] || appt.checkInAt) return { ok: true };
  return { ok: false, reason: "stale" };
}

// ---- Faturamento: particular x convênio por consulta (Fase 7 §2.2) -------
export async function setAppointmentInsurance(_prev: FormResult, formData: FormData): Promise<FormResult> {
  const user = await requireUser();
  await assertCap(user, "agenda.view");
  const id = String(formData.get("id") ?? "");
  if (!id) return errResult("Consulta inválida.");
  const appt = await loadAppt(user, id);
  if (!appt) return errResult("Consulta fora do seu acesso.");
  const payerType = String(formData.get("payerType") ?? "private") === "insurance" ? "insurance" : "private";

  if (payerType === "private") {
    await db
      .update(appointments)
      .set({ payerType: "private", insurancePlanId: null, authorizationCode: null })
      .where(and(eq(appointments.id, id), tenantFilter(user, appointments.companyId, appointments.clinicId)));
  } else {
    const planId = String(formData.get("insurancePlanId") ?? "") || null;
    let validPlan: string | null = null;
    if (planId) {
      const r = await db
        .select({ id: insurancePlans.id })
        .from(insurancePlans)
        .where(and(eq(insurancePlans.id, planId), eq(insurancePlans.companyId, user.companyId)))
        .limit(1);
      if (r[0]) validPlan = r[0].id;
    }
    await db
      .update(appointments)
      .set({ payerType: "insurance", insurancePlanId: validPlan, authorizationCode: String(formData.get("authorizationCode") ?? "").trim() || null })
      .where(and(eq(appointments.id, id), tenantFilter(user, appointments.companyId, appointments.clinicId)));
  }
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "appointment.insurance", targetType: "appointment", targetId: id, detail: `Marcou a consulta como ${payerType === "insurance" ? "convênio" : "particular"}.` },
  );
  revalidateAppt();
  return okResult(`Faturamento salvo: ${payerType === "insurance" ? "convênio" : "particular"}.`);
}

// ---- Administrative note ------------------------------------------------
export async function setAppointmentNote(_prev: FormResult, formData: FormData): Promise<FormResult> {
  const user = await requireUser();
  await assertCap(user, "agenda.view");
  const id = String(formData.get("id") ?? "");
  if (!id) return errResult("Consulta inválida.");
  const appt = await loadAppt(user, id);
  if (!appt) return errResult("Consulta fora do seu acesso.");
  const note = String(formData.get("note") ?? "").trim();
  await db
    .update(appointments)
    .set({ adminNote: note || null })
    .where(and(eq(appointments.id, id), tenantFilter(user, appointments.companyId, appointments.clinicId)));
  revalidateAppt();
  return okResult(note ? "Nota salva." : "Nota removida.");
}
