"use server";

import { z } from "zod";
import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { clinicalTemplates, clinicalFavorites, favoriteKindEnum, companies } from "@/db/schema";
import type { TemplateSection, TemplateVital } from "@/db/schema";
import { requireUser, assertCap } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { starterTemplateForSpecialty } from "@/lib/onboarding";
import type { CurrentUser } from "@/lib/auth";

export type TemplateState = { error?: string; ok?: boolean } | undefined;

// Configurar modelos é a fatia clínica do no-code (spec 8.8/14): exige a
// permissão de administração. Médicos usam os modelos; a gestão os configura.
async function requireConfig(): Promise<CurrentUser> {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  return user;
}

async function loadTemplate(user: CurrentUser, id: string) {
  const rows = await db
    .select()
    .from(clinicalTemplates)
    .where(and(eq(clinicalTemplates.id, id), eq(clinicalTemplates.companyId, user.companyId)))
    .limit(1);
  return rows[0];
}
function revalidateTemplates(id?: string) {
  revalidatePath("/configuracoes/modelos-clinicos");
  if (id) revalidatePath(`/configuracoes/modelos-clinicos/${id}`);
}
// Qualquer mudança estrutural incrementa a versão; notas antigas não mudam.
async function bumpVersion(id: string, patch: Partial<typeof clinicalTemplates.$inferInsert> = {}) {
  await db
    .update(clinicalTemplates)
    .set({ ...patch, version: sql`${clinicalTemplates.version} + 1`, updatedAt: new Date() })
    .where(eq(clinicalTemplates.id, id));
}

// Muta um array JSON do modelo (sections/vitals) sob trava da linha (FOR UPDATE) e
// relendo o array FRESCO dentro da transação. As edições de seções/sinais vitais
// liam o array via loadTemplate FORA de qualquer transação e o regravavam inteiro:
// dois edits concorrentes (ou um duplo-submit) liam o mesmo array, cada um
// anexava/removia sobre a própria cópia e o 2o UPDATE sobrescrevia o 1o — uma
// seção/sinal recém-adicionado sumia em silêncio (lost update). O version bump não
// detectava isso. Relê sob a trava e aplica a mutação sobre o estado committed mais
// recente (mesmo cuidado de moveField/moveStage e do array de passos em
// automation-runs). O mutator devolve o patch, ou null para não gravar nada.
async function mutateTemplate(
  companyId: string,
  id: string,
  mutate: (row: typeof clinicalTemplates.$inferSelect) => Partial<typeof clinicalTemplates.$inferInsert> | null,
): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(clinicalTemplates)
      .where(and(eq(clinicalTemplates.id, id), eq(clinicalTemplates.companyId, companyId)))
      .for("update");
    if (!row) return;
    const patch = mutate(row);
    if (!patch) return;
    await tx
      .update(clinicalTemplates)
      .set({ ...patch, version: sql`${clinicalTemplates.version} + 1`, updatedAt: new Date() })
      .where(eq(clinicalTemplates.id, id));
  });
}

const createSchema = z.object({
  name: z.string().trim().min(1, "Dê um nome ao modelo."),
  kind: z.enum(["encounter", "anamnesis", "procedure_note"]),
  specialty: z.string().trim().optional(),
  appointmentType: z.string().trim().optional(),
});
export async function createTemplate(_prev: TemplateState, formData: FormData): Promise<TemplateState> {
  const user = await requireConfig();
  const parsed = createSchema.safeParse({
    name: formData.get("name"),
    kind: formData.get("kind") || "encounter",
    specialty: formData.get("specialty") || undefined,
    appointmentType: formData.get("appointmentType") || undefined,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };

  const [created] = await db
    .insert(clinicalTemplates)
    .values({
      companyId: user.companyId,
      name: parsed.data.name,
      kind: parsed.data.kind,
      specialty: parsed.data.specialty || null,
      appointmentType: parsed.data.appointmentType || null,
      createdBy: user.id,
    })
    .returning({ id: clinicalTemplates.id });

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "template.create", targetType: "template", targetId: created.id, targetLabel: parsed.data.name, detail: `Criou o modelo clínico ${parsed.data.name}` },
  );
  redirect(`/configuracoes/modelos-clinicos/${created.id}`);
}

