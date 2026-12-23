import "server-only";
import { and, eq, inArray, lte, gte, gt, asc, isNotNull, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  automationJobs,
  reminderRules,
  appointments,
  encounters,
  patients,
  users,
  services,
  clinics,
  payments,
  paymentEvents,
  contactEvents,
  waConversations,
  waMessages,
  whatsappChannels,
  tasks,
  teamMembers,
} from "@/db/schema";
import { providerSend } from "@/lib/whatsapp/provider";
import { patientSelfServiceUrl, clinicBookingUrl } from "@/lib/app-url";
import { isWithinBusinessHours, nextBusinessOpening } from "@/lib/business-hours";
import { enqueueAutomationEnrollments, processSequenceStep } from "@/lib/automation/sequences";
import { processCampaigns } from "@/lib/automation/campaigns";
import { emitNotification } from "@/lib/notify";

/**
 * Fase 5 — Motor de automação ao vivo, apoiado no Postgres (sem worker separado).
 * Um "tick" (chamado por um cron do sistema/pm2 apontando para um endpoint, ou
 * direto nos testes) faz duas coisas:
 *   1) enfileira o que venceu (ex.: lembretes de consulta no horário configurado);
 *   2) processa os trabalhos vencidos (envia, registra execução, repete com recuo).
 * A chave idempotente (dedupeKey, única por empresa) garante que o mesmo lembrete
 * nunca é enfileirado/enviado duas vezes, mesmo sob reinícios ou ticks repetidos.
 * O horário "agora" é injetável para os testes exercitarem o tempo de ponta a ponta.
 */

const ACTIVE_APPT_STATUSES = ["scheduled", "confirmed", "pending_payment"] as const;

// Preenche o template do lembrete com os dados reais (nunca inventa).
export function renderTemplate(tpl: string, vars: Record<string, string>): string {
  return tpl.replace(/\{(\w+)\}/g, (_m, k) => vars[k] ?? `{${k}}`);
}

function fmtDate(d: Date): string {
  return new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit" }).format(d);
}
function fmtTime(d: Date): string {
  return new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" }).format(d);
}

type EnqueueResult = { enqueued: number };

// (1) Enfileira lembretes de consulta vencidos. Para cada regra de lembrete ativa
// e cada consulta ativa cuja "hora de enviar" (início - offset) já passou mas o
// início ainda não, cria um trabalho idempotente. Janela de segurança: só
// enfileira lembretes cujo horário de envio está dentro das últimas 48h (não
// ressuscita lembretes muito antigos).
export async function enqueueDueReminders(now: Date): Promise<EnqueueResult> {
  let enqueued = 0;
  const rules = await db
    .select()
    .from(reminderRules)
    .where(and(eq(reminderRules.type, "appointment"), eq(reminderRules.enabled, true)));
  if (rules.length === 0) return { enqueued };

  const horizonBack = new Date(now.getTime() - 48 * 3600 * 1000);

  for (const rule of rules) {
    // Consultas futuras (início ainda à frente) da empresa/clínica da regra.
    const conds = [eq(appointments.companyId, rule.companyId), inArray(appointments.status, [...ACTIVE_APPT_STATUSES]), gte(appointments.startsAt, now)];
    if (rule.clinicId) conds.push(eq(appointments.clinicId, rule.clinicId));
    const appts = await db
      .select({ id: appointments.id, clinicId: appointments.clinicId, startsAt: appointments.startsAt, serviceId: appointments.serviceId })
      .from(appointments)
      .where(and(...conds));

    for (const appt of appts) {
      // Escopo por serviço: regra específica só vale para os serviços listados.
      if (rule.serviceScope.length > 0 && (!appt.serviceId || !rule.serviceScope.includes(appt.serviceId))) continue;
      for (const offset of rule.offsetsHours) {
        const sendAt = new Date(appt.startsAt.getTime() - offset * 3600 * 1000);
        // Só enfileira o que já venceu (sendAt <= agora) e não é antigo demais.
        if (sendAt > now || sendAt < horizonBack) continue;
        const dedupeKey = `reminder.appointment:${appt.id}:${offset}:${rule.id}`;
        const res = await db
          .insert(automationJobs)
          .values({
            companyId: rule.companyId,
            clinicId: appt.clinicId,
            kind: "reminder.appointment",
            runAt: sendAt,
            dedupeKey,
            refType: "appointment",
            refId: appt.id,
            payload: { ruleId: rule.id, offset },
          })
          .onConflictDoNothing({ target: [automationJobs.companyId, automationJobs.dedupeKey] })
          .returning({ id: automationJobs.id });
        if (res.length > 0) enqueued++;
      }
    }
  }
  return { enqueued };
}

