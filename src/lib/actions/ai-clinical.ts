"use server";

import { and, desc, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { encounters, encounterAiDrafts, patients, documents, waConversations, waMessages, whatsappChannels } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { withContactLock } from "@/lib/inbox/contact-lock";
import { logAudit } from "@/lib/audit";
import { aiConfigured, aiModelName, chat, parseJsonLoose } from "@/lib/ai";
import { interpretAttachment, canSendDocumentToPatient, type AttachmentInterpretation } from "@/lib/ai/clinical-aware";
import { CLINICAL_ROLES } from "@/lib/referrals";
import { providerSend } from "@/lib/whatsapp/provider";
import { checkFeature } from "@/lib/entitlements";
import type { CurrentUser } from "@/lib/auth";

export type AiAssistState = { error?: string; ok?: boolean; info?: string } | undefined;

// Assistência de IA é exclusiva do médico autor do atendimento (spec 8.9).
// Nunca disponível a perfis não-clínicos; o recurso é por plano (nota em 11.x).
async function loadEncounter(user: CurrentUser, encounterId: string) {
  const rows = await db
    .select()
    .from(encounters)
    .where(and(eq(encounters.id, encounterId), tenantFilter(user, encounters.companyId, encounters.clinicId)))
    .limit(1);
  return rows[0];
}
async function requireAuthorDraft(encounterId: string) {
  const user = await requireUser();
  await assertCap(user, "patients.view");
  if (user.role !== "doctor") throw new Error("A assistência de IA é exclusiva do médico.");
  const enc = await loadEncounter(user, encounterId);
  if (!enc) throw new Error("Atendimento fora do seu acesso.");
  if (enc.doctorId !== user.id) throw new Error("Apenas o autor usa a assistência de IA.");
  return { user, enc };
}
async function getOrCreateDraft(user: CurrentUser, enc: typeof encounters.$inferSelect) {
  // Caminho rápido sem contenção: na grande maioria o rascunho já existe.
  const rows = await db.select().from(encounterAiDrafts).where(eq(encounterAiDrafts.encounterId, enc.id)).limit(1);
  if (rows[0]) return rows[0];
  // Não há UNIQUE em encounter_id (só o índice NÃO-único aidraft_encounter_idx),
  // então o read-then-insert acima tem corrida. Dois writes concorrentes no MESMO
  // atendimento novo — o médico grava "no celular ou no computador" (§8.9), os dois
  // abertos ao mesmo tempo; ou duplo-clique entre capturar-consentimento e
  // gerar-rascunho — passavam ambos pelo "não existe" e criavam DOIS rascunhos para
  // um único atendimento. Depois, todo .limit(1) em aceitar/descartar/gerar pega um
  // rascunho arbitrário: consentimento registrado na linha A mas rascunho gerado na
  // linha B faz acceptAiDraft ver status != "ready" e sair no-op — conteúdo clínico
  // perdido em silêncio. Re-checa + insere sob a trava (mesmo padrão de
  // ensureConversation/ensureDefaultReminders), chaveada pelo atendimento, para que
  // o 2º pedido espere o 1º comitar, releia a linha recém-gravada e a reaproveite.
  return withContactLock(user.companyId, `enc-ai-draft:${enc.id}`, async (tx) => {
    const again = await tx.select().from(encounterAiDrafts).where(eq(encounterAiDrafts.encounterId, enc.id)).limit(1);
    if (again[0]) return again[0];
    const [created] = await tx
      .insert(encounterAiDrafts)
      .values({ companyId: user.companyId, clinicId: enc.clinicId, encounterId: enc.id, patientId: enc.patientId, createdBy: user.id })
      .returning();
    return created;
  });
}
function revalidate(patientId: string, encId: string) {
  revalidatePath(`/pacientes/${patientId}/prontuario/atendimento/${encId}`);
}

// Estrutura o texto em S/O/A/P. Com IA conectada, pede ao modelo; sem IA, usa
// uma heurística local honestamente sinalizada (nunca um "chute confiante").
async function structure(transcript: string): Promise<{ s: string; o: string; a: string; p: string; flagged: string | null; model: string | null }> {
  if (aiConfigured()) {
    try {
      const out = await chat(
        [
          { role: "system", content: "Você estrutura uma consulta médica em pt-BR no formato SOAP. Responda SOMENTE um JSON {\"subjective\":\"\",\"objective\":\"\",\"assessment\":\"\",\"plan\":\"\",\"lowConfidence\":\"\"}. Não invente dados: o que estiver inaudível ou incerto vai em lowConfidence para o médico preencher. Você assiste, não decide." },
          { role: "user", content: transcript.slice(0, 6000) },
        ],
        { maxTokens: 700 },
      );
      const j = parseJsonLoose<{ subjective?: string; objective?: string; assessment?: string; plan?: string; lowConfidence?: string }>(out);
      if (j) {
        return {
          s: (j.subjective ?? "").trim(),
          o: (j.objective ?? "").trim(),
          a: (j.assessment ?? "").trim(),
          p: (j.plan ?? "").trim(),
          flagged: (j.lowConfidence ?? "").trim() || null,
          model: aiModelName(),
        };
      }
    } catch {
      // cai para a heurística local abaixo
    }
  }
  // Heurística local (sem IA): distribui por pistas e sinaliza baixa confiança.
  const sentences = transcript.split(/(?<=[.!?])\s+|\n+/).map((x) => x.trim()).filter(Boolean);
  const buckets = { s: [] as string[], o: [] as string[], a: [] as string[], p: [] as string[] };
  for (const sen of sentences) {
    const l = sen.toLowerCase();
    if (/(conduta|prescrev|solicit|retorn|orient|encaminh|receit)/.test(l)) buckets.p.push(sen);
    else if (/(hip[óo]tese|diagn[óo]stico|avalia|cid|suspeita)/.test(l)) buckets.a.push(sen);
    else if (/(exame|press[ãa]o|pa |auscult|palpa|temperatura|fc |fr |spo2|sinais vitais|inspe)/.test(l)) buckets.o.push(sen);
    else buckets.s.push(sen);
  }
  return {
    s: buckets.s.join(" "),
    o: buckets.o.join(" "),
    a: buckets.a.join(" "),
    p: buckets.p.join(" "),
    flagged: "Rascunho estruturado localmente (IA não conectada). Revise cada seção antes de aceitar; nada aqui é decisão clínica.",
    model: "local",
  };
}

export async function captureRecordingConsent(formData: FormData): Promise<void> {
  const { user, enc } = await requireAuthorDraft(String(formData.get("encounterId") ?? ""));
  if (enc.status !== "draft") return;
  const draft = await getOrCreateDraft(user, enc);
  // So registra (e audita) na transicao real false->true (eq consentCaptured false +
  // RETURNING): consentimento de gravacao/transcricao e um evento de conformidade. Sem
  // o gate, um re-clique/POST repetido gravava uma SEGUNDA trilha "Registrou o
  // consentimento..." sobre um consentimento ja capturado - um registro LGPD falso/
  // duplicado. Espelha confirmSensitive (knowledge) e sendExternalReferral.
  const captured = await db
    .update(encounterAiDrafts)
    .set({ consentCaptured: true, updatedAt: new Date() })
    .where(and(eq(encounterAiDrafts.id, draft.id), eq(encounterAiDrafts.consentCaptured, false)))
    .returning({ id: encounterAiDrafts.id });
  if (!captured[0]) { revalidate(enc.patientId, enc.id); return; }
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "ai.assist.consent", targetType: "patient", targetId: enc.patientId, targetLabel: enc.id.slice(0, 8), detail: "Registrou o consentimento do paciente para gravação/transcrição" },
  );
  revalidate(enc.patientId, enc.id);
}

