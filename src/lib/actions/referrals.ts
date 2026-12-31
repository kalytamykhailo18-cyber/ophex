"use server";

import { and, eq, inArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { referrals, patients, users } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { isClinicalRole } from "@/lib/referrals";
import type { CurrentUser } from "@/lib/auth";

export type ReferralState = { error?: string; ok?: boolean; info?: string } | undefined;

// Encaminhar é dos papéis clínicos (spec 8.10). O balcão não enxerga nem cria
// conteúdo clínico de encaminhamento.
async function requireClinical(): Promise<CurrentUser> {
  const user = await requireUser();
  await assertCap(user, "patients.view");
  if (!isClinicalRole(user.role)) throw new Error("Encaminhamento é exclusivo dos papéis clínicos.");
  return user;
}

async function ownedPatient(user: CurrentUser, patientId: string) {
  const rows = await db
    .select({ id: patients.id, clinicId: patients.clinicId, name: patients.name, consentStatus: patients.consentStatus, lgpdStatus: patients.lgpdStatus })
    .from(patients)
    .where(and(eq(patients.id, patientId), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  return rows[0];
}

async function loadReferral(user: CurrentUser, id: string) {
  const rows = await db
    .select()
    .from(referrals)
    .where(and(eq(referrals.id, id), tenantFilter(user, referrals.companyId, referrals.clinicId)))
    .limit(1);
  return rows[0];
}

function revalidateReferral(patientId: string, id: string) {
  revalidatePath(`/pacientes/${patientId}/prontuario`);
  revalidatePath(`/pacientes/${patientId}/prontuario/encaminhamento/${id}`);
  revalidatePath("/alertas");
  revalidatePath("/dashboard");
}

// ---- Criar o encaminhamento e abrir o detalhe -------------------------------
export async function createReferral(formData: FormData): Promise<void> {
  const user = await requireClinical();
  const patientId = String(formData.get("patientId") ?? "");
  const encounterId = String(formData.get("encounterId") ?? "") || null;
  const type = String(formData.get("type") ?? "") === "external" ? "external" : "internal";
  const reason = String(formData.get("reason") ?? "").trim();
  const specialty = String(formData.get("specialty") ?? "").trim() || null;
  const sharedContext = String(formData.get("sharedContext") ?? "").trim() || null;
  const scope = String(formData.get("scope") ?? "").trim() || null;

  const patient = await ownedPatient(user, patientId);
  if (!patient) throw new Error("Paciente fora do seu acesso.");
  // Titular anonimizado (LGPD §12): o prontuário é retido só para LEITURA; abrir um
  // NOVO encaminhamento (atividade clínica nova — compartilha contexto clínico e, no
  // interno, concede acesso escopado ao registro) ressuscitaria atividade numa ficha
  // legalmente apagada. Recusa, como createEncounter/createPrescription/odontograma/
  // exames já fazem no caminho de criação.
  if (patient.lgpdStatus === "anonymized") throw new Error("Este contato foi anonimizado (LGPD) e não aceita novos encaminhamentos.");
  if (!reason) throw new Error("Descreva o motivo do encaminhamento.");

  let toDoctorId: string | null = null;
  let toExternalName: string | null = null;

  if (type === "internal") {
    toDoctorId = String(formData.get("toDoctorId") ?? "") || null;
    if (!toDoctorId) throw new Error("Escolha o profissional de destino.");
    if (toDoctorId === user.id) throw new Error("Não é possível encaminhar para si mesmo.");
    // O alvo tem de ser um profissional clínico ativo da mesma empresa.
    const target = await db
      .select({ id: users.id, role: users.role })
      .from(users)
      .where(and(eq(users.id, toDoctorId), eq(users.companyId, user.companyId), eq(users.active, true)))
      .limit(1);
    if (!target[0] || !isClinicalRole(target[0].role)) throw new Error("Destino inválido para encaminhamento interno.");
  } else {
    toExternalName = String(formData.get("toExternalName") ?? "").trim() || null;
    if (!toExternalName) throw new Error("Informe o profissional ou serviço de destino.");
  }

  const [created] = await db
    .insert(referrals)
    .values({
      companyId: user.companyId,
      clinicId: patient.clinicId,
      patientId: patient.id,
      encounterId,
      type,
      fromDoctorId: user.id,
      toDoctorId,
      toExternalName,
      specialty,
      reason,
      sharedContext,
      scope,
      status: "sent",
    })
    .returning({ id: referrals.id });

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    {
      action: "referral.create",
      targetType: "patient",
      targetId: patient.id,
      targetLabel: type === "internal" ? "interno" : (toExternalName ?? "externo"),
      detail:
        type === "internal"
          ? `Encaminhamento interno criado${specialty ? ` (${specialty})` : ""}`
          : `Encaminhamento externo criado para ${toExternalName}${specialty ? ` (${specialty})` : ""}`,
    },
  );

  // Encaminhamento interno concede ao alvo acesso escopado e auditado ao registro
  // deste paciente para este encaminhamento (não abre o prontuário a todos).
  if (type === "internal" && toDoctorId) {
    await logAudit(
      { id: user.id, name: user.name, companyId: user.companyId },
      {
        action: "referral.grant_access",
        targetType: "patient",
        targetId: patient.id,
        targetLabel: created.id.slice(0, 8),
        detail: `Concedeu acesso escopado ao profissional de destino${scope ? `: ${scope}` : " para este encaminhamento"}`,
      },
    );
  }

  revalidateReferral(patient.id, created.id);
  redirect(`/pacientes/${patient.id}/prontuario/encaminhamento/${created.id}`);
}

// ---- Externo: confirmar consentimento e liberar para imprimir/enviar --------
// Como a receita (spec 8.3), o documento externo exige consentimento do paciente.
export async function sendExternalReferral(_prev: ReferralState, formData: FormData): Promise<ReferralState> {
  const user = await requireClinical();
  const ref = await loadReferral(user, String(formData.get("referralId") ?? ""));
  if (!ref) return { error: "Encaminhamento fora do seu acesso." };
  if (ref.type !== "external") return { error: "Apenas encaminhamentos externos são enviados ao paciente." };

  const patient = await ownedPatient(user, ref.patientId);
  if (!patient) return { error: "Paciente fora do seu acesso." };
  if (patient.consentStatus !== "granted") {
    return { error: "O paciente não autorizou o compartilhamento. Registre o consentimento antes de enviar o documento." };
  }

  // Só confirma (e audita) quando o documento ainda NÃO estava liberado: o gate
  // (eq consentConfirmed false + RETURNING) impede que um segundo clique em "liberar"
  // grave de novo a trilha "Liberou o documento de encaminhamento externo" sem nada
  // mudar. O documento segue liberado nos dois casos; só o primeiro registra a trilha.
  const released = await db
    .update(referrals)
    .set({ consentConfirmed: true, updatedAt: new Date() })
    .where(and(eq(referrals.id, ref.id), eq(referrals.consentConfirmed, false)))
    .returning({ id: referrals.id });
  if (released[0]) {
    await logAudit(
      { id: user.id, name: user.name, companyId: user.companyId },
      { action: "referral.external.send", targetType: "patient", targetId: ref.patientId, targetLabel: ref.toExternalName ?? "externo", detail: "Liberou o documento de encaminhamento externo (consentimento confirmado)" },
    );
  }
  revalidateReferral(ref.patientId, ref.id);
  return { ok: true, info: "Documento liberado para impressão/envio." };
}

// ---- Alvo interno aceita ----------------------------------------------------
export async function acceptReferral(formData: FormData): Promise<void> {
  const user = await requireClinical();
  const ref = await loadReferral(user, String(formData.get("referralId") ?? ""));
  if (!ref || ref.type !== "internal") return;
  if (ref.toDoctorId !== user.id) throw new Error("Apenas o profissional de destino aceita o encaminhamento.");
  if (ref.status !== "sent") return;
  // Transição condicionada ao estado lido: se outra aba/ator já tirou o
  // encaminhamento de "sent" (cancelado por quem encaminhou, recusado, etc.) entre
  // o load e aqui, o UPDATE não casa e saímos sem reescrever status nem auditar.
  const upd = await db
    .update(referrals)
    .set({ status: "accepted", respondedAt: new Date(), respondedBy: user.id, updatedAt: new Date() })
    .where(and(eq(referrals.id, ref.id), eq(referrals.status, "sent")))
    .returning({ id: referrals.id });
  if (!upd[0]) return;
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "referral.accept", targetType: "patient", targetId: ref.patientId, targetLabel: ref.id.slice(0, 8), detail: "Aceitou o encaminhamento interno" },
  );
  revalidateReferral(ref.patientId, ref.id);
}

