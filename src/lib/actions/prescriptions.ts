"use server";

import { z } from "zod";
import { and, eq, ne } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { prescriptions, prescriptionItems, prescriptionTemplates, medications, patients } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { isControlledName, checkPrescriptionSafety } from "@/lib/meds";
import type { CurrentUser } from "@/lib/auth";

export type RxState = {
  error?: string;
  ok?: boolean;
  requireAck?: boolean;
  conflicts?: string[];
} | undefined;

async function requireDoctor(): Promise<CurrentUser> {
  const user = await requireUser();
  await assertCap(user, "patients.view");
  if (user.role !== "doctor") throw new Error("Apenas o profissional de saúde emite receitas.");
  return user;
}

async function ownedPatient(user: CurrentUser, patientId: string) {
  const rows = await db
    .select({ id: patients.id, clinicId: patients.clinicId, name: patients.name, allergies: patients.allergies, consentStatus: patients.consentStatus, lgpd: patients.lgpdStatus })
    .from(patients)
    .where(and(eq(patients.id, patientId), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  return rows[0];
}

async function loadRx(user: CurrentUser, id: string) {
  const rows = await db
    .select()
    .from(prescriptions)
    .where(and(eq(prescriptions.id, id), tenantFilter(user, prescriptions.companyId, prescriptions.clinicId)))
    .limit(1);
  return rows[0];
}

function revalidateRx(patientId: string, rxId: string) {
  revalidatePath(`/pacientes/${patientId}/prontuario`);
  revalidatePath(`/pacientes/${patientId}/prontuario/receita/${rxId}`);
}

async function recomputeControlled(rxId: string) {
  // Serializa o recálculo do flag "controlado" com trava de linha (SELECT ... FOR
  // UPDATE), como tiss.recomputeTotal faz com o total. O flag é um OR dos itens;
  // sem a trava, dois add/remove de item da mesma receita em paralelo (ou add +
  // aplicar modelo) podiam intercalar leitura e escrita e deixar o flag DEFASADO
  // (lost update). E um "controlado=false" indevido é grave: sendPrescription só
  // BLOQUEIA o envio eletrônico quando controlled=true, então um flag perdido
  // liberaria uma receita controlada para entrega eletrônica — falha de compliance.
  // A trava faz o último recompute ler o conjunto final de itens e gravar o certo.
  await db.transaction(async (tx) => {
    const [rx] = await tx
      .select({ id: prescriptions.id })
      .from(prescriptions)
      .where(eq(prescriptions.id, rxId))
      .for("update");
    if (!rx) return;
    const items = await tx.select({ controlled: prescriptionItems.controlled }).from(prescriptionItems).where(eq(prescriptionItems.prescriptionId, rxId));
    const controlled = items.some((i) => i.controlled);
    await tx.update(prescriptions).set({ controlled, updatedAt: new Date() }).where(eq(prescriptions.id, rxId));
  });
}

function splitList(s: string | null): string[] {
  if (!s) return [];
  return s.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean);
}

// ---- Criar receita (rascunho) e abrir o editor ------------------------------
export async function createPrescription(formData: FormData): Promise<void> {
  const user = await requireDoctor();
  const patientId = String(formData.get("patientId") ?? "");
  const encounterId = String(formData.get("encounterId") ?? "") || null;
  const patient = await ownedPatient(user, patientId);
  if (!patient) throw new Error("Paciente fora do seu acesso.");
  // Titular anonimizado (LGPD §12): prontuário em leitura; não abre nova receita numa
  // ficha apagada. Redireciona com o motivo visível (a página já esconde a autoria;
  // isto cobre POST direto).
  if (patient.lgpd === "anonymized") redirect(`/pacientes/${patient.id}/prontuario?err=anonimizado`);

  const [created] = await db
    .insert(prescriptions)
    .values({ companyId: user.companyId, clinicId: patient.clinicId, patientId: patient.id, doctorId: user.id, encounterId, status: "draft" })
    .returning({ id: prescriptions.id });

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "rx.create", targetType: "patient", targetId: patient.id, targetLabel: patient.name, detail: "Iniciou uma receita (rascunho)" },
  );
  redirect(`/pacientes/${patient.id}/prontuario/receita/${created.id}`);
}

