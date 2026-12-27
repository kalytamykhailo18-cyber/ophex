"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { stockItems, stockMovements, clinics } from "@/db/schema";
import { requireUser } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { canManageStock, isMovementKind, computeMovement } from "@/lib/stock";
import { alertLowStockCrossing } from "@/lib/stock-server";
import type { CurrentUser } from "@/lib/auth";

const base = "/configuracoes/estoque";
const ret = (clinicId: string, extra?: string) => redirect(`${base}?clinic=${clinicId}${extra ? `&${extra}` : ""}`);

function toInt(v: FormDataEntryValue | null, def = 0): number {
  const n = parseInt(String(v ?? ""), 10);
  return Number.isNaN(n) ? def : n;
}

// Garante que a clínica é da empresa e está no acesso do usuário.
async function clinicOk(user: CurrentUser, clinicId: string): Promise<boolean> {
  if (user.clinicId && user.clinicId !== clinicId) return false;
  const [c] = await db.select({ id: clinics.id }).from(clinics).where(and(eq(clinics.id, clinicId), eq(clinics.companyId, user.companyId))).limit(1);
  return !!c;
}

export async function createStockItem(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (!canManageStock(user.role)) return;
  const clinicId = String(formData.get("clinicId") ?? "");
  if (!(await clinicOk(user, clinicId))) return;
  const name = String(formData.get("name") ?? "").trim().slice(0, 120);
  if (!name) return ret(clinicId, "err=item");
  const unit = String(formData.get("unit") ?? "").trim().slice(0, 30) || null;
  const supplier = String(formData.get("supplier") ?? "").trim().slice(0, 120) || null;
  const threshold = Math.max(0, toInt(formData.get("lowStockThreshold")));
  const initial = Math.max(0, toInt(formData.get("initialQuantity")));

  // Item + movimento de saldo inicial na MESMA transação. Eram dois INSERTs soltos:
  // se o do movimento falhasse, o item existia com quantity=initial mas SEM a linha
  // de abertura no livro (stockMovements) — e aí o livro de movimentações, que o
  // recordStockMovement mantém em lockstep com o saldo (saldo X -> Y a cada linha),
  // nunca reconciliava com a quantidade do item (a cadeia de resultingLevel não
  // começava do saldo inicial). Atômico: ou nasce o item com sua abertura, ou nada.
  const created = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(stockItems)
      .values({ companyId: user.companyId, clinicId, name, unit, supplier, lowStockThreshold: threshold, quantity: initial })
      .returning({ id: stockItems.id });
    if (initial > 0) {
      await tx.insert(stockMovements).values({ companyId: user.companyId, clinicId, stockItemId: row.id, kind: "in", delta: initial, resultingLevel: initial, reason: "Saldo inicial", actorId: user.id, actorName: user.name });
    }
    return row;
  });
  await logAudit(user, { action: "stock.item.create", targetType: "stock_item", targetId: created.id, targetLabel: name, detail: `Criou o item de estoque "${name}"${initial > 0 ? ` com saldo inicial ${initial}` : ""}.` });
  revalidatePath(base);
  ret(clinicId);
}

export async function updateStockItem(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (!canManageStock(user.role)) return;
  const id = String(formData.get("id") ?? "");
  const [item] = await db.select().from(stockItems).where(and(eq(stockItems.id, id), eq(stockItems.companyId, user.companyId))).limit(1);
  if (!item || !(await clinicOk(user, item.clinicId))) return;
  const name = String(formData.get("name") ?? "").trim().slice(0, 120) || item.name;
  await db
    .update(stockItems)
    .set({
      name,
      unit: String(formData.get("unit") ?? "").trim().slice(0, 30) || null,
      supplier: String(formData.get("supplier") ?? "").trim().slice(0, 120) || null,
      lowStockThreshold: Math.max(0, toInt(formData.get("lowStockThreshold"), item.lowStockThreshold)),
      active: String(formData.get("active") ?? "") === "on",
    })
    .where(eq(stockItems.id, id));
  await logAudit(user, { action: "stock.item.update", targetType: "stock_item", targetId: id, targetLabel: name, detail: `Editou o item de estoque "${name}".` });
  revalidatePath(base);
  ret(item.clinicId);
}

