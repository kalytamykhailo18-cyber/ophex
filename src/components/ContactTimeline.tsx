"use client";

import { useActionState, useEffect, useMemo, useRef, useState } from "react";
import { addContactNote, type PatientState } from "@/lib/actions/patients";
import type { TimelineItem, TimelineCategory } from "@/lib/timeline";
import { useToast } from "@/components/ui/Toast";
import { SubmitButton } from "@/components/ui/SubmitButton";
import {
  IconActivity,
  IconCalendar,
  IconMessage,
  IconWallet,
  IconChevron,
  IconHeart,
  IconStar,
  IconFile,
} from "@/components/icons";

const META: Record<TimelineCategory, { label: string; dot: string; chip: string; Icon: typeof IconActivity }> = {
  lifecycle: { label: "Ciclo de vida", dot: "bg-brand", chip: "bg-brand-50 text-brand", Icon: IconStar },
  note: { label: "Anotações", dot: "bg-slate-400", chip: "bg-surface-2 text-muted", Icon: IconActivity },
  stage: { label: "Etapa", dot: "bg-violet-400", chip: "bg-violet-100 text-violet-800", Icon: IconChevron },
  appointment: { label: "Consultas", dot: "bg-amber-400", chip: "bg-amber-100 text-amber-800", Icon: IconCalendar },
  message: { label: "Mensagens", dot: "bg-wa", chip: "bg-success-50 text-success", Icon: IconMessage },
  financial: { label: "Financeiro", dot: "bg-emerald-500", chip: "bg-emerald-100 text-emerald-800", Icon: IconWallet },
  clinical: { label: "Clínico", dot: "bg-teal-500", chip: "bg-teal-100 text-teal-800", Icon: IconHeart },
  document: { label: "Documentos", dot: "bg-indigo-500", chip: "bg-indigo-100 text-indigo-800", Icon: IconFile },
  task: { label: "Tarefas", dot: "bg-sky-500", chip: "bg-sky-100 text-sky-800", Icon: IconActivity },
};

function fmt(iso: string): string {
  return new Date(iso).toLocaleString("pt-BR", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "America/Sao_Paulo",
  });
}

export default function ContactTimeline({
  patientId,
  items,
  categories,
  canAddNote = true,
}: {
  patientId: string;
  items: TimelineItem[];
  categories: TimelineCategory[];
  canAddNote?: boolean;
}) {
  const [active, setActive] = useState<TimelineCategory | "all">("all");
  const [state, action] = useActionState<PatientState, FormData>(addContactNote, undefined);
  const formRef = useRef<HTMLFormElement>(null);
  const toast = useToast();
  const lastShown = useRef<PatientState>(undefined);

  useEffect(() => {
    if (!state || state === lastShown.current) return;
    lastShown.current = state;
    if (state.ok) {
      toast.success("Anotação adicionada.");
      formRef.current?.reset();
    } else if (state.error) {
      toast.error(state.error);
    }
  }, [state, toast]);

  const shown = useMemo(
    () => (active === "all" ? items : items.filter((i) => i.category === active)),
    [active, items],
  );

  return (
    <div>
      {/* Inline note composer — oculto em contato anonimizado (LGPD): não se registra
          atividade nova num titular cujos dados pessoais foram apagados. A server
          action também recusa, mas exibir o campo seria uma afordância quebrada. */}
      {canAddNote ? (
        <form ref={formRef} action={action} className="card card-pad mb-4">
          <input type="hidden" name="id" value={patientId} />
          <label htmlFor="note-body" className="label">
            Adicionar anotação
          </label>
          <textarea
            id="note-body"
            name="body"
            rows={2}
            placeholder="Registre um contato, combinado ou observação..."
            className="input min-h-[2.5rem] resize-y"
          />
          <div className="mt-2 flex justify-end">
            <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Salvando...">Adicionar</SubmitButton>
          </div>
        </form>
      ) : null}

      {/* Filter chips */}
      <div className="mb-4 flex flex-wrap gap-1.5">
        <button
          type="button"
          onClick={() => setActive("all")}
          aria-pressed={active === "all"}
          data-active={active === "all" ? "" : undefined}
          className="chip"
        >
          Tudo
        </button>
        {categories.map((c) => (
          <button
            key={c}
            type="button"
            onClick={() => setActive(c)}
            aria-pressed={active === c}
            data-active={active === c ? "" : undefined}
            className="chip"
          >
            {META[c].label}
          </button>
        ))}
      </div>

      {/* Timeline list. key={active} remonta ao trocar de filtro, então a lista
          nova entra com a transição anim-field (ciente de prefers-reduced-motion),
          em vez de um pop estático — mesmo padrão das abas (Tabs.tsx). Adicionar
          uma anotação re-renderiza com o MESMO active, então não re-anima a lista
          inteira a cada nota (só a troca de filtro anima). */}
      <div key={active} className="anim-field">
      {shown.length === 0 ? (
        <div className="empty">
          <IconActivity className="mb-2 h-6 w-6 text-faint" />
          <p className="text-sm font-medium text-ink">Nada por aqui ainda</p>
          <p className="text-xs text-muted">As interações com este contato aparecem aqui.</p>
        </div>
      ) : (
        <ol className="relative space-y-0 border-l border-line pl-5">
          {shown.map((it) => {
            const m = META[it.category];
            const Icon = m.Icon;
            return (
              <li key={it.id} className="relative pb-5 last:pb-0">
                <span
                  className={`absolute -left-[26px] flex h-5 w-5 items-center justify-center rounded-full ring-4 ring-surface ${m.dot}`}
                >
                  <Icon className="h-3 w-3 text-white" />
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${m.chip}`}>{m.label}</span>
                  <span className="text-sm font-semibold text-ink">{it.title}</span>
                  <time className="text-[11px] text-faint" dateTime={it.at}>
                    {fmt(it.at)}
                  </time>
                </div>
                {it.detail ? (
                  <p
                    className={`mt-1 whitespace-pre-wrap text-sm leading-relaxed text-muted ${
                      it.category === "message" && it.direction === "out" ? "italic" : ""
                    }`}
                  >
                    {it.detail}
                  </p>
                ) : null}
                {it.author ? <p className="mt-0.5 text-[11px] text-faint">por {it.author}</p> : null}
              </li>
            );
          })}
        </ol>
      )}
      </div>
    </div>
  );
}
