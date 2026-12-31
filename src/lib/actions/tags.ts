"use server";

import { z } from "zod";
import { and, eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { tags, patientTags, patients } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logContactEvent } from "@/lib/contact-events";
import { logAudit } from "@/lib/audit";

export type TagState = { error?: string; ok?: boolean } | undefined;

const HEX = /^#[0-9a-fA-F]{6}$/;

// Garante que um contato está no escopo do usuário; devolve-o ou null.
async function loadPatient(user: Awaited<ReturnType<typeof requireUser>>, patientId: string) {
  const rows = await db
    .select({ id: patients.id, clinicId: patients.clinicId, name: patients.name, lgpdStatus: patients.lgpdStatus })
    .from(patients)
    .where(and(eq(patients.id, patientId), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  return rows[0] ?? null;
}

const applySchema = z.object({
  patientId: z.string().uuid(),
  // Aplica uma etiqueta existente (tagId) ou cria uma nova pelo nome.
  tagId: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(40).optional(),
  color: z.string().optional(),
});

// Aplica uma etiqueta a um contato. Cria a etiqueta na empresa se vier por nome
// e ainda não existir (catálogo reutilizável). Idempotente por contato+etiqueta.
export async function applyTag(_prev: TagState, formData: FormData): Promise<TagState> {
  const user = await requireUser();
  await assertCap(user, "crm.view");
  const parsed = applySchema.safeParse({
    patientId: formData.get("patientId"),
    tagId: formData.get("tagId") || undefined,
    name: formData.get("name")?.toString().trim() || undefined,
    color: formData.get("color")?.toString() || undefined,
  });
  if (!parsed.success) return { error: "Dados inválidos." };
  const p = await loadPatient(user, parsed.data.patientId);
  if (!p) return { error: "Contato fora do seu acesso." };
  // Contato anonimizado (LGPD): aplicar uma etiqueta grava uma linha em patientTags e
  // loga um evento kind="note" na linha do tempo — atividade NOVA de CRM num titular
  // apagado, o mesmo que addContactNote/reorderPatients já barram. O construtor de
  // público de segmentos/campanhas já exclui anonimizados (lgpdStatus="active"), então
  // a etiqueta nem reengaja; mesmo assim recusa, por paridade e para não criar registro
  // novo sobre um apagado. Remover etiqueta (removeTag) continua livre: reduzir dado
  // está alinhado à LGPD. Recusa com erro visível (toast); UI oculta o controle.
  if (p.lgpdStatus === "anonymized") return { error: "Este contato foi anonimizado (LGPD). Não é possível aplicar etiquetas." };

  let tagId = parsed.data.tagId;
  let tagName = "";
  if (!tagId) {
    const name = parsed.data.name;
    if (!name) return { error: "Informe uma etiqueta." };
    const color = parsed.data.color && HEX.test(parsed.data.color) ? parsed.data.color : "#64748b";
    // Reusa a etiqueta existente ou cria. Case-insensitive de propósito: o catálogo
    // é reutilizável, então digitar "vip" com "VIP" já cadastrada deve reusar a
    // existente, não fragmentar o catálogo numa segunda etiqueta (a unique index
    // (company, name) é case-sensitive, então "vip" e "VIP" coexistiriam).
    const byName = () =>
      db.select({ id: tags.id, name: tags.name }).from(tags).where(and(eq(tags.companyId, user.companyId), sql`lower(${tags.name}) = lower(${name})`)).limit(1);
    const existing = await byName();
    if (existing[0]) {
      tagId = existing[0].id;
      tagName = existing[0].name;
    } else {
      try {
        const [created] = await db.insert(tags).values({ companyId: user.companyId, name, color }).returning({ id: tags.id, name: tags.name });
        tagId = created.id;
        tagName = created.name;
      } catch {
        // Corrida: outra requisição criou a etiqueta entre o select e o insert (a
        // unique index barra o segundo). Reusa a que ganhou em vez de estourar 500.
        const again = await byName();
        if (!again[0]) return { error: "Não foi possível criar a etiqueta." };
        tagId = again[0].id;
        tagName = again[0].name;
      }
    }
  } else {
    const t = await db.select({ id: tags.id, name: tags.name }).from(tags).where(and(eq(tags.id, tagId), eq(tags.companyId, user.companyId))).limit(1);
    if (!t[0]) return { error: "Etiqueta inválida." };
    tagName = t[0].name;
  }

  // Idempotente e à prova de corrida: o pre-check evita o insert no caso comum (já
  // aplicada). Se dois pedidos concorrentes passarem ambos pelo pre-check (duplo
  // clique, duas abas), o unique (patient_id, tag_id) + onConflictDoNothing faz o
  // perdedor virar no-op — antes o 2o insert estourava violação de unicidade (500
  // num simples duplo-clique, pois este insert, ao contrário da criação da etiqueta
  // no catálogo, não tinha guarda de corrida). Só loga evento/auditoria quem inseriu.
  const dup = await db.select({ id: patientTags.id }).from(patientTags).where(and(eq(patientTags.patientId, p.id), eq(patientTags.tagId, tagId), eq(patientTags.companyId, user.companyId))).limit(1);
  if (!dup[0]) {
    const ins = await db.insert(patientTags).values({ companyId: user.companyId, patientId: p.id, tagId }).onConflictDoNothing().returning({ id: patientTags.id });
    if (ins[0]) {
      await logContactEvent({ companyId: user.companyId, clinicId: p.clinicId, patientId: p.id, actor: { id: user.id, name: user.name }, kind: "note", detail: `Etiqueta aplicada: ${tagName}.` });
      await logAudit(user, { action: "contact.tag.add", targetType: "patient", targetId: p.id, detail: `Aplicou a etiqueta "${tagName}" ao contato ${p.name}.` });
    }
  }
  revalidatePath(`/pacientes/${p.id}`);
  revalidatePath("/funil");
  return { ok: true };
}

const removeSchema = z.object({ patientId: z.string().uuid(), tagId: z.string().uuid() });

// Remove uma etiqueta de um contato.
export async function removeTag(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "crm.view");
  const parsed = removeSchema.safeParse({ patientId: formData.get("patientId"), tagId: formData.get("tagId") });
  if (!parsed.success) return;
  const p = await loadPatient(user, parsed.data.patientId);
  if (!p) return;
  // Só registra remoção que de fato aconteceu. Um DELETE sem RETURNING auditava
  // sempre, inclusive quando a etiqueta já não estava no contato (UI defasada,
  // duplo clique, id inválido), gravando um evento de auditoria falso. E, espelhando
  // o applyTag (que escreve "Etiqueta aplicada" na linha do tempo do contato), a
  // remoção também passa a escrever "Etiqueta removida" — sem isso o histórico do
  // contato mostrava etiquetas sendo aplicadas e nunca retiradas.
  const removed = await db
    .delete(patientTags)
    .where(and(eq(patientTags.patientId, p.id), eq(patientTags.tagId, parsed.data.tagId), eq(patientTags.companyId, user.companyId)))
    .returning({ id: patientTags.id });
  if (removed[0]) {
    const t = await db
      .select({ name: tags.name })
      .from(tags)
      .where(and(eq(tags.id, parsed.data.tagId), eq(tags.companyId, user.companyId)))
      .limit(1);
    const tagName = t[0]?.name ?? "etiqueta";
    await logContactEvent({ companyId: user.companyId, clinicId: p.clinicId, patientId: p.id, actor: { id: user.id, name: user.name }, kind: "note", detail: `Etiqueta removida: ${tagName}.` });
    await logAudit(user, { action: "contact.tag.remove", targetType: "patient", targetId: p.id, detail: `Removeu a etiqueta "${tagName}" do contato ${p.name}.` });
  }
  revalidatePath(`/pacientes/${p.id}`);
  revalidatePath("/funil");
}
