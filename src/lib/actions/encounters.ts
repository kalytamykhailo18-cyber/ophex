"use server";

import { z } from "zod";
import { and, desc, eq, ne } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { encounters, encounterDiagnoses, encounterAddenda, problems, patients } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { logContactEvent } from "@/lib/contact-events";
import { findCid10 } from "@/lib/cid10";
import { VITAL_FIELDS } from "@/lib/vitals";
import type { CurrentUser } from "@/lib/auth";

export type EncounterState = { error?: string; ok?: boolean; savedAt?: string } | undefined;

// Autoria estruturada do prontuário é só do médico (spec 8.2). Visualização
// (admin/dono) é tratada na página; aqui barramos a escrita.
async function requireDoctor(): Promise<CurrentUser> {
  const user = await requireUser();
  await assertCap(user, "patients.view");
  if (user.role !== "doctor") {
    throw new Error("Apenas o profissional de saúde registra no prontuário.");
  }
  return user;
}

async function ownedPatient(user: CurrentUser, patientId: string) {
  const rows = await db
    .select({ id: patients.id, clinicId: patients.clinicId, name: patients.name, lgpd: patients.lgpdStatus })
    .from(patients)
    .where(and(eq(patients.id, patientId), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  return rows[0];
}

async function loadEncounter(user: CurrentUser, id: string) {
  const rows = await db
    .select()
    .from(encounters)
    .where(and(eq(encounters.id, id), tenantFilter(user, encounters.companyId, encounters.clinicId)))
    .limit(1);
  return rows[0];
}

function revalidateEncounter(patientId: string, encId: string) {
  revalidatePath(`/pacientes/${patientId}/prontuario`);
  revalidatePath(`/pacientes/${patientId}/prontuario/atendimento/${encId}`);
  revalidatePath(`/pacientes/${patientId}`);
}

// ---- Registro rápido (contato 360): cria um atendimento já finalizado -------
const quickSchema = z.object({
  patientId: z.string().uuid(),
  complaint: z.string().optional(),
  notes: z.string().min(1, "Escreva a evolução do atendimento."),
  diagnosis: z.string().optional(),
});

export async function createEncounter(
  _prev: EncounterState,
  formData: FormData,
): Promise<EncounterState> {
  const user = await requireUser();
  await assertCap(user, "patients.view");
  const parsed = quickSchema.safeParse({
    patientId: formData.get("patientId"),
    complaint: formData.get("complaint") || undefined,
    notes: formData.get("notes"),
    diagnosis: formData.get("diagnosis") || undefined,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };

  const patient = await ownedPatient(user, parsed.data.patientId);
  if (!patient) return { error: "Paciente fora do seu acesso." };
  // Titular anonimizado (LGPD §12): prontuário preservado só para LEITURA; não se
  // grava NOVO atendimento numa ficha legalmente apagada. Recusa com resultado
  // discriminado (visível), rede de segurança para POST direto.
  if (patient.lgpd === "anonymized") return { error: "Titular anonimizado (LGPD): o prontuário fica em leitura e não aceita novos atendimentos." };

  // O registro rápido nasce assinado: é uma evolução curta já concluída.
  await db.insert(encounters).values({
    companyId: user.companyId,
    clinicId: patient.clinicId,
    patientId: patient.id,
    doctorId: user.role === "doctor" ? user.id : null,
    status: "signed",
    complaint: parsed.data.complaint?.trim() || null,
    notes: parsed.data.notes.trim(),
    diagnosis: parsed.data.diagnosis?.trim() || null,
    signedAt: new Date(),
    signedBy: user.id,
  });

  // Paridade de AUDITORIA com o fluxo estruturado: este registro nasce "signed" e
  // fica imediatamente bloqueado para edição (todos os caminhos de escrita rejeitam
  // status=signed, só aceitando adendo) — é um registro clínico assinado, legalmente
  // relevante. O fluxo estruturado audita start + sign; sem esta linha a evolução
  // rápida criava um prontuário ASSINADO sem nenhum rastro de quem registrou/assinou.
  // Mesma ação clinical.encounter.sign para agrupar com os demais assinados; o detalhe
  // revela que foi pela via rápida.
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "clinical.encounter.sign", targetType: "patient", targetId: patient.id, targetLabel: patient.name, detail: "Registrou e assinou uma evolução rápida (bloqueada)" },
  );

  revalidatePath(`/pacientes/${patient.id}`);
  revalidatePath(`/pacientes/${patient.id}/prontuario`);
  return { ok: true };
}

// ---- Iniciar um atendimento estruturado (rascunho) --------------------------
export async function startEncounter(formData: FormData): Promise<void> {
  const user = await requireDoctor();
  const patientId = String(formData.get("patientId") ?? "");
  const appointmentId = String(formData.get("appointmentId") ?? "") || null;
  const patient = await ownedPatient(user, patientId);
  if (!patient) throw new Error("Paciente fora do seu acesso.");
  // Titular anonimizado (LGPD §12): não inicia um novo atendimento estruturado numa
  // ficha apagada (preservada só para leitura). Redireciona ao prontuário com o
  // motivo visível em vez de criar o rascunho (rede de segurança para POST direto).
  if (patient.lgpd === "anonymized") redirect(`/pacientes/${patient.id}/prontuario?err=anonimizado`);

  const [created] = await db
    .insert(encounters)
    .values({
      companyId: user.companyId,
      clinicId: patient.clinicId,
      patientId: patient.id,
      doctorId: user.id,
      appointmentId,
      status: "draft",
    })
    .returning({ id: encounters.id });

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "clinical.encounter.start", targetType: "patient", targetId: patient.id, targetLabel: patient.name, detail: "Iniciou um atendimento (rascunho)" },
  );

  redirect(`/pacientes/${patient.id}/prontuario/atendimento/${created.id}`);
}

