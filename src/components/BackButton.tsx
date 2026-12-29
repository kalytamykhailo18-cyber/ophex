"use client";

import { useRouter } from "next/navigation";
import { IconArrowLeft } from "@/components/icons";

// Botão "voltar" que retorna à página ANTERIOR de fato (histórico do navegador),
// não a um destino fixo. Só cai no fallbackHref quando não há histórico nesta
// aba (abertura direta do link, novo cartão, recarregar), para não ficar preso.
export default function BackButton({
  fallbackHref,
  label = "Voltar",
  className,
}: {
  fallbackHref: string;
  label?: string;
  className?: string;
}) {
  const router = useRouter();

  const goBack = () => {
    // Navegação programática: aciona a barra de topo (voltar não dispara clique em <a>).
    if (typeof window !== "undefined") window.dispatchEvent(new Event("ophex:nav-start"));
    if (typeof window !== "undefined" && window.history.length > 1) {
      router.back();
    } else {
      router.push(fallbackHref);
    }
  };

  return (
    <button type="button" onClick={goBack} className={className}>
      <IconArrowLeft className="h-4 w-4" />
      {label}
    </button>
  );
}
