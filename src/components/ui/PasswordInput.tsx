"use client";

import { useState } from "react";
import { IconEye, IconEyeOff } from "@/components/icons";

// Campo de senha com botão "mostrar/ocultar". Sem ele, como login e cadastro não têm
// campo de confirmação, um erro de digitação só aparece quando o acesso falha (ou, no
// cadastro, depois de criar a conta) — revelar deixa a pessoa conferir. Encapsula só o
// <input> + o botão; repassa todas as props (name/id/required/value/defaultValue/
// onChange/aria-describedby…), então serve tanto o campo controlado (medidor de força
// do cadastro) quanto o não-controlado (login). No 1º render o type continua
// "password" (show=false), então nada muda para quem já preenche por id/name.
type Props = React.InputHTMLAttributes<HTMLInputElement> & {
  // Classes para o wrapper (posicionamento/margem/largura) quando o <input> ficava
  // dentro de um <label> e carregava mt-1/w-full — assim o espaçamento continua igual.
  wrapperClassName?: string;
};

export function PasswordInput({ className = "input", wrapperClassName = "", ...props }: Props) {
  const [show, setShow] = useState(false);
  return (
    <div className={`relative ${wrapperClassName}`}>
      <input
        {...props}
        type={show ? "text" : "password"}
        className={`${className} pr-11`}
      />
      <button
        type="button"
        onClick={() => setShow((s) => !s)}
        aria-pressed={show}
        aria-label={show ? "Ocultar senha" : "Mostrar senha"}
        title={show ? "Ocultar senha" : "Mostrar senha"}
        className="absolute inset-y-0 right-0 flex items-center rounded-r-lg px-3 text-faint transition-colors hover:text-ink focus-visible:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand"
      >
        {show ? <IconEyeOff className="h-4 w-4" /> : <IconEye className="h-4 w-4" />}
      </button>
    </div>
  );
}
