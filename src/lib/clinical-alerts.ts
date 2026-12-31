import { and, desc, eq, gte, inArray, or } from "drizzle-orm";
import { db } from "@/db";
import { encounters, prescriptions, examRequests, documents, auditLogs, patients, referrals } from "@/db/schema";
import { tenantFilter } from "@/lib/guard";
import { isClinicalRole } from "@/lib/referrals";
import type { CurrentUser } from "@/lib/auth";

export type AlertSeverity = "critical" | "warn" | "info";
export type AlertKind = "draft" | "signature" | "result" | "inbox_doc" | "access" | "referral";

export type ClinicalAlert = {
  id: string;
  kind: AlertKind;
  severity: AlertSeverity;
  title: string;
  detail: string;
  at: Date;
  href?: string;
  patientName?: string;
  actionLabel?: string;
};

const SEVERITY_ORDER: Record<AlertSeverity, number> = { critical: 0, warn: 1, info: 2 };
const daysAgo = (n: number) => new Date(Date.now() - n * 24 * 60 * 60 * 1000);

// Deriva os alertas clínicos do estado vivo (spec 8.7). Nada é "entregue"
// automaticamente ao paciente aqui: é a central do clínico/gestor. Os itens
// somem sozinhos quando a condição é resolvida (assinar, revisar, etc.).
export async function getClinicalAlerts(user: CurrentUser): Promise<ClinicalAlert[]> {
  // Conteúdo CLÍNICO (atendimentos, receitas, resultados de exame com nome do
  // paciente): só papel com acesso clínico (médico/admin/dono), o mesmo gate do
  // prontuário e do bloco do painel. Recepção e gerente têm patients.view (entram
  // na ficha na versão restrita, sem conteúdo clínico), então sem este corte a
  // página /alertas — que só exige patients.view — vazava pendências clínicas a
  // quem o prontuário esconde. Defesa única na origem: protege todos os chamadores.
  if (!isClinicalRole(user.role)) return [];
  const isDoctor = user.role === "doctor";
  const isManagement = user.role === "owner" || user.role === "admin";
  const alerts: ClinicalAlert[] = [];

  // 1) Atendimentos em rascunho não assinados (nudge).
  {
    const where = [eq(encounters.status, "draft"), tenantFilter(user, encounters.companyId, encounters.clinicId)];
    if (isDoctor) where.push(eq(encounters.doctorId, user.id));
    const rows = await db
      .select({ id: encounters.id, patientId: encounters.patientId, at: encounters.updatedAt, patientName: patients.name })
      .from(encounters)
      .leftJoin(patients, eq(encounters.patientId, patients.id))
      .where(and(...where))
      .orderBy(desc(encounters.updatedAt));
    for (const r of rows) {
      alerts.push({
        id: `draft-${r.id}`,
        kind: "draft",
        severity: "warn",
        title: "Atendimento não assinado",
        detail: "Um atendimento ficou em rascunho. Finalize e assine para fechar o registro.",
        at: r.at,
        href: `/pacientes/${r.patientId}/prontuario/atendimento/${r.id}`,
        patientName: r.patientName ?? undefined,
        actionLabel: "Finalizar e assinar",
      });
    }
  }

  // 2) Receitas com assinatura pendente ou falha (motivo + reemissão).
  {
    const where = [
      inArray(prescriptions.status, ["signature_pending", "signature_failed"] as const),
      tenantFilter(user, prescriptions.companyId, prescriptions.clinicId),
    ];
    if (isDoctor) where.push(eq(prescriptions.doctorId, user.id));
    const rows = await db
      .select({
        id: prescriptions.id,
        patientId: prescriptions.patientId,
        status: prescriptions.status,
        error: prescriptions.signatureError,
        at: prescriptions.createdAt,
        patientName: patients.name,
      })
      .from(prescriptions)
      .leftJoin(patients, eq(prescriptions.patientId, patients.id))
      .where(and(...where))
      .orderBy(desc(prescriptions.createdAt));
    for (const r of rows) {
      const failed = r.status === "signature_failed";
      alerts.push({
        id: `rx-${r.id}`,
        kind: "signature",
        severity: failed ? "warn" : "info",
        title: failed ? "Falha na assinatura da receita" : "Assinatura de receita pendente",
        detail: failed
          ? `A assinatura digital falhou${r.error ? `: ${r.error}` : ""}. Tente novamente.`
          : "A receita aguarda a confirmação da assinatura digital.",
        at: r.at,
        href: `/pacientes/${r.patientId}/prontuario/receita/${r.id}`,
        patientName: r.patientName ?? undefined,
        actionLabel: failed ? "Repetir assinatura" : "Abrir receita",
      });
    }
  }

  // 3) Resultados: recebido aguardando revisão (ação do solicitante) e crítico
  //    já revisado como alerta persistente (spec 8.7). As flags de alterado/
  //    crítico só existem após a revisão, então o estado acionável é o recebido.
  {
    const where = [
      or(eq(examRequests.status, "result_received"), and(eq(examRequests.status, "reviewed"), eq(examRequests.critical, true)))!,
      tenantFilter(user, examRequests.companyId, examRequests.clinicId),
    ];
    if (isDoctor) where.push(eq(examRequests.doctorId, user.id));
    const rows = await db
      .select({
        id: examRequests.id,
        patientId: examRequests.patientId,
        status: examRequests.status,
        critical: examRequests.critical,
        at: examRequests.createdAt,
        patientName: patients.name,
      })
      .from(examRequests)
      .leftJoin(patients, eq(examRequests.patientId, patients.id))
      .where(and(...where))
      .orderBy(desc(examRequests.createdAt));
    for (const r of rows) {
      const received = r.status === "result_received";
      alerts.push({
        id: `exam-${r.id}`,
        kind: "result",
        severity: received ? "warn" : "critical",
        title: received ? "Resultado recebido aguardando revisão" : "Resultado crítico (revisado)",
        detail: received
          ? "O resultado chegou e aguarda a sua revisão clínica. Nada é entregue ao paciente antes disso."
          : "Resultado crítico revisado — alerta persistente. A tarefa de alta prioridade entra com o módulo de tarefas.",
        at: r.at,
        href: `/pacientes/${r.patientId}/prontuario/exame/${r.id}`,
        patientName: r.patientName ?? undefined,
        actionLabel: received ? "Revisar resultado" : "Abrir exame",
      });
    }
  }

  // 4) Arquivos recebidos do paciente anexados ao prontuário (últimos 14 dias).
  {
    const rows = await db
      .select({ id: documents.id, patientId: documents.patientId, fileName: documents.fileName, at: documents.createdAt, patientName: patients.name })
      .from(documents)
      .leftJoin(patients, eq(documents.patientId, patients.id))
      .where(and(eq(documents.source, "inbox"), gte(documents.createdAt, daysAgo(14)), tenantFilter(user, documents.companyId, documents.clinicId)))
      .orderBy(desc(documents.createdAt));
    for (const r of rows) {
      alerts.push({
        id: `doc-${r.id}`,
        kind: "inbox_doc",
        severity: "info",
        title: "Arquivo recebido do paciente",
        detail: `${r.fileName} foi anexado ao prontuário a partir do inbox.`,
        at: r.at,
        href: `/pacientes/${r.patientId}/prontuario/documentos`,
        patientName: r.patientName ?? undefined,
        actionLabel: "Ver documentos",
      });
    }
  }

  // 5) Alerta de acesso (só gestão): prontuário aberto por perfil fora do time
  //    clínico (posture de auditoria). Usa a trilha já existente.
  if (isManagement) {
    const rows = await db
      .select({ id: auditLogs.id, actorName: auditLogs.actorName, targetId: auditLogs.targetId, targetLabel: auditLogs.targetLabel, at: auditLogs.createdAt })
      .from(auditLogs)
      .where(and(eq(auditLogs.companyId, user.companyId), eq(auditLogs.action, "clinical.record.open_restricted"), gte(auditLogs.createdAt, daysAgo(7))))
      .orderBy(desc(auditLogs.createdAt));
    for (const r of rows) {
      alerts.push({
        id: `access-${r.id}`,
        kind: "access",
        severity: "info",
        title: "Acesso administrativo a um prontuário",
        detail: `${r.actorName} abriu o prontuário${r.targetLabel ? ` de ${r.targetLabel}` : ""} fora do time clínico.`,
        at: r.at,
        href: r.targetId ? `/pacientes/${r.targetId}/prontuario` : undefined,
        patientName: r.targetLabel ?? undefined,
      });
    }
  }

  // 6) Encaminhamentos recebidos (fila do profissional de destino, spec 8.10).
  {
    const rows = await db
      .select({ id: referrals.id, patientId: referrals.patientId, specialty: referrals.specialty, at: referrals.createdAt, patientName: patients.name })
      .from(referrals)
      .leftJoin(patients, eq(referrals.patientId, patients.id))
      .where(and(eq(referrals.toDoctorId, user.id), eq(referrals.status, "sent"), tenantFilter(user, referrals.companyId, referrals.clinicId)))
      .orderBy(desc(referrals.createdAt));
    for (const r of rows) {
      alerts.push({
        id: `ref-in-${r.id}`,
        kind: "referral",
        severity: "warn",
        title: "Encaminhamento recebido",
        detail: `Um paciente foi encaminhado a você${r.specialty ? ` (${r.specialty})` : ""}. Aceite ou responda.`,
        at: r.at,
        href: `/pacientes/${r.patientId}/prontuario/encaminhamento/${r.id}`,
        patientName: r.patientName ?? undefined,
        actionLabel: "Abrir encaminhamento",
      });
    }
  }

  // 7) Encaminhamentos recusados/devolvidos (notifica quem encaminhou, spec 8.10).
  {
    const rows = await db
      .select({ id: referrals.id, patientId: referrals.patientId, status: referrals.status, reason: referrals.declineReason, at: referrals.updatedAt, patientName: patients.name })
      .from(referrals)
      .leftJoin(patients, eq(referrals.patientId, patients.id))
      .where(and(eq(referrals.fromDoctorId, user.id), inArray(referrals.status, ["declined", "returned"] as const), tenantFilter(user, referrals.companyId, referrals.clinicId)))
      .orderBy(desc(referrals.updatedAt));
    for (const r of rows) {
      const declined = r.status === "declined";
      alerts.push({
        id: `ref-back-${r.id}`,
        kind: "referral",
        severity: "warn",
        title: declined ? "Encaminhamento recusado" : "Encaminhamento devolvido",
        detail: `O profissional de destino ${declined ? "recusou" : "devolveu"} o encaminhamento${r.reason ? `: ${r.reason}` : "."}`,
        at: r.at,
        href: `/pacientes/${r.patientId}/prontuario/encaminhamento/${r.id}`,
        patientName: r.patientName ?? undefined,
        actionLabel: "Rever encaminhamento",
      });
    }
  }

  alerts.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || b.at.getTime() - a.at.getTime());
  return alerts;
}

export function alertCounts(alerts: ClinicalAlert[]) {
  return {
    total: alerts.length,
    critical: alerts.filter((a) => a.severity === "critical").length,
    actionNeeded: alerts.filter((a) => a.severity !== "info").length,
  };
}
