import "server-only";
import { and, desc, eq, gte, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import {
  patients,
  encounters,
  appointments,
  tasks,
  contactEvents,
  problems,
  medications,
  waMessages,
} from "@/db/schema";
import { tenantFilter, type TenantScope } from "@/lib/guard";
import { likeContains } from "@/lib/sql-like";
import { spOffsetMinutes } from "@/lib/tz";
import { pickFlow, has, CLINICAL, COMPLAINT, URGENCY } from "@/lib/ai/agent-plan";

/**
 * Copiloto da equipe (Fase 3 §8). É um assistente INTERNO: só roda atrás de uma
 * sessão de staff autenticada, nunca é o agente que fala com o paciente. Todas as
 * funções aqui recebem um `scope` de inquilino e NUNCA leem fora dele — o escopo é
 * a mesma trava de multi-tenant usada no resto do app. Tudo é determinístico (sem
 * LLM) para ser testável de ponta a ponta em DEV, no mesmo padrão da Fase 3.
 */

// ---------------------------------------------------------------------------
// §8.1 — Busca em linguagem natural de paciente/prontuário, dentro do escopo.
// ---------------------------------------------------------------------------

export type CopilotMatch = {
  patientId: string;
  name: string;
  phone: string | null;
  stage: string;
  reason: string;
  lastContact: string | null;
  // Só preenchido quando o chamador tem acesso clínico (patients.view). O balcão
  // enxerga o prontuário neste produto; um perfil sem patients.view nunca chega aqui.
  diagnosis?: string | null;
};

// Só dígitos (telefone/CPF) da consulta em linguagem natural.
function digitsOf(q: string): string {
  return q.replace(/\D+/g, "");
}

// Palavras significativas (nome, termos clínicos), sem ruído de pergunta.
const STOP = new Set([
  "o", "a", "os", "as", "de", "da", "do", "das", "dos", "e", "ou", "um", "uma",
  "me", "pra", "para", "por", "com", "que", "qual", "quais", "quem", "ache",
  "achar", "busca", "buscar", "procura", "procurar", "encontra", "encontrar",
  "paciente", "pacientes", "contato", "contatos", "ficha", "prontuario",
  "prontuário", "registro", "cliente", "sr", "sra", "dona", "seu", "the",
]);

function termsOf(q: string): string[] {
  return q
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3 && !STOP.has(t));
}

