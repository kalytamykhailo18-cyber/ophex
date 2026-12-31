"use server";

// §13 (cross-cutting): inscrição/baixa de Web Push por dispositivo. Chamadas pelo
// componente de inscrição nas preferências (cliente). Escopo sempre pela sessão
// (requireUser), nunca por entrada do cliente além do próprio endpoint/keys que o
// navegador gerou. Resultado discriminado para o cliente ramificar (sem falso ok).

import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { pushSubscriptions } from "@/db/schema";
import { requireUser } from "@/lib/guard";
import { pushDeliveryEnabled, isAllowedPushEndpoint } from "@/lib/push";

export type PushSubResult = { ok: true } | { ok: false; reason: "disabled" | "invalid" | "error" };

type IncomingSub = {
  endpoint?: unknown;
  keys?: { p256dh?: unknown; auth?: unknown } | null;
};

export async function savePushSubscription(sub: IncomingSub, userAgent?: string): Promise<PushSubResult> {
  const user = await requireUser();
  // Honesto: sem par VAPID no ambiente nada será entregue — não guardamos uma
  // inscrição que prometeria avisos que não chegam.
  if (!pushDeliveryEnabled()) return { ok: false, reason: "disabled" };
  const endpoint = typeof sub?.endpoint === "string" ? sub.endpoint.trim() : "";
  const p256dh = typeof sub?.keys?.p256dh === "string" ? sub.keys.p256dh : "";
  const auth = typeof sub?.keys?.auth === "string" ? sub.keys.auth : "";
  if (!endpoint || !p256dh || !auth) return { ok: false, reason: "invalid" };
  // Guarda de SSRF (CWE-918): só guardamos um endpoint https de host público. Um
  // endpoint http, de IP literal (169.254.169.254, 127.0.0.1...) ou host interno
  // nunca é um serviço de push legítimo e viraria um alvo de POST do servidor no
  // disparo do aviso. Recusamos antes de persistir (o sendWebPush repete a guarda).
  if (!isAllowedPushEndpoint(endpoint)) return { ok: false, reason: "invalid" };
  try {
    // O endpoint é único: um mesmo dispositivo que reinscreve atualiza as chaves e
    // passa a pertencer a quem está logado agora (escopo pela sessão).
    await db
      .insert(pushSubscriptions)
      .values({
        companyId: user.companyId,
        userId: user.id,
        endpoint,
        p256dh,
        auth,
        userAgent: userAgent?.slice(0, 300) ?? null,
      })
      .onConflictDoUpdate({
        target: pushSubscriptions.endpoint,
        set: { companyId: user.companyId, userId: user.id, p256dh, auth, userAgent: userAgent?.slice(0, 300) ?? null },
      });
    return { ok: true };
  } catch {
    return { ok: false, reason: "error" };
  }
}

export async function deletePushSubscription(endpoint: string): Promise<PushSubResult> {
  const user = await requireUser();
  const ep = typeof endpoint === "string" ? endpoint.trim() : "";
  if (!ep) return { ok: false, reason: "invalid" };
  try {
    // Só remove uma inscrição do próprio usuário (escopo pela sessão); um endpoint
    // de outro dono é tratado como inexistente (idempotente, sem vazar existência).
    await db
      .delete(pushSubscriptions)
      .where(and(eq(pushSubscriptions.endpoint, ep), eq(pushSubscriptions.userId, user.id), eq(pushSubscriptions.companyId, user.companyId)));
    return { ok: true };
  } catch {
    return { ok: false, reason: "error" };
  }
}
