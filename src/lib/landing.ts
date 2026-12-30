import { hasCap, type Capability } from "@/lib/rbac";

// Primeiro destino que o usuário consegue de fato abrir, escolhido pelas suas
// capabilities. Existe para evitar um beco sem saída: mandar todo mundo para
// /dashboard (que exige dashboard.view) quebra para um papel PERSONALIZADO criado
// sem dashboard.view — ele cairia em /sem-permissao e, se o botão "voltar" apontasse
// de novo para /dashboard, entraria num laço infinito. A ordem segue a navegação
// (Painel, Agenda, Mensagens, ...); /conta é o piso, acessível a qualquer usuário
// autenticado (só requireUser, sem capability).
const LANDING_ORDER: { path: string; cap: Capability }[] = [
  { path: "/dashboard", cap: "dashboard.view" },
  { path: "/agenda", cap: "agenda.view" },
  { path: "/mensagens", cap: "inbox.view" },
  { path: "/pacientes", cap: "patients.view" },
  { path: "/funil", cap: "crm.view" },
  { path: "/tarefas", cap: "tasks.view" },
  { path: "/financeiro", cap: "finance.view" },
  { path: "/automacoes", cap: "automations.view" },
  { path: "/ia", cap: "ai.view" },
  { path: "/configuracoes", cap: "settings.view" },
];

export function landingPathFor(capabilities: readonly Capability[]): string {
  for (const item of LANDING_ORDER) {
    if (hasCap(capabilities, item.cap)) return item.path;
  }
  return "/conta";
}
