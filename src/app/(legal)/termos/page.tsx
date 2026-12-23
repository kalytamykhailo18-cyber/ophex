import LegalDoc, { type LegalSection } from "@/components/marketing/LegalDoc";

export const metadata = {
  title: "Termos de Uso — MedFlow",
  description:
    "Condições de uso da plataforma MedFlow: cadastro, planos, responsabilidades, recursos de apoio automatizado e demais regras do serviço.",
};

const UPDATED = "11 de dezembro de 2026";

const SECTIONS: LegalSection[] = [
  {
    id: "aceitacao",
    heading: "Aceitação dos termos",
    blocks: [
      "Estes Termos de Uso regem o acesso e a utilização da plataforma MedFlow. Ao criar uma conta ou utilizar o serviço, a clínica contratante e os seus usuários concordam com estas condições. Caso não concorde, não utilize a plataforma.",
      "Este documento é um modelo e deve ser revisado pela clínica contratante em conjunto com a sua assessoria jurídica antes da publicação definitiva.",
    ],
  },
  {
    id: "servico",
    heading: "Descrição do serviço",
    blocks: [
      "A MedFlow oferece, por meio de assinatura, um conjunto de recursos de gestão para clínicas e consultórios, que pode incluir prontuário eletrônico, agenda, cadastro e funil de pacientes, atendimento por canais conectados, pagamentos, automações e recursos de apoio automatizado.",
      "Os recursos disponíveis variam conforme o plano contratado. Podemos evoluir, ajustar ou descontinuar funcionalidades, buscando preservar a qualidade e a continuidade do serviço.",
    ],
  },
  {
    id: "conta",
    heading: "Cadastro e conta",
    blocks: [
      "O uso da plataforma exige conta com credenciais individuais. Cada usuário é responsável por manter a confidencialidade da sua senha e por todas as ações realizadas na sua conta.",
      "A clínica é responsável por gerenciar os acessos da sua equipe, concedendo e revogando permissões conforme a função de cada pessoa. Credenciais não devem ser compartilhadas.",
    ],
  },
  {
    id: "planos",
    heading: "Planos, pagamento e cancelamento",
    blocks: [
      "A assinatura é cobrada conforme o plano escolhido, de forma recorrente e sem fidelidade, salvo condição diferente acordada em contrato. Os valores e limites de cada plano são informados no momento da contratação.",
      "O não pagamento pode levar à suspensão do acesso após aviso. O cancelamento interrompe as cobranças futuras e pode ser solicitado pelos canais de atendimento, observado o acesso aos dados conforme a Política de Privacidade.",
    ],
  },
  {
    id: "uso-aceitavel",
    heading: "Uso aceitável",
    blocks: [
      "Ao utilizar a plataforma, o cliente e os seus usuários comprometem-se a não:",
      [
        "Violar a lei, direitos de terceiros ou o sigilo profissional.",
        "Inserir dados de pessoas sem a devida base legal ou autorização.",
        "Tentar acessar dados de outra clínica ou burlar os controles de segurança e isolamento.",
        "Sobrecarregar, interferir ou comprometer o funcionamento do serviço.",
        "Utilizar a plataforma para envio de mensagens não solicitadas em desacordo com as regras dos canais conectados.",
      ],
    ],
  },
  {
    id: "dados-cliente",
    heading: "Dados e conteúdo do cliente",
    blocks: [
      "Os dados inseridos pela clínica, incluindo os dados dos pacientes, permanecem de titularidade e responsabilidade da clínica. A MedFlow os trata como operadora, conforme as instruções da clínica e a Política de Privacidade.",
      "Concedemos ao cliente o acesso aos seus dados durante a vigência do contrato e apoiamos a exportação dentro dos recursos disponíveis. Não utilizamos o conteúdo clínico do cliente para finalidades alheias à prestação do serviço.",
    ],
  },
  {
    id: "responsabilidades",
    heading: "Responsabilidades do cliente",
    blocks: [
      "Como controladora dos dados dos pacientes, a clínica é responsável por:",
      [
        "Definir as finalidades e as bases legais do tratamento e informar os seus pacientes.",
        "Obter consentimentos e autorizações quando exigidos.",
        "Manter os dados corretos e gerenciar prazos de retenção e permissões de acesso.",
        "Atender aos pedidos dos titulares relativos aos dados sob o seu controle.",
      ],
    ],
  },
  {
    id: "apoio-automatizado",
    heading: "Recursos de apoio automatizado",
    blocks: [
      "Quando ativados, os recursos de apoio automatizado geram rascunhos, sugestões e resumos a partir das informações disponíveis, com o objetivo de reduzir trabalho manual.",
      "Esses recursos são auxiliares e não substituem o julgamento de um profissional habilitado. Todo conteúdo gerado deve ser revisado e validado por um profissional antes de ser utilizado, especialmente em decisões clínicas, financeiras e de atendimento. A clínica é responsável pelo uso final desse conteúdo.",
    ],
  },
  {
    id: "disponibilidade",
    heading: "Disponibilidade e suporte",
    blocks: [
      "Empenhamo-nos em manter a plataforma disponível e segura, mas o serviço pode passar por manutenções programadas e eventuais interrupções. Quando possível, comunicaremos manutenções com antecedência.",
      "O suporte é prestado pelos canais informados, conforme o plano contratado. Integrações com serviços de terceiros, como mensageria e pagamentos, dependem da disponibilidade e das regras desses serviços.",
    ],
  },
  {
    id: "propriedade",
    heading: "Propriedade intelectual",
    blocks: [
      "A plataforma, a sua marca, o seu código e os seus elementos visuais são protegidos e pertencem à MedFlow ou aos seus licenciadores. O contrato concede uma licença de uso durante a vigência da assinatura, não transferindo qualquer direito de propriedade sobre a plataforma.",
    ],
  },
  {
    id: "responsabilidade",
    heading: "Limitação de responsabilidade",
    blocks: [
      "A plataforma é uma ferramenta de apoio à gestão. Na máxima extensão permitida pela lei, a MedFlow não se responsabiliza por decisões clínicas, administrativas ou financeiras tomadas pelos usuários, nem por danos decorrentes do uso indevido do serviço ou de falhas de serviços de terceiros conectados pela clínica.",
    ],
  },
  {
    id: "vigencia",
    heading: "Vigência e rescisão",
    blocks: [
      "Estes termos vigoram enquanto durar a relação de uso da plataforma. O descumprimento destas condições pode levar à suspensão ou ao encerramento do acesso. Encerrada a relação, o tratamento dos dados segue o previsto na Política de Privacidade e nos prazos legais de guarda.",
    ],
  },
  {
    id: "alteracoes",
    heading: "Alterações dos termos",
    blocks: [
      "Podemos atualizar estes Termos de Uso para refletir mudanças na plataforma ou na legislação. A data da última atualização fica indicada no topo deste documento, e alterações relevantes serão comunicadas pelos canais usuais. O uso contínuo após a atualização indica concordância com a nova versão.",
    ],
  },
  {
    id: "foro",
    heading: "Lei aplicável e foro",
    blocks: [
      "Estes termos são regidos pelas leis da República Federativa do Brasil. Fica eleito o foro da comarca da sede da contratante para dirimir eventuais controvérsias, salvo disposição legal em contrário.",
    ],
  },
];

export default function TermosPage() {
  return (
    <LegalDoc
      eyebrow="Condições de uso"
      title="Termos de Uso"
      updated={UPDATED}
      intro="Estes termos definem as regras de uso da plataforma MedFlow, incluindo cadastro, planos, responsabilidades de cada parte e as condições dos recursos de apoio automatizado."
      sections={SECTIONS}
    />
  );
}
