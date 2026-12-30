"use server";

import { z } from "zod";
import { and, eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { procedures, procedureMaterials, stockItems, stockMovements, services, payments, patients } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { alertLowStockCrossing } from "@/lib/stock-server";
import type { CurrentUser } from "@/lib/auth";

export type ProcedureState = { error?: string; ok?: boolean; warn?: string } | undefined;

// Registrar procedimento é do profissional de saúde (spec 8.5). Configurar o
// catálogo/preço é da gestão (feito em serviços, spec 14.6).
async function requireDoctor(): Promise<CurrentUser> {
  const user = await requireUser();
  await assertCap(user, "patients.view");
  if (user.role !== "doctor") throw new Error("Apenas o profissional de saúde registra procedimentos.");
  return user;
}

async function ownedPatient(user: CurrentUser, patientId: string) {
  const rows = await db
    .select({ id: patients.id, clinicId: patients.clinicId, name: patients.name, consentStatus: patients.consentStatus, lgpd: patients.lgpdStatus })
    .from(patients)
    .where(and(eq(patients.id, patientId), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  return rows[0];
}
async function loadProcedure(user: CurrentUser, id: string) {
  const rows = await db
    .select()
    .from(procedures)
    .where(and(eq(procedures.id, id), tenantFilter(user, procedures.companyId, procedures.clinicId)))
    .limit(1);
  return rows[0];
}
function revalidateProc(patientId: string, procId: string) {
  revalidatePath(`/pacientes/${patientId}/prontuario`);
  revalidatePath(`/pacientes/${patientId}/prontuario/procedimento/${procId}`);
}

// ---- Registrar o procedimento e abrir o detalhe -----------------------------
export async function recordProcedure(formData: FormData): Promise<void> {
  const user = await requireDoctor();
  const patientId = String(formData.get("patientId") ?? "");
  const encounterId = String(formData.get("encounterId") ?? "") || null;
  const appointmentId = String(formData.get("appointmentId") ?? "") || null;
  const serviceId = String(formData.get("serviceId") ?? "") || null;
  const freeName = String(formData.get("name") ?? "").trim();

  const patient = await ownedPatient(user, patientId);
  if (!patient) throw new Error("Paciente fora do seu acesso.");
  // Titular anonimizado (LGPD §12): prontuário em leitura; não registra procedimento
  // numa ficha apagada. Cobre POST direto (a página já esconde a autoria).
  if (patient.lgpd === "anonymized") redirect(`/pacientes/${patient.id}/prontuario?err=anonimizado`);

  // Nome e exigência de consentimento vêm do catálogo quando há serviço.
  let name = freeName;
  let requiresConsent = false;
  if (serviceId) {
    const svc = await db
      .select({ id: services.id, name: services.name, requiresConsent: services.requiresConsent })
      .from(services)
      .where(and(eq(services.id, serviceId), eq(services.companyId, user.companyId)))
      .limit(1);
    if (svc[0]) {
      name = freeName || svc[0].name;
      requiresConsent = svc[0].requiresConsent;
    }
  }
  if (!name) throw new Error("Escolha o procedimento ou informe um nome.");

  const [created] = await db
    .insert(procedures)
    .values({
      companyId: user.companyId,
      clinicId: patient.clinicId,
      patientId: patient.id,
      performedBy: user.id,
      serviceId,
      encounterId,
      appointmentId,
      name,
      requiresConsent,
    })
    .returning({ id: procedures.id });

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "procedure.record", targetType: "patient", targetId: patient.id, targetLabel: name, detail: `Registrou o procedimento ${name}` },
  );
  redirect(`/pacientes/${patient.id}/prontuario/procedimento/${created.id}`);
}

// ---- Materiais consumidos (baixa no estoque; falta não bloqueia) ------------
const materialSchema = z.object({
  id: z.string().uuid(),
  stockItemId: z.string().uuid().optional().or(z.literal("")),
  // Opcional: quando vem do estoque, o nome é herdado do item.
  name: z.string().trim().optional(),
  quantity: z.coerce.number().int().min(1, "Quantidade inválida.").max(999),
});
export async function addProcedureMaterial(_prev: ProcedureState, formData: FormData): Promise<ProcedureState> {
  const user = await requireDoctor();
  const parsed = materialSchema.safeParse({
    id: formData.get("id"),
    stockItemId: formData.get("stockItemId") || "",
    name: formData.get("name") || undefined,
    quantity: formData.get("quantity"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };

  const proc = await loadProcedure(user, parsed.data.id);
  if (!proc) return { error: "Procedimento fora do seu acesso." };
  if (proc.performedBy !== user.id) return { error: "Somente quem realizou edita o procedimento." };

  const stockItemId = parsed.data.stockItemId || null;
  let name = (parsed.data.name ?? "").trim();
  let shortfall = false;
  let warn: string | undefined;
  // Unidades realmente baixadas do estoque (null = material avulso sem item vinculado).
  let takenFromStock: number | null = null;

  if (stockItemId) {
    const stock = await db
      .select({ id: stockItems.id, name: stockItems.name, clinicId: stockItems.clinicId, lowStockThreshold: stockItems.lowStockThreshold })
      .from(stockItems)
      .where(and(eq(stockItems.id, stockItemId), tenantFilter(user, stockItems.companyId, stockItems.clinicId)))
      .limit(1);
    const item = stock[0];
    if (!item) return { error: "Material fora do seu acesso." };
    name = item.name;

    // Baixa serializada por bloqueio de linha (SELECT ... FOR UPDATE), igual ao
    // livro de estoque manual (stock.ts): dois consumos simultâneos do MESMO item
    // serializam, então (1) o saldo nunca fica negativo — o check-then-act com
    // leitura velha deixava dois consumos "suficientes" baixarem além do saldo; e
    // (2) um restoque concorrente não é apagado por um SET absoluto (o ramo de
    // falta zerava o saldo por cima). O resultingLevel do livro reflete o saldo
    // real pós-baixa. Na falta, sai só o que havia (spec 8.5) e sinaliza; nunca
    // bloqueia o registro do material.
    const res = await db.transaction(async (tx) => {
      const [locked] = await tx
        .select({ quantity: stockItems.quantity })
        .from(stockItems)
        .where(eq(stockItems.id, item.id))
        .for("update");
      const current = locked?.quantity ?? 0;
      const take = Math.min(current, parsed.data.quantity);
      const resultingLevel = current - take;
      await tx.update(stockItems).set({ quantity: resultingLevel }).where(eq(stockItems.id, item.id));
      // §4.3: a baixa entra no livro de movimentações (spec 14.11), para histórico
      // e alerta de estoque baixo refletirem o consumo.
      if (take > 0) {
        await tx.insert(stockMovements).values({
          companyId: user.companyId,
          clinicId: item.clinicId,
          stockItemId: item.id,
          kind: "out",
          delta: -take,
          resultingLevel,
          reason: `Consumo em procedimento (${item.name} x${parsed.data.quantity})`,
          actorId: user.id,
          actorName: user.name,
        });
      }
      return { current, resulting: resultingLevel, short: current < parsed.data.quantity, taken: take };
    });
    takenFromStock = res.taken;
    if (res.short) {
      shortfall = true;
      warn = `Estoque insuficiente de ${item.name} (havia ${res.current}). Registrado mesmo assim e sinalizado para a gestão.`;
    }
    // Avisa a gestão se o consumo cruzou o nível mínimo para baixo.
    await alertLowStockCrossing({
      companyId: user.companyId,
      clinicId: item.clinicId,
      itemId: item.id,
      itemName: item.name,
      threshold: item.lowStockThreshold,
      before: res.current,
      resulting: res.resulting,
    });
  }

  if (!name) return { error: "Escolha um item do estoque ou informe o nome do material." };

  await db.insert(procedureMaterials).values({
    companyId: user.companyId,
    clinicId: proc.clinicId,
    procedureId: proc.id,
    stockItemId,
    name,
    quantity: parsed.data.quantity,
    consumedQty: takenFromStock,
    shortfall,
  });

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    {
      action: shortfall ? "procedure.material_shortfall" : "procedure.material",
      targetType: "patient",
      targetId: proc.patientId,
      targetLabel: name,
      detail: shortfall ? `Consumo de ${name} x${parsed.data.quantity} com estoque insuficiente (sinalizado)` : `Baixa de estoque: ${name} x${parsed.data.quantity}`,
    },
  );
  revalidateProc(proc.patientId, proc.id);
  return { ok: true, warn };
}

export async function removeProcedureMaterial(formData: FormData): Promise<void> {
  const user = await requireDoctor();
  const matId = String(formData.get("materialId") ?? "");
  const rows = await db
    .select()
    .from(procedureMaterials)
    .where(and(eq(procedureMaterials.id, matId), tenantFilter(user, procedureMaterials.companyId, procedureMaterials.clinicId)))
    .limit(1);
  const mat = rows[0];
  if (!mat) return;
  const proc = await loadProcedure(user, mat.procedureId);
  if (!proc || proc.performedBy !== user.id) return;
  // Reivindica a remoção com DELETE ... RETURNING ANTES de estornar: só quem de fato
  // apagou a linha devolve o estoque. Antes era restaurar+deletar não-atômico — dois
  // cliques simultâneos no mesmo material liam a linha, ambos somavam a quantidade de
  // volta (estorno em dobro, saldo inflado por consumo que ocorreu uma única vez) e
  // ambos inseriam a movimentação de estorno.
  // Devolve ao estoque EXATAMENTE o que foi baixado. consumedQty guarda as unidades
  // que de fato saíram: igual a quantity num consumo normal, PARCIAL numa falta (ex.:
  // pediu 10, havia 3 → baixou 3). Antes o estorno era gated por !shortfall e devolvia
  // mat.quantity — então uma linha em falta parcial não devolvia nada, perdendo para
  // sempre as unidades realmente consumidas; e devolver mat.quantity numa falta
  // inflaria o saldo (crédito de 10 por uma baixa de 3). Linhas ANTIGAS (consumedQty
  // null, antes desta coluna) caem no comportamento anterior: normal devolve quantity,
  // falta devolve 0 — sem regressão para dados já gravados.
  const restoreQty = mat.consumedQty != null ? mat.consumedQty : mat.shortfall ? 0 : mat.quantity;
  // Claim + estorno do saldo + linha do livro na MESMA transação (como todos os
  // outros caminhos que mexem no estoque: createStockItem, recordStockMovement e o
  // próprio consumo acima). Eram três statements soltos em autocommit: se o INSERT
  // do movimento falhasse depois do UPDATE do saldo, a quantidade refletia o estorno
  // mas o livro perdia a linha para sempre — quebrando a reconciliação saldo⟺livro
  // (soma dos deltas / cadeia de resultingLevel) que o módulo mantém em lockstep; e
  // se o estorno falhasse depois do DELETE, o material sumia sem o crédito voltar ao
  // estoque. O claim por DELETE ... RETURNING segue garantindo estorno único sob
  // duplo-clique (o 2º encontra 0 linhas e não credita de novo). resultingLevel vem
  // do RETURNING do incremento atômico, então é o saldo exato após ESTE delta.
  const claimed = await db.transaction(async (tx) => {
    const deleted = await tx
      .delete(procedureMaterials)
      .where(and(eq(procedureMaterials.id, mat.id), tenantFilter(user, procedureMaterials.companyId, procedureMaterials.clinicId)))
      .returning({ id: procedureMaterials.id });
    if (!deleted[0]) return false;
    if (mat.stockItemId && restoreQty > 0) {
      const upd = await tx
        .update(stockItems)
        .set({ quantity: sql`${stockItems.quantity} + ${restoreQty}` })
        .where(eq(stockItems.id, mat.stockItemId))
        .returning({ quantity: stockItems.quantity, clinicId: stockItems.clinicId, name: stockItems.name });
      const after = upd[0];
      if (after) {
        await tx.insert(stockMovements).values({
          companyId: user.companyId,
          clinicId: after.clinicId,
          stockItemId: mat.stockItemId,
          kind: "in",
          delta: restoreQty,
          resultingLevel: after.quantity,
          reason: `Estorno de material de procedimento (${after.name} x${restoreQty})`,
          actorId: user.id,
          actorName: user.name,
        });
      }
    }
    return true;
  });
  void claimed;
  revalidateProc(proc.patientId, proc.id);
}

// ---- Termo de consentimento -------------------------------------------------
export async function attachConsent(_prev: ProcedureState, formData: FormData): Promise<ProcedureState> {
  const user = await requireDoctor();
  const id = String(formData.get("id") ?? "");
  const note = String(formData.get("consentNote") ?? "").trim();
  const proc = await loadProcedure(user, id);
  if (!proc) return { error: "Procedimento fora do seu acesso." };
  if (proc.performedBy !== user.id) return { error: "Somente quem realizou edita o procedimento." };
  await db
    .update(procedures)
    .set({ consentAttached: true, consentNote: note || "Termo de consentimento anexado." })
    .where(eq(procedures.id, proc.id));
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "procedure.consent", targetType: "patient", targetId: proc.patientId, targetLabel: proc.name, detail: "Anexou o termo de consentimento do procedimento" },
  );
  revalidateProc(proc.patientId, proc.id);
  return { ok: true };
}

