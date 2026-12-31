import "server-only";
import { and, eq, gte, lte, desc, inArray, isNotNull, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  automations,
  automationRuns,
  automationJobs,
  appointments,
  encounters,
  patients,
  pipelines,
  pipelineStages,
  payments,
  clinics,
  tasks,
  contactEvents,
  patientTags,
  tags,
  services,
  waConversations,
  waMessages,
} from "@/db/schema";
import type { AutomationStep, AutomationCondition, RunStep } from "@/db/schema";
import { providerSend } from "@/lib/whatsapp/provider";
import { connectedChannel, ensureConversation, renderTemplate } from "@/lib/automation/engine";
import { clinicBookingUrl } from "@/lib/app-url";
import { stageLabel, type Stage } from "@/lib/stages";
import { emitNotification } from "@/lib/notify";
import { saoPauloWallNow } from "@/lib/tz";

/**
 * Fase 5 §1/§3 — Runtime de sequências de follow-up ao vivo. Reusa o modelo de
 * configuração já existente: `automations` (gatilho + passos + condições de saída
 * + status), `automation_runs` (uma inscrição por contato, com o log de passos) e
 * `automation_jobs` (a fila). O tick do motor:
 *   1) INSCREVE contatos que acabaram de casar com um gatilho (idempotente via
 *      sourceKey — um mesmo evento inscreve o contato uma única vez);
 *   2) AVANÇA cada inscrição passo a passo, respeitando os `wait` (atrasos) e
 *      parando assim que a condição de saída é atingida (ex.: o paciente remarcou
 *      ou respondeu). Cada passo vira um trabalho na fila, então os atrasos são o
 *      tempo real entre um passo e o próximo.
 */

const ACTIVE_APPT = ["scheduled", "confirmed", "pending_payment"] as const;

type Match = { patientId: string; contactLabel: string; clinicId: string | null; sourceKey: string };

function spTodayParts(now: Date): { year: number; month: number; day: number } {
  const [y, m, d] = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(now).split("-").map((s) => parseInt(s, 10));
  return { year: y, month: m, day: d };
}

