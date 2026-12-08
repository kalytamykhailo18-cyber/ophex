"use server";

import { z } from "zod";
import { and, eq, inArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { services, serviceProfessionals, users, prepayRuleEnum } from "@/db/schema";
import { requireUser, assertCap } from "@/lib/guard";
import { logAudit } from "@/lib/audit";

export type ServiceState = { error?: string; ok?: boolean } | undefined;

const MANAGEMENT = new Set(["owner", "admin", "manager"]);

// Reais ("120", "120,50", "1.200,00" or "120.50") para centavos.
function moneyToCents(raw: string): number | null {
  const s = raw.trim();
  if (s === "") return 0;
  let norm = s.replace(/[R$\s]/g, "");
  if (norm.includes(",")) norm = norm.replace(/\./g, "").replace(",", ".");
  const n = Number(norm);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}

async function requireManagement() {
  const user = await requireUser();
  await assertCap(user, "agenda.view");
  if (!MANAGEMENT.has(user.role)) return null;
  return user;
}

// Mantém só os profissionais que são médicos da empresa.
async function validDoctorIds(companyId: string, ids: string[]): Promise<string[]> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (unique.length === 0) return [];
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.companyId, companyId), eq(users.role, "doctor"), inArray(users.id, unique)));
  return rows.map((r) => r.id);
}

const baseSchema = z.object({
  name: z.string().trim().min(1, "Dê um nome ao serviço."),
  category: z.string().trim().optional(),
  durationMin: z.coerce.number().int().min(5, "Duração mínima de 5 minutos.").max(600),
  prepayRule: z.enum(prepayRuleEnum.enumValues),
  requiresConsent: z.coerce.boolean(),
});

function parseCommon(formData: FormData) {
  const parsed = baseSchema.safeParse({
    name: formData.get("name"),
    category: formData.get("category") || undefined,
    durationMin: formData.get("durationMin"),
    prepayRule: formData.get("prepayRule"),
    requiresConsent: formData.get("requiresConsent") === "1",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." } as const;

  const priceCents = moneyToCents(String(formData.get("price") ?? ""));
  if (priceCents == null) return { error: "Preço particular inválido." } as const;
  const insuranceRaw = String(formData.get("insurancePrice") ?? "").trim();
  let insurancePriceCents: number | null = null;
  if (insuranceRaw !== "") {
    const v = moneyToCents(insuranceRaw);
    if (v == null) return { error: "Preço de convênio inválido." } as const;
    insurancePriceCents = v;
  }
  if (parsed.data.prepayRule !== "none" && priceCents <= 0) {
    return { error: "Um serviço com pré-pagamento precisa de um preço particular." } as const;
  }
  return {
    data: {
      name: parsed.data.name,
      category: parsed.data.category?.trim() || null,
      durationMin: parsed.data.durationMin,
      prepayRule: parsed.data.prepayRule,
      requiresConsent: parsed.data.requiresConsent,
      priceCents,
      insurancePriceCents,
    },
  } as const;
}

export async function addService(_prev: ServiceState, formData: FormData): Promise<ServiceState> {
  const user = await requireManagement();
  if (!user) return { error: "Apenas gestão configura os serviços." };

  const common = parseCommon(formData);
  if ("error" in common) return { error: common.error };

  const docIds = await validDoctorIds(user.companyId, formData.getAll("professionals").map(String));

  const [created] = await db
    .insert(services)
    .values({ companyId: user.companyId, ...common.data })
    .returning({ id: services.id });

  if (docIds.length > 0) {
    await db.insert(serviceProfessionals).values(docIds.map((doctorId) => ({ serviceId: created.id, doctorId })));
  }

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "service.create", targetType: "service", targetLabel: common.data.name, detail: `Criou o serviço ${common.data.name} (R$ ${(common.data.priceCents / 100).toFixed(2)}).` },
  );
  revalidatePath("/configuracoes/servicos");
  revalidatePath("/agenda");
  return { ok: true };
}

const idSchema = z.string().uuid();

export async function updateService(_prev: ServiceState, formData: FormData): Promise<ServiceState> {
  const user = await requireManagement();
  if (!user) return { error: "Apenas gestão configura os serviços." };

  const id = idSchema.safeParse(formData.get("serviceId"));
  if (!id.success) return { error: "Serviço inválido." };

  const owned = await db
    .select({ id: services.id })
    .from(services)
    .where(and(eq(services.id, id.data), eq(services.companyId, user.companyId)))
    .limit(1);
  if (!owned[0]) return { error: "Serviço fora do seu acesso." };

  const common = parseCommon(formData);
  if ("error" in common) return { error: common.error };

  const docIds = await validDoctorIds(user.companyId, formData.getAll("professionals").map(String));

  // Alterar o preço NÃO mexe em cobranças já emitidas (spec 14.6): só
  // atualizamos o catálogo; as cobranças existentes guardam o valor cobrado.
  await db
    .update(services)
    .set(common.data)
    .where(and(eq(services.id, id.data), eq(services.companyId, user.companyId)));

  await db.delete(serviceProfessionals).where(eq(serviceProfessionals.serviceId, id.data));
  if (docIds.length > 0) {
    await db.insert(serviceProfessionals).values(docIds.map((doctorId) => ({ serviceId: id.data, doctorId })));
  }

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "service.update", targetType: "service", targetLabel: common.data.name, detail: `Atualizou o serviço ${common.data.name} (R$ ${(common.data.priceCents / 100).toFixed(2)}).` },
  );
  revalidatePath("/configuracoes/servicos");
  revalidatePath("/agenda");
  return { ok: true };
}

export async function setServiceActive(formData: FormData): Promise<void> {
  const user = await requireManagement();
  if (!user) return;
  const id = idSchema.safeParse(formData.get("serviceId"));
  if (!id.success) return;
  const active = String(formData.get("active") ?? "") === "1";
  await db
    .update(services)
    .set({ active })
    .where(and(eq(services.id, id.data), eq(services.companyId, user.companyId)));
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: active ? "service.activate" : "service.deactivate", targetType: "service", detail: active ? "Reativou um serviço." : "Desativou um serviço (sem novos agendamentos)." },
  );
  revalidatePath("/configuracoes/servicos");
  revalidatePath("/agenda");
}