// ---- Concluir ---------------------------------------------------------------
// Interno: o profissional de destino conclui após atender. Externo: quem
// encaminhou marca como concluído ao confirmar o retorno/realização.
export async function completeReferral(formData: FormData): Promise<void> {
  const user = await requireClinical();
  const ref = await loadReferral(user, String(formData.get("referralId") ?? ""));
  if (!ref) return;
  if (ref.type === "internal") {
    if (ref.toDoctorId !== user.id) throw new Error("Apenas o profissional de destino conclui o encaminhamento interno.");
    if (ref.status !== "accepted") return;
  } else {
    if (ref.fromDoctorId !== user.id) throw new Error("Apenas quem encaminhou conclui o encaminhamento externo.");
    if (ref.status !== "sent") return;
  }
  // Interno conclui a partir de "accepted"; externo a partir de "sent". Condiciona
  // a transição a esse estado para que um cancelamento concorrente (quem encaminhou)
  // não seja sobrescrito por "completed" — e vice-versa — deixando o status coerente
  // com a trilha de auditoria de acesso escopado.
  const expected = ref.type === "internal" ? "accepted" : "sent";
  const upd = await db
    .update(referrals)
    .set({ status: "completed", completedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(referrals.id, ref.id), eq(referrals.status, expected)))
    .returning({ id: referrals.id });
  if (!upd[0]) return;
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "referral.complete", targetType: "patient", targetId: ref.patientId, targetLabel: ref.id.slice(0, 8), detail: "Concluiu o encaminhamento" },
  );
  revalidateReferral(ref.patientId, ref.id);
}

