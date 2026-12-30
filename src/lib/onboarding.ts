// Catálogo de especialidades e modelos iniciais do onboarding (Fase 0, §4).
// Módulo puro (sem server-only): a tela do assistente lê os rótulos e a lista de
// serviços sugeridos; o servidor aplica o modelo ao concluir. "Modelo inicial"
// aqui é o conjunto de serviços sugeridos por especialidade MAIS um modelo de
// prontuário (anamnese/evolução) inicial geral, para o médico não começar com uma
// nota em branco (§11). A base de conhecimento da IA segue nas fases de IA.

import type { TemplateSection, TemplateVital } from "@/db/schema";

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
  // Layout de prontuário inicial tailored à especialidade (§11 "record layouts
  // per-specialty"). Opcional: sem ele, o onboarding usa o modelo geral SOAP
  // (STARTER_RECORD_TEMPLATE). vitals opcional → herda os vitais gerais.
  record?: { sections: TemplateSection[]; vitals?: TemplateVital[] };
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
    record: {
      sections: [
        { label: "Queixa e objetivo do tratamento", type: "textarea", required: true },
        { label: "História clínica e cirúrgica", type: "textarea", required: false },
        { label: "Avaliação física (ADM, força, dor)", type: "textarea", required: false },
        { label: "Diagnóstico cinético-funcional", type: "textarea", required: false },
        { label: "Plano terapêutico", type: "textarea", required: false },
        { label: "Evolução da sessão", type: "textarea", required: false },
      ],
    },
  },
  {
    key: "psicologia",
    label: "Psicologia",
    services: [
      { name: "Sessão de terapia", durationMin: 50, priceCents: 20000 },
      { name: "Primeira consulta", durationMin: 60, priceCents: 25000 },
    ],
    record: {
      sections: [
        { label: "Demanda / motivo da procura", type: "textarea", required: true },
        { label: "História pessoal e familiar", type: "textarea", required: false },
        { label: "Observações da sessão", type: "textarea", required: false },
        { label: "Hipótese / plano terapêutico", type: "textarea", required: false },
        { label: "Encaminhamentos e combinados", type: "textarea", required: false },
      ],
      vitals: [],
    },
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
    record: {
      sections: [
        { label: "Objetivo e queixa alimentar", type: "textarea", required: true },
        { label: "Hábitos alimentares e recordatório", type: "textarea", required: false },
        { label: "História clínica e exames", type: "textarea", required: false },
        { label: "Avaliação antropométrica", type: "textarea", required: false },
        { label: "Conduta / plano alimentar", type: "textarea", required: false },
      ],
      vitals: [
        { label: "Peso", unit: "kg", min: 0, max: 400 },
        { label: "Altura", unit: "cm", min: 0, max: 250 },
        { label: "Circunferência abdominal", unit: "cm", min: 0, max: 250 },
      ],
    },
  },
  {
    key: "pediatria",
    label: "Pediatria",
    services: [
      { name: "Consulta pediátrica", durationMin: 30, priceCents: 28000 },
      { name: "Retorno", durationMin: 20, priceCents: 0 },
    ],
    record: {
      sections: [
        { label: "Queixa principal", type: "textarea", required: true },
        { label: "História da gestação e nascimento", type: "textarea", required: false },
        { label: "Alimentação e desenvolvimento", type: "textarea", required: false },
        { label: "Vacinação", type: "textarea", required: false },
        { label: "Exame físico", type: "textarea", required: false },
        { label: "Conduta e orientações aos pais", type: "textarea", required: false },
      ],
      vitals: [
        { label: "Peso", unit: "kg", min: 0, max: 150 },
        { label: "Altura", unit: "cm", min: 0, max: 220 },
        { label: "Perímetro cefálico", unit: "cm", min: 0, max: 70 },
        { label: "Temperatura", unit: "°C", min: 30, max: 45 },
      ],
    },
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

// Modelo de prontuário inicial (layout de registro, §11): uma anamnese/evolução
// geral no formato SOAP, aplicada no onboarding quando a empresa ainda não tem
// nenhum modelo clínico — para o médico abrir o atendimento com seções úteis em vez
// de uma folha em branco. O cliente edita, renomeia ou cria outros à vontade depois.
export const STARTER_RECORD_TEMPLATE: { name: string; sections: TemplateSection[]; vitals: TemplateVital[] } = {
  name: "Anamnese e evolução (modelo inicial)",
  sections: [
    { label: "Queixa principal", type: "textarea", required: true },
    { label: "História da doença atual", type: "textarea", required: false },
    { label: "Antecedentes relevantes", type: "textarea", required: false },
    { label: "Exame físico", type: "textarea", required: false },
    { label: "Hipótese diagnóstica", type: "textarea", required: false },
    { label: "Conduta", type: "textarea", required: false },
  ],
  vitals: [
    { label: "Pressão arterial", unit: "mmHg" },
    { label: "Frequência cardíaca", unit: "bpm", min: 30, max: 220 },
    { label: "Temperatura", unit: "°C", min: 30, max: 45 },
    { label: "Peso", unit: "kg", min: 0, max: 400 },
    { label: "Altura", unit: "cm", min: 0, max: 250 },
    { label: "Saturação de O₂", unit: "%", min: 50, max: 100 },
  ],
};

// Modelo de prontuário inicial para uma especialidade: usa o layout tailored da
// especialidade quando existe (§11), senão o modelo geral SOAP. O nome inclui o
// rótulo da especialidade para a biblioteca deixar claro de onde veio.
export function starterTemplateForSpecialty(key: string | null | undefined): { name: string; sections: TemplateSection[]; vitals: TemplateVital[] } {
  const spec = specialtyByKey(key);
  if (spec?.record) {
    return {
      name: `Anamnese e evolução — ${spec.label} (modelo inicial)`,
      sections: spec.record.sections,
      vitals: spec.record.vitals ?? STARTER_RECORD_TEMPLATE.vitals,
    };
  }
  return STARTER_RECORD_TEMPLATE;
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