// (1b) Enfileira avisos de retorno vencidos (§2.3). Para cada regra de retorno
// ativa e cada atendimento ASSINADO com "retorno em N dias", o prazo do retorno é
// happenedAt + N dias; o aviso é enviado quando (prazo - offset) já passou. Só
// avisa se o paciente ainda NÃO reagendou (sem consulta ativa marcada após o
// atendimento) e enquanto o prazo é recente (janela de 14 dias após o prazo),
// para não ressuscitar retornos antigos. Idempotente por atendimento+regra.
export async function enqueueDueReturns(now: Date): Promise<EnqueueResult> {
  let enqueued = 0;
  const rules = await db
    .select()
    .from(reminderRules)
    .where(and(eq(reminderRules.type, "return"), eq(reminderRules.enabled, true)));
  if (rules.length === 0) return { enqueued };

  for (const rule of rules) {
    const offset = rule.offsetsHours[0] ?? 0; // retorno usa um único horário
    const conds = [eq(encounters.companyId, rule.companyId), eq(encounters.status, "signed"), isNotNull(encounters.returnInDays)];
    if (rule.clinicId) conds.push(eq(encounters.clinicId, rule.clinicId));
    const encs = await db
      .select({ id: encounters.id, patientId: encounters.patientId, clinicId: encounters.clinicId, happenedAt: encounters.happenedAt, returnInDays: encounters.returnInDays })
      .from(encounters)
      .where(and(...conds));

    for (const e of encs) {
      if (!e.returnInDays) continue;
      const dueAt = new Date(e.happenedAt.getTime() + e.returnInDays * 24 * 3600 * 1000);
      const sendAt = new Date(dueAt.getTime() - offset * 3600 * 1000);
      if (sendAt > now) continue; // ainda não chegou a hora de avisar
      if (now.getTime() > dueAt.getTime() + 14 * 24 * 3600 * 1000) continue; // muito vencido

      // Paciente já reagendou o retorno? (consulta ativa marcada após o atendimento)
      const future = await db
        .select({ id: appointments.id })
        .from(appointments)
        .where(and(eq(appointments.companyId, rule.companyId), eq(appointments.patientId, e.patientId), inArray(appointments.status, [...ACTIVE_APPT_STATUSES]), gt(appointments.startsAt, e.happenedAt)))
        .limit(1);
      if (future.length > 0) continue;

      const dedupeKey = `reminder.return:${e.id}:${rule.id}`;
      const res = await db
        .insert(automationJobs)
        .values({
          companyId: rule.companyId,
          clinicId: e.clinicId,
          kind: "reminder.return",
          runAt: sendAt,
          dedupeKey,
          refType: "encounter",
          refId: e.id,
          payload: { ruleId: rule.id },
        })
        .onConflictDoNothing({ target: [automationJobs.companyId, automationJobs.dedupeKey] })
        .returning({ id: automationJobs.id });
      if (res.length > 0) enqueued++;
    }
  }
  return { enqueued };
}

// (1c) Enfileira felicitações de aniversário (§2.4). Para cada regra de
// aniversário ativa, encontra os contatos cujo dia/mês de nascimento é HOJE (no
// fuso da clínica, America/Sao_Paulo) e enfileira um trabalho por contato. A
// chave idempotente inclui o ANO, então dispara uma vez por ano, mesmo com ticks
// repetidos ao longo do dia.
export async function enqueueDueBirthdays(now: Date): Promise<EnqueueResult> {
  let enqueued = 0;
  const rules = await db
    .select()
    .from(reminderRules)
    .where(and(eq(reminderRules.type, "birthday"), eq(reminderRules.enabled, true)));
  if (rules.length === 0) return { enqueued };

  // Dia de hoje no fuso de Brasília (en-CA dá "YYYY-MM-DD").
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const [year, month, day] = parts.split("-").map((s) => parseInt(s, 10));

  for (const rule of rules) {
    const conds = [
      eq(patients.companyId, rule.companyId),
      isNotNull(patients.birthDate),
      sql`extract(month from ${patients.birthDate}) = ${month}`,
      sql`extract(day from ${patients.birthDate}) = ${day}`,
    ];
    if (rule.clinicId) conds.push(eq(patients.clinicId, rule.clinicId));
    const pats = await db
      .select({ id: patients.id, clinicId: patients.clinicId })
      .from(patients)
      .where(and(...conds));

    for (const p of pats) {
      const dedupeKey = `reminder.birthday:${p.id}:${year}:${rule.id}`;
      const res = await db
        .insert(automationJobs)
        .values({
          companyId: rule.companyId,
          clinicId: p.clinicId,
          kind: "reminder.birthday",
          runAt: now,
          dedupeKey,
          refType: "patient",
          refId: p.id,
          payload: { ruleId: rule.id },
        })
        .onConflictDoNothing({ target: [automationJobs.companyId, automationJobs.dedupeKey] })
        .returning({ id: automationJobs.id });
      if (res.length > 0) enqueued++;
    }
  }
  return { enqueued };
}