export async function recordStockMovement(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (!canManageStock(user.role)) return;
  const id = String(formData.get("stockItemId") ?? "");
  const kind = String(formData.get("kind") ?? "");
  const amountRaw = String(formData.get("amount") ?? "").trim();
  const amount = toInt(formData.get("amount"));
  const reason = String(formData.get("reason") ?? "").trim().slice(0, 240) || null;
  const [item] = await db.select().from(stockItems).where(and(eq(stockItems.id, id), eq(stockItems.companyId, user.companyId))).limit(1);
  if (!item || !(await clinicOk(user, item.clinicId))) return;
  if (!isMovementKind(kind)) return ret(item.clinicId, "err=mov");
  // Exige um inteiro não-negativo EXPLÍCITO. Sem isto, toInt devolve 0 para um campo
  // vazio/não-numérico e um AJUSTE (onde amount é o saldo CONTADO, e 0 é válido)
  // zeraria silenciosamente o estoque do item — perda de dado numa contagem física
  // enviada sem número. (Entrada/saída já exigiam > 0 abaixo; este check também as
  // protege de "abc" que viraria 0.)
  if (!/^\d+$/.test(amountRaw)) return ret(item.clinicId, "err=amount");
  if (amount < 0 || (kind !== "adjustment" && amount <= 0)) return ret(item.clinicId, "err=amount");
  // Ajuste exige um motivo (spec 14.11).
  if (kind === "adjustment" && !reason) return ret(item.clinicId, "err=reason");

  // Serializa movimentos concorrentes do MESMO item com bloqueio de linha
  // (SELECT ... FOR UPDATE) numa transação: o 2º movimento só computa depois que
  // o 1º comita, lendo o saldo já atualizado — assim nem o agregado
  // stockItems.quantity nem o resultingLevel do livro ficam defasados. Antes era
  // read-then-write em JS (perdia update sob concorrência); procedures.ts já
  // atualizava o saldo por SQL atômico, esta era a última escrita não-serializada.
  const { before, delta, resulting } = await db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ quantity: stockItems.quantity })
      .from(stockItems)
      .where(eq(stockItems.id, id))
      .for("update");
    const current = locked?.quantity ?? item.quantity;
    const mv = computeMovement(kind, current, amount);
    await tx.update(stockItems).set({ quantity: mv.resulting }).where(eq(stockItems.id, id));
    await tx.insert(stockMovements).values({ companyId: user.companyId, clinicId: item.clinicId, stockItemId: id, kind: kind as "in" | "out" | "adjustment", delta: mv.delta, resultingLevel: mv.resulting, reason, actorId: user.id, actorName: user.name });
    return { before: current, delta: mv.delta, resulting: mv.resulting };
  });
  void delta;
  // Avisa a gestão se esta movimentação cruzou o nível mínimo para baixo.
  await alertLowStockCrossing({
    companyId: user.companyId,
    clinicId: item.clinicId,
    itemId: id,
    itemName: item.name,
    threshold: item.lowStockThreshold,
    before,
    resulting,
  });
  await logAudit(user, {
    action: "stock.movement",
    targetType: "stock_item",
    targetId: id,
    targetLabel: item.name,
    detail: `Movimentação de estoque (${kind}) em "${item.name}": saldo ${before} → ${resulting}${resulting < 0 ? " (negativo, revisar)" : ""}${reason ? `; motivo: ${reason}` : ""}.`,
  });
  revalidatePath(base);
  ret(item.clinicId, resulting < 0 ? "err=negative" : undefined);
}