// ---- Itens ------------------------------------------------------------------
const itemSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1, "Informe o medicamento."),
  dose: z.string().optional(),
  route: z.string().optional(),
  frequency: z.string().optional(),
  duration: z.string().optional(),
  quantity: z.string().optional(),
  instructions: z.string().optional(),
});

export async function addRxItem(_prev: RxState, formData: FormData): Promise<RxState> {
  const user = await requireDoctor();
  const parsed = itemSchema.safeParse({
    id: formData.get("id"),
    name: formData.get("name"),
    dose: formData.get("dose") || undefined,
    route: formData.get("route") || undefined,
    frequency: formData.get("frequency") || undefined,
    duration: formData.get("duration") || undefined,
    quantity: formData.get("quantity") || undefined,
    instructions: formData.get("instructions") || undefined,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };

  const rx = await loadRx(user, parsed.data.id);
  if (!rx) return { error: "Receita fora do seu acesso." };
  if (rx.doctorId !== user.id) return { error: "Somente o autor edita esta receita." };
  if (rx.status !== "draft") return { error: "A receita já foi assinada ou cancelada." };

  const name = parsed.data.name.trim();
  // Insere sob a trava da linha da receita (FOR UPDATE) re-checando status=draft: o
  // rx.status acima é leitura anterior à escrita. Sem a trava, um "Assinar" concorrente
  // (que lê os itens, checa alergia/interação e transiciona para signature_pending)
  // entre a leitura e o insert deixaria este item NOVO entrar numa receita indo para
  // assinatura SEM passar pela checagem de segurança — um item clínico não verificado
  // (possível alérgeno/controlado). signPrescription agora também lê os itens e
  // transiciona sob a mesma trava, então os dois serializam: ou o item entra antes
  // (e é checado na assinatura), ou a trava vê que saiu de draft e recusa. INC568.
  const inserted = await db.transaction(async (tx) => {
    const [cur] = await tx.select({ status: prescriptions.status }).from(prescriptions).where(eq(prescriptions.id, rx.id)).for("update");
    if (!cur || cur.status !== "draft") return false;
    await tx.insert(prescriptionItems).values({
      companyId: user.companyId,
      clinicId: rx.clinicId,
      prescriptionId: rx.id,
      name,
      dose: parsed.data.dose?.trim() || null,
      route: parsed.data.route?.trim() || null,
      frequency: parsed.data.frequency?.trim() || null,
      duration: parsed.data.duration?.trim() || null,
      quantity: parsed.data.quantity?.trim() || null,
      instructions: parsed.data.instructions?.trim() || null,
      controlled: isControlledName(name),
    });
    return true;
  });
  if (!inserted) return { error: "A receita já foi assinada ou cancelada." };
  await recomputeControlled(rx.id);
  revalidateRx(rx.patientId, rx.id);
  return { ok: true };
}

export async function removeRxItem(formData: FormData): Promise<void> {
  const user = await requireDoctor();
  const itemId = String(formData.get("itemId") ?? "");
  const rows = await db
    .select({ id: prescriptionItems.id, prescriptionId: prescriptionItems.prescriptionId })
    .from(prescriptionItems)
    .where(and(eq(prescriptionItems.id, itemId), tenantFilter(user, prescriptionItems.companyId, prescriptionItems.clinicId)))
    .limit(1);
  const row = rows[0];
  if (!row) return;
  const rx = await loadRx(user, row.prescriptionId);
  if (!rx || rx.doctorId !== user.id || rx.status !== "draft") return;
  // Remove sob a trava da linha da receita (FOR UPDATE) re-checando status=draft, em
  // paridade com addRxItem (INC568): o rx.status acima é leitura anterior à escrita.
  // Sem a trava, um "Assinar" concorrente (que lê os itens, checa alergia/interação e
  // transiciona sob a mesma trava) entre a leitura e o DELETE deixaria este item SAIR
  // de uma receita já assinada — a assinatura digital passaria a cobrir um conjunto de
  // itens diferente do que foi verificado e gravado (e o item removido pode ser um
  // controlado). Os dois serializam: ou o item sai antes da assinatura, ou a trava vê
  // que saiu de draft e recusa a remoção.
  const deleted = await db.transaction(async (tx) => {
    const [cur] = await tx.select({ status: prescriptions.status }).from(prescriptions).where(eq(prescriptions.id, rx.id)).for("update");
    if (!cur || cur.status !== "draft") return false;
    await tx.delete(prescriptionItems).where(eq(prescriptionItems.id, row.id));
    return true;
  });
  if (!deleted) return;
  await recomputeControlled(rx.id);
  revalidateRx(rx.patientId, rx.id);
}

// ---- Assinar: checa alergia/interação; exige aceite com motivo --------------
export async function signPrescription(_prev: RxState, formData: FormData): Promise<RxState> {
  const user = await requireDoctor();
  const id = String(formData.get("id") ?? "");
  const overrideReason = String(formData.get("overrideReason") ?? "").trim();

  const rx = await loadRx(user, id);
  if (!rx) return { error: "Receita fora do seu acesso." };
  if (rx.doctorId !== user.id) return { error: "Somente o autor assina esta receita." };
  if (!(rx.status === "draft" || rx.status === "signature_failed")) {
    return { error: "A receita não está em estado de assinatura." };
  }

  const patient = await ownedPatient(user, rx.patientId);
  // Titular anonimizado (LGPD §12): createPrescription já barra criar receita numa
  // ficha apagada, mas um RASCUNHO feito ANTES da anonimização ainda podia ser
  // assinado depois — e assinar finaliza um artefato clínico/legal NOVO (receita
  // assinada, controlada inclusive), que é justamente a atividade clínica proibida
  // sobre contato anonimizado (mesma classe de INC 1678 pacotes e INC 1685
  // sequências). O envio já cai no portão de consentimento (anonimizar zera
  // consentStatus→withdrawn), mas a assinatura não tinha trava. O rascunho segue
  // como registro retido (pode ser cancelado), só não avança para assinado.
  if (patient?.lgpd === "anonymized") {
    return { error: "Paciente anonimizado (LGPD): a receita não pode ser assinada." };
  }

  // Lê os itens, checa a segurança e transiciona SOB a trava da linha (FOR UPDATE),
  // para serializar com addRxItem/applyRxTemplate (que inserem itens sob a mesma
  // trava): assim nenhum item NOVO entra ENTRE a checagem de alergia/interação e a
  // transição para assinatura. Sem a trava, o item era lido fora de qualquer trava e
  // um insert concorrente deixava um item não verificado ir para assinatura. O
  // status também é relido sob a trava (RETURNING deixou de ser necessário). O alerta
  // interruptivo (requireAck) retorna de dentro da tx sem gravar (rollback da trava).
  const outcome = await db.transaction(async (tx) => {
    const [cur] = await tx
      .select({ status: prescriptions.status })
      .from(prescriptions)
      .where(eq(prescriptions.id, rx.id))
      .for("update");
    if (!cur || !(cur.status === "draft" || cur.status === "signature_failed")) return { stale: true as const };
    const items = await tx.select({ name: prescriptionItems.name }).from(prescriptionItems).where(eq(prescriptionItems.prescriptionId, rx.id));
    if (items.length === 0) return { empty: true as const };
    const currentMeds = await tx
      .select({ name: medications.name })
      .from(medications)
      .where(and(eq(medications.patientId, rx.patientId), eq(medications.status, "current"), tenantFilter(user, medications.companyId, medications.clinicId)));
    const { allergyConflicts, interactionWarnings } = checkPrescriptionSafety(
      items.map((i) => i.name),
      splitList(patient?.allergies ?? null),
      currentMeds.map((m) => m.name),
    );
    const conflicts = [...allergyConflicts, ...interactionWarnings];
    // Alerta interruptivo: exige aceite com motivo (spec 8.3) antes de transicionar.
    if (conflicts.length > 0 && !overrideReason) return { requireAck: true as const, conflicts };
    await tx
      .update(prescriptions)
      .set({
        status: "signature_pending",
        signatureProvider: "memed",
        signatureError: null,
        overrideReason: overrideReason || rx.overrideReason || null,
        updatedAt: new Date(),
      })
      .where(eq(prescriptions.id, rx.id));
    return { ok: true as const, overrode: conflicts.length > 0 };
  });

  if ("stale" in outcome) return { error: "A receita não está mais em estado de assinatura." };
  if ("empty" in outcome) return { error: "Adicione ao menos um item antes de assinar." };
  if ("requireAck" in outcome) {
    return { requireAck: true, conflicts: outcome.conflicts, error: "Conflito detectado. Confirme com uma justificativa para prosseguir." };
  }

  // O override é gravado (spec 8.3): auditoria do aceite do alerta, após o commit.
  if (outcome.overrode) {
    await logAudit(
      { id: user.id, name: user.name, companyId: user.companyId },
      { action: "rx.override", targetType: "patient", targetId: rx.patientId, targetLabel: patient?.name ?? "Paciente", detail: `Ignorou alerta ao prescrever: ${overrideReason}` },
    );
  }
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "rx.sign_request", targetType: "patient", targetId: rx.patientId, targetLabel: patient?.name ?? "Paciente", detail: "Enviou a receita para assinatura" },
  );

  revalidateRx(rx.patientId, rx.id);
  return { ok: true };
}

