"use client";

import { useState } from "react";
import { recordStockMovement } from "@/lib/actions/stock";
import { MOVEMENT_KINDS, computeMovement } from "@/lib/stock";
import { SubmitButton } from "@/components/ui/SubmitButton";

// Formulário de movimentação de estoque (§14.11). O ponto sensível: para
// Entrada/Saída a quantidade é a MAGNITUDE (quanto entra ou sai); para Ajuste é
// o NOVO saldo contado (absoluto). Antes, o campo dizia só "Qtd." para os três,
// então quem escolhia "Ajuste" para somar 5 unidades acabava zerando o saldo
// para 5 sem perceber. Agora o rótulo e a dica mudam com o tipo e o saldo
// resultante é mostrado (em âmbar quando fica negativo) antes de confirmar.
export default function StockMovementForm({
  itemId,
  currentQty,
  unit,
}: {
  itemId: string;
  currentQty: number;
  unit: string | null;
}) {
  const [kind, setKind] = useState<string>("in");
  const [amountRaw, setAmountRaw] = useState<string>("");

  const def = MOVEMENT_KINDS.find((m) => m.value === kind);
  const isAdjust = kind === "adjustment";
  const amount = amountRaw.trim() === "" ? null : Math.trunc(Number(amountRaw));
  const amountValid = amount != null && Number.isFinite(amount) && amount >= 0 && (isAdjust || amount > 0);

  const u = unit ? ` ${unit}` : "";
  const preview = amountValid ? computeMovement(kind, currentQty, amount!) : null;

  return (
    <form action={recordStockMovement} data-stock-move className="mt-3 border-t border-black/5 pt-3">
      <input type="hidden" name="stockItemId" value={itemId} />
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs">
          Tipo
          <select
            name="kind"
            data-move-kind
            className="input input-xs ml-1 w-28"
            value={kind}
            onChange={(e) => setKind(e.target.value)}
          >
            {MOVEMENT_KINDS.map((m) => (
              <option key={m.value} value={m.value}>{m.label}</option>
            ))}
          </select>
        </label>
        <label className="text-xs" data-move-amount-label>
          {isAdjust ? "Novo saldo contado" : "Quantidade"}
          <input
            name="amount"
            type="number"
            // Espelha a regra do servidor: Entrada/Saída exigem quantidade > 0;
            // Ajuste aceita 0 (contagem zerada). Sempre obrigatório.
            required
            min={isAdjust ? "0" : "1"}
            value={amountRaw}
            onChange={(e) => setAmountRaw(e.target.value)}
            className="input input-xs ml-1 w-28"
            placeholder={isAdjust ? `contagem (saldo: ${currentQty})` : "quanto"}
          />
        </label>
        <input
          name="reason"
          // Ajuste de saldo exige motivo (spec 14.11): o servidor recusa sem ele,
          // então bloqueamos aqui também em vez de deixar o envio falhar.
          required={isAdjust}
          placeholder={isAdjust ? "Motivo (obrigatório)" : "Motivo (opcional)"}
          className="input input-xs w-48"
        />
        <SubmitButton className="btn btn-xs btn-outline" pendingLabel="Lançando...">Lançar</SubmitButton>
      </div>

      {def && (
        <p className="mt-2 text-[11px] text-faint" data-move-hint>
          {def.hint}
          {isAdjust && " Digite o saldo que você contou de fato, não a diferença."}
        </p>
      )}

      {preview && (
        <p
          data-move-preview
          className={`anim-field mt-1 text-[11px] ${preview.resulting < 0 ? "text-amber-700" : "text-muted"}`}
        >
          Saldo ficará{" "}
          <b className="tabular-nums">{preview.resulting}{u}</b>{" "}
          <span className="opacity-70">
            ({currentQty}{u} {preview.delta >= 0 ? "+" : "−"} {Math.abs(preview.delta)}
            {isAdjust ? ", ajuste" : ""})
          </span>
          {preview.resulting < 0 && " — vai ficar negativo, confira a contagem."}
        </p>
      )}
    </form>
  );
}
