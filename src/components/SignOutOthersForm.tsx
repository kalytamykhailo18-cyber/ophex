"use client";

import { useState, useTransition } from "react";
import { signOutOtherSessions, type AccountState } from "@/lib/actions/account";
import { IconLogout, IconCheck } from "@/components/icons";
import { Spinner } from "@/components/ui/SubmitButton";

// Encerra as sessões dos demais dispositivos do próprio usuário. Pede uma
// confirmação antes de executar, já que desconecta os outros aparelhos.
export default function SignOutOthersForm() {
  const [confirming, setConfirming] = useState(false);
  const [state, setState] = useState<AccountState>(undefined);
  const [pending, startTransition] = useTransition();

  function run() {
    startTransition(async () => {
      try {
        const res = await signOutOtherSessions();
        setState(res);
      } catch {
        setState({ error: "Não foi possível encerrar as outras sessões. Tente novamente." });
      } finally {
        setConfirming(false);
      }
    });
  }

  return (
    <div className="card card-pad max-w-md space-y-4">
      <div className="flex items-center gap-2">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-50 text-brand">
          <IconLogout className="h-4 w-4" />
        </span>
        <h2 className="text-sm font-semibold text-ink">Sessões ativas</h2>
      </div>

      <p className="text-sm text-muted">
        Desconecta a sua conta de todos os outros navegadores e dispositivos. Este
        aparelho continua conectado. Útil se você esqueceu a sessão aberta em outro
        lugar.
      </p>

      {state?.ok ? (
        <p className="anim-field flex items-center gap-1.5 rounded-lg bg-success-50 px-3 py-2 text-sm text-success">
          <IconCheck className="h-4 w-4" /> Os outros dispositivos foram desconectados.
        </p>
      ) : null}
      {state?.error ? (
        <p className="anim-field rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p>
      ) : null}

      {confirming ? (
        <div className="space-y-2">
          <p className="text-sm text-ink">
            Encerrar as sessões dos outros dispositivos agora?
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={run}
              disabled={pending}
              aria-busy={pending || undefined}
              data-pending={pending ? "" : undefined}
              className="btn btn-primary"
            >
              {pending && <Spinner className="mr-2" />}
              {pending ? "Encerrando..." : "Sim, encerrar"}
            </button>
            <button
              type="button"
              onClick={() => setConfirming(false)}
              disabled={pending}
              className="btn btn-outline"
            >
              Cancelar
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => {
            setState(undefined);
            setConfirming(true);
          }}
          className="btn btn-outline"
        >
          Encerrar outras sessões
        </button>
      )}
    </div>
  );
}
