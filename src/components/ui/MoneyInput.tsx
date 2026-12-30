"use client";

import { useId, useRef, useState } from "react";
import { parseAmountCents } from "@/lib/format";
import { FieldError } from "@/components/ui/FieldError";

/**
 * Campo de valor (BRL) com validação inline e pré-envio (§60/§54). Aceita o
 * formato brasileiro (vírgula decimal, ponto de milhar) via parseAmountCents, o
 * MESMO parser do servidor, então o que passa aqui é exatamente o que o servidor
 * aceita. Bloqueia o envio nativo com setCustomValidity quando o valor não é um
 * número maior que zero — antes, as formas de lançamento financeiro (recebível
 * manual, conta a pagar, repasse) eram `<form action={voidAction}>` de
 * progressive-enhancement: um "0,00" / "abc" / "-5" passava pelo `required` do
 * browser (campo de texto), o servidor fazia parseAmountCents <= 0 e retornava
 * em silêncio — sem linha criada e SEM aviso, deixando o usuário no escuro.
 * Mantém a forma de servidor (sem converter para useActionState) e fecha o furo
 * no cliente, onde o input é construído.
 */
export default function MoneyInput({
  name,
  required = true,
  placeholder = "0,00",
  className = "input",
  defaultValue = "",
}: {
  name: string;
  required?: boolean;
  placeholder?: string;
  className?: string;
  defaultValue?: string;
}) {
  const [value, setValue] = useState(defaultValue);
  const [touched, setTouched] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const errId = useId();

  // Mensagem de erro para o valor atual (vazio é tratado pelo `required`).
  function validityMessage(v: string): string {
    if (!v.trim()) return "";
    const cents = parseAmountCents(v);
    if (!Number.isFinite(cents) || cents <= 0) return "Informe um valor maior que zero.";
    return "";
  }

  const msg = validityMessage(value);
  // Reflete no input para o bloqueio nativo de envio (a bolha do browser aparece
  // mesmo em form de servidor). `required` cobre o vazio.
  function sync(v: string) {
    setValue(v);
    ref.current?.setCustomValidity(validityMessage(v));
  }

  return (
    <>
      <input
        ref={ref}
        name={name}
        value={value}
        required={required}
        inputMode="decimal"
        placeholder={placeholder}
        className={className}
        aria-invalid={touched && msg ? true : undefined}
        aria-describedby={touched && msg ? errId : undefined}
        onChange={(e) => sync(e.target.value)}
        onBlur={() => setTouched(true)}
      />
      <FieldError id={errId} message={touched ? msg : undefined} />
    </>
  );
}
