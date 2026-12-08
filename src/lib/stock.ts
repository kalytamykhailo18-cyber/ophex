// §14.11 Estoque e materiais — helpers puros (sem servidor): rótulos de
// movimentação, alerta de estoque baixo e cálculo do saldo resultante.
import type { StockItem } from "@/db/schema";

export const MOVEMENT_KINDS: { value: string; label: string; hint: string }[] = [
  { value: "in", label: "Entrada", hint: "Chegada de material (compra, reposição)." },
  { value: "out", label: "Saída", hint: "Baixa manual (uso, perda, vencimento)." },
  { value: "adjustment", label: "Ajuste", hint: "Acerta o saldo para a contagem física. Exige um motivo." },
];
export const movementKindLabel = (v: string) => MOVEMENT_KINDS.find((m) => m.value === v)?.label ?? v;
export function isMovementKind(v: string): boolean {
  return MOVEMENT_KINDS.some((m) => m.value === v);
}

// Estoque baixo: no nível mínimo ou abaixo (com nível mínimo > 0).
export function isLowStock(item: Pick<StockItem, "quantity" | "lowStockThreshold">): boolean {
  return item.lowStockThreshold > 0 && item.quantity <= item.lowStockThreshold;
}

// Calcula o delta e o saldo resultante de uma movimentação. Para entrada/saída a
// quantidade é a magnitude; para ajuste é o novo saldo contado.
export function computeMovement(kind: string, current: number, amount: number): { delta: number; resulting: number } {
  if (kind === "in") return { delta: amount, resulting: current + amount };
  if (kind === "out") return { delta: -amount, resulting: current - amount };
  // adjustment: amount é o saldo contado.
  return { delta: amount - current, resulting: amount };
}

// Rótulo do delta com sinal, para a lista de movimentações.
export function deltaLabel(delta: number): string {
  return delta > 0 ? `+${delta}` : String(delta);
}

// Papéis que gerenciam o estoque (spec 14.11): dono/admin/gerente. Balcão e médico
// não gerenciam materiais.
export const STOCK_ROLES = new Set(["owner", "admin", "manager"]);
export function canManageStock(role: string): boolean {
  return STOCK_ROLES.has(role);
}
