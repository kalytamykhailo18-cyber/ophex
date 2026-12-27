"use server";

import { randomUUID } from "crypto";
import bcrypt from "bcryptjs";
import { and, eq, ne } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { integrations } from "@/db/schema";
import { requireUser, assertCap } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { integrationDef, canManageIntegrations, last4 } from "@/lib/integrations";
import { encryptSecret } from "@/lib/secrets";
import { hasFeature } from "@/lib/entitlements";
import { isFeatureKey } from "@/lib/billing";

const CFG = "/configuracoes/integracoes";
const ret = (extra?: string) => redirect(`${CFG}${extra ? `?${extra}` : ""}#${extra?.split("=")[1] ?? ""}`);

async function gate() {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  if (!canManageIntegrations(user.role)) redirect("/sem-permissao");
  return user;
}

// Conecta (ou reconecta) uma integração. A credencial é write-only: guardamos só o
// hash e os 4 últimos caracteres. Integrações que dependem de aprovação externa
// ficam "aguardando aprovação" (não é erro).
export async function connectIntegration(formData: FormData): Promise<void> {
  const user = await gate();
  const key = String(formData.get("key") ?? "");
  const def = integrationDef(key);
  if (!def) return;
  // Gating por plano (Fase 7 §6.1): canais/recursos liberados dependem do plano.
  // Instagram e Google Agenda são do Profissional+; o Essencial é barrado aqui.
  if (isFeatureKey(key) && !(await hasFeature(user.companyId, key))) {
    await logAudit(user, { action: "plan.feature_blocked", targetType: "integration", targetLabel: def.name, detail: `Tentou conectar ${def.name} sem o plano que libera o recurso.` });
    return ret(`bloqueado=${key}`);
  }
  const secret = String(formData.get("credential") ?? "").trim();
  if (!secret) return ret(`err=${key}`);

  const pending = Boolean(def.externalApproval);
  const hash = await bcrypt.hash(secret, 8);
  const now = new Date();
  // Canais que recebem mensagens de entrada (Instagram, Fase 7 §1.1) ganham um
  // token de webhook não adivinhável, como o verifyToken dos canais de WhatsApp:
  // a Meta chama /api/webhooks/instagram/<token>. Preserva o token já emitido.
  const inboundChannel = key === "instagram" || key === "gmail" || key === "google_calendar";
  let webhookToken: string | undefined;
  if (inboundChannel) {
    const [existing] = await db
      .select({ webhookToken: integrations.webhookToken })
      .from(integrations)
      .where(and(eq(integrations.companyId, user.companyId), eq(integrations.key, key)))
      .limit(1);
    webhookToken = existing?.webhookToken ?? randomUUID();
  }
  const values = {
    companyId: user.companyId,
    key,
    status: (pending ? "pending" : "connected") as "pending" | "connected",
    credentialLast4: last4(secret),
    credentialHash: hash,
    // §5: também guardamos o segredo cifrado (recuperável) para o caminho live
    // poder chamar o provedor de verdade. Null se não há chave-mestra configurada.
    credentialEnc: encryptSecret(secret),
    credentialSetAt: now,
    externalPending: pending,
    statusDetail: pending ? def.approvalNote ?? "Aguardando aprovação da plataforma." : "Conectado.",
    connectedAt: pending ? null : now,
    ...(inboundChannel ? { webhookToken } : {}),
    updatedAt: now,
  };
  await db
    .insert(integrations)
    .values(values)
    .onConflictDoUpdate({ target: [integrations.companyId, integrations.key], set: values });
  await logAudit(user, { action: "integration.connect", targetType: "integration", targetLabel: def.name, detail: `Conectou a integração ${def.name} (credencial terminada em ${last4(secret)})${pending ? "; aguardando aprovação externa" : ""}.` });
  revalidatePath(CFG);
  ret(`ok=${key}`);
}

// Testa a conexão (simulado na fase atual, mas auditado).
export async function testIntegration(formData: FormData): Promise<void> {
  const user = await gate();
  const key = String(formData.get("key") ?? "");
  const def = integrationDef(key);
  if (!def) return;
  const [row] = await db.select().from(integrations).where(and(eq(integrations.companyId, user.companyId), eq(integrations.key, key))).limit(1);
  if (!row || row.status === "not_connected") return ret(`err=${key}`);
  const detail = row.status === "pending" ? "Ainda aguardando aprovação da plataforma." : row.status === "error" ? "A conexão está com erro. Reautentique abaixo." : "Conexão testada com sucesso.";
  await db.update(integrations).set({ lastTestedAt: new Date(), statusDetail: detail, updatedAt: new Date() }).where(eq(integrations.id, row.id));
  await logAudit(user, { action: "integration.test", targetType: "integration", targetLabel: def.name, detail: `Testou a conexão de ${def.name}: ${detail}` });
  revalidatePath(CFG);
  ret(`tested=${key}`);
}