// Canal de WhatsApp conectado da empresa (para disparar o envio). null = nenhum.
export async function connectedChannel(companyId: string): Promise<{ id: string; mode: string; phoneNumberId: string | null } | null> {
  const [c] = await db
    .select({ id: whatsappChannels.id, mode: whatsappChannels.mode, phoneNumberId: whatsappChannels.phoneNumberId })
    .from(whatsappChannels)
    .where(and(eq(whatsappChannels.companyId, companyId), eq(whatsappChannels.status, "connected")))
    .limit(1);
  return c ?? null;
}

// Garante uma conversa para o paciente (reaproveita a existente, senão cria uma).
export async function ensureConversation(companyId: string, clinicId: string, channelId: string, patient: { id: string; name: string; phone: string }): Promise<string | null> {
  const [existing] = await db
    .select({ id: waConversations.id })
    .from(waConversations)
    .where(and(eq(waConversations.companyId, companyId), eq(waConversations.patientId, patient.id)))
    .limit(1);
  if (existing) return existing.id;
  const [created] = await db
    .insert(waConversations)
    .values({ companyId, clinicId, channelId, patientId: patient.id, contactName: patient.name, phone: patient.phone, lastMessageAt: new Date() })
    .returning({ id: waConversations.id });
  return created?.id ?? null;
}

type ProcessResult = { processed: number; sent: number; failed: number; skipped: number; deferred: number };

// Horário comercial + fuso da clínica do trabalho (§2.5). Sem clínica/quadro,
// devolve null → sem restrição de horário (envia).
async function clinicWindow(clinicId: string | null): Promise<{ hours: Parameters<typeof isWithinBusinessHours>[0]; tz: string } | null> {
  if (!clinicId) return null;
  const [c] = await db.select({ businessHours: clinics.businessHours, timezone: clinics.timezone }).from(clinics).where(eq(clinics.id, clinicId)).limit(1);
  if (!c) return null;
  return { hours: c.businessHours, tz: c.timezone || "America/Sao_Paulo" };
}

// Avisa quem administra que um trabalho agendado falhou de vez (§6.2). Entrega um
// aviso no app (evento automation_error) a cada dono/admin ativo da empresa, com o
// tipo e o motivo — a falha persistente nunca passa despercebida.
async function surfaceJobFailure(job: typeof automationJobs.$inferSelect, errMsg: string): Promise<void> {
  try {
    const admins = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.companyId, job.companyId), inArray(users.role, ["owner", "admin"]), eq(users.active, true)));
    for (const a of admins) {
      await emitNotification({
        userId: a.id,
        companyId: job.companyId,
        clinicId: job.clinicId,
        event: "automation_error",
        title: "Uma automação falhou",
        body: `Trabalho "${job.kind}" falhou após ${job.maxAttempts} tentativas: ${errMsg}`,
        href: "/automacoes/execucoes",
        entityType: "automation_job",
        entityId: job.id,
        dedupeKey: `automation_error:${job.id}`,
      });
    }
  } catch {
    // silencioso: o aviso é um efeito colateral, não a operação.
  }
}

