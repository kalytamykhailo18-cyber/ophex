"use server";

import { z } from "zod";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { companies, clinics, users, services, availabilityRules, clinicalTemplates, knowledgeCollections, knowledgeSources, pipelines, pipelineStages } from "@/db/schema";
import { requireUser, assertCap } from "@/lib/guard";
import { hashPassword } from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { seatCheck, underSeatCap } from "@/lib/entitlements";
import { grantableCapabilities, defaultCapabilitiesFor } from "@/lib/rbac";
import { isSpecialty, specialtyByKey, TOTAL_ONBOARDING_STEPS, starterTemplateForSpecialty, starterKnowledgeForSpecialty, starterClinicalPipelineForSpecialty } from "@/lib/onboarding";

export type OnbState = { error?: string; ok?: boolean } | undefined;

// Dono/admin de uma empresa ainda em onboarding. Centraliza a checagem de acesso.
async function requireOnboarder() {
  const user = await requireUser();
  await assertCap(user, "settings.view"); // owner/admin têm; manager/doctor/secretary não
  return user;
}

async function firstClinicId(companyId: string): Promise<string | null> {
  const r = await db
    .select({ id: clinics.id })
    .from(clinics)
    .where(eq(clinics.companyId, companyId))
    .orderBy(asc(clinics.createdAt))
    .limit(1);
  return r[0]?.id ?? null;
}

async function setStep(companyId: string, step: number) {
  await db
    .update(companies)
    .set({ onboardingStep: Math.max(0, Math.min(step, TOTAL_ONBOARDING_STEPS)) })
    .where(eq(companies.id, companyId));
}

// ---- Step 0: clinic identity ----------------------------------------------
const clinicSchema = z.object({
  clinicName: z.string().trim().min(2, "Informe o nome da clínica.").max(80),
  phone: z.string().trim().max(40).optional(),
  addressText: z.string().trim().max(200).optional(),
  timezone: z.string().trim().min(1).max(60),
});

