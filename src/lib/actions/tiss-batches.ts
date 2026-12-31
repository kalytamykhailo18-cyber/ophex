"use server";

import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { tissBatches, tissGuides, insurers, clinics } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";

const LIST = "/financeiro/lotes";
const MANAGEMENT = new Set(["owner", "admin", "manager"]);

async function gate() {
  const user = await requireUser();
  await assertCap(user, "finance.view");
  if (!MANAGEMENT.has(user.role)) redirect("/sem-permissao");
  return user;
}

// Produz um lote: agrupa as guias EMITIDAS de uma operadora ainda sem lote.
export async function createBatch(formData: FormData): Promise<void> {
  const user = await gate();
  const insurerId = String(formData.get("insurerId") ?? "");
  if (!insurerId) return redirect(`${LIST}?err=operadora`);

  // operadora precisa ser da empresa
  const ins = await db
    .select({ id: insurers.id, name: insurers.name })
    .from(insurers)
    .where(and(eq(insurers.id, insurerId), eq(insurers.companyId, user.companyId)))
    .limit(1);
  if (!ins[0]) return redirect(`${LIST}?err=operadora`);

  // O lote é por operadora (nível da empresa). Quem é preso a uma clínica usa a
  // sua; o dono (sem clínica) usa a primeira clínica da empresa para satisfazer o
  // escopo de clínica das listas.
  const clinicId = user.clinicId ?? (await db.select({ id: clinics.id }).from(clinics).where(eq(clinics.companyId, user.companyId)).orderBy(asc(clinics.createdAt)).limit(1))[0]?.id;
  if (!clinicId) return redirect(`${LIST}?err=operadora`);

  // Seção crítica serializada por empresa (advisory lock de transação, liberado no
  // commit). Protege DUAS coisas: (1) o número sequencial do lote — ler max+1 e
  // inserir eram passos separados; dois lotes concorrentes da empresa pegavam o
  // mesmo número e, como há índice único (companyId, number), a 2a estourava
  // violação de unicidade; (2) a atribuição das guias — ler as guias "prontas" e
  // anexá-las ao lote eram passos separados: dois lotes concorrentes da MESMA
  // operadora liam o mesmo conjunto de guias e o segundo gravava guideCount/total
  // do conjunto lido mas anexava ZERO guias (o primeiro já as tomou) — um lote
  // "vazio" afirmando N guias. Sob o lock, o 2o relê e vê o conjunto já vazio.
  // Anexa pelas IDs lidas (não pelo predicado) para count/total baterem exatamente.
  const result = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`tiss-batch:${user.companyId}`}, 0))`);
    const ready = await tx
      .select({ id: tissGuides.id, totalCents: tissGuides.totalCents })
      .from(tissGuides)
      .where(
        and(
          eq(tissGuides.insurerId, insurerId),
          eq(tissGuides.status, "issued"),
          isNull(tissGuides.batchId),
          tenantFilter(user, tissGuides.companyId, tissGuides.clinicId),
        ),
      );
    if (ready.length === 0) return { empty: true as const };

    const total = ready.reduce((s, g) => s + g.totalCents, 0);
    const maxRow = await tx
      .select({ max: sql<number>`coalesce(max(${tissBatches.number}), 0)` })
      .from(tissBatches)
      .where(eq(tissBatches.companyId, user.companyId));
    const nextNumber = Number(maxRow[0]?.max ?? 0) + 1;

    const inserted = await tx
      .insert(tissBatches)
      .values({
        companyId: user.companyId,
        clinicId,
        number: nextNumber,
        insurerId,
        insurerName: ins[0].name,
        status: "open",
        totalCents: total,
        guideCount: ready.length,
        createdBy: user.id,
        createdByName: user.name,
      })
      .returning({ id: tissBatches.id });
    const batchId = inserted[0].id;

    await tx
      .update(tissGuides)
      .set({ batchId })
      .where(inArray(tissGuides.id, ready.map((g) => g.id)));

    return { empty: false as const, batchId, nextNumber, count: ready.length };
  });

  if (result.empty) return redirect(`${LIST}?err=vazio`);

  await logAudit(user, {
    action: "tiss_batch.create",
    targetType: "tiss_batch",
    targetId: result.batchId,
    targetLabel: `Lote ${result.nextNumber}`,
    detail: `Produziu o lote ${result.nextNumber} de ${ins[0].name} com ${result.count} guia(s).`,
  });
  revalidatePath(LIST);
  redirect(`${LIST}/${result.batchId}`);
}

async function loadBatch(user: Awaited<ReturnType<typeof requireUser>>, id: string) {
  const rows = await db
    .select({ id: tissBatches.id, status: tissBatches.status, number: tissBatches.number })
    .from(tissBatches)
    .where(and(eq(tissBatches.id, id), tenantFilter(user, tissBatches.companyId, tissBatches.clinicId)))
    .limit(1);
  return rows[0] ?? null;
}

// Marca o lote como enviado à operadora (a transmissão eletrônica fica pendente de
// credenciais; aqui registra o envio).
export async function markBatchSent(formData: FormData): Promise<void> {
  const user = await gate();
  const id = String(formData.get("id") ?? "");
  if (!id) return;
  const batch = await loadBatch(user, id);
  if (!batch || batch.status !== "open") return redirect(`${LIST}/${id}?err=estado`);
  // Transição condicionada (RETURNING): não envia um lote que foi conciliado ou
  // cancelado entre a leitura e a escrita.
  const sent = await db
    .update(tissBatches)
    .set({ status: "sent", sentAt: new Date() })
    .where(and(eq(tissBatches.id, id), eq(tissBatches.companyId, user.companyId), eq(tissBatches.status, "open")))
    .returning({ id: tissBatches.id });
  if (!sent[0]) return redirect(`${LIST}/${id}?err=estado`);
  await logAudit(user, { action: "tiss_batch.sent", targetType: "tiss_batch", targetId: id, detail: `Enviou o lote ${batch.number} à operadora.` });
  revalidatePath(`${LIST}/${id}`);
  revalidatePath(LIST);
  redirect(`${LIST}/${id}`);
}

// Concilia o lote contra as guias: grava o valor pago por guia (campos paid_<id>,
// em reais), soma no lote e marca quitado. A glosa é faturado - pago.
export async function settleBatch(formData: FormData): Promise<void> {
  const user = await gate();
  const id = String(formData.get("id") ?? "");
  if (!id) return;
  const batch = await loadBatch(user, id);
  if (!batch || (batch.status !== "open" && batch.status !== "sent")) return redirect(`${LIST}/${id}?err=estado`);

  // Concilia dentro de uma transação que TRAVA a linha do lote (FOR UPDATE) e
  // relê o estado sob a trava: assim um cancelBatch não solta as guias no meio da
  // conciliação (ele bloqueia na trava e, ao assumir, vê "settled" e desiste), e
  // não fica um lote "quitado" com guias já destacadas — nem duas conciliações
  // simultâneas gravam valores diferentes por cima uma da outra.
  let settledTotal = 0;
  const settled = await db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ status: tissBatches.status })
      .from(tissBatches)
      .where(and(eq(tissBatches.id, id), eq(tissBatches.companyId, user.companyId)))
      .for("update");
    if (!locked || (locked.status !== "open" && locked.status !== "sent")) return "estado" as const;
    const guides = await tx
      .select({ id: tissGuides.id, totalCents: tissGuides.totalCents })
      .from(tissGuides)
      .where(and(eq(tissGuides.batchId, id), eq(tissGuides.companyId, user.companyId)));
    // Primeiro VALIDA todos os valores pagos e só então grava: um valor ilegível
    // (ex.: texto, negativo) não pode ser silenciosamente tratado como R$0 — isso
    // conciliaria a guia como glosa TOTAL sem o operador perceber (§52 nunca um
    // sucesso falso; não confiar no cliente, §23). Campo em branco = pago integral
    // (faturado). Aceita vírgula decimal (pt-BR) além do ponto; um número com ponto
    // decimal continua parseado igual (sem vírgula, o replace é no-op). Fora da faixa
    // (NaN/negativo) aborta a conciliação inteira com aviso claro, nada é gravado.
    const amounts: { id: string; capped: number }[] = [];
    for (const g of guides) {
      const raw = formData.get(`paid_${g.id}`);
      const s = raw == null ? "" : String(raw).trim();
      let capped: number;
      if (s === "") {
        capped = g.totalCents; // pago integral
      } else {
        const n = Number(s.replace(",", "."));
        if (!Number.isFinite(n) || n < 0) return "valor" as const;
        capped = Math.min(Math.round(n * 100), g.totalCents);
      }
      amounts.push({ id: g.id, capped });
      settledTotal += capped;
    }
    for (const a of amounts) {
      await tx.update(tissGuides).set({ settledCents: a.capped }).where(and(eq(tissGuides.id, a.id), eq(tissGuides.companyId, user.companyId)));
    }
    await tx.update(tissBatches).set({ status: "settled", settledCents: settledTotal, settledAt: new Date() }).where(and(eq(tissBatches.id, id), eq(tissBatches.companyId, user.companyId)));
    return "ok" as const;
  });
  if (settled !== "ok") return redirect(`${LIST}/${id}?err=${settled}`);
  await logAudit(user, { action: "tiss_batch.settle", targetType: "tiss_batch", targetId: id, detail: `Conciliou o lote ${batch.number}: pago ${(settledTotal / 100).toFixed(2)}.` });
  revalidatePath(`${LIST}/${id}`);
  revalidatePath(LIST);
  redirect(`${LIST}/${id}`);
}

// Resultado do cancelamento: chamado pelo ConfirmSubmitButton (cliente,
// imperativo), que mostra o desfecho REAL. Um lote já conciliado/cancelado, ou uma
// corrida perdida sob a trava, não podem virar o aviso fixo "Lote cancelado."
// (§52). Antes a recusa fazia redirect() dentro de uma ação chamada
// imperativamente — o que lança NEXT_REDIRECT e não dá feedback limpo.
export type CancelBatchResult = { ok: true } | { ok: false; error: string };

// Cancela o lote e solta as guias (voltam a emitidas, sem lote).
export async function cancelBatch(formData: FormData): Promise<CancelBatchResult> {
  const user = await gate();
  const id = String(formData.get("id") ?? "");
  if (!id) return { ok: false, error: "Lote inválido." };
  const batch = await loadBatch(user, id);
  if (!batch || batch.status === "settled") return { ok: false, error: "Este lote não pode ser cancelado (já conciliado ou indisponível). Atualizamos a tela." };
  // Mesma trava do settleBatch: lote conciliado (ou já cancelado) não é desfeito
  // por aqui; settle e cancel serializam na linha do lote, quem chega depois desiste.
  const done = await db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ status: tissBatches.status })
      .from(tissBatches)
      .where(and(eq(tissBatches.id, id), eq(tissBatches.companyId, user.companyId)))
      .for("update");
    if (!locked || locked.status === "settled" || locked.status === "cancelled") return false;
    await tx.update(tissGuides).set({ batchId: null, settledCents: null }).where(and(eq(tissGuides.batchId, id), eq(tissGuides.companyId, user.companyId)));
    await tx.update(tissBatches).set({ status: "cancelled" }).where(and(eq(tissBatches.id, id), eq(tissBatches.companyId, user.companyId)));
    return true;
  });
  if (!done) return { ok: false, error: "O lote mudou de estado antes do cancelamento (ex.: já conciliado ou cancelado). Atualizamos a tela." };
  await logAudit(user, { action: "tiss_batch.cancel", targetType: "tiss_batch", targetId: id, detail: `Cancelou o lote ${batch.number} e soltou as guias.` });
  // Sem redirect: o botão cliente confirma, dá o aviso e atualiza a página no lugar.
  revalidatePath(`${LIST}/${id}`);
  revalidatePath(LIST);
  return { ok: true };
}
