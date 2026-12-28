"use client";

import { useFormStatus } from "react-dom";
import { Spinner } from "@/components/ui/SubmitButton";

// Cartão de preferência de roteamento. Fica dentro do seu próprio <form action={applyRoutingPreset}>,
// então o useFormStatus reflete apenas o envio DESTE cartão. Enquanto aplica, troca o selo "atual"
// por um indicador girando, esmaece e trava o clique (evita reenvio e dá retorno imediato).
export default function RoutingPresetButton({
  label,
  hint,
  active,
  presetKey,
}: {
  label: string;
  hint: string;
  active: boolean;
  presetKey?: string;
}) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      aria-busy={pending || undefined}
      aria-pressed={active}
      data-preset={presetKey}
      data-preset-active={active ? "" : undefined}
      data-pending={pending ? "" : undefined}
      className={`w-full rounded-xl border p-4 text-left shadow-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:cursor-wait ${
        active ? "border-[1.5px] border-brand bg-brand-50" : "border-line bg-surface hover:border-brand hover:bg-brand-50/40"
      } ${pending ? "opacity-70" : ""}`}
    >
      <span className="flex items-center gap-2 text-sm font-semibold">
        {label}
        {pending ? (
          <Spinner />
        ) : active ? (
          <span className="rounded bg-brand-100 px-1.5 py-0.5 text-xs text-brand">atual</span>
        ) : null}
      </span>
      <span className="mt-1 block text-xs text-muted">{hint}</span>
    </button>
  );
}
