"use server";

import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { waConversations, waMessages, patients } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { chat, transcribe, aiConfigured, parseJsonLoose, AiNotConfigured } from "@/lib/ai";
import { copilotSuggestReplyFromConversation } from "@/lib/ai/copilot";

export type SuggestResult = {
  configured: boolean;
  reply?: string;
  qualification?: string;
  error?: string;
};

// IA de atendimento/qualificação/agendamento: lê a conversa e sugere resposta.
export async function suggestReply(conversationId: string): Promise<SuggestResult> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");

  // Copiloto da equipe (§8.2): mesmo sem LLM conectado, o atendente recebe uma
  // sugestão determinística que ele edita e envia. Nunca é enviada sozinha.
  if (!aiConfigured()) {
    const owns = await db
      .select({ id: waConversations.id })
      .from(waConversations)
      .where(and(eq(waConversations.id, conversationId), tenantFilter(user, waConversations.companyId, waConversations.clinicId)))
      .limit(1);
    if (!owns[0]) return { configured: true, error: "Conversa não encontrada." };
    const s = await copilotSuggestReplyFromConversation(user, conversationId);
    if (!s) return { configured: true, error: "Sem mensagens para sugerir uma resposta." };
    return { configured: true, reply: s.reply, qualification: s.qualification };
  }

  const conv = await db
    .select({
      id: waConversations.id,
      contactName: waConversations.contactName,
    })
    .from(waConversations)
    .where(
      and(
        eq(waConversations.id, conversationId),
        tenantFilter(user, waConversations.companyId, waConversations.clinicId),
      ),
    )
    .limit(1);
  if (!conv[0]) return { configured: true, error: "Conversa não encontrada." };

  const msgs = await db
    .select({ direction: waMessages.direction, body: waMessages.body })
    .from(waMessages)
    .where(eq(waMessages.conversationId, conversationId))
    .orderBy(asc(waMessages.createdAt));

  const transcript = msgs
    .map((m) => `${m.direction === "in" ? "Paciente" : "Clínica"}: ${m.body}`)
    .join("\n");

  try {
    const out = await chat(
      [
        {
          role: "system",
          content:
            "Você é a assistente de uma clínica médica no Brasil, atendendo pacientes pelo WhatsApp. " +
            "Leia a conversa e responda em JSON com duas chaves: " +
            '"qualification" (uma frase curta: o que o paciente quer, urgência, particular ou convênio) e ' +
            '"reply" (uma resposta curta, cordial e objetiva em português para enviar ao paciente, ' +
            "avançando para o agendamento quando fizer sentido). Seja breve para economizar custo.",
        },
        { role: "user", content: transcript || "Sem mensagens ainda." },
      ],
      { maxTokens: 300 },
    );
    const parsed = parseJsonLoose<{ qualification?: string; reply?: string }>(out);
    if (parsed?.reply) {
      return { configured: true, reply: parsed.reply, qualification: parsed.qualification };
    }
    return { configured: true, reply: out };
  } catch (e) {
    if (e instanceof AiNotConfigured) return { configured: false };
    return { configured: true, error: "Falha ao consultar a IA." };
  }
}

export type SummaryResult = {
  configured: boolean;
  summary?: { complaint: string; notes: string; diagnosis: string };
  error?: string;
};

// IA de resumo de consulta: transforma a transcrição em um rascunho estruturado.
export async function summarizeTranscript(
  patientId: string,
  transcriptText: string,
): Promise<SummaryResult> {
  const user = await requireUser();
  await assertCap(user, "patients.view");
  if (!aiConfigured()) return { configured: false };
  if (!transcriptText.trim()) return { configured: true, error: "Sem transcrição." };

  const owns = await db
    .select({ id: patients.id, consentStatus: patients.consentStatus })
    .from(patients)
    .where(and(eq(patients.id, patientId), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  if (!owns[0]) return { configured: true, error: "Paciente fora do seu acesso." };
  // Uso clínico de IA sobre os dados do paciente depende de consentimento (regras §39:
  // "recording ... AI clinical use"; §63 scribe). Sem consentimento registrado não
  // envia a transcrição da consulta ao provedor de IA — mesma régua dos envios ao
  // paciente (exames/receitas/documentos). Resultado discriminado: a tela mostra o erro.
  if (owns[0].consentStatus !== "granted")
    return { configured: true, error: "Sem consentimento do paciente para uso de IA clínica. Registre o consentimento no cadastro (LGPD) antes de resumir a consulta." };

  try {
    const out = await chat(
      [
        {
          role: "system",
          content:
            "Você resume consultas médicas para o prontuário. A partir da transcrição, responda em JSON com " +
            '"complaint" (queixa principal, curta), "notes" (evolução, exame e conduta, objetivo) e ' +
            '"diagnosis" (hipótese diagnóstica, com CID quando possível). Português, conciso, sem inventar dados.',
        },
        { role: "user", content: transcriptText.slice(0, 8000) },
      ],
      { maxTokens: 500 },
    );
    const parsed = parseJsonLoose<{ complaint?: string; notes?: string; diagnosis?: string }>(out);
    return {
      configured: true,
      summary: {
        complaint: parsed?.complaint ?? "",
        notes: parsed?.notes ?? out,
        diagnosis: parsed?.diagnosis ?? "",
      },
    };
  } catch (e) {
    if (e instanceof AiNotConfigured) return { configured: false };
    return { configured: true, error: "Falha ao consultar a IA." };
  }
}