// Acha os contatos que casam com o gatilho da automação AGORA. Limita a eventos
// recentes para não "ressuscitar" histórico antigo na primeira execução.
async function findTriggerMatches(a: typeof automations.$inferSelect, now: Date): Promise<Match[]> {
  const twoDaysAgo = new Date(now.getTime() - 2 * 24 * 3600 * 1000);
  const out: Match[] = [];

  if (a.trigger === "no_show_recovery") {
    // appointments.startsAt é FLUTUANTE (parede SP gravada como UTC). A janela
    // "faltou nos últimos 7 dias" tem de ser calculada no MESMO referencial, senão
    // (com now/sevenAgo em UTC real num servidor UTC) a borda de 7 dias atrás fica
    // ~3h deslocada e perde as faltas da faixa da manhã daquele dia. Usa o "agora"
    // de parede de Brasília (saoPauloWallNow) para ambos os limites. Mesma classe
    // dos INC511/INC512; os demais gatilhos aqui comparam colunas de timestamp
    // REAIS (signedAt/createdAt/paidAt) contra now, que continuam corretas.
    const nowFloat = saoPauloWallNow(now);
    const sevenAgo = new Date(nowFloat.getTime() - 7 * 24 * 3600 * 1000);
    const rows = await db
      .select({ id: appointments.id, patientId: appointments.patientId, clinicId: appointments.clinicId })
      .from(appointments)
      .where(and(eq(appointments.companyId, a.companyId), eq(appointments.status, "no_show"), gte(appointments.startsAt, sevenAgo), lte(appointments.startsAt, nowFloat), isNotNull(appointments.patientId)));
    for (const r of rows) if (r.patientId) out.push({ patientId: r.patientId, contactLabel: "", clinicId: r.clinicId, sourceKey: `appt:${r.id}` });
  } else if (a.trigger === "post_visit_followup") {
    const rows = await db
      .select({ id: encounters.id, patientId: encounters.patientId, clinicId: encounters.clinicId })
      .from(encounters)
      .where(and(eq(encounters.companyId, a.companyId), eq(encounters.status, "signed"), gte(encounters.signedAt, twoDaysAgo), lte(encounters.signedAt, now)));
    for (const r of rows) out.push({ patientId: r.patientId, contactLabel: "", clinicId: r.clinicId, sourceKey: `enc:${r.id}` });
  } else if (a.trigger === "birthday") {
    const { year, month, day } = spTodayParts(now);
    const rows = await db
      .select({ id: patients.id, clinicId: patients.clinicId })
      .from(patients)
      .where(and(eq(patients.companyId, a.companyId), isNotNull(patients.birthDate), sql`extract(month from ${patients.birthDate}) = ${month}`, sql`extract(day from ${patients.birthDate}) = ${day}`));
    for (const r of rows) out.push({ patientId: r.id, contactLabel: "", clinicId: r.clinicId, sourceKey: `bday:${r.id}:${year}` });
  } else if (a.trigger === "payment_overdue") {
    // "Vencida" = cobrança ainda em aberto cujo vencimento já passou (recente).
    // dueDate é uma data CIVIL (dia comercial da clínica, fuso SP); "hoje" precisa
    // ser o dia civil em SP, não o dia UTC. Com now.toISOString() (UTC), à noite em
    // SP (após 21h = 00h UTC do dia seguinte) uma cobrança com vencimento AMANHÃ em
    // SP já seria tratada como vencida — a clínica dispararia a régua de cobrança um
    // dia cedo. Usa o mesmo dia-civil-SP que o gatilho de aniversário já usa.
    const sp = spTodayParts(now);
    const pad = (n: number) => String(n).padStart(2, "0");
    const today = `${sp.year}-${pad(sp.month)}-${pad(sp.day)}`;
    // 30 dias antes do dia civil SP: ancora o dia SP como meia-noite UTC e subtrai em
    // unidades de dia (civil exato; SP sem DST), mantendo a janela consistente.
    const thirtyAgo = new Date(Date.UTC(sp.year, sp.month - 1, sp.day) - 30 * 24 * 3600 * 1000).toISOString().slice(0, 10);
    const rows = await db
      .select({ id: payments.id, patientId: payments.patientId, clinicId: payments.clinicId })
      .from(payments)
      .where(and(eq(payments.companyId, a.companyId), inArray(payments.status, ["pending", "sent", "awaiting", "partially_paid"]), isNotNull(payments.patientId), isNotNull(payments.dueDate), lte(payments.dueDate, today), gte(payments.dueDate, thirtyAgo)));
    for (const r of rows) if (r.patientId) out.push({ patientId: r.patientId, contactLabel: "", clinicId: r.clinicId, sourceKey: `payover:${r.id}` });
  } else if (a.trigger === "payment_paid") {
    const rows = await db
      .select({ id: payments.id, patientId: payments.patientId, clinicId: payments.clinicId })
      .from(payments)
      .where(and(eq(payments.companyId, a.companyId), eq(payments.status, "paid"), isNotNull(payments.patientId), gte(payments.paidAt, twoDaysAgo)));
    for (const r of rows) if (r.patientId) out.push({ patientId: r.patientId, contactLabel: "", clinicId: r.clinicId, sourceKey: `paypaid:${r.id}` });
  } else if (a.trigger === "lead_reactivation") {
    const thirtyAgo = new Date(now.getTime() - 30 * 24 * 3600 * 1000);
    const rows = await db
      .select({ id: patients.id, clinicId: patients.clinicId })
      .from(patients)
      .where(and(eq(patients.companyId, a.companyId), eq(patients.stage, "lead"), lte(patients.createdAt, twoDaysAgo), gte(patients.createdAt, thirtyAgo)));
    for (const r of rows) {
      // Lead parado: sem consulta ativa marcada.
      const appt = await db.select({ id: appointments.id }).from(appointments).where(and(eq(appointments.companyId, a.companyId), eq(appointments.patientId, r.id), inArray(appointments.status, [...ACTIVE_APPT]))).limit(1);
      if (appt.length === 0) out.push({ patientId: r.id, contactLabel: "", clinicId: r.clinicId, sourceKey: `lead:${r.id}` });
    }
  } else if (a.trigger === "new_lead") {
    // Contato novo que entrou como lead (recém-criado).
    const rows = await db
      .select({ id: patients.id, clinicId: patients.clinicId })
      .from(patients)
      .where(and(eq(patients.companyId, a.companyId), eq(patients.stage, "lead"), gte(patients.createdAt, twoDaysAgo), lte(patients.createdAt, now)));
    for (const r of rows) out.push({ patientId: r.id, contactLabel: "", clinicId: r.clinicId, sourceKey: `newlead:${r.id}` });
  } else if (a.trigger === "stage_change") {
    // Mudança de etapa registrada na linha do tempo do contato (recente).
    const rows = await db
      .select({ id: contactEvents.id, patientId: contactEvents.patientId, clinicId: contactEvents.clinicId })
      .from(contactEvents)
      .where(and(eq(contactEvents.companyId, a.companyId), eq(contactEvents.kind, "stage_change"), gte(contactEvents.createdAt, twoDaysAgo), lte(contactEvents.createdAt, now)));
    for (const r of rows) out.push({ patientId: r.patientId, contactLabel: "", clinicId: r.clinicId, sourceKey: `stagechg:${r.id}` });
  }

  // Preenche o rótulo do contato (nome) e descarta contatos sumidos.
  const filled: Match[] = [];
  for (const m of out) {
    const [p] = await db.select({ name: patients.name, clinicId: patients.clinicId, lgpdStatus: patients.lgpdStatus }).from(patients).where(eq(patients.id, m.patientId)).limit(1);
    // Congelamento LGPD: um titular anonimizado (direito ao esquecimento) não é
    // inscrito em nova sequência. O envio de mensagem já é barrado passo a passo
    // (consent=withdrawn no runStep/exitMet), mas sem este corte um gatilho por
    // etapa/pagamento (lead_reactivation/new_lead/stage_change/payment_*), cujos
    // registros sobrevivem à anonimização mesmo com a PII zerada, ainda CRIAVA uma
    // execução e incrementava "Inscritos" — atividade de CRM nova num contato
    // apagado. Paridade com funil (INC 1664), segmentos (INC 1665), campanhas (INC 1684).
    if (p && p.lgpdStatus !== "anonymized") filled.push({ ...m, contactLabel: p.name, clinicId: m.clinicId ?? p.clinicId });
  }
  return filled;
}

