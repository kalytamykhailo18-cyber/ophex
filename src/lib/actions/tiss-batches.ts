"use server";

import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { tissBatches, tissGuides, insurers, clinics } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";

const LIST = "/financeiro/lotes";
const MANAGEMENT = new Set(["owner", "admin", "manager"]);

async function gate() {
  const user = await requireUser();
  await assertCap(user, "finance.view");
  if (!MANAGEMENT.has(user.role)) redirect("/sem-permissao");
  return user;
}

// Produz um lote: agrupa as guias EMITIDAS de uma operadora ainda sem lote.
export async function createBatch(formData: FormData): Promise<void> {
  const user = await gate();
  const insurerId = String(formData.get("insurerId") ?? "");
  if (!insurerId) return redirect(`${LIST}?err=operadora`);

  // operadora precisa ser da empresa
  const ins = await db
    .select({ id: insurers.id, name: insurers.name })
    .from(insurers)
    .where(and(eq(insurers.id, insurerId), eq(insurers.companyId, user.companyId)))
    .limit(1);
  if (!ins[0]) return redirect(`${LIST}?err=operadora`);

  // guias emitidas dessa operadora, sem lote, no escopo do usuário
  const ready = await db
    .select({ id: tissGuides.id, totalCents: tissGuides.totalCents })
    .from(tissGuides)
    .where(
      and(
        eq(tissGuides.insurerId, insurerId),
        eq(tissGuides.status, "issued"),
        isNull(tissGuides.batchId),
        tenantFilter(user, tissGuides.companyId, tissGuides.clinicId),
      ),
    );
  if (ready.length === 0) return redirect(`${LIST}?err=vazio`);

  const total = ready.reduce((s, g) => s + g.totalCents, 0);
  const maxRow = await db
    .select({ max: sql<number>`coalesce(max(${tissBatches.number}), 0)` })
    .from(tissBatches)
    .where(eq(tissBatches.companyId, user.companyId));
  const nextNumber = Number(maxRow[0]?.max ?? 0) + 1;

  // O lote é por operadora (nível da empresa). Quem é preso a uma clínica usa a
  // sua; o dono (sem clínica) usa a primeira clínica da empresa para satisfazer o
  // escopo de clínica das listas.
  const clinicId = user.clinicId ?? (await db.select({ id: clinics.id }).from(clinics).where(eq(clinics.companyId, user.companyId)).orderBy(asc(clinics.createdAt)).limit(1))[0]?.id;
  if (!clinicId) return redirect(`${LIST}?err=operadora`);

  const inserted = await db
    .insert(tissBatches)
    .values({
      companyId: user.companyId,
      clinicId,
      number: nextNumber,
      insurerId,
      insurerName: ins[0].name,
      status: "open",
      totalCents: total,
      guideCount: ready.length,
      createdBy: user.id,
      createdByName: user.name,
    })
    .returning({ id: tissBatches.id });
  const batchId = inserted[0].id;

  await db
    .update(tissGuides)
    .set({ batchId })
    .where(and(eq(tissGuides.insurerId, insurerId), eq(tissGuides.status, "issued"), isNull(tissGuides.batchId), eq(tissGuides.companyId, user.companyId)));

  await logAudit(user, {
    action: "tiss_batch.create",
    targetType: "tiss_batch",
    targetId: batchId,
    targetLabel: `Lote ${nextNumber}`,
    detail: `Produziu o lote ${nextNumber} de ${ins[0].name} com ${ready.length} guia(s).`,
  });
  revalidatePath(LIST);
  redirect(`${LIST}/${batchId}`);
}

async function loadBatch(user: Awaited<ReturnType<typeof requireUser>>, id: string) {
  const rows = await db
    .select({ id: tissBatches.id, status: tissBatches.status, number: tissBatches.number })
    .from(tissBatches)
    .where(and(eq(tissBatches.id, id), tenantFilter(user, tissBatches.companyId, tissBatches.clinicId)))
    .limit(1);
  return rows[0] ?? null;
}

