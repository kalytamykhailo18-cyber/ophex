// Escapa os metacaracteres de LIKE/ILIKE (`\`, `%`, `_`) para que um termo de
// busca digitado pelo usuario case de forma literal, e nao seja interpretado
// como curinga. Sem isso, buscar por "user_123" casaria "userX123" (o `_` casa
// qualquer caractere) e buscar por "50%" casaria "50" seguido de qualquer coisa.
//
// O valor continua sendo um parametro (Drizzle sempre parametriza), entao isto
// nao tem relacao com injecao de SQL: e apenas correcao de busca. O Postgres usa
// `\` como caractere de escape padrao em LIKE, entao basta prefixar cada
// metacaractere com uma barra invertida (a `\` precisa ser escapada primeiro, o
// que a classe de caracteres garante por ja incluir `\`).
//
// Puro (sem `server-only`): e usado tanto em Server Components quanto em server
// actions e rotas.
export function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (c) => `\\${c}`);
}

// Conveniencia: termo escapado ja embrulhado para busca do tipo "contem".
export function likeContains(term: string): string {
  return `%${escapeLike(term)}%`;
}