// Inscreve um contato numa automação (idempotente por sourceKey) e enfileira o
// primeiro passo. Devolve true se criou uma inscrição nova.
async function enroll(a: typeof automations.$inferSelect, m: Match, now: Date): Promise<boolean> {
  const [run] = await db
    .insert(automationRuns)
    .values({
      companyId: a.companyId,
      automationId: a.id,
      contactLabel: m.contactLabel,
      contactId: m.patientId,
      trigger: a.trigger,
      status: "running",
      summary: a.name,
      sourceKey: m.sourceKey,
      stepIndex: 0,
      steps: [],
      position: "Passo 1",
    })
    .onConflictDoNothing({ target: [automationRuns.companyId, automationRuns.automationId, automationRuns.sourceKey] })
    .returning({ id: automationRuns.id });
  if (!run) return false; // já inscrito antes (conflito no sourceKey)

  await db.insert(automationJobs).values({
    companyId: a.companyId,
    clinicId: m.clinicId,
    kind: "sequence.step",
    runAt: now,
    dedupeKey: `sequence.step:${run.id}:0`,
    refType: "automation_run",
    refId: run.id,
    automationId: a.id,
    payload: { runId: run.id, stepIndex: 0 },
  }).onConflictDoNothing({ target: [automationJobs.companyId, automationJobs.dedupeKey] });

  // Incremento relativo em SQL, não a partir do snapshot em memória: um mesmo
  // `a` inscreve vários matches no mesmo tick (laço em enqueueAutomationEnrollments),
  // e a.enrolledCount nunca é relido — somar `snapshot + 1` a cada inscrição
  // gravava sempre o mesmo valor, perdendo todas as inscrições do tick menos uma
  // (subcontagem determinística do "Inscritos"). Também fica seguro entre ticks concorrentes.
  await db.update(automations).set({ enrolledCount: sql`${automations.enrolledCount} + 1`, lastRunAt: now, updatedAt: now }).where(eq(automations.id, a.id));
  return true;
}

