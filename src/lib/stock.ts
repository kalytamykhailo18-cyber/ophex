// §14.11 Estoque e materiais — helpers puros (sem servidor): rótulos de
// movimentação, alerta de estoque baixo e cálculo do saldo resultante.
import type { StockItem } from "@/db/schema";
import { hasCap, type Capability } from "@/lib/rbac";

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

// Quem gerencia o estoque (spec 14.11). Antes era fixo em papéis-base
// (dono/admin/gerente), o que impedia o dono de DELEGAR o estoque pela matriz de
// permissões — uma secretária ou um papel personalizado nunca podiam receber acesso
// sem um desenvolvedor mexer no código (viola §10 no-code e §35 por-ação). Agora usa
// a capability financeira restrita `finance.books` (contas/conciliação, "não o
// balcão"): seu padrão é exatamente dono/admin/gerente — o MESMO conjunto de antes,
// então o acesso padrão não muda — mas passa a ser concedível pela matriz. É também
// a capability já usada no aviso de estoque baixo, então quem gerencia o estoque e
// quem é avisado dele coincidem (§32 visibilidade⟺enforcement).
export const STOCK_CAP: Capability = "finance.books";
export function canManageStock(user: { capabilities: readonly Capability[] }): boolean {
  return hasCap(user.capabilities, STOCK_CAP);
}
