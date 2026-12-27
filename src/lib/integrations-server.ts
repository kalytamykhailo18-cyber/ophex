// §14.10 Integrações (servidor, NÃO "use server"): junta o catálogo com as linhas
// gravadas da empresa, para a tela mostrar o estado de cada integração (mesmo as
// que nunca foram conectadas aparecem como "não conectado").
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { integrations } from "@/db/schema";
import type { Integration } from "@/db/schema";
import { INTEGRATIONS, type IntegrationDef, type IntegrationStatus } from "@/lib/integrations";
import { isFeatureKey, minPlanForFeature, PLANS } from "@/lib/billing";
import { companyFeatures } from "@/lib/entitlements";
import type { CurrentUser } from "@/lib/auth";

export type IntegrationView = IntegrationDef & {
  status: IntegrationStatus;
  credentialLast4: string | null;
  externalPending: boolean;
  statusDetail: string | null;
  connectedAt: Date | null;
  lastTestedAt: Date | null;
  // Recurso liberado pelo plano? Quando bloqueado, a tela mostra o aviso de
  // upgrade no lugar do formulário de conectar — em vez de aceitar a credencial e
  // só então recusar no servidor (connectIntegration gatilha o mesmo gating).
  locked: boolean;
  requiredPlanName: string | null;
};

export async function listIntegrations(user: CurrentUser): Promise<IntegrationView[]> {
  const rows = await db.select().from(integrations).where(eq(integrations.companyId, user.companyId));
  const byKey = new Map<string, Integration>(rows.map((r) => [r.key, r]));
  const features = await companyFeatures(user.companyId);
  return INTEGRATIONS.map((def) => {
    const r = byKey.get(def.key);
    const locked = isFeatureKey(def.key) && !features.has(def.key);
    return {
      ...def,
      status: (r?.status ?? "not_connected") as IntegrationStatus,
      credentialLast4: r?.credentialLast4 ?? null,
      externalPending: r?.externalPending ?? false,
      statusDetail: r?.statusDetail ?? null,
      connectedAt: r?.connectedAt ?? null,
      lastTestedAt: r?.lastTestedAt ?? null,
      locked,
      requiredPlanName: locked && isFeatureKey(def.key) ? PLANS[minPlanForFeature(def.key)].name : null,
    };
  });
}

export async function getIntegration(user: CurrentUser, key: string): Promise<Integration | null> {
  const [r] = await db.select().from(integrations).where(and(eq(integrations.companyId, user.companyId), eq(integrations.key, key))).limit(1);
  return r ?? null;
}
