"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { stockItems, stockMovements, clinics } from "@/db/schema";
import { requireUser } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { canManageStock, isMovementKind, computeMovement } from "@/lib/stock";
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

  const [created] = await db
    .insert(stockItems)
    .values({ companyId: user.companyId, clinicId, name, unit, supplier, lowStockThreshold: threshold, quantity: initial })
    .returning({ id: stockItems.id });
  if (initial > 0) {
    await db.insert(stockMovements).values({ companyId: user.companyId, clinicId, stockItemId: created.id, kind: "in", delta: initial, resultingLevel: initial, reason: "Saldo inicial", actorId: user.id, actorName: user.name });
  }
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
  const amount = toInt(formData.get("amount"));
  const reason = String(formData.get("reason") ?? "").trim().slice(0, 240) || null;
  const [item] = await db.select().from(stockItems).where(and(eq(stockItems.id, id), eq(stockItems.companyId, user.companyId))).limit(1);
  if (!item || !(await clinicOk(user, item.clinicId))) return;
  if (!isMovementKind(kind)) return ret(item.clinicId, "err=mov");
  if (amount < 0 || (kind !== "adjustment" && amount <= 0)) return ret(item.clinicId, "err=amount");
  // Ajuste exige um motivo (spec 14.11).
  if (kind === "adjustment" && !reason) return ret(item.clinicId, "err=reason");

  const { delta, resulting } = computeMovement(kind, item.quantity, amount);
  await db.update(stockItems).set({ quantity: resulting }).where(eq(stockItems.id, id));
  await db.insert(stockMovements).values({ companyId: user.companyId, clinicId: item.clinicId, stockItemId: id, kind: kind as "in" | "out" | "adjustment", delta, resultingLevel: resulting, reason, actorId: user.id, actorName: user.name });
  await logAudit(user, {
    action: "stock.movement",
    targetType: "stock_item",
    targetId: id,
    targetLabel: item.name,
    detail: `Movimentação de estoque (${kind}) em "${item.name}": saldo ${item.quantity} → ${resulting}${resulting < 0 ? " (negativo, revisar)" : ""}${reason ? `; motivo: ${reason}` : ""}.`,
  });
  revalidatePath(base);
  ret(item.clinicId, resulting < 0 ? "err=negative" : undefined);
}
