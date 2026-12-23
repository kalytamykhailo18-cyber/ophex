"use server";

import { and, eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import {
  tissGuides,
  tissGuideItems,
  appointments,
  patients,
  insurancePlans,
  insurers,
  services,
  users,
} from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";

const LIST = "/financeiro/guias";
const MANAGEMENT = new Set(["owner", "admin", "manager"]);
// Código TUSS padrão da consulta em consultório (tabela ANS 22).
const DEFAULT_CONSULTA_TUSS = "10101012";

async function recomputeTotal(guideId: string) {
  const items = await db
    .select({ totalCents: tissGuideItems.totalCents })
    .from(tissGuideItems)
    .where(eq(tissGuideItems.guideId, guideId));
  const total = items.reduce((s, i) => s + i.totalCents, 0);
  await db.update(tissGuides).set({ totalCents: total }).where(eq(tissGuides.id, guideId));
  return total;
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

  // número sequencial por empresa
  const maxRow = await db
    .select({ max: sql<number>`coalesce(max(${tissGuides.number}), 0)` })
    .from(tissGuides)
    .where(eq(tissGuides.companyId, user.companyId));
  const nextNumber = Number(maxRow[0]?.max ?? 0) + 1;

  const inserted = await db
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
    .returning({ id: tissGuides.id });
  const guideId = inserted[0].id;

  await db.insert(tissGuideItems).values({
    companyId: user.companyId,
    guideId,
    tussCode: itemTuss,
    description: itemDesc,
    quantity: 1,
    unitCents: itemCents,
    totalCents: itemCents,
  });

  await logAudit(user, {
    action: "tiss_guide.create",
    targetType: "tiss_guide",
    targetId: guideId,
    targetLabel: `Guia ${nextNumber}`,
    detail: `Gerou a guia TISS ${nextNumber} (${guideType}) para ${insurerName ?? "convênio"}.`,
  });
  revalidatePath(LIST);
  revalidatePath(`/agenda/${appointmentId}`);
  redirect(`${LIST}/${guideId}`);
}

async function loadGuide(user: Awaited<ReturnType<typeof requireUser>>, id: string) {
  const rows = await db
    .select({ id: tissGuides.id, status: tissGuides.status, number: tissGuides.number })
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
  const unitCents = Math.max(0, Math.round(Number(formData.get("unitValue") ?? 0) * 100) || 0);
  await db.insert(tissGuideItems).values({
    companyId: user.companyId,
    guideId,
    tussCode,
    description,
    quantity,
    unitCents,
    totalCents: unitCents * quantity,
  });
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
  await db.delete(tissGuideItems).where(and(eq(tissGuideItems.id, itemId), eq(tissGuideItems.guideId, guideId), eq(tissGuideItems.companyId, user.companyId)));
  await recomputeTotal(guideId);
  revalidatePath(`${LIST}/${guideId}`);
  redirect(`${LIST}/${guideId}`);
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
    await db.update(tissGuides).set({ status: "issued", issuedAt: new Date() }).where(and(eq(tissGuides.id, id), eq(tissGuides.companyId, user.companyId)));
    await logAudit(user, { action: "tiss_guide.issue", targetType: "tiss_guide", targetId: id, detail: `Emitiu a guia TISS ${guide.number}.` });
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
  await db.update(tissGuides).set({ status: "cancelled", batchId: null }).where(and(eq(tissGuides.id, id), eq(tissGuides.companyId, user.companyId)));
  await logAudit(user, { action: "tiss_guide.cancel", targetType: "tiss_guide", targetId: id, detail: `Cancelou a guia TISS ${guide.number}.` });
  // Sem redirect: o botão cliente confirma, dá o aviso e atualiza a página no lugar.
  revalidatePath(`${LIST}/${id}`);
  revalidatePath(LIST);
}
