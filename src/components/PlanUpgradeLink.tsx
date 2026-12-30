import Link from "next/link";
import type { ReactNode } from "react";

// Link para a tela de Assinatura que respeita a regra no-orphan: /configuracoes/assinatura
// exige a capability billing.manage, e papéis como admin NÃO a têm por padrão (rbac.ts).
// Então só vira link clicável para quem pode de fato trocar o plano; para os demais
// renderiza o MESMO texto sem link, para a afordância não levar a uma página sem permissão.
// Casos de "limite atingido" com orientação extra ("peça a quem cuida da assinatura")
// seguem inline nas próprias telas; aqui cobrimos as menções informativas de plano.
export function PlanUpgradeLink({
  canUpgrade,
  children,
  className,
}: {
  canUpgrade: boolean;
  children: ReactNode;
  className?: string;
}) {
  if (canUpgrade) {
    return (
      <Link href="/configuracoes/assinatura" className={className ?? "link font-semibold"}>
        {children}
      </Link>
    );
  }
  return <span className="font-medium">{children}</span>;
}
