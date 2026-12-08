"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { payables, settlements, payments, paymentEvents, clinics } from "@/db/schema";
import { requireUser, assertCap, tenantFilter, assertClinicInScope } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { brl } from "@/lib/format";
import { advanceByRecurrence } from "@/lib/books";
import type { CurrentUser } from "@/lib/auth";

const BOOKS = "finance.books" as const;

function parseAmountCents(raw: string): number {
  return Math.round(parseFloat(String(raw).replace(/\./g, "").replace(",", ".")) * 100);
}
function isoOrNull(raw: string): string | null {
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : null;
}

// Resolve a clínica do lançamento: a do usuário quando fixa; senão a informada,
// sempre validada como da empresa e no escopo do usuário.
async function resolveClinic(user: CurrentUser, formClinicId: string): Promise<string | null> {
  if (user.clinicId) return user.clinicId;
  const id = formClinicId || "";
  if (!id) return null;
  const rows = await db
    .select({ id: clinics.id })
    .from(clinics)
    .where(and(eq(clinics.id, id), eq(clinics.companyId, user.companyId)))
    .limit(1);
  if (!rows[0] || !assertClinicInScope(user, id)) return null;
  return id;
}

function revalidateBooks() {
  revalidatePath("/financeiro/contas");
  revalidatePath("/financeiro");
}

// ---- Contas a pagar (AP) ----------------------------------------------------
export async function createPayable(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, BOOKS);
  const category = String(formData.get("category") ?? "").trim() || "Outros";
  const supplier = String(formData.get("supplier") ?? "").trim() || null;
  const description = String(formData.get("description") ?? "").trim();
  const amountCents = parseAmountCents(String(formData.get("amount") ?? ""));
  const dueDate = isoOrNull(String(formData.get("dueDate") ?? ""));
  const recurrence = ["weekly", "monthly"].includes(String(formData.get("recurrence") ?? "")) ? String(formData.get("recurrence")) as "weekly" | "monthly" : "none";
  if (!description || !Number.isFinite(amountCents) || amountCents <= 0) return;
  const clinicId = await resolveClinic(user, String(formData.get("clinicId") ?? ""));
  if (!clinicId) return;

  const nextRunDate = recurrence !== "none" && dueDate ? advanceByRecurrence(dueDate, recurrence) : null;
  await db.insert(payables).values({
    companyId: user.companyId,
    clinicId,
    category,
    supplier,
    description,
    amountCents,
    dueDate,
    recurrence,
    nextRunDate,
    createdBy: user.id,
  });
  await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "payable.create", targetType: "payable", detail: `Criou conta a pagar ${description} (${brl(amountCents)})` });
  revalidateBooks();
}

export async function markPayablePaid(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, BOOKS);
  const id = String(formData.get("id") ?? "");
  const rows = await db.select({ id: payables.id, status: payables.status, amountCents: payables.amountCents }).from(payables).where(and(eq(payables.id, id), tenantFilter(user, payables.companyId, payables.clinicId))).limit(1);
  const p = rows[0];
  if (!p || p.status !== "open") return;
  await db.update(payables).set({ status: "paid", paidAt: new Date(), updatedAt: new Date() }).where(eq(payables.id, id));
  await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "payable.paid", targetType: "payable", targetId: id, detail: `Pagou uma conta de ${brl(p.amountCents)}` });
  revalidateBooks();
}

export async function cancelPayable(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, BOOKS);
  const id = String(formData.get("id") ?? "");
  const reason = String(formData.get("reason") ?? "").trim();
  if (!reason) return;
  const rows = await db.select({ id: payables.id, status: payables.status }).from(payables).where(and(eq(payables.id, id), tenantFilter(user, payables.companyId, payables.clinicId))).limit(1);
  if (!rows[0] || rows[0].status === "canceled") return;
  await db.update(payables).set({ status: "canceled", statusReason: reason, updatedAt: new Date() }).where(eq(payables.id, id));
  await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "payable.cancel", targetType: "payable", targetId: id, detail: `Cancelou uma conta: ${reason}` });
  revalidateBooks();
}

