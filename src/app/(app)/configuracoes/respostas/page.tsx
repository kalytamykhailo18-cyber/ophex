import Link from "next/link";
import PageHeader from "@/components/PageHeader";
import ToastForm from "@/components/ui/ToastForm";
import { SubmitButton } from "@/components/ui/SubmitButton";
import ConfirmSubmitButton from "@/components/ui/ConfirmSubmitButton";
import { requireUser, requireCap } from "@/lib/guard";
import { listReplies, groupByFolder } from "@/lib/quick-replies-server";
import { renderReply, canManageShared, canEditReply, PLACEHOLDERS, usedPlaceholders } from "@/lib/quick-replies";
import { createQuickReply, updateQuickReply, deleteQuickReply } from "@/lib/actions/quick-replies";

export const metadata = { title: "Respostas rápidas" };

// Contexto de exemplo para a pré-visualização (variáveis preenchidas).
const SAMPLE = { nome: "Maria Silva", clinica: "sua clínica", proximaConsulta: "amanhã às 14h" };
// Tokens que o envio sabe preencher; qualquer outro {{x}} some no envio.
const KNOWN_TOKENS = new Set(PLACEHOLDERS.map((p) => p.token));

type SP = { q?: string };

export default async function QuickRepliesPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireUser();
  await requireCap(user, "inbox.view");
  const sp = await searchParams;
  const q = (sp.q ?? "").trim();

  const all = await listReplies(user, { q });
  const shared = groupByFolder(all.filter((r) => r.scope === "shared"));
  const personal = groupByFolder(all.filter((r) => r.scope === "personal"));
  const manageShared = canManageShared(user.role);
  const searching = q.length > 0;

  const Reply = ({ r }: { r: (typeof all)[number] }) => {
    const editable = canEditReply(r, user);
    const unknownVars = usedPlaceholders(r.body).filter((t) => !KNOWN_TOKENS.has(t));
    return (
      <div data-shortcut={r.shortcut} className="card p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <span className="text-sm font-semibold">/{r.shortcut}</span>
            {r.title ? <span className="ml-2 text-xs text-faint">{r.title}</span> : null}
            <p className="mt-1 whitespace-pre-wrap text-sm text-muted">{r.body}</p>
            <p className="mt-1 text-xs text-faint">Prévia: {renderReply(r.body, SAMPLE)}</p>
            {unknownVars.length > 0 ? (
              <p className="mt-1 rounded bg-warn-50 px-2 py-1 text-[11px] text-warn" data-unknown-vars={unknownVars.join(",")}>
                {unknownVars.length === 1 ? "Variável não reconhecida" : "Variáveis não reconhecidas"}: {unknownVars.map((t) => `{{${t}}}`).join(", ")}. Some(m) no envio — confira a grafia.
              </p>
            ) : null}
            {r.attachmentLabel ? <p className="mt-1 text-xs text-brand">Anexo: {r.attachmentLabel}</p> : null}
          </div>
        </div>
        {editable ? (
          <details className="mt-2">
            <summary className="link w-fit cursor-pointer text-xs">Editar</summary>
            <ToastForm action={updateQuickReply} className="anim-field mt-2 grid gap-2 border-t border-line pt-2 text-xs sm:grid-cols-2">
              <input type="hidden" name="id" value={r.id} />
              <label>Atalho<input name="shortcut" defaultValue={r.shortcut} className="input input-xs w-full" /></label>
              <label>Pasta<input name="folder" defaultValue={r.folder ?? ""} className="input input-xs w-full" /></label>
              <label className="sm:col-span-2">Título<input name="title" defaultValue={r.title ?? ""} className="input input-xs w-full" /></label>
              <label className="sm:col-span-2">Texto<textarea name="body" defaultValue={r.body} rows={3} className="input input-xs w-full" /></label>
              <label>Rótulo do anexo<input name="attachmentLabel" defaultValue={r.attachmentLabel ?? ""} className="input input-xs w-full" /></label>
              <label>Link do anexo<input name="attachmentUrl" defaultValue={r.attachmentUrl ?? ""} className="input input-xs w-full" /></label>
              <div className="flex gap-2 sm:col-span-2">
                <SubmitButton className="btn btn-xs btn-primary" pendingLabel="Salvando...">Salvar</SubmitButton>
              </div>
            </ToastForm>
            <div className="mt-1">
              <ConfirmSubmitButton
                action={deleteQuickReply}
                fields={{ id: r.id }}
                triggerLabel="Excluir"
                triggerClassName="btn btn-xs btn-danger-ghost"
                title="Excluir esta resposta rápida?"
                description={<>A resposta <strong>/{r.shortcut}</strong> será removida para quem a usa. Esta ação não pode ser desfeita.</>}
                confirmLabel="Excluir resposta"
                successMessage="Resposta rápida excluída."
              />
            </div>
          </details>
        ) : (
          <p className="mt-2 text-[11px] text-faint">Compartilhada — gerida pelos administradores.</p>
        )}
      </div>
    );
  };

  const CreateForm = ({ scope }: { scope: "shared" | "personal" }) => (
    <ToastForm action={createQuickReply} className="card space-y-2 p-3">
      <input type="hidden" name="scope" value={scope} />
      <p className="text-xs font-medium text-faint">Nova resposta {scope === "shared" ? "compartilhada" : "pessoal"}</p>
      <div className="grid grid-cols-2 gap-2">
        <label className="text-xs">Atalho<input name="shortcut" required placeholder="ola" className="input input-sm w-full" /></label>
        <label className="text-xs">Pasta<input name="folder" placeholder="Geral" className="input input-sm w-full" /></label>
      </div>
      <label className="block text-xs">Título<input name="title" className="input input-sm w-full" /></label>
      <label className="block text-xs">Texto<textarea name="body" required rows={3} placeholder="Olá {{primeiro_nome}}, tudo bem?" className="input input-sm w-full" /></label>
      <div className="grid grid-cols-2 gap-2">
        <label className="text-xs">Rótulo do anexo<input name="attachmentLabel" className="input input-sm w-full" /></label>
        <label className="text-xs">Link do anexo<input name="attachmentUrl" className="input input-sm w-full" /></label>
      </div>
      <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Adicionando...">Adicionar</SubmitButton>
    </ToastForm>
  );

  return (
    <div className="stagger mx-auto max-w-4xl">
      <PageHeader backHref="/configuracoes" backLabel="Administração" title="Respostas rápidas" subtitle="Mensagens prontas para o inbox, com variáveis e atalhos. As compartilhadas são da clínica; as pessoais só suas.">
        <Link href="/mensagens" className="btn btn-sm btn-ghost">Ir para o inbox</Link>
      </PageHeader>

      <form className="mb-2" action="/configuracoes/respostas" method="get">
        <input name="q" defaultValue={q} placeholder="Buscar por atalho ou texto" className="input input-sm max-w-xs" aria-label="Buscar respostas" />
      </form>

      {searching ? (
        <p className="mb-4 flex flex-wrap items-center gap-2 text-xs text-muted" data-search-result>
          {all.length === 0 ? (
            <span data-no-results>Nenhuma resposta corresponde a <strong>&ldquo;{q}&rdquo;</strong>. Você pode ter respostas que não batem com a busca.</span>
          ) : (
            <span>{all.length} {all.length === 1 ? "resposta encontrada" : "respostas encontradas"} para <strong>&ldquo;{q}&rdquo;</strong>.</span>
          )}
          <Link href="/configuracoes/respostas" className="link font-medium" data-clear-search>Limpar busca</Link>
        </p>
      ) : null}

      <div className="mb-4 rounded-lg bg-surface-2 p-3 text-xs text-muted">
        Variáveis disponíveis: {PLACEHOLDERS.map((p) => `{{${p.token}}}`).join(", ")}. Elas são preenchidas no envio; sem valor, caem num texto neutro.
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="space-y-3" aria-labelledby="resp-compart-h">
          <h2 id="resp-compart-h" className="text-sm font-semibold">Compartilhadas</h2>
          {manageShared ? <CreateForm scope="shared" /> : <p className="text-xs text-faint">Só administradores e gerentes criam respostas compartilhadas.</p>}
          {shared.length === 0 ? <p className="text-sm text-faint" data-shared-empty>{searching ? "Nenhuma resposta compartilhada corresponde à busca." : "Nenhuma resposta compartilhada."}</p> : shared.map((g) => (
            <div key={g.folder}>
              <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-faint">{g.folder}</h3>
              <div className="space-y-2">{g.items.map((r) => <Reply key={r.id} r={r} />)}</div>
            </div>
          ))}
        </section>

        <section className="space-y-3" aria-labelledby="resp-minhas-h">
          <h2 id="resp-minhas-h" className="text-sm font-semibold">Minhas respostas</h2>
          <CreateForm scope="personal" />
          {personal.length === 0 ? <p className="text-sm text-faint" data-personal-empty>{searching ? "Nenhuma resposta pessoal corresponde à busca." : "Você ainda não tem respostas pessoais."}</p> : personal.map((g) => (
            <div key={g.folder}>
              <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-faint">{g.folder}</h3>
              <div className="space-y-2">{g.items.map((r) => <Reply key={r.id} r={r} />)}</div>
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}
