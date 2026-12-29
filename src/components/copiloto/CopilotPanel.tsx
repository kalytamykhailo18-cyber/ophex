"use client";

import { useRef, useState, useTransition } from "react";
import Link from "next/link";
import {
  copilotSearchAction,
  copilotNextActionAction,
  copilotRecordSummaryAction,
  type CopilotSearchResult,
  type CopilotNextActionResult,
  type CopilotSummaryResult,
} from "@/lib/actions/copilot";
import { Spinner } from "@/components/ui/SubmitButton";

type Match = NonNullable<CopilotSearchResult["matches"]>[number];
type Next = NonNullable<CopilotNextActionResult["next"]>;
type Summary = NonNullable<CopilotSummaryResult["summary"]>;

export default function CopilotPanel({ canClinical = true }: { canClinical?: boolean }) {
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<Match[] | null>(null);
  const [searchErr, setSearchErr] = useState<string | null>(null);
  const [searching, startSearch] = useTransition();

  const [selected, setSelected] = useState<Match | null>(null);
  // Contato cujas respostas assíncronas (próxima ação/resumo) ainda valem. Sem
  // isto, trocar de contato com um pedido em voo fazia a resposta do contato
  // ANTERIOR cair sob o contato novo — num copiloto clínico, dado do paciente
  // errado atribuído a outro. Guardamos o id ativo e descartamos respostas de
  // uma seleção que já não é a atual.
  const activeId = useRef<string | null>(null);
  const [next, setNext] = useState<Next | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  // Erro separado por ação: a falha fica logo abaixo do botão que a disparou,
  // não num rodapé compartilhado longe do que o usuário acabou de clicar.
  const [nextErr, setNextErr] = useState<string | null>(null);
  const [summaryErr, setSummaryErr] = useState<string | null>(null);
  const [loadingNext, startNext] = useTransition();
  const [loadingSummary, startSummary] = useTransition();

  // A busca do servidor exige ao menos 2 caracteres (copilotSearch). Se deixarmos
  // submeter com menos, ela volta [] e o painel diz "nenhum contato casou" — como se
  // a busca tivesse rodado e nada no acesso do usuário batesse, quando na verdade
  // nada foi buscado. Guardamos aqui para que uma lista vazia signifique sempre uma
  // busca real sem resultado (mesma distinção da lista de pacientes e do funil).
  const canSearch = query.trim().length >= 2;

  function runSearch(e: React.FormEvent) {
    e.preventDefault();
    if (!canSearch) return;
    setSearchErr(null);
    setSelected(null);
    activeId.current = null;
    setNext(null);
    setSummary(null);
    startSearch(async () => {
      try {
        const res = await copilotSearchAction(query);
        if (!res.ok) { setSearchErr(res.error ?? "Falha na busca."); setMatches([]); return; }
        setMatches(res.matches ?? []);
      } catch {
        setSearchErr("Não foi possível buscar agora. Tente novamente.");
        setMatches([]);
      }
    });
  }

  function select(m: Match) {
    setSelected(m);
    activeId.current = m.patientId;
    setNext(null);
    setSummary(null);
    setNextErr(null);
    setSummaryErr(null);
  }

  function loadNext() {
    if (!selected) return;
    const pid = selected.patientId;
    setNextErr(null);
    startNext(async () => {
      try {
        const res = await copilotNextActionAction(pid);
        if (activeId.current !== pid) return; // seleção mudou: descarta resposta velha
        if (!res.ok) { setNextErr(res.error ?? "Não foi possível sugerir a próxima ação. Tente de novo."); return; }
        setNext(res.next ?? null);
      } catch {
        if (activeId.current !== pid) return;
        setNextErr("Não foi possível sugerir a próxima ação agora. Tente novamente.");
      }
    });
  }

  function loadSummary() {
    if (!selected) return;
    const pid = selected.patientId;
    setSummaryErr(null);
    startSummary(async () => {
      try {
        const res = await copilotRecordSummaryAction(pid);
        if (activeId.current !== pid) return; // seleção mudou: descarta resposta velha
        if (!res.ok) { setSummaryErr(res.error ?? "Não foi possível gerar o resumo. Tente de novo."); return; }
        setSummary(res.summary ?? null);
      } catch {
        if (activeId.current !== pid) return;
        setSummaryErr("Não foi possível gerar o resumo agora. Tente novamente.");
      }
    });
  }

  return (
    <div className="stagger-cards grid gap-6 lg:grid-cols-2">
      <section data-copilot="search" className="card p-4">
        <form onSubmit={runSearch} className="flex gap-2">
          <input
            id="copilot-query"
            name="query"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Ex.: ache a paciente Maria Silva, ou 11 99999..."
            className="input flex-1"
            autoComplete="off"
            aria-label="Buscar contato no seu acesso"
          />
          <button type="submit" className="btn btn-primary" disabled={searching || !canSearch} aria-busy={searching || undefined} data-pending={searching ? "" : undefined} data-copilot-search>
            {searching && <Spinner className="mr-2" />}
            {searching ? "Buscando..." : "Buscar"}
          </button>
        </form>
        {query.trim().length === 1 ? (
          <p className="anim-field mt-2 text-xs text-muted" data-copilot-minlen>Digite ao menos 2 caracteres para buscar.</p>
        ) : null}
        {searchErr ? <p role="alert" className="anim-field mt-2 text-sm text-danger">{searchErr}</p> : null}

        <div className="stagger-cards mt-4 space-y-2" data-copilot-results aria-live="polite">
          {matches === null ? (
            <p className="text-sm text-muted">Descreva quem você procura em linguagem natural.</p>
          ) : matches.length === 0 ? (
            <p className="text-sm text-muted" data-copilot-empty>Nenhum contato no seu acesso casou com a busca.</p>
          ) : (
            matches.map((m) => (
              <button
                key={m.patientId}
                type="button"
                onClick={() => select(m)}
                data-copilot-match={m.patientId}
                className={`block w-full rounded-lg border p-3 text-left shadow-[0_1px_1px_rgba(16,29,54,0.04)] transition-all duration-150 ease-out hover:-translate-y-px hover:shadow-[var(--shadow-card)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-1 focus-visible:ring-offset-canvas ${selected?.patientId === m.patientId ? "border-[1.5px] border-brand bg-brand-50" : "border-line bg-surface hover:border-brand hover:bg-brand-50/40"}`}
              >
                <span className="font-medium">{m.name}</span>
                <span className="ml-2 text-xs text-muted">({m.reason})</span>
                <span className="mt-1 block text-xs text-muted">
                  Etapa: {m.stage}
                  {m.phone ? ` · ${m.phone}` : ""}
                  {m.diagnosis ? ` · Dx: ${m.diagnosis}` : ""}
                </span>
              </button>
            ))
          )}
        </div>
      </section>

      <section data-copilot="detail" className="card p-4">
        {!selected ? (
          <p className="text-sm text-muted">Selecione um contato para ver a próxima ação e o resumo do prontuário.</p>
        ) : (
          <div className="space-y-4" aria-live="polite">
            <div className="flex items-center justify-between">
              <h2 className="font-semibold">{selected.name}</h2>
              <Link href={`/pacientes/${selected.patientId}`} className="link text-sm" data-copilot-open>
                Abrir ficha
              </Link>
            </div>

            <div>
              <button type="button" className="btn btn-outline" onClick={loadNext} disabled={loadingNext} aria-busy={loadingNext || undefined} data-pending={loadingNext ? "" : undefined} data-copilot-next-btn>
                {loadingNext && <Spinner className="mr-2" />}
                {loadingNext ? "Analisando..." : "Próxima ação"}
              </button>
              {nextErr ? <p role="alert" className="anim-field mt-2 text-sm text-danger" data-copilot-next-err>{nextErr}</p> : null}
              {next ? (
                <div className="anim-field mt-2 rounded-lg bg-surface-2 p-3" data-copilot-next>
                  <p className="font-medium" data-copilot-next-action>{next.action}</p>
                  <p className="text-sm text-muted">{next.rationale}</p>
                  {next.dueHint ? <p className="mt-1 text-xs text-muted">Quando: {next.dueHint}</p> : null}
                </div>
              ) : null}
            </div>

            {canClinical ? (
              <div>
                <button type="button" className="btn btn-outline" onClick={loadSummary} disabled={loadingSummary} aria-busy={loadingSummary || undefined} data-pending={loadingSummary ? "" : undefined} data-copilot-summary-btn>
                  {loadingSummary && <Spinner className="mr-2" />}
                  {loadingSummary ? "Resumindo..." : "Resumo do prontuário"}
                </button>
                {summaryErr ? <p role="alert" className="anim-field mt-2 text-sm text-danger" data-copilot-summary-err>{summaryErr}</p> : null}
                {summary ? (
                  <div className="anim-field mt-2 rounded-lg bg-surface-2 p-3 text-sm" data-copilot-summary>
                    <p data-copilot-summary-text>{summary.text}</p>
                  </div>
                ) : null}
              </div>
            ) : (
              <p className="text-xs text-muted" data-copilot-summary-restricted>
                O resumo do prontuário fica disponível para quem tem acesso clínico (médico, administrador ou dono). Abra a ficha para ver o que o seu acesso permite.
              </p>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
