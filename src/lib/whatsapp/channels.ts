import "server-only";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { whatsappChannels } from "@/db/schema";
import { tenantFilter } from "@/lib/guard";
import type { CurrentUser } from "@/lib/auth";

export type WaChannel = {
  id: string;
  clinicId: string | null;
  label: string;
  mode: string;
  displayPhone: string | null;
  phoneNumberId: string | null;
  status: "not_connected" | "pending" | "connected" | "error";
  statusDetail: string | null;
  businessTeamId: string | null;
  afterTeamId: string | null;
  connectedAt: Date | null;
};

// Canais de WhatsApp no escopo do usuário (todos os da empresa; se preso a uma
// clínica, só os dela ou os sem clínica definida).
export async function listChannels(user: CurrentUser): Promise<WaChannel[]> {
  const rows = await db
    .select({
      id: whatsappChannels.id,
      clinicId: whatsappChannels.clinicId,
      label: whatsappChannels.label,
      mode: whatsappChannels.mode,
      displayPhone: whatsappChannels.displayPhone,
      phoneNumberId: whatsappChannels.phoneNumberId,
      status: whatsappChannels.status,
      statusDetail: whatsappChannels.statusDetail,
      businessTeamId: whatsappChannels.businessTeamId,
      afterTeamId: whatsappChannels.afterTeamId,
      connectedAt: whatsappChannels.connectedAt,
    })
    .from(whatsappChannels)
    .where(eq(whatsappChannels.companyId, user.companyId))
    .orderBy(asc(whatsappChannels.label));
  // Se o usuário está preso a uma clínica, só vê os canais dela ou sem clínica.
  return rows.filter((r) => !user.clinicId || !r.clinicId || r.clinicId === user.clinicId);
}

// Um canal específico no escopo (ou null).
export async function getChannel(user: CurrentUser, id: string) {
  const rows = await db
    .select()
    .from(whatsappChannels)
    .where(and(eq(whatsappChannels.id, id), eq(whatsappChannels.companyId, user.companyId)))
    .limit(1);
  const c = rows[0];
  if (!c) return null;
  if (user.clinicId && c.clinicId && c.clinicId !== user.clinicId) return null;
  return c;
}

// Primeiro canal conectado da empresa (para enviar quando a conversa ainda não
// tem canal definido). Usa escopo de clínica quando aplicável.
export async function defaultConnectedChannel(user: CurrentUser): Promise<WaChannel | null> {
  const all = await listChannels(user);
  return all.find((c) => c.status === "connected") ?? null;
}

// Conta de canais conectados (badge/sumário).
export async function connectedChannelCount(user: CurrentUser): Promise<number> {
  const all = await listChannels(user);
  return all.filter((c) => c.status === "connected").length;
}