// ---- Autossalvar o rascunho -------------------------------------------------
const draftSchema = z.object({
  id: z.string().uuid(),
  complaint: z.string().optional(),
  subjective: z.string().optional(),
  objective: z.string().optional(),
  assessment: z.string().optional(),
  plan: z.string().optional(),
  returnInDays: z.coerce.number().int().min(1).max(3650).optional(),
});

export async function saveEncounterDraft(
  _prev: EncounterState,
  formData: FormData,
): Promise<EncounterState> {
  const user = await requireDoctor();
  const parsed = draftSchema.safeParse({
    id: formData.get("id"),
    complaint: formData.get("complaint") || undefined,
    subjective: formData.get("subjective") || undefined,
    objective: formData.get("objective") || undefined,
    assessment: formData.get("assessment") || undefined,
    plan: formData.get("plan") || undefined,
    returnInDays: formData.get("returnInDays") || undefined,
  });
  if (!parsed.success) return { error: "Dados inválidos." };

  const enc = await loadEncounter(user, parsed.data.id);
  if (!enc) return { error: "Atendimento fora do seu acesso." };
  if (enc.doctorId !== user.id) return { error: "Somente o autor edita este atendimento." };
  if (enc.status === "signed") return { error: "Atendimento já assinado: use um adendo." };

  // Vitais: colhe cada campo do template presente no formulário.
  const vitals: Record<string, string> = {};
  for (const f of VITAL_FIELDS) {
    const v = formData.get(`vital_${f.key}`);
    if (v != null && String(v).trim()) vitals[f.key] = String(v).trim();
  }

  // Grava condicionado a AINDA estar em "draft" (+ RETURNING). O enc.status acima é
  // leitura anterior à escrita: um autossalvamento numa aba defasada (ele dispara
  // sozinho) podia comitar DEPOIS de o mesmo autor assinar noutra aba, sobrescrevendo
  // um prontuário JÁ ASSINADO (imutável). Mesma proteção atômica do signEncounter e do
  // add/removeDiagnosis (que travam a linha). 0 linhas = assinado nesse meio: não
  // afirma "salvo" sobre um registro assinado; devolve o mesmo aviso do check acima.
  const saved = await db
    .update(encounters)
    .set({
      complaint: parsed.data.complaint?.trim() || null,
      subjective: parsed.data.subjective?.trim() || null,
      objective: parsed.data.objective?.trim() || null,
      assessment: parsed.data.assessment?.trim() || null,
      plan: parsed.data.plan?.trim() || null,
      returnInDays: parsed.data.returnInDays ?? null,
      vitals: Object.keys(vitals).length ? vitals : null,
      updatedAt: new Date(),
    })
    .where(and(eq(encounters.id, enc.id), eq(encounters.status, "draft")))
    .returning({ id: encounters.id });
  if (!saved[0]) return { error: "Atendimento já assinado: use um adendo." };

  revalidateEncounter(enc.patientId, enc.id);
  return { ok: true, savedAt: new Date().toISOString() };
}

