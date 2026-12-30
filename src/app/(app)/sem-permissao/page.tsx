import Link from "next/link";
import { requireUser } from "@/lib/guard";
import { landingPathFor } from "@/lib/landing";

export const metadata = { title: "Acesso restrito" };

// Permission-denied screen. Reached when a user opens a module their role does
// not allow. It explains the situation and points back to a page they can use,
// instead of a blank error.
export default async function SemPermissaoPage() {
  const user = await requireUser();
  // Manda de volta para uma área que ESTE usuário consegue abrir — não para
  // /dashboard fixo: um papel personalizado sem dashboard.view voltaria para cá num
  // laço. landingPathFor cai em /conta se nenhuma outra área for permitida.
  const home = landingPathFor(user.capabilities);

  return (
    <div className="stagger mx-auto flex min-h-[60vh] max-w-md flex-col items-center justify-center text-center">
      <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-warn-50 text-warn">
        <svg viewBox="0 0 24 24" fill="none" className="h-7 w-7" aria-hidden="true">
          <rect x="5" y="11" width="14" height="9" rx="2" stroke="currentColor" strokeWidth="1.7" />
          <path d="M8 11V8a4 4 0 0 1 8 0v3" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
        </svg>
      </div>
      <h1 className="font-display text-xl font-bold text-ink">Acesso restrito</h1>
      <p className="mt-2 text-sm text-muted">
        Seu perfil não tem acesso a esta área. Se você acredita que deveria ter, fale com o
        administrador da clínica.
      </p>
      <Link href={home} className="btn btn-primary mt-6">
        Ir para uma área disponível
      </Link>
    </div>
  );
}
