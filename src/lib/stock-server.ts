// §14.11 Estoque (servidor, NÃO "use server"): lista itens no escopo da clínica,
// conta procedimentos que consomem cada item e monta o histórico de movimentações
// unindo os lançamentos manuais com o consumo vindo dos procedimentos (8.5).
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { stockItems, stockMovements, procedureMaterials } from "@/db/schema";
import type { StockItem } from "@/db/schema";
import type { CurrentUser } from "@/lib/auth";

export type StockMovementRow = {
  id: string;
  stockItemId: string | null;
  itemName: string;
  kind: string; // in | out | adjustment | consumption
  delta: number;
  resultingLevel: number | null;
  reason: string | null;
  actorName: string;
  createdAt: Date;
};

export async function listStockItems(user: CurrentUser, clinicId: string): Promise<(StockItem & { linkedProcedures: number })[]> {
  const items = await db
    .select()
    .from(stockItems)
    .where(and(eq(stockItems.companyId, user.companyId), eq(stockItems.clinicId, clinicId)))
    .orderBy(asc(stockItems.name));
  if (items.length === 0) return [];
  // Quantos procedimentos consomem cada item (vínculo 8.5).
  const links = await db
    .select({ stockItemId: procedureMaterials.stockItemId })
    .from(procedureMaterials)
    .where(inArray(procedureMaterials.stockItemId, items.map((i) => i.id)));
  const count = new Map<string, number>();
  for (const l of links) if (l.stockItemId) count.set(l.stockItemId, (count.get(l.stockItemId) ?? 0) + 1);
  return items.map((i) => ({ ...i, linkedProcedures: count.get(i.id) ?? 0 }));
}

// Histórico recente: lançamentos manuais + consumo por procedimentos, ordenado por
// data. O consumo aparece automaticamente (spec 14.11), sem duplicar o saldo.
export async function listStockMovements(user: CurrentUser, clinicId: string, limit = 40): Promise<StockMovementRow[]> {
  const manual = await db
    .select({ id: stockMovements.id, stockItemId: stockMovements.stockItemId, kind: stockMovements.kind, delta: stockMovements.delta, resultingLevel: stockMovements.resultingLevel, reason: stockMovements.reason, actorName: stockMovements.actorName, createdAt: stockMovements.createdAt })
    .from(stockMovements)
    .where(and(eq(stockMovements.companyId, user.companyId), eq(stockMovements.clinicId, clinicId)))
    .orderBy(desc(stockMovements.createdAt))
    .limit(limit);
  const consumption = await db
    .select({ id: procedureMaterials.id, stockItemId: procedureMaterials.stockItemId, name: procedureMaterials.name, quantity: procedureMaterials.quantity, shortfall: procedureMaterials.shortfall, createdAt: procedureMaterials.createdAt })
    .from(procedureMaterials)
    .where(and(eq(procedureMaterials.companyId, user.companyId), eq(procedureMaterials.clinicId, clinicId)))
    .orderBy(desc(procedureMaterials.createdAt))
    .limit(limit);

  const nameOf = new Map<string, string>();
  const itemRows = await db.select({ id: stockItems.id, name: stockItems.name }).from(stockItems).where(and(eq(stockItems.companyId, user.companyId), eq(stockItems.clinicId, clinicId)));
  for (const r of itemRows) nameOf.set(r.id, r.name);

  const rows: StockMovementRow[] = [
    ...manual.map((m) => ({ id: m.id, stockItemId: m.stockItemId, itemName: (m.stockItemId && nameOf.get(m.stockItemId)) || "Item removido", kind: m.kind, delta: m.delta, resultingLevel: m.resultingLevel, reason: m.reason, actorName: m.actorName, createdAt: m.createdAt })),
    ...consumption.map((c) => ({ id: c.id, stockItemId: c.stockItemId, itemName: c.name, kind: "consumption", delta: -c.quantity, resultingLevel: null, reason: c.shortfall ? "Consumo em procedimento (estoque insuficiente na época)" : "Consumo em procedimento", actorName: "Procedimento", createdAt: c.createdAt })),
  ].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  return rows.slice(0, limit);
}
