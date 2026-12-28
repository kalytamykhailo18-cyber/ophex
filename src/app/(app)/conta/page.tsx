import Link from "next/link";
import { requireUser } from "@/lib/guard";
import PageHeader from "@/components/PageHeader";
import ChangePasswordForm from "@/components/ChangePasswordForm";
import SignOutOthersForm from "@/components/SignOutOthersForm";

export const metadata = { title: "Minha conta" };

const roleLabel: Record<string, string> = {
  owner: "Dono",
  admin: "Administrador",
  manager: "Gerente",
  doctor: "Médico",
  secretary: "Secretária",
};

export default async function ContaPage() {
  const user = await requireUser();

  return (
    <div className="stagger">
      <PageHeader title="Minha conta" subtitle="Seus dados de acesso." />

      <div className="card card-pad mb-4 max-w-md space-y-1.5">
        <div className="flex justify-between gap-4">
          <span className="text-sm text-muted">Nome</span>
          <span className="text-sm font-medium text-ink">{user.name}</span>
        </div>
        <div className="flex justify-between gap-4">
          <span className="text-sm text-muted">E-mail</span>
          <span className="text-sm font-medium text-ink">{user.email}</span>
        </div>
        <div className="flex justify-between gap-4">
          <span className="text-sm text-muted">Cargo</span>
          <span className="text-sm font-medium text-ink">
            {user.customRoleName || roleLabel[user.role] || user.role}
          </span>
        </div>
      </div>

      <Link href="/conta/notificacoes" className="group card card-hover card-pad mb-4 flex max-w-md items-center justify-between gap-3">
        <span>
          <span className="block text-sm font-semibold text-ink">Notificações</span>
          <span className="block text-xs text-muted">Escolha o que chega até você e por qual canal.</span>
        </span>
        <span className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-brand">
          Abrir <span className="transition-transform duration-150 group-hover:translate-x-0.5">&rarr;</span>
        </span>
      </Link>

      <div className="space-y-4">
        <ChangePasswordForm />
        <SignOutOthersForm />
      </div>
    </div>
  );
}