// (2) Processa os trabalhos vencidos. Pega os pendentes com runAt <= agora, executa
// por tipo, marca done/skipped/failed e registra a execução. Em falha, incrementa
// as tentativas; ao esgotar maxAttempts, marca failed (o erro fica visível).
export async function processDueJobs(now: Date, limit = 100): Promise<ProcessResult> {
  const out: ProcessResult = { processed: 0, sent: 0, failed: 0, skipped: 0, deferred: 0 };
  const due = await db
    .select()
    .from(automationJobs)
    .where(and(eq(automationJobs.status, "pending"), lte(automationJobs.runAt, now)))
    .orderBy(asc(automationJobs.runAt))
    .limit(limit);

  for (const job of due) {
    // Horário comercial (§2.5): fora da janela da clínica, adia o lembrete para a
    // próxima abertura em vez de enviar de madrugada — exceto o lembrete de
    // consulta, que nunca é adiado para depois do início da própria consulta
    // (melhor um lembrete fora de hora do que nenhum).
    const win = job.kind.startsWith("reminder.") ? await clinicWindow(job.clinicId) : null;
    if (win && !isWithinBusinessHours(win.hours, win.tz, now)) {
      const next = nextBusinessOpening(win.hours, win.tz, now);
      let defer = next.getTime() > now.getTime();
      if (defer && job.kind === "reminder.appointment" && job.refId) {
        const [appt] = await db.select({ startsAt: appointments.startsAt }).from(appointments).where(eq(appointments.id, job.refId)).limit(1);
        if (appt && next.getTime() >= appt.startsAt.getTime()) defer = false; // adiar passaria da consulta
      }
      if (defer) {
        out.deferred++;
        await db.update(automationJobs).set({ runAt: next, updatedAt: now, lastError: "adiado para o horário comercial" }).where(eq(automationJobs.id, job.id));
        continue;
      }
    }
    out.processed++;
    try {
      if (job.kind === "reminder.appointment") {
        const r = await runAppointmentReminder(job, now);
        if (r === "sent") out.sent++;
        else out.skipped++;
        await db.update(automationJobs).set({ status: r === "sent" ? "done" : "skipped", processedAt: now, updatedAt: now, lastError: r === "sent" ? null : "não aplicável (sem canal/telefone/consulta)" }).where(eq(automationJobs.id, job.id));
      } else if (job.kind === "reminder.return") {
        const r = await runReturnReminder(job, now);
        if (r === "sent") out.sent++;
        else out.skipped++;
        await db.update(automationJobs).set({ status: r === "sent" ? "done" : "skipped", processedAt: now, updatedAt: now, lastError: r === "sent" ? null : "não aplicável (sem canal/telefone, ou já reagendou)" }).where(eq(automationJobs.id, job.id));
      } else if (job.kind === "reminder.birthday") {
        const r = await runBirthdayReminder(job, now);
        if (r === "sent") out.sent++;
        else out.skipped++;
        await db.update(automationJobs).set({ status: r === "sent" ? "done" : "skipped", processedAt: now, updatedAt: now, lastError: r === "sent" ? null : "não aplicável (sem canal/telefone/consentimento)" }).where(eq(automationJobs.id, job.id));
      } else if (job.kind === "sequence.step") {
        const r = await processSequenceStep(job, now);
        if (r === "sent") out.sent++;
        else out.skipped++;
        await db.update(automationJobs).set({ status: "done", processedAt: now, updatedAt: now }).where(eq(automationJobs.id, job.id));
      } else if (job.kind === "message.scheduled") {
        const r = await runScheduledMessage(job, now);
        if (r === "sent") out.sent++;
        else out.skipped++;
        await db.update(automationJobs).set({ status: r === "sent" ? "done" : "skipped", processedAt: now, updatedAt: now, lastError: r === "sent" ? null : "não enviada (conversa removida, sem canal/telefone, opt-out ou janela de 24h fechada no disparo)" }).where(eq(automationJobs.id, job.id));
      } else {
        // Tipo ainda não suportado: marca skipped para não retê-lo.
        out.skipped++;
        await db.update(automationJobs).set({ status: "skipped", processedAt: now, updatedAt: now, lastError: `tipo não suportado: ${job.kind}` }).where(eq(automationJobs.id, job.id));
      }
    } catch (e) {
      const attempts = job.attempts + 1;
      const giveUp = attempts >= job.maxAttempts;
      out.failed++;
      const errMsg = e instanceof Error ? e.message : String(e);
      // Recuo exponencial simples: próxima tentativa em 2^attempts minutos.
      const nextRun = new Date(now.getTime() + Math.pow(2, attempts) * 60 * 1000);
      await db
        .update(automationJobs)
        .set({ status: giveUp ? "failed" : "pending", attempts, runAt: giveUp ? job.runAt : nextRun, lastError: errMsg, updatedAt: now })
        .where(eq(automationJobs.id, job.id));
      // Ao esgotar as tentativas (§6.2), a falha não some em silêncio: vira um aviso
      // no app para quem administra, com o motivo, para que alguém possa agir.
      if (giveUp) await surfaceJobFailure(job, errMsg);
    }
  }
  return out;
}