export async function saveClinicStep(_prev: OnbState, formData: FormData): Promise<OnbState> {
  const user = await requireOnboarder();
  const parsed = clinicSchema.safeParse({
    clinicName: formData.get("clinicName"),
    phone: formData.get("phone") ?? undefined,
    addressText: formData.get("addressText") ?? undefined,
    timezone: formData.get("timezone") || "America/Sao_Paulo",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };

  await db.update(companies).set({ name: parsed.data.clinicName }).where(eq(companies.id, user.companyId));
  const clinicId = await firstClinicId(user.companyId);
  if (clinicId) {
    await db
      .update(clinics)
      .set({
        name: parsed.data.clinicName,
        phone: parsed.data.phone || null,
        addressText: parsed.data.addressText || null,
        timezone: parsed.data.timezone,
      })
      .where(and(eq(clinics.id, clinicId), eq(clinics.companyId, user.companyId)));
  }
  await setStep(user.companyId, 1);
  redirect("/onboarding");
}

// ---- Step 1: specialty ------------------------------------------------------
export async function saveSpecialtyStep(_prev: OnbState, formData: FormData): Promise<OnbState> {
  const user = await requireOnboarder();
  const key = String(formData.get("specialty") ?? "");
  if (!isSpecialty(key)) return { error: "Escolha uma especialidade." };
  await db.update(companies).set({ specialty: key }).where(eq(companies.id, user.companyId));
  await setStep(user.companyId, 2);
  redirect("/onboarding");
}

// ---- Step 2: invite first users (list step) --------------------------------
const inviteSchema = z.object({
  name: z.string().trim().min(2, "Informe o nome."),
  email: z.string().trim().toLowerCase().email("E-mail inválido."),
  password: z.string().min(8, "A senha deve ter ao menos 8 caracteres."),
  role: z.enum(["admin", "manager", "doctor", "secretary"]),
});

export async function addUserStep(_prev: OnbState, formData: FormData): Promise<OnbState> {
  const user = await requireOnboarder();
  const parsed = inviteSchema.safeParse({
    name: formData.get("name"),
    email: formData.get("email"),
    password: formData.get("password"),
    role: formData.get("role"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };

  // Teto do papel-base (mesmo de roles.ts createUser, INC1474): requireOnboarder
  // libera por settings.view — a MESMA porta de roles.ts —, então um papel
  // personalizado enxuto (só {settings.view}) atribuído a alguém também alcança
  // este caminho. Sem o teto, essa pessoa criava aqui uma conta base "admin" com
  // senha conhecida e escalava privilégio. O dono tem todas, concede qualquer base.
  {
    const grantable = new Set(grantableCapabilities(user));
    if (!defaultCapabilitiesFor(parsed.data.role).every((c) => grantable.has(c))) {
      return { error: "Você não pode atribuir um papel com permissões que você mesmo não possui." };
    }
  }

  // Limite de assentos do plano, igual ao roles.ts createUser (Fase 7 §6.2): sem
  // esta checagem, o onboarding era um caminho de criação de usuário SEM teto — uma
  // empresa recém-criada adicionava usuários acima do plano e os mantinha depois.
  const seat = await seatCheck(user.companyId);
  if (!seat.ok) {
    await logAudit(user, { action: "plan.seat_blocked", targetType: "subscription", targetLabel: "usuarios", detail: `Tentou adicionar usuário acima do limite do plano no onboarding (${seat.used}/${seat.limit}).` });
    return { error: seat.message };
  }

  const clinicId = await firstClinicId(user.companyId);
  const passwordHash = await hashPassword(parsed.data.password);
  // Consome o assento SOB a trava com recontagem (igual ao roles.ts createUser): a
  // pré-checagem seatCheck acima é read-then-act — sem a trava, dois adds concorrentes
  // no onboarding (ou onboarding + roles.ts) passavam ambos pelo teto e a empresa
  // ficava acima do limite do plano. A violação do índice único de e-mail propaga
  // para FORA da transação (aborta) e é tratada aqui.
  let seatOver = false;
  try {
    seatOver = await underSeatCap(user.companyId, seat.limit, async (tx) => {
      await tx.insert(users).values({
        companyId: user.companyId,
        clinicId: parsed.data.role === "doctor" || parsed.data.role === "secretary" ? clinicId : null,
        name: parsed.data.name,
        email: parsed.data.email,
        passwordHash,
        role: parsed.data.role,
      });
    });
  } catch {
    return { error: "Já existe uma conta com esse e-mail." };
  }
  if (seatOver) {
    const s = await seatCheck(user.companyId);
    await logAudit(user, { action: "plan.seat_blocked", targetType: "subscription", targetLabel: "usuarios", detail: `Tentou adicionar usuário acima do limite do plano no onboarding (${s.used}/${s.limit}).` });
    return { error: s.message ?? "Limite de usuários do plano atingido." };
  }
  await logAudit(user, {
    action: "user.create",
    targetType: "user",
    targetLabel: parsed.data.email,
    detail: `Adicionou ${parsed.data.name} (${parsed.data.role}) durante o onboarding.`,
  });
  revalidatePath("/onboarding");
  return { ok: true };
}

// ---- Step 3: services (list step) ------------------------------------------
const serviceSchema = z.object({
  name: z.string().trim().min(2, "Informe o nome do serviço."),
  durationMin: z.coerce.number().int().min(5, "Duração mínima de 5 min.").max(480),
  price: z.coerce.number().min(0, "Preço inválido.").max(100000),
});

export async function addServiceStep(_prev: OnbState, formData: FormData): Promise<OnbState> {
  const user = await requireOnboarder();
  const parsed = serviceSchema.safeParse({
    name: formData.get("name"),
    durationMin: formData.get("durationMin"),
    price: formData.get("price"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };

  await db.insert(services).values({
    companyId: user.companyId,
    name: parsed.data.name,
    durationMin: parsed.data.durationMin,
    priceCents: Math.round(parsed.data.price * 100),
  });
  revalidatePath("/onboarding");
  return { ok: true };
}

// ---- Step 4: professionals + hours (list step) -----------------------------
const profSchema = z.object({
  name: z.string().trim().min(2, "Informe o nome."),
  email: z.string().trim().toLowerCase().email("E-mail inválido."),
  password: z.string().min(8, "A senha deve ter ao menos 8 caracteres."),
  specialty: z.string().trim().max(60).optional(),
  start: z.string().regex(/^\d{2}:\d{2}$/, "Horário inválido.").optional().or(z.literal("")),
  end: z.string().regex(/^\d{2}:\d{2}$/, "Horário inválido.").optional().or(z.literal("")),
});

function hmToMin(hm: string): number | null {
  const m = /^(\d{2}):(\d{2})$/.exec(hm);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

export async function addProfessionalStep(_prev: OnbState, formData: FormData): Promise<OnbState> {
  const user = await requireOnboarder();
  const parsed = profSchema.safeParse({
    name: formData.get("name"),
    email: formData.get("email"),
    password: formData.get("password"),
    specialty: formData.get("specialty") ?? undefined,
    start: formData.get("start") ?? "",
    end: formData.get("end") ?? "",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };

  // Limite de assentos do plano, igual ao roles.ts/addUserStep: o profissional
  // também é um usuário ativo, então o onboarding não pode criá-lo acima do teto.
  const seat = await seatCheck(user.companyId);
  if (!seat.ok) {
    await logAudit(user, { action: "plan.seat_blocked", targetType: "subscription", targetLabel: "usuarios", detail: `Tentou adicionar profissional acima do limite do plano no onboarding (${seat.used}/${seat.limit}).` });
    return { error: seat.message };
  }

  const clinicId = await firstClinicId(user.companyId);
  if (!clinicId) return { error: "Nenhuma clínica encontrada." };

  // Horário opcional: se os dois vierem, cria a janela de seg a sex.
  let startMin: number | null = null;
  let endMin: number | null = null;
  if (parsed.data.start && parsed.data.end) {
    startMin = hmToMin(parsed.data.start);
    endMin = hmToMin(parsed.data.end);
    if (startMin == null || endMin == null || endMin <= startMin) {
      return { error: "O horário de fim deve ser depois do início." };
    }
  }

  const passwordHash = await hashPassword(parsed.data.password);
  // Consome o assento SOB a trava com recontagem (igual ao roles.ts createUser /
  // addUserStep): um profissional também é um usuário ativo, então dois adds
  // concorrentes não podem furar o teto do plano. O doctorId é capturado de dentro
  // da transação; a janela de disponibilidade (que não consome assento) entra depois.
  let doctorId: string | null = null;
  let seatOver = false;
  try {
    seatOver = await underSeatCap(user.companyId, seat.limit, async (tx) => {
      const [doc] = await tx
        .insert(users)
        .values({
          companyId: user.companyId,
          clinicId,
          name: parsed.data.name,
          email: parsed.data.email,
          passwordHash,
          role: "doctor",
          specialty: parsed.data.specialty || null,
        })
        .returning({ id: users.id });
      doctorId = doc.id;
    });
  } catch {
    return { error: "Já existe uma conta com esse e-mail." };
  }
  if (seatOver || !doctorId) {
    const s = await seatCheck(user.companyId);
    await logAudit(user, { action: "plan.seat_blocked", targetType: "subscription", targetLabel: "usuarios", detail: `Tentou adicionar profissional acima do limite do plano no onboarding (${s.used}/${s.limit}).` });
    return { error: s.message ?? "Limite de usuários do plano atingido." };
  }

  if (startMin != null && endMin != null) {
    await db.insert(availabilityRules).values(
      [1, 2, 3, 4, 5].map((weekday) => ({
        companyId: user.companyId,
        clinicId,
        doctorId: doctorId!, // garantido não-nulo pelo guard acima (seatOver || !doctorId)
        weekday,
        startMinute: startMin!,
        endMinute: endMin!,
        slotMinutes: 30,
      })),
    );
  }

  await logAudit(user, {
    action: "user.create",
    targetType: "user",
    targetLabel: parsed.data.email,
    detail: `Adicionou o profissional ${parsed.data.name} durante o onboarding.`,
  });
  revalidatePath("/onboarding");
  return { ok: true };
}

// ---- Navigation -------------------------------------------------------------
export async function goToStep(formData: FormData): Promise<void> {
  const user = await requireOnboarder();
  const to = Number(formData.get("to") ?? "0");
  await setStep(user.companyId, Number.isFinite(to) ? to : 0);
  redirect("/onboarding");
}

// ---- Finish: apply starter template + complete -----------------------------
export async function finishOnboarding(_formData?: FormData): Promise<void> {
  const user = await requireOnboarder();

  // Conclusão ATÔMICA só-uma-vez: marca onboardingCompletedAt condicionado a ainda
  // estar NULL (RETURNING). A página de onboarding já redireciona quem concluiu
  // para o dashboard, então esta é a rede de segurança para um POST
  // repetido/forjado desta ação: sem ela, reconcluir (a) RESSEMEARIA o modelo de
  // serviços da especialidade se a empresa tivesse apagado todos os seus serviços
  // (count voltaria a 0), fazendo serviços reaparecerem do nada; (b) sobrescreveria
  // a data ORIGINAL de conclusão (perdendo o quando real); e (c) gravaria um 2o
  // evento "company.onboarded" na auditoria. Só a primeira conclusão segue adiante.
  const claimed = await db
    .update(companies)
    .set({ onboardingCompletedAt: new Date(), onboardingStep: TOTAL_ONBOARDING_STEPS })
    .where(and(eq(companies.id, user.companyId), isNull(companies.onboardingCompletedAt)))
    .returning({ specialty: companies.specialty });
  if (!claimed[0]) redirect("/dashboard"); // já concluído: no-op idempotente

  // Modelo inicial por especialidade: aplica os serviços sugeridos apenas se a
  // empresa ainda não tem nenhum serviço (idempotente — reconcluir não duplica).
  const existing = await db
    .select({ n: sql<number>`count(*)` })
    .from(services)
    .where(eq(services.companyId, user.companyId));
  const count = Number(existing[0]?.n ?? 0);

  const spec = specialtyByKey(claimed[0].specialty);

  if (count === 0 && spec) {
    await db.insert(services).values(
      spec.services.map((s) => ({
        companyId: user.companyId,
        name: s.name,
        durationMin: s.durationMin,
        priceCents: s.priceCents,
      })),
    );
  }

  // Modelo de prontuário inicial (§11 "record layouts starter"): aplica um modelo
  // de anamnese/evolução geral SÓ se a empresa ainda não tem nenhum modelo clínico
  // (idempotente — reconcluir ou um modelo já criado pelo usuário não duplica), para
  // o médico não abrir o atendimento com uma folha em branco. Marcado como padrão.
  const tplCount = await db
    .select({ n: sql<number>`count(*)` })
    .from(clinicalTemplates)
    .where(eq(clinicalTemplates.companyId, user.companyId));
  if (Number(tplCount[0]?.n ?? 0) === 0) {
    const starter = starterTemplateForSpecialty(claimed[0].specialty);
    await db.insert(clinicalTemplates).values({
      companyId: user.companyId,
      name: starter.name,
      kind: "encounter",
      specialty: claimed[0].specialty || null,
      sections: starter.sections,
      vitals: starter.vitals,
      isDefault: true,
      createdBy: user.id,
    });
  }

  // Base de conhecimento inicial da IA (§11 "AI knowledge starter"): cria uma coleção
  // de ESCOPO TENANT (usável por qualquer agente sem atribuição — effectiveKnowledge
  // inclui scope="tenant") com FAQs genéricas prontas (status "ready" + enabled: é
  // conteúdo curado e não sensível, então entra já indexado, sem passar pelo limbo de
  // "processing"). Idempotente: só semeia se a empresa ainda não tem NENHUMA coleção
  // (reconcluir ou uma base já criada pelo usuário não duplica).
  const kbCount = await db
    .select({ n: sql<number>`count(*)` })
    .from(knowledgeCollections)
    .where(eq(knowledgeCollections.companyId, user.companyId));
  if (Number(kbCount[0]?.n ?? 0) === 0) {
    const faqs = starterKnowledgeForSpecialty(claimed[0].specialty);
    const [coll] = await db
      .insert(knowledgeCollections)
      .values({
        companyId: user.companyId,
        clinicId: user.clinicId ?? null,
        name: "Base de conhecimento inicial",
        description: "Perguntas frequentes prontas para a IA responder desde o primeiro dia. Edite ou acrescente as suas.",
        scope: "tenant",
        createdBy: user.id,
      })
      .returning({ id: knowledgeCollections.id });
    await db.insert(knowledgeSources).values(
      faqs.map((f) => ({
        companyId: user.companyId,
        collectionId: coll.id,
        type: "faq" as const,
        title: f.question,
        question: f.question,
        answer: f.answer,
        content: `${f.question}\n${f.answer}`,
        status: "ready" as const,
        enabled: true,
        lastIndexedAt: new Date(),
        createdBy: user.id,
      })),
    );
  }

  // Funil clínico inicial (§11 "pipelines per-specialty" / §2 "funil clínico"):
  // além do funil de VENDAS padrão criado no signup (lead → atendido), a clínica
  // nasce com um segundo funil que acompanha a jornada CLÍNICA do paciente já
  // atendido, tailored à especialidade (odontologia: orçamento→tratamento;
  // fisioterapia: plano→sessões→alta; etc.), senão o genérico. Idempotente: só
  // semeia se a empresa ainda tiver APENAS o funil padrão (count === 1) — se o
  // dono já criou outro funil, ou se o assistente for reconcluído, não duplica.
  const pipeCount = await db
    .select({ n: sql<number>`count(*)` })
    .from(pipelines)
    .where(eq(pipelines.companyId, user.companyId));
  if (Number(pipeCount[0]?.n ?? 0) === 1) {
    const clinicalPipe = starterClinicalPipelineForSpecialty(claimed[0].specialty);
    await db.transaction(async (tx) => {
      const maxRow = await tx
        .select({ m: sql<number>`coalesce(max(${pipelines.sortOrder}), 0)` })
        .from(pipelines)
        .where(eq(pipelines.companyId, user.companyId));
      const [pipe] = await tx
        .insert(pipelines)
        .values({
          companyId: user.companyId,
          name: clinicalPipe.name,
          isDefault: false,
          sortOrder: Number(maxRow[0]?.m ?? 0) + 1,
        })
        .returning({ id: pipelines.id });
      await tx.insert(pipelineStages).values(
        clinicalPipe.stages.map((s, i) => ({
          companyId: user.companyId,
          pipelineId: pipe.id,
          key: s.key,
          label: s.label,
          color: s.color,
          kind: s.kind,
          sortOrder: i + 1,
          isSystem: false,
        })),
      );
    });
  }

  await logAudit(user, {
    action: "company.onboarded",
    targetType: "company",
    targetId: user.companyId,
    targetLabel: user.companyName,
    detail: `Concluiu o assistente de configuração${
      count === 0 && spec ? ` e aplicou o modelo de ${spec.label}` : ""
    }.`,
  });
  redirect("/dashboard");
}
