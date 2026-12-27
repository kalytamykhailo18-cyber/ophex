// First-run welcome tour steps (spec §144). Centered, plain-language, pt-BR.
// Not element-anchored (robust to layout changes) — a short welcome walkthrough.

export type TourStep = { title: string; body: string };

export const WELCOME_TOUR: TourStep[] = [
  {
    title: "Bem-vindo ao Ophex",
    body: "Este é o seu painel. Em poucos passos mostramos onde fica cada coisa. Você pode refazer este tour quando quiser pelo botão de Ajuda.",
  },
  {
    title: "Tudo começa no menu",
    body: "No menu à esquerda ficam Agenda, Pacientes, Mensagens, Financeiro e as demais áreas. O que cada pessoa vê depende do seu cargo.",
  },
  {
    title: "Agenda e pacientes",
    body: "Cadastre pacientes em Pacientes e marque consultas na Agenda. A Agenda só oferece horários realmente livres de cada profissional.",
  },
  {
    title: "Ajuda sempre à mão",
    body: "No rodapé do menu (e no topo, no celular) há o botão Ajuda / Como fazer, com guias curtos da tela em que você está. Um bom começo é cadastrar seus serviços e horários em Configurações.",
  },
];
