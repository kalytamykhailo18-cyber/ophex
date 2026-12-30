import "server-only";
import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import {
  appointments,
  clinicalDocuments,
  contactEvents,
  documents,
  encounters,
  examRequests,
  patients,
  payments,
  tasks,
  waConversations,
  waMessages,
} from "@/db/schema";
import { tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { hasCap } from "@/lib/rbac";
import { apptStatusLabel } from "@/lib/stages";
import { examStatusLabel } from "@/lib/exams";
import { taskStatusLabel, taskTypeLabel } from "@/lib/tasks";
import { brl } from "@/lib/format";
import { docKindLabel, docStatusLabel, type DocKind } from "@/lib/clinical-documents";
import type { CurrentUser } from "@/lib/auth";

export type TimelineCategory =
  | "lifecycle"
  | "note"
  | "stage"
  | "appointment"
  | "message"
  | "financial"
  | "clinical"
  | "document"
  | "task";

export type TimelineItem = {
  id: string;
  at: string; // ISO; the client formats in the clinic timezone
  category: TimelineCategory;
  title: string;
  detail: string | null;
  author: string | null;
  direction: "in" | "out" | null; // messages only
};

// A non-clinical role never sees clinical entries on the timeline. Doctors see
// them for their patients; owner/admin get the oversight view. Manager and
// secretary are excluded by default (the tenant can widen this later).
function canViewClinical(user: CurrentUser): boolean {
  return user.role === "doctor" || user.role === "owner" || user.role === "admin";
}

export type Timeline = {
  items: TimelineItem[];
  // Which category filters to offer, in display order, given this user's grants.
  categories: TimelineCategory[];
};

// Builds the unified contact timeline: every touch (lifecycle, notes, stage
// moves, appointments, messages, charges, clinical events) merged into one
// reverse-chronological history, with each source gated by the viewer's
// capabilities. Tenant scope is applied to every query.
export async function buildTimeline(user: CurrentUser, patientId: string): Promise<Timeline> {
  const showMessages = hasCap(user.capabilities, "inbox.view");
  const showFinancial = hasCap(user.capabilities, "finance.view");
  const showClinical = canViewClinical(user);

  const items: TimelineItem[] = [];

  // Contact creation (lifecycle anchor) + manual events (notes / stage changes).
  const [created, events] = await Promise.all([
    db
      .select({ name: patients.name, createdAt: patients.createdAt, source: patients.source })
      .from(patients)
      .where(and(eq(patients.id, patientId), tenantFilter(user, patients.companyId, patients.clinicId)))
      .limit(1),
    db
      .select({
        id: contactEvents.id,
        kind: contactEvents.kind,
        detail: contactEvents.detail,
        actorName: contactEvents.actorName,
        createdAt: contactEvents.createdAt,
      })
      .from(contactEvents)
      .where(and(eq(contactEvents.patientId, patientId), tenantFilter(user, contactEvents.companyId, contactEvents.clinicId)))
      .orderBy(desc(contactEvents.createdAt)),
  ]);

  if (created[0]) {
    items.push({
      id: `created-${patientId}`,
      at: created[0].createdAt.toISOString(),
      category: "lifecycle",
      title: "Contato criado",
      detail: created[0].source ? `Origem: ${created[0].source}` : null,
      author: null,
      direction: null,
    });
  }

  for (const e of events) {
    items.push({
      id: `ev-${e.id}`,
      at: e.createdAt.toISOString(),
      category: e.kind === "stage_change" ? "stage" : e.kind === "note" ? "note" : "lifecycle",
      title: e.kind === "stage_change" ? "Mudança de etapa" : e.kind === "note" ? "Anotação" : "Evento",
      detail: e.detail,
      author: e.actorName,
      direction: null,
    });
  }

  // Appointments (administrative; visible with patients.view).
  const appts = await db
    .select({ id: appointments.id, startsAt: appointments.startsAt, status: appointments.status, reason: appointments.reason })
    .from(appointments)
    .where(and(eq(appointments.patientId, patientId), tenantFilter(user, appointments.companyId, appointments.clinicId)))
    .orderBy(desc(appointments.startsAt));
  for (const a of appts) {
    items.push({
      id: `ap-${a.id}`,
      at: a.startsAt.toISOString(),
      category: "appointment",
      title: `Consulta — ${apptStatusLabel[a.status]}`,
      detail: a.reason ?? null,
      author: null,
      direction: null,
    });
  }

  if (showFinancial) {
    const pays = await db
      .select({
        id: payments.id,
        description: payments.description,
        amountCents: payments.amountCents,
        status: payments.status,
        createdAt: payments.createdAt,
        paidAt: payments.paidAt,
      })
      .from(payments)
      .where(and(eq(payments.patientId, patientId), tenantFilter(user, payments.companyId, payments.clinicId)));
    for (const p of pays) {
      // The charge being created is one event; being paid is another.
      items.push({
        id: `pay-${p.id}`,
        at: p.createdAt.toISOString(),
        category: "financial",
        title: `Cobrança — ${brl(p.amountCents)}`,
        detail: p.description,
        author: null,
        direction: null,
      });
      if (p.paidAt && p.status === "paid") {
        items.push({
          id: `paid-${p.id}`,
          at: p.paidAt.toISOString(),
          category: "financial",
          title: `Pagamento recebido — ${brl(p.amountCents)}`,
          detail: p.description,
          author: null,
          direction: null,
        });
      }
    }
  }

  if (showMessages) {
    const msgs = await db
      .select({
        id: waMessages.id,
        body: waMessages.body,
        direction: waMessages.direction,
        createdAt: waMessages.createdAt,
      })
      .from(waMessages)
      .innerJoin(waConversations, eq(waMessages.conversationId, waConversations.id))
      .where(and(eq(waConversations.patientId, patientId), tenantFilter(user, waMessages.companyId, waConversations.clinicId)))
      .orderBy(desc(waMessages.createdAt))
      .limit(100);
    for (const m of msgs) {
      items.push({
        id: `msg-${m.id}`,
        at: m.createdAt.toISOString(),
        category: "message",
        title: m.direction === "in" ? "Mensagem recebida" : "Mensagem enviada",
        detail: m.body,
        author: null,
        direction: m.direction,
      });
    }
  }

  if (showClinical) {
    const recs = await db
      .select({
        id: encounters.id,
        happenedAt: encounters.happenedAt,
        complaint: encounters.complaint,
        diagnosis: encounters.diagnosis,
      })
      .from(encounters)
      .where(and(eq(encounters.patientId, patientId), tenantFilter(user, encounters.companyId, encounters.clinicId)))
      .orderBy(desc(encounters.happenedAt));
    for (const r of recs) {
      items.push({
        id: `enc-${r.id}`,
        at: r.happenedAt.toISOString(),
        category: "clinical",
        title: "Atendimento clínico",
        detail: [r.complaint, r.diagnosis].filter(Boolean).join(" · ") || null,
        author: null,
        direction: null,
      });
    }

    // Exames na linha do tempo clínica (Fase 7 §4.5): o pedido e o estado do
    // resultado ficam no registro, com o destaque de alterado/crítico.
    const exams = await db
      .select({
        id: examRequests.id,
        status: examRequests.status,
        indication: examRequests.indication,
        abnormal: examRequests.abnormal,
        critical: examRequests.critical,
        createdAt: examRequests.createdAt,
      })
      .from(examRequests)
      .where(and(eq(examRequests.patientId, patientId), tenantFilter(user, examRequests.companyId, examRequests.clinicId)))
      .orderBy(desc(examRequests.createdAt));
    for (const e of exams) {
      const flag = e.critical ? " · crítico" : e.abnormal ? " · alterado" : "";
      items.push({
        id: `exam-${e.id}`,
        at: e.createdAt.toISOString(),
        category: "clinical",
        title: "Exame",
        detail: `${e.indication || "Pedido de exame"} — ${examStatusLabel[e.status] ?? e.status}${flag}`,
        author: null,
        direction: null,
      });
    }

    // Ler o conteúdo clínico (queixa/diagnóstico do atendimento, indicação e
    // alteração/criticidade do exame) na linha do tempo é, em si, um acesso a
    // prontuário e precisa ir para a trilha de auditoria (regra §1 "toda abertura
    // de prontuário é registrada"), igual à página do prontuário. Só registramos
    // quando há de fato conteúdo clínico carregado — uma aba sem histórico clínico
    // não é uma leitura de prontuário. Ação distinta de clinical.record.open para
    // não poluir a lista de aberturas do prontuário, mas com o mesmo peso de
    // auditoria. Best-effort: logAudit nunca derruba o fluxo.
    if (recs.length > 0 || exams.length > 0) {
      await logAudit(
        { id: user.id, name: user.name, companyId: user.companyId },
        {
          action: "clinical.timeline.view",
          targetType: "patient",
          targetId: patientId,
          targetLabel: created[0]?.name ?? null,
          detail: "Visualizou o conteúdo clínico na linha do tempo do contato",
        },
      );
    }
  }

  // Documentos do contato (spec 2 "every ... document ... in one history"): arquivos
  // enviados (documents) + documentos clínicos emitidos (clinicalDocuments). Gated
  // por patients.view — o mesmo cap das páginas de documentos do prontuário, para o
  // que aparece na linha do tempo bater 1:1 com o que o usuário vê lá. Exclui
  // documentos apagados/substituídos (não poluem o histórico com versões mortas).
  const showDocuments = hasCap(user.capabilities, "patients.view");
  if (showDocuments) {
    const files = await db
      .select({
        id: documents.id,
        fileName: documents.fileName,
        category: documents.category,
        note: documents.note,
        uploadedByName: documents.uploadedByName,
        createdAt: documents.createdAt,
      })
      .from(documents)
      .where(
        and(
          eq(documents.patientId, patientId),
          tenantFilter(user, documents.companyId, documents.clinicId),
          isNull(documents.deletedAt),
          isNull(documents.supersededAt),
        ),
      )
      .orderBy(desc(documents.createdAt));
    for (const f of files) {
      items.push({
        id: `doc-${f.id}`,
        at: f.createdAt.toISOString(),
        category: "document",
        title: "Documento anexado",
        detail: [f.category, f.fileName, f.note].filter(Boolean).join(" · ") || f.fileName,
        author: f.uploadedByName,
        direction: null,
      });
    }

    const clinDocs = await db
      .select({
        id: clinicalDocuments.id,
        title: clinicalDocuments.title,
        kind: clinicalDocuments.kind,
        status: clinicalDocuments.status,
        issuedByName: clinicalDocuments.issuedByName,
        createdAt: clinicalDocuments.createdAt,
      })
      .from(clinicalDocuments)
      .where(and(eq(clinicalDocuments.patientId, patientId), tenantFilter(user, clinicalDocuments.companyId, clinicalDocuments.clinicId)))
      .orderBy(desc(clinicalDocuments.createdAt));
    for (const d of clinDocs) {
      const kindLabel = docKindLabel[d.kind as DocKind] ?? d.kind;
      const statusLabel = docStatusLabel[d.status] ?? d.status;
      items.push({
        id: `cdoc-${d.id}`,
        at: d.createdAt.toISOString(),
        category: "document",
        title: `${kindLabel} emitido`,
        detail: `${d.title} — ${statusLabel}`,
        author: d.issuedByName,
        direction: null,
      });
    }
  }

  // Tarefas e atividades ligadas ao contato (§5 §4.3). Uma tarefa aparece na sua
  // criação; se foi concluída, a conclusão entra como uma atividade própria. Gated
  // pela permissão de tarefas, como as demais fontes.
  const showTasks = hasCap(user.capabilities, "tasks.view");
  if (showTasks) {
    const rows = await db
      .select({
        id: tasks.id,
        title: tasks.title,
        type: tasks.type,
        status: tasks.status,
        dueAt: tasks.dueAt,
        completedAt: tasks.completedAt,
        createdAt: tasks.createdAt,
        source: tasks.source,
        sourceLabel: tasks.sourceLabel,
      })
      .from(tasks)
      .where(and(eq(tasks.linkContactId, patientId), tenantFilter(user, tasks.companyId, tasks.clinicId)))
      .orderBy(desc(tasks.createdAt))
      .limit(100);
    for (const t of rows) {
      const due = t.dueAt ? ` · vence ${t.dueAt.toISOString().slice(0, 10)}` : "";
      const origin = t.source === "automation" ? `Automação${t.sourceLabel ? `: ${t.sourceLabel}` : ""}` : t.sourceLabel || null;
      items.push({
        id: `task-${t.id}`,
        at: t.createdAt.toISOString(),
        category: "task",
        title: `Tarefa criada (${taskTypeLabel[t.type] ?? t.type})`,
        detail: `${t.title} — ${taskStatusLabel[t.status] ?? t.status}${due}`,
        author: origin,
        direction: null,
      });
      if (t.status === "done" && t.completedAt) {
        items.push({
          id: `task-done-${t.id}`,
          at: t.completedAt.toISOString(),
          category: "task",
          title: "Tarefa concluída",
          detail: t.title,
          author: origin,
          direction: null,
        });
      }
    }
  }

  items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));

  // Offer only the filters for categories the user can actually see.
  const categories: TimelineCategory[] = ["lifecycle", "note", "stage", "appointment"];
  if (showMessages) categories.push("message");
  if (showFinancial) categories.push("financial");
  if (showClinical) categories.push("clinical");
  if (showDocuments) categories.push("document");
  if (showTasks) categories.push("task");

  return { items, categories };
}
