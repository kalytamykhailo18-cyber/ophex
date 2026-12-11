import "server-only";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { whatsappTemplates } from "@/db/schema";
import type { CurrentUser } from "@/lib/auth";

export type WaTemplate = typeof whatsappTemplates.$inferSelect;

export async function listTemplates(user: CurrentUser): Promise<WaTemplate[]> {
  return db
    .select()
    .from(whatsappTemplates)
    .where(eq(whatsappTemplates.companyId, user.companyId))
    .orderBy(asc(whatsappTemplates.name));
}

// Só modelos aprovados podem (re)abrir conversa fora da janela de 24h.
export async function listApprovedTemplates(user: CurrentUser): Promise<WaTemplate[]> {
  return db
    .select()
    .from(whatsappTemplates)
    .where(and(eq(whatsappTemplates.companyId, user.companyId), eq(whatsappTemplates.status, "approved")))
    .orderBy(asc(whatsappTemplates.name));
}

export async function getTemplate(user: CurrentUser, id: string): Promise<WaTemplate | null> {
  const rows = await db
    .select()
    .from(whatsappTemplates)
    .where(and(eq(whatsappTemplates.id, id), eq(whatsappTemplates.companyId, user.companyId)))
    .limit(1);
  return rows[0] ?? null;
}

// Preenche {{1}}, {{2}} ... com os argumentos dados (as variáveis da Meta).
export function renderTemplate(bodyText: string, args: string[]): string {
  return bodyText.replace(/\{\{\s*(\d+)\s*\}\}/g, (_m, n) => args[Number(n) - 1] ?? `{{${n}}}`);
}
