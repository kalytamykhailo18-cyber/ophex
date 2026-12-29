"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { setConversationStatus, takeOverConversation, handBackToAgent, snoozeConversation, unsnoozeConversation } from "@/lib/actions/conversations";
import { useToast } from "@/components/ui/Toast";
import { Spinner } from "@/components/ui/SubmitButton";

// "YYYY-MM-DDTHH:MM" de um Date no fuso local, para o input datetime-local.
function toLocalInput(d: Date) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// Ações de situação e de condução da conversa no cabeçalho do thread: resolver/
// reabrir e assumir/devolver o atendimento da IA. Antes eram forms simples sem
// nenhum retorno; agora dão estado de carregando (sem clique duplo) e um aviso
// de sucesso (spec §141). Sem diálogo bloqueante para não quebrar o fluxo de
// clique→ação das suítes de gate (a confirmação de takeover é só no caso de
// conflito "outro agente assumiu", §4c — fora do escopo deste passo).
export default function ThreadActions({
  conversationId,
  status,
  showAiControl,
  aiPaused,
  snoozedUntil,
}: {
  conversationId: string;
  status: "open" | "resolved";
  showAiControl: boolean;
  aiPaused: boolean;
  snoozedUntil?: string | null;
}) {
  const router = useRouter();
  const toast = useToast();
  const [isPending, startTransition] = useTransition();
  const [running, setRunning] = useState<string | null>(null);
  const [showSnooze, setShowSnooze] = useState(false);
  const snoozePanelId = useId();
  const [snoozeAt, setSnoozeAt] = useState("");

  function run(key: string, action: (fd: FormData) => Promise<void>, fields: Record<string, string>, success: string) {
    setRunning(key);
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.set(k, v);
    startTransition(async () => {
      try {
        await action(fd);
        router.refresh();
        toast.success(success);
      } catch {
        toast.error("Não foi possível concluir a ação. Tente novamente.");
      } finally {
        setRunning(null);
      }
    });
  }

  const toggleTarget = status === "resolved" ? "open" : "resolved";

  const snoozedDate = snoozedUntil ? new Date(snoozedUntil) : null;
  const isSnoozed = !!snoozedDate && !Number.isNaN(snoozedDate.getTime()) && snoozedDate.getTime() > Date.now();

  // O servidor só aceita um horário entre agora e 60 dias (senão ignora em
  // silêncio). Validamos aqui, onde o horário é montado: sem isto, escolher uma
  // data no passado ou além de 60 dias mostrava "Conversa adiada até ..." sem a
  // conversa ter sido adiada de fato (regra RBAC+UX: todo caso visível ao usuário).
  const MAX_SNOOZE_MS = 60 * 24 * 60 * 60 * 1000;
  function snooze(untilIso: string, label: string) {
    const t = new Date(untilIso).getTime();
    if (Number.isNaN(t) || t <= Date.now() || t > Date.now() + MAX_SNOOZE_MS) {
      toast.error("Escolha um horário entre agora e 60 dias à frente.");
      return; // mantém o painel aberto para o usuário corrigir
    }
    run("snooze", snoozeConversation, { conversationId, until: untilIso }, `Conversa adiada ${label}.`);
    setShowSnooze(false);
    setSnoozeAt("");
  }

  // Presets rápidos, calculados no fuso do navegador.
  function presetIn3h() {
    const d = new Date(Date.now() + 3 * 60 * 60 * 1000);
    snooze(d.toISOString(), "por 3 horas");
  }
  function presetTomorrow() {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    d.setHours(8, 0, 0, 0);
    snooze(d.toISOString(), "até amanhã de manhã");
  }
  function presetNextWeek() {
    const d = new Date();
    d.setDate(d.getDate() + 7);
    d.setHours(8, 0, 0, 0);
    snooze(d.toISOString(), "para a próxima semana");
  }

  const minSnooze = toLocalInput(new Date(Date.now() + 60 * 1000));

  return (
    <>
      <button
        type="button"
        data-status-toggle
        disabled={isPending}
        aria-busy={running === "status" || undefined}
        data-pending={running === "status" ? "" : undefined}
        onClick={() => run("status", setConversationStatus, { conversationId, status: toggleTarget }, status === "resolved" ? "Conversa reaberta." : "Conversa resolvida.")}
        className="btn btn-xs btn-outline"
      >
        {running === "status" ? <Spinner className="mr-1" /> : null}
        {status === "resolved" ? "Reabrir" : "Resolver"}
      </button>

      {!showAiControl && !aiPaused ? null : aiPaused ? (
        <span className="inline-flex items-center gap-1">
          <span className="badge badge-muted" data-ai-state="paused">Atendimento humano</span>
          <button
            type="button"
            data-handback
            disabled={isPending}
            aria-busy={running === "handback" || undefined}
            data-pending={running === "handback" ? "" : undefined}
            onClick={() => run("handback", handBackToAgent, { conversationId }, "Conversa devolvida para a IA.")}
            className="btn btn-xs btn-outline"
          >
            {running === "handback" ? <Spinner className="mr-1" /> : null}
            Devolver para a IA
          </button>
        </span>
      ) : (
        <span className="inline-flex items-center gap-1">
          <span className="badge badge-success" data-ai-state="ai">IA ativa</span>
          <button
            type="button"
            data-takeover
            disabled={isPending}
            aria-busy={running === "takeover" || undefined}
            data-pending={running === "takeover" ? "" : undefined}
            onClick={() => run("takeover", takeOverConversation, { conversationId }, "Você assumiu o atendimento. A IA parou de responder esta conversa.")}
            className="btn btn-xs btn-outline"
          >
            {running === "takeover" ? <Spinner className="mr-1" /> : null}
            Assumir atendimento
          </button>
        </span>
      )}

      {isSnoozed ? (
        <span className="inline-flex items-center gap-1">
          <span className="badge badge-muted" data-snoozed-until={snoozedUntil ?? ""}>
            Adiada até {snoozedDate!.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}
          </span>
          <button
            type="button"
            data-unsnooze
            disabled={isPending}
            aria-busy={running === "snooze" || undefined}
            data-pending={running === "snooze" ? "" : undefined}
            onClick={() => run("snooze", unsnoozeConversation, { conversationId }, "Conversa reativada.")}
            className="btn btn-xs btn-outline"
          >
            {running === "snooze" ? <Spinner className="mr-1" /> : null}
            Reativar
          </button>
        </span>
      ) : (
        <span className="relative inline-flex items-center">
          <button
            type="button"
            data-snooze-toggle
            disabled={isPending}
            aria-busy={running === "snooze" || undefined}
            data-pending={running === "snooze" ? "" : undefined}
            aria-haspopup="true"
            aria-expanded={showSnooze}
            aria-controls={showSnooze ? snoozePanelId : undefined}
            onClick={() => setShowSnooze((v) => !v)}
            className="btn btn-xs btn-outline"
          >
            {running === "snooze" ? <Spinner className="mr-1" /> : null}
            Adiar
          </button>
          {showSnooze ? (
            <div
              id={snoozePanelId}
              data-snooze-panel
              className="anim-pop origin-top-right absolute right-0 top-full z-20 mt-1 w-60 rounded-md border border-line bg-surface p-3 shadow-lg"
            >
              <p className="mb-2 text-xs font-medium text-ink-soft">Adiar conversa até</p>
              <div className="flex flex-col gap-1.5">
                <button type="button" data-snooze-preset="3h" onClick={presetIn3h} className="btn btn-xs btn-outline justify-start">Em 3 horas</button>
                <button type="button" data-snooze-preset="tomorrow" onClick={presetTomorrow} className="btn btn-xs btn-outline justify-start">Amanhã de manhã</button>
                <button type="button" data-snooze-preset="nextweek" onClick={presetNextWeek} className="btn btn-xs btn-outline justify-start">Próxima semana</button>
              </div>
              <div className="mt-2 border-t border-line pt-2">
                <label className="mb-1 block text-xs text-ink-soft">Outro horário</label>
                <input
                  type="datetime-local"
                  data-snooze-at
                  min={minSnooze}
                  value={snoozeAt}
                  onChange={(e) => setSnoozeAt(e.target.value)}
                  className="input input-xs w-full"
                />
                <button
                  type="button"
                  data-snooze-confirm
                  disabled={!snoozeAt}
                  onClick={() => {
                    if (!snoozeAt) return;
                    snooze(new Date(snoozeAt).toISOString(), `até ${new Date(snoozeAt).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}`);
                  }}
                  className="btn btn-xs btn-primary mt-1.5 w-full"
                >
                  Adiar
                </button>
              </div>
            </div>
          ) : null}
        </span>
      )}
    </>
  );
}
