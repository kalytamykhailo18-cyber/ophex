// O fetch do Node não tem timeout padrão: um serviço externo lento/pendurado
// deixaria a chamada pendurada para sempre. Como várias dessas chamadas rodam no
// caminho do webhook de entrada (provedor de IA, Asaas, Meta/WhatsApp), sem
// timeout o handler ficaria preso e a plataforma de origem reentregaria o evento
// (processamento duplicado). Aborta após o limite e lança um erro claro; o
// chamador já trata exceção (fallback determinístico / erro limpo / encaminhar).
export async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  label = "Serviço externo",
): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") throw new Error(`${label} sem resposta em ${timeoutMs}ms`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}
