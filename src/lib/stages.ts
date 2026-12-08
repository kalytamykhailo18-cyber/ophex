import type { ApptStatus } from "@/db/schema";

export type Stage = "lead" | "contacted" | "scheduled" | "attended" | "follow_up";

export const STAGE_ORDER: Stage[] = [
  "lead",
  "contacted",
  "scheduled",
  "attended",
  "follow_up",
];

export const stageLabel: Record<Stage, string> = {
  lead: "Novo lead",
  contacted: "Em contato",
  scheduled: "Agendado",
  attended: "Atendido",
  follow_up: "Retorno",
};

export const stageColor: Record<Stage, string> = {
  lead: "bg-sky-100 text-sky-800",
  contacted: "bg-violet-100 text-violet-800",
  scheduled: "bg-amber-100 text-amber-800",
  attended: "bg-green-100 text-green-800",
  follow_up: "bg-teal-100 text-teal-800",
};

export const apptStatusLabel: Record<ApptStatus, string> = {
  scheduled: "Agendada",
  pending_payment: "Aguardando pagamento",
  confirmed: "Confirmada",
  done: "Concluída",
  canceled: "Cancelada",
  no_show: "Faltou",
};

// Maps to the design-system .badge-* variants.
export const apptStatusBadge: Record<ApptStatus, string> = {
  scheduled: "badge-warn",
  pending_payment: "badge-warn",
  confirmed: "badge-success",
  done: "badge-info",
  canceled: "badge-danger",
  no_show: "badge-danger",
};

// Funnel stage accent (bar + pill), tuned to the brand neutrals.
export const stageBar: Record<Stage, string> = {
  lead: "bg-sky-400",
  contacted: "bg-violet-400",
  scheduled: "bg-amber-400",
  attended: "bg-emerald-500",
  follow_up: "bg-teal-500",
};
