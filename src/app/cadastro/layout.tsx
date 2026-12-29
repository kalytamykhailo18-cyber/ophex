import type { Metadata } from "next";

// A página de cadastro é um client component ("use client"), e client components
// não podem exportar `metadata` — sem isto a aba mostrava só "Ophex". Este layout
// de rota (server component) define o título, que resolve contra o template do
// layout raiz ("%s · Ophex") → "Criar conta · Ophex", mantendo abas/histórico
// distinguíveis sem tocar no formulário client.
export const metadata: Metadata = { title: "Criar conta" };

export default function CadastroLayout({ children }: { children: React.ReactNode }) {
  return children;
}
