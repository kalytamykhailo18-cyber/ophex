import "server-only";
import { db } from "@/db";
import { contactEvents } from "@/db/schema";

export type ContactEventActor = { id: string | null; name: string };

export type ContactEventKind = "note" | "stage_change" | "lifecycle" | "automation";

export type ContactEventInput = {
  companyId: string;
  clinicId: string;
  patientId: string;
  actor: ContactEventActor;
  kind: ContactEventKind;
  detail: string;
};

// Grava um evento na linha do tempo do contato. É best-effort: um erro ao
// registrar nunca deve derrubar a ação principal (mover etapa, salvar nota).
export async function logContactEvent(e: ContactEventInput): Promise<void> {
  try {
    await db.insert(contactEvents).values({
      companyId: e.companyId,
      clinicId: e.clinicId,
      patientId: e.patientId,
      actorId: e.actor.id,
      actorName: e.actor.name,
      kind: e.kind,
      detail: e.detail,
    });
  } catch {
    // intencionalmente silencioso
  }
}
