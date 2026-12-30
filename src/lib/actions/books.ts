"use server";

import { and, eq, isNull, isNotNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { payables, settlements, payments, paymentEvents, clinics } from "@/db/schema";
import { requireUser, assertCap, tenantFilter, assertClinicInScope } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { brl, parseAmountCents } from "@/lib/format";
import { advanceByRecurrence } from "@/lib/books";
import type { CurrentUser } from "@/lib/auth";

const BOOKS = "finance.books" as const;

// dueDate/nextRunDate/settledAt são colunas `date` do Postgres, que REJEITA uma
// data impossível ('2026-02-30'::date estoura). O shape \d{4}-\d{2}-\d{2} não basta:
// precisa ser uma data de calendário real, senão o insert cai no 500 (as ações aqui
// retornam void, não dá para mostrar erro). Valida por round-trip em UTC (mesmo
// critério de clinical isCalendarDate / custom-fields / import normDate); impossível
// vira null, tratado como "sem data" pelos chamadores (como já acontecia com shape
// inválido).
function isoOrNull(raw: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!m) return null;
  const y = +m[1], mo = +m[2], d = +m[3];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return raw;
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

export type PayableActionResult = { ok: true } | { ok: false; error: string };

export async function markPayablePaid(formData: FormData): Promise<PayableActionResult> {
  const user = await requireUser();
  await assertCap(user, BOOKS);
  const id = String(formData.get("id") ?? "");
  const rows = await db.select({ id: payables.id, status: payables.status, amountCents: payables.amountCents }).from(payables).where(and(eq(payables.id, id), tenantFilter(user, payables.companyId, payables.clinicId))).limit(1);
  const p = rows[0];
  // Sem falso sucesso (§52-56): o botão é ciente-de-resultado, então uma recusa
  // mostra o motivo REAL em vez de "Conta marcada como paga." fixo. Antes era void:
  // se a conta tivesse sido CANCELADA noutra aba entre carregar a lista e confirmar,
  // o retorno silencioso deixava o botão afirmar que foi paga — mentira (o estado
  // final é "cancelada", não casa com o aviso).
  if (!p) return { ok: false, error: "Conta não encontrada. Atualizamos a tela." };
  if (p.status === "paid") return { ok: false, error: "Esta conta já estava paga. Atualizamos a tela." };
  if (p.status === "canceled") return { ok: false, error: "Esta conta foi cancelada e não pode ser marcada como paga. Atualizamos a tela." };
  // Escrita condicionada ao estado lido (RETURNING): se a conta foi cancelada entre
  // a leitura e a escrita (ex.: noutra aba), NÃO a marca como paga — registrar
  // pagamento sobre uma conta cancelada é inconsistência financeira. Só audita se
  // esta chamada efetivamente pagou.
  const paid = await db
    .update(payables)
    .set({ status: "paid", paidAt: new Date(), updatedAt: new Date() })
    .where(and(eq(payables.id, id), eq(payables.status, "open")))
    .returning({ id: payables.id });
  if (!paid[0]) return { ok: false, error: "A conta mudou de estado antes da ação (foi paga ou cancelada em paralelo). Atualizamos a tela." };
  await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "payable.paid", targetType: "payable", targetId: id, detail: `Pagou uma conta de ${brl(p.amountCents)}` });
  revalidateBooks();
  return { ok: true };
}