// §1.4 — Condições/filtros do gatilho. Todas precisam passar (E) para inscrever.
// Campos avaliados contra o contato (etapa/origem/consentimento/pagamento/etiqueta)
// e, quando há consulta de origem, o serviço. Campo desconhecido não bloqueia.
async function conditionsPass(companyId: string, patientId: string, conds: AutomationCondition[] | null, sourceKey: string): Promise<boolean> {
  if (!Array.isArray(conds) || conds.length === 0) return true;
  const [p] = await db
    .select({ stage: patients.stage, source: patients.source, consent: patients.consentStatus, payer: patients.payerType })
    .from(patients)
    .where(eq(patients.id, patientId))
    .limit(1);
  if (!p) return false;

  for (const c of conds) {
    const want = (c.value || "").trim().toLowerCase();
    const op = c.op === "is_not" ? "is_not" : "is";
    let matched = true;
    if (c.field === "stage") {
      const label = (stageLabel[p.stage as Stage] || "").toLowerCase();
      matched = want === String(p.stage).toLowerCase() || want === label;
    } else if (c.field === "source") {
      matched = (p.source || "").toLowerCase() === want;
    } else if (c.field === "consent") {
      const granted = p.consent === "granted";
      matched = want.includes("nao") || want.includes("não") || want.includes("not") ? !granted : granted;
    } else if (c.field === "insurance") {
      const isConv = p.payer === "insurance";
      matched = want.includes("conv") ? isConv : !isConv; // Convênio x Particular
    } else if (c.field === "tag") {
      const has = await db
        .select({ id: patientTags.id })
        .from(patientTags)
        .innerJoin(tags, eq(tags.id, patientTags.tagId))
        .where(and(eq(patientTags.patientId, patientId), sql`lower(${tags.name}) = ${want}`))
        .limit(1);
      matched = has.length > 0;
    } else if (c.field === "service") {
      const apptId = sourceKey.startsWith("appt:") ? sourceKey.slice(5) : null;
      if (!apptId) {
        matched = true; // sem contexto de consulta: não bloqueia
      } else {
        const [ap] = await db
          .select({ svc: services.name })
          .from(appointments)
          .leftJoin(services, eq(services.id, appointments.serviceId))
          .where(eq(appointments.id, apptId))
          .limit(1);
        matched = (ap?.svc || "").toLowerCase() === want;
      }
    }
    const pass = op === "is_not" ? !matched : matched;
    if (!pass) return false;
  }
  return true;
}

export async function enqueueAutomationEnrollments(now: Date): Promise<{ enrolled: number }> {
  let enrolled = 0;
  const autos = await db.select().from(automations).where(eq(automations.status, "active"));
  for (const a of autos) {
    if (!Array.isArray(a.actions) || a.actions.length === 0) continue;
    const matches = await findTriggerMatches(a, now);
    for (const m of matches) {
      if (!(await conditionsPass(a.companyId, m.patientId, a.conditions, m.sourceKey))) continue;
      if (await enroll(a, m, now)) enrolled++;
    }
  }
  return { enrolled };
}

