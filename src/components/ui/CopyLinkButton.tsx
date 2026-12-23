"use client";

import { useState } from "react";

// Botão que copia um texto (ex.: link do paciente) para a área de transferência
// e dá retorno visível por alguns segundos. Fallback para navegadores sem a API
// de clipboard: seleciona o texto de um campo oculto e usa execCommand.
export default function CopyLinkButton({
  value,
  label = "Copiar link",
  copiedLabel = "Copiado!",
  className = "btn btn-sm btn-outline",
}: {
  value: string;
  label?: string;
  copiedLabel?: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    // Um caminho relativo (começa com "/") vira URL absoluta no domínio atual,
    // para o link ser útil quando enviado ao paciente.
    const text = value.startsWith("/") ? window.location.origin + value : value;

    // Fallback síncrono: usado quando a API de clipboard não existe OU quando ela
    // rejeita (sem permissão, contexto sem foco, etc.). Retorna true se copiou.
    const legacyCopy = () => {
      try {
        const el = document.createElement("textarea");
        el.value = text;
        el.style.position = "fixed";
        el.style.opacity = "0";
        document.body.appendChild(el);
        el.select();
        const okCopy = document.execCommand("copy");
        document.body.removeChild(el);
        return okCopy;
      } catch {
        return false;
      }
    };

    let done = false;
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        done = true;
      } catch {
        // A API moderna pode recusar; tenta o caminho antigo antes de desistir.
        done = legacyCopy();
      }
    } else {
      done = legacyCopy();
    }

    if (done) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    }
    // Se nem o fallback funcionar, não trava: o link ao lado continua visível
    // para cópia manual.
  }

  return (
    <button
      type="button"
      onClick={copy}
      className={className}
      data-copy-link
      data-copied={copied ? "" : undefined}
      aria-live="polite"
    >
      <span className={copied ? "anim-field" : undefined}>{copied ? copiedLabel : label}</span>
    </button>
  );
}