// Reautentica (rotaciona a credencial) — recupera de erro/token expirado.
export async function reauthIntegration(formData: FormData): Promise<void> {
  const user = await gate();
  const key = String(formData.get("key") ?? "");
  const def = integrationDef(key);
  if (!def) return;
  // Mesmo gating por plano do connectIntegration: reautenticar também REABILITA um
  // canal/recurso. Sem esta checagem, um inquilino que baixou de plano (perdendo o
  // recurso) mantinha uma integração premium viva só reautenticando — um contorno
  // do limite, como o seatCheck que a reativação de profissional passou a aplicar.
  if (isFeatureKey(key) && !(await hasFeature(user.companyId, key))) {
    await logAudit(user, { action: "plan.feature_blocked", targetType: "integration", targetLabel: def.name, detail: `Tentou reautenticar ${def.name} sem o plano que libera o recurso.` });
    return ret(`bloqueado=${key}`);
  }
  const secret = String(formData.get("credential") ?? "").trim();
  if (!secret) return ret(`err=${key}`);
  const now = new Date();
  // Reautenticar respeita a aprovação externa, como o connect: WhatsApp/Instagram/
  // Meta CAPI dependem da Meta liberar antes de valer. Sem isto, reautenticar
  // marcava "conectado" na hora, afirmando uma conexão que a plataforma ainda não
  // aprovou (o resto do produto trata pendente como pendente) — e caminhos que exigem
  // "connected" passariam a agir sobre um canal não liberado. Pendente fica pendente.
  const pending = Boolean(def.externalApproval);
  // Só reautentica uma integração que de fato existe e NÃO está desconectada
  // (ne(status,"not_connected") + RETURNING), como o disconnectIntegration. Sem o
  // gate, o UPDATE casava 0 linhas quando a integração nunca foi conectada (ou já
  // estava desconectada) e MESMO ASSIM gravava "Reautenticou a integração X" —
  // um POST forjado/corrida falsificava a trilha com uma reautenticação que não
  // aconteceu, e podia reviver uma integração desconectada rotulada como reauth
  // (quando o fluxo correto é conectar). A UI só expõe reauth no estado "error",
  // então o caminho legítimo (error -> connected/pending) não é afetado.
  const reauthed = await db
    .update(integrations)
    .set({
      status: pending ? "pending" : "connected",
      credentialLast4: last4(secret),
      credentialHash: await bcrypt.hash(secret, 8),
      credentialEnc: encryptSecret(secret),
      credentialSetAt: now,
      externalPending: pending,
      statusDetail: pending ? def.approvalNote ?? "Aguardando aprovação da plataforma." : "Reautenticado.",
      connectedAt: pending ? null : now,
      updatedAt: now,
    })
    .where(and(eq(integrations.companyId, user.companyId), eq(integrations.key, key), ne(integrations.status, "not_connected")))
    .returning({ id: integrations.id });
  if (!reauthed[0]) { revalidatePath(CFG); return ret(`err=${key}`); }
  await logAudit(user, { action: "integration.reauth", targetType: "integration", targetLabel: def.name, detail: `Reautenticou a integração ${def.name} (credencial terminada em ${last4(secret)})${pending ? "; aguardando aprovação externa" : ""}.` });
  revalidatePath(CFG);
  ret(`ok=${key}`);
}

// Desconecta: apaga a credencial e volta a "não conectado".
export async function disconnectIntegration(formData: FormData): Promise<void> {
  const user = await gate();
  const key = String(formData.get("key") ?? "");
  const def = integrationDef(key);
  if (!def) return;
  // Só desconecta na transição real (ne(status,"not_connected") + RETURNING). Sem o
  // gate, o UPDATE incondicional gravava um audit "Desconectou a integração X" mesmo
  // quando a integração nem existia ou já estava desconectada — um duplo-clique/POST
  // forjado falsificava a trilha com uma desconexão que não aconteceu. O perdedor
  // casa 0 linhas e sai sem auditar; a tela já reflete o estado desconectado.
  const disconnected = await db
    .update(integrations)
    .set({ status: "not_connected", credentialLast4: null, credentialHash: null, credentialEnc: null, credentialSetAt: null, externalPending: false, statusDetail: null, connectedAt: null, lastTestedAt: null, updatedAt: new Date() })
    .where(and(eq(integrations.companyId, user.companyId), eq(integrations.key, key), ne(integrations.status, "not_connected")))
    .returning({ id: integrations.id });
  if (disconnected[0]) {
    await logAudit(user, { action: "integration.disconnect", targetType: "integration", targetLabel: def.name, detail: `Desconectou a integração ${def.name}.` });
    revalidatePath(CFG);
  }
  ret(`off=${key}`);
}