// A condição de saída foi atingida? (o objetivo do follow-up). Checado antes de
// cada passo: assim que o paciente remarca/responde/paga/sai, a sequência para.
async function exitMet(run: typeof automationRuns.$inferSelect, exitOn: string[], _now: Date): Promise<string | null> {
  if (!run.contactId) return null;

  // Opt-out é consentimento (LGPD), não um gatilho opcional: um contato que pediu
  // para sair encerra a sequência SEMPRE, mesmo que 'opted_out' não esteja no
  // exitOn configurado — a mesma garantia que o descadastro de campanha aplica aos
  // destinatários em fila (campaign-inbound). O envio de mensagem já é barrado passo
  // a passo (runStep), mas sem encerrar o run ele seguia executando efeitos não-mensagem
  // (mover etapa, aplicar tag, criar tarefa) e ficava pendurado após a saída.
  const [p] = await db.select({ consent: patients.consentStatus }).from(patients).where(eq(patients.id, run.contactId)).limit(1);
  if (p?.consent === "withdrawn") return "o contato pediu para sair";

  // Recuperação de falta: o OBJETIVO é a consulta deixar de ser uma falta. Isso é
  // atingido não só quando o paciente marca uma consulta NOVA (coberto por "booked"
  // abaixo, que filtra createdAt >= inscrição), mas também quando a PRÓPRIA consulta
  // faltada é reativada no lugar (transição válida no_show->scheduled / "Desfazer").
  // Nesse caso o createdAt da consulta é anterior à inscrição, então "booked" não a
  // pega e a régua continuaria cobrando um paciente que já remarcou — contrariando a
  // promessa do próprio modelo ("para assim que ele remarca"). Encerra de forma
  // definitiva (independente do exitOn configurado, como o opt-out) quando a consulta
  // de origem sai de no_show ou some. Só se aplica a este gatilho e a um sourceKey de
  // consulta; os demais gatilhos não têm uma consulta de origem.
  if (run.trigger === "no_show_recovery" && run.sourceKey?.startsWith("appt:")) {
    const apptId = run.sourceKey.slice("appt:".length);
    const [ap] = await db
      .select({ status: appointments.status })
      .from(appointments)
      .where(and(eq(appointments.id, apptId), eq(appointments.companyId, run.companyId)))
      .limit(1);
    if (!ap) return "a consulta faltada não existe mais";
    if (ap.status !== "no_show") return "o paciente remarcou a consulta faltada";
  }

  if (!Array.isArray(exitOn) || exitOn.length === 0) return null;
  const since = run.createdAt;

  if (exitOn.includes("booked")) {
    const [appt] = await db.select({ id: appointments.id }).from(appointments).where(and(eq(appointments.companyId, run.companyId), eq(appointments.patientId, run.contactId), inArray(appointments.status, [...ACTIVE_APPT]), gte(appointments.createdAt, since))).limit(1);
    if (appt) return "o paciente agendou";
  }
  if (exitOn.includes("replied")) {
    const [msg] = await db
      .select({ id: waMessages.id })
      .from(waMessages)
      .innerJoin(waConversations, eq(waConversations.id, waMessages.conversationId))
      .where(and(eq(waMessages.companyId, run.companyId), eq(waConversations.patientId, run.contactId), eq(waMessages.direction, "in"), gte(waMessages.createdAt, since)))
      .limit(1);
    if (msg) return "o contato respondeu";
  }
  if (exitOn.includes("paid")) {
    const [pay] = await db.select({ id: payments.id }).from(payments).where(and(eq(payments.companyId, run.companyId), eq(payments.patientId, run.contactId), eq(payments.status, "paid"), gte(payments.paidAt, since))).limit(1);
    if (pay) return "o pagamento foi confirmado";
  }
  return null;
}

