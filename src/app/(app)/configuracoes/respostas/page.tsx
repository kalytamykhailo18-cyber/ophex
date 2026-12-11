import Link from "next/link";
import PageHeader from "@/components/PageHeader";
import { requireUser, requireCap } from "@/lib/guard";
import { listReplies, groupByFolder } from "@/lib/quick-replies-server";
import { renderReply, canManageShared, canEditReply, PLACEHOLDERS } from "@/lib/quick-replies";
import { createQuickReply, updateQuickReply, deleteQuickReply } from "@/lib/actions/quick-replies";

export const metadata = { title: "Respostas rápidas" };

const ERRORS: Record<string, string> = {
  required: "Informe o atalho e o texto da resposta.",
  collision: "Já existe uma resposta com esse atalho neste escopo. Escolha outro.",
};
// Contexto de exemplo para a pré-visualização (variáveis preenchidas).
const SAMPLE = { nome: "Maria Silva", clinica: "sua clínica", proximaConsulta: "amanhã às 14h" };

type SP = { scope?: string; q?: string; err?: string };

export default async function QuickRepliesPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireUser();
  await requireCap(user, "inbox.view");
  const sp = await searchParams;
  const q = (sp.q ?? "").trim();

  const all = await listReplies(user, { q });
  const shared = groupByFolder(all.filter((r) => r.scope === "shared"));
  const personal = groupByFolder(all.filter((r) => r.scope === "personal"));
  const manageShared = canManageShared(user.role);

  const Reply = ({ r }: { r: (typeof all)[number] }) => {
    const editable = canEditReply(r, user);
    return (
      <div data-shortcut={r.shortcut} className="card p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <span className="text-sm font-semibold">/{r.shortcut}</span>
            {r.title ? <span className="ml-2 text-xs opacity-60">{r.title}</span> : null}
            <p className="mt-1 whitespace-pre-wrap text-sm text-muted">{r.body}</p>
            <p className="mt-1 text-xs text-faint">Prévia: {renderReply(r.body, SAMPLE)}</p>
            {r.attachmentLabel ? <p className="mt-1 text-xs text-brand">Anexo: {r.attachmentLabel}</p> : null}
          </div>
        </div>
        {editable ? (
          <details className="mt-2">
            <summary className="cursor-pointer text-xs text-brand">Editar</summary>
            <form action={updateQuickReply} className="mt-2 grid gap-2 border-t border-black/5 pt-2 text-xs sm:grid-cols-2">
              <input type="hidden" name="id" value={r.id} />
              <label>Atalho<input name="shortcut" defaultValue={r.shortcut} className="input input-xs w-full" /></label>
              <label>Pasta<input name="folder" defaultValue={r.folder ?? ""} className="input input-xs w-full" /></label>
              <label className="sm:col-span-2">Título<input name="title" defaultValue={r.title ?? ""} className="input input-xs w-full" /></label>
              <label className="sm:col-span-2">Texto<textarea name="body" defaultValue={r.body} rows={3} className="input input-xs w-full" /></label>
              <label>Rótulo do anexo<input name="attachmentLabel" defaultValue={r.attachmentLabel ?? ""} className="input input-xs w-full" /></label>
              <label>Link do anexo<input name="attachmentUrl" defaultValue={r.attachmentUrl ?? ""} className="input input-xs w-full" /></label>
              <div className="flex gap-2 sm:col-span-2">
                <button type="submit" className="btn btn-xs btn-primary">Salvar</button>
              </div>
            </form>
            <form action={deleteQuickReply} className="mt-1">
              <input type="hidden" name="id" value={r.id} />
              <button type="submit" className="btn btn-xs btn-danger-ghost">Excluir</button>
            </form>
          </details>
        ) : (
          <p className="mt-2 text-[11px] text-faint">Compartilhada — gerida pelos administradores.</p>
        )}
      </div>
    );
  };

  const CreateForm = ({ scope }: { scope: "shared" | "personal" }) => (
    <form action={createQuickReply} className="card space-y-2 p-3">
      <input type="hidden" name="scope" value={scope} />
      <p className="text-xs font-medium opacity-60">Nova resposta {scope === "shared" ? "compartilhada" : "pessoal"}</p>
      <div className="grid grid-cols-2 gap-2">
        <label className="text-xs">Atalho<input name="shortcut" placeholder="ola" className="input input-sm w-full" /></label>
        <label className="text-xs">Pasta<input name="folder" placeholder="Geral" className="input input-sm w-full" /></label>
      </div>
      <label className="block text-xs">Título<input name="title" className="input input-sm w-full" /></label>
      <label className="block text-xs">Texto<textarea name="body" rows={3} placeholder="Olá {{primeiro_nome}}, tudo bem?" className="input input-sm w-full" /></label>
      <div className="grid grid-cols-2 gap-2">
        <label className="text-xs">Rótulo do anexo<input name="attachmentLabel" className="input input-sm w-full" /></label>
        <label className="text-xs">Link do anexo<input name="attachmentUrl" className="input input-sm w-full" /></label>
      </div>
      <button type="submit" className="btn btn-sm btn-primary">Adicionar</button>
    </form>
  );

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Respostas rápidas" subtitle="Mensagens prontas para o inbox, com variáveis e atalhos. As compartilhadas são da clínica; as pessoais só suas.">
        <Link href="/mensagens" className="btn btn-sm btn-ghost">Ir para o inbox</Link>
      </PageHeader>

      {sp.err && <div className="mb-4 rounded-lg bg-red-50 p-3 text-sm text-red-800">{ERRORS[sp.err] ?? "Não foi possível salvar."}</div>}

      <form className="mb-4" action="/configuracoes/respostas" method="get">
        <input name="q" defaultValue={q} placeholder="Buscar por atalho ou texto" className="input input-sm max-w-xs" aria-label="Buscar respostas" />
      </form>

      <div className="mb-4 rounded-lg bg-surface-2 p-3 text-xs text-muted">
        Variáveis disponíveis: {PLACEHOLDERS.map((p) => `{{${p.token}}}`).join(", ")}. Elas são preenchidas no envio; sem valor, caem num texto neutro.
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="space-y-3">
          <h2 className="text-sm font-semibold">Compartilhadas</h2>
          {manageShared ? <CreateForm scope="shared" /> : <p className="text-xs text-faint">Só administradores e gerentes criam respostas compartilhadas.</p>}
          {shared.length === 0 ? <p className="text-sm opacity-60">Nenhuma resposta compartilhada.</p> : shared.map((g) => (
            <div key={g.folder}>
              <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide opacity-50">{g.folder}</h3>
              <div className="space-y-2">{g.items.map((r) => <Reply key={r.id} r={r} />)}</div>
            </div>
          ))}
        </section>

        <section className="space-y-3">
          <h2 className="text-sm font-semibold">Minhas respostas</h2>
          <CreateForm scope="personal" />
          {personal.length === 0 ? <p className="text-sm opacity-60">Você ainda não tem respostas pessoais.</p> : personal.map((g) => (
            <div key={g.folder}>
              <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide opacity-50">{g.folder}</h3>
              <div className="space-y-2">{g.items.map((r) => <Reply key={r.id} r={r} />)}</div>
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}