// Aplica o modelo de prontuário inicial (STARTER_RECORD_TEMPLATE) para empresas já
// integradas que ainda não têm nenhum modelo clínico — mesma ação que o onboarding
// faz para inquilinos novos (§11), agora acionável no estado vazio da biblioteca.
// Guard por empresa: SÓ cria se não houver nenhum modelo (idempotente; barra um POST
// direto que duplicaria). Leva o usuário ao modelo criado para ele ajustar.
export async function applyStarterTemplate(): Promise<void> {
  const user = await requireConfig();
  const existing = await db
    .select({ id: clinicalTemplates.id })
    .from(clinicalTemplates)
    .where(eq(clinicalTemplates.companyId, user.companyId))
    .limit(1);
  if (existing[0]) {
    // Já tem modelo: no-op idempotente, volta à lista (nada é duplicado).
    revalidatePath("/configuracoes/modelos-clinicos");
    redirect("/configuracoes/modelos-clinicos");
  }
  // Usa o layout tailored da especialidade da empresa quando houver (§11), senão o
  // modelo geral SOAP — mesma escolha que o onboarding faz.
  const [co] = await db.select({ specialty: companies.specialty }).from(companies).where(eq(companies.id, user.companyId)).limit(1);
  const starter = starterTemplateForSpecialty(co?.specialty ?? null);
  const [created] = await db
    .insert(clinicalTemplates)
    .values({
      companyId: user.companyId,
      name: starter.name,
      kind: "encounter",
      specialty: co?.specialty ?? null,
      sections: starter.sections,
      vitals: starter.vitals,
      isDefault: true,
      createdBy: user.id,
    })
    .returning({ id: clinicalTemplates.id });
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "template.create", targetType: "template", targetId: created.id, targetLabel: starter.name, detail: `Aplicou o modelo clínico inicial "${starter.name}"` },
  );
  redirect(`/configuracoes/modelos-clinicos/${created.id}`);
}

export async function updateTemplateMeta(_prev: TemplateState, formData: FormData): Promise<TemplateState> {
  const user = await requireConfig();
  const tpl = await loadTemplate(user, String(formData.get("id") ?? ""));
  if (!tpl) return { error: "Modelo fora do seu acesso." };
  const name = String(formData.get("name") ?? "").trim();
  if (!name) return { error: "Dê um nome ao modelo." };
  await bumpVersion(tpl.id, {
    name,
    specialty: String(formData.get("specialty") ?? "").trim() || null,
    appointmentType: String(formData.get("appointmentType") ?? "").trim() || null,
  });
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "template.update", targetType: "template", targetId: tpl.id, targetLabel: name, detail: "Atualizou os dados do modelo (nova versão)" },
  );
  revalidateTemplates(tpl.id);
  return { ok: true };
}

