import Link from "next/link";
import { requireUser, requireCap } from "@/lib/guard";
import { hasCap } from "@/lib/rbac";
import { canManageStock } from "@/lib/stock";
import { canManageIntegrations } from "@/lib/integrations";
import PageHeader from "@/components/PageHeader";
import { IconShield, IconUsers, IconActivity, IconArrowRight, IconCalendar, IconWallet, IconHeart, IconGlobe, IconGrid, IconFunnel, IconMessage, IconBolt, IconLock } from "@/components/icons";

export const metadata = { title: "Administração" };

type Card = { href: string; title: string; desc: string; Icon: (p: { className?: string }) => React.ReactNode; color: string; show?: boolean };

export default async function ConfiguracoesPage() {
  const user = await requireUser();
  await requireCap(user, "settings.view");

  // Visibilidade de cada cartão casada com a GUARDA REAL do destino (regra no-orphan):
  // vários destinos exigem mais que settings.view (uma cap extra ou um papel-base), e
  // um papel PERSONALIZADO com settings.view sobre base estreita veria cartões que dão
  // 403. Os papéis-padrão com settings.view (owner/admin) passam em TODOS os predicados
  // abaixo, então veem todos os cartões — zero regressão; só escondemos de quem o
  // destino de fato recusaria. `show !== false` mantém visível tudo que não gatei.
  const isOwnerAdmin = user.role === "owner" || user.role === "admin";
  const isMgmt = isOwnerAdmin || user.role === "manager";
  const hasAgenda = hasCap(user.capabilities, "agenda.view");
  const hasInbox = hasCap(user.capabilities, "inbox.view");

  // Agrupado por tema (espelha os grupos nomeados no subtítulo): 21 cartões num
  // grid plano eram difíceis de varrer. Cada seção reúne áreas afins, como no hub
  // de Relatórios.
  const sections: { title: string; cards: Card[] }[] = [
    {
      title: "Clínica, equipe e acessos",
      cards: [
        { href: "/configuracoes/clinica", title: "Perfil da clínica", desc: "Nome, marca, contato, endereço, horário de funcionamento e páginas públicas.", Icon: IconGlobe, color: "#0284c7" },
        { href: "/configuracoes/usuarios", title: "Equipe", desc: "Adicione pessoas, defina o cargo e o acesso de cada uma.", Icon: IconUsers, color: "#0891b2" },
        { href: "/configuracoes/equipes", title: "Equipes e setores", desc: "Agrupe pessoas por setor para organizar o atendimento e a distribuição.", Icon: IconUsers, color: "#0e7490" },
        { href: "/configuracoes/profissionais", title: "Profissionais", desc: "Especialidade, serviços, cor na agenda e estado de cada profissional.", Icon: IconHeart, color: "#e11d48", show: hasAgenda && isOwnerAdmin },
        { href: "/configuracoes/papeis", title: "Papéis e permissões", desc: "Crie papéis personalizados e escolha exatamente o que cada um acessa.", Icon: IconShield, color: "#475569" },
        { href: "/configuracoes/permissoes", title: "Matriz de permissões", desc: "Referência do que cada papel padrão acessa, módulo a módulo.", Icon: IconShield, color: "#64748b" },
      ],
    },
    {
      title: "CRM e atendimento",
      cards: [
        { href: "/configuracoes/funil", title: "Funis e etapas", desc: "Modele o funil do CRM: etapas, cores, tipos de ganho e perda, ordem e regras.", Icon: IconFunnel, color: "#c026d3" },
        { href: "/configuracoes/campos", title: "Campos personalizados", desc: "Adicione campos do seu jeito ao cadastro do contato, sem programar.", Icon: IconGrid, color: "#7c3aed" },
        { href: "/configuracoes/distribuicao", title: "Distribuição de leads", desc: "Defina como cada novo contato do inbox é atribuído: manual, rodízio ou pessoa fixa.", Icon: IconMessage, color: "#2563eb" },
        { href: "/configuracoes/respostas", title: "Respostas rápidas", desc: "Mensagens prontas para o inbox, com variáveis e atalhos, compartilhadas ou pessoais.", Icon: IconMessage, color: "#0284c7", show: hasInbox },
      ],
    },
    {
      title: "Serviços, convênios e estoque",
      cards: [
        { href: "/configuracoes/servicos", title: "Serviços e procedimentos", desc: "Catálogo do que a clínica oferece: duração, preço e regra de pagamento.", Icon: IconWallet, color: "#15935f", show: hasAgenda && isMgmt },
        { href: "/configuracoes/convenios", title: "Convênios", desc: "Operadoras de saúde e planos aceitos pela clínica, para cobrança por convênio.", Icon: IconWallet, color: "#0d9488", show: isMgmt },
        { href: "/configuracoes/estoque", title: "Estoque e materiais", desc: "Saldo dos materiais, entradas e saídas, alertas de nível mínimo e consumo dos procedimentos.", Icon: IconGrid, color: "#ea580c", show: canManageStock(user) },
      ],
    },
    {
      title: "Canais, integrações e pagamentos",
      cards: [
        { href: "/configuracoes/integracoes", title: "Canais e integrações", desc: "Conecte WhatsApp, Instagram, e-mail, Google Agenda, Meta, Asaas e Stripe, com status honesto de cada um.", Icon: IconBolt, color: "#d97706", show: canManageIntegrations(user.role) },
        { href: "/configuracoes/asaas", title: "Pagamentos (Asaas)", desc: "Conecte a conta Asaas da clínica para cobrar pacientes por Pix, boleto e cartão. Teste em sandbox antes de ir para produção.", Icon: IconWallet, color: "#059669", show: canManageIntegrations(user.role) },
      ],
    },
    {
      title: "Agenda e prontuário",
      cards: [
        { href: "/configuracoes/disponibilidade", title: "Disponibilidade", desc: "Defina os horários de atendimento e bloqueios de cada profissional.", Icon: IconCalendar, color: "#4f46e5", show: hasAgenda && isMgmt },
        { href: "/configuracoes/modelos-clinicos", title: "Modelos clínicos", desc: "Monte, sem programar, os modelos de atendimento, os sinais vitais e os favoritos de cada especialidade.", Icon: IconActivity, color: "#dc2626" },
        { href: "/configuracoes/modelos-documentos", title: "Modelos de documentos", desc: "Modelos editáveis de atestados, declarações e relatórios para o prontuário.", Icon: IconShield, color: "#6366f1", show: isMgmt },
      ],
    },
    {
      title: "Dados e conformidade",
      cards: [
        { href: "/configuracoes/importar", title: "Importar dados", desc: "Traga pacientes, serviços e profissionais de uma planilha CSV, com mapeamento e deduplicação.", Icon: IconGrid, color: "#7c3aed" },
        { href: "/configuracoes/auditoria", title: "Auditoria", desc: "Trilha completa das ações: acessos, agenda, financeiro, prontuário, LGPD e IA, com filtro por categoria, data e busca.", Icon: IconActivity, color: "#b7791f" },
        { href: "/configuracoes/lgpd", title: "LGPD e dados do titular", desc: "Consentimento, exportação dos dados de uma pessoa, anonimização e retenção por tipo de dado.", Icon: IconLock, color: "#334155" },
      ],
    },
  ];

  return (
    <div className="stagger">
      <PageHeader Icon={IconShield} iconColor="#475569" title="Administração" subtitle="Configure a clínica: equipe e acessos, funis, serviços e convênios, canais e pagamentos, modelos clínicos, importação, auditoria e LGPD." />
      <div className="space-y-8">
        {sections
          .map((section) => ({ ...section, cards: section.cards.filter((c) => c.show !== false) }))
          .filter((section) => section.cards.length > 0)
          .map((section, i) => (
          <section key={section.title} aria-labelledby={`cfg-sec-${i}`}>
            <h2 id={`cfg-sec-${i}`} className="mb-3 text-xs font-semibold uppercase tracking-wide text-faint">{section.title}</h2>
            <div className="stagger-cards grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {section.cards.map((c) => (
                <Link
                  key={c.href}
                  href={c.href}
                  className="card card-hover card-pad group flex items-start gap-4"
                >
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl transition-transform duration-200 ease-out group-hover:scale-105" style={{ backgroundColor: `${c.color}1a`, color: c.color }}>
                    <c.Icon className="h-5 w-5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-ink">{c.title}</h3>
                      <IconArrowRight className="h-4 w-4 shrink-0 text-faint transition-all duration-150 group-hover:translate-x-0.5 group-hover:text-brand" />
                    </div>
                    <p className="mt-1 text-sm text-muted">{c.desc}</p>
                  </div>
                </Link>
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
