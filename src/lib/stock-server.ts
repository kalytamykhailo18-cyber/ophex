// §14.11 Estoque (servidor, NÃO "use server"): lista itens no escopo da clínica,
// conta procedimentos que consomem cada item e monta o histórico de movimentações
// unindo os lançamentos manuais com o consumo vindo dos procedimentos (8.5).
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/db";
import { stockItems, stockMovements, procedureMaterials } from "@/db/schema";
import type { StockItem } from "@/db/schema";
import type { CurrentUser } from "@/lib/auth";
import { emitNotificationByCap } from "@/lib/notify";

// Alerta de estoque baixo (spec 14.11): o nível mínimo era só visual (badge na tela
// e no CSV) — ninguém era avisado quando um material atingia o mínimo, então o item
// zerava em silêncio até alguém abrir a página. Aqui dispara um aviso no app SÓ no
// cruzamento DESCENDENTE do mínimo (antes > mínimo, depois <= mínimo, mínimo > 0):
// não re-alerta a cada nova baixa enquanto já está baixo, nem alerta numa reposição.
// Audiência = quem gerencia estoque (owner/admin/gerente) via a cap finance.books,
// que mapeia exatamente esses papéis (balcão tem finance.view mas não finance.books;
// médico não tem nenhuma). Best-effort: emitNotificationByCap nunca lança.
export async function alertLowStockCrossing(opts: {
  companyId: string;
  clinicId: string;
  itemId: string;
  itemName: string;
  threshold: number;
  before: number;
  resulting: number;
}): Promise<void> {
  const { companyId, clinicId, itemId, itemName, threshold, before, resulting } = opts;
  if (threshold <= 0) return;
  // Dois cruzamentos DESCENDENTES distintos, ambos só para itens que optaram pelo
  // alerta (threshold > 0):
  //  - cruzou o mínimo (antes > mínimo, depois <= mínimo): "chegou ao mínimo";
  //  - zerou (antes > 0, depois <= 0): evento mais urgente — não dá mais para usar
  //    o material. Sem este segundo gatilho, um item já ABAIXO do mínimo (ex.: 3,
  //    mínimo 5) que zera numa venda/consumo não disparava NADA (o gate do mínimo
  //    exige antes > mínimo), e zerava em silêncio — justo o que o alerta evita. A
  //    mensagem já tratava "zerou" como caso especial; agora o gatilho alcança esse
  //    estado a partir de um saldo já baixo. Sequência típica 10→4→0 gera dois
  //    avisos (mínimo, depois zerou); entre eles (4→3→2→1) nada dispara.
  const crossedMin = before > threshold && resulting <= threshold;
  const crossedZero = before > 0 && resulting <= 0;
  if (!crossedMin && !crossedZero) return;
  await emitNotificationByCap({
    companyId,
    clinicId,
    event: "low_stock",
    title: `Estoque baixo: ${itemName}`,
    body:
      resulting <= 0
        ? `O item "${itemName}" zerou. Reponha o quanto antes.`
        : `O item "${itemName}" chegou a ${resulting}, no ou abaixo do mínimo (${threshold}). Considere repor.`,
    href: `/configuracoes/estoque?clinic=${clinicId}`,
    entityType: "stock_item",
    entityId: itemId,
    // Chave única por cruzamento (o portão before>threshold já garante um aviso por
    // cruzamento; a chave só precisa diferir entre cruzamentos distintos).
    dedupeKey: `low_stock:${itemId}:${resulting}:${Date.now()}`,
  });
}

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
export async function listStockMovements(user: CurrentUser, clinicId: string, limit = 40, itemId?: string | null): Promise<StockMovementRow[]> {
  const manual = await db
    .select({ id: stockMovements.id, stockItemId: stockMovements.stockItemId, kind: stockMovements.kind, delta: stockMovements.delta, resultingLevel: stockMovements.resultingLevel, reason: stockMovements.reason, actorName: stockMovements.actorName, createdAt: stockMovements.createdAt })
    .from(stockMovements)
    .where(and(eq(stockMovements.companyId, user.companyId), eq(stockMovements.clinicId, clinicId), ...(itemId ? [eq(stockMovements.stockItemId, itemId)] : [])))
    .orderBy(desc(stockMovements.createdAt))
    .limit(limit);
  // Consumo AVULSO apenas (material SEM item de estoque vinculado). Um material
  // VINCULADO já entra no livro stockMovements como saída ("out") em
  // addProcedureMaterial (com o delta REAL baixado), então uni-lo aqui de novo
  // duplicaria o mesmo evento no histórico — e com a quantidade PEDIDA, não a de fato
  // baixada numa falta (ex.: pediu 10, saiu 3 → o livro mostra -3 e esta linha
  // mostrava -10 para o MESMO consumo). O avulso não tem linha no livro, então é aqui
  // que ele aparece. Numa visão por item (itemId) pulamos de vez: um avulso não
  // pertence a nenhum item, e o consumo vinculado àquele item já vem do livro acima.
  const consumption = itemId
    ? []
    : await db
        .select({ id: procedureMaterials.id, stockItemId: procedureMaterials.stockItemId, name: procedureMaterials.name, quantity: procedureMaterials.quantity, shortfall: procedureMaterials.shortfall, createdAt: procedureMaterials.createdAt })
        .from(procedureMaterials)
        .where(and(eq(procedureMaterials.companyId, user.companyId), eq(procedureMaterials.clinicId, clinicId), isNull(procedureMaterials.stockItemId)))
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