// ---- Instruções pré/pós -----------------------------------------------------
export async function saveProcedureInstructions(_prev: ProcedureState, formData: FormData): Promise<ProcedureState> {
  const user = await requireDoctor();
  const id = String(formData.get("id") ?? "");
  const instructions = String(formData.get("instructions") ?? "").trim();
  const proc = await loadProcedure(user, id);
  if (!proc) return { error: "Procedimento fora do seu acesso." };
  if (proc.performedBy !== user.id) return { error: "Somente quem realizou edita o procedimento." };
  await db.update(procedures).set({ instructions: instructions || null }).where(eq(procedures.id, proc.id));
  revalidateProc(proc.patientId, proc.id);
  return { ok: true };
}

// ---- Enviar instruções ao paciente (gated por consentimento de contato) -----
export async function sendProcedureInstructions(formData: FormData): Promise<void> {
  const user = await requireDoctor();
  const proc = await loadProcedure(user, String(formData.get("id") ?? ""));
  if (!proc) return;
  const patient = await ownedPatient(user, proc.patientId);
  if (!patient) return;

  if (!proc.instructions) {
    await db.update(procedures).set({ instructionsSentResult: "sem instruções para enviar" }).where(eq(procedures.id, proc.id));
    revalidateProc(proc.patientId, proc.id);
    return;
  }
  if (patient.consentStatus !== "granted") {
    await db.update(procedures).set({ instructionsSentResult: "envio bloqueado: sem consentimento de contato" }).where(eq(procedures.id, proc.id));
    revalidateProc(proc.patientId, proc.id);
    return;
  }
  await db
    .update(procedures)
    .set({ instructionsSentAt: new Date(), instructionsSentResult: "entrega das instruções registrada" })
    .where(eq(procedures.id, proc.id));
  // Relato fiel (mesma honestidade de prescriptions.sendPrescription e
  // exams.sendExamResultToPatient): o sistema NÃO transmite as instruções por aqui
  // — não há providerSend nem artefato compartilhável; instructionsSentAt/Result só
  // alimentam o display da ficha. Esta ação REGISTRA que o profissional entregou as
  // instruções ao paciente; a auditoria não pode afirmar que "enviou" algo que não saiu.
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "procedure.send_instructions", targetType: "patient", targetId: proc.patientId, targetLabel: patient.name, detail: "Registrou a entrega das instruções do procedimento ao paciente" },
  );
  revalidateProc(proc.patientId, proc.id);
}

