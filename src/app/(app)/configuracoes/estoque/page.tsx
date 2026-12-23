import Link from "next/link";
import { redirect } from "next/navigation";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { clinics } from "@/db/schema";
import { requireUser, tenantFilter } from "@/lib/guard";
import { listStockItems, listStockMovements } from "@/lib/stock-server";
import { createStockItem, updateStockItem, recordStockMovement } from "@/lib/actions/stock";
import { MOVEMENT_KINDS, movementKindLabel, isLowStock, deltaLabel, canManageStock } from "@/lib/stock";
import PageHeader from "@/components/PageHeader";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { IconGrid } from "@/components/icons";
import FilterLink from "@/components/relatorios/FilterLink";

export const metadata = { title: "Estoque e materiais" };

const ERRORS: Record<string, string> = {
  item: "Informe um nome para o item.",
  amount: "Informe uma quantidade válida.",
  reason: "Um ajuste de saldo exige um motivo.",
  negative: "A movimentação deixou o saldo negativo. Revise a contagem.",
};
const fmtDateTime = (d: Date | string) => new Date(d).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });

type SP = { clinic?: string; err?: string };

export default async function StockPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireUser();
  if (!canManageStock(user.role)) redirect("/sem-permissao");
  const sp = await searchParams;

  const clinicList = await db.select({ id: clinics.id, name: clinics.name }).from(clinics).where(and(eq(clinics.companyId, user.companyId), tenantFilter(user, clinics.companyId, clinics.id))).orderBy(asc(clinics.name));
  const selectedId = user.clinicId ?? (sp.clinic && clinicList.some((c) => c.id === sp.clinic) ? sp.clinic : clinicList[0]?.id);
  if (!selectedId) {
    return (
      <div><PageHeader Icon={IconGrid} iconColor="#ea580c" title="Estoque e materiais" subtitle="Materiais da clínica e seu consumo." /><div className="card p-6 text-sm opacity-70">Nenhuma clínica no seu acesso.</div></div>
    );
  }

  const items = await listStockItems(user, selectedId);
  const movements = await listStockMovements(user, selectedId);
  const low = items.filter((i) => i.active && isLowStock(i));

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader Icon={IconGrid} iconColor="#ea580c" title="Estoque e materiais" subtitle="Controle os materiais da clínica, registre entradas e saídas e acompanhe o consumo dos procedimentos.">
        <div className="flex items-center gap-2">
          <a href={`/configuracoes/estoque/export?clinic=${selectedId}`} className="btn btn-sm btn-outline">Exportar CSV</a>
          <Link href="/configuracoes" className="btn btn-sm btn-ghost">Administração</Link>
        </div>
      </PageHeader>

      {!user.clinicId && clinicList.length > 1 && (
        <div className="mb-4 flex flex-wrap items-center gap-2 text-xs">
          <span className="opacity-50">Clínica:</span>
          {clinicList.map((c) => (
            <FilterLink key={c.id} href={`/configuracoes/estoque?clinic=${c.id}`} active={selectedId === c.id}>{c.name}</FilterLink>
          ))}
        </div>
      )}

      {sp.err && <div className={`mb-4 rounded-lg p-3 text-sm ${sp.err === "negative" ? "bg-amber-50 text-amber-900" : "bg-red-50 text-red-800"}`}>{ERRORS[sp.err] ?? "Não foi possível salvar."}</div>}

      {low.length > 0 && (
        <div className="mb-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          <strong>Estoque baixo:</strong> {low.map((i) => `${i.name} (${i.quantity}${i.unit ? " " + i.unit : ""})`).join(", ")}. Reponha ou revise o nível mínimo.
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-[1fr_320px]">
        {/* Itens */}
        <div className="space-y-3">
          <h2 className="text-sm font-semibold">Itens</h2>
          {items.length === 0 ? (
            <p className="text-sm opacity-60">Nenhum item ainda. Adicione ao lado.</p>
          ) : (
            items.map((i) => (
              <div key={i.id} className={`card p-4 ${!i.active ? "opacity-60" : ""}`}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold">{i.name} {isLowStock(i) && i.active && <span className="badge badge-warn ml-1">baixo</span>}{!i.active && <span className="badge badge-muted ml-1">inativo</span>}</p>
                    <p className="mt-0.5 text-xs opacity-60">Saldo <span className="font-semibold tabular-nums">{i.quantity}</span>{i.unit ? ` ${i.unit}` : ""} · mínimo {i.lowStockThreshold}{i.supplier ? ` · ${i.supplier}` : ""}{i.linkedProcedures > 0 ? ` · usado em ${i.linkedProcedures} procedimento(s)` : ""}</p>
                  </div>
                </div>
                {/* Movimentar */}
                <form action={recordStockMovement} className="mt-3 flex flex-wrap items-end gap-2 border-t border-black/5 pt-3">
                  <input type="hidden" name="stockItemId" value={i.id} />
                  <label className="text-xs">Tipo
                    <select name="kind" className="input input-xs ml-1 w-28" defaultValue="in">{MOVEMENT_KINDS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}</select>
                  </label>
                  <label className="text-xs">Qtd.<input name="amount" type="number" min="0" className="input input-xs ml-1 w-20" /></label>
                  <input name="reason" placeholder="Motivo (obrigatório no ajuste)" className="input input-xs w-48" />
                  <SubmitButton className="btn btn-xs btn-outline" pendingLabel="Lançando...">Lançar</SubmitButton>
                </form>
                {/* Editar */}
                <details className="mt-2">
                  <summary className="cursor-pointer text-xs text-brand">Editar item</summary>
                  <form action={updateStockItem} className="mt-2 grid grid-cols-2 gap-2 border-t border-black/5 pt-2 text-xs">
                    <input type="hidden" name="id" value={i.id} />
                    <label>Nome<input name="name" defaultValue={i.name} className="input input-xs w-full" /></label>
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
          <p className="text-xs font-medium opacity-60">Novo item</p>
          <label className="block text-sm"><span className="mb-1 block text-xs font-medium opacity-60">Nome</span><input name="name" required className="input input-sm w-full" placeholder="Ex.: Agulha 22G" /></label>
          <div className="grid grid-cols-2 gap-2">
            <label className="block text-sm"><span className="mb-1 block text-xs font-medium opacity-60">Unidade</span><input name="unit" className="input input-sm w-full" placeholder="unid., ampola" /></label>
            <label className="block text-sm"><span className="mb-1 block text-xs font-medium opacity-60">Saldo inicial</span><input name="initialQuantity" type="number" min="0" defaultValue={0} className="input input-sm w-full" /></label>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <label className="block text-sm"><span className="mb-1 block text-xs font-medium opacity-60">Nível mínimo</span><input name="lowStockThreshold" type="number" min="0" defaultValue={0} className="input input-sm w-full" /></label>
            <label className="block text-sm"><span className="mb-1 block text-xs font-medium opacity-60">Fornecedor</span><input name="supplier" className="input input-sm w-full" /></label>
          </div>
          <SubmitButton className="btn btn-sm btn-primary w-full" pendingLabel="Adicionando...">Adicionar item</SubmitButton>
          <p className="text-[11px] opacity-50">O consumo lançado nos procedimentos baixa o estoque automaticamente e aparece no histórico.</p>
        </form>
      </div>

      {/* Histórico */}
      <section className="mt-8" aria-labelledby="estoque-mov-h">
        <h2 id="estoque-mov-h" className="mb-2 text-sm font-semibold">Movimentações recentes</h2>
        {movements.length === 0 ? (
          <p className="text-sm opacity-60">Sem movimentações ainda.</p>
        ) : (
          <div className="card overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs opacity-60"><th className="p-3 font-medium">Item</th><th className="p-3 font-medium">Tipo</th><th className="p-3 text-right font-medium">Qtd.</th><th className="p-3 text-right font-medium">Saldo</th><th className="p-3 font-medium">Motivo</th><th className="p-3 font-medium">Por</th><th className="p-3 font-medium">Quando</th></tr></thead>
              <tbody>
                {movements.map((m) => (
                  <tr key={m.id} className="border-t border-black/5">
                    <td className="p-3">{m.itemName}</td>
                    <td className="p-3">{m.kind === "consumption" ? "Consumo" : movementKindLabel(m.kind)}</td>
                    <td className={`p-3 text-right tabular-nums ${m.delta < 0 ? "text-red-700" : "text-green-700"}`}>{deltaLabel(m.delta)}</td>
                    <td className={`p-3 text-right tabular-nums ${m.resultingLevel !== null && m.resultingLevel < 0 ? "text-red-700 font-semibold" : "opacity-70"}`}>{m.resultingLevel ?? "—"}</td>
                    <td className="p-3 text-xs opacity-60">{m.reason ?? "—"}</td>
                    <td className="p-3 text-xs opacity-60">{m.actorName}</td>
                    <td className="p-3 text-xs opacity-60">{fmtDateTime(m.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
