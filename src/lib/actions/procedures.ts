"use server";

import { z } from "zod";
import { and, eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { procedures, procedureMaterials, stockItems, stockMovements, services, payments, patients } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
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
    .select({ id: patients.id, clinicId: patients.clinicId, name: patients.name, consentStatus: patients.consentStatus })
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

  if (stockItemId) {
    const stock = await db
      .select({ id: stockItems.id, name: stockItems.name, quantity: stockItems.quantity, clinicId: stockItems.clinicId })
      .from(stockItems)
      .where(and(eq(stockItems.id, stockItemId), tenantFilter(user, stockItems.companyId, stockItems.clinicId)))
      .limit(1);
    const item = stock[0];
    if (!item) return { error: "Material fora do seu acesso." };
    name = item.name;
    // Quanto sai de fato do saldo (na falta, sai só o que havia) e o saldo final.
    let consumed: number;
    let resulting: number;
    if (item.quantity < parsed.data.quantity) {
      // Estoque insuficiente: registra assim mesmo, zera o saldo, marca a falta
      // e sinaliza para a gestão (spec 8.5) — não bloqueia o registro.
      shortfall = true;
      warn = `Estoque insuficiente de ${item.name} (havia ${item.quantity}). Registrado mesmo assim e sinalizado para a gestão.`;
      consumed = Math.max(0, item.quantity);
      resulting = 0;
      await db.update(stockItems).set({ quantity: 0 }).where(eq(stockItems.id, item.id));
    } else {
      consumed = parsed.data.quantity;
      resulting = item.quantity - parsed.data.quantity;
      await db
        .update(stockItems)
        .set({ quantity: sql`${stockItems.quantity} - ${parsed.data.quantity}` })
        .where(eq(stockItems.id, item.id));
    }
    // §4.3: a baixa pelo procedimento entra no livro de movimentações do estoque
    // (spec 14.11), para o histórico e o alerta de estoque baixo refletirem o consumo.
    if (consumed > 0) {
      await db.insert(stockMovements).values({
        companyId: user.companyId,
        clinicId: item.clinicId,
        stockItemId: item.id,
        kind: "out",
        delta: -consumed,
        resultingLevel: resulting,
        reason: `Consumo em procedimento (${item.name} x${parsed.data.quantity})`,
        actorId: user.id,
        actorName: user.name,
      });
    }
  }

  if (!name) return { error: "Escolha um item do estoque ou informe o nome do material." };

  await db.insert(procedureMaterials).values({
    companyId: user.companyId,
    clinicId: proc.clinicId,
    procedureId: proc.id,
    stockItemId,
    name,
    quantity: parsed.data.quantity,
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
  // Devolve ao estoque o que não estava em falta, com a movimentação de estorno.
  if (mat.stockItemId && !mat.shortfall) {
    const upd = await db
      .update(stockItems)
      .set({ quantity: sql`${stockItems.quantity} + ${mat.quantity}` })
      .where(eq(stockItems.id, mat.stockItemId))
      .returning({ quantity: stockItems.quantity, clinicId: stockItems.clinicId, name: stockItems.name });
    const after = upd[0];
    if (after) {
      await db.insert(stockMovements).values({
        companyId: user.companyId,
        clinicId: after.clinicId,
        stockItemId: mat.stockItemId,
        kind: "in",
        delta: mat.quantity,
        resultingLevel: after.quantity,
        reason: `Estorno de material de procedimento (${after.name} x${mat.quantity})`,
        actorId: user.id,
        actorName: user.name,
      });
    }
  }
  await db.delete(procedureMaterials).where(eq(procedureMaterials.id, mat.id));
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
    .set({ instructionsSentAt: new Date(), instructionsSentResult: "instruções enviadas ao paciente" })
    .where(eq(procedures.id, proc.id));
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "procedure.send_instructions", targetType: "patient", targetId: proc.patientId, targetLabel: patient.name, detail: "Enviou as instruções do procedimento ao paciente" },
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

  const [charge] = await db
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

  await db.update(procedures).set({ chargeId: charge.id }).where(eq(procedures.id, proc.id));
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "procedure.charge", targetType: "patient", targetId: proc.patientId, targetLabel: proc.name, detail: `Gerou a cobrança do procedimento (R$ ${(amountCents / 100).toFixed(2)})` },
  );
  revalidateProc(proc.patientId, proc.id);
  revalidatePath("/financeiro");
}
