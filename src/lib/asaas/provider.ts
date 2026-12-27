import "server-only";
import { fetchWithTimeout } from "@/lib/fetch-timeout";

/**
 * Abstração do provedor de pagamentos (Asaas). Uma única interface atende os dois
 * modos, igual ao provedor de WhatsApp:
 *   - sandbox: testável no DEV, sem chamar o Asaas. Cobranças são "criadas" de
 *     forma determinística (id `asaas-<uuid>` + URL de fatura simulada); o
 *     recebimento/estorno entram pelo webhook sem assinatura (confiança pela URL
 *     com o id do inquilino, não adivinhável).
 *   - live: fala com a API REST do Asaas (api.asaas.com / sandbox.asaas.com). O
 *     caminho fica pronto atrás da mesma interface; só vale com uma chave real.
 * Assim a Fase 4 é construída e validada de ponta a ponta no DEV e vira produção
 * trocando o modo da integração, sem mexer em quem chama.
 */

export type AsaasMode = "sandbox" | "live";

// Em live apontamos para o ambiente de testes do próprio Asaas até a clínica ir
// para produção (quando trocamos para https://api.asaas.com/v3). Só vale com
// chave real; no DEV usamos sempre o ramo sandbox determinístico acima.
const LIVE_SANDBOX_BASE = "https://sandbox.asaas.com/api/v3";

// O fetch do Node não tem timeout padrão. As chamadas ao Asaas abaixo rodam no
// caminho de cobrança (ex.: booking pré-pago da assistente, cobrança manual); sem
// timeout, um Asaas lento/pendurado prenderia o handler. Aborta após o limite; o
// try/catch de cada função devolve erro limpo (não derruba a criação da consulta).
const ASAAS_TIMEOUT_MS = Number(process.env.ASAAS_TIMEOUT_MS) || 20_000;

const asaasFetch = (url: string, init: RequestInit = {}): Promise<Response> =>
  fetchWithTimeout(url, init, ASAAS_TIMEOUT_MS, "Asaas");

export type ChargeInput = {
  mode: AsaasMode;
  apiKey?: string | null;
  method: "pix" | "boleto" | "card";
  amountCents: number;
  dueDate?: string | null; // YYYY-MM-DD
  description?: string;
  // Referência interna (nosso payments.id) enviada como externalReference.
  externalRef: string;
  customerName?: string;
};

export type ChargeResult =
  | { ok: true; chargeId: string; invoiceUrl: string; status: "pending" }
  | { ok: false; error: string };

export type PingResult = { ok: boolean; detail: string };

// Testa a conexão. No sandbox, aprova na hora; em live, consulta a conta.
export async function providerPing(input: { mode: AsaasMode; apiKey?: string | null }): Promise<PingResult> {
  if (input.mode !== "live") {
    return { ok: true, detail: "Conexão de teste (sandbox) validada no sistema." };
  }
  if (!input.apiKey) return { ok: false, detail: "Sem chave de API para o modo live." };
  try {
    const res = await asaasFetch(`${LIVE_SANDBOX_BASE}/myAccount`, { headers: { access_token: input.apiKey } });
    if (!res.ok) return { ok: false, detail: `Asaas respondeu ${res.status}.` };
    return { ok: true, detail: "Conta Asaas acessível." };
  } catch (e) {
    return { ok: false, detail: `Falha ao acessar o Asaas: ${(e as Error).message}` };
  }
}

// Cria uma cobrança (PIX/boleto/cartão) e devolve o id + a URL da fatura.
export async function providerCreateCharge(input: ChargeInput): Promise<ChargeResult> {
  if (input.amountCents <= 0) return { ok: false, error: "Valor inválido para a cobrança." };

  if (input.mode !== "live") {
    // Sandbox: cria de forma determinística, sem rede.
    const id = `asaas-${crypto.randomUUID()}`;
    return { ok: true, chargeId: id, invoiceUrl: `https://sandbox.ophex.local/i/${id}`, status: "pending" };
  }

  if (!input.apiKey) return { ok: false, error: "Integração Asaas sem chave de API (modo live)." };
  try {
    const billingType = input.method === "card" ? "CREDIT_CARD" : input.method === "boleto" ? "BOLETO" : "PIX";
    const body = {
      billingType,
      value: input.amountCents / 100,
      dueDate: input.dueDate,
      description: input.description,
      externalReference: input.externalRef,
    };
    const res = await asaasFetch(`${LIVE_SANDBOX_BASE}/payments`, {
      method: "POST",
      headers: { "Content-Type": "application/json", access_token: input.apiKey },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const t = await res.text().catch(() => "");
      return { ok: false, error: `Asaas ${res.status} ${t.slice(0, 160)}` };
    }
    const data = (await res.json()) as { id?: string; invoiceUrl?: string };
    if (!data.id) return { ok: false, error: "Asaas não retornou o id da cobrança." };
    return { ok: true, chargeId: data.id, invoiceUrl: data.invoiceUrl ?? "", status: "pending" };
  } catch (e) {
    return { ok: false, error: `Falha ao criar a cobrança no Asaas: ${(e as Error).message}` };
  }
}

export type RefundResult = { ok: boolean; error?: string };

// Estorno (total/parcial). Sandbox aceita de forma determinística.
export async function providerRefundCharge(input: { mode: AsaasMode; apiKey?: string | null; chargeId: string; amountCents?: number }): Promise<RefundResult> {
  if (input.mode !== "live") return { ok: true };
  if (!input.apiKey) return { ok: false, error: "Sem chave de API (modo live)." };
  try {
    const res = await asaasFetch(`${LIVE_SANDBOX_BASE}/payments/${input.chargeId}/refund`, {
      method: "POST",
      headers: { "Content-Type": "application/json", access_token: input.apiKey },
      body: JSON.stringify(input.amountCents ? { value: input.amountCents / 100 } : {}),
    });
    return res.ok ? { ok: true } : { ok: false, error: `Asaas ${res.status}` };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

// Cancela uma cobrança ainda não paga. Sandbox aceita de forma determinística.
export async function providerCancelCharge(input: { mode: AsaasMode; apiKey?: string | null; chargeId: string }): Promise<RefundResult> {
  if (input.mode !== "live") return { ok: true };
  if (!input.apiKey) return { ok: false, error: "Sem chave de API (modo live)." };
  try {
    const res = await asaasFetch(`${LIVE_SANDBOX_BASE}/payments/${input.chargeId}`, {
      method: "DELETE",
      headers: { access_token: input.apiKey },
    });
    return res.ok ? { ok: true } : { ok: false, error: `Asaas ${res.status}` };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
