"use server";

import { and, eq, ne, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import {
  tissGuides,
  tissGuideItems,
  tissBatches,
  appointments,
  patients,
  insurancePlans,
  insurers,
  services,
  users,
} from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { parseAmountCents } from "@/lib/format";
import { logAudit } from "@/lib/audit";

const LIST = "/financeiro/guias";
const MANAGEMENT = new Set(["owner", "admin", "manager"]);
// Código TUSS padrão da consulta em consultório (tabela ANS 22).
const DEFAULT_CONSULTA_TUSS = "10101012";

async function recomputeTotal(guideId: string) {
  // Serializa recomputos concorrentes do MESMO total de guia com trava de linha
  // (SELECT ... FOR UPDATE), como o recompute do total do lote em cancelTissGuide. Sem isso,
  // dois add/remove de item da mesma guia em paralelo (ou add+remove) podiam deixar
  // o totalCents DEFASADO: o SELECT agregado de um recompute lia os itens antes de o
  // outro gravar, e seu UPDATE sobrescrevia o recompute mais novo (lost update). Como
  // os recomputes rodam fora da transação do insert/delete (o lock da linha já foi
  // solto), nada os serializava. O total da guia é o que se fatura ao convênio, então
  // um valor defasado emite a maior ou a menor. A trava força os recomputes a correr
  // um após o outro; o último lê o conjunto final de itens e grava o total certo.
  return await db.transaction(async (tx) => {
    const [g] = await tx
      .select({ id: tissGuides.id })
      .from(tissGuides)
      .where(eq(tissGuides.id, guideId))
      .for("update");
    if (!g) return 0;
    const items = await tx
      .select({ totalCents: tissGuideItems.totalCents })
      .from(tissGuideItems)
      .where(eq(tissGuideItems.guideId, guideId));
    const total = items.reduce((s, i) => s + i.totalCents, 0);
    await tx.update(tissGuides).set({ totalCents: total }).where(eq(tissGuides.id, guideId));
    return total;
  });
}

// Gera uma guia TISS a partir de um agendamento em convênio. Traz o beneficiário,
// o plano+ANS e a autorização, e cria o item de consulta (ou do serviço do
// agendamento) com o código TUSS e o preço de convênio.
export async function generateTissGuide(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "finance.view");
  const appointmentId = String(formData.get("appointmentId") ?? "");
  if (!appointmentId) return redirect(`/agenda`);

  const apptRows = await db
    .select({
      id: appointments.id,
      clinicId: appointments.clinicId,
      patientId: appointments.patientId,
      doctorId: appointments.doctorId,
      serviceId: appointments.serviceId,
      payerType: appointments.payerType,
      insurancePlanId: appointments.insurancePlanId,
      authorizationCode: appointments.authorizationCode,
    })
    .from(appointments)
    .where(and(eq(appointments.id, appointmentId), tenantFilter(user, appointments.companyId, appointments.clinicId)))
    .limit(1);
  const appt = apptRows[0];
  if (!appt) return redirect(`/agenda`);
  if (appt.payerType !== "insurance") return redirect(`/agenda/${appointmentId}?err=particular`);

  // uma guia por agendamento (não duplica)
  const existing = await db
    .select({ id: tissGuides.id })
    .from(tissGuides)
    .where(and(eq(tissGuides.appointmentId, appointmentId), eq(tissGuides.companyId, user.companyId)))
    .limit(1);
  if (existing[0]) return redirect(`${LIST}/${existing[0].id}`);

  // plano + operadora (ANS) para o snapshot
  let planName: string | null = null;
  let insurerId: string | null = null;
  let insurerName: string | null = null;
  let ansCode: string | null = null;
  if (appt.insurancePlanId) {
    const pr = await db
      .select({ id: insurancePlans.id, name: insurancePlans.name, insurerId: insurers.id, insurerName: insurers.name, ansCode: insurers.ansCode })
      .from(insurancePlans)
      .innerJoin(insurers, eq(insurancePlans.insurerId, insurers.id))
      .where(and(eq(insurancePlans.id, appt.insurancePlanId), eq(insurancePlans.companyId, user.companyId)))
      .limit(1);
    if (pr[0]) {
      planName = pr[0].name;
      insurerId = pr[0].insurerId;
      insurerName = pr[0].insurerName;
      ansCode = pr[0].ansCode;
    }
  }

  // beneficiário (carteirinha/titular)
  const pat = (
    await db
      .select({ name: patients.name, card: patients.insuranceCardNumber, holder: patients.insuranceHolderName })
      .from(patients)
      .where(eq(patients.id, appt.patientId))
      .limit(1)
  )[0];

  // profissional
  let professionalName: string | null = null;
  if (appt.doctorId) {
    const dr = await db.select({ name: users.name }).from(users).where(eq(users.id, appt.doctorId)).limit(1);
    professionalName = dr[0]?.name ?? null;
  }

  // item (consulta ou serviço do agendamento)
  let itemDesc = "Consulta em consultório";
  let itemTuss: string = DEFAULT_CONSULTA_TUSS;
  let itemCents = 0;
  let guideType: "consulta" | "sp_sadt" = "consulta";
  if (appt.serviceId) {
    const sv = await db
      .select({ name: services.name, tussCode: services.tussCode, insurancePriceCents: services.insurancePriceCents, priceCents: services.priceCents })
      .from(services)
      .where(and(eq(services.id, appt.serviceId), eq(services.companyId, user.companyId)))
      .limit(1);
    if (sv[0]) {
      itemDesc = sv[0].name;
      itemCents = sv[0].insurancePriceCents ?? sv[0].priceCents ?? 0;
      if (sv[0].tussCode) {
        itemTuss = sv[0].tussCode;
        guideType = "sp_sadt";
      }
    }
  }

  // número sequencial por empresa. A leitura do max + o insert com number=max+1
  // eram passos separados sem guard: duas gerações de guia concorrentes da mesma
  // empresa liam o mesmo max e inseriam o MESMO número — e como há índice único
  // (companyId, number), a segunda estourava uma violação de unicidade (erro opaco
  // ao usuário) em vez de receber o próximo número. Serializa por empresa com
  // advisory lock de transação (liberado no commit): o segundo pedido espera, relê
  // o max já comitado e recebe max+1 corretamente. Só o read+insert do número ficam
  // sob o lock; os itens da guia vão depois (fora do lock).
  const result = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`tiss-guide-number:${user.companyId}`}, 0))`);
    // Re-checa a unicidade por agendamento SOB o lock. A checagem lá em cima roda
    // FORA da seção crítica, então dois "Gerar guia" simultâneos para o MESMO
    // agendamento (duplo-clique/POST repetido) passavam ambos e criavam DUAS guias
    // — não há índice único em appointmentId, só em (empresa, número), então nem a
    // unicidade do banco as barrava (cada uma pega um número distinto). Serializado
    // pelo advisory lock por empresa, o 2o pedido relê e enxerga a guia já comitada.
    const dup = await tx
      .select({ id: tissGuides.id })
      .from(tissGuides)
      .where(and(eq(tissGuides.appointmentId, appointmentId), eq(tissGuides.companyId, user.companyId)))
      .limit(1);
    if (dup[0]) return { existed: true as const, id: dup[0].id };
    const maxRow = await tx
      .select({ max: sql<number>`coalesce(max(${tissGuides.number}), 0)` })
      .from(tissGuides)
      .where(eq(tissGuides.companyId, user.companyId));
    const nextNumber = Number(maxRow[0]?.max ?? 0) + 1;
    const ins = await tx
      .insert(tissGuides)
      .values({
        companyId: user.companyId,
        clinicId: appt.clinicId,
        number: nextNumber,
        guideType,
        appointmentId,
        patientId: appt.patientId,
        insurerId,
        insurancePlanId: appt.insurancePlanId,
        insurerName,
        planName,
        ansCode,
        authorizationCode: appt.authorizationCode,
        beneficiaryCard: pat?.card ?? null,
        beneficiaryName: pat?.holder ?? pat?.name ?? null,
        professionalId: appt.doctorId,
        professionalName,
        totalCents: itemCents,
        status: "draft",
        createdBy: user.id,
        createdByName: user.name,
      })
      .returning({ id: tissGuides.id, number: tissGuides.number });
    // O item da guia entra na MESMA transação: sem isso, uma falha entre o commit
    // da guia e o insert do item deixava uma guia sem procedimento (que o
    // issueTissGuide depois barra por "sem-itens"). O lock por empresa segura só
    // pelo tempo dos inserts.
    await tx.insert(tissGuideItems).values({
      companyId: user.companyId,
      guideId: ins[0].id,
      tussCode: itemTuss,
      description: itemDesc,
      quantity: 1,
      unitCents: itemCents,
      totalCents: itemCents,
    });
    return { existed: false as const, id: ins[0].id, number: ins[0].number };
  });

  // Duplo-clique perdedor: a guia já existia (foi criada pelo pedido vencedor).
  // Leva à guia existente em vez de criar uma segunda.
  if (result.existed) {
    revalidatePath(LIST);
    redirect(`${LIST}/${result.id}`);
  }

  await logAudit(user, {
    action: "tiss_guide.create",
    targetType: "tiss_guide",
    targetId: result.id,
    targetLabel: `Guia ${result.number}`,
    detail: `Gerou a guia TISS ${result.number} (${guideType}) para ${insurerName ?? "convênio"}.`,
  });
  revalidatePath(LIST);
  revalidatePath(`/agenda/${appointmentId}`);
  redirect(`${LIST}/${result.id}`);
}

async function loadGuide(user: Awaited<ReturnType<typeof requireUser>>, id: string) {
  const rows = await db
    .select({ id: tissGuides.id, status: tissGuides.status, number: tissGuides.number, batchId: tissGuides.batchId })
    .from(tissGuides)
    .where(and(eq(tissGuides.id, id), tenantFilter(user, tissGuides.companyId, tissGuides.clinicId)))
    .limit(1);
  return rows[0] ?? null;
}

// Adiciona um procedimento à guia (código TUSS, descrição, quantidade, valor).
export async function addGuideItem(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "finance.view");
  const guideId = String(formData.get("guideId") ?? "");
  if (!guideId) return;
  const guide = await loadGuide(user, guideId);
  if (!guide) return;
  if (guide.status !== "draft") return redirect(`${LIST}/${guideId}?err=emitida`);
  const description = String(formData.get("description") ?? "").trim();
  if (!description) return redirect(`${LIST}/${guideId}?err=item`);
  const tussCode = String(formData.get("tussCode") ?? "").trim() || null;
  const quantity = Math.max(1, Math.floor(Number(formData.get("quantity") ?? 1) || 1));
  // Valor unitário: usa o parser robusto pt-BR (parseAmountCents aceita vírgula OU
  // ponto decimal e separador de milhar) em vez do Number()*100 inline — um valor
  // ilegível (texto) ou no formato brasileiro "150,00" caía em NaN e o `|| 0` o
  // tornava R$0 SILENCIOSO, inserindo um item de valor zero que entrava no total da
  // guia e na cobrança ao convênio sem o operador perceber (§52/§23, mesma classe do
  // fix de settleBatch). Vazio = 0 (item sem valor informado, legítimo); texto ou
  // negativo aborta com aviso claro, nada é inserido.
  const unitRaw = String(formData.get("unitValue") ?? "").trim();
  let unitCents = 0;
  if (unitRaw !== "") {
    unitCents = parseAmountCents(unitRaw);
    if (!Number.isFinite(unitCents) || unitCents < 0) return redirect(`${LIST}/${guideId}?err=valor`);
  }
  // Inserção condicionada a guia AINDA em rascunho, com trava de linha (FOR UPDATE).
  // O status lido acima (loadGuide) pode estar velho: se um colega emite a guia
  // entre a leitura e a escrita, sem a trava o item entraria numa guia já emitida,
  // divergindo-a do que foi transmitido ao convênio. A trava serializa com o
  // issueTissGuide (que também toca a linha), então ou o item entra antes da
  // emissão (incluído no que se emite) ou vê "issued" e é recusado.
  const added = await db.transaction(async (tx) => {
    const [g] = await tx
      .select({ status: tissGuides.status })
      .from(tissGuides)
      .where(and(eq(tissGuides.id, guideId), eq(tissGuides.companyId, user.companyId)))
      .for("update");
    if (!g || g.status !== "draft") return false;
    await tx.insert(tissGuideItems).values({
      companyId: user.companyId,
      guideId,
      tussCode,
      description,
      quantity,
      unitCents,
      totalCents: unitCents * quantity,
    });
    return true;
  });
  if (!added) return redirect(`${LIST}/${guideId}?err=emitida`);
  await recomputeTotal(guideId);
  await logAudit(user, { action: "tiss_guide.item_add", targetType: "tiss_guide", targetId: guideId, detail: `Adicionou item "${description}" à guia ${guide.number}.` });
  revalidatePath(`${LIST}/${guideId}`);
  redirect(`${LIST}/${guideId}`);
}

export async function removeGuideItem(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "finance.view");
  const guideId = String(formData.get("guideId") ?? "");
  const itemId = String(formData.get("itemId") ?? "");
  if (!guideId || !itemId) return;
  const guide = await loadGuide(user, guideId);
  if (!guide || guide.status !== "draft") return redirect(`${LIST}/${guideId}`);
  // Remoção condicionada a guia AINDA em rascunho, com trava de linha (mesmo motivo
  // do addGuideItem): não deixar um colega remover itens de uma guia que acabou de
  // ser emitida, o que mudaria o valor emitido por baixo do convênio.
  const removed = await db.transaction(async (tx) => {
    const [g] = await tx
      .select({ status: tissGuides.status })
      .from(tissGuides)
      .where(and(eq(tissGuides.id, guideId), eq(tissGuides.companyId, user.companyId)))
      .for("update");
    if (!g || g.status !== "draft") return false;
    await tx.delete(tissGuideItems).where(and(eq(tissGuideItems.id, itemId), eq(tissGuideItems.guideId, guideId), eq(tissGuideItems.companyId, user.companyId)));
    return true;
  });
  if (!removed) return redirect(`${LIST}/${guideId}`);
  await recomputeTotal(guideId);
  revalidatePath(`${LIST}/${guideId}`);
  redirect(`${LIST}/${guideId}`);
}

// Edita os campos de identificação que o faturista preenche antes de emitir:
// autorização/senha, carteirinha e titular. Só em rascunho (depois de emitida a
// guia trava) e só para a gestão. Operadora/plano/ANS vêm do plano e não mudam
// aqui. Normaliza vazio para null e registra na auditoria.
export async function updateGuideHead(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "finance.view");
  if (!MANAGEMENT.has(user.role)) redirect("/sem-permissao");
  const id = String(formData.get("id") ?? "");
  if (!id) return;
  const guide = await loadGuide(user, id);
  if (!guide || guide.status !== "draft") return redirect(`${LIST}/${id}`);
  const norm = (k: string) => {
    const v = String(formData.get(k) ?? "").trim();
    return v.length ? v.slice(0, 120) : null;
  };
  // Atômico: a identificação só grava se a guia AINDA está em rascunho (o status
  // lido acima pode estar velho). Sem o eq(status,"draft") no WHERE, uma emissão
  // concorrente deixava a edição de carteirinha/senha/titular cair numa guia já
  // emitida. Só audita se de fato gravou (RETURNING com linha).
  const updated = await db
    .update(tissGuides)
    .set({
      authorizationCode: norm("authorizationCode"),
      beneficiaryCard: norm("beneficiaryCard"),
      beneficiaryName: norm("beneficiaryName"),
    })
    .where(and(eq(tissGuides.id, id), eq(tissGuides.companyId, user.companyId), eq(tissGuides.status, "draft")))
    .returning({ id: tissGuides.id });
  if (!updated[0]) return redirect(`${LIST}/${id}`);
  await logAudit(user, { action: "tiss_guide.update", targetType: "tiss_guide", targetId: id, detail: `Atualizou identificação da guia TISS ${guide.number}.` });
  revalidatePath(`${LIST}/${id}`);
  redirect(`${LIST}/${id}`);
}

// Emite a guia (trava edição). A transmissão eletrônica ao convênio depende das
// credenciais da operadora; aqui marca a guia como emitida e pronta para o lote.
export async function issueTissGuide(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "finance.view");
  if (!MANAGEMENT.has(user.role)) redirect("/sem-permissao");
  const id = String(formData.get("id") ?? "");
  if (!id) return;
  const guide = await loadGuide(user, id);
  if (!guide) return;
  if (guide.status === "draft") {
    // Não emite uma guia vazia: sem procedimentos ela iria para um lote e seria
    // faturada ao convênio com R$ 0,00. A contagem de itens E a virada de status
    // correm ATÔMICAS sob a trava da linha da guia (FOR UPDATE) — a mesma trava do
    // addGuideItem/removeGuideItem. Antes, "tem itens?" e o UPDATE eram passos
    // separados sem trava compartilhada: um removeGuideItem concorrente podia apagar
    // o ÚLTIMO item na janela entre a contagem e a emissão, e a guia saía emitida
    // VAZIA (R$ 0,00 ao convênio) — justo o que o guard quer impedir. Sob a trava, a
    // remoção ou entra antes (a contagem vê 0 e recusa) ou depois (impossível: a guia
    // já saiu de rascunho). A UI desabilita o botão sem itens; isto é a rede de
    // segurança para POST direto/corrida.
    const outcome = await db.transaction(async (tx) => {
      const [g] = await tx
        .select({ status: tissGuides.status })
        .from(tissGuides)
        .where(and(eq(tissGuides.id, id), eq(tissGuides.companyId, user.companyId)))
        .for("update");
      if (!g || g.status !== "draft") return "stale" as const; // cancelada/emitida nesse meio
      const [{ n = 0 } = { n: 0 }] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(tissGuideItems)
        .where(eq(tissGuideItems.guideId, id));
      if (Number(n) === 0) return "empty" as const;
      await tx
        .update(tissGuides)
        .set({ status: "issued", issuedAt: new Date() })
        .where(and(eq(tissGuides.id, id), eq(tissGuides.companyId, user.companyId), eq(tissGuides.status, "draft")));
      return "issued" as const;
    });
    if (outcome === "empty") redirect(`${LIST}/${id}?err=sem-itens`);
    if (outcome === "issued") {
      await logAudit(user, { action: "tiss_guide.issue", targetType: "tiss_guide", targetId: id, detail: `Emitiu a guia TISS ${guide.number}.` });
    }
  }
  revalidatePath(`${LIST}/${id}`);
  revalidatePath(LIST);
  redirect(`${LIST}/${id}`);
}

export async function cancelTissGuide(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "finance.view");
  if (!MANAGEMENT.has(user.role)) redirect("/sem-permissao");
  const id = String(formData.get("id") ?? "");
  if (!id) return;
  const guide = await loadGuide(user, id);
  if (!guide) return;

  let cancelledOk = false;
  let settledBlocked = false;

  if (guide.batchId) {
    // Guia dentro de um lote: a checagem "lote conciliado?" + o cancelamento + o
    // destaque + o recompute correm ATÔMICOS sob a trava da linha do lote (FOR
    // UPDATE) — a mesma trava de settleBatch/cancelBatch. Antes, a checagem de
    // "settled" era uma leitura SEM trava, separada da escrita: um settleBatch
    // concorrente (que trava o lote, lê as guias e congela os totais) podia
    // committar na janela entre a leitura e o cancel, deixando a guia cancelada e
    // destacada (batchId=null) enquanto o lote CONCILIADO seguia contando-a nos
    // totais congelados — justo a inconsistência que a checagem quer evitar. Ordem
    // de trava igual à de settle/cancel (lote primeiro, depois guias) = sem deadlock.
    const batchId = guide.batchId;
    await db.transaction(async (tx) => {
      const [b] = await tx
        .select({ status: tissBatches.status })
        .from(tissBatches)
        .where(and(eq(tissBatches.id, batchId), eq(tissBatches.companyId, user.companyId)))
        .for("update");
      // Lote conciliado é um retrato congelado do acerto: não solta a guia por aqui
      // (para desfazer, cancele o lote primeiro).
      if (b?.status === "settled") {
        settledBlocked = true;
        return;
      }
      // Cancelamento condicionado (RETURNING): um duplo-clique não reajusta/audita duas vezes.
      const cancelled = await tx
        .update(tissGuides)
        .set({ status: "cancelled", batchId: null })
        .where(and(eq(tissGuides.id, id), eq(tissGuides.companyId, user.companyId), ne(tissGuides.status, "cancelled")))
        .returning({ id: tissGuides.id });
      if (!cancelled[0]) return; // perdedor do duplo-clique
      cancelledOk = true;
      // Reajusta faturado e contagem do lote ainda aberto/enviado, sob a mesma trava —
      // senão ele seguiria exibindo a guia cancelada no total e na contagem.
      if (b && (b.status === "open" || b.status === "sent")) {
        const [agg] = await tx
          .select({ n: sql<number>`count(*)::int`, total: sql<number>`coalesce(sum(${tissGuides.totalCents}), 0)::int` })
          .from(tissGuides)
          .where(and(eq(tissGuides.batchId, batchId), eq(tissGuides.companyId, user.companyId)));
        await tx
          .update(tissBatches)
          .set({ totalCents: Number(agg?.total ?? 0), guideCount: Number(agg?.n ?? 0) })
          .where(and(eq(tissBatches.id, batchId), eq(tissBatches.companyId, user.companyId)));
      }
    });
    if (settledBlocked) return redirect(`${LIST}/${id}?err=lote-conciliado`);
    if (cancelledOk) {
      revalidatePath("/financeiro/lotes");
      revalidatePath(`/financeiro/lotes/${batchId}`);
    }
  } else {
    // Guia fora de lote: cancelamento atômico condicionado (RETURNING) — só o
    // vencedor registra auditoria; um duplo-clique não audita duas vezes.
    const cancelled = await db
      .update(tissGuides)
      .set({ status: "cancelled", batchId: null })
      .where(and(eq(tissGuides.id, id), eq(tissGuides.companyId, user.companyId), ne(tissGuides.status, "cancelled")))
      .returning({ id: tissGuides.id });
    if (cancelled[0]) cancelledOk = true;
  }

  if (!cancelledOk) {
    revalidatePath(`${LIST}/${id}`);
    return;
  }
  await logAudit(user, { action: "tiss_guide.cancel", targetType: "tiss_guide", targetId: id, detail: `Cancelou a guia TISS ${guide.number}.` });
  // Sem redirect: o botão cliente confirma, dá o aviso e atualiza a página no lugar.
  revalidatePath(`${LIST}/${id}`);
  revalidatePath(LIST);
}