// Executa UM passo da ação e devolve o registro do que aconteceu. Efeitos reais
// no backend (mensagem/tarefa/aviso/mover etapa), com ator de sistema.
async function runStep(run: typeof automationRuns.$inferSelect, a: typeof automations.$inferSelect, step: AutomationStep, now: Date): Promise<RunStep> {
  const at = now.toISOString();
  const label = step.label || step.kind;
  if (!run.contactId) return { kind: step.kind, label, result: "skipped", reason: "sem contato", at };

  const [patient] = await db.select({ id: patients.id, name: patients.name, phone: patients.phone, clinicId: patients.clinicId, consent: patients.consentStatus, stage: patients.stage, pipelineId: patients.pipelineId, lossReason: patients.lossReason }).from(patients).where(eq(patients.id, run.contactId)).limit(1);
  if (!patient) return { kind: step.kind, label, result: "skipped", reason: "contato sumiu", at };

  switch (step.kind) {
    case "wait":
      return { kind: "wait", label, result: "waiting", at };

    case "message": {
      if (patient.consent === "withdrawn") return { kind: "message", label, result: "skipped", failCode: "opted_out", reason: "opt-out", at };
      if (!patient.phone) return { kind: "message", label, result: "skipped", failCode: "invalid_number", reason: "sem telefone", at };
      const channel = await connectedChannel(a.companyId);
      if (!channel) return { kind: "message", label, result: "held", failCode: "window_closed", reason: "sem canal conectado", at };
      if (!patient.clinicId) return { kind: "message", label, result: "skipped", reason: "sem clínica", at };
      const [clinic] = await db.select({ name: clinics.name, publicSlug: clinics.publicSlug, publicBooking: clinics.publicBooking }).from(clinics).where(eq(clinics.id, patient.clinicId)).limit(1);
      const body = renderTemplate(step.detail || a.message || "Olá {paciente}!", { paciente: patient.name, clinica: clinic?.name ?? "", profissional: "", servico: "", data: "", hora: "", agendamento: clinicBookingUrl(clinic?.publicSlug, !!clinic?.publicBooking) });
      const convId = await ensureConversation(a.companyId, patient.clinicId, channel.id, { id: patient.id, name: patient.name, phone: patient.phone });
      if (!convId) return { kind: "message", label, result: "held", reason: "sem conversa", at };
      // Janela de 24h do WhatsApp (§1.5): fora dela a Meta rejeita texto livre — só
      // um modelo aprovado reabre a conversa. A nutrição por sequência atinge
      // justamente contatos frios (janela fechada), então, igual ao disparo
      // agendado (engine.runScheduledMessage), segura o passo em vez de mandar um
      // texto que não seria entregue. "held" não reprocessa o passo (o run avança),
      // então registra honestamente que não saiu, sem fingir envio.
      const [conv] = await db
        .select({ windowExpiresAt: waConversations.windowExpiresAt, platform: waConversations.platform })
        .from(waConversations)
        .where(eq(waConversations.id, convId))
        .limit(1);
      const windowClosed = !conv || (conv.platform === "whatsapp" && !(conv.windowExpiresAt != null && conv.windowExpiresAt.getTime() > now.getTime()));
      if (windowClosed) return { kind: "message", label, result: "held", failCode: "window_closed", reason: "fora da janela de 24h do WhatsApp", at };
      const res = await providerSend({ mode: channel.mode, phoneNumberId: channel.phoneNumberId, toPhone: patient.phone, kind: "text", body });
      await db.insert(waMessages).values({ companyId: a.companyId, conversationId: convId, channelId: channel.id, direction: "out", kind: "text", body, providerMessageId: res.ok ? res.providerMessageId : null, status: res.ok ? "sent" : "failed", statusDetail: res.ok ? `Automação: ${a.name}` : res.error });
      await db.update(waConversations).set({ lastMessageAt: now, channelId: channel.id }).where(eq(waConversations.id, convId));
      if (!res.ok) throw new Error(res.error || "Falha no envio da automação");
      return { kind: "message", label, result: "sent", at };
    }

    case "task":
    case "notify": {
      if (!patient.clinicId) return { kind: step.kind, label, result: "skipped", reason: "sem clínica", at };
      const isNotify = step.kind === "notify";
      const title = step.detail || (isNotify ? `Aviso: ${a.name}` : `Tarefa: ${a.name}`);
      const [created] = await db
        .insert(tasks)
        .values({
          companyId: a.companyId,
          clinicId: patient.clinicId,
          title,
          description: `Gerada pela automação "${a.name}".`,
          type: isNotify ? "internal" : "follow_up",
          assigneeId: a.createdBy ?? null,
          createdBy: null,
          source: "automation",
          sourceLabel: a.name,
          linkContactId: patient.id,
        })
        .returning({ id: tasks.id });
      // Avisa a pessoa responsável de que a automação lhe gerou uma tarefa.
      if (a.createdBy && created) {
        await emitNotification({
          userId: a.createdBy,
          companyId: a.companyId,
          clinicId: patient.clinicId,
          event: "task_assigned",
          title: "Tarefa atribuída a você",
          body: title,
          href: `/tarefas/${created.id}`,
          entityType: "task",
          entityId: created.id,
          dedupeKey: `task_assigned:${created.id}:${a.createdBy}`,
        });
      }
      return { kind: step.kind, label, result: "created", at };
    }

    case "move_stage": {
      const want = (step.detail || "").toLowerCase();
      const stages: { key: typeof patient.stage; words: string[] }[] = [
        { key: "lead", words: ["lead", "novo"] },
        { key: "contacted", words: ["contato", "contatado"] },
        { key: "scheduled", words: ["agendad"] },
        { key: "attended", words: ["atendid"] },
        { key: "follow_up", words: ["retorno", "follow"] },
      ];
      const target = stages.find((s) => s.words.some((w) => want.includes(w)));
      if (!target) return { kind: "move_stage", label, result: "held", reason: "etapa não reconhecida", at };
      // Mantém o motivo da perda em sincronia com a etapa (§6.2), igual aos demais
      // mutadores de patients.stage (setPatientStage/reorderPatients/doMoveStage):
      // ao mover para uma etapa que NÃO é de perda, limpa o motivo para não
      // contaminar o relatório de perdas e o 360 — um lead antes "perdido" e
      // reativado pela nutrição não pode carregar o motivo antigo. Resolve o tipo
      // da etapa de destino no funil do contato (ou no funil padrão da empresa).
      let pipelineId = patient.pipelineId;
      if (!pipelineId) {
        const [dp] = await db.select({ id: pipelines.id }).from(pipelines).where(and(eq(pipelines.companyId, a.companyId), eq(pipelines.isDefault, true))).limit(1);
        if (dp) pipelineId = dp.id;
        else {
          const [first] = await db.select({ id: pipelines.id }).from(pipelines).where(eq(pipelines.companyId, a.companyId)).orderBy(pipelines.sortOrder).limit(1);
          pipelineId = first?.id ?? null;
        }
      }
      let targetKind: string | null = null;
      if (pipelineId) {
        const [tgt] = await db.select({ kind: pipelineStages.kind }).from(pipelineStages).where(and(eq(pipelineStages.companyId, a.companyId), eq(pipelineStages.pipelineId, pipelineId), eq(pipelineStages.key, target.key))).limit(1);
        targetKind = tgt?.kind ?? null;
      }
      const lossReason = targetKind === "lost" ? (patient.stage === target.key ? patient.lossReason ?? null : null) : null;
      await db.update(patients).set({ stage: target.key, lossReason }).where(eq(patients.id, patient.id));
      return { kind: "move_stage", label, result: "moved", reason: String(target.key), at };
    }

    case "start_sequence": {
      // Inicia outra sequência ativa (pelo nome) para o mesmo contato. Idempotente
      // por execução de origem (um disparo por run), para não encadear em loop.
      const name = (step.detail || "").trim();
      if (!name) return { kind: "start_sequence", label, result: "held", reason: "sem sequência alvo", at };
      const [target] = await db
        .select()
        .from(automations)
        .where(and(eq(automations.companyId, a.companyId), eq(automations.status, "active"), sql`lower(${automations.name}) = ${name.toLowerCase()}`))
        .limit(1);
      if (!target) return { kind: "start_sequence", label, result: "held", reason: "sequência alvo não encontrada", at };
      // Não encadeia a si mesma. O sourceKey por run (chain:${run.id}) impede uma
      // MESMA execução de inscrever o alvo duas vezes, mas NÃO impede o alvo de
      // iniciar a si próprio de novo: run1 inscreve run2, que inscreve run3... um
      // loop sem fim de inscrições. Recusa o auto-encadeamento (o caso de loop óbvio).
      if (target.id === a.id) return { kind: "start_sequence", label, result: "held", reason: "uma sequência não pode iniciar a si mesma", at };
      // Evita inscrição duplicada e reduz ciclos A->B->A: se o contato já está numa
      // execução em andamento do alvo, não cria outra em paralelo.
      const [activeRun] = await db
        .select({ id: automationRuns.id })
        .from(automationRuns)
        .where(and(eq(automationRuns.companyId, a.companyId), eq(automationRuns.automationId, target.id), eq(automationRuns.contactId, patient.id), eq(automationRuns.status, "running")))
        .limit(1);
      if (activeRun) return { kind: "start_sequence", label, result: "skipped", reason: "já em andamento no alvo", at };
      const created = await enroll(target, { patientId: patient.id, contactLabel: patient.name, clinicId: patient.clinicId, sourceKey: `chain:${run.id}` }, now);
      return { kind: "start_sequence", label, result: created ? "created" : "skipped", reason: created ? String(target.id) : "já iniciada", at };
    }

    case "stop_sequence":
      return { kind: "stop_sequence", label, result: "skipped", reason: "encerrar", at };

    default:
      // tag / payment_link / branch: ainda não executados no runtime (reconhecidos).
      return { kind: step.kind, label, result: "held", reason: "ação ainda não disponível no runtime", at };
  }
}

