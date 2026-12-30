"use server";

import { requireUser, assertCap } from "@/lib/guard";
import { isClinicalRole } from "@/lib/referrals";
import { logAudit } from "@/lib/audit";
import {
  copilotSearch,
  copilotNextAction,
  copilotRecordSummary,
  type CopilotMatch,
  type CopilotNextAction,
  type CopilotRecordSummary,
} from "@/lib/ai/copilot";

/**
 * Ações do copiloto da equipe (Fase 3 §8). Todas exigem uma sessão de staff e uma
 * capacidade — o copiloto é interno, nunca o agente que fala com o paciente (§8.5).
 * O escopo de inquilino vem do próprio usuário; nada é lido fora dele.
 */

export type CopilotSearchResult = { ok: boolean; error?: string; matches?: CopilotMatch[] };

export async function copilotSearchAction(query: string): Promise<CopilotSearchResult> {
  const user = await requireUser();
  // §8.1/§8.5: buscar paciente/prontuário exige acesso a pacientes.
  await assertCap(user, "patients.view");
  // O diagnóstico (Dx) nos resultados é conteúdo clínico: só aparece para papéis
  // com acesso clínico (médico/admin/dono), igual ao que o prontuário mostra
  // (canViewClinical). Antes vinha de hasCap("patients.view"), que a recepção e o
  // gerente também têm, vazando o Dx a quem o prontuário esconde o conteúdo clínico.
  const clinicalAllowed = isClinicalRole(user.role);
  const matches = await copilotSearch(user, clinicalAllowed, query);
  // Exceção de nota clínica registrada: quando a busca de fato EXPÕE conteúdo
  // clínico (o Dx mais recente, só para papéis clínicos), isso é acesso a
  // conteúdo de prontuário e vai para a trilha, atribuído ao staff que buscou
  // (nunca à IA) — a mesma regra do resumo (ai.copilot.record_summary). Só
  // audita quando algum resultado trouxe diagnóstico, para não registrar ruído
  // em cada busca por nome que não revela nada clínico.
  const clinicalHits = clinicalAllowed ? matches.filter((m) => (m.diagnosis ?? "").trim()) : [];
  if (clinicalHits.length > 0) {
    await logAudit(
      { id: user.id, name: user.name, companyId: user.companyId },
      {
        action: "ai.copilot.search_clinical",
        targetType: clinicalHits.length === 1 ? "patient" : "copilot",
        targetId: clinicalHits.length === 1 ? clinicalHits[0].patientId : null,
        targetLabel: clinicalHits.length === 1 ? clinicalHits[0].name : `${clinicalHits.length} pacientes`,
        detail: `Copiloto expôs o diagnóstico recente de ${clinicalHits.length} paciente(s) numa busca (exceção de nota clínica registrada)`,
      },
    );
  }
  return { ok: true, matches };
}

export type CopilotNextActionResult = { ok: boolean; error?: string; next?: CopilotNextAction | null };

export async function copilotNextActionAction(patientId: string): Promise<CopilotNextActionResult> {
  const user = await requireUser();
  await assertCap(user, "patients.view");
  const next = await copilotNextAction(user, patientId);
  if (next === null) return { ok: false, error: "Contato fora do seu acesso." };
  return { ok: true, next };
}

export type CopilotSummaryResult = { ok: boolean; error?: string; summary?: CopilotRecordSummary };

export async function copilotRecordSummaryAction(patientId: string): Promise<CopilotSummaryResult> {
  const user = await requireUser();
  // §8.3: resumo do prontuário exige acesso clínico — médico, admin ou dono,
  // o mesmo gate (canViewClinical) que o prontuário aplica. A recepção e o
  // gerente têm patients.view (entram na ficha), mas veem a versão restrita, sem
  // conteúdo clínico; o copiloto não pode entregar o que o prontuário esconde.
  await assertCap(user, "patients.view");
  if (!isClinicalRole(user.role)) {
    return { ok: false, error: "Resumo do prontuário disponível apenas para quem tem acesso clínico (médico, administrador ou dono)." };
  }
  const summary = await copilotRecordSummary(user, patientId);
  if (!summary) return { ok: false, error: "Prontuário fora do seu acesso ou contato anonimizado." };
  // Exceção de nota clínica registrada: todo acesso ao conteúdo do prontuário pelo
  // copiloto fica na trilha de auditoria, atribuído ao staff que o pediu (nunca à IA).
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    {
      action: "ai.copilot.record_summary",
      targetType: "patient",
      targetId: patientId,
      targetLabel: summary.patientName,
      detail: "Copiloto gerou um resumo do prontuário para revisão humana (exceção de nota clínica registrada)",
    },
  );
  return { ok: true, summary };
}