export async function copilotSearch(
  scope: TenantScope,
  clinicalAllowed: boolean,
  rawQuery: string,
): Promise<CopilotMatch[]> {
  const query = (rawQuery ?? "").trim();
  if (query.length < 2) return [];

  const digits = digitsOf(query);
  const terms = termsOf(query);

  const conds: SQL[] = [];
  // Telefone/CPF: casa quando a consulta tem pelo menos 4 dígitos (evita ruído).
  if (digits.length >= 4) {
    conds.push(ilike(patients.phone, `%${digits}%`));
    conds.push(ilike(patients.document, `%${digits}%`));
  }
  // Cada termo pode casar no nome.
  for (const t of terms) conds.push(ilike(patients.name, likeContains(t)));
  // Fallback: a consulta inteira como nome (ex.: "maria silva").
  if (conds.length === 0) conds.push(ilike(patients.name, likeContains(query)));

  const where = and(
    tenantFilter(scope, patients.companyId, patients.clinicId),
    // Nunca lista titulares anonimizados (LGPD) numa busca livre.
    sql`${patients.lgpdStatus} <> 'anonymized'`,
    or(...conds)!,
  )!;

  const rows = await db
    .select({
      id: patients.id,
      name: patients.name,
      phone: patients.phone,
      document: patients.document,
      stage: patients.stage,
    })
    .from(patients)
    .where(where)
    .orderBy(patients.name)
    .limit(12);

  if (rows.length === 0) return [];

  // Enriquecimento: último contato e (se clínico) diagnóstico mais recente.
  const ids = rows.map((r) => r.id);
  const events = await db
    .select({ patientId: contactEvents.patientId, detail: contactEvents.detail, createdAt: contactEvents.createdAt })
    .from(contactEvents)
    .where(inArray(contactEvents.patientId, ids))
    .orderBy(desc(contactEvents.createdAt));
  const lastByPatient = new Map<string, string>();
  for (const e of events) if (!lastByPatient.has(e.patientId)) lastByPatient.set(e.patientId, e.detail);

  let dxByPatient = new Map<string, string>();
  if (clinicalAllowed) {
    const encs = await db
      .select({ patientId: encounters.patientId, diagnosis: encounters.diagnosis, assessment: encounters.assessment, happenedAt: encounters.happenedAt })
      .from(encounters)
      .where(inArray(encounters.patientId, ids))
      .orderBy(desc(encounters.happenedAt));
    for (const e of encs) {
      if (dxByPatient.has(e.patientId)) continue;
      const dx = (e.diagnosis || e.assessment || "").trim();
      if (dx) dxByPatient.set(e.patientId, dx.length > 120 ? dx.slice(0, 117) + "..." : dx);
    }
  }

  return rows.map((r) => {
    let reason: string;
    if (digits.length >= 4 && ((r.phone && digitsOf(r.phone).includes(digits)) || (r.document && digitsOf(r.document).includes(digits)))) {
      reason = "casou por telefone/documento";
    } else {
      const hit = terms.find((t) => r.name.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").includes(t));
      reason = hit ? `casou pelo nome ("${hit}")` : "casou pelo nome";
    }
    return {
      patientId: r.id,
      name: r.name,
      phone: r.phone,
      stage: r.stage,
      reason,
      lastContact: lastByPatient.get(r.id) ?? null,
      diagnosis: clinicalAllowed ? (dxByPatient.get(r.id) ?? null) : undefined,
    };
  });
}

// ---------------------------------------------------------------------------
// §8.4 — Próxima ação sobre um contato.
// ---------------------------------------------------------------------------

export type CopilotNextAction = {
  action: string;
  rationale: string;
  dueHint?: string | null;
};

// Para INSTANTES reais (createdAt/dueAt/happenedAt — o processo roda em UTC):
// renderiza no fuso da clínica (Brasília).
function fmtDate(d: Date): string {
  return new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" }).format(d);
}
// Para o startsAt de consulta, que é FLUTUANTE (parede SP guardada como UTC): mostra
// os dígitos UTC crus, igual à agenda e aos lembretes. Aplicar o fuso SP aqui (como
// fmtDate) adiantava o horário em 3h (09:00 aparecia 06:00 na sugestão ao atendente).
function fmtDateFloating(d: Date): string {
  return new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }).format(d);
}
// Instante UTC real de um startsAt flutuante, para cálculos de prazo contra o now real.
const toRealUtc = (floating: Date) => new Date(floating.getTime() - spOffsetMinutes(floating) * 60000);

export async function copilotNextAction(scope: TenantScope, patientId: string): Promise<CopilotNextAction | null> {
  const pat = await db
    .select({ id: patients.id, name: patients.name, stage: patients.stage, lgpd: patients.lgpdStatus })
    .from(patients)
    .where(and(eq(patients.id, patientId), tenantFilter(scope, patients.companyId, patients.clinicId)))
    .limit(1);
  if (!pat[0]) return null;
  if (pat[0].lgpd === "anonymized") {
    return { action: "Nenhuma ação", rationale: "Contato anonimizado (LGPD); dados pessoais indisponíveis." };
  }

  const now = new Date();
  // "now" no espaço flutuante (= now - 3h) para comparar com o startsAt flutuante:
  // uma consulta é futura quando seu instante REAL >= now. Sem isto, uma consulta
  // que começa nas próximas ~3h reais era descartada da sugestão.
  const nowFloat = new Date(now.getTime() + spOffsetMinutes(now) * 60000);
  // Próxima consulta futura não cancelada.
  const upcoming = await db
    .select({ id: appointments.id, startsAt: appointments.startsAt, status: appointments.status })
    .from(appointments)
    .where(and(
      eq(appointments.patientId, patientId),
      tenantFilter(scope, appointments.companyId, appointments.clinicId),
      gte(appointments.startsAt, nowFloat),
      sql`${appointments.status} not in ('canceled','no_show')`,
    ))
    .orderBy(appointments.startsAt)
    .limit(1);

  // Tarefa aberta ligada ao contato.
  const openTask = await db
    .select({ id: tasks.id, title: tasks.title, dueAt: tasks.dueAt })
    .from(tasks)
    .where(and(
      eq(tasks.linkContactId, patientId),
      tenantFilter(scope, tasks.companyId, tasks.clinicId),
      inArray(tasks.status, ["todo", "doing"]),
    ))
    .orderBy(tasks.dueAt)
    .limit(1);

  // Regras determinísticas, em ordem de prioridade.
  if (upcoming[0]) {
    const appt = upcoming[0];
    const hoursTo = (toRealUtc(appt.startsAt).getTime() - now.getTime()) / 3600000;
    if (appt.status === "scheduled" && hoursTo <= 48) {
      return {
        action: `Confirmar a consulta de ${fmtDateFloating(appt.startsAt)}`,
        rationale: "Há uma consulta agendada ainda não confirmada nas próximas 48h.",
        dueHint: fmtDateFloating(appt.startsAt),
      };
    }
    return {
      action: `Preparar a consulta de ${fmtDateFloating(appt.startsAt)}`,
      rationale: `Consulta ${appt.status === "confirmed" ? "confirmada" : "agendada"} à frente; nada urgente agora.`,
      dueHint: fmtDateFloating(appt.startsAt),
    };
  }

  if (openTask[0]) {
    return {
      action: `Concluir a tarefa: ${openTask[0].title}`,
      rationale: "Há uma tarefa em aberto ligada a este contato e nenhuma consulta futura.",
      dueHint: openTask[0].dueAt ? fmtDate(openTask[0].dueAt) : null,
    };
  }

  // Sem consulta futura e sem tarefa: decide pela etapa do funil.
  const stage = pat[0].stage;
  if (stage === "lead" || stage === "contacted") {
    return { action: "Entrar em contato para agendar", rationale: `Contato na etapa "${stage}" sem consulta agendada.` };
  }
  if (stage === "attended" || stage === "follow_up") {
    return { action: "Agendar retorno / acompanhamento", rationale: `Contato já atendido (etapa "${stage}") sem próxima consulta.` };
  }
  if (stage === "scheduled") {
    return { action: "Verificar a consulta deste contato", rationale: "Etapa indica agendado, mas não há consulta futura ativa — revisar." };
  }
  return { action: "Revisar o contato", rationale: `Sem consulta futura, sem tarefa aberta (etapa "${stage}").` };
}