export async function cancelPayable(formData: FormData): Promise<PayableActionResult> {
  const user = await requireUser();
  await assertCap(user, BOOKS);
  const id = String(formData.get("id") ?? "");
  const reason = String(formData.get("reason") ?? "").trim();
  if (!reason) return { ok: false, error: "Informe o motivo para cancelar a conta." };
  const rows = await db.select({ id: payables.id, status: payables.status }).from(payables).where(and(eq(payables.id, id), tenantFilter(user, payables.companyId, payables.clinicId))).limit(1);
  const p = rows[0];
  if (!p) return { ok: false, error: "Conta não encontrada. Atualizamos a tela." };
  if (p.status === "canceled") return { ok: false, error: "Esta conta já estava cancelada. Atualizamos a tela." };
  // Só uma conta ABERTA pode ser cancelada. Antes a guarda bloqueava apenas o estado
  // "canceled" e o UPDATE usava ne("canceled"), então uma conta PAGA noutra aba entre
  // carregar a lista e clicar "Cancelar" (o botão só aparece em "open", mas o estado
  // pode ter mudado) seria cancelada mesmo já paga — inconsistência financeira
  // (um pagamento já lançado no caixa viraria uma conta cancelada). Agora exige "open".
  if (p.status === "paid") return { ok: false, error: "Esta conta já foi paga e não pode ser cancelada. Atualizamos a tela." };
  // Cancelar uma conta recorrente encerra a série: zera a próxima execução para
  // não continuar gerando instâncias de uma conta que foi cancelada. Condicionado
  // ao estado (RETURNING): não cancela (nem re-audita) uma conta já paga/cancelada em
  // paralelo; só o primeiro cancelamento de uma conta aberta vence.
  const canceled = await db
    .update(payables)
    .set({ status: "canceled", statusReason: reason, nextRunDate: null, updatedAt: new Date() })
    .where(and(eq(payables.id, id), eq(payables.status, "open")))
    .returning({ id: payables.id });
  if (!canceled[0]) return { ok: false, error: "A conta mudou de estado antes do cancelamento (foi paga ou cancelada em paralelo). Atualizamos a tela." };
  await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "payable.cancel", targetType: "payable", targetId: id, detail: `Cancelou uma conta: ${reason}` });
  revalidateBooks();
  return { ok: true };
}

// Gera a PRÓXIMA instância de uma conta recorrente (uma por vez, nunca infinitas
// adiantadas — spec 9.2). Avança a própria data de próxima execução.
export async function generateNextPayable(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, BOOKS);
  const id = String(formData.get("id") ?? "");
  const rows = await db.select().from(payables).where(and(eq(payables.id, id), tenantFilter(user, payables.companyId, payables.clinicId))).limit(1);
  const src = rows[0];
  // Uma conta cancelada não gera mais ocorrências (rede de segurança para linhas
  // já canceladas antes de a próxima execução passar a ser zerada no cancelamento).
  if (!src || src.recurrence === "none" || !src.nextRunDate || src.status === "canceled") return;

  const dueDate = src.nextRunDate;
  // A instância gerada é uma conta AVULSA (recurrence "none", sem nextRunDate): a
  // recorrência mora só na conta de origem (a âncora da série), que avança sua
  // própria nextRunDate abaixo. Se a instância herdasse recurrence+nextRunDate, ela
  // também viraria uma geradora (o botão "Gerar próxima" aparece para toda conta
  // com recurrence!=none e nextRunDate) e a série se duplicaria a cada clique.
  //
  // CLAIM atômico contra duplo-clique/execução concorrente: antes era
  // ler→inserir→avançar (check-then-act); dois cliques liam a MESMA nextRunDate e
  // cada um inseria uma instância (conta duplicada para o mesmo vencimento). Agora
  // o avanço da origem é condicionado a nextRunDate AINDA ser dueDate (RETURNING);
  // só quem de fato avançou insere a instância. O perdedor sai sem inserir nada.
  const generated = await db.transaction(async (tx) => {
    const claimed = await tx
      .update(payables)
      .set({ nextRunDate: advanceByRecurrence(dueDate, src.recurrence), updatedAt: new Date() })
      .where(and(eq(payables.id, id), eq(payables.nextRunDate, dueDate)))
      .returning({ id: payables.id });
    if (claimed.length === 0) return false;
    await tx.insert(payables).values({
      companyId: src.companyId,
      clinicId: src.clinicId,
      category: src.category,
      supplier: src.supplier,
      description: src.description,
      amountCents: src.amountCents,
      dueDate,
      recurrence: "none",
      nextRunDate: null,
      createdBy: user.id,
    });
    return true;
  });
  if (!generated) return;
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
  // Pagamento pago, no escopo, e repasse no MESMO escopo do usuário. O pagamento já
  // passa por tenantFilter (empresa + clínica, para quem é preso a uma clínica), mas
  // o repasse só checava a empresa — assimetria de escopo: um financeiro preso à
  // clínica A podia vincular o pagamento da clínica A a um repasse da clínica B (mesma
  // empresa) via POST forjado, cruzando a fronteira de clínica e contaminando o total
  // conciliado do repasse de outra unidade. tenantFilter alinha os dois lados: o dono
  // (sem clínica) concilia em toda a empresa; o usuário de clínica, só na sua.
  const payRows = await db.select({ id: payments.id, status: payments.status, amountCents: payments.amountCents }).from(payments).where(and(eq(payments.id, paymentId), tenantFilter(user, payments.companyId, payments.clinicId))).limit(1);
  const setRows = await db.select({ id: settlements.id }).from(settlements).where(and(eq(settlements.id, settlementId), tenantFilter(user, settlements.companyId, settlements.clinicId))).limit(1);
  if (!payRows[0] || payRows[0].status !== "paid" || !setRows[0]) return;
  // Vínculo atômico condicionado a AINDA estar SEM repasse (settlementId IS NULL) +
  // RETURNING. A UI só oferece conciliar pagamentos não conciliados (e "desfazer"
  // para os já vinculados), então esta é a rede de segurança para um POST
  // direto/repetido: sem ela, (a) um duplo-clique gravava um 2o paymentEvent
  // "reconciled" e auditava de novo (o "ruído de reconciliação") e (b) um POST
  // forjado movia o pagamento de um repasse para OUTRO em silêncio, sem rastro —
  // para trocar de repasse é preciso desfazer primeiro (unreconcilePayment).
  const linked = await db
    .update(payments)
    .set({ settlementId })
    .where(and(eq(payments.id, paymentId), isNull(payments.settlementId)))
    .returning({ id: payments.id });
  if (!linked[0]) {
    revalidateBooks();
    return;
  }
  await db.insert(paymentEvents).values({ companyId: user.companyId, paymentId, type: "reconciled", label: "Conciliado com repasse", detail: `Vinculado ao repasse do provedor`, actorId: user.id, actorName: user.name });
  await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "payment.reconcile", targetType: "payment", targetId: paymentId, detail: `Conciliou um pagamento de ${brl(payRows[0].amountCents)} a um repasse` });
  revalidateBooks();
}