export async function generateAiDraft(_prev: AiAssistState, formData: FormData): Promise<AiAssistState> {
  const { user, enc } = await requireAuthorDraft(String(formData.get("encounterId") ?? ""));
  // Gating por plano (Fase 7 §6.1): a IA clínica é do Profissional+.
  const feat = await checkFeature(user.companyId, "ai_clinical");
  if (!feat.ok) return { error: feat.message };
  if (enc.status !== "draft") return { error: "O atendimento já foi assinado." };
  const draft = await getOrCreateDraft(user, enc);
  if (!draft.consentCaptured) return { error: "Registre o consentimento do paciente antes de transcrever." };

  const transcript = String(formData.get("transcript") ?? "").trim();
  if (transcript.length < 10) return { error: "Cole ou dite a transcrição da consulta para gerar o rascunho." };

  const r = await structure(transcript);
  await db
    .update(encounterAiDrafts)
    .set({
      transcript,
      draftSubjective: r.s || null,
      draftObjective: r.o || null,
      draftAssessment: r.a || null,
      draftPlan: r.p || null,
      flagged: r.flagged,
      status: "ready",
      aiAssisted: true,
      model: r.model,
      updatedAt: new Date(),
    })
    .where(eq(encounterAiDrafts.id, draft.id));
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "ai.assist.draft", targetType: "patient", targetId: enc.patientId, targetLabel: enc.id.slice(0, 8), detail: `Gerou um rascunho de IA (${r.model})` },
  );
  revalidate(enc.patientId, enc.id);
  return { ok: true, info: "Rascunho gerado. Revise antes de aceitar." };
}

