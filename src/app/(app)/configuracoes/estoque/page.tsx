import Link from "next/link";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { clinics } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { listStockItems, listStockMovements } from "@/lib/stock-server";
import { createStockItem, updateStockItem } from "@/lib/actions/stock";
import { movementKindLabel, isLowStock, deltaLabel, STOCK_CAP } from "@/lib/stock";
import PageHeader from "@/components/PageHeader";
import { SubmitButton } from "@/components/ui/SubmitButton";
import StockMovementForm from "@/components/configuracoes/StockMovementForm";
import { IconGrid } from "@/components/icons";
import FilterLink from "@/components/relatorios/FilterLink";

export const metadata = { title: "Estoque e materiais" };

const ERRORS: Record<string, string> = {
  item: "Informe um nome para o item.",
  amount: "Informe uma quantidade válida.",
  reason: "Um ajuste de saldo exige um motivo.",
  mov: "Tipo de movimentação inválido. Escolha entrada, saída ou ajuste.",
  negative: "A movimentação deixou o saldo negativo. Revise a contagem.",
};
const fmtDateTime = (d: Date | string) => new Date(d).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" });

type SP = { clinic?: string; err?: string; item?: string };

export default async function StockPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireUser();
  await requireCap(user, STOCK_CAP);
  const sp = await searchParams;

  const clinicList = await db.select({ id: clinics.id, name: clinics.name }).from(clinics).where(and(eq(clinics.companyId, user.companyId), tenantFilter(user, clinics.companyId, clinics.id))).orderBy(asc(clinics.name));
  const selectedId = user.clinicId ?? (sp.clinic && clinicList.some((c) => c.id === sp.clinic) ? sp.clinic : clinicList[0]?.id);
  if (!selectedId) {
    return (
      <div><PageHeader Icon={IconGrid} iconColor="#ea580c" title="Estoque e materiais" subtitle="Materiais da clínica e seu consumo." /><div className="card p-6 text-sm text-muted">Nenhuma clínica no seu acesso.</div></div>
    );
  }

  const items = await listStockItems(user, selectedId);
  const selectedItem = sp.item ? items.find((i) => i.id === sp.item) ?? null : null;
  const movements = await listStockMovements(user, selectedId, 40, selectedItem?.id);
  const low = items.filter((i) => i.active && isLowStock(i));
  const histHref = (itemId?: string) => `/configuracoes/estoque?clinic=${selectedId}${itemId ? `&item=${itemId}` : ""}#estoque-mov-h`;

  return (
    <div className="stagger mx-auto max-w-5xl">
      <PageHeader Icon={IconGrid} iconColor="#ea580c" title="Estoque e materiais" subtitle="Controle os materiais da clínica, registre entradas e saídas e acompanhe o consumo dos procedimentos.">
        <div className="flex items-center gap-2">
          <a href={`/configuracoes/estoque/export?clinic=${selectedId}`} className="btn btn-sm btn-outline">Exportar CSV</a>
          <Link href="/configuracoes" className="btn btn-sm btn-outline">Administração</Link>
        </div>
      </PageHeader>

      {!user.clinicId && clinicList.length > 1 && (
        <div className="mb-4 flex flex-wrap items-center gap-2 text-xs">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-faint">Clínica:</span>
          {clinicList.map((c) => (
            <FilterLink key={c.id} href={`/configuracoes/estoque?clinic=${c.id}`} active={selectedId === c.id}>{c.name}</FilterLink>
          ))}
        </div>
      )}

      {sp.err && <div className={`anim-field mb-4 rounded-lg p-3 text-sm ${sp.err === "negative" ? "bg-warn-50 text-warn" : "bg-danger-50 text-danger"}`}>{ERRORS[sp.err] ?? "Não foi possível salvar."}</div>}

      {low.length > 0 && (
        <div className="anim-field mb-4 rounded-lg bg-warn-50 p-3 text-sm text-warn">
          <strong>Estoque baixo:</strong> {low.map((i) => `${i.name} (${i.quantity}${i.unit ? " " + i.unit : ""})`).join(", ")}. Reponha ou revise o nível mínimo.
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-[1fr_320px]">
        {/* Itens */}
        <div className="stagger-cards space-y-3">
          <h2 className="text-sm font-semibold">Itens</h2>
          {items.length === 0 ? (
            <p className="text-sm text-muted">Nenhum item ainda. Adicione ao lado.</p>
          ) : (
            items.map((i) => (
              <div key={i.id} className={`card p-4 ${!i.active ? "opacity-60" : ""}`}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold">{i.name} {isLowStock(i) && i.active && <span className="badge badge-warn ml-1">baixo</span>}{!i.active && <span className="badge badge-muted ml-1">inativo</span>}</p>
                    <p className="mt-0.5 text-xs text-faint">Saldo <span className="font-semibold tabular-nums">{i.quantity}</span>{i.unit ? ` ${i.unit}` : ""} · mínimo {i.lowStockThreshold}{i.supplier ? ` · ${i.supplier}` : ""}{i.linkedProcedures > 0 ? ` · usado em ${i.linkedProcedures} procedimento(s)` : ""}</p>
                  </div>
                  <Link href={histHref(i.id)} data-item-history={i.id} className={`link shrink-0 text-xs ${selectedItem?.id === i.id ? "font-semibold decoration-brand" : ""}`}>Histórico</Link>
                </div>
                {/* Movimentar */}
                <StockMovementForm itemId={i.id} currentQty={i.quantity} unit={i.unit} />
                {/* Editar */}
                <details className="mt-2">
                  <summary className="link w-fit cursor-pointer text-xs">Editar item</summary>
                  <form action={updateStockItem} className="anim-field mt-2 grid grid-cols-2 gap-2 border-t border-line pt-2 text-xs">
                    <input type="hidden" name="id" value={i.id} />
                    <label>Nome<input name="name" defaultValue={i.name} required className="input input-xs w-full" /></label>
                    <label>Unidade<input name="unit" defaultValue={i.unit ?? ""} className="input input-xs w-full" /></label>
                    <label>Nível mínimo<input name="lowStockThreshold" type="number" min="0" defaultValue={i.lowStockThreshold} className="input input-xs w-full" /></label>
                    <label>Fornecedor<input name="supplier" defaultValue={i.supplier ?? ""} className="input input-xs w-full" /></label>
                    <label className="col-span-2 flex items-center gap-1.5"><input type="checkbox" name="active" defaultChecked={i.active} /> Ativo</label>
                    <SubmitButton className="btn btn-xs btn-primary col-span-2 justify-self-start" pendingLabel="Salvando...">Salvar item</SubmitButton>
                  </form>
                </details>
              </div>
            ))
          )}
        </div>

        {/* Novo item */}
        <form action={createStockItem} className="card h-fit space-y-3 p-4">
          <input type="hidden" name="clinicId" value={selectedId} />
          <p className="text-xs font-medium text-faint">Novo item</p>
          <label className="block text-sm"><span className="mb-1 block text-xs font-medium text-faint">Nome</span><input name="name" required className="input input-sm w-full" placeholder="Ex.: Agulha 22G" /></label>
          <div className="grid grid-cols-2 gap-2">
            <label className="block text-sm"><span className="mb-1 block text-xs font-medium text-faint">Unidade</span><input name="unit" className="input input-sm w-full" placeholder="unid., ampola" /></label>
            <label className="block text-sm"><span className="mb-1 block text-xs font-medium text-faint">Saldo inicial</span><input name="initialQuantity" type="number" min="0" defaultValue={0} className="input input-sm w-full" /></label>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <label className="block text-sm"><span className="mb-1 block text-xs font-medium text-faint">Nível mínimo</span><input name="lowStockThreshold" type="number" min="0" defaultValue={0} className="input input-sm w-full" /></label>
            <label className="block text-sm"><span className="mb-1 block text-xs font-medium text-faint">Fornecedor</span><input name="supplier" className="input input-sm w-full" /></label>
          </div>
          <SubmitButton className="btn btn-sm btn-primary w-full" pendingLabel="Adicionando...">Adicionar item</SubmitButton>
          <p className="text-[11px] text-faint">O consumo lançado nos procedimentos baixa o estoque automaticamente e aparece no histórico.</p>
        </form>
      </div>

      {/* Histórico */}
      <section className="mt-8" aria-labelledby="estoque-mov-h">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 id="estoque-mov-h" className="scroll-mt-24 text-sm font-semibold">
            {selectedItem ? <>Movimentações · <span data-history-item>{selectedItem.name}</span></> : "Movimentações recentes"}
          </h2>
          {selectedItem && (
            <Link href={histHref()} data-history-all className="link text-xs">Ver todas as movimentações</Link>
          )}
        </div>
        {movements.length === 0 ? (
          <p className="text-sm text-muted" data-history-empty>{selectedItem ? `Nenhuma movimentação registrada para ${selectedItem.name} ainda.` : "Sem movimentações ainda."}</p>
        ) : (
          <>
          {/* Mobile: cartões (evita tabela de 7 colunas rolando no celular) */}
          <ul className="space-y-2 md:hidden" data-history-cards>
            {movements.map((m) => (
              <li key={m.id} className="card p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-ink">{m.itemName}</p>
                    <p className="mt-0.5 text-xs text-faint">{m.kind === "consumption" ? "Consumo" : movementKindLabel(m.kind)}</p>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className={`text-sm font-semibold tabular-nums ${m.delta < 0 ? "text-danger" : "text-success"}`}>{deltaLabel(m.delta)}</p>
                    <p className={`text-[11px] tabular-nums ${m.resultingLevel !== null && m.resultingLevel < 0 ? "font-semibold text-danger" : "text-faint"}`}>saldo {m.resultingLevel ?? "—"}</p>
                  </div>
                </div>
                {m.reason ? <p className="mt-1 text-xs text-muted">{m.reason}</p> : null}
                <p className="mt-1 text-[11px] text-faint">{m.actorName} · {fmtDateTime(m.createdAt)}</p>
              </li>
            ))}
          </ul>
          <div className="card hidden overflow-x-auto md:block">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-faint"><th className="p-3 font-medium">Item</th><th className="p-3 font-medium">Tipo</th><th className="p-3 text-right font-medium">Qtd.</th><th className="p-3 text-right font-medium">Saldo</th><th className="p-3 font-medium">Motivo</th><th className="p-3 font-medium">Por</th><th className="p-3 font-medium">Quando</th></tr></thead>
              <tbody>
                {movements.map((m) => (
                  <tr key={m.id} className="border-t border-line">
                    <td className="p-3">{m.itemName}</td>
                    <td className="p-3">{m.kind === "consumption" ? "Consumo" : movementKindLabel(m.kind)}</td>
                    <td className={`p-3 text-right font-medium tabular-nums ${m.delta < 0 ? "text-danger" : "text-success"}`}>{deltaLabel(m.delta)}</td>
                    <td className={`p-3 text-right tabular-nums ${m.resultingLevel !== null && m.resultingLevel < 0 ? "font-semibold text-danger" : "text-muted"}`}>{m.resultingLevel ?? "—"}</td>
                    <td className="p-3 text-xs text-faint">{m.reason ?? "—"}</td>
                    <td className="p-3 text-xs text-faint">{m.actorName}</td>
                    <td className="p-3 text-xs text-faint">{fmtDateTime(m.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {movements.length === 40 ? (
            <p className="mt-3 text-center text-xs text-faint" data-stock-mov-capped>Mostrando as 40 movimentações mais recentes. Exporte o CSV para ver o histórico completo.</p>
          ) : null}
          </>
        )}
      </section>
    </div>
  );
}