// Desfazer a conciliação de um pagamento (auditado).
export async function unreconcilePayment(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, BOOKS);
  const paymentId = String(formData.get("paymentId") ?? "");
  const rows = await db.select({ id: payments.id, amountCents: payments.amountCents }).from(payments).where(and(eq(payments.id, paymentId), tenantFilter(user, payments.companyId, payments.clinicId))).limit(1);
  if (!rows[0]) return;
  // Desvínculo atômico condicionado a AINDA ter repasse (settlementId IS NOT NULL) +
  // RETURNING: desfazer sobre um pagamento SEM conciliação (ou um duplo-clique) não
  // deve gravar auditoria/evento falsos de "desfez" sem nada ter mudado. E, espelhando
  // o reconcilePayment (que grava um paymentEvent ao vincular), o desfazer passa a
  // registrar o evento na linha do tempo — sem ele, o histórico do pagamento mostrava
  // "Conciliado com repasse" e nunca o desfazer. Usa o tipo genérico "note" (não há
  // valor de enum "unreconciled" e criá-lo exigiria DDL na base viva).
  const unlinked = await db
    .update(payments)
    .set({ settlementId: null })
    .where(and(eq(payments.id, paymentId), isNotNull(payments.settlementId)))
    .returning({ id: payments.id });
  if (!unlinked[0]) {
    revalidateBooks();
    return;
  }
  await db.insert(paymentEvents).values({ companyId: user.companyId, paymentId, type: "note", label: "Conciliação desfeita", detail: "Desvinculado do repasse do provedor", actorId: user.id, actorName: user.name });
  await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "payment.unreconcile", targetType: "payment", targetId: paymentId, detail: `Desfez a conciliação de um pagamento de ${brl(rows[0].amountCents)}` });
  revalidateBooks();
}

