"use client";

import { useState, useTransition } from "react";
import { signOutOtherSessions, type AccountState } from "@/lib/actions/account";
import { IconLogout, IconCheck } from "@/components/icons";

// Encerra as sessões dos demais dispositivos do próprio usuário. Pede uma
// confirmação antes de executar, já que desconecta os outros aparelhos.
export default function SignOutOthersForm() {
  const [confirming, setConfirming] = useState(false);
  const [state, setState] = useState<AccountState>(undefined);
  const [pending, startTransition] = useTransition();

  function run() {
    startTransition(async () => {
      const res = await signOutOtherSessions();
      setState(res);
      setConfirming(false);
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
        <p className="flex items-center gap-1.5 rounded-lg bg-success-50 px-3 py-2 text-sm text-success">
          <IconCheck className="h-4 w-4" /> Os outros dispositivos foram desconectados.
        </p>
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
              className="btn btn-primary"
            >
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
