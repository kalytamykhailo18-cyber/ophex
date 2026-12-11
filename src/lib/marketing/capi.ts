import "server-only";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { integrations, metaCapiEvents, patients } from "@/db/schema";

// Fase 7 §1.5 — Meta Conversions API. Enfileira um evento de conversão respeitando
// o consentimento do contato. Só age quando a integração meta_capi está conectada;
// consentimento retirado => "skipped" (nunca enviado). No DEV o envio é simulado
// (status "sent"); o envio real depende do token da CAPI. Best-effort: nunca
// derruba o fluxo de negócio que o chamou.

type CapiEventName = "Lead" | "Schedule" | "Purchase";
type SourceType = "contact" | "appointment" | "payment";

async function capiConnected(companyId: string): Promise<boolean> {
  const rows = await db
    .select({ status: integrations.status })
    .from(integrations)
    .where(and(eq(integrations.companyId, companyId), eq(integrations.key, "meta_capi")))
    .limit(1);
  return rows[0]?.status === "connected";
}

export async function enqueueCapiEvent(
  companyId: string,
  opts: { eventName: CapiEventName; patientId?: string | null; valueCents?: number | null; sourceType?: SourceType; sourceId?: string | null },
): Promise<void> {
  try {
    if (!(await capiConnected(companyId))) return;

    // Consentimento (§5/§1.5): um contato que retirou o consentimento nunca tem
    // dados enviados à Meta — o evento fica registrado como "skipped" para auditoria.
    let skipReason: string | null = null;
    if (opts.patientId) {
      const rows = await db
        .select({ consent: patients.consentStatus })
        .from(patients)
        .where(and(eq(patients.id, opts.patientId), eq(patients.companyId, companyId)))
        .limit(1);
      if (rows[0]?.consent === "withdrawn") skipReason = "Consentimento retirado";
    }

    const now = new Date();
    await db.insert(metaCapiEvents).values({
      companyId,
      eventName: opts.eventName,
      patientId: opts.patientId ?? null,
      valueCents: opts.valueCents ?? null,
      sourceType: opts.sourceType ?? null,
      sourceId: opts.sourceId ?? null,
      status: skipReason ? "skipped" : "sent", // DEV: envio simulado; real = token CAPI
      skipReason,
      sentAt: skipReason ? null : now,
    });
  } catch {
    // silencioso: a atribuição de anúncio é um extra; a conversão de negócio continua.
  }
}
