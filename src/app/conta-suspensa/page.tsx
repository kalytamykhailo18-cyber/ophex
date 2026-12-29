import { redirect } from "next/navigation";
import { requireUser } from "@/lib/guard";
import { tenantSuspended } from "@/lib/entitlements";
import { logoutAction } from "@/lib/actions/auth";
import { IconAlert } from "@/components/icons";
import { SubmitButton } from "@/components/ui/SubmitButton";

export const dynamic = "force-dynamic";

export default async function ContaSuspensaPage() {
  const user = await requireUser();
  // Reativada entre a renderização e agora? Volta ao app (evita prender o
  // inquilino nesta tela depois que o operador reativa a conta).
  if (!(await tenantSuspended(user.companyId))) {
    redirect("/dashboard");
  }

  return (
    <div className="anim-pop card card-pad text-center">
      <span className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-danger-50 text-danger">
        <IconAlert className="h-6 w-6" />
      </span>
      <h1 className="font-display text-lg font-extrabold tracking-tight text-ink">Conta suspensa</h1>
      <p className="mt-2 text-sm text-muted">
        O acesso de <span className="font-medium text-ink">{user.companyName}</span> está suspenso no momento.
        Isso costuma acontecer por uma pendência financeira. Seus dados continuam guardados com segurança.
      </p>
      <p className="mt-2 text-sm text-muted">
        Fale com o suporte para regularizar e reativar a conta. Assim que a assinatura for liberada,
        o acesso volta automaticamente.
      </p>
      <div className="mt-6 flex justify-center">
        <form action={logoutAction}>
          <SubmitButton className="btn btn-outline btn-sm" pendingLabel="Saindo...">Sair da conta</SubmitButton>
        </form>
      </div>
    </div>
  );
}