// Aceita o rascunho no atendimento: copia para as seções SOAP (que o médico
// ainda edita e assina manualmente). Nunca finaliza sozinho.
export async function acceptAiDraft(formData: FormData): Promise<void> {
  const { user, enc } = await requireAuthorDraft(String(formData.get("encounterId") ?? ""));
  if (enc.status !== "draft") return;
  const rows = await db.select().from(encounterAiDrafts).where(eq(encounterAiDrafts.encounterId, enc.id)).limit(1);
  const draft = rows[0];
  if (!draft || draft.status !== "ready") return;

  // Mescla com o que já existe na seção (não sobrescreve texto do médico).
  const merge = (existing: string | null, add: string | null) => {
    const a = (existing ?? "").trim();
    const b = (add ?? "").trim();
    if (!b) return existing;
    return a ? `${a}\n${b}` : b;
  };
  // Mescla na MESMA transação, sob a trava da linha do atendimento (FOR UPDATE),
  // relendo o texto ATUAL das seções. A ORDEM importa: trava + relê o status do
  // atendimento ANTES de reivindicar o rascunho, para nunca precisar "reverter" um
  // claim. Antes o código reivindicava o rascunho (ready->accepted) e, se o
  // atendimento tivesse saído de "draft" na janela, dava um `return` cru dentro da
  // transação achando que revertia — mas em Drizzle/pg um return NORMAL COMITA
  // (só um throw dá rollback), então o rascunho ficava "accepted" sem o conteúdo
  // entrar no prontuário: conteúdo clínico silenciosamente perdido e rascunho preso
  // (não é mais "ready", não dá para re-aceitar). Reordenado, as três proteções
  // seguem valendo:
  //  - assinatura em paralelo: se o atendimento não está mais em "draft" quando
  //    pegamos a trava, saímos ANTES de reivindicar — o rascunho continua "ready"
  //    (honesto e re-tentável);
  //  - duplo-clique: o claim segue condicional (status "ready"); o 2o aceite, já sob
  //    a trava do atendimento, casa 0 linhas e sai — o texto da IA nunca é apendado
  //    duas vezes;
  //  - autosave manual concorrente (saveEncounterDraft grava as mesmas colunas SOAP):
  //    a trava + releitura garantem apêndice ao texto atual do médico, nunca sobre
  //    uma base obsoleta.
  let merged = false;
  await db.transaction(async (tx) => {
    const [cur] = await tx
      .select({
        status: encounters.status,
        subjective: encounters.subjective,
        objective: encounters.objective,
        assessment: encounters.assessment,
        plan: encounters.plan,
      })
      .from(encounters)
      .where(eq(encounters.id, enc.id))
      .for("update");
    if (!cur || cur.status !== "draft") return; // nada reivindicado ainda: sair é no-op
    const claimed = await tx
      .update(encounterAiDrafts)
      .set({ status: "accepted", acceptedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(encounterAiDrafts.id, draft.id), eq(encounterAiDrafts.status, "ready")))
      .returning({ id: encounterAiDrafts.id });
    if (!claimed[0]) return; // outro aceite já reivindicou: no-op (sem mudar o atendimento)
    await tx
      .update(encounters)
      .set({
        subjective: merge(cur.subjective, draft.draftSubjective),
        objective: merge(cur.objective, draft.draftObjective),
        assessment: merge(cur.assessment, draft.draftAssessment),
        plan: merge(cur.plan, draft.draftPlan),
        updatedAt: new Date(),
      })
      .where(eq(encounters.id, enc.id));
    merged = true;
  });
  if (!merged) return;
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "ai.assist.accept", targetType: "patient", targetId: enc.patientId, targetLabel: enc.id.slice(0, 8), detail: "Aceitou o rascunho de IA no atendimento (assinatura segue manual, atribuída ao médico)" },
  );
  revalidate(enc.patientId, enc.id);
}

