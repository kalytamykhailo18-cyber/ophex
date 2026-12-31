"use client";

import { useActionState, useEffect, useId, useState } from "react";
import { publicConfirm, publicCancel, publicReschedule } from "@/lib/actions/public-booking";
import { SubmitButton, Spinner } from "@/components/ui/SubmitButton";

type Slot = { iso: string; label: string };

function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export default function PublicManage({
  token,
  canConfirm,
  canCancel,
  canReschedule,
}: {
  token: string;
  canConfirm: boolean;
  canCancel: boolean;
  canReschedule: boolean;
}) {
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [openReschedule, setOpenReschedule] = useState(false);
  const rescheduleRegionId = useId();
  const [date, setDate] = useState(todayISO());
  const [slots, setSlots] = useState<Slot[]>([]);
  const [selected, setSelected] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [rescheduledMsg, setRescheduledMsg] = useState<string | null>(null);
  const [rescheduleState, rescheduleAction, reschedulePending] = useActionState(publicReschedule, undefined);
  const [confirmState, confirmAction] = useActionState(publicConfirm, undefined);
  const [cancelState, cancelAction, cancelPending] = useActionState(publicCancel, undefined);

  // Sucesso de remarcação (§141): sem isto, remarcar com êxito não dava NENHUM
  // retorno ao paciente — o painel ficava aberto com o horário antigo marcado e o
  // "ok" do servidor era descartado. Agora fecha o painel e mostra a confirmação;
  // o card "Quando" acima já reflete o novo horário após a revalidação.
  useEffect(() => {
    if (rescheduleState?.ok) {
      setRescheduledMsg(rescheduleState.ok);
      setOpenReschedule(false);
      setSelected("");
    } else if (rescheduleState?.error) {
      // O horário pode ter sido ocupado por outra pessoa entre a busca dos horários
      // e o envio (o servidor recusa sob lock). Sem isto, a grade continuava com o
      // horário indisponível ainda marcado e o paciente reenviava o mesmo slot morto,
      // preso num loop de erro. Limpa a seleção e recarrega os horários livres do dia.
      setSelected("");
      setReloadKey((k) => k + 1);
    }
  }, [rescheduleState]);

  useEffect(() => {
    if (!openReschedule || !date) return;
    let active = true;
    setLoading(true);
    setLoadError(false);
    setSelected("");
    fetch(`/api/public/slots?token=${encodeURIComponent(token)}&date=${date}`)
      .then((r) => r.json())
      .then((d) => { if (active) setSlots(Array.isArray(d.slots) ? d.slots : []); })
      // Falha de rede: distingue do "dia cheio" para não enganar o paciente.
      .catch(() => { if (active) { setSlots([]); setLoadError(true); } })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [token, date, openReschedule, reloadKey]);

  return (
    <div className="space-y-3">
      {rescheduledMsg ? (
        <p className="anim-field rounded-lg bg-success-50 px-3 py-2 text-sm text-success" role="status" data-reschedule-ok>
          {rescheduledMsg} O novo horário já aparece acima.
        </p>
      ) : null}

      {/* Sucesso da confirmação (§75): sem este aviso, confirmar com êxito só fazia o
          botão sumir (status vira "Confirmada") — o paciente ficava sem retorno de
          que funcionou. Agora mostra a confirmação explícita; o card "Situação" acima
          já reflete "Confirmada" após a revalidação. */}
      {confirmState?.ok ? (
        <p className="anim-field rounded-lg bg-success-50 px-3 py-2 text-sm text-success" role="status" data-confirm-ok>
          {confirmState.ok} O status acima já mostra &quot;Confirmada&quot;.
        </p>
      ) : confirmState?.error ? (
        <p className="anim-field rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger" role="alert">{confirmState.error}</p>
      ) : null}

      {canConfirm ? (
        <form action={confirmAction}>
          <input type="hidden" name="token" value={token} />
          <SubmitButton className="btn btn-primary w-full py-3 text-base" pendingLabel="Confirmando...">Confirmar presença</SubmitButton>
        </form>
      ) : null}

      {canReschedule ? (
        <>
          <button
            type="button"
            onClick={() => { setRescheduledMsg(null); setOpenReschedule((v) => !v); }}
            aria-expanded={openReschedule}
            aria-controls={openReschedule ? rescheduleRegionId : undefined}
            className="btn btn-outline w-full"
          >
            {openReschedule ? "Fechar remarcação" : "Remarcar"}
          </button>
          {openReschedule ? (
            <form id={rescheduleRegionId} action={rescheduleAction} className="anim-pop origin-top space-y-3 rounded-lg border border-line p-3">
              <input type="hidden" name="token" value={token} />
              <input type="hidden" name="startsAt" value={selected} />
              <div>
                <label htmlFor="rs-date" className="mb-1 block text-sm font-medium text-ink">Novo dia</label>
                <input id="rs-date" type="date" value={date} min={todayISO()} onChange={(e) => setDate(e.target.value)} className="input w-full" />
              </div>
              {loading ? (
                <p className="anim-field rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm text-muted">Carregando horários...</p>
              ) : loadError ? (
                <div className="anim-field rounded-lg border border-warn/30 bg-warn-50 px-3 py-2 text-sm text-warn" role="alert">
                  Não foi possível carregar os horários.
                  <button type="button" onClick={() => setReloadKey((k) => k + 1)} className="ml-1 font-semibold underline underline-offset-2 transition hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warn">Tentar de novo</button>
                </div>
              ) : slots.length === 0 ? (
                <p className="anim-field rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm text-muted">Sem horários livres neste dia.</p>
              ) : (
                <div className="anim-field grid grid-cols-3 gap-2 sm:grid-cols-4">
                  {slots.map((s) => (
                    <button type="button" key={s.iso} onClick={() => setSelected(s.iso)} aria-pressed={selected === s.iso}
                      className={`rounded-lg border px-2 py-2 text-sm font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-1 ${selected === s.iso ? "border-[1.5px] border-brand bg-brand text-white shadow-sm" : "border-line bg-surface text-ink shadow-sm hover:border-brand hover:bg-brand-50"}`}>
                      {s.label}
                    </button>
                  ))}
                </div>
              )}
              {rescheduleState?.error ? <p className="anim-field rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">{rescheduleState.error}</p> : null}
              <button type="submit" disabled={reschedulePending || !selected} aria-busy={reschedulePending || undefined} data-pending={reschedulePending ? "" : undefined} className="btn btn-primary w-full">
                {reschedulePending ? <span className="inline-flex items-center justify-center gap-2"><Spinner /> Remarcando...</span> : "Confirmar novo horário"}
              </button>
            </form>
          ) : null}
        </>
      ) : null}

      {/* Resultado do cancelamento: sucesso (o status acima já reflete "Cancelada")
          ou um motivo claro quando não foi possível (link expirado, corrida perdida,
          status já alterado) — nunca um refresh silencioso. */}
      {cancelState?.ok ? (
        <p className="anim-field rounded-lg bg-success-50 px-3 py-2 text-sm text-success" role="status" data-cancel-ok>
          {cancelState.ok} O status acima já mostra &quot;Cancelada&quot;.
        </p>
      ) : cancelState?.error ? (
        <p className="anim-field rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger" role="alert">{cancelState.error}</p>
      ) : null}

      {canCancel ? (
        confirmingCancel ? (
          <div className="anim-pop origin-top space-y-2 rounded-lg border border-danger/30 bg-danger-50 p-3">
            <p className="text-sm text-danger">Deseja mesmo cancelar esta consulta?</p>
            <div className="flex gap-2">
              <form action={cancelAction} className="flex-1">
                <input type="hidden" name="token" value={token} />
                <SubmitButton className="btn btn-danger w-full" pendingLabel="Cancelando...">Sim, cancelar</SubmitButton>
              </form>
              <button type="button" onClick={() => setConfirmingCancel(false)} disabled={cancelPending} className="btn btn-outline flex-1">Voltar</button>
            </div>
          </div>
        ) : (
          <button type="button" onClick={() => setConfirmingCancel(true)} className="btn btn-danger-ghost w-full">Cancelar consulta</button>
        )
      ) : null}
    </div>
  );
}
