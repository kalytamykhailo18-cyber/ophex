import Link from "next/link";
import { requireUser } from "@/lib/guard";
import { hasCap } from "@/lib/rbac";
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
  // Nome e e-mail são geridos no cadastro de usuários (não editáveis aqui). Em vez
  // de deixar os campos "mortos" sem explicação, mostramos o caminho conforme o papel:
  // quem administra a equipe (settings.view, exigido pela tela de Equipe) recebe o
  // link; os demais sabem a quem pedir. Regra RBAC-UX-clarity + no-orphan.
  const canManageTeam = hasCap(user.capabilities, "settings.view");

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
        <p className="border-t border-line pt-2 text-xs text-faint">
          {canManageTeam ? (
            <>
              Para alterar nome ou e-mail, use a{" "}
              <Link href="/configuracoes/usuarios" className="link font-medium">Equipe</Link>. A senha você troca abaixo.
            </>
          ) : (
            "Nome e e-mail são definidos pelo administrador da clínica. A senha você troca abaixo."
          )}
        </p>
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