// ---- Cancelar / retirar (quem encaminhou) -----------------------------------
// Encaminhamento criado por engano (destino errado, etc.). Só quem encaminhou
// cancela, e só enquanto ainda está em aberto (enviado/aceito). No interno, o
// cancelamento retira o acesso escopado concedido ao profissional de destino e
// registra essa retirada na trilha de auditoria (fecha o ciclo da LGPD).
export type ReferralActionResult = { ok: true } | { ok: false; error: string };

export async function cancelReferral(formData: FormData): Promise<ReferralActionResult> {
  const user = await requireClinical();
  const ref = await loadReferral(user, String(formData.get("referralId") ?? ""));
  if (!ref) return { ok: false, error: "Encaminhamento não encontrado. Atualizamos a tela." };
  if (ref.fromDoctorId !== user.id) throw new Error("Apenas quem encaminhou pode cancelar o encaminhamento.");
  // Sem falso sucesso (§52-56): o botão é ciente-de-resultado. Antes era void — se o
  // destino concluísse/recusasse/devolvesse em paralelo entre carregar a página e
  // confirmar, o retorno silencioso deixava o botão afirmar "Encaminhamento
  // cancelado." embora o estado final fosse outro (ex.: concluído). Agora recusa com
  // o motivo real.
  if (ref.status !== "sent" && ref.status !== "accepted") {
    return { ok: false, error: "Este encaminhamento não está mais em aberto (o destino pode tê-lo concluído, recusado ou devolvido). Atualizamos a tela." };
  }
  // Só cancela (e só registra a retirada do acesso escopado) se o encaminhamento
  // ainda estiver em aberto. Se o alvo concluiu/recusou em paralelo, o UPDATE não
  // casa e não auditamos uma revogação que não aconteceu.
  const upd = await db
    .update(referrals)
    .set({ status: "cancelled", updatedAt: new Date() })
    .where(and(eq(referrals.id, ref.id), inArray(referrals.status, ["sent", "accepted"])))
    .returning({ id: referrals.id });
  if (!upd[0]) return { ok: false, error: "O encaminhamento mudou de estado antes do cancelamento. Atualizamos a tela." };
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "referral.cancel", targetType: "patient", targetId: ref.patientId, targetLabel: ref.id.slice(0, 8), detail: "Cancelou o encaminhamento" },
  );
  if (ref.type === "internal" && ref.toDoctorId) {
    await logAudit(
      { id: user.id, name: user.name, companyId: user.companyId },
      { action: "referral.revoke_access", targetType: "patient", targetId: ref.patientId, targetLabel: ref.id.slice(0, 8), detail: "Retirou o acesso escopado do profissional de destino (encaminhamento cancelado)" },
    );
  }
  revalidateReferral(ref.patientId, ref.id);
  return { ok: true };
}

// ---- Recusar / devolver (notifica quem encaminhou via alertas) --------------
export async function declineReferral(formData: FormData): Promise<void> {
  const user = await requireClinical();
  const ref = await loadReferral(user, String(formData.get("referralId") ?? ""));
  if (!ref || ref.type !== "internal") return;
  if (ref.toDoctorId !== user.id) throw new Error("Apenas o profissional de destino recusa o encaminhamento.");
  if (ref.status !== "sent" && ref.status !== "accepted") return;
  const returning = String(formData.get("mode") ?? "") === "return";
  const declineReason = String(formData.get("declineReason") ?? "").trim() || null;
  // Condiciona a recusa/devolução ao estado aberto lido; um cancelamento concorrente
  // de quem encaminhou vence e esta chamada sai sem reescrever o status final.
  const upd = await db
    .update(referrals)
    .set({ status: returning ? "returned" : "declined", declineReason, respondedAt: new Date(), respondedBy: user.id, updatedAt: new Date() })
    .where(and(eq(referrals.id, ref.id), inArray(referrals.status, ["sent", "accepted"])))
    .returning({ id: referrals.id });
  if (!upd[0]) return;
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    {
      action: returning ? "referral.return" : "referral.decline",
      targetType: "patient",
      targetId: ref.patientId,
      targetLabel: ref.id.slice(0, 8),
      detail: `${returning ? "Devolveu" : "Recusou"} o encaminhamento${declineReason ? `: ${declineReason}` : ""}`,
    },
  );
  revalidateReferral(ref.patientId, ref.id);
}
