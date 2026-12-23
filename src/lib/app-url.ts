import "server-only";

// Origem pública absoluta da aplicação (ex.: https://medflow.ustymkushnir.com),
// usada quando um link precisa ser clicável FORA do app — numa mensagem de
// WhatsApp, por exemplo. Vem de APP_BASE_URL no ambiente. Sem a variável,
// retorna "" e quem chama simplesmente não inclui o link (nunca um link quebrado).
export function publicAppUrl(): string {
  return (process.env.APP_BASE_URL ?? "").trim().replace(/\/+$/, "");
}

// Monta a URL absoluta de autoatendimento do paciente para um token de consulta,
// ou "" quando não há base configurada ou token.
export function patientSelfServiceUrl(publicToken: string | null | undefined): string {
  const base = publicAppUrl();
  if (!base || !publicToken) return "";
  return `${base}/consulta/${publicToken}`;
}

// Monta a URL absoluta de agendamento online (/agendar/<slug>) de uma clínica,
// ou "" quando não há base, slug, ou o agendamento online não está ativo.
export function clinicBookingUrl(slug: string | null | undefined, enabled: boolean): string {
  const base = publicAppUrl();
  if (!base || !slug || !enabled) return "";
  return `${base}/agendar/${slug}`;
}
