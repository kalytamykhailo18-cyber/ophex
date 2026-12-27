"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { reportSchedules } from "@/db/schema";
import { requireUser } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { reportOptionsFor, findOption, companyUsers } from "@/lib/report-schedules-server";
import { isFrequency, isFormat, computeNextRun, isValidEmail, canScheduleForOthers } from "@/lib/report-schedules";
import type { ScheduleRecipient } from "@/db/schema";

const PATH = "/relatorios/agendamentos";

// Cria um agendamento de entrega (13.9). Reforça: o relatório tem de ser um que o
// usuário pode ver; quem não é dono/admin só agenda para si; dado sensível por
// e-mail externo exige aprovação explícita e fica auditado.
export async function createSchedule(formData: FormData): Promise<void> {
  const user = await requireUser();

  // Seleção "kind:ref" (ref pode conter "-", nunca ":").
  const sel = String(formData.get("report") ?? "");
  const idx = sel.indexOf(":");
  const kind = idx >= 0 ? sel.slice(0, idx) : "";
  const ref = idx >= 0 ? sel.slice(idx + 1) : "";
  const options = await reportOptionsFor(user);
  const option = findOption(options, kind, ref);
  if (!option) return; // relatório fora do alcance do usuário

  const frequency = String(formData.get("frequency") ?? "weekly");
  const format = String(formData.get("format") ?? "in_app");
  if (!isFrequency(frequency) || !isFormat(format)) return;

  const forOthers = canScheduleForOthers(user.role);
  const recipients: ScheduleRecipient[] = [];

  if (forOthers) {
    const wantUsers = formData.getAll("recipientUser").map(String).filter(Boolean);
    const everyone = await companyUsers(user);
    for (const id of wantUsers) {
      const u = everyone.find((e) => e.id === id);
      if (u) recipients.push({ type: "user", value: u.id, label: u.name });
    }
    const emailRaw = String(formData.get("externalEmail") ?? "").trim();
    if (emailRaw) {
      // Permite uma lista separada por vírgula; só e-mails válidos entram.
      const parsed = emailRaw.split(",").map((x) => x.trim()).filter(Boolean);
      const valid = parsed.filter((e) => isValidEmail(e));
      // Se a pessoa digitou endereços e nenhum é válido, não cria em silêncio um
      // envio só para ela mesma: avisa que o e-mail externo não foi aceito.
      if (valid.length === 0) redirect(`${PATH}?err=email`);
      for (const e of valid) recipients.push({ type: "email", value: e });
    }
  }
  // Sempre garante ao menos o próprio usuário; quem não é dono/admin fica só com ele.
  if (!forOthers || recipients.length === 0) {
    recipients.length = 0;
    recipients.push({ type: "user", value: user.id, label: user.name });
  }

  const external = recipients.some((r) => r.type === "email");
  const requiresApproval = option.sensitive && format === "email_csv" && external;
  let approvedBy: string | null = null;
  let approvedByName: string | null = null;
  let approvedAt: Date | null = null;
  if (requiresApproval) {
    const approved = String(formData.get("approveSensitive") ?? "") === "on";
    // A aprovação é do dono/admin; sem ela, não cria — e avisa o porquê em vez
    // de falhar em silêncio quando a pessoa esquece de marcar a caixa.
    if (!canScheduleForOthers(user.role)) return;
    if (!approved) redirect(`${PATH}?err=aprovacao`);
    approvedBy = user.id;
    approvedByName = user.name;
    approvedAt = new Date();
  }

  const [created] = await db
    .insert(reportSchedules)
    .values({
      companyId: user.companyId,
      createdBy: user.id,
      reportKind: option.kind,
      reportRef: option.ref,
      label: option.label,
      frequency: frequency as "daily" | "weekly" | "monthly",
      format: format as "in_app" | "email_csv",
      recipients,
      requiresApproval,
      approvedBy,
      approvedByName,
      approvedAt,
      nextRunAt: computeNextRun(frequency),
    })
    .returning({ id: reportSchedules.id });

  await logAudit(user, {
    action: "report.schedule.create",
    targetType: "report_schedule",
    targetId: created.id,
    targetLabel: option.label,
    detail: `Agendou "${option.label}" (${frequency}, ${format}) para ${recipients.length} destinatário(s)${requiresApproval ? "; dado sensível por e-mail externo aprovado" : ""}.`,
  });
  revalidatePath(PATH);
  redirect(PATH);
}

export async function toggleSchedule(formData: FormData): Promise<void> {
  const user = await requireUser();
  const id = String(formData.get("id") ?? "");
  const [s] = await db.select().from(reportSchedules).where(and(eq(reportSchedules.id, id), eq(reportSchedules.companyId, user.companyId))).limit(1);
  if (!s) return;
  if (s.createdBy !== user.id && !canScheduleForOthers(user.role)) return;
  const enabled = !s.enabled;
  // Flip condicionado ao estado OBSERVADO (eq enabled = s.enabled lido) + RETURNING:
  // s.enabled e anterior a escrita. Sem o gate, um duplo clique (ou dois gestores)
  // gravava DUAS trilhas "Reativou/Pausou o agendamento" com so uma transicao real.
  // Mesmo padrao dos toggles gated do app (archivePipeline/togglePublicPage).
  const flipped = await db
    .update(reportSchedules)
    .set({ enabled, updatedAt: new Date() })
    .where(and(eq(reportSchedules.id, id), eq(reportSchedules.enabled, s.enabled)))
    .returning({ id: reportSchedules.id });
  if (flipped[0]) {
    await logAudit(user, { action: "report.schedule.toggle", targetType: "report_schedule", targetId: id, targetLabel: s.label, detail: enabled ? `Reativou o agendamento "${s.label}".` : `Pausou o agendamento "${s.label}".` });
  }
  revalidatePath(PATH);
}

export async function deleteSchedule(formData: FormData): Promise<void> {
  const user = await requireUser();
  const id = String(formData.get("id") ?? "");
  const [s] = await db.select().from(reportSchedules).where(and(eq(reportSchedules.id, id), eq(reportSchedules.companyId, user.companyId))).limit(1);
  if (!s) return;
  if (s.createdBy !== user.id && !canScheduleForOthers(user.role)) return;
  // So audita quem de fato removeu a linha (DELETE ... RETURNING): sem isto, um duplo
  // clique gravava DUAS trilhas "Removeu o agendamento" (a 2a sobre uma linha ja
  // apagada). Mesmo padrao dos deletes gated (quick-replies/reminders/whatsapp-templates).
  const removed = await db.delete(reportSchedules).where(eq(reportSchedules.id, id)).returning({ id: reportSchedules.id });
  if (!removed[0]) {
    revalidatePath(PATH);
    return;
  }
  await logAudit(user, { action: "report.schedule.delete", targetType: "report_schedule", targetId: id, targetLabel: s.label, detail: `Removeu o agendamento "${s.label}".` });
  revalidatePath(PATH);
}
