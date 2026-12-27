"use server";

import bcrypt from "bcryptjs";
import { and, eq, ne } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { integrations } from "@/db/schema";
import { requireUser, assertCap } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { canManageIntegrations, last4 } from "@/lib/integrations";
import { encryptSecret, decryptSecret } from "@/lib/secrets";
import { providerPing, type AsaasMode } from "@/lib/asaas/provider";

/**
 * Conexão da conta Asaas da clínica (Fase 4 §1). Tela de configuração própria,
 * com status e a divisão sandbox/live (testável antes de ir para produção). A
 * credencial é write-only (hash + 4 últimos), igual ao token do WhatsApp; o modo
 * live só vale com uma chave real. Guardado na tabela `integrations` (key "asaas").
 */

const PAGE = "/configuracoes/asaas";
const KEY = "asaas";

function normMode(v: unknown): AsaasMode {
  return String(v) === "live" ? "live" : "sandbox";
}

async function gate() {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  if (!canManageIntegrations(user.role)) redirect("/sem-permissao");
  return user;
}

const ret = (q?: string) => redirect(`${PAGE}${q ? `?${q}` : ""}`);

// Conecta/reconecta a conta Asaas com a chave de API e o modo escolhido.
export async function connectAsaas(formData: FormData): Promise<void> {
  const user = await gate();
  const mode = normMode(formData.get("mode"));
  const secret = String(formData.get("credential") ?? "").trim();
  // No sandbox a chave é opcional (não chamamos o Asaas); em live é obrigatória.
  if (mode === "live" && !secret) return ret("err=nokey");

  // Mantém o token do webhook entre reconexões (a URL registrada no Asaas não muda).
  const [existing] = await db
    .select({ webhookToken: integrations.webhookToken })
    .from(integrations)
    .where(and(eq(integrations.companyId, user.companyId), eq(integrations.key, KEY)))
    .limit(1);
  const webhookToken = existing?.webhookToken ?? crypto.randomUUID();

  const now = new Date();
  const values = {
    companyId: user.companyId,
    key: KEY,
    mode,
    status: "connected" as const,
    credentialLast4: secret ? last4(secret) : null,
    credentialHash: secret ? await bcrypt.hash(secret, 8) : null,
    // §5: chave cifrada recuperável, para o modo live chamar o Asaas de verdade.
    credentialEnc: secret ? encryptSecret(secret) : null,
    credentialSetAt: secret ? now : null,
    webhookToken,
    externalPending: false,
    statusDetail: mode === "live" ? "Conectado em modo produção (live)." : "Conectado em modo de teste (sandbox).",
    connectedAt: now,
    updatedAt: now,
  };
  await db
    .insert(integrations)
    .values(values)
    .onConflictDoUpdate({ target: [integrations.companyId, integrations.key], set: values });
  await logAudit(user, {
    action: "asaas.connect",
    targetType: "integration",
    targetLabel: "Asaas",
    detail: `Conectou a conta Asaas em modo ${mode}${secret ? ` (chave terminada em ${last4(secret)})` : " (sandbox, sem chave)"}.`,
  });
  revalidatePath(PAGE);
  ret("ok=connect");
}

// Alterna o modo sandbox/live sem reconectar.
export async function setAsaasMode(formData: FormData): Promise<void> {
  const user = await gate();
  const mode = normMode(formData.get("mode"));
  const [row] = await db
    .select()
    .from(integrations)
    .where(and(eq(integrations.companyId, user.companyId), eq(integrations.key, KEY)))
    .limit(1);
  if (!row) return ret("err=notconnected");
  // Para o live, a chave precisa ser RECUPERÁVEL (cofre), não só ter hash.
  if (mode === "live" && !row.credentialEnc) return ret("err=nokey");
  await db
    .update(integrations)
    .set({ mode, statusDetail: mode === "live" ? "Modo produção (live)." : "Modo de teste (sandbox).", updatedAt: new Date() })
    .where(eq(integrations.id, row.id));
  await logAudit(user, { action: "asaas.mode", targetType: "integration", targetLabel: "Asaas", detail: `Alterou o modo do Asaas para ${mode}.` });
  revalidatePath(PAGE);
  ret(`ok=mode-${mode}`);
}

// Testa a conexão pela interface do provedor (sandbox aprova; live consulta a conta).
export async function testAsaasConnection(): Promise<void> {
  const user = await gate();
  const [row] = await db
    .select()
    .from(integrations)
    .where(and(eq(integrations.companyId, user.companyId), eq(integrations.key, KEY)))
    .limit(1);
  if (!row || row.status === "not_connected") return ret("err=notconnected");
  // §5: em live, decifra a chave real do cofre e consulta a conta de verdade. No
  // sandbox a chave é ignorada (o provedor aprova sem rede).
  const ping = await providerPing({ mode: normMode(row.mode), apiKey: decryptSecret(row.credentialEnc) });
  await db
    .update(integrations)
    .set({ lastTestedAt: new Date(), status: ping.ok ? "connected" : "error", statusDetail: ping.detail, updatedAt: new Date() })
    .where(eq(integrations.id, row.id));
  await logAudit(user, { action: "asaas.test", targetType: "integration", targetLabel: "Asaas", detail: `Testou a conexão Asaas (${normMode(row.mode)}): ${ping.detail}` });
  revalidatePath(PAGE);
  ret(ping.ok ? "tested=ok" : "err=test");
}

export async function disconnectAsaas(): Promise<void> {
  const user = await gate();
  // Só audita quando havia de fato uma conexão a desfazer: sem o gate ne()+RETURNING,
  // um disconnect sobre uma conta já desconectada (ou inexistente) gravaria uma
  // entrada falsa "Desconectou a conta Asaas" sem nada ter mudado (mesmo cluster
  // de disconnectIntegration em integrations.ts).
  const removed = await db
    .update(integrations)
    .set({ status: "not_connected", credentialLast4: null, credentialHash: null, credentialEnc: null, credentialSetAt: null, statusDetail: null, connectedAt: null, lastTestedAt: null, mode: "sandbox", updatedAt: new Date() })
    .where(and(eq(integrations.companyId, user.companyId), eq(integrations.key, KEY), ne(integrations.status, "not_connected")))
    .returning({ id: integrations.id });
  if (!removed[0]) return ret("off=1");
  await logAudit(user, { action: "asaas.disconnect", targetType: "integration", targetLabel: "Asaas", detail: "Desconectou a conta Asaas." });
  revalidatePath(PAGE);
  ret("off=1");
}