// ---- Puxar o atendimento anterior (carry-forward) ---------------------------
export async function carryForward(formData: FormData): Promise<void> {
  const user = await requireDoctor();
  const id = String(formData.get("id") ?? "");
  const enc = await loadEncounter(user, id);
  if (!enc) throw new Error("Atendimento fora do seu acesso.");
  if (enc.doctorId !== user.id || enc.status === "signed") return;

  const [prev] = await db
    .select()
    .from(encounters)
    .where(
      and(
        eq(encounters.patientId, enc.patientId),
        eq(encounters.status, "signed"),
        ne(encounters.id, enc.id),
        tenantFilter(user, encounters.companyId, encounters.clinicId),
      ),
    )
    .orderBy(desc(encounters.happenedAt))
    .limit(1);
  if (!prev) return;

  const tag = (s: string | null) => (s && s.trim() ? `[copiado do atendimento anterior]\n${s.trim()}` : null);
  // Condicionado a AINDA estar em "draft": o enc.status lido acima é anterior à escrita;
  // sem o guard, um "Assinar" concorrente do mesmo autor (outra aba) entre a leitura e
  // este update faria o carry-forward sobrescrever um prontuário JÁ ASSINADO (imutável).
  // Mesma proteção do saveEncounterDraft/signEncounter/add-remove-Diagnosis.
  await db
    .update(encounters)
    .set({
      subjective: enc.subjective?.trim() ? enc.subjective : tag(prev.subjective),
      objective: enc.objective?.trim() ? enc.objective : tag(prev.objective),
      assessment: enc.assessment?.trim() ? enc.assessment : tag(prev.assessment),
      plan: enc.plan?.trim() ? enc.plan : tag(prev.plan),
      updatedAt: new Date(),
    })
    .where(and(eq(encounters.id, enc.id), eq(encounters.status, "draft")));

  revalidateEncounter(enc.patientId, enc.id);
}

// ---- Diagnósticos CID-10 ----------------------------------------------------
export async function addDiagnosis(_prev: EncounterState, formData: FormData): Promise<EncounterState> {
  const user = await requireDoctor();
  const id = String(formData.get("id") ?? "");
  const code = String(formData.get("code") ?? "").trim();
  const toProblemList = formData.get("toProblemList") === "1";
  const enc = await loadEncounter(user, id);
  if (!enc) return { error: "Atendimento fora do seu acesso." };
  if (enc.doctorId !== user.id) return { error: "Somente o autor edita este atendimento." };
  // Um atendimento ASSINADO é imutável (só adendo): sem esta trava dava para
  // ACRESCENTAR um diagnóstico (e jogá-lo na lista de problemas) depois da
  // assinatura — e removeDiagnosis já barra o signed, então nem dava para
  // desfazer. Espelha saveEncounterDraft/removeDiagnosis.
  if (enc.status === "signed") return { error: "Atendimento já assinado: use um adendo." };

  const hit = findCid10(code);
  if (!hit) return { error: "Código CID-10 não encontrado." };

  // Trava a linha do atendimento (FOR UPDATE) e relê o status SOB a trava antes de
  // inserir. O check de status acima é uma leitura anterior à escrita: sem a trava,
  // um "Assinar" concorrente (duplo-clique/duas abas do mesmo médico) podia assinar
  // ENTRE a leitura e o insert, e o diagnóstico (e o problema) caía num atendimento
  // JÁ ASSINADO — um registro clínico imutável mutado por baixo. Serializa com o
  // signEncounter (que também toca a linha): ou o diagnóstico entra antes da
  // assinatura, ou a trava vê "signed" e recusa. A checagem de duplicidade também vai
  // para dentro da trava (a tabela não tem índice único (encounterId, code), então um
  // clique duplo gravava duas linhas idênticas). Espelha o tiss.addGuideItem.
  const result = await db.transaction(async (tx) => {
    const [cur] = await tx
      .select({ status: encounters.status })
      .from(encounters)
      .where(eq(encounters.id, enc.id))
      .for("update");
    if (!cur || cur.status !== "draft") return { signed: true as const };

    const [dup] = await tx
      .select({ id: encounterDiagnoses.id })
      .from(encounterDiagnoses)
      .where(and(eq(encounterDiagnoses.encounterId, enc.id), eq(encounterDiagnoses.code, hit.code)))
      .limit(1);
    if (dup) return { dup: true as const };

    await tx.insert(encounterDiagnoses).values({
      companyId: user.companyId,
      clinicId: enc.clinicId,
      encounterId: enc.id,
      code: hit.code,
      label: hit.label,
    });

    // Vincula ao problema (spec 8.2 "links the diagnosis to the problem list").
    // Dedup na LISTA DE PROBLEMAS por CID ativo: o guard de dup acima só cobre
    // encounterDiagnoses DESTE atendimento, então um CID já ATIVO na lista (de um
    // atendimento anterior ou de um lançamento manual) era duplicado ao marcar
    // "lista de problemas" num novo atendimento — a lista mostrava a mesma condição
    // crônica duas vezes. Só pula o problema; o diagnóstico do atendimento continua
    // sendo registrado (o diagnóstico ocorreu NESTE atendimento, mesmo sendo crônico).
    if (toProblemList) {
      const [existingProblem] = await tx
        .select({ id: problems.id })
        .from(problems)
        .where(and(eq(problems.patientId, enc.patientId), eq(problems.code, hit.code), eq(problems.status, "active")))
        .limit(1);
      if (!existingProblem) {
        await tx.insert(problems).values({
          companyId: user.companyId,
          clinicId: enc.clinicId,
          patientId: enc.patientId,
          code: hit.code,
          label: hit.label,
          createdBy: user.id,
        });
      }
    }
    return { ok: true as const };
  });

  if ("signed" in result) return { error: "Atendimento já assinado: use um adendo." };
  if ("dup" in result) return { error: "Este diagnóstico já consta neste atendimento." };

  revalidateEncounter(enc.patientId, enc.id);
  return { ok: true };
}