// ---- Retorno do provedor de assinatura (simulado) ---------------------------
// Na integração real estes dois estados chegam por webhook do Memed/ICP-Brasil.
export async function confirmSignature(formData: FormData): Promise<void> {
  const user = await requireDoctor();
  const rx = await loadRx(user, String(formData.get("id") ?? ""));
  if (!rx || rx.doctorId !== user.id || rx.status !== "signature_pending") return;
  const ref = `MEMED-${rx.id.slice(0, 8).toUpperCase()}`;
  // Só assina se AINDA estiver pendente (RETURNING): se a receita foi cancelada
  // ou falhou entre a leitura e esta escrita, não a ressuscita para "assinada"
  // (uma receita controlada cancelada virando assinada é um artefato grave).
  const signed = await db
    .update(prescriptions)
    .set({ status: "signed", signatureRef: ref, signedAt: new Date(), signedBy: user.id, updatedAt: new Date() })
    .where(and(eq(prescriptions.id, rx.id), eq(prescriptions.status, "signature_pending")))
    .returning({ id: prescriptions.id });
  if (!signed[0]) return;
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "rx.signed", targetType: "patient", targetId: rx.patientId, targetLabel: ref, detail: "Receita assinada pelo provedor" },
  );
  revalidateRx(rx.patientId, rx.id);
}

