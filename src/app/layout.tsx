import type { Metadata } from "next";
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