// ---------------------------------------------------------------------------
// §8.3 — Resumo do prontuário para um membro autorizado da equipe.
// A liberação (patients.view) e o log da exceção de nota clínica ficam na action.
// ---------------------------------------------------------------------------

export type CopilotRecordSummary = {
  patientName: string;
  allergies: string | null;
  riskFlags: string | null;
  lastEncounter: { happenedAt: string; complaint: string | null; diagnosis: string | null } | null;
  activeProblems: { label: string; code: string | null }[];
  currentMeds: { name: string; dose: string | null }[];
  encounterCount: number;
  text: string;
};

export async function copilotRecordSummary(scope: TenantScope, patientId: string): Promise<CopilotRecordSummary | null> {
  const pat = await db
    .select({ id: patients.id, name: patients.name, allergies: patients.allergies, riskFlags: patients.riskFlags, lgpd: patients.lgpdStatus })
    .from(patients)
    .where(and(eq(patients.id, patientId), tenantFilter(scope, patients.companyId, patients.clinicId)))
    .limit(1);
  if (!pat[0]) return null;
  if (pat[0].lgpd === "anonymized") return null;

  const encs = await db
    .select({ happenedAt: encounters.happenedAt, complaint: encounters.complaint, diagnosis: encounters.diagnosis, assessment: encounters.assessment })
    .from(encounters)
    .where(and(eq(encounters.patientId, patientId), tenantFilter(scope, encounters.companyId, encounters.clinicId)))
    .orderBy(desc(encounters.happenedAt));

  const probs = await db
    .select({ label: problems.label, code: problems.code })
    .from(problems)
    .where(and(eq(problems.patientId, patientId), eq(problems.status, "active"), tenantFilter(scope, problems.companyId, problems.clinicId)))
    .orderBy(desc(problems.createdAt));

  const meds = await db
    .select({ name: medications.name, dose: medications.dose })
    .from(medications)
    .where(and(eq(medications.patientId, patientId), eq(medications.status, "current"), tenantFilter(scope, medications.companyId, medications.clinicId)))
    .orderBy(desc(medications.createdAt));

  const last = encs[0]
    ? { happenedAt: fmtDate(encs[0].happenedAt), complaint: encs[0].complaint, diagnosis: (encs[0].diagnosis || encs[0].assessment || "") || null }
    : null;

  const lines: string[] = [`Resumo do prontuário de ${pat[0].name} (${encs.length} atendimento(s)).`];
  if (pat[0].allergies) lines.push(`Alergias: ${pat[0].allergies}.`);
  if (pat[0].riskFlags) lines.push(`Sinalizadores de risco: ${pat[0].riskFlags}.`);
  if (last) lines.push(`Último atendimento (${last.happenedAt}): ${last.complaint || "sem queixa registrada"}${last.diagnosis ? ` — ${last.diagnosis}` : ""}.`);
  if (probs.length) lines.push(`Problemas ativos: ${probs.map((p) => `${p.label}${p.code ? ` (${p.code})` : ""}`).join("; ")}.`);
  if (meds.length) lines.push(`Medicações em uso: ${meds.map((m) => `${m.name}${m.dose ? ` ${m.dose}` : ""}`).join("; ")}.`);
  if (!last && !probs.length && !meds.length) lines.push("Sem histórico clínico registrado ainda.");
  lines.push("Resumo gerado para revisão humana; não substitui a leitura do prontuário.");

  return {
    patientName: pat[0].name,
    allergies: pat[0].allergies ?? null,
    riskFlags: pat[0].riskFlags ?? null,
    lastEncounter: last ? { happenedAt: last.happenedAt, complaint: last.complaint, diagnosis: last.diagnosis } : null,
    activeProblems: probs.map((p) => ({ label: p.label, code: p.code })),
    currentMeds: meds.map((m) => ({ name: m.name, dose: m.dose })),
    encounterCount: encs.length,
    text: lines.join(" "),
  };
}

