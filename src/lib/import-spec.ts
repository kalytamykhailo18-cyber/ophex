// Catálogo dos tipos de importação e seus campos (Fase 0, §4). Módulo puro: a
// tela monta o mapeamento de colunas a partir daqui e o servidor valida contra
// o mesmo contrato. "aliases" dirige o palpite automático de coluna pelo nome
// do cabeçalho do CSV.

export type ImportType = "patients" | "services" | "professionals";

export type ImportField = {
  key: string;
  label: string;
  required?: boolean;
  aliases: string[]; // comparados em minúsculas contra o cabeçalho
};

export type ImportTypeSpec = { type: ImportType; label: string; fields: ImportField[] };

export const IMPORT_TYPES: ImportTypeSpec[] = [
  {
    type: "patients",
    label: "Pacientes / contatos",
    fields: [
      { key: "name", label: "Nome", required: true, aliases: ["nome", "name", "paciente", "contato", "cliente"] },
      { key: "phone", label: "Telefone", aliases: ["telefone", "phone", "celular", "whatsapp", "fone", "tel"] },
      { key: "email", label: "E-mail", aliases: ["email", "e-mail", "mail"] },
      { key: "document", label: "CPF", aliases: ["cpf", "documento", "document"] },
      { key: "birthDate", label: "Nascimento", aliases: ["nascimento", "data de nascimento", "birth", "birthdate", "dob", "aniversario"] },
      { key: "notes", label: "Observações", aliases: ["observacoes", "observações", "notes", "obs", "anotacoes"] },
    ],
  },
  {
    type: "services",
    label: "Serviços",
    fields: [
      { key: "name", label: "Nome do serviço", required: true, aliases: ["nome", "name", "servico", "serviço", "procedimento"] },
      { key: "durationMin", label: "Duração (min)", aliases: ["duracao", "duração", "duration", "minutos", "min", "tempo"] },
      { key: "price", label: "Preço (R$)", aliases: ["preco", "preço", "price", "valor", "valor particular"] },
    ],
  },
  {
    type: "professionals",
    label: "Profissionais",
    fields: [
      { key: "name", label: "Nome", required: true, aliases: ["nome", "name", "profissional", "medico", "médico"] },
      { key: "email", label: "E-mail", required: true, aliases: ["email", "e-mail", "mail"] },
      { key: "specialty", label: "Especialidade", aliases: ["especialidade", "specialty", "area"] },
    ],
  },
];

export function importSpec(type: string): ImportTypeSpec | undefined {
  return IMPORT_TYPES.find((t) => t.type === type);
}

// Palpite de coluna por campo, a partir dos cabeçalhos do CSV (match por alias
// exato, depois por conteúdo). Devolve mapa fieldKey -> índice da coluna (ou -1).
export function guessMapping(spec: ImportTypeSpec, headers: string[]): Record<string, number> {
  const lower = headers.map((h) => h.trim().toLowerCase());
  const out: Record<string, number> = {};
  for (const f of spec.fields) {
    let idx = lower.findIndex((h) => f.aliases.includes(h));
    if (idx === -1) idx = lower.findIndex((h) => h && f.aliases.some((a) => h.includes(a)));
    out[f.key] = idx;
  }
  return out;
}