// Executa um lembrete de consulta: monta o texto, envia pelo WhatsApp e registra.
// Retorna "sent" ou "skipped" (sem canal/telefone/consulta cancelada).
async function runAppointmentReminder(job: typeof automationJobs.$inferSelect, now: Date): Promise<"sent" | "skipped"> {
  if (!job.refId) return "skipped";
  const [appt] = await db
    .select({
      id: appointments.id,
      status: appointments.status,
      startsAt: appointments.startsAt,
      clinicId: appointments.clinicId,
      patientId: appointments.patientId,
      doctorId: appointments.doctorId,
      serviceId: appointments.serviceId,
      publicToken: appointments.publicToken,
    })
    .from(appointments)
    .where(eq(appointments.id, job.refId))
    .limit(1);
  // Consulta sumiu/cancelada: não faz sentido lembrar.
  if (!appt || !["scheduled", "confirmed", "pending_payment"].includes(appt.status)) return "skipped";

  const [patient] = appt.patientId
    ? await db.select({ id: patients.id, name: patients.name, phone: patients.phone, consent: patients.consentStatus }).from(patients).where(eq(patients.id, appt.patientId)).limit(1)
    : [undefined];
  if (!patient || !patient.phone) return "skipped";
  if (patient.consent === "withdrawn") return "skipped"; // opt-out respeitado

  const ruleId = String((job.payload as { ruleId?: string }).ruleId ?? "");
  const [rule] = ruleId ? await db.select().from(reminderRules).where(eq(reminderRules.id, ruleId)).limit(1) : [undefined];
  // Regra de canal (§2.5): só o WhatsApp oficial está disponível; uma regra em
  // outro canal (SMS/e-mail) é respeitada não enviando por aqui.
  if (rule && rule.channel !== "whatsapp") return "skipped";
  const template = rule?.template || "Olá {paciente}! Lembrete da sua consulta em {data} às {hora}.";

  const [doctor] = appt.doctorId ? await db.select({ name: users.name }).from(users).where(eq(users.id, appt.doctorId)).limit(1) : [undefined];
  const [service] = appt.serviceId ? await db.select({ name: services.name }).from(services).where(eq(services.id, appt.serviceId)).limit(1) : [undefined];
  const [clinic] = appt.clinicId ? await db.select({ name: clinics.name }).from(clinics).where(eq(clinics.id, appt.clinicId)).limit(1) : [undefined];

  let body = renderTemplate(template, {
    paciente: patient.name,
    data: fmtDate(appt.startsAt),
    hora: fmtTime(appt.startsAt),
    profissional: doctor?.name ?? "",
    servico: service?.name ?? "consulta",
    clinica: clinic?.name ?? "",
  });

  // Confirmação com um toque (§2.2): quando a regra liga o oneTapConfirm, a
  // mensagem explica como responder. A resposta é tratada deterministicamente
  // no webhook de entrada (reminder-reply). Só acrescenta se o modelo já não
  // instrui a responder, para não duplicar.
  if (rule?.oneTapConfirm !== false) {
    if (!/\bSIM\b|responda/i.test(body)) {
      body = `${body}\n\nResponda SIM para confirmar, REAGENDAR para remarcar ou CANCELAR para cancelar.`;
    }
    // Caminho de um toque pelo link: quando há uma URL pública configurada e a
    // consulta tem token, o paciente pode confirmar/remarcar/cancelar (e colocar
    // na agenda) direto na página de autoatendimento, sem depender de digitar.
    const selfLink = patientSelfServiceUrl(appt.publicToken);
    if (selfLink) body = `${body}\nOu acesse: ${selfLink}`;
  }

  const channel = await connectedChannel(job.companyId);
  if (!channel) return "skipped";
  if (!appt.clinicId) return "skipped";
  const convId = await ensureConversation(job.companyId, appt.clinicId, channel.id, { id: patient.id, name: patient.name, phone: patient.phone });
  if (!convId) return "skipped";

  const result = await providerSend({ mode: channel.mode, phoneNumberId: channel.phoneNumberId, toPhone: patient.phone, kind: "text", body });
  await db.insert(waMessages).values({
    companyId: job.companyId,
    conversationId: convId,
    channelId: channel.id,
    direction: "out",
    kind: "text",
    body,
    providerMessageId: result.ok ? result.providerMessageId : null,
    status: result.ok ? "sent" : "failed",
    statusDetail: result.ok ? "Lembrete automático" : result.error,
  });
  await db.update(waConversations).set({ lastMessageAt: now, channelId: channel.id }).where(eq(waConversations.id, convId));
  if (!result.ok) throw new Error(result.error || "Falha no envio do lembrete");
  // O próprio registro do trabalho (automationJobs: done + processedAt + refId) é o
  // registro durável do que disparou, para quem e com que resultado (§1.6). A
  // mensagem enviada também fica visível no inbox do contato.
  return "sent";
}

// Envia uma mensagem agendada pela equipe (spec §2b "agendar para enviar depois").
// A conversa já existe; o corpo vem no payload. Respeita no disparo as mesmas
// regras do envio normal: opt-out do contato e janela de 24h do WhatsApp (fora
// dela, texto livre não sai — a mensagem fica como "skipped" com o motivo, em vez
// de falhar em silêncio). Canais externos (Instagram/e-mail) não têm janela.
async function runScheduledMessage(job: typeof automationJobs.$inferSelect, now: Date): Promise<"sent" | "skipped"> {
  if (!job.refId) return "skipped";
  const body = String((job.payload as { body?: string }).body ?? "").trim();
  if (!body) return "skipped";

  const [conv] = await db
    .select({
      id: waConversations.id,
      companyId: waConversations.companyId,
      channelId: waConversations.channelId,
      phone: waConversations.phone,
      platform: waConversations.platform,
      windowExpiresAt: waConversations.windowExpiresAt,
      patientId: waConversations.patientId,
    })
    .from(waConversations)
    .where(eq(waConversations.id, job.refId))
    .limit(1);
  if (!conv || conv.companyId !== job.companyId) return "skipped";

  // Opt-out (LGPD): se o contato vinculado retirou o consentimento, não envia.
  if (conv.patientId) {
    const [p] = await db.select({ consent: patients.consentStatus }).from(patients).where(eq(patients.id, conv.patientId)).limit(1);
    if (p?.consent === "withdrawn") return "skipped";
  }

  // Janela de 24h no disparo (só WhatsApp). Instagram/e-mail não usam janela.
  const isExternal = conv.platform !== "whatsapp";
  const windowOpen = isExternal || (conv.windowExpiresAt != null && conv.windowExpiresAt.getTime() > now.getTime());
  if (!windowOpen) return "skipped";

  let channelId = conv.channelId;
  let chan: { mode: string; phoneNumberId: string | null } | null = channelId
    ? (await db.select({ mode: whatsappChannels.mode, phoneNumberId: whatsappChannels.phoneNumberId }).from(whatsappChannels).where(eq(whatsappChannels.id, channelId)).limit(1))[0] ?? null
    : null;
  if (!chan && !isExternal) {
    const c = await connectedChannel(conv.companyId);
    if (c) { channelId = c.id; chan = { mode: c.mode, phoneNumberId: c.phoneNumberId }; }
  }

  let result: { ok: boolean; providerMessageId?: string; error?: string };
  if (conv.platform === "whatsapp") {
    if (!chan || !conv.phone) return "skipped";
    result = await providerSend({ mode: chan.mode, phoneNumberId: chan.phoneNumberId, toPhone: conv.phone, kind: "text", body });
  } else {
    // Canais externos: o envio real depende das credenciais da plataforma; aqui
    // a saída é registrada (paridade com o envio manual no inbox).
    result = { ok: true };
  }

  await db.insert(waMessages).values({
    companyId: job.companyId,
    conversationId: conv.id,
    channelId: channelId ?? null,
    direction: "out",
    kind: "text",
    body,
    providerMessageId: result.ok ? result.providerMessageId ?? null : null,
    status: result.ok ? "sent" : "failed",
    statusDetail: result.ok ? "Mensagem agendada" : result.error,
  });
  await db.update(waConversations).set({ lastMessageAt: now }).where(eq(waConversations.id, conv.id));
  if (!result.ok) throw new Error(result.error || "Falha no envio da mensagem agendada");
  return "sent";
}