const sectionSchema = z.object({
  id: z.string().uuid(),
  label: z.string().trim().min(1, "Dê um nome à seção."),
  type: z.enum(["text", "textarea", "select"]),
  required: z.string().optional(),
  defaultText: z.string().trim().optional(),
  options: z.string().trim().optional(),
});
export async function addSection(_prev: TemplateState, formData: FormData): Promise<TemplateState> {
  const user = await requireConfig();
  const parsed = sectionSchema.safeParse({
    id: formData.get("id"),
    label: formData.get("label"),
    type: formData.get("type") || "textarea",
    required: formData.get("required") || undefined,
    defaultText: formData.get("defaultText") || undefined,
    options: formData.get("options") || undefined,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  const tpl = await loadTemplate(user, parsed.data.id);
  if (!tpl) return { error: "Modelo fora do seu acesso." };

  const section: TemplateSection = {
    label: parsed.data.label,
    type: parsed.data.type,
    required: parsed.data.required === "1",
    defaultText: parsed.data.defaultText || undefined,
    options: parsed.data.type === "select" && parsed.data.options
      ? parsed.data.options.split(",").map((s) => s.trim()).filter(Boolean)
      : undefined,
  };
  // Relê as seções sob a trava e anexa sobre o estado fresco (evita lost update).
  await mutateTemplate(user.companyId, tpl.id, (row) => ({ sections: [...row.sections, section] }));
  revalidateTemplates(tpl.id);
  return { ok: true };
}

export async function removeSection(formData: FormData): Promise<void> {
  const user = await requireConfig();
  const tpl = await loadTemplate(user, String(formData.get("id") ?? ""));
  if (!tpl) return;
  const idx = Number(formData.get("index") ?? -1);
  if (idx < 0) return;
  // O índice é resolvido contra o array FRESCO sob a trava: remover por índice lido
  // fora da transação podia apagar a seção errada se outra edição tivesse reordenado
  // ou alterado o array nesse meio-tempo.
  await mutateTemplate(user.companyId, tpl.id, (row) =>
    idx >= row.sections.length ? null : { sections: row.sections.filter((_, i) => i !== idx) },
  );
  revalidateTemplates(tpl.id);
}

const vitalSchema = z.object({
  id: z.string().uuid(),
  label: z.string().trim().min(1, "Dê um nome ao sinal vital."),
  unit: z.string().trim().optional(),
  min: z.string().trim().optional(),
  max: z.string().trim().optional(),
});
export async function addVital(_prev: TemplateState, formData: FormData): Promise<TemplateState> {
  const user = await requireConfig();
  const parsed = vitalSchema.safeParse({
    id: formData.get("id"),
    label: formData.get("label"),
    unit: formData.get("unit") || undefined,
    min: formData.get("min") || undefined,
    max: formData.get("max") || undefined,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  const tpl = await loadTemplate(user, parsed.data.id);
  if (!tpl) return { error: "Modelo fora do seu acesso." };

  const toNum = (s?: string) => (s && s !== "" && Number.isFinite(Number(s.replace(",", "."))) ? Number(s.replace(",", ".")) : null);
  const vital: TemplateVital = {
    label: parsed.data.label,
    unit: parsed.data.unit || undefined,
    min: toNum(parsed.data.min),
    max: toNum(parsed.data.max),
  };
  // Relê os sinais vitais sob a trava e anexa sobre o estado fresco (evita lost update).
  await mutateTemplate(user.companyId, tpl.id, (row) => ({ vitals: [...row.vitals, vital] }));
  revalidateTemplates(tpl.id);
  return { ok: true };
}

export async function removeVital(formData: FormData): Promise<void> {
  const user = await requireConfig();
  const tpl = await loadTemplate(user, String(formData.get("id") ?? ""));
  if (!tpl) return;
  const idx = Number(formData.get("index") ?? -1);
  if (idx < 0) return;
  // Índice resolvido contra o array fresco sob a trava (mesmo cuidado de removeSection).
  await mutateTemplate(user.companyId, tpl.id, (row) =>
    idx >= row.vitals.length ? null : { vitals: row.vitals.filter((_, i) => i !== idx) },
  );
  revalidateTemplates(tpl.id);
}

// Reordena uma seção/sinal vital (↑/↓). A ordem define como o prontuário monta o
// registro, então a recepção/médico precisa poder corrigi-la sem apagar e recriar
// (mesma afordância de campos/moveField). Troca com o vizinho, resolvendo o índice
// contra o array FRESCO sob a trava — um swap por índice lido fora da transação
// embaralharia o array errado se outra edição mexesse nele nesse meio-tempo.
export async function moveSection(formData: FormData): Promise<void> {
  const user = await requireConfig();
  const tpl = await loadTemplate(user, String(formData.get("id") ?? ""));
  if (!tpl) return;
  const idx = Number(formData.get("index") ?? -1);
  const dir = String(formData.get("dir") ?? "");
  if (idx < 0 || (dir !== "up" && dir !== "down")) return;
  await mutateTemplate(user.companyId, tpl.id, (row) => {
    const j = dir === "up" ? idx - 1 : idx + 1;
    if (idx >= row.sections.length || j < 0 || j >= row.sections.length) return null;
    const next = [...row.sections];
    [next[idx], next[j]] = [next[j], next[idx]];
    return { sections: next };
  });
  revalidateTemplates(tpl.id);
}

export async function moveVital(formData: FormData): Promise<void> {
  const user = await requireConfig();
  const tpl = await loadTemplate(user, String(formData.get("id") ?? ""));
  if (!tpl) return;
  const idx = Number(formData.get("index") ?? -1);
  const dir = String(formData.get("dir") ?? "");
  if (idx < 0 || (dir !== "up" && dir !== "down")) return;
  await mutateTemplate(user.companyId, tpl.id, (row) => {
    const j = dir === "up" ? idx - 1 : idx + 1;
    if (idx >= row.vitals.length || j < 0 || j >= row.vitals.length) return null;
    const next = [...row.vitals];
    [next[idx], next[j]] = [next[j], next[idx]];
    return { vitals: next };
  });
  revalidateTemplates(tpl.id);
}

export async function duplicateTemplate(formData: FormData): Promise<void> {
  const user = await requireConfig();
  const tpl = await loadTemplate(user, String(formData.get("id") ?? ""));
  if (!tpl) return;
  const [copy] = await db
    .insert(clinicalTemplates)
    .values({
      companyId: user.companyId,
      name: `${tpl.name} (cópia)`,
      kind: tpl.kind,
      specialty: tpl.specialty,
      appointmentType: tpl.appointmentType,
      sections: tpl.sections,
      vitals: tpl.vitals,
      active: true,
      isDefault: false,
      createdBy: user.id,
    })
    .returning({ id: clinicalTemplates.id });
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "template.duplicate", targetType: "template", targetId: copy.id, targetLabel: tpl.name, detail: `Duplicou o modelo ${tpl.name}` },
  );
  redirect(`/configuracoes/modelos-clinicos/${copy.id}`);
}

// Aposentar mantém as notas históricas e tira o modelo das novas escolhas.
export async function setTemplateActive(formData: FormData): Promise<void> {
  const user = await requireConfig();
  const tpl = await loadTemplate(user, String(formData.get("id") ?? ""));
  if (!tpl) return;
  const active = String(formData.get("active") ?? "") === "1";
  // Transição condicionada ao estado OBSERVADO (ne(active) + RETURNING): o tpl.active
  // lido é anterior à escrita. Sem isto, reenviar o mesmo estado (duplo-clique ou dois
  // POSTs) gravava DUAS trilhas "Reativou/Aposentou um modelo" sem nada mudar. Só o
  // vencedor audita.
  const changed = await db
    .update(clinicalTemplates)
    .set({ active, isDefault: active ? tpl.isDefault : false, updatedAt: new Date() })
    .where(and(eq(clinicalTemplates.id, tpl.id), ne(clinicalTemplates.active, active)))
    .returning({ id: clinicalTemplates.id });
  if (changed.length === 0) {
    revalidateTemplates(tpl.id);
    return;
  }
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: active ? "template.reactivate" : "template.retire", targetType: "template", targetId: tpl.id, targetLabel: tpl.name, detail: active ? "Reativou um modelo" : "Aposentou um modelo (histórico preservado)" },
  );
  revalidateTemplates(tpl.id);
}