// ---------------------------------------------------------------------------
// §8.2 — Sugestão de resposta (determinística) que a secretária edita e envia.
// Reusa o mesmo roteador de fluxo do agente, mas o resultado é um RASCUNHO para
// a equipe, nunca enviado automaticamente.
// ---------------------------------------------------------------------------

export type CopilotSuggestion = { reply: string; qualification: string };

export async function copilotSuggestReplyFromConversation(
  scope: TenantScope,
  conversationId: string,
): Promise<CopilotSuggestion | null> {
  // Escopo por empresa além do conversationId: a função recebe `scope` e, como
  // todas as outras leituras deste arquivo, isola o inquilino — assim nunca lê
  // mensagens de outra empresa mesmo se um chamador passar um id não validado
  // (defesa em profundidade; hoje o único chamador já confere a posse).
  const msgs = await db
    .select({ direction: waMessages.direction, body: waMessages.body })
    .from(waMessages)
    .where(and(eq(waMessages.conversationId, conversationId), eq(waMessages.companyId, scope.companyId)))
    .orderBy(desc(waMessages.createdAt))
    .limit(20);
  if (msgs.length === 0) return null;

  // Última mensagem recebida do paciente (a que precisa de resposta).
  const lastIn = msgs.find((m) => m.direction === "in" && (m.body ?? "").trim());
  const text = (lastIn?.body ?? msgs[msgs.length - 1]?.body ?? "").toLowerCase();
  return buildSuggestion(text);
}

export function buildSuggestion(lowerText: string): CopilotSuggestion {
  const flags: string[] = [];
  if (has(lowerText, URGENCY)) flags.push("urgência relatada");
  if (has(lowerText, COMPLAINT)) flags.push("insatisfação/reclamação");
  if (has(lowerText, CLINICAL)) flags.push("conteúdo clínico (não aconselhar; direcionar à equipe)");

  const flow = pickFlow(lowerText);
  let reply: string;
  switch (flow) {
    case "scheduling":
      reply = "Posso verificar os horários disponíveis e já deixar sua consulta agendada. Qual período fica melhor para você?";
      break;
    case "payment":
      reply = "Consigo te enviar o link de pagamento para confirmar o horário. Prefere pagar por PIX?";
      break;
    case "new_patient":
      reply = "Seja bem-vindo! Me conta rapidamente o que você está precisando para eu te direcionar certinho.";
      break;
    case "returning_patient":
      reply = "Que bom falar com você de novo! Como posso te ajudar hoje?";
      break;
    case "follow_up":
      reply = "Passando para saber como você está desde a última consulta. Está tudo bem com o tratamento?";
      break;
    default:
      reply = "Oi! Posso ajudar com agendamento, informações da clínica e dúvidas gerais. Como posso te ajudar?";
  }
  if (flags.includes("urgência relatada")) {
    reply = "Entendi a urgência. Vou te ajudar agora mesmo — já estou verificando aqui para te dar um retorno rápido.";
  }

  const qualification =
    `Fluxo: ${flow}.` + (flags.length ? ` Atenção: ${flags.join("; ")}.` : " Sem sinais de urgência ou reclamação.");
  return { reply, qualification };
}