// Executa um aviso de retorno (§2.3): monta o texto, envia pelo WhatsApp e
// registra. Pula se o paciente já reagendou, não tem telefone/canal ou pediu
// para sair. Retorna "sent" ou "skipped".
async function runReturnReminder(job: typeof automationJobs.$inferSelect, now: Date): Promise<"sent" | "skipped"> {
  if (!job.refId) return "skipped";
  const [enc] = await db
    .select({ id: encounters.id, patientId: encounters.patientId, clinicId: encounters.clinicId, doctorId: encounters.doctorId, happenedAt: encounters.happenedAt, returnInDays: encounters.returnInDays })
    .from(encounters)
    .where(eq(encounters.id, job.refId))
    .limit(1);
  if (!enc || !enc.returnInDays) return "skipped";

  // Checagem final: se já reagendou desde que o trabalho foi enfileirado, não avisa.
  const future = await db
    .select({ id: appointments.id })
    .from(appointments)
    .where(and(eq(appointments.companyId, job.companyId), eq(appointments.patientId, enc.patientId), inArray(appointments.status, [...ACTIVE_APPT_STATUSES]), gt(appointments.startsAt, enc.happenedAt)))
    .limit(1);
  if (future.length > 0) return "skipped";

  const [patient] = await db.select({ id: patients.id, name: patients.name, phone: patients.phone, consent: patients.consentStatus }).from(patients).where(eq(patients.id, enc.patientId)).limit(1);
  if (!patient || !patient.phone) return "skipped";
  if (patient.consent === "withdrawn") return "skipped"; // opt-out respeitado

  const ruleId = String((job.payload as { ruleId?: string }).ruleId ?? "");
  const [rule] = ruleId ? await db.select().from(reminderRules).where(eq(reminderRules.id, ruleId)).limit(1) : [undefined];
  if (rule && rule.channel !== "whatsapp") return "skipped"; // §2.5 regra de canal
  const template = rule?.template || "Olá {paciente}! Está na hora do seu retorno na {clinica}. Quer agendar?";

  const [doctor] = enc.doctorId ? await db.select({ name: users.name }).from(users).where(eq(users.id, enc.doctorId)).limit(1) : [undefined];
  const [clinic] = enc.clinicId ? await db.select({ name: clinics.name, publicSlug: clinics.publicSlug, publicBooking: clinics.publicBooking }).from(clinics).where(eq(clinics.id, enc.clinicId)).limit(1) : [undefined];
  const dueAt = new Date(enc.happenedAt.getTime() + enc.returnInDays * 24 * 3600 * 1000);

  let body = renderTemplate(template, {
    paciente: patient.name,
    data: fmtDate(dueAt),
    hora: fmtTime(dueAt),
    profissional: doctor?.name ?? "",
    servico: "retorno",
    clinica: clinic?.name ?? "",
  });

  // Caminho de autoagendamento: quando a clínica tem agendamento online ativo e
  // uma URL pública configurada, o aviso de retorno leva o paciente direto à
  // página pública para marcar sozinho, sem depender da secretária.
  const bookingLink = clinicBookingUrl(clinic?.publicSlug, !!clinic?.publicBooking);
  if (bookingLink) body = `${body}\nAgende aqui: ${bookingLink}`;

  const channel = await connectedChannel(job.companyId);
  if (!channel) return "skipped";
  if (!enc.clinicId) return "skipped";
  const convId = await ensureConversation(job.companyId, enc.clinicId, channel.id, { id: patient.id, name: patient.name, phone: patient.phone });
  if (!convId) return "skipped";

  const result = await providerSend({ mode: channel.mode, phoneNumberId: channel.phoneNumberId, toPhone: patient.phone, kind: "text", body });
  await db.insert(waMessages).values({
    companyId: job.companyId,
    conversationId: convId,
    channelId: channel.id,
    direction: "out",
    kind: "text",
    body,
    providerMessageId: result.ok ? result.providerMessageId : null,
    status: result.ok ? "sent" : "failed",
    statusDetail: result.ok ? "Aviso de retorno automático" : result.error,
  });
  await db.update(waConversations).set({ lastMessageAt: now, channelId: channel.id }).where(eq(waConversations.id, convId));
  if (!result.ok) throw new Error(result.error || "Falha no envio do aviso de retorno");
  return "sent";
}

