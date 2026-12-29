import Link from "next/link";
import PageHeader from "@/components/PageHeader";
import { requireUser, requireCap } from "@/lib/guard";
import { listPipelines, getDefaultPipeline, listStages, stageCounts } from "@/lib/pipelines-server";
import { STAGE_PALETTE, STAGE_KINDS, stageKindLabel, colorDot, colorBadge } from "@/lib/pipelines";
import {
  createPipeline, renamePipeline, archivePipeline,
  createStage, updateStage, moveStage, unarchiveStage,
} from "@/lib/actions/pipelines";
import { SubmitButton } from "@/components/ui/SubmitButton";
import ConfirmFormButton from "@/components/ui/ConfirmFormButton";
import StageArchiveForm from "@/components/configuracoes/StageArchiveForm";

export const metadata = { title: "Funis e etapas" };

const ERRORS: Record<string, string> = {
  name: "Informe um nome para o funil.",
  stagelabel: "Informe um nome para a etapa.",
  laststage: "Um funil precisa de ao menos uma etapa ativa.",
  reassign: "Escolha para qual etapa mover os contatos antes de arquivar.",
  defaultpipe: "O funil padrão não pode ser arquivado.",
};

type SP = { p?: string; err?: string };

export default async function PipelinesPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireUser();
  await requireCap(user, "settings.view");
  const sp = await searchParams;

  const allPipes = await listPipelines(user, { includeArchived: true });
  const pipes = allPipes.filter((p) => !p.archivedAt);
  const archivedPipes = allPipes.filter((p) => p.archivedAt);
  const def = await getDefaultPipeline(user);
  const selected = (sp.p && pipes.find((p) => p.id === sp.p)) || def || pipes[0] || null;

  const allStages = selected ? await listStages(user, selected.id) : [];
  const active = allStages.filter((s) => !s.archivedAt);
  const archived = allStages.filter((s) => s.archivedAt);
  const counts = selected ? await stageCounts(user, selected.id, selected.isDefault) : new Map<string, number>();
  // Contatos no funil inteiro (soma das etapas), para avisar antes de arquivá-lo.
  const pipelineContacts = [...counts.values()].reduce((a, b) => a + b, 0);

  return (
    <div className="stagger mx-auto max-w-4xl">
      <PageHeader backHref="/configuracoes" backLabel="Administração" title="Funis e etapas" subtitle="Modele o funil do CRM: crie etapas, defina cor e tipo (ganho/perda), reordene e escreva as regras de cada passo." />

      {sp.err && <div className="anim-field mb-4 rounded-lg bg-danger-50 p-3 text-sm text-danger">{ERRORS[sp.err] ?? "Não foi possível salvar."}</div>}

      {/* Seletor de funis + novo funil */}
      <div className="mb-5 flex flex-wrap items-center gap-2">
        {pipes.map((p) => (
          <Link key={p.id} href={`/configuracoes/funil?p=${p.id}`} aria-current={selected?.id === p.id ? "page" : undefined} className="chip">
            {p.name}{p.isDefault ? " · padrão" : ""}
          </Link>
        ))}
        <form action={createPipeline} className="flex items-center gap-1">
          <input name="name" required placeholder="Novo funil" className="input input-sm w-36" aria-label="Nome do novo funil" />
          <SubmitButton className="btn btn-xs btn-outline" pendingLabel="Criando...">Criar</SubmitButton>
        </form>
      </div>

      {/* Funis arquivados: recuperáveis (antes sumiam do seletor sem volta) */}
      {archivedPipes.length > 0 && (
        <div className="mb-5 rounded-lg border border-dashed border-line p-3" data-archived-pipes>
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-faint">Funis arquivados</h3>
          <div className="flex flex-wrap gap-2">
            {archivedPipes.map((p) => (
              <form key={p.id} action={archivePipeline} className="flex items-center gap-1 rounded-lg bg-surface-2 px-2 py-1" data-archived-pipe={p.id}>
                <input type="hidden" name="id" value={p.id} />
                <span className="text-sm text-muted">{p.name}</span>
                <SubmitButton className="btn btn-xs btn-outline" pendingLabel="Reativando..." data-pipeline-reactivate={p.id}>Reativar</SubmitButton>
              </form>
            ))}
          </div>
        </div>
      )}

      {!selected ? (
        <div className="card p-6 text-sm text-muted">Nenhum funil ainda. Crie o primeiro acima.</div>
      ) : (
        <>
          {/* Cabeçalho do funil: renomear / arquivar */}
          <div className="mb-5 flex flex-wrap items-end justify-between gap-3 border-b border-line pb-4">
            <form action={renamePipeline} className="flex items-end gap-2">
              <input type="hidden" name="id" value={selected.id} />
              <label className="text-xs">Nome do funil
                <input name="name" required defaultValue={selected.name} className="input input-sm ml-1 w-56" />
              </label>
              <SubmitButton className="btn btn-xs btn-outline" pendingLabel="Salvando...">Salvar</SubmitButton>
            </form>
            {!selected.isDefault && (
              <ConfirmFormButton
                action={archivePipeline}
                fields={{ id: selected.id }}
                triggerLabel="Arquivar funil"
                triggerClassName="btn btn-xs btn-danger-ghost"
                triggerProps={{ "data-pipeline-archive": selected.id }}
                title="Arquivar este funil?"
                description={
                  <>
                    O funil <strong>{selected.name}</strong> sai do CRM e dos relatórios.
                    {pipelineContacts > 0
                      ? ` ${pipelineContacts} contato(s) nas etapas dele deixam de aparecer no quadro até você reativá-lo.`
                      : " Nenhum contato está nas etapas dele agora."}
                    {" "}Você pode reativá-lo depois, em Funis arquivados.
                  </>
                }
                confirmLabel="Arquivar funil"
                cancelLabel="Voltar"
              />
            )}
          </div>

          {/* Etapas ativas */}
          <h2 className="mb-2 text-sm font-semibold">Etapas</h2>
          <div className="stagger-cards space-y-3">
            {active.map((s, i) => {
              const n = counts.get(s.key) ?? 0;
              return (
                <div key={s.id} data-stage-key={s.key} className="card p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <span className={`h-3 w-3 rounded-full ${colorDot(s.color)}`} />
                      <span className="text-sm font-semibold">{s.label}</span>
                      <span className={`badge ${colorBadge(s.color)}`}>{stageKindLabel(s.kind)}</span>
                      {s.isSystem && <span className="badge badge-muted">sistema</span>}
                      <span className="text-xs text-faint">{n} contato(s)</span>
                    </div>
                    <div className="flex items-center gap-1">
                      <form action={moveStage}><input type="hidden" name="id" value={s.id} /><input type="hidden" name="dir" value="up" /><SubmitButton disabled={i === 0} pendingLabel="" className="btn btn-xs btn-ghost disabled:opacity-30" aria-label="Subir">↑</SubmitButton></form>
                      <form action={moveStage}><input type="hidden" name="id" value={s.id} /><input type="hidden" name="dir" value="down" /><SubmitButton disabled={i === active.length - 1} pendingLabel="" className="btn btn-xs btn-ghost disabled:opacity-30" aria-label="Descer">↓</SubmitButton></form>
                    </div>
                  </div>

                  {/* Editar etapa */}
                  <form action={updateStage} className="mt-3 grid gap-2 border-t border-line pt-3 text-xs sm:grid-cols-2">
                    <input type="hidden" name="id" value={s.id} />
                    <label>Nome<input name="label" required defaultValue={s.label} className="input input-xs w-full" /></label>
                    <div className="grid grid-cols-2 gap-2">
                      <label>Cor
                        <select name="color" defaultValue={s.color} className="input input-xs w-full">
                          {STAGE_PALETTE.map((c) => <option key={c.name} value={c.name}>{c.label}</option>)}
                        </select>
                      </label>
                      <label>Tipo
                        <select name="kind" defaultValue={s.kind} className="input input-xs w-full">
                          {STAGE_KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
                        </select>
                      </label>
                    </div>
                    <label className="sm:col-span-2">Automação ao entrar (observação)<input name="automationNote" defaultValue={s.automationNote ?? ""} placeholder="Ex.: dispara mensagem de boas-vindas" className="input input-xs w-full" /></label>
                    <label>Regra de entrada<input name="entryRule" defaultValue={s.entryRule ?? ""} placeholder="Quando um contato entra aqui" className="input input-xs w-full" /></label>
                    <label>Regra de saída<input name="exitRule" defaultValue={s.exitRule ?? ""} placeholder="Para sair desta etapa" className="input input-xs w-full" /></label>
                    <div className="sm:col-span-2"><SubmitButton className="btn btn-xs btn-primary" pendingLabel="Salvando...">Salvar etapa</SubmitButton></div>
                  </form>

                  {/* Arquivar etapa com remanejamento (confirma quando há contatos) */}
                  {active.length > 1 && (
                    <StageArchiveForm
                      stageId={s.id}
                      stageLabel={s.label}
                      count={n}
                      targets={active.filter((x) => x.id !== s.id).map((x) => ({ key: x.key, label: x.label }))}
                    />
                  )}
                </div>
              );
            })}
          </div>

          {/* Nova etapa */}
          <form action={createStage} className="card mt-4 flex flex-wrap items-end gap-2 p-4">
            <input type="hidden" name="pipelineId" value={selected.id} />
            <label className="text-xs">Nova etapa<input name="label" required placeholder="Nome da etapa" className="input input-sm ml-1 w-44" /></label>
            <label className="text-xs">Cor
              <select name="color" className="input input-sm ml-1 w-32" defaultValue="sky">{STAGE_PALETTE.map((c) => <option key={c.name} value={c.name}>{c.label}</option>)}</select>
            </label>
            <label className="text-xs">Tipo
              <select name="kind" className="input input-sm ml-1 w-36" defaultValue="open">{STAGE_KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}</select>
            </label>
            <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Adicionando...">Adicionar etapa</SubmitButton>
          </form>

          {/* Etapas arquivadas (recuperáveis) */}
          {archived.length > 0 && (
            <section className="mt-6">
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-faint">Arquivadas</h3>
              <div className="space-y-2">
                {archived.map((s) => (
                  <div key={s.id} className="flex items-center justify-between rounded-lg border border-line px-3 py-2 text-sm opacity-70">
                    <span className="flex items-center gap-2"><span className={`h-2.5 w-2.5 rounded-full ${colorDot(s.color)}`} />{s.label}</span>
                    <form action={unarchiveStage}><input type="hidden" name="id" value={s.id} /><SubmitButton className="btn btn-xs btn-outline" pendingLabel="Reativando...">Reativar</SubmitButton></form>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Pré-visualização do quadro */}
          <section className="mt-8">
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-faint">Pré-visualização</h3>
            <div className="flex gap-3 overflow-x-auto pb-2">
              {active.map((s) => (
                <div key={s.id} className="w-40 shrink-0 rounded-xl border border-line bg-surface-2 p-2.5">
                  <div className="mb-2 flex items-center gap-2 text-[12px] font-semibold">
                    <span className={`h-2 w-2 rounded-full ${colorDot(s.color)}`} />{s.label}
                  </div>
                  <div className="rounded-lg border border-line bg-surface p-2 text-[11px] text-muted shadow-[var(--shadow-card)]">Maria Silva</div>
                </div>
              ))}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
