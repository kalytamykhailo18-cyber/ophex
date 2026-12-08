import "server-only";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  appointments,
  contactEvents,
  encounters,
  patients,
  payments,
  waConversations,
  waMessages,
} from "@/db/schema";
import { tenantFilter } from "@/lib/guard";
import { hasCap } from "@/lib/rbac";
import { apptStatusLabel } from "@/lib/stages";
import { brl } from "@/lib/format";
import type { CurrentUser } from "@/lib/auth";

export type TimelineCategory =
  | "lifecycle"
  | "note"
  | "stage"
  | "appointment"
  | "message"
  | "financial"
  | "clinical";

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
      .select({ createdAt: patients.createdAt, source: patients.source })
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
  }

  items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));

  // Offer only the filters for categories the user can actually see.
  const categories: TimelineCategory[] = ["lifecycle", "note", "stage", "appointment"];
  if (showMessages) categories.push("message");
  if (showFinancial) categories.push("financial");
  if (showClinical) categories.push("clinical");

  return { items, categories };
}