export async function removeDiagnosis(formData: FormData): Promise<void> {
  const user = await requireDoctor();
  const dxId = String(formData.get("dxId") ?? "");
  const rows = await db
    .select({ id: encounterDiagnoses.id, encounterId: encounterDiagnoses.encounterId })
    .from(encounterDiagnoses)
    .where(and(eq(encounterDiagnoses.id, dxId), tenantFilter(user, encounterDiagnoses.companyId, encounterDiagnoses.clinicId)))
    .limit(1);
  const row = rows[0];
  if (!row) return;
  const enc = await loadEncounter(user, row.encounterId);
  if (!enc || enc.doctorId !== user.id || enc.status === "signed") return;
  // Trava a linha do atendimento (FOR UPDATE) e relê o status SOB a trava antes de
  // apagar, igual ao addDiagnosis (irmão): o enc.status lido acima é anterior à escrita.
  // Sem a trava, um signEncounter concorrente podia comitar na janela entre a leitura e
  // o DELETE, e removeríamos um diagnóstico de um atendimento JÁ ASSINADO — registro
  // clínico imutável, cujas mudanças pós-assinatura só valem por adendo. O signEncounter
  // também toca a linha do atendimento, então ou o diagnóstico sai antes da assinatura,
  // ou a trava vê "signed" e recusa.
  const removed = await db.transaction(async (tx) => {
    const [cur] = await tx
      .select({ status: encounters.status })
      .from(encounters)
      .where(eq(encounters.id, enc.id))
      .for("update");
    if (!cur || cur.status !== "draft") return false;
    await tx.delete(encounterDiagnoses).where(eq(encounterDiagnoses.id, row.id));
    return true;
  });
  if (removed) revalidateEncounter(enc.patientId, enc.id);
}

