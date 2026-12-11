import Link from "next/link";
import { requireUser, requireCap } from "@/lib/guard";
import PageHeader from "@/components/PageHeader";
import { IconShield, IconUsers, IconActivity, IconArrowRight, IconCalendar, IconWallet, IconHeart, IconGlobe, IconGrid, IconFunnel, IconMessage, IconBolt, IconLock } from "@/components/icons";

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
      href: "/configuracoes/equipes",
      title: "Equipes e setores",
      desc: "Agrupe pessoas por setor para organizar o atendimento e a distribuição.",
      Icon: IconUsers,
    },
    {
      href: "/configuracoes/campos",
      title: "Campos personalizados",
      desc: "Adicione campos do seu jeito ao cadastro do contato, sem programar.",
      Icon: IconGrid,
    },
    {
      href: "/configuracoes/funil",
      title: "Funis e etapas",
      desc: "Modele o funil do CRM: etapas, cores, tipos de ganho e perda, ordem e regras.",
      Icon: IconFunnel,
    },
    {
      href: "/configuracoes/papeis",
      title: "Papéis e permissões",
      desc: "Crie papéis personalizados e escolha exatamente o que cada um acessa.",
      Icon: IconShield,
    },
    {
      href: "/configuracoes/permissoes",
      title: "Matriz de permissões",
      desc: "Referência do que cada papel padrão acessa, módulo a módulo.",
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
      href: "/configuracoes/convenios",
      title: "Convênios",
      desc: "Operadoras de saúde e planos aceitos pela clínica, para cobrança por convênio.",
      Icon: IconWallet,
    },
    {
      href: "/configuracoes/modelos-documentos",
      title: "Modelos de documentos",
      desc: "Modelos editáveis de atestados, declarações e relatórios para o prontuário.",
      Icon: IconShield,
    },
    {
      href: "/configuracoes/estoque",
      title: "Estoque e materiais",
      desc: "Saldo dos materiais, entradas e saídas, alertas de nível mínimo e consumo dos procedimentos.",
      Icon: IconGrid,
    },
    {
      href: "/configuracoes/distribuicao",
      title: "Distribuição de leads",
      desc: "Defina como cada novo contato do inbox é atribuído: manual, rodízio ou pessoa fixa.",
      Icon: IconMessage,
    },
    {
      href: "/configuracoes/respostas",
      title: "Respostas rápidas",
      desc: "Mensagens prontas para o inbox, com variáveis e atalhos, compartilhadas ou pessoais.",
      Icon: IconMessage,
    },
    {
      href: "/configuracoes/integracoes",
      title: "Canais e integrações",
      desc: "Conecte WhatsApp, Instagram, e-mail, Google Agenda, Meta, Asaas e Stripe, com status honesto de cada um.",
      Icon: IconBolt,
    },
    {
      href: "/configuracoes/asaas",
      title: "Pagamentos (Asaas)",
      desc: "Conecte a conta Asaas da clínica para cobrar pacientes por Pix, boleto e cartão. Teste em sandbox antes de ir para produção.",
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
      href: "/configuracoes/importar",
      title: "Importar dados",
      desc: "Traga pacientes, serviços e profissionais de uma planilha CSV, com mapeamento e deduplicação.",
      Icon: IconGrid,
    },
    {
      href: "/configuracoes/auditoria",
      title: "Auditoria",
      desc: "Veja mudanças de acesso e tentativas de acesso negadas.",
      Icon: IconActivity,
    },
    {
      href: "/configuracoes/lgpd",
      title: "LGPD e dados do titular",
      desc: "Consentimento, exportação dos dados de uma pessoa, anonimização e retenção por tipo de dado.",
      Icon: IconLock,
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