export async function discardAiDraft(formData: FormData): Promise<void> {
  const { user, enc } = await requireAuthorDraft(String(formData.get("encounterId") ?? ""));
  const rows = await db.select().from(encounterAiDrafts).where(eq(encounterAiDrafts.encounterId, enc.id)).limit(1);
  const draft = rows[0];
  if (!draft) return;
  await db
    .update(encounterAiDrafts)
    .set({ status: "discarded", draftSubjective: null, draftObjective: null, draftAssessment: null, draftPlan: null, transcript: null, flagged: null, updatedAt: new Date() })
    .where(eq(encounterAiDrafts.id, draft.id));
  revalidate(enc.patientId, enc.id);
}

// ---------------------------------------------------------------------------
// §9.1 — Interpretação de anexo: a IA lê um exame/documento que o paciente
// enviou ou a equipe subiu e devolve um RESUMO para revisão humana, com nota de
// confiança. Nunca é uma leitura clínica autônoma e nunca escreve no prontuário.
// ---------------------------------------------------------------------------

export type InterpretResult = { ok: boolean; error?: string; interpretation?: AttachmentInterpretation };

export async function interpretAttachmentAction(documentId: string): Promise<InterpretResult> {
  const user = await requireUser();
  await assertCap(user, "patients.view");

  const rows = await db
    .select()
    .from(documents)
    .where(and(eq(documents.id, documentId), tenantFilter(user, documents.companyId, documents.clinicId)))
    .limit(1);
  const doc = rows[0];
  if (!doc) return { ok: false, error: "Documento fora do seu acesso." };
  if (doc.deletedAt) return { ok: false, error: "Documento excluído." };
  // Conteúdo clínico só é interpretado por perfil clínico; o balcão fica nos
  // administrativos (mesmo gate da galeria de documentos).
  if (!doc.administrative && !CLINICAL_ROLES.has(user.role)) {
    return { ok: false, error: "O seu perfil só interpreta documentos administrativos." };
  }

  const interpretation = interpretAttachment({ fileName: doc.fileName, category: doc.category, note: doc.note, kind: doc.kind });
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    {
      action: "ai.attachment.interpret",
      targetType: "patient",
      targetId: doc.patientId,
      targetLabel: doc.fileName,
      detail: "IA gerou um resumo do anexo para revisão humana (não é leitura clínica autônoma)",
    },
  );
  return { ok: true, interpretation };
}

// ---------------------------------------------------------------------------
// §9.2 — Envio de documento ao paciente: só acontece depois que o backend confere
// permissão (inbox) e o consentimento do contato. O mesmo portão governa o
// caminho da IA (ferramenta send_document) e o do balcão.
// ---------------------------------------------------------------------------

export type SendDocResult = { ok: boolean; error?: string; sent?: boolean; notSentReason?: string };

