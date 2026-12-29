// §14.9 Respostas rápidas — helpers puros (sem servidor): catálogo de variáveis,
// preenchimento com fallback gracioso, slug do atalho e regra de quem gerencia as
// respostas compartilhadas. As compartilhadas são da clínica (admin/gerente); as
// pessoais pertencem a quem as criou.

export type ReplyScope = "shared" | "personal";

// Variáveis que podem entrar no corpo, escritas como {{token}}.
export const PLACEHOLDERS: { token: string; label: string; hint: string }[] = [
  { token: "nome", label: "Nome do contato", hint: "Nome completo do contato." },
  { token: "primeiro_nome", label: "Primeiro nome", hint: "Só o primeiro nome." },
  { token: "clinica", label: "Nome da clínica", hint: "Nome da sua clínica." },
  { token: "proxima_consulta", label: "Próxima consulta", hint: "Data e hora da próxima consulta." },
];

export type ReplyContext = { nome?: string | null; clinica?: string | null; proximaConsulta?: string | null };

// Preenche as variáveis. Nunca deixa um {{token}} cru aparecer (fallback gracioso).
export function renderReply(body: string, ctx: ReplyContext): string {
  const nome = (ctx.nome ?? "").trim();
  const first = nome.split(/\s+/)[0] ?? "";
  const map: Record<string, string> = {
    nome: nome || "tudo bem",
    primeiro_nome: first || "tudo bem",
    clinica: (ctx.clinica ?? "").trim() || "a clínica",
    proxima_consulta: (ctx.proximaConsulta ?? "").trim() || "sua próxima consulta",
  };
  return body.replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (_m, k: string) => {
    const key = k.toLowerCase();
    // Object.hasOwn, não `key in map`: `in` anda na cadeia de protótipo, então
    // {{constructor}}/{{__proto__}} (ainda casam depois do lowercase) renderizariam o
    // membro de Object.prototype numa mensagem ao paciente. Só chave PRÓPRIA conta.
    return Object.hasOwn(map, key) ? map[key] : "";
  });
}

// Lista as variáveis usadas em um corpo (para avisos/validação, se preciso).
export function usedPlaceholders(body: string): string[] {
  const out = new Set<string>();
  for (const m of body.matchAll(/\{\{\s*([a-z_]+)\s*\}\}/gi)) out.add(m[1].toLowerCase());
  return [...out];
}

// Atalho: minúsculo, sem espaços; guardamos sem a barra inicial. Ex.: "/ola" → "ola".
export function slugifyShortcut(raw: string): string {
  return raw
    .trim()
    .replace(/^\/+/, "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
}

export const SHARED_ROLES = new Set(["owner", "admin", "manager"]);
export function canManageShared(role: string): boolean {
  return SHARED_ROLES.has(role);
}

// Uma resposta é editável por quem? Compartilhada: admin/gerente. Pessoal: o dono.
export function canEditReply(reply: { scope: string; ownerId: string | null }, user: { id: string; role: string }): boolean {
  if (reply.scope === "shared") return canManageShared(user.role);
  return reply.ownerId === user.id;
}
