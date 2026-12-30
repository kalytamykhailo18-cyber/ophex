import { ImageResponse } from "next/og";

// §13 (cross-cutting, instalável no celular): ícone de "Adicionar à Tela de
// Início" do iOS. O iOS ignora o manifesto (icon.svg/manifest.ts cobrem o
// Android) e usa ESTE apple-touch-icon; sem ele, a tela inicial do iPhone salva
// um recorte da página em vez do ícone da marca — e o push no iOS Safari (16.4+)
// SÓ funciona a partir de um PWA instalado na tela inicial, então um ícone próprio
// é parte de ter o push utilizável no iPhone. PNG (ImageResponse) porque o iOS não
// usa SVG de forma confiável para o apple-touch-icon. Espelha o monograma de icon.svg.
export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#22385d",
          borderRadius: 40,
        }}
      >
        <div
          style={{
            width: 108,
            height: 108,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            borderRadius: 9999,
            border: "12px solid #ffffff",
          }}
        >
          <div style={{ width: 34, height: 34, borderRadius: 9999, background: "#0ea5a4" }} />
        </div>
      </div>
    ),
    { ...size },
  );
}
