import "server-only";
import { db } from "@/db";
import { platformAuditLogs } from "@/db/schema";
import type { CurrentOperator } from "@/lib/platform/auth";

export type PlatformAuditEntry = {
  action: string;
  targetType?: string | null;
  targetCompanyId?: string | null;
  targetLabel?: string | null;
  reason?: string | null;
  detail: string;
};

// Grava um evento imutável no back-office. Best-effort: nunca derruba a ação.
export async function logPlatformAudit(op: CurrentOperator, entry: PlatformAuditEntry): Promise<void> {
  try {
    await db.insert(platformAuditLogs).values({
      operatorId: op.id,
      operatorName: op.name,
      action: entry.action,
      targetType: entry.targetType ?? null,
      targetCompanyId: entry.targetCompanyId ?? null,
      targetLabel: entry.targetLabel ?? null,
      reason: entry.reason ?? null,
      detail: entry.detail,
    });
  } catch {
    // intencionalmente silencioso
  }
}
