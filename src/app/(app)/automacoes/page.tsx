import Link from "next/link";
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { db } from "@/db";
import { automations, automationRuns, subscriptions } from "@/db/schema";
import { requireUser, requireCap } from "@/lib/guard";
import { validateAutomation } from "@/lib/automation-builder";
import type { PlanId } from "@/lib/billing";
import {
  statusLabel,
  statusBadge,
  triggerLabel,
  actionsSummary,
  conditionsSummary,
  runHealth,
  AUTOMATION_TEMPLATES,
  isStatus,
  type RunLite,
} from "@/lib/automations";
import {
  createFromTemplate,
  createBlankAutomation,
  duplicateAutomation,
  setAutomationStatus,
  archiveAutomation,
} from "@/lib/actions/automations";
import PageHeader from "@/components/PageHeader";
import { SubmitButton } from "@/components/ui/SubmitButton";
import ConfirmSubmitButton from "@/components/ui/ConfirmSubmitButton";
import { IconBolt, IconClock, IconArrowRight } from "@/components/icons";

export const metadata = { title: "Automações" };
const fmtWhen = (d: Date | null) => (d ? new Date(d).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" }) : "nunca");

export default async function AutomacoesPage({ searchParams }: { searchParams: Promise<{ status?: string; errors?: string }> }) {
  const user = await requireUser();
  await requireCap(user, "automations.view");
  const { status: statusP, errors: errorsP } = await searchParams;
  const statusF = isStatus(statusP) ? statusP : undefined;
  const onlyErrors = errorsP === "1";

  // Lista: por padrão esconde arquivadas; um filtro de status mostra o estado pedido.
  const conds = [eq(automations.companyId, user.companyId)];
  if (statusF) conds.push(eq(automations.status, statusF));
  else conds.push(ne(automations.status, "archived"));
  const list = await db.select().from(automations).where(and(...conds)).orderBy(desc(automations.updatedAt));

  // Saúde por automação. A lista só mostra FALHAS (contagem + motivo da última) e
  // nunca o total de execuções — então carregamos só as execuções FALHAS, com apenas
  // os campos usados, em vez de TODAS as execuções de TODAS as automações (todas as
  // colunas). A tabela de execuções cresce sem limite com o uso (uma automação de
  // lembrete gera uma execução por contato); trazer tudo só para contar em memória
  // não escala. Falhas são um subconjunto pequeno e autolimitado (uma automação
  // quebrada é pausada). Mesmo espírito dos agregados em SQL da página de execuções.
  // Ordenado por data desc: a 1ª falha de cada automação é a mais recente (lastReason).
  const ids = list.map((a) => a.id);
  const runs = ids.length
    ? await db
        .select({ automationId: automationRuns.automationId, status: automationRuns.status, reason: automationRuns.reason, createdAt: automationRuns.createdAt })
        .from(automationRuns)
        .where(and(inArray(automationRuns.automationId, ids), eq(automationRuns.status, "failed")))
        .orderBy(desc(automationRuns.createdAt))
    : [];
  const runsByAuto = new Map<string, RunLite[]>();
  for (const r of runs) {
    const arr = runsByAuto.get(r.automationId) ?? [];
    arr.push({ status: r.status, reason: r.reason, createdAt: r.createdAt });
    runsByAuto.set(r.automationId, arr);
  }

  // Plano da empresa para o mesmo gate de ativação do detalhe: a lista não
  // pode oferecer "Ativar" num fluxo que o detalhe recusaria (passo sem ação,
  // sem condição de saída, passo acima do plano) — senão ativa um no-op.
  const [sub] = await db.select({ plan: subscriptions.plan }).from(subscriptions).where(eq(subscriptions.companyId, user.companyId)).limit(1);
  const plan: PlanId = (sub?.plan as PlanId) ?? "profissional";

  const withHealth = list.map((a) => ({
    a,
    health: runHealth(runsByAuto.get(a.id) ?? []),
    canActivate: validateAutomation({ actions: a.actions, exitOn: a.exitOn, reEnroll: a.reEnroll }, plan).length === 0,
  }));
  const errored = withHealth.filter((x) => x.health.hasErrors);
  const visible = onlyErrors ? errored : withHealth;

  const counts = { all: list.length };

  const filterLink = (key: string, label: string) => (
    <Link
      href={key === "errors" ? "/automacoes?errors=1" : key ? `/automacoes?status=${key}` : "/automacoes"}
      aria-current={((key === "errors" && onlyErrors) || (key !== "errors" && statusF === (key || undefined) && !onlyErrors) || (!key && !statusF && !onlyErrors)) || undefined}
      className="chip"
    >
      {label}
    </Link>
  );

  return (
    <div>
      <PageHeader Icon={IconBolt} iconColor="#d97706" title="Automações" subtitle="Fluxos automáticos em linguagem de clínica: um gatilho, condições opcionais e ações. Monte como rascunho, teste e ative.">
        <Link href="/automacoes/execucoes" className="btn btn-sm btn-outline">Execuções</Link>
        <span className="text-sm text-faint">{counts.all} automação(ões)</span>
      </PageHeader>

      {/* Criar a partir de modelo */}
      <div className="card p-5">
        <h2 className="font-medium">Começar de um modelo</h2>
        <p className="mt-1 text-sm text-muted">Modelos prontos das rotinas mais comuns. Abrem como rascunho para você revisar antes de ativar.</p>
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {AUTOMATION_TEMPLATES.map((t) => (
            <form key={t.key} action={createFromTemplate} className="rounded-xl border border-line p-3">
              <input type="hidden" name="template" value={t.key} />
              <p className="text-sm font-semibold">{t.name}</p>
              <p className="mt-1 text-xs text-muted">{t.description}</p>
              <SubmitButton className="btn btn-sm btn-outline mt-2" pendingLabel="Criando...">Usar este modelo</SubmitButton>
            </form>
          ))}
        </div>
        <form action={createBlankAutomation} className="mt-4 flex flex-wrap items-end gap-2 border-t border-line pt-4">
          <input name="name" placeholder="Nome da automação em branco" className="input input-sm w-64" />
          <SubmitButton className="btn btn-sm btn-ghost" pendingLabel="Criando...">Criar em branco</SubmitButton>
        </form>
      </div>

      {/* Lembretes (presets simples, separados dos fluxos) */}
      <Link href="/automacoes/lembretes" className="card card-hover mt-4 flex items-center justify-between gap-3 p-4">
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg" style={{ backgroundColor: "#d977061a", color: "#d97706" }}><IconClock className="h-5 w-5" /></span>
          <div>
            <p className="text-sm font-semibold">Lembretes</p>
            <p className="text-xs text-muted">Consulta, retorno e aniversário. Horário, canal e mensagem, com confirmação por um toque.</p>
          </div>
        </div>
        <IconArrowRight className="h-4 w-4 text-faint" />
      </Link>

      {/* Filtros */}
      <div className="mt-5 flex flex-wrap items-center gap-2">
        {filterLink("", "Todas")}
        {filterLink("active", "Ativas")}
        {filterLink("draft", "Rascunhos")}
        {filterLink("paused", "Pausadas")}
        {filterLink("archived", "Arquivadas")}
        <span className="mx-1 text-faint">|</span>
        {filterLink("errors", "Com erro")}
      </div>

      {/* Erros em destaque */}
      {!onlyErrors && errored.length > 0 && (
        <div className="mt-4 rounded-lg border border-danger/30 bg-danger-50 p-4">
          <h2 className="text-sm font-semibold text-danger">Automações com erros recentes</h2>
          <ul className="mt-2 space-y-1 text-sm text-danger">
            {errored.map(({ a, health }) => (
              <li key={a.id}>
                • <Link href={`/automacoes/${a.id}`} className="link-inherit">{a.name}</Link>: {health.failures} falha(s){health.lastReason ? ` — ${health.lastReason}` : ""}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Lista */}
      <div className="stagger-cards mt-4 space-y-3">
        {visible.length === 0 ? (
          <div className="card p-8 text-center">
            <IconBolt className="mx-auto mb-2 h-6 w-6 text-faint" />
            <p className="text-sm font-medium">Nenhuma automação {onlyErrors ? "com erro" : statusF ? statusLabel[statusF].toLowerCase() : "ainda"}.</p>
            <p className="mt-1 text-xs text-faint">Comece por um modelo acima.</p>
          </div>
        ) : (
          visible.map(({ a, health, canActivate }) => (
            <div key={a.id} className="card p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="flex h-7 w-7 items-center justify-center rounded-lg" style={{ backgroundColor: "#d977061a", color: "#d97706" }}><IconBolt className="h-4 w-4" /></span>
                    <Link href={`/automacoes/${a.id}`} className="link font-semibold">{a.name}</Link>
                    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${statusBadge[a.status]}`}>{statusLabel[a.status]}</span>
                    {health.hasErrors && <span className="badge badge-danger">{health.failures} erro(s)</span>}
                  </div>
                  <p className="mt-2 text-xs text-muted"><span className="font-medium">Quando:</span> {triggerLabel[a.trigger]} · <span className="font-medium">Somente se:</span> {conditionsSummary(a.conditions)}</p>
                  <p className="mt-1 text-xs text-muted"><span className="font-medium">Então:</span> {actionsSummary(a.actions)}</p>
                  <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-faint">
                    <span>{a.enrolledCount} em andamento</span>
                    <span className="flex items-center gap-1"><IconClock className="h-3.5 w-3.5" /> última execução: {fmtWhen(a.lastRunAt)}</span>
                  </div>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {a.status === "active" ? (
                    <form action={setAutomationStatus}>
                      <input type="hidden" name="id" value={a.id} />
                      <input type="hidden" name="status" value="paused" />
                      <SubmitButton className="btn btn-sm btn-ghost" pendingLabel="...">Pausar</SubmitButton>
                    </form>
                  ) : a.status !== "archived" ? (
                    canActivate ? (
                      <form action={setAutomationStatus}>
                        <input type="hidden" name="id" value={a.id} />
                        <input type="hidden" name="status" value="active" />
                        <SubmitButton className="btn btn-sm btn-ghost" pendingLabel="..." data-activate={a.id}>Ativar</SubmitButton>
                      </form>
                    ) : (
                      <button type="button" disabled title="Resolva os ajustes antes de ativar. Abra para ver o que falta." className="btn btn-sm btn-ghost" data-activate-blocked={a.id}>Ativar</button>
                    )
                  ) : null}
                  <form action={duplicateAutomation}>
                    <input type="hidden" name="id" value={a.id} />
                    <SubmitButton className="btn btn-sm btn-ghost" pendingLabel="Duplicando...">Duplicar</SubmitButton>
                  </form>
                  {a.status !== "archived" && (
                    <ConfirmSubmitButton
                      action={archiveAutomation}
                      fields={{ id: a.id }}
                      triggerLabel="Arquivar"
                      triggerClassName="btn btn-sm btn-ghost"
                      triggerProps={{ "data-archive-automation": a.id }}
                      title="Arquivar esta automação?"
                      description={
                        <>
                          <strong>{a.name}</strong> sai do ar e deixa esta lista.
                          {a.status === "active" ? " Ela está ativa e deixa de rodar." : ""}
                          {a.enrolledCount > 0 ? ` ${a.enrolledCount} contato(s) em andamento têm o fluxo interrompido.` : ""}
                          {" "}Para usá-la de novo, será preciso duplicá-la a partir do filtro Arquivadas.
                        </>
                      }
                      confirmLabel="Arquivar"
                      successMessage="Automação arquivada."
                    />
                  )}
                  <Link href={`/automacoes/${a.id}`} className="btn btn-sm btn-outline">Abrir <IconArrowRight className="h-4 w-4" /></Link>
                </div>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