// Marca o lote como enviado à operadora (a transmissão eletrônica fica pendente de
// credenciais; aqui registra o envio).
export async function markBatchSent(formData: FormData): Promise<void> {
  const user = await gate();
  const id = String(formData.get("id") ?? "");
  if (!id) return;
  const batch = await loadBatch(user, id);
  if (!batch || batch.status !== "open") return redirect(`${LIST}/${id}`);
  await db.update(tissBatches).set({ status: "sent", sentAt: new Date() }).where(and(eq(tissBatches.id, id), eq(tissBatches.companyId, user.companyId)));
  await logAudit(user, { action: "tiss_batch.sent", targetType: "tiss_batch", targetId: id, detail: `Enviou o lote ${batch.number} à operadora.` });
  revalidatePath(`${LIST}/${id}`);
  revalidatePath(LIST);
  redirect(`${LIST}/${id}`);
}

// Concilia o lote contra as guias: grava o valor pago por guia (campos paid_<id>,
// em reais), soma no lote e marca quitado. A glosa é faturado - pago.
export async function settleBatch(formData: FormData): Promise<void> {
  const user = await gate();
  const id = String(formData.get("id") ?? "");
  if (!id) return;
  const batch = await loadBatch(user, id);
  if (!batch || (batch.status !== "open" && batch.status !== "sent")) return redirect(`${LIST}/${id}`);

  const guides = await db
    .select({ id: tissGuides.id, totalCents: tissGuides.totalCents })
    .from(tissGuides)
    .where(and(eq(tissGuides.batchId, id), eq(tissGuides.companyId, user.companyId)));

  let settledTotal = 0;
  for (const g of guides) {
    const raw = formData.get(`paid_${g.id}`);
    // sem valor informado = pago integral (faturado)
    const paid = raw == null || String(raw).trim() === "" ? g.totalCents : Math.max(0, Math.round(Number(raw) * 100) || 0);
    const capped = Math.min(paid, g.totalCents);
    settledTotal += capped;
    await db.update(tissGuides).set({ settledCents: capped }).where(and(eq(tissGuides.id, g.id), eq(tissGuides.companyId, user.companyId)));
  }

  await db.update(tissBatches).set({ status: "settled", settledCents: settledTotal, settledAt: new Date() }).where(and(eq(tissBatches.id, id), eq(tissBatches.companyId, user.companyId)));
  await logAudit(user, { action: "tiss_batch.settle", targetType: "tiss_batch", targetId: id, detail: `Conciliou o lote ${batch.number}: pago ${(settledTotal / 100).toFixed(2)}.` });
  revalidatePath(`${LIST}/${id}`);
  revalidatePath(LIST);
  redirect(`${LIST}/${id}`);
}

// Cancela o lote e solta as guias (voltam a emitidas, sem lote).
export async function cancelBatch(formData: FormData): Promise<void> {
  const user = await gate();
  const id = String(formData.get("id") ?? "");
  if (!id) return;
  const batch = await loadBatch(user, id);
  if (!batch || batch.status === "settled") return redirect(`${LIST}/${id}`);
  await db.update(tissGuides).set({ batchId: null, settledCents: null }).where(and(eq(tissGuides.batchId, id), eq(tissGuides.companyId, user.companyId)));
  await db.update(tissBatches).set({ status: "cancelled" }).where(and(eq(tissBatches.id, id), eq(tissBatches.companyId, user.companyId)));
  await logAudit(user, { action: "tiss_batch.cancel", targetType: "tiss_batch", targetId: id, detail: `Cancelou o lote ${batch.number} e soltou as guias.` });
  // Sem redirect: o botão cliente confirma, dá o aviso e atualiza a página no lugar.
  revalidatePath(`${LIST}/${id}`);
  revalidatePath(LIST);
}
