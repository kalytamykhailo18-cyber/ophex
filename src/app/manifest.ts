import type { MetadataRoute } from "next";

// §13 (transversal) — Manifesto do app web, para a clínica instalar o Ophex na
// tela inicial do celular/tablet e usar os fluxos centrais (inbox, agenda, cartão
// do paciente, cobrança, prontuário) em tela cheia, como um app. É também o
// pré-requisito do push no celular (que exige um app instalável + service worker);
// este manifesto NÃO promete push — só torna o app instalável. Sem dark mode, então
// theme/background seguem a identidade (navy #22385d sobre o canvas claro).
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Ophex — gestão para clínicas",
    short_name: "Ophex",
    description: "Plataforma de gestão para clínicas e consultórios.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    lang: "pt-BR",
    dir: "ltr",
    background_color: "#eceff7",
    theme_color: "#22385d",
    icons: [
      // SVG escala para qualquer densidade; "maskable" permite o recorte adaptativo
      // do Android sem cortar o conteúdo (o ícone já tem margem interna no viewBox).
      { src: "/icon.svg", type: "image/svg+xml", sizes: "any", purpose: "any" },
      { src: "/icon.svg", type: "image/svg+xml", sizes: "any", purpose: "maskable" },
    ],
  };
}