export async function failSignature(formData: FormData): Promise<void> {
  const user = await requireDoctor();
  const rx = await loadRx(user, String(formData.get("id") ?? ""));
  if (!rx || rx.doctorId !== user.id || rx.status !== "signature_pending") return;
  // Só marca falha se ainda pendente (RETURNING): não sobrepõe uma assinatura
  // já confirmada nem um cancelamento que correu em paralelo.
  const failed = await db
    .update(prescriptions)
    .set({ status: "signature_failed", signatureError: "Certificado indisponível no provedor. Tente novamente.", updatedAt: new Date() })
    .where(and(eq(prescriptions.id, rx.id), eq(prescriptions.status, "signature_pending")))
    .returning({ id: prescriptions.id });
  if (!failed[0]) return;
  revalidateRx(rx.patientId, rx.id);
}

// ---- Enviar ao paciente (com consentimento) ---------------------------------
export async function sendPrescription(formData: FormData): Promise<void> {
  const user = await requireDoctor();
  const channel = String(formData.get("channel") ?? "whatsapp");
  const rx = await loadRx(user, String(formData.get("id") ?? ""));
  if (!rx || rx.doctorId !== user.id) return;
  if (rx.status !== "signed") return;
  const patient = await ownedPatient(user, rx.patientId);
  if (!patient) return;

  // Todas as escritas abaixo condicionam ao estado "signed" (RETURNING), como as
  // demais transições (assinar/confirmar/cancelar): se a receita foi cancelada
  // entre a leitura e a escrita (ex.: noutra aba), NÃO a marcamos como enviada nem
  // "bloqueada" — enviar/anotar uma receita cancelada ao paciente é um artefato.
  const onlyIfSigned = () => and(eq(prescriptions.id, rx.id), eq(prescriptions.status, "signed"));

  // Controlado não vai por envio eletrônico; consentimento é obrigatório.
  if (rx.controlled) {
    await db.update(prescriptions).set({ sentAt: new Date(), sentChannel: channel, sentResult: "bloqueado: receita controlada não é enviada eletronicamente", updatedAt: new Date() }).where(onlyIfSigned());
    revalidateRx(rx.patientId, rx.id);
    return;
  }
  if (patient.consentStatus !== "granted") {
    await db.update(prescriptions).set({ sentAt: new Date(), sentChannel: channel, sentResult: "bloqueado: sem consentimento do paciente", updatedAt: new Date() }).where(onlyIfSigned());
    revalidateRx(rx.patientId, rx.id);
    return;
  }

  const delivered = await db
    .update(prescriptions)
    .set({ sentAt: new Date(), sentChannel: channel, sentResult: "entregue", updatedAt: new Date() })
    .where(onlyIfSigned())
    .returning({ id: prescriptions.id });
  if (!delivered[0]) return; // receita saiu de "signed" (cancelada em paralelo)
  // Relato fiel (mesma correção da liberação de exame): o sistema NÃO transmite
  // a receita por aqui (não há providerSend nem artefato compartilhável do lado
  // do paciente; sentResult/sentChannel só alimentam o display da ficha). Esta
  // ação REGISTRA que o profissional entregou a receita ao paciente pelo canal
  // escolhido; a auditoria não pode afirmar que "enviou" algo que não saiu.
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "rx.send", targetType: "patient", targetId: rx.patientId, targetLabel: patient.name, detail: `Registrou a entrega da receita ao paciente (${channel})` },
  );
  revalidateRx(rx.patientId, rx.id);
}