// Processa um trabalho de passo de sequência. Avança a inscrição, respeitando as
// saídas e os atrasos (wait). Devolve "sent"|"skipped" para contagem da fila.
export async function processSequenceStep(job: typeof automationJobs.$inferSelect, now: Date): Promise<"sent" | "skipped"> {
  const runId = String((job.payload as { runId?: string }).runId ?? job.refId ?? "");
  if (!runId) return "skipped";
  const [run] = await db.select().from(automationRuns).where(eq(automationRuns.id, runId)).limit(1);
  if (!run || run.status !== "running") return "skipped";

  const [a] = await db.select().from(automations).where(eq(automations.id, run.automationId)).limit(1);
  if (!a) {
    await db.update(automationRuns).set({ status: "skipped", reason: "automação removida", updatedAt: now }).where(eq(automationRuns.id, run.id));
    return "skipped";
  }

  // A automação parou enquanto o contato estava em andamento? Pausar/arquivar DEVE
  // interromper as inscrições em curso — senão o motor seguiria enviando/avançando
  // passos de uma automação que o usuário desligou (a UI promete que para). Só é
  // verificada a EXISTÊNCIA antes; aqui também o estado.
  if (a.status === "archived") {
    // Arquivada = encerrada de vez: finaliza a inscrição, sem enviar nem avançar.
    await db.update(automationRuns).set({ status: "skipped", reason: "automação arquivada", updatedAt: now }).where(eq(automationRuns.id, run.id));
    return "skipped";
  }
  if (a.status !== "active") {
    // Pausada = segura no passo atual (não envia, não avança) e reagenda uma
    // reverificação periódica, para retomar sozinha de onde parou quando voltar a
    // ativa. A chave por "balde" de hora garante uma reverificação por hora/por
    // inscrição (não colide com a chave normal do passo `:${stepIndex}`).
    const RECHECK_MS = 60 * 60 * 1000;
    const bucket = Math.floor((now.getTime() + RECHECK_MS) / RECHECK_MS);
    await db
      .insert(automationJobs)
      .values({
        companyId: a.companyId,
        clinicId: job.clinicId,
        kind: "sequence.step",
        runAt: new Date(bucket * RECHECK_MS),
        dedupeKey: `sequence.step:${run.id}:${run.stepIndex}:hold:${bucket}`,
        refType: "automation_run",
        refId: run.id,
        automationId: a.id,
        payload: { runId: run.id, stepIndex: run.stepIndex },
      })
      .onConflictDoNothing({ target: [automationJobs.companyId, automationJobs.dedupeKey] });
    await db.update(automationRuns).set({ position: "Pausada (aguardando reativar)", updatedAt: now }).where(eq(automationRuns.id, run.id));
    return "skipped";
  }

  // Saída atingida? Então o objetivo foi cumprido: encerra com sucesso.
  const exited = await exitMet(run, a.exitOn, now);
  if (exited) {
    await db.update(automationRuns).set({ status: "success", reason: exited, position: `Encerrada (${exited})`, updatedAt: now }).where(eq(automationRuns.id, run.id));
    return "skipped";
  }

  const actions = Array.isArray(a.actions) ? a.actions : [];
  const idx = run.stepIndex;
  if (idx >= actions.length) {
    await db.update(automationRuns).set({ status: "success", position: "Concluída", updatedAt: now }).where(eq(automationRuns.id, run.id));
    return "skipped";
  }

  const step = actions[idx];
  const rs = await runStep(run, a, step, now);
  const steps = [...((run.steps as RunStep[]) ?? []), rs];
  const nextIdx = idx + 1;

  // stop_sequence encerra aqui.
  if (step.kind === "stop_sequence") {
    await db.update(automationRuns).set({ status: "success", steps, stepIndex: nextIdx, position: "Encerrada pela sequência", updatedAt: now }).where(eq(automationRuns.id, run.id));
    return rs.result === "sent" ? "sent" : "skipped";
  }

  if (nextIdx >= actions.length) {
    // Último passo: conclui a inscrição.
    await db.update(automationRuns).set({ status: "success", steps, stepIndex: nextIdx, position: "Concluída", updatedAt: now }).where(eq(automationRuns.id, run.id));
    return rs.result === "sent" ? "sent" : "skipped";
  }

  // Agenda o próximo passo: se o passo atual é um "wait", respeita o atraso; os
  // demais encadeiam imediatamente.
  const delayMs = step.kind === "wait" && step.delayHours ? step.delayHours * 3600 * 1000 : 0;
  const nextRunAt = new Date(now.getTime() + delayMs);
  const posLabel = `Passo ${nextIdx + 1} de ${actions.length}`;
  await db.update(automationRuns).set({ steps, stepIndex: nextIdx, position: posLabel, updatedAt: now }).where(eq(automationRuns.id, run.id));
  await db.insert(automationJobs).values({
    companyId: a.companyId,
    clinicId: job.clinicId,
    kind: "sequence.step",
    runAt: nextRunAt,
    dedupeKey: `sequence.step:${run.id}:${nextIdx}`,
    refType: "automation_run",
    refId: run.id,
    automationId: a.id,
    payload: { runId: run.id, stepIndex: nextIdx },
  }).onConflictDoNothing({ target: [automationJobs.companyId, automationJobs.dedupeKey] });

  return rs.result === "sent" ? "sent" : "skipped";
}
