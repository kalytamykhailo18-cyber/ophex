import "server-only";
import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { tags, patientTags } from "@/db/schema";
import type { CurrentUser } from "@/lib/auth";

export type Tag = { id: string; name: string; color: string };

// Todas as etiquetas da empresa (catálogo reutilizável).
export async function listTags(user: CurrentUser): Promise<Tag[]> {
  return db
    .select({ id: tags.id, name: tags.name, color: tags.color })
    .from(tags)
    .where(eq(tags.companyId, user.companyId))
    .orderBy(asc(tags.name));
}

// Etiquetas aplicadas a um contato.
export async function tagsForPatient(user: CurrentUser, patientId: string): Promise<Tag[]> {
  return db
    .select({ id: tags.id, name: tags.name, color: tags.color })
    .from(patientTags)
    .innerJoin(tags, eq(patientTags.tagId, tags.id))
    .where(and(eq(patientTags.patientId, patientId), eq(patientTags.companyId, user.companyId)))
    .orderBy(asc(tags.name));
}

// Mapa patientId -> etiquetas, para listas e o funil (uma consulta só).
export async function tagsForPatients(user: CurrentUser, patientIds: string[]): Promise<Record<string, Tag[]>> {
  const out: Record<string, Tag[]> = {};
  if (patientIds.length === 0) return out;
  const rows = await db
    .select({ patientId: patientTags.patientId, id: tags.id, name: tags.name, color: tags.color })
    .from(patientTags)
    .innerJoin(tags, eq(patientTags.tagId, tags.id))
    .where(and(eq(patientTags.companyId, user.companyId), inArray(patientTags.patientId, patientIds)))
    .orderBy(asc(tags.name));
  for (const r of rows) {
    (out[r.patientId] ??= []).push({ id: r.id, name: r.name, color: r.color });
  }
  return out;
}

// Ids dos contatos que têm uma etiqueta (para filtrar o funil por etiqueta).
export async function patientIdsWithTag(user: CurrentUser, tagId: string): Promise<string[]> {
  const rows = await db
    .select({ patientId: patientTags.patientId })
    .from(patientTags)
    .where(and(eq(patientTags.companyId, user.companyId), eq(patientTags.tagId, tagId)));
  return rows.map((r) => r.patientId);
}
