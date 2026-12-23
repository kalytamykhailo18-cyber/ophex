import LegalDoc, { type LegalSection } from "@/components/marketing/LegalDoc";

export const metadata = {
  title: "Política de Privacidade — MedFlow",
  description:
    "Como a MedFlow trata dados pessoais e dados de saúde, em conformidade com a Lei Geral de Proteção de Dados (LGPD).",
};

const UPDATED = "11 de dezembro de 2026";

const SECTIONS: LegalSection[] = [
  {
    id: "introducao",
    heading: "Quem somos e o objetivo desta política",
    blocks: [
      "A MedFlow é uma plataforma de gestão para clínicas e consultórios que reúne prontuário, agenda, atendimento, pagamentos e automações. Esta Política de Privacidade explica como tratamos dados pessoais ao operar a plataforma, em conformidade com a Lei nº 13.709/2018 (Lei Geral de Proteção de Dados Pessoais, a LGPD).",
      "Ao utilizar a plataforma, você declara estar ciente das práticas descritas aqui. Este documento é um modelo e deve ser revisado pela clínica contratante em conjunto com a sua assessoria jurídica antes da publicação definitiva.",
    ],
  },
  {
    id: "definicoes",
    heading: "Definições",
    blocks: [
      "Para facilitar a leitura, adotamos os termos da LGPD:",
      [
        "Titular: a pessoa natural a quem os dados pessoais se referem (por exemplo, um paciente ou um usuário da plataforma).",
        "Dado pessoal: informação relacionada a pessoa natural identificada ou identificável.",
        "Dado pessoal sensível: dado sobre saúde, entre outros, que recebe proteção reforçada.",
        "Controlador: quem toma as decisões sobre o tratamento dos dados.",
        "Operador: quem trata os dados em nome do controlador.",
        "Encarregado (DPO): pessoa indicada para atuar como canal de comunicação entre controlador, titulares e a autoridade nacional.",
      ],
    ],
  },
  {
    id: "papeis",
    heading: "Papéis: controlador e operador",
    blocks: [
      "No tratamento dos dados dos pacientes inseridos na plataforma, a clínica contratante atua como controladora: é ela quem decide quais dados coleta, com qual finalidade e por quanto tempo. A MedFlow atua como operadora, tratando esses dados estritamente conforme as instruções da clínica e o contrato firmado.",
      "Em relação aos dados dos próprios usuários da plataforma (a equipe da clínica) e aos dados de cadastro e cobrança da conta, a MedFlow atua como controladora, na medida necessária para prestar e faturar o serviço.",
    ],
  },
  {
    id: "dados-coletados",
    heading: "Dados que tratamos",
    blocks: [
      "A depender do uso, a plataforma trata as seguintes categorias de dados:",
      [
        "Dados de conta e equipe: nome, e-mail, função, registro profissional e credenciais de acesso.",
        "Dados de pacientes inseridos pela clínica: identificação, contato, histórico clínico, evolução, diagnósticos, exames e demais informações do prontuário.",
        "Dados de atendimento: mensagens trocadas nos canais conectados, agendamentos e interações no funil.",
        "Dados financeiros: cobranças, meios de pagamento e situação de quitação, com os dados sensíveis do meio de pagamento guardados pelos provedores especializados, não pela plataforma.",
        "Dados técnicos: registros de acesso, endereço IP, data e hora das ações, para segurança e auditoria.",
      ],
    ],
  },
  {
    id: "finalidades",
    heading: "Finalidades e bases legais",
    blocks: [
      "Tratamos dados pessoais apenas para finalidades legítimas e informadas, apoiadas nas bases legais da LGPD:",
      [
        "Execução do contrato: disponibilizar e manter os recursos da plataforma contratados pela clínica.",
        "Cumprimento de obrigação legal ou regulatória: guarda de prontuário e registros exigidos por lei.",
        "Legítimo interesse: segurança, prevenção a fraudes, melhoria do serviço e comunicação operacional, sempre respeitando os direitos do titular.",
        "Tutela da saúde: tratamento de dados de saúde por profissionais em benefício do paciente.",
        "Consentimento: quando aplicável, para finalidades específicas que o exijam, podendo ser revogado a qualquer momento.",
      ],
    ],
  },
  {
    id: "dados-sensiveis",
    heading: "Dados de saúde",
    blocks: [
      "Dados de saúde são sensíveis e recebem proteção reforçada. Na plataforma, eles são tratados para a tutela da saúde do paciente, por profissionais sujeitos ao dever de sigilo, e no âmbito da relação entre a clínica e o paciente.",
      "O acesso a esses dados é restrito por função: cada pessoa da equipe enxerga apenas o que a sua permissão autoriza, e cada clínica enxerga apenas os seus próprios pacientes. O isolamento entre clínicas é aplicado em cada leitura e gravação.",
    ],
  },
  {
    id: "compartilhamento",
    heading: "Compartilhamento e operadores auxiliares",
    blocks: [
      "Não vendemos dados pessoais. O compartilhamento ocorre apenas quando necessário para prestar o serviço, com operadores auxiliares contratados sob obrigações de confidencialidade e segurança, nas seguintes categorias:",
      [
        "Infraestrutura e hospedagem em nuvem, para armazenar e processar os dados da plataforma.",
        "Provedores de mensageria, para o envio e recebimento de mensagens nos canais conectados pela clínica.",
        "Provedores de pagamento, para processar cobranças e repasses.",
        "Provedores de modelos de processamento de linguagem, para os recursos de apoio automatizado, quando ativados pela clínica, recebendo apenas o trecho necessário à tarefa.",
      ],
      "Também podemos compartilhar dados para cumprir ordem de autoridade competente ou obrigação legal.",
    ],
  },
  {
    id: "transferencia",
    heading: "Transferência internacional",
    blocks: [
      "Alguns dos operadores auxiliares podem processar dados fora do Brasil. Nesses casos, adotamos salvaguardas para garantir um nível de proteção compatível com a LGPD, como cláusulas contratuais específicas e a seleção de fornecedores com práticas de segurança reconhecidas.",
    ],
  },
  {
    id: "seguranca",
    heading: "Segurança da informação",
    blocks: [
      "Empregamos medidas técnicas e organizacionais para proteger os dados contra acessos não autorizados e situações acidentais ou ilícitas:",
      [
        "Controle de acesso por função e isolamento de dados por clínica.",
        "Criptografia em trânsito e armazenamento protegido de credenciais e segredos.",
        "Registros de auditoria das ações sensíveis e dos acessos a prontuário.",
        "Revisão contínua de práticas de segurança e resposta a incidentes.",
      ],
      "Nenhum sistema é totalmente imune a riscos. Em caso de incidente de segurança relevante, atuaremos conforme a LGPD e apoiaremos a clínica na comunicação aos titulares e à autoridade nacional, quando cabível.",
    ],
  },
  {
    id: "retencao",
    heading: "Retenção e eliminação",
    blocks: [
      "Os dados são mantidos pelo tempo necessário às finalidades informadas e aos prazos legais aplicáveis, em especial os prazos de guarda de prontuário. A clínica, como controladora, define as suas políticas de retenção na própria plataforma.",
      "Encerrado o contrato ou atingida a finalidade, os dados são eliminados ou anonimizados, ressalvadas as hipóteses de guarda obrigatória previstas em lei.",
    ],
  },
  {
    id: "direitos",
    heading: "Direitos do titular",
    blocks: [
      "A LGPD assegura ao titular, entre outros, os seguintes direitos:",
      [
        "Confirmação da existência de tratamento e acesso aos dados.",
        "Correção de dados incompletos, inexatos ou desatualizados.",
        "Anonimização, bloqueio ou eliminação de dados desnecessários ou tratados em desconformidade com a lei.",
        "Portabilidade dos dados e informação sobre o compartilhamento.",
        "Revogação do consentimento e informação sobre as consequências da negativa.",
      ],
      "Como os dados dos pacientes são controlados pela clínica, pedidos relativos a esses dados devem ser dirigidos à clínica responsável, que poderá contar com o apoio da plataforma para atendê-los.",
    ],
  },
  {
    id: "cookies",
    heading: "Cookies e tecnologias semelhantes",
    blocks: [
      "Utilizamos cookies estritamente necessários para autenticar a sessão e manter a plataforma funcionando com segurança. Cookies não essenciais, quando existirem, dependem da sua escolha. Você pode gerenciar cookies nas configurações do seu navegador, ciente de que a desativação de cookies essenciais pode comprometer o acesso.",
    ],
  },
  {
    id: "contato",
    heading: "Encarregado e contato",
    blocks: [
      "Para exercer direitos, tirar dúvidas ou falar sobre esta política, entre em contato com o nosso canal de privacidade pelo e-mail privacidade@medflow.com.br. Solicitações relativas a dados de pacientes serão encaminhadas à clínica controladora quando for o caso.",
    ],
  },
  {
    id: "alteracoes",
    heading: "Alterações desta política",
    blocks: [
      "Esta política pode ser atualizada para refletir mudanças na plataforma ou na legislação. A data da última atualização fica indicada no topo deste documento. Alterações relevantes serão comunicadas pelos canais usuais da plataforma.",
    ],
  },
];

export default function PrivacidadePage() {
  return (
    <LegalDoc
      eyebrow="Privacidade e LGPD"
      title="Política de Privacidade"
      updated={UPDATED}
      intro="Esta política descreve como a MedFlow coleta, utiliza, compartilha e protege dados pessoais e dados de saúde, respeitando a Lei Geral de Proteção de Dados (LGPD) e o dever de sigilo próprio da área da saúde."
      sections={SECTIONS}
    />
  );
}
