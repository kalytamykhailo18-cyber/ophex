"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { encounters, encounterAiDrafts, patients } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { aiConfigured, aiModelName, chat, parseJsonLoose } from "@/lib/ai";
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
  const rows = await db.select().from(encounterAiDrafts).where(eq(encounterAiDrafts.encounterId, enc.id)).limit(1);
  if (rows[0]) return rows[0];
  const [created] = await db
    .insert(encounterAiDrafts)
    .values({ companyId: user.companyId, clinicId: enc.clinicId, encounterId: enc.id, patientId: enc.patientId, createdBy: user.id })
    .returning();
  return created;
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
  await db.update(encounterAiDrafts).set({ consentCaptured: true, updatedAt: new Date() }).where(eq(encounterAiDrafts.id, draft.id));
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "ai.assist.consent", targetType: "patient", targetId: enc.patientId, targetLabel: enc.id.slice(0, 8), detail: "Registrou o consentimento do paciente para gravação/transcrição" },
  );
  revalidate(enc.patientId, enc.id);
}

export async function generateAiDraft(_prev: AiAssistState, formData: FormData): Promise<AiAssistState> {
  const { user, enc } = await requireAuthorDraft(String(formData.get("encounterId") ?? ""));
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
  await db
    .update(encounters)
    .set({
      subjective: merge(enc.subjective, draft.draftSubjective),
      objective: merge(enc.objective, draft.draftObjective),
      assessment: merge(enc.assessment, draft.draftAssessment),
      plan: merge(enc.plan, draft.draftPlan),
      updatedAt: new Date(),
    })
    .where(eq(encounters.id, enc.id));
  await db.update(encounterAiDrafts).set({ status: "accepted", acceptedAt: new Date(), updatedAt: new Date() }).where(eq(encounterAiDrafts.id, draft.id));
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
