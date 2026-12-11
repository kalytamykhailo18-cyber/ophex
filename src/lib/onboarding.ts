// Catálogo de especialidades e modelos iniciais do onboarding (Fase 0, §4).
// Módulo puro (sem server-only): a tela do assistente lê os rótulos e a lista de
// serviços sugeridos; o servidor aplica o modelo ao concluir. "Modelo inicial"
// aqui é, de forma honesta, o conjunto de serviços sugeridos por especialidade
// (layouts de prontuário e base de conhecimento da IA entram nas fases clínicas
// e de IA; aqui fica o que é concreto e útil na Fase 0).

export type SpecialtyKey =
  | "clinica_geral"
  | "ortopedia"
  | "odontologia"
  | "fisioterapia"
  | "psicologia"
  | "dermatologia"
  | "nutricao"
  | "pediatria"
  | "outra";

export type StarterService = { name: string; durationMin: number; priceCents: number };

export type Specialty = {
  key: SpecialtyKey;
  label: string;
  services: StarterService[];
};

export const SPECIALTIES: Specialty[] = [
  {
    key: "clinica_geral",
    label: "Clínica geral",
    services: [
      { name: "Consulta", durationMin: 30, priceCents: 20000 },
      { name: "Retorno", durationMin: 20, priceCents: 0 },
    ],
  },
  {
    key: "ortopedia",
    label: "Ortopedia",
    services: [
      { name: "Consulta ortopédica", durationMin: 30, priceCents: 30000 },
      { name: "Retorno", durationMin: 20, priceCents: 0 },
      { name: "Infiltração", durationMin: 30, priceCents: 45000 },
    ],
  },
  {
    key: "odontologia",
    label: "Odontologia",
    services: [
      { name: "Avaliação", durationMin: 30, priceCents: 15000 },
      { name: "Limpeza", durationMin: 40, priceCents: 18000 },
      { name: "Restauração", durationMin: 50, priceCents: 25000 },
    ],
  },
  {
    key: "fisioterapia",
    label: "Fisioterapia",
    services: [
      { name: "Avaliação fisioterapêutica", durationMin: 50, priceCents: 18000 },
      { name: "Sessão de fisioterapia", durationMin: 50, priceCents: 12000 },
    ],
  },
  {
    key: "psicologia",
    label: "Psicologia",
    services: [
      { name: "Sessão de terapia", durationMin: 50, priceCents: 20000 },
      { name: "Primeira consulta", durationMin: 60, priceCents: 25000 },
    ],
  },
  {
    key: "dermatologia",
    label: "Dermatologia",
    services: [
      { name: "Consulta dermatológica", durationMin: 30, priceCents: 35000 },
      { name: "Retorno", durationMin: 20, priceCents: 0 },
    ],
  },
  {
    key: "nutricao",
    label: "Nutrição",
    services: [
      { name: "Avaliação nutricional", durationMin: 60, priceCents: 22000 },
      { name: "Retorno nutricional", durationMin: 40, priceCents: 15000 },
    ],
  },
  {
    key: "pediatria",
    label: "Pediatria",
    services: [
      { name: "Consulta pediátrica", durationMin: 30, priceCents: 28000 },
      { name: "Retorno", durationMin: 20, priceCents: 0 },
    ],
  },
  {
    key: "outra",
    label: "Outra especialidade",
    services: [
      { name: "Consulta", durationMin: 30, priceCents: 20000 },
      { name: "Retorno", durationMin: 20, priceCents: 0 },
    ],
  },
];

export function isSpecialty(v: string): v is SpecialtyKey {
  return SPECIALTIES.some((s) => s.key === v);
}

export function specialtyByKey(v: string | null | undefined): Specialty | undefined {
  if (!v) return undefined;
  return SPECIALTIES.find((s) => s.key === v);
}

export function specialtyLabel(v: string | null | undefined): string {
  return specialtyByKey(v)?.label ?? "Não definida";
}

// Os passos do assistente, na ordem. O índice (0..N) casa com companies.onboardingStep.
export const ONBOARDING_STEPS: { key: string; title: string; hint: string }[] = [
  { key: "clinica", title: "Identidade da clínica", hint: "Nome, contato e fuso horário." },
  { key: "especialidade", title: "Especialidade", hint: "Dirige os serviços sugeridos." },
  { key: "equipe", title: "Equipe", hint: "Convide quem vai usar o sistema (opcional)." },
  { key: "servicos", title: "Serviços", hint: "O que a clínica oferece." },
  { key: "profissionais", title: "Profissionais e horários", hint: "Quem atende e quando." },
  { key: "importar", title: "Importar dados", hint: "Traga pacientes e serviços (opcional)." },
];
export const TOTAL_ONBOARDING_STEPS = ONBOARDING_STEPS.length;
