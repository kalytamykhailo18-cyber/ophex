import Link from "next/link";
import { IconArrowLeft } from "@/components/icons";

// 404 raiz: para URLs fora do app (ou quando notFound() sobe acima do grupo (app)).
// Renderiza no layout raiz, sem menu lateral, então é uma página centralizada e
// autossuficiente. Substitui a tela 404 padrão do Next (sem estilo, em inglês).
export default function NotFound() {
  return (
    <main className="flex min-h-full items-center justify-center bg-canvas px-4 py-16">
      <div className="w-full max-w-md text-center">
        <p className="text-5xl font-extrabold tracking-tight text-brand">404</p>
        <h1 className="mt-3 text-lg font-semibold text-ink">Página não encontrada</h1>
        <p className="mt-1 text-sm text-muted">
          O endereço não existe ou o link está desatualizado.
        </p>
        <div className="mt-6 flex items-center justify-center">
          {/* Este 404 raiz é visto sobretudo por quem NÃO está logado (URL pública
              digitada errada / link antigo). "Início" aqui é a landing pública (/),
              acessível a todos — mandar para /dashboard jogaria um visitante anônimo
              num desvio para o login. O 404 de dentro do app é que vai p/ /dashboard. */}
          <Link href="/" className="btn btn-primary"><IconArrowLeft className="h-4 w-4" /> Ir para o início</Link>
        </div>
      </div>
    </main>
  );
}
