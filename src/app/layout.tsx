import type { Metadata, Viewport } from "next";
import { Inter, Montserrat } from "next/font/google";
import "./globals.css";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
  display: "swap",
});

const montserrat = Montserrat({
  variable: "--font-montserrat",
  subsets: ["latin"],
  weight: ["600", "700", "800"],
  display: "swap",
});

export const metadata: Metadata = {
  // Template de título: cada página define só o seu nome e o navegador mostra
  // "<Página> · Ophex"; sem título próprio, a aba mostra "Ophex". Dá abas, histórico
  // e favoritos distinguíveis.
  title: { default: "Ophex", template: "%s · Ophex" },
  description: "Plataforma de gestão para clínicas e consultórios.",
  // Instalável como app na tela inicial do iPhone/iPad (o iOS ignora o manifesto):
  // janela standalone, título e barra de status da marca. Necessário para o push
  // no iOS Safari (16.4+), que só entrega a partir de um PWA instalado.
  appleWebApp: {
    capable: true,
    title: "Ophex",
    statusBarStyle: "default",
  },
};

// Cor da barra do navegador no celular, alinhada ao manifesto (navy da marca) e à
// largura do dispositivo para os fluxos centrais funcionarem bem em tela pequena.
// Sem dark mode neste produto, então uma cor só.
export const viewport: Viewport = {
  themeColor: "#22385d",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="pt-BR"
      className={`${inter.variable} ${montserrat.variable} h-full antialiased`}
    >
      <body className="min-h-full">{children}</body>
    </html>
  );
}
