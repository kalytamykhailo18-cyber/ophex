// In-app help catalog (spec §144 "Ajuda / Como fazer"). Static, bundled content
// so the panel works with zero support and no network. pt-BR, concise how-tos
// scoped by route area. Keep articles short and action-oriented.

export type HelpArticle = { id: string; title: string; steps: string[] };
export type HelpArea = { match: string; label: string; articles: HelpArticle[] };

// Always-available articles, shown under every area and searchable everywhere.
export const HELP_GENERAL: HelpArticle[] = [
  {
    id: "buscar",
    title: "Encontrar um paciente ou conversa",
    steps: [
      "Use o campo de busca no topo da lista de Pacientes para procurar por nome, telefone ou e-mail.",
      "No inbox de Mensagens, a busca filtra as conversas pelo nome do contato.",
    ],
  },
  {
    id: "senha",
    title: "Trocar minha senha",
    steps: [
      "Abra Minha conta no rodapé do menu lateral.",
      "Em Segurança, informe a senha atual e a nova (ao menos 8 caracteres) e salve.",
    ],
  },
  {
    id: "avisos",
    title: "Ver meus avisos",
    steps: [
      "Clique em Avisos (o sino) no menu lateral para ver notificações da sua conta.",
      "Use Marcar todas como lidas para zerar o contador. Ajuste o que notifica em Minha conta > Notificações.",
    ],
  },
];