// Gera a PRÓXIMA instância de uma conta recorrente (uma por vez, nunca infinitas
// adiantadas — spec 9.2). Avança a própria data de próxima execução.
export async function generateNextPayable(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, BOOKS);
  const id = String(formData.get("id") ?? "");
  const rows = await db.select().from(payables).where(and(eq(payables.id, id), tenantFilter(user, payables.companyId, payables.clinicId))).limit(1);
  const src = rows[0];
  if (!src || src.recurrence === "none" || !src.nextRunDate) return;

  const dueDate = src.nextRunDate;
  await db.insert(payables).values({
    companyId: src.companyId,
    clinicId: src.clinicId,
    category: src.category,
    supplier: src.supplier,
    description: src.description,
    amountCents: src.amountCents,
    dueDate,
    recurrence: src.recurrence,
    nextRunDate: advanceByRecurrence(dueDate, src.recurrence),
    createdBy: user.id,
  });
  // A origem avança sua própria próxima execução para não regerar a mesma data.
  await db.update(payables).set({ nextRunDate: advanceByRecurrence(dueDate, src.recurrence), updatedAt: new Date() }).where(eq(payables.id, id));
  await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "payable.recur_next", targetType: "payable", targetId: id, detail: `Gerou a próxima instância recorrente (venc. ${dueDate})` });
  revalidateBooks();
}

// ---- Recebível manual (AR) --------------------------------------------------
// Não vem do provedor; marcado como manual para ser distinguível na conciliação.
export async function addManualReceivable(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, BOOKS);
  const description = String(formData.get("description") ?? "").trim();
  const amountCents = parseAmountCents(String(formData.get("amount") ?? ""));
  const dueDate = isoOrNull(String(formData.get("dueDate") ?? ""));
  if (!description || !Number.isFinite(amountCents) || amountCents <= 0) return;
  const clinicId = await resolveClinic(user, String(formData.get("clinicId") ?? ""));
  if (!clinicId) return;

  const [created] = await db
    .insert(payments)
    .values({ companyId: user.companyId, clinicId, patientId: null, description, amountCents, method: "pix", status: "pending", dueDate, isManual: true })
    .returning({ id: payments.id });
  await db.insert(paymentEvents).values({ companyId: user.companyId, paymentId: created.id, type: "created", label: "Recebível manual criado", detail: `${brl(amountCents)} · lançamento manual (não vem do provedor)`, amountCents, actorId: user.id, actorName: user.name });
  await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "receivable.manual_create", targetType: "payment", targetId: created.id, detail: `Lançou um recebível manual de ${brl(amountCents)}` });
  revalidateBooks();
}

// ---- Conciliação (reconciliation) ------------------------------------------
export async function createSettlement(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, BOOKS);
  const reference = String(formData.get("reference") ?? "").trim();
  const amountCents = parseAmountCents(String(formData.get("amount") ?? ""));
  const settledAt = isoOrNull(String(formData.get("settledAt") ?? ""));
  if (!reference || !Number.isFinite(amountCents) || amountCents <= 0 || !settledAt) return;
  const clinicId = await resolveClinic(user, String(formData.get("clinicId") ?? ""));
  if (!clinicId) return;
  await db.insert(settlements).values({ companyId: user.companyId, clinicId, reference, amountCents, settledAt, createdBy: user.id });
  await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "settlement.create", targetType: "settlement", detail: `Registrou repasse ${reference} (${brl(amountCents)})` });
  revalidateBooks();
}

export async function reconcilePayment(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, BOOKS);
  const paymentId = String(formData.get("paymentId") ?? "");
  const settlementId = String(formData.get("settlementId") ?? "");
  if (!paymentId || !settlementId) return;
  // Pagamento pago, no escopo, e repasse da mesma empresa.
  const payRows = await db.select({ id: payments.id, status: payments.status, amountCents: payments.amountCents }).from(payments).where(and(eq(payments.id, paymentId), tenantFilter(user, payments.companyId, payments.clinicId))).limit(1);
  const setRows = await db.select({ id: settlements.id }).from(settlements).where(and(eq(settlements.id, settlementId), eq(settlements.companyId, user.companyId))).limit(1);
  if (!payRows[0] || payRows[0].status !== "paid" || !setRows[0]) return;
  await db.update(payments).set({ settlementId }).where(eq(payments.id, paymentId));
  await db.insert(paymentEvents).values({ companyId: user.companyId, paymentId, type: "reconciled", label: "Conciliado com repasse", detail: `Vinculado ao repasse do provedor`, actorId: user.id, actorName: user.name });
  await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "payment.reconcile", targetType: "payment", targetId: paymentId, detail: `Conciliou um pagamento de ${brl(payRows[0].amountCents)} a um repasse` });
  revalidateBooks();
}

// Desfazer a conciliação de um pagamento (auditado).
export async function unreconcilePayment(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, BOOKS);
  const paymentId = String(formData.get("paymentId") ?? "");
  const rows = await db.select({ id: payments.id }).from(payments).where(and(eq(payments.id, paymentId), tenantFilter(user, payments.companyId, payments.clinicId))).limit(1);
  if (!rows[0]) return;
  await db.update(payments).set({ settlementId: null }).where(eq(payments.id, paymentId));
  await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "payment.unreconcile", targetType: "payment", targetId: paymentId, detail: "Desfez a conciliação de um pagamento" });
  revalidateBooks();
}