// ---- Cancelar (mantém o registro) -------------------------------------------
export async function cancelPrescription(formData: FormData): Promise<void> {
  const user = await requireDoctor();
  const reason = String(formData.get("reason") ?? "").trim();
  const rx = await loadRx(user, String(formData.get("id") ?? ""));
  if (!rx || rx.doctorId !== user.id || rx.status === "canceled") return;
  if (!reason) return;
  // Cancelamento atômico (RETURNING): só o primeiro cancelamento registra a
  // auditoria; dois cliques simultâneos não geram dois eventos de cancelamento.
  const canceled = await db
    .update(prescriptions)
    .set({ status: "canceled", canceledAt: new Date(), canceledReason: reason, updatedAt: new Date() })
    .where(and(eq(prescriptions.id, rx.id), ne(prescriptions.status, "canceled")))
    .returning({ id: prescriptions.id });
  if (!canceled[0]) return;
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "rx.cancel", targetType: "patient", targetId: rx.patientId, targetLabel: reason, detail: "Cancelou uma receita" },
  );
  revalidateRx(rx.patientId, rx.id);
}

// ---- Reemitir/renovar a partir de uma receita -------------------------------
export async function reissuePrescription(formData: FormData): Promise<void> {
  const user = await requireDoctor();
  const rx = await loadRx(user, String(formData.get("id") ?? ""));
  if (!rx) throw new Error("Receita fora do seu acesso.");
  // Titular anonimizado (LGPD §12): não reemite (cria nova receita) sobre uma ficha
  // apagada, preservada só para leitura. Cobre POST direto.
  const rxPatient = await ownedPatient(user, rx.patientId);
  if (rxPatient?.lgpd === "anonymized") redirect(`/pacientes/${rx.patientId}/prontuario?err=anonimizado`);
  const srcItems = await db.select().from(prescriptionItems).where(eq(prescriptionItems.prescriptionId, rx.id));

  // Cria a nova receita (rascunho) e copia os itens ATOMICAMENTE: antes eram dois
  // inserts separados — se o insert dos itens falhasse, sobrava um rascunho VAZIO
  // órfão (com replacesId mas sem medicação). A transação torna tudo-ou-nada.
  const [created] = await db.transaction(async (tx) => {
    const ins = await tx
      .insert(prescriptions)
      .values({ companyId: user.companyId, clinicId: rx.clinicId, patientId: rx.patientId, doctorId: user.id, status: "draft", replacesId: rx.id })
      .returning({ id: prescriptions.id });
    if (srcItems.length) {
      await tx.insert(prescriptionItems).values(
        srcItems.map((i) => ({
          companyId: user.companyId,
          clinicId: rx.clinicId,
          prescriptionId: ins[0].id,
          name: i.name,
          dose: i.dose,
          route: i.route,
          frequency: i.frequency,
          duration: i.duration,
          quantity: i.quantity,
          instructions: i.instructions,
          controlled: i.controlled,
        })),
      );
    }
    return ins;
  });

  // Recalcula o flag de controlado depois do commit (recomputeControlled lê via db
  // global; precisa enxergar os itens já comitados).
  if (srcItems.length) await recomputeControlled(created.id);
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "rx.reissue", targetType: "patient", targetId: rx.patientId, targetLabel: "Receita", detail: "Reemitiu uma receita a partir de outra" },
  );
  redirect(`/pacientes/${rx.patientId}/prontuario/receita/${created.id}`);
}