export const HELP_AREAS: HelpArea[] = [
  {
    match: "/agenda",
    label: "Agenda",
    articles: [
      {
        id: "agendar",
        title: "Marcar uma consulta",
        steps: [
          "Escolha a data na Agenda. No painel Novo agendamento, selecione o profissional.",
          "Só aparecem horários realmente livres daquele profissional no dia. Escolha o paciente e o horário.",
          "Se o serviço exigir pré-pagamento, a consulta entra como aguardando pagamento.",
          "Clique em Agendar. Para repetir, escolha Toda semana ou A cada 2 semanas e o número de ocorrências.",
        ],
      },
      {
        id: "encaixe",
        title: "Encaixar alguém da lista de espera",
        steps: [
          "Na lista de espera, use Encaixar no contato desejado.",
          "O painel abre já vinculado a ele; escolha um horário livre e confirme.",
        ],
      },
      {
        id: "status",
        title: "Confirmar, cancelar ou marcar chegada",
        steps: [
          "Abra a consulta na Agenda para ver as ações do atendimento.",
          "Use Confirmar/Cancelar (o cancelamento pede confirmação) ou a chegada em um toque quando o paciente chega.",
        ],
      },
    ],
  },
  {
    match: "/pacientes",
    label: "Pacientes",
    articles: [
      {
        id: "cadastrar",
        title: "Cadastrar um paciente",
        steps: [
          "Na página Pacientes, preencha Novo paciente: nome e, se tiver, o WhatsApp com DDD.",
          "Com várias clínicas, escolha a clínica. Salve em Cadastrar.",
        ],
      },
      {
        id: "dados",
        title: "Editar dados cadastrais",
        steps: [
          "Abra o paciente e vá à aba Dados.",
          "Ajuste nome, contatos, CPF e convênio. O sistema avisa na hora se um campo estiver inválido.",
        ],
      },
      {
        id: "etiquetas",
        title: "Organizar com etiquetas",
        steps: [
          "No paciente, use o editor de etiquetas para marcar perfis (ex.: VIP, retorno).",
          "Ao remover uma etiqueta por engano, use Desfazer no aviso que aparece.",
        ],
      },
    ],
  },
  {
    match: "/mensagens",
    label: "Mensagens",
    articles: [
      {
        id: "lead",
        title: "Registrar um contato que chegou por telefone",
        steps: [
          "Em Mensagens, use Novo contato e informe nome e telefone.",
          "Ele entra no inbox e segue a regra de distribuição configurada.",
        ],
      },
      {
        id: "resolver",
        title: "Assumir, responder e resolver uma conversa",
        steps: [
          "Abra a conversa. Use Assumir para ficar responsável, responda pela caixa de mensagem.",
          "Ao concluir, use Resolver. Você pode adiar (snooze) ou devolver para a fila.",
        ],
      },
    ],
  },
  {
    match: "/financeiro",
    label: "Financeiro",
    articles: [
      {
        id: "cobranca",
        title: "Gerar uma cobrança",
        steps: [
          "Na consulta ou no paciente, gere a cobrança (link de pagamento quando o Asaas estiver conectado).",
          "O status atualiza sozinho quando o pagamento é confirmado pelo provedor.",
        ],
      },
      {
        id: "contas",
        title: "Lançar contas e conciliar",
        steps: [
          "Em Contas e conciliação, lance recebíveis e contas a pagar.",
          "Na aba Conciliação, registre repasses e concilie; use desfazer se registrar errado.",
        ],
      },
    ],
  },
  {
    match: "/automacoes",
    label: "Automações",
    articles: [
      {
        id: "criar",
        title: "Criar uma automação",
        steps: [
          "Em Automações, use um modelo pronto ou crie em branco.",
          "Defina o gatilho, as condições e as saídas (mensagem, tarefa). Ative quando estiver pronta.",
        ],
      },
      {
        id: "lembretes",
        title: "Ajustar lembretes de consulta",
        steps: [
          "Em Automações > Lembretes, defina quando lembrar e ajuste por serviço.",
          "Salve a regra. Os envios respeitam o fuso da clínica.",
        ],
      },
    ],
  },
  {
    match: "/ia",
    label: "Inteligência",
    articles: [
      {
        id: "agente",
        title: "Publicar um agente de IA",
        steps: [
          "Em Inteligência > Agentes, crie a partir de um modelo e ajuste o rascunho.",
          "Publique para que ele atenda; o canal precisa estar atribuído a esse agente.",
        ],
      },
      {
        id: "conhecimento",
        title: "Alimentar a base de conhecimento",
        steps: [
          "Em Conhecimento, crie uma coleção e adicione texto, FAQ, links ou arquivos.",
          "Indexe as fontes e vincule a coleção aos agentes que devem usá-la.",
        ],
      },
    ],
  },
  {
    match: "/relatorios",
    label: "Relatórios",
    articles: [
      {
        id: "montar",
        title: "Montar um relatório",
        steps: [
          "Em Relatórios, use Novo relatório, escolha o tipo e o período.",
          "Atualize a prévia, salve e fixe os que acompanha com frequência.",
        ],
      },
    ],
  },
  {
    match: "/configuracoes",
    label: "Configurações",
    articles: [
      {
        id: "servicos",
        title: "Cadastrar serviços e preços",
        steps: [
          "Em Configurações > Serviços, informe nome, duração e preço.",
          "Defina a regra de pré-pagamento e quais profissionais realizam o serviço.",
        ],
      },
      {
        id: "equipe",
        title: "Adicionar alguém da equipe",
        steps: [
          "Em Configurações > Usuários, use Adicionar membro.",
          "Informe nome, e-mail e uma senha provisória (mín. 8), e escolha o cargo.",
        ],
      },
      {
        id: "disponibilidade",
        title: "Definir horários de atendimento",
        steps: [
          "Em Configurações > Disponibilidade, crie janelas de atendimento por profissional.",
          "Adicione bloqueios, feriados e salas. A Agenda passa a oferecer só horários possíveis.",
        ],
      },
    ],
  },
];

/** The best-matching area for a route (longest prefix), or null. */
export function helpAreaForPath(path: string): HelpArea | null {
  let best: HelpArea | null = null;
  for (const area of HELP_AREAS) {
    if ((path === area.match || path.startsWith(area.match + "/") || path.startsWith(area.match)) && (!best || area.match.length > best.match.length)) {
      best = area;
    }
  }
  return best;
}

/** Every article with its area label, for cross-area search. */
export function allHelpArticles(): { area: string; article: HelpArticle }[] {
  const out: { area: string; article: HelpArticle }[] = [];
  for (const a of HELP_AREAS) for (const article of a.articles) out.push({ area: a.label, article });
  for (const article of HELP_GENERAL) out.push({ area: "Geral", article });
  return out;
}
