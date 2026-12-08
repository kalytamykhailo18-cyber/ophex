// §11.9 Atribuição de canal e cobertura — helpers puros (sem efeito de servidor).
// Define quem atende cada canal em cada janela de horário, detecta lacunas (canal
// sem definição → fila humana) e conflitos (destino exigido sem alvo, alvo não
// publicado, mais de um agente se dizendo dono do canal). Nada aqui lê banco.
import type { AiChannelMode, AiUsageChannel } from "@/db/schema";

export const CHANNELS: { key: AiUsageChannel; label: string }[] = [
  { key: "whatsapp", label: "WhatsApp" },
  { key: "instagram", label: "Instagram" },
  { key: "email", label: "E-mail" },
];
export const channelLabel: Record<AiUsageChannel, string> = {
  whatsapp: "WhatsApp",
  instagram: "Instagram",
  email: "E-mail",
};

export type ModeDef = { key: AiChannelMode; label: string; hint: string; needsAgent: boolean; needsFlow: boolean };
export const MODES: ModeDef[] = [
  { key: "unassigned", label: "Sem definição", hint: "Cai para a fila humana. Nunca fica sem resposta.", needsAgent: false, needsFlow: false },
  { key: "ai_agent", label: "Agente de IA", hint: "Um agente de IA responde.", needsAgent: true, needsFlow: false },
  { key: "menu_chatbot", label: "Chatbot de menu", hint: "Um fluxo de menu responde (sem IA).", needsAgent: false, needsFlow: true },
  { key: "human_only", label: "Só humano", hint: "Sempre um atendente humano.", needsAgent: false, needsFlow: false },
  { key: "ai_oversight", label: "IA com revisão humana", hint: "A IA responde, um humano revisa antes de enviar.", needsAgent: true, needsFlow: false },
];
export const modeByKey = Object.fromEntries(MODES.map((m) => [m.key, m])) as Record<AiChannelMode, ModeDef>;
export const modeLabel = (m: string) => modeByKey[m as AiChannelMode]?.label ?? m;

export const modeBadge: Record<AiChannelMode, string> = {
  unassigned: "bg-amber-100 text-amber-800",
  ai_agent: "bg-emerald-100 text-emerald-800",
  menu_chatbot: "bg-sky-100 text-sky-800",
  human_only: "bg-zinc-100 text-zinc-700",
  ai_oversight: "bg-indigo-100 text-indigo-800",
};

export const WINDOWS = [
  { key: "business" as const, label: "Horário comercial" },
  { key: "after" as const, label: "Fora do horário" },
];
export type WindowKey = "business" | "after";

export function isMode(v: string | undefined): v is AiChannelMode {
  return !!v && MODES.some((m) => m.key === v);
}
export function isChannel(v: string | undefined): v is AiUsageChannel {
  return v === "whatsapp" || v === "instagram" || v === "email";
}

// Uma célula da grade (um canal numa janela).
export type Cell = { mode: AiChannelMode; agentId: string | null; flowId: string | null };
export type Assignment = {
  channel: AiUsageChannel;
  business: Cell;
  after: Cell;
};

export type Target = { id: string; name: string; published: boolean };

// Texto do destino efetivo de uma célula (para a grade e o resumo).
export function cellSummary(cell: Cell, agents: Target[], flows: Target[]): string {
  const def = modeByKey[cell.mode];
  if (!def) return modeLabel(cell.mode);
  if (def.needsAgent) {
    const a = agents.find((x) => x.id === cell.agentId);
    return a ? `${def.label}: ${a.name}` : `${def.label} (sem agente definido)`;
  }
  if (def.needsFlow) {
    const f = flows.find((x) => x.id === cell.flowId);
    return f ? `${def.label}: ${f.name}` : `${def.label} (sem fluxo definido)`;
  }
  return def.label;
}

export type Issue = { severity: "gap" | "conflict"; channel: AiUsageChannel; window: WindowKey; message: string };

// Lacunas: toda célula "unassigned" é uma lacuna — o canal cai para a fila humana
// naquela janela (nunca silêncio, mas vale avisar que não há automação).
export function coverageGaps(assignments: Assignment[]): Issue[] {
  const out: Issue[] = [];
  for (const a of assignments) {
    for (const w of WINDOWS) {
      const cell = a[w.key];
      if (cell.mode === "unassigned") {
        out.push({ severity: "gap", channel: a.channel, window: w.key, message: `${channelLabel[a.channel]} · ${w.label}: sem automação — cai para a fila humana.` });
      }
    }
  }
  return out;
}

// Conflitos de configuração que tornam o canal ambíguo ou quebrado:
// - modo exige agente/fluxo mas nenhum foi escolhido;
// - o agente/fluxo escolhido não está publicado;
// - mais de um agente PUBLICADO se diz dono do mesmo canal (spec: "dois agentes
//   reivindicando um canal é bloqueado" — a grade é a fonte da verdade; os
//   demais são ignorados e isso é sinalizado).
export function detectConflicts(
  assignments: Assignment[],
  agents: Target[],
  flows: Target[],
  agentChannelClaims: Record<string, string[]>, // agentId -> canais que o agente diz atender
): Issue[] {
  const out: Issue[] = [];
  const agentById = new Map(agents.map((a) => [a.id, a]));
  const flowById = new Map(flows.map((f) => [f.id, f]));

  for (const a of assignments) {
    for (const w of WINDOWS) {
      const cell = a[w.key];
      const def = modeByKey[cell.mode];
      if (!def) continue;
      const where = `${channelLabel[a.channel]} · ${w.label}`;
      if (def.needsAgent) {
        const target = cell.agentId ? agentById.get(cell.agentId) : undefined;
        if (!target) out.push({ severity: "conflict", channel: a.channel, window: w.key, message: `${where}: escolha o agente que vai atender.` });
        else if (!target.published) out.push({ severity: "conflict", channel: a.channel, window: w.key, message: `${where}: o agente "${target.name}" ainda não está publicado.` });
      }
      if (def.needsFlow) {
        const target = cell.flowId ? flowById.get(cell.flowId) : undefined;
        if (!target) out.push({ severity: "conflict", channel: a.channel, window: w.key, message: `${where}: escolha o fluxo de menu que vai atender.` });
        else if (!target.published) out.push({ severity: "conflict", channel: a.channel, window: w.key, message: `${where}: o fluxo "${target.name}" ainda não está publicado.` });
      }
    }

    // Mais de um agente publicado reivindicando este canal.
    const claimants = agents.filter((ag) => ag.published && (agentChannelClaims[ag.id] ?? []).includes(a.channel));
    if (claimants.length > 1) {
      out.push({
        severity: "conflict",
        channel: a.channel,
        window: "business",
        message: `${channelLabel[a.channel]}: ${claimants.length} agentes se dizem responsáveis (${claimants.map((c) => c.name).join(", ")}). Este canal atende por uma única definição — ajuste os canais dos agentes para evitar ambiguidade.`,
      });
    }
  }
  return out;
}
