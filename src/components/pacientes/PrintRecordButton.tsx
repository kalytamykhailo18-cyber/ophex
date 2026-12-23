"use client";

import { IconActivity } from "@/components/icons";

// Imprimir/exportar (spec §467). Usa a impressão do navegador — "Salvar como PDF"
// na caixa de impressão cobre o "exportar" sem depender de um gerador de PDF no
// servidor. O cromo do app some via @media print (data-app-chrome/.no-print); só
// o conteúdo clínico vai para a folha. O próprio botão é no-print.
export default function PrintRecordButton({
  label = "Imprimir",
  className = "btn btn-sm btn-outline",
}: {
  label?: string;
  className?: string;
}) {
  return (
    <button type="button" onClick={() => window.print()} className={`${className} no-print`} data-print-record>
      <IconActivity className="h-4 w-4" />
      {label}
    </button>
  );
}