// Executa uma felicitação de aniversário (§2.4): monta o texto, envia e registra.
// Pula sem telefone/canal/clínica ou com consentimento retirado.
async function runBirthdayReminder(job: typeof automationJobs.$inferSelect, now: Date): Promise<"sent" | "skipped"> {
  if (!job.refId) return "skipped";
  const [patient] = await db
    .select({ id: patients.id, name: patients.name, phone: patients.phone, consent: patients.consentStatus, clinicId: patients.clinicId })
    .from(patients)
    .where(eq(patients.id, job.refId))
    .limit(1);
  if (!patient || !patient.phone) return "skipped";
  if (patient.consent === "withdrawn") return "skipped"; // opt-out respeitado

  const ruleId = String((job.payload as { ruleId?: string }).ruleId ?? "");
  const [rule] = ruleId ? await db.select().from(reminderRules).where(eq(reminderRules.id, ruleId)).limit(1) : [undefined];
  if (rule && rule.channel !== "whatsapp") return "skipped"; // §2.5 regra de canal
  const template = rule?.template || "Feliz aniversário, {paciente}! Toda a equipe da {clinica} deseja um ótimo dia.";

  const [clinic] = patient.clinicId ? await db.select({ name: clinics.name }).from(clinics).where(eq(clinics.id, patient.clinicId)).limit(1) : [undefined];
  const body = renderTemplate(template, {
    paciente: patient.name,
    clinica: clinic?.name ?? "",
    data: fmtDate(now),
    hora: fmtTime(now),
    profissional: "",
    servico: "",
  });

  const channel = await connectedChannel(job.companyId);
  if (!channel) return "skipped";
  if (!patient.clinicId) return "skipped";
  const convId = await ensureConversation(job.companyId, patient.clinicId, channel.id, { id: patient.id, name: patient.name, phone: patient.phone });
  if (!convId) return "skipped";

  const result = await providerSend({ mode: channel.mode, phoneNumberId: channel.phoneNumberId, toPhone: patient.phone, kind: "text", body });
  await db.insert(waMessages).values({
    companyId: job.companyId,
    conversationId: convId,
    channelId: channel.id,
    direction: "out",
    kind: "text",
    body,
    providerMessageId: result.ok ? result.providerMessageId : null,
    status: result.ok ? "sent" : "failed",
    statusDetail: result.ok ? "Aniversário automático" : result.error,
  });
  await db.update(waConversations).set({ lastMessageAt: now, channelId: channel.id }).where(eq(waConversations.id, convId));
  if (!result.ok) throw new Error(result.error || "Falha no envio da felicitação");
  return "sent";
}

// Tick completo: enfileira e processa. "now" injetável para os testes.
// (6) Avisa a equipe das tarefas vencidas (§4.4). Para cada tarefa em aberto cujo
// prazo já passou, entrega um aviso "no app" à pessoa responsável — ou a cada
// membro da fila de equipe. Idempotente por tarefa, por destinatário e por dia
// (fuso da clínica), então uma tarefa atrasada rende no máximo um empurrão diário,
// não um a cada tick. Janela de segurança: só prazos vencidos nos últimos 30 dias.
export async function enqueueDueTaskNotifications(now: Date): Promise<EnqueueResult> {
  const floor = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const rows = await db
    .select({
      id: tasks.id,
      companyId: tasks.companyId,
      clinicId: tasks.clinicId,
      title: tasks.title,
      assigneeId: tasks.assigneeId,
      assignedTeamId: tasks.assignedTeamId,
    })
    .from(tasks)
    .where(and(inArray(tasks.status, ["todo", "doing"]), isNotNull(tasks.dueAt), lte(tasks.dueAt, now), gte(tasks.dueAt, floor)));
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  let enqueued = 0;
  for (const t of rows) {
    let recipients: string[] = [];
    if (t.assignedTeamId) {
      const mem = await db
        .select({ userId: teamMembers.userId })
        .from(teamMembers)
        .where(and(eq(teamMembers.companyId, t.companyId), eq(teamMembers.teamId, t.assignedTeamId)));
      recipients = mem.map((m) => m.userId);
    } else if (t.assigneeId) {
      recipients = [t.assigneeId];
    }
    for (const uid of recipients) {
      await emitNotification({
        userId: uid,
        companyId: t.companyId,
        clinicId: t.clinicId,
        event: "task_due",
        title: "Tarefa vencida",
        body: t.title,
        href: `/tarefas/${t.id}`,
        entityType: "task",
        entityId: t.id,
        dedupeKey: `task_due:${t.id}:${uid}:${day}`,
      });
      enqueued++;
    }
  }
  return { enqueued };
}

