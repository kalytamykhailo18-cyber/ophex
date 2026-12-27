// Validação das variáveis {{n}} do corpo de um modelo de WhatsApp — PURA e
// segura para client e server (sem "server-only", sem acesso a banco). A Meta
// recusa modelos cujas variáveis não sejam {{1}}, {{2}}... em sequência,
// começando em 1 e sem pular números, ou cujo corpo seja só variáveis. Validar
// aqui, na criação, evita o ciclo lento de enviar e voltar recusado.

export type TemplateVarCheck =
  | { ok: true; vars: number[] }
  | { ok: false; code: "variaveis"; message: string };

const TOKEN_RE = /\{\{\s*([^{}]*?)\s*\}\}/g;

export function checkTemplateVars(bodyText: string): TemplateVarCheck {
  const body = bodyText ?? "";
  const nums: number[] = [];
  let m: RegExpExecArray | null;
  TOKEN_RE.lastIndex = 0;
  while ((m = TOKEN_RE.exec(body)) !== null) {
    const raw = m[1];
    if (!/^\d+$/.test(raw)) {
      return { ok: false, code: "variaveis", message: "Use apenas variáveis numéricas no formato {{1}}, {{2}} (sem nomes ou símbolos)." };
    }
    const n = Number(raw);
    if (n < 1) {
      return { ok: false, code: "variaveis", message: "As variáveis começam em {{1}} — não existe {{0}}." };
    }
    nums.push(n);
  }

  if (nums.length > 0) {
    const unique = Array.from(new Set(nums)).sort((a, b) => a - b);
    const max = unique[unique.length - 1];
    const sequential = unique.length === max && unique.every((v, i) => v === i + 1);
    if (!sequential) {
      return { ok: false, code: "variaveis", message: `Numere as variáveis em sequência começando em {{1}} e sem pular números (você usou ${unique.map((u) => `{{${u}}}`).join(", ")}).` };
    }
  }

  // O corpo não pode ser só variáveis/espaços — a Meta exige algum texto fixo.
  const withoutVars = body.replace(TOKEN_RE, "").trim();
  if (withoutVars === "") {
    return { ok: false, code: "variaveis", message: "A mensagem não pode conter apenas variáveis — escreva também o texto fixo." };
  }

  // Variáveis distintas, em ordem, para o resumo/prévia.
  const distinct = Array.from(new Set(nums)).sort((a, b) => a - b);
  return { ok: true, vars: distinct };
}
