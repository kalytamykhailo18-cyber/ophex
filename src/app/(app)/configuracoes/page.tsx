import Link from "next/link";
import { requireUser, requireCap } from "@/lib/guard";
import PageHeader from "@/components/PageHeader";
import { IconShield, IconUsers, IconActivity, IconArrowRight, IconCalendar, IconWallet, IconHeart, IconGlobe, IconGrid } from "@/components/icons";

export const metadata = { title: "Administração" };

export default async function ConfiguracoesPage() {
  const user = await requireUser();
  await requireCap(user, "settings.view");

  const cards = [
    {
      href: "/configuracoes/clinica",
      title: "Perfil da clínica",
      desc: "Nome, marca, contato, endereço, horário de funcionamento e páginas públicas.",
      Icon: IconGlobe,
    },
    {
      href: "/configuracoes/usuarios",
      title: "Equipe",
      desc: "Adicione pessoas, defina o cargo e o acesso de cada uma.",
      Icon: IconUsers,
    },
    {
      href: "/configuracoes/campos",
      title: "Campos personalizados",
      desc: "Adicione campos do seu jeito ao cadastro do contato, sem programar.",
      Icon: IconGrid,
    },
    {
      href: "/configuracoes/papeis",
      title: "Papéis e permissões",
      desc: "Crie papéis personalizados e escolha exatamente o que cada um acessa.",
      Icon: IconShield,
    },
    {
      href: "/configuracoes/profissionais",
      title: "Profissionais",
      desc: "Especialidade, serviços, cor na agenda e estado de cada profissional.",
      Icon: IconHeart,
    },
    {
      href: "/configuracoes/servicos",
      title: "Serviços e procedimentos",
      desc: "Catálogo do que a clínica oferece: duração, preço e regra de pagamento.",
      Icon: IconWallet,
    },
    {
      href: "/configuracoes/disponibilidade",
      title: "Disponibilidade",
      desc: "Defina os horários de atendimento e bloqueios de cada profissional.",
      Icon: IconCalendar,
    },
    {
      href: "/configuracoes/modelos-clinicos",
      title: "Modelos clínicos",
      desc: "Monte, sem programar, os modelos de atendimento, os sinais vitais e os favoritos de cada especialidade.",
      Icon: IconActivity,
    },
    {
      href: "/configuracoes/auditoria",
      title: "Auditoria",
      desc: "Veja mudanças de acesso e tentativas de acesso negadas.",
      Icon: IconActivity,
    },
  ];

  return (
    <div>
      <PageHeader title="Administração" subtitle="Gerencie a equipe e as permissões de acesso." />
      <div className="grid gap-4 sm:grid-cols-2">
        {cards.map((c) => (
          <Link
            key={c.href}
            href={c.href}
            className="card card-pad group flex items-start gap-4 transition-all hover:border-brand/40 hover:shadow-[var(--shadow-card)]"
          >
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand">
              <c.Icon className="h-5 w-5" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-ink">{c.title}</h2>
                <IconArrowRight className="h-4 w-4 text-faint transition-transform group-hover:translate-x-0.5 group-hover:text-brand" />
              </div>
              <p className="mt-1 text-sm text-muted">{c.desc}</p>
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}