// Define o padrão por tipo (um padrão por combinação kind + tipo de consulta).
export async function setDefaultTemplate(formData: FormData): Promise<void> {
  const user = await requireConfig();
  const tpl = await loadTemplate(user, String(formData.get("id") ?? ""));
  if (!tpl || !tpl.active) return;
  // Já é o padrão (reclicar "Definir como padrão" no modelo que já é o padrão do
  // balde): no-op rápido. Sem isto, re-limpava o balde e marcava-o de novo, gravando
  // uma trilha falsa "Definiu X como modelo padrão" sem nada mudar. Este check é só o
  // caminho rápido pela leitura — a guarda AUTORITATIVA é o re-read FOR UPDATE abaixo.
  if (tpl.isDefault) {
    revalidateTemplates(tpl.id);
    return;
  }
  // O padrão é por combinação kind + tipo de consulta: limpar só por kind
  // apagaria o padrão de OUTRO tipo de consulta do mesmo kind (o médico define
  // um padrão para "Primeira consulta" e outro para "Retorno"). appointmentType
  // é nullable, então o grupo "sem tipo" (NULL) é o seu próprio balde.
  //
  // Limpar-o-balde + marcar-este tem de ser TUDO OU NADA (mesma classe da
  // reconciliação de equipes): fora de uma transação, se o 2o UPDATE falhar após o
  // 1o já ter comitado, o balde fica SEM nenhum padrão — o padrão anterior some em
  // silêncio e o prontuário daquele tipo de consulta abre sem modelo pré-selecionado
  // até alguém redefinir. Na transação, a falha do set desfaz o clear.
  //
  // Re-leitura do alvo SOB TRAVA (FOR UPDATE) como guarda autoritativa do no-op:
  // o tpl.isDefault lido no topo é anterior à escrita. Um gate eq(isDefault,false) no
  // set final NÃO bastaria aqui — o clear-do-balde na MESMA tx zera a flag antes do
  // set re-checá-la, então os dois "Definir como padrão" simultâneos passariam. Com o
  // FOR UPDATE, o 2o pedido espera na trava, relê isDefault=true (já é o padrão) e
  // desiste sem re-limpar o balde nem gravar uma 2a trilha para uma única mudança.
  const changed = await db.transaction(async (tx) => {
    const [cur] = await tx
      .select({ isDefault: clinicalTemplates.isDefault })
      .from(clinicalTemplates)
      .where(eq(clinicalTemplates.id, tpl.id))
      .for("update");
    if (!cur || cur.isDefault) return false;
    await tx
      .update(clinicalTemplates)
      .set({ isDefault: false })
      .where(
        and(
          eq(clinicalTemplates.companyId, user.companyId),
          eq(clinicalTemplates.kind, tpl.kind),
          tpl.appointmentType === null
            ? isNull(clinicalTemplates.appointmentType)
            : eq(clinicalTemplates.appointmentType, tpl.appointmentType),
        ),
      );
    await tx.update(clinicalTemplates).set({ isDefault: true }).where(eq(clinicalTemplates.id, tpl.id));
    return true;
  });
  if (!changed) {
    revalidateTemplates(tpl.id);
    return;
  }
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "template.set_default", targetType: "template", targetId: tpl.id, targetLabel: tpl.name, detail: `Definiu ${tpl.name} como modelo padrão (${tpl.kind})` },
  );
  revalidateTemplates(tpl.id);
}

const favSchema = z.object({
  kind: z.enum(favoriteKindEnum.enumValues),
  name: z.string().trim().min(1, "Informe o favorito."),
  detail: z.string().trim().optional(),
});
export async function addFavorite(_prev: TemplateState, formData: FormData): Promise<TemplateState> {
  const user = await requireConfig();
  const parsed = favSchema.safeParse({
    kind: formData.get("kind"),
    name: formData.get("name"),
    detail: formData.get("detail") || undefined,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  await db.insert(clinicalFavorites).values({
    companyId: user.companyId,
    kind: parsed.data.kind,
    name: parsed.data.name,
    detail: parsed.data.detail || null,
  });
  revalidateTemplates();
  return { ok: true };
}

export async function removeFavorite(formData: FormData): Promise<void> {
  const user = await requireConfig();
  const id = String(formData.get("id") ?? "");
  await db.delete(clinicalFavorites).where(and(eq(clinicalFavorites.id, id), eq(clinicalFavorites.companyId, user.companyId)));
  revalidateTemplates();
}