// ---- Gerar a cobrança do procedimento (preço do catálogo) -------------------
export async function generateProcedureCharge(formData: FormData): Promise<void> {
  // Quem realiza o procedimento gera a cobrança dele (handoff clínico->financeiro,
  // auditado). A gestão da cobrança em si segue no financeiro (spec 9).
  const user = await requireDoctor();
  const proc = await loadProcedure(user, String(formData.get("id") ?? ""));
  if (!proc) return;
  if (proc.chargeId) return; // já vinculada

  // Preço particular do catálogo, quando o procedimento veio de um serviço.
  let amountCents = 0;
  if (proc.serviceId) {
    const svc = await db
      .select({ priceCents: services.priceCents })
      .from(services)
      .where(and(eq(services.id, proc.serviceId), eq(services.companyId, user.companyId)))
      .limit(1);
    amountCents = svc[0]?.priceCents ?? 0;
  }

  // Sem preço conhecido não se gera uma cobrança (evita um lançamento de R$ 0,00
  // silencioso no financeiro). A UI só oferece o botão quando há preço; este
  // guard protege contra um envio fora de ordem. A cobrança pode ser lançada
  // manualmente no financeiro, ou o serviço do catálogo pode receber um preço.
  if (amountCents <= 0) return;

  // Vincula a cobrança sob trava de linha do procedimento (SELECT ... FOR UPDATE) +
  // re-check do chargeId. O guard `if (proc.chargeId) return` acima é check-then-act
  // sobre uma leitura de fora da transação: dois cliques liam chargeId nulo e cada um
  // inseria uma cobrança (procedimento cobrado EM DOBRO; e como o 2o UPDATE sobrescreve
  // o chargeId, a 1a cobrança fica órfã e pendente no financeiro). Sob a trava, a 2a
  // chamada relê chargeId já preenchido e desiste sem inserir.
  const chargeId = await db.transaction(async (tx) => {
    const [locked] = await tx.select({ chargeId: procedures.chargeId }).from(procedures).where(eq(procedures.id, proc.id)).for("update");
    if (!locked || locked.chargeId) return null;
    const [charge] = await tx
      .insert(payments)
      .values({
        companyId: user.companyId,
        clinicId: proc.clinicId,
        patientId: proc.patientId,
        description: `Procedimento: ${proc.name}`,
        amountCents,
        status: "pending",
      })
      .returning({ id: payments.id });
    await tx.update(procedures).set({ chargeId: charge.id }).where(eq(procedures.id, proc.id));
    return charge.id;
  });
  if (!chargeId) return;
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "procedure.charge", targetType: "patient", targetId: proc.patientId, targetLabel: proc.name, detail: `Gerou a cobrança do procedimento (R$ ${(amountCents / 100).toFixed(2)})` },
  );
  revalidateProc(proc.patientId, proc.id);
  revalidatePath("/financeiro");
}
