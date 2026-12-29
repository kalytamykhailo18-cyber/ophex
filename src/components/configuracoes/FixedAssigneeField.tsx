"use client";

import { useEffect, useRef, useState } from "react";

// A pessoa fixa só faz sentido no modo "Sempre a mesma pessoa". Em vez de deixar
// o select sempre ativo (dá para escolher uma pessoa num modo que a ignora, e dá
// para salvar "fixo" sem ninguém), este campo observa os rádios de modo do mesmo
// formulário e só habilita o select quando "fixed" está marcado, pedindo a
// escolha quando ela falta. A validação de verdade continua no servidor.
export default function FixedAssigneeField({
  eligible,
  defaultUserId,
  defaultMode,
}: {
  eligible: { id: string; name: string }[];
  defaultUserId: string;
  defaultMode: string;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState(defaultMode);
  const [value, setValue] = useState(defaultUserId);

  useEffect(() => {
    const form = wrapRef.current?.closest("form");
    if (!form) return;
    const radios = form.querySelectorAll<HTMLInputElement>('input[name="mode"]');
    const syncFromRadios = () => {
      const picked = Array.from(radios).find((r) => r.checked);
      if (picked) setMode(picked.value);
    };
    // React 19 reseta o formulário após a ação de servidor; o rádio (não
    // controlado) volta ao valor salvo. Re-sincroniza o modo depois do reset
    // para o select não ficar habilitado apontando para um modo que mudou.
    const onReset = () => setTimeout(syncFromRadios, 0);
    radios.forEach((r) => r.addEventListener("change", syncFromRadios));
    form.addEventListener("reset", onReset);
    syncFromRadios();
    return () => {
      radios.forEach((r) => r.removeEventListener("change", syncFromRadios));
      form.removeEventListener("reset", onReset);
    };
  }, []);

  const isFixed = mode === "fixed";
  const needsPerson = isFixed && !value;

  return (
    <div ref={wrapRef} className="anim-field" data-fixed-field data-fixed-active={isFixed ? "" : undefined}>
      <label className="mb-1 block text-xs font-medium text-muted" htmlFor="fixedUserId">
        Pessoa fixa {isFixed ? <span className="text-danger">*</span> : null}
      </label>
      <select
        id="fixedUserId"
        name="fixedUserId"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        disabled={!isFixed}
        aria-label="Pessoa fixa"
        aria-invalid={needsPerson || undefined}
        className={`select w-full transition-opacity ${!isFixed ? "opacity-50" : ""}`}
        data-fixed-user
      >
        <option value="">—</option>
        {eligible.map((e) => (
          <option key={e.id} value={e.id}>{e.name}</option>
        ))}
      </select>
      <p className={`mt-1 text-xs ${needsPerson ? "text-danger" : "text-muted"}`} data-fixed-hint>
        {isFixed
          ? eligible.length === 0
            ? "Nenhuma pessoa elegível ainda. Cadastre e ative um usuário para usar esta regra."
            : needsPerson
              ? "Escolha quem vai receber todo lead novo."
              : "Todo lead novo vai para esta pessoa."
          : "Disponível quando a regra for \u201cSempre a mesma pessoa\u201d."}
      </p>
    </div>
  );
}
