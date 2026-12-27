import "server-only";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { integrations } from "@/db/schema";
import { decryptSecret } from "@/lib/secrets";
import type { AsaasMode } from "@/lib/asaas/provider";

// Configuração Asaas da empresa (modo + chave real decifrada do cofre, §5). No
// sandbox a chave é ignorada; em live é a chave de produção que o provedor usa
// para falar com o Asaas de verdade. Fica neste módulo (sem "use server") para ser
// reaproveitada tanto pelas server actions de pagamento quanto pela automação
// (engine), sem virar uma server action por morar num arquivo "use server".
export async function loadAsaasConfig(
  companyId: string,
): Promise<{ connected: boolean; mode: AsaasMode; apiKey: string | null }> {
  const [row] = await db
    .select({ status: integrations.status, mode: integrations.mode, enc: integrations.credentialEnc })
    .from(integrations)
    .where(and(eq(integrations.companyId, companyId), eq(integrations.key, "asaas")))
    .limit(1);
  const connected = !!row && row.status === "connected";
  return { connected, mode: row?.mode === "live" ? "live" : "sandbox", apiKey: decryptSecret(row?.enc) };
}