// ---- Assinar/finalizar (bloqueia) -------------------------------------------
export async function signEncounter(_prev: EncounterState, formData: FormData): Promise<EncounterState> {
  const user = await requireDoctor();
  const id = String(formData.get("id") ?? "");
  const enc = await loadEncounter(user, id);
  if (!enc) return { error: "Atendimento fora do seu acesso." };
  if (enc.doctorId !== user.id) return { error: "Somente o autor assina este atendimento." };
  if (enc.status === "signed") return { error: "Atendimento já assinado." };

  // Persiste o que está na tela antes de validar, para a assinatura não depender
  // do autossalvamento ter concluído.
  const complaint = String(formData.get("complaint") ?? "").trim();
  const subjective = String(formData.get("subjective") ?? "").trim();
  const objective = String(formData.get("objective") ?? "").trim();
  const assessment = String(formData.get("assessment") ?? "").trim();
  const plan = String(formData.get("plan") ?? "").trim();
  const returnRaw = parseInt(String(formData.get("returnInDays") ?? ""), 10);
  const returnInDays = Number.isFinite(returnRaw) && returnRaw >= 1 && returnRaw <= 3650 ? returnRaw : null;
  const vitals: Record<string, string> = {};
  for (const f of VITAL_FIELDS) {
    const v = formData.get(`vital_${f.key}`);
    if (v != null && String(v).trim()) vitals[f.key] = String(v).trim();
  }

  // Campos obrigatórios (spec 8.2): avaliação e conduta. Se faltarem, bloqueia
  // listando o que está pendente (sem gravar a assinatura).
  const missing: string[] = [];
  if (!assessment) missing.push("Avaliação");
  if (!plan) missing.push("Conduta");
  if (missing.length) {
    // Salva o rascunho condicionado a AINDA estar em "draft" (+ RETURNING). Sem o
    // guard de status, este UPDATE era cru (where só pelo id): se o MESMO autor
    // assinou numa outra aba (com os campos preenchidos) entre o loadEncounter e
    // aqui, esta aba defasada — que caiu no ramo "faltam campos" com avaliação/
    // conduta VAZIAS — sobrescrevia o registro JÁ ASSINADO, zerando assessment/plan
    // de um prontuário imutável. Agora, se não há mais rascunho (0 linhas), o
    // atendimento já foi assinado concorrentemente: trata como resolvido em vez de
    // cobrar campos de um registro que já está assinado.
    const savedDraft = await db
      .update(encounters)
      .set({
        complaint: complaint || null,
        subjective: subjective || null,
        objective: objective || null,
        assessment: assessment || null,
        plan: plan || null,
        returnInDays,
        vitals: Object.keys(vitals).length ? vitals : null,
        updatedAt: new Date(),
      })
      .where(and(eq(encounters.id, enc.id), eq(encounters.status, "draft")))
      .returning({ id: encounters.id });
    if (!savedDraft[0]) return { ok: true };
    return { error: `Preencha antes de assinar: ${missing.join(", ")}.` };
  }

  // Assinatura condicionada a AINDA estar em rascunho (RETURNING): o check de
  // status acima é uma leitura anterior à escrita, então dois cliques em "Assinar"
  // (ou duas abas) gravavam a assinatura duas vezes — sobrescrevendo signedAt/
  // signedBy e duplicando o evento de prontuário e a auditoria num registro clínico.
  // Só o pedido que de fato assina (linha retornada) dispara os efeitos colaterais.
  const signed = await db
    .update(encounters)
    .set({
      complaint: complaint || null,
      subjective: subjective || null,
      objective: objective || null,
      assessment,
      plan,
      returnInDays,
      vitals: Object.keys(vitals).length ? vitals : null,
      status: "signed",
      signedAt: new Date(),
      signedBy: user.id,
      happenedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(and(eq(encounters.id, enc.id), eq(encounters.status, "draft")))
    .returning({ id: encounters.id });
  // Outro pedido assinou primeiro (duplo-clique): a assinatura já existe, então
  // trata como sucesso sem repetir evento/auditoria.
  if (!signed[0]) return { ok: true };

  await logContactEvent({
    companyId: user.companyId,
    clinicId: enc.clinicId,
    patientId: enc.patientId,
    actor: { id: user.id, name: user.name },
    kind: "note",
    detail: "Atendimento assinado no prontuário",
  });
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "clinical.encounter.sign", targetType: "patient", targetId: enc.patientId, targetLabel: enc.complaint || "Atendimento", detail: "Assinou um atendimento (bloqueado)" },
  );

  revalidateEncounter(enc.patientId, enc.id);
  return { ok: true };
}

// ---- Adendo datado a um atendimento assinado --------------------------------
const addendumSchema = z.object({
  id: z.string().uuid(),
  text: z.string().min(1, "Escreva o adendo."),
});

export async function addAddendum(_prev: EncounterState, formData: FormData): Promise<EncounterState> {
  const user = await requireDoctor();
  const parsed = addendumSchema.safeParse({ id: formData.get("id"), text: formData.get("text") });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };

  const enc = await loadEncounter(user, parsed.data.id);
  if (!enc) return { error: "Atendimento fora do seu acesso." };
  if (enc.status !== "signed") return { error: "O adendo só vale após a assinatura." };

  await db.insert(encounterAddenda).values({
    companyId: user.companyId,
    clinicId: enc.clinicId,
    encounterId: enc.id,
    authorId: user.id,
    authorName: user.name,
    text: parsed.data.text.trim(),
  });

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "clinical.encounter.addendum", targetType: "patient", targetId: enc.patientId, targetLabel: enc.complaint || "Atendimento", detail: "Acrescentou um adendo a um atendimento assinado" },
  );

  revalidateEncounter(enc.patientId, enc.id);
  return { ok: true };
}