export async function sendDocumentToPatientAction(documentId: string, patientId: string): Promise<SendDocResult> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");

  const [doc] = await db
    .select()
    .from(documents)
    .where(and(eq(documents.id, documentId), tenantFilter(user, documents.companyId, documents.clinicId)))
    .limit(1);
  if (!doc) return { ok: false, error: "Documento fora do seu acesso." };

  const [pat] = await db
    .select({ id: patients.id, name: patients.name, phone: patients.phone, consentStatus: patients.consentStatus })
    .from(patients)
    .where(and(eq(patients.id, patientId), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  if (!pat) return { ok: false, error: "Contato fora do seu acesso." };

  const gate = canSendDocumentToPatient({
    docPatientId: doc.patientId,
    targetPatientId: pat.id,
    administrative: doc.administrative,
    deletedAt: doc.deletedAt,
    consentStatus: pat.consentStatus,
  });
  if (!gate.ok) {
    await logAudit(
      { id: user.id, name: user.name, companyId: user.companyId },
      { action: "ai.document.send.blocked", targetType: "patient", targetId: pat.id, targetLabel: doc.fileName, detail: `Envio de documento bloqueado: ${gate.reason}` },
    );
    return { ok: false, error: gate.reason };
  }

  // Portão passou: envia pelo mesmo caminho do inbox, se houver uma conversa.
  let sent = false;
  // Motivo honesto quando o portão passou mas a entrega NÃO aconteceu. A trilha de
  // auditoria não pode afirmar "liberado ao paciente" se nada saiu: sem conversa de
  // WhatsApp ativa, sem telefone, canal indisponível ou falha do provedor, o
  // documento foi AUTORIZADO (permissão+consentimento conferidos) mas não entregue.
  let notSentReason: string | null = "sem conversa de WhatsApp ativa com o paciente";
  const [conv] = await db
    .select({ id: waConversations.id, channelId: waConversations.channelId })
    .from(waConversations)
    .where(and(eq(waConversations.patientId, pat.id), tenantFilter(user, waConversations.companyId, waConversations.clinicId)))
    .orderBy(desc(waConversations.lastMessageAt))
    .limit(1);
  if (!pat.phone) notSentReason = "o contato não tem telefone cadastrado";
  else if (!conv) notSentReason = "sem conversa de WhatsApp ativa com o paciente";
  if (conv && pat.phone) {
    const [ch] = await db
      .select({ id: whatsappChannels.id, mode: whatsappChannels.mode, phoneNumberId: whatsappChannels.phoneNumberId })
      .from(whatsappChannels)
      .where(and(eq(whatsappChannels.id, conv.channelId ?? ""), tenantFilter(user, whatsappChannels.companyId, whatsappChannels.clinicId)))
      .limit(1);
    if (!ch) {
      notSentReason = "canal de WhatsApp indisponível";
    } else {
      const r = await providerSend({ mode: ch.mode, phoneNumberId: ch.phoneNumberId, toPhone: pat.phone, kind: "media", body: doc.fileName, fileName: doc.fileName, mediaType: doc.kind });
      await db.insert(waMessages).values({
        companyId: user.companyId,
        conversationId: conv.id,
        channelId: ch.id,
        direction: "out",
        kind: "document",
        body: doc.fileName,
        fileName: doc.fileName,
        providerMessageId: r.ok ? r.providerMessageId : null,
        status: r.ok ? "sent" : "failed",
        statusDetail: r.ok ? null : r.error,
      });
      sent = r.ok;
      notSentReason = r.ok ? null : `falha no envio pelo WhatsApp: ${r.error}`;
      await db.update(waConversations).set({ lastMessageAt: new Date() }).where(eq(waConversations.id, conv.id));
    }
  }

  // Auditoria honesta: só registra entrega quando o documento realmente saiu; caso
  // contrário registra a liberação (autorização) com o motivo de não ter sido enviado.
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    sent
      ? { action: "ai.document.send", targetType: "patient", targetId: pat.id, targetLabel: doc.fileName, detail: "Documento enviado ao paciente (permissão e consentimento conferidos)" }
      : { action: "ai.document.send", targetType: "patient", targetId: pat.id, targetLabel: doc.fileName, detail: `Documento liberado (permissão e consentimento conferidos), mas não enviado: ${notSentReason}` },
  );
  // Devolve ao cliente o estado REAL da entrega: autorizado+enviado, ou
  // autorizado mas não enviado com o motivo específico — a tela não pode dizer
  // "enviado" quando nada saiu (regra "sem falso sucesso").
  return { ok: true, sent, notSentReason: sent ? undefined : notSentReason ?? undefined };
}
