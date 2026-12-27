"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { savedReports, reportSchedules } from "@/db/schema";
import { requireUser } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { canBuild, normalizeConfig, subjectByKey } from "@/lib/report-builder";
import { assertFeature } from "@/lib/entitlements";
import type { SavedReportConfig } from "@/db/schema";

function parseConfig(raw: string): Partial<SavedReportConfig> {
  try {
    const o = JSON.parse(raw);
    return typeof o === "object" && o ? o : {};
  } catch {
    return {};
  }
}

// Cria (ou atualiza, se for do autor) um relatório salvo. Só papéis de gestão
// constroem (13.8); a configuração é renormalizada contra o que o papel pode ver,
// então ninguém salva um assunto/campo fora da sua permissão.
export async function saveReport(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (!canBuild(user.role)) throw new Error("Sem permissão para construir relatórios.");
  // Gating por plano (Fase 7 §6.1): relatórios personalizados são do Profissional+.
  await assertFeature(user, "report_builder");

  const name = String(formData.get("name") ?? "").trim().slice(0, 120);
  const visibility = String(formData.get("visibility") ?? "private") === "company" ? "company" : "private";
  const config = normalizeConfig(parseConfig(String(formData.get("config") ?? "{}")), user.capabilities);
  const editId = String(formData.get("id") ?? "").trim() || null;
  if (!name || !config) return;

  if (editId) {
    // Atualização só pelo autor.
    const [existing] = await db.select().from(savedReports).where(and(eq(savedReports.id, editId), eq(savedReports.companyId, user.companyId))).limit(1);
    if (!existing || existing.ownerId !== user.id) return;
    await db.update(savedReports).set({ name, subject: config.subject, config, visibility, updatedAt: new Date() }).where(eq(savedReports.id, editId));
    await logAudit(user, { action: "report.save", targetType: "report", targetId: editId, targetLabel: name, detail: `Atualizou o relatório "${name}" (${subjectByKey(config.subject)?.label ?? config.subject}, ${visibility === "company" ? "empresa" : "privado"})` });
    revalidatePath("/relatorios/novo");
    redirect(`/relatorios/novo?saved=${editId}`);
  }

  const [created] = await db
    .insert(savedReports)
    .values({ companyId: user.companyId, ownerId: user.id, name, subject: config.subject, config, visibility })
    .returning({ id: savedReports.id });
  await logAudit(user, { action: "report.save", targetType: "report", targetId: created.id, targetLabel: name, detail: `Salvou o relatório "${name}" (${subjectByKey(config.subject)?.label ?? config.subject}, ${visibility === "company" ? "empresa" : "privado"})` });
  revalidatePath("/relatorios/novo");
  redirect(`/relatorios/novo?saved=${created.id}`);
}

export async function duplicateReport(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (!canBuild(user.role)) throw new Error("Sem permissão.");
  const id = String(formData.get("id") ?? "").trim();
  const [r] = await db.select().from(savedReports).where(and(eq(savedReports.id, id), eq(savedReports.companyId, user.companyId))).limit(1);
  // Pode duplicar o próprio ou um compartilhado da empresa.
  if (!r || (r.ownerId !== user.id && r.visibility !== "company")) return;
  const subject = subjectByKey(r.subject);
  if (!subject || !user.capabilities.includes(subject.cap)) return;
  const [created] = await db
    .insert(savedReports)
    .values({ companyId: user.companyId, ownerId: user.id, name: `${r.name} (cópia)`, subject: r.subject, config: r.config, visibility: "private" })
    .returning({ id: savedReports.id });
  await logAudit(user, { action: "report.duplicate", targetType: "report", targetId: created.id, targetLabel: r.name, detail: `Duplicou o relatório "${r.name}"` });
  revalidatePath("/relatorios/novo");
  redirect(`/relatorios/novo?saved=${created.id}`);
}

export async function deleteReport(formData: FormData): Promise<void> {
  const user = await requireUser();
  const id = String(formData.get("id") ?? "").trim();
  const [r] = await db.select().from(savedReports).where(and(eq(savedReports.id, id), eq(savedReports.companyId, user.companyId))).limit(1);
  if (!r || r.ownerId !== user.id) return; // só o autor apaga
  // Reivindica a remoção com DELETE ... RETURNING e só audita/limpa órfãos quando uma
  // linha foi de fato apagada: o select-then-delete-then-audit antigo gravava um
  // "Apagou o relatório" falso (e re-rodava a limpeza de agendamentos) num duplo
  // clique — os dois liam r, ambos auditavam, mas o 2o DELETE não apagava nada.
  const removed = await db.delete(savedReports).where(and(eq(savedReports.id, id), eq(savedReports.companyId, user.companyId))).returning({ id: savedReports.id });
  if (removed[0]) {
    // Agendamentos de entrega que apontavam para este relatório salvo ficariam
    // órfãos (o alvo deixou de existir): remove-os junto para a central de
    // agendamentos não listar a entrega de um relatório apagado.
    const orphans = await db
      .delete(reportSchedules)
      .where(and(eq(reportSchedules.companyId, user.companyId), eq(reportSchedules.reportKind, "saved"), eq(reportSchedules.reportRef, id)))
      .returning({ id: reportSchedules.id });
    await logAudit(user, { action: "report.delete", targetType: "report", targetId: id, targetLabel: r.name, detail: `Apagou o relatório "${r.name}"${orphans.length > 0 ? `; removeu ${orphans.length} agendamento(s) de entrega vinculado(s)` : ""}` });
    revalidatePath("/relatorios/novo");
    if (orphans.length > 0) revalidatePath("/relatorios/agendamentos");
  }
  redirect("/relatorios/novo");
}