// Fase 8 §2/§3 — Expiração automática das RESERVAS de pré-pagamento. Uma consulta
// retida (pending_payment) cuja cobrança segue em aberto além da janela de
// reserva é liberada: a cobrança vira "expired", o horário é devolvido à agenda
// (status canceled) e abre-se uma tarefa de recuperação, mantendo o lead no
// funil (não muda de etapa). Idempotente: só age sobre pending_payment + cobrança
// em aberto, então um segundo tick não reprocessa o que já foi liberado.
const HOLD_MINUTES = Number(process.env.AI_PREPAY_HOLD_MINUTES || 1440); // 24h padrão

export async function expireStalePaymentHolds(now: Date): Promise<{ expired: number }> {
  const cutoff = new Date(now.getTime() - HOLD_MINUTES * 60000);
  const rows = await db
    .select({
      apptId: appointments.id,
      companyId: appointments.companyId,
      clinicId: appointments.clinicId,
      patientId: appointments.patientId,
      startsAt: appointments.startsAt,
      payId: payments.id,
      sentAt: payments.sentAt,
      createdAt: payments.createdAt,
    })
    .from(appointments)
    .innerJoin(payments, eq(payments.appointmentId, appointments.id))
    .where(and(eq(appointments.status, "pending_payment"), inArray(payments.status, ["pending", "sent", "awaiting"])));

  let expired = 0;
  for (const r of rows) {
    const held = r.sentAt ?? r.createdAt;
    if (!held || held.getTime() > cutoff.getTime()) continue; // ainda dentro da janela
    // Libera o horário (idempotente: só se ainda está retido). Se não liberou
    // (corrida com um pagamento confirmado), não expira a cobrança.
    const upd = await db
      .update(appointments)
      .set({ status: "canceled", canceledReason: "Reserva liberada: pagamento antecipado não concluído na janela" })
      .where(and(eq(appointments.id, r.apptId), eq(appointments.status, "pending_payment")))
      .returning({ id: appointments.id });
    if (!upd.length) continue;
    await db
      .update(payments)
      .set({ status: "expired", expiredAt: now, statusReason: "Pagamento não concluído na janela de reserva" })
      .where(and(eq(payments.id, r.payId), inArray(payments.status, ["pending", "sent", "awaiting"])));
    expired++;
    const whenText = r.startsAt.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
    await db.insert(paymentEvents).values({
      companyId: r.companyId,
      paymentId: r.payId,
      type: "expired",
      label: "Reserva expirada",
      detail: "Horário liberado na agenda; pagamento antecipado não concluído na janela.",
      actorName: "Sistema (automação)",
    });
    await db.insert(contactEvents).values({
      companyId: r.companyId,
      clinicId: r.clinicId,
      patientId: r.patientId,
      actorName: "Sistema (automação)",
      kind: "lifecycle",
      detail: `Reserva do horário ${whenText} liberada: pagamento antecipado não recebido na janela. Lead mantido no funil para recuperação.`,
    });
    await db.insert(tasks).values({
      companyId: r.companyId,
      clinicId: r.clinicId,
      title: "Recuperar agendamento (pagamento não recebido)",
      description: `A reserva do horário ${whenText} foi liberada por falta de pagamento antecipado. Retomar o contato para reagendar.`,
      type: "follow_up",
      source: "automation",
      sourceLabel: "Reserva expirada",
      linkContactId: r.patientId,
      linkAppointmentId: r.apptId,
      linkPaymentId: r.payId,
    });
  }
  return { expired };
}

export async function runEngineTick(now: Date = new Date()): Promise<{ enqueued: number } & ProcessResult> {
  await expireStalePaymentHolds(now);
  const er = await enqueueDueReminders(now);
  const rt = await enqueueDueReturns(now);
  const bd = await enqueueDueBirthdays(now);
  const se = await enqueueAutomationEnrollments(now);
  const td = await enqueueDueTaskNotifications(now);
  const cp = await processCampaigns(now);
  const p = await processDueJobs(now);
  return { enqueued: er.enqueued + rt.enqueued + bd.enqueued + se.enrolled + td.enqueued + cp.sent + cp.skipped, ...p };
}
