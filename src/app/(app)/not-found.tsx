import Link from "next/link";
import { IconSearch, IconArrowLeft } from "@/components/icons";

// Página "não encontrado" dentro do app (spec §134). Vários registros ([id] de
// paciente, consulta, automação, campanha, agente...) chamam notFound() quando o
// recurso não existe ou não pertence ao tenant. Sem este arquivo o Next mostrava a
// tela 404 padrão (sem estilo, em inglês) — aqui trocamos só a área de conteúdo por
// uma mensagem clara; o menu lateral e o topo seguem visíveis (vêm do layout).
export default function AppNotFound() {
  return (
    <div className="mx-auto max-w-lg py-12">
      <div className="empty">
        <span className="mb-2 flex h-10 w-10 items-center justify-center rounded-full bg-surface-2 text-muted">
          <IconSearch className="h-5 w-5" />
        </span>
        <p className="text-sm font-medium text-ink">Não encontramos o que você procurava</p>
        <p className="mt-1 text-xs text-muted">
          O item pode ter sido removido, ou o link está desatualizado. O restante do sistema continua funcionando pelo menu ao lado.
        </p>
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          <Link href="/dashboard" className="btn btn-primary"><IconArrowLeft className="h-4 w-4" /> Voltar ao início</Link>
        </div>
      </div>
    </div>
  );
}