// ---- Modelos de receita -----------------------------------------------------
export async function saveRxTemplate(_prev: RxState, formData: FormData): Promise<RxState> {
  const user = await requireDoctor();
  const id = String(formData.get("id") ?? "");
  const name = String(formData.get("name") ?? "").trim();
  if (!name) return { error: "Dê um nome ao modelo." };
  const rx = await loadRx(user, id);
  if (!rx || rx.doctorId !== user.id) return { error: "Receita fora do seu acesso." };
  const items = await db.select().from(prescriptionItems).where(eq(prescriptionItems.prescriptionId, rx.id));
  if (items.length === 0) return { error: "Adicione itens antes de salvar o modelo." };

  await db.insert(prescriptionTemplates).values({
    companyId: user.companyId,
    name,
    items: items.map((i) => ({
      name: i.name,
      dose: i.dose ?? "",
      route: i.route ?? "",
      frequency: i.frequency ?? "",
      duration: i.duration ?? "",
      quantity: i.quantity ?? "",
      instructions: i.instructions ?? "",
    })),
    createdBy: user.id,
  });
  revalidateRx(rx.patientId, rx.id);
  return { ok: true };
}

export async function applyRxTemplate(formData: FormData): Promise<void> {
  const user = await requireDoctor();
  const id = String(formData.get("id") ?? "");
  const templateId = String(formData.get("templateId") ?? "");
  const rx = await loadRx(user, id);
  if (!rx || rx.doctorId !== user.id || rx.status !== "draft") return;
  const tplRows = await db
    .select()
    .from(prescriptionTemplates)
    .where(and(eq(prescriptionTemplates.id, templateId), eq(prescriptionTemplates.companyId, user.companyId)))
    .limit(1);
  const tpl = tplRows[0];
  if (!tpl) return;
  const items = (tpl.items ?? []) as Record<string, string>[];
  if (items.length) {
    // Insere sob a trava da linha (FOR UPDATE) re-checando draft, como addRxItem:
    // impede que os itens do modelo entrem numa receita já em assinatura por uma
    // corrida com signPrescription (itens não verificados pela checagem de segurança).
    const inserted = await db.transaction(async (tx) => {
      const [cur] = await tx.select({ status: prescriptions.status }).from(prescriptions).where(eq(prescriptions.id, rx.id)).for("update");
      if (!cur || cur.status !== "draft") return false;
      await tx.insert(prescriptionItems).values(
        items.map((i) => ({
          companyId: user.companyId,
          clinicId: rx.clinicId,
          prescriptionId: rx.id,
          name: i.name,
          dose: i.dose || null,
          route: i.route || null,
          frequency: i.frequency || null,
          duration: i.duration || null,
          quantity: i.quantity || null,
          instructions: i.instructions || null,
          controlled: isControlledName(i.name),
        })),
      );
      return true;
    });
    if (inserted) await recomputeControlled(rx.id);
  }
  revalidateRx(rx.patientId, rx.id);
}
