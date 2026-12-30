"use server";

import { and, eq, inArray, isNull, isNotNull, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { appointments, customFields, patients } from "@/db/schema";
import type { CustomField } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { isFieldType, slugifyKey, validateValue, isCustomFieldEntity, DEFAULT_ENTITY } from "@/lib/custom-fields";
import { listFieldDefs, getFieldDef, fieldValueUsage } from "@/lib/custom-fields-server";
import { okResult, errResult, type FormResult } from "@/lib/form-result";
import type { CurrentUser } from "@/lib/auth";

const CFG = "/configuracoes/campos";

// Mantém o usuário na aba da entidade escolhida após cada ação.
function cfgFor(entity: string, suffix = ""): string {
  const base = entity && entity !== DEFAULT_ENTITY ? `${CFG}?entity=${encodeURIComponent(entity)}` : CFG;
  if (!suffix) return base;
  return base.includes("?") ? `${base}&${suffix}` : `${base}?${suffix}`;
}
function readEntity(formData: FormData): string {
  const e = String(formData.get("entity") ?? DEFAULT_ENTITY);
  return isCustomFieldEntity(e) ? e : DEFAULT_ENTITY;
}

function parseOptions(raw: string): string[] {
  return raw
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 50);
}

// O valor padrão precisa ser válido para o tipo do campo (um número para Número,
// uma data para Data, uma das opções para Lista). Sem isso, todo novo registro
// nasce pré-preenchido com um valor que falha na hora de salvar. Retorna a
// mensagem de erro, ou null quando o padrão está vazio ou é válido.
function defaultValueError(type: string, options: string[], label: string, raw: string | null): string | null {
  if (!raw) return null;
  const probe = validateValue(
    { type, options, required: false, label } as CustomField,
    raw,
  );
  return probe.ok ? null : `Valor padrão inválido: ${probe.error}`;
}

async function uniqueKey(user: CurrentUser, entity: string, label: string): Promise<string> {
  const basekey = slugifyKey(label);
  const existing = await listFieldDefs(user, { entity });
  const taken = new Set(existing.map((f) => f.key));
  if (!taken.has(basekey)) return basekey;
  let i = 2;
  while (taken.has(`${basekey}_${i}`)) i++;
  return `${basekey}_${i}`;
}

export async function createField(_prev: FormResult, formData: FormData): Promise<FormResult> {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  const entity = readEntity(formData);
  const label = String(formData.get("label") ?? "").trim().slice(0, 80);
  const type = String(formData.get("type") ?? "text");
  if (!label || !isFieldType(type)) return errResult("Informe um nome e um tipo válido para o campo.");
  const options = type === "select" ? parseOptions(String(formData.get("options") ?? "")) : [];
  if (type === "select" && options.length === 0) return errResult("Um campo do tipo Lista precisa de ao menos uma opção.");

  const defaultRaw = String(formData.get("defaultValue") ?? "").trim() || null;
  const defErr = defaultValueError(type, options, label, defaultRaw);
  if (defErr) return errResult(defErr);

  const key = await uniqueKey(user, entity, label);
  const [maxRow] = await db
    .select({ m: sql<number>`coalesce(max(${customFields.sortOrder}),0)::int` })
    .from(customFields)
    .where(and(eq(customFields.companyId, user.companyId), eq(customFields.entity, entity)));
  try {
    await db.insert(customFields).values({
      companyId: user.companyId,
      entity,
      key,
      label,
      type: type as "text" | "number" | "date" | "select" | "currency" | "phone",
      required: String(formData.get("required") ?? "") === "on",
      defaultValue: defaultRaw,
      options,
      helpText: String(formData.get("helpText") ?? "").trim().slice(0, 200) || null,
      showOnCard: String(formData.get("showOnCard") ?? "") === "on",
      showOn360: String(formData.get("showOn360") ?? "on") === "on",
      sortOrder: (maxRow?.m ?? 0) + 1,
    });
  } catch (e) {
    // uniqueKey calcula uma chave livre pela visão atual, mas dois cadastros
    // concorrentes do MESMO rótulo (duas abas/dois gestores) computam a MESMA basekey
    // e o índice único (companyId, entity, key) barra o 2o insert. Sem este catch o
    // 23505 subia como 500 cru para o usuário; agora vira um erro claro, igual ao
    // tratamento de createInsurer/createTeam/whatsapp. Só o 23505 (unique_violation)
    // vira mensagem; qualquer outro erro propaga.
    if (e && typeof e === "object" && (e as { code?: string }).code === "23505") {
      return errResult("Já existe um campo com esse nome nesta aba. Use outro nome.");
    }
    throw e;
  }
  await logAudit(user, { action: "custom_field.create", targetType: "custom_field", targetLabel: label, detail: `Criou o campo personalizado "${label}" (${type}) em ${entity}.` });
  revalidatePath(CFG);
  return okResult("Campo adicionado.");
}

export async function updateField(_prev: FormResult, formData: FormData): Promise<FormResult> {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  const id = String(formData.get("id") ?? "");
  const f = await getFieldDef(user, id);
  if (!f) return errResult("Campo não encontrado.");
  const label = String(formData.get("label") ?? "").trim().slice(0, 80);
  const type = String(formData.get("type") ?? f.type);
  if (!label || !isFieldType(type)) return errResult("Informe um nome e um tipo válido para o campo.");
  const options = type === "select" ? parseOptions(String(formData.get("options") ?? "")) : [];
  if (type === "select" && options.length === 0) return errResult("Um campo do tipo Lista precisa de ao menos uma opção.");

  const defaultRaw = String(formData.get("defaultValue") ?? "").trim() || null;
  const defErr = defaultValueError(type, options, label, defaultRaw);
  if (defErr) return errResult(defErr);

  // Protege dados já preenchidos. Mudar o tipo, ou remover/renomear uma opção de
  // Lista que registros ainda usam, apagaria esses valores em silêncio. Nesses
  // casos recusamos com uma contagem e uma saída segura (arquivar + recriar, ou
  // manter a opção), em vez de corromper o histórico.
  const typeChanged = type !== f.type;
  const removingSelectOptions = f.type === "select" && type === "select";
  if (typeChanged || removingSelectOptions) {
    const usage = await fieldValueUsage(user, f);
    if (typeChanged && usage.total > 0) {
      return errResult(
        `Este campo já tem valor em ${usage.total} ${usage.total === 1 ? "registro" : "registros"}. Para mudar o tipo sem perder esses dados, arquive este campo e crie um novo.`,
      );
    }
    if (removingSelectOptions) {
      const kept = new Set(options);
      const orphaned = [...usage.byValue.entries()]
        .filter(([opt]) => !kept.has(opt))
        .sort((a, b) => b[1] - a[1]);
      if (orphaned.length > 0) {
        const list = orphaned.slice(0, 4).map(([opt, n]) => `"${opt}" (${n})`).join(", ");
        const more = orphaned.length > 4 ? ` e mais ${orphaned.length - 4}` : "";
        return errResult(
          `Estas opções ainda estão em uso: ${list}${more}. Remover ou renomear apagaria esses valores. Mantenha a opção ou atualize os registros antes.`,
        );
      }
    }
  }

  await db
    .update(customFields)
    .set({
      label,
      type: type as "text" | "number" | "date" | "select" | "currency" | "phone",
      required: String(formData.get("required") ?? "") === "on",
      defaultValue: defaultRaw,
      options,
      helpText: String(formData.get("helpText") ?? "").trim().slice(0, 200) || null,
      showOnCard: String(formData.get("showOnCard") ?? "") === "on",
      showOn360: String(formData.get("showOn360") ?? "") === "on",
      updatedAt: new Date(),
    })
    .where(eq(customFields.id, id));
  await logAudit(user, { action: "custom_field.update", targetType: "custom_field", targetId: id, targetLabel: label, detail: `Editou o campo personalizado "${label}".` });
  revalidatePath(CFG);
  return okResult("Alterações salvas.");
}

export async function archiveField(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  const id = String(formData.get("id") ?? "");
  const f = await getFieldDef(user, id);
  if (!f) return;
  const archive = !f.archivedAt;
  // Flip condicionado ao estado observado (archivedAt null/not-null) + RETURNING: um
  // duplo-clique ou uma corrida arquivar/reativar fazia o UPDATE incondicional gravar
  // duas vezes e logar "Arquivou/Reativou o campo" em duplicata (e sobrescrever o
  // timestamp). Só o vencedor da transição real audita (mesmo padrão de setArchived
  // em patients.ts e dos toggles de insurers.ts).
  const flipped = await db
    .update(customFields)
    .set({ archivedAt: archive ? new Date() : null, updatedAt: new Date() })
    .where(and(eq(customFields.id, id), archive ? isNull(customFields.archivedAt) : isNotNull(customFields.archivedAt)))
    .returning({ id: customFields.id });
  if (flipped[0]) {
    await logAudit(user, { action: "custom_field.archive", targetType: "custom_field", targetId: id, targetLabel: f.label, detail: archive ? `Arquivou o campo "${f.label}" (os valores guardados são preservados).` : `Reativou o campo "${f.label}".` });
    revalidatePath(CFG);
  }
  redirect(cfgFor(f.entity));
}

// Reordena um campo entre os ativos da mesma entidade, trocando o sortOrder com o
// vizinho na direção pedida. Só mexe em campos ativos (arquivados ficam à parte).
export async function moveField(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  const id = String(formData.get("id") ?? "");
  const dir = String(formData.get("dir") ?? "");
  const f = await getFieldDef(user, id);
  if (!f || (dir !== "up" && dir !== "down")) return;
  const active = (await listFieldDefs(user, { activeOnly: true, entity: f.entity }));
  const idx = active.findIndex((x) => x.id === id);
  if (idx === -1) return redirect(cfgFor(f.entity));
  const swapIdx = dir === "up" ? idx - 1 : idx + 1;
  if (swapIdx < 0 || swapIdx >= active.length) return redirect(cfgFor(f.entity));
  const a = active[idx];
  const b = active[swapIdx];
  // A troca de sortOrder era feita em DOIS UPDATEs soltos sobre valores lidos FORA
  // de qualquer transação. Uma falha entre eles deixava os dois campos com o mesmo
  // sortOrder (ordem instável na tela), e dois reordenamentos simultâneos liam o
  // mesmo par de valores e se sobrescreviam (ordem corrompida). Troca agora os dois
  // sob a MESMA transação: trava AS DUAS linhas num único SELECT ... FOR UPDATE
  // (inArray garante uma ordem física estável de lock, sem deadlock) e relê o
  // sortOrder sob a trava antes de trocar. Mesma correção aplicada ao mover etapa do
  // funil (moveStage).
  await db.transaction(async (tx) => {
    const locked = await tx
      .select({ id: customFields.id, sortOrder: customFields.sortOrder })
      .from(customFields)
      .where(and(inArray(customFields.id, [a.id, b.id]), eq(customFields.companyId, user.companyId)))
      .for("update");
    const la = locked.find((x) => x.id === a.id);
    const lb = locked.find((x) => x.id === b.id);
    if (!la || !lb) return;
    // Releitura sob trava. Se empatarem (seed antigo), desempata pela posição atual.
    const tie = la.sortOrder === lb.sortOrder;
    const aOrder = tie ? idx : la.sortOrder;
    const bOrder = tie ? swapIdx : lb.sortOrder;
    await tx.update(customFields).set({ sortOrder: bOrder, updatedAt: new Date() }).where(eq(customFields.id, a.id));
    await tx.update(customFields).set({ sortOrder: aOrder, updatedAt: new Date() }).where(eq(customFields.id, b.id));
  });
  revalidatePath(CFG);
  redirect(cfgFor(f.entity));
}

// Grava os valores de campos personalizados de um contato (360). Mesma regra de
// edição dos dados cadastrais: médico em leitura; demais com patients.view.
export async function setPatientCustomValues(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "patients.view");
  const patientId = String(formData.get("patientId") ?? "");
  if (user.role === "doctor") return redirect(`/pacientes/${patientId}`);

  // Valida apenas os campos que o formulário do 360 realmente mostra (for360). Um
  // campo obrigatório escondido do 360 (showOn360=false) não tem onde ser
  // preenchido aqui; validá-lo tornaria o salvamento impossível, com erro sobre um
  // campo invisível. Os campos fora do 360 mantêm o valor já guardado (merge).
  // Valida ANTES da transação: redirect() lança (controle de fluxo do Next) e não
  // deve sair de dentro de db.transaction; a validação só depende das defs + do form.
  const defs = await listFieldDefs(user, { activeOnly: true, for360: true });
  const changes: Array<{ key: string; value: string | null }> = [];
  for (const def of defs) {
    const raw = String(formData.get(`cf_${def.key}`) ?? "");
    const res = validateValue(def, raw);
    if (!res.ok) return redirect(`/pacientes/${patientId}?cfErr=${encodeURIComponent(res.error)}`);
    changes.push({ key: def.key, value: res.value === "" ? null : res.value });
  }

  // Lê o registro sob trava (FOR UPDATE) e funde contra o customValues FRESCO,
  // dentro da transação. Dois motivos: (1) LGPD — anonymizePatient zera customValues
  // ({}) numa transação concorrente; sem a trava, esta ação leria o blob ANTES da
  // anonimização e regravaria (ressuscitaria) o PII dos campos personalizados que a
  // anonimização acabou de apagar. Sob a trava, se a anonimização venceu, relê
  // lgpdStatus='anonymized' e recusa; se esta venceu, a anonimização bloqueia,
  // assume e sobrescreve com {} (estado final sempre anonimizado). (2) Perda de
  // atualização geral — a fusão passa a usar o blob committed mais recente.
  let anonBlocked = false;
  let saved = false;
  await db.transaction(async (tx) => {
    const [owned] = await tx
      .select({ id: patients.id, lgpdStatus: patients.lgpdStatus, customValues: patients.customValues })
      .from(patients)
      .where(and(eq(patients.id, patientId), tenantFilter(user, patients.companyId, patients.clinicId)))
      .for("update");
    if (!owned) return;
    if (owned.lgpdStatus === "anonymized") {
      anonBlocked = true;
      return;
    }
    const next: Record<string, string> = { ...(owned.customValues ?? {}) };
    for (const c of changes) {
      if (c.value === null) delete next[c.key];
      else next[c.key] = c.value;
    }
    await tx.update(patients).set({ customValues: next }).where(eq(patients.id, patientId));
    saved = true;
  });
  if (anonBlocked) {
    return redirect(`/pacientes/${patientId}?cfErr=${encodeURIComponent("Contato anonimizado (LGPD): os campos personalizados não podem ser alterados.")}`);
  }
  if (!saved) return;
  await logAudit(user, { action: "patient.custom_values.update", targetType: "patient", targetId: patientId, detail: "Atualizou os campos personalizados do contato." });
  revalidatePath(`/pacientes/${patientId}`);
  redirect(`/pacientes/${patientId}?cfOk=1`);
}

// Grava os campos personalizados de um agendamento (entity='appointment'). Mesma
// permissão das demais edições da agenda (agenda.view).
export async function setAppointmentCustomValues(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "agenda.view");
  const appointmentId = String(formData.get("appointmentId") ?? "");
  const back = `/agenda/${appointmentId}`;

  // Valida ANTES da transação (redirect() lança — controle de fluxo do Next — e não
  // deve sair de dentro de db.transaction); a validação só depende das defs + do form.
  const defs = await listFieldDefs(user, { activeOnly: true, entity: "appointment" });
  const changes: Array<{ key: string; value: string | null }> = [];
  for (const def of defs) {
    const raw = String(formData.get(`cf_${def.key}`) ?? "");
    const res = validateValue(def, raw);
    if (!res.ok) return redirect(`${back}?cfErr=${encodeURIComponent(res.error)}`);
    changes.push({ key: def.key, value: res.value === "" ? null : res.value });
  }

  // Lê o registro sob trava (FOR UPDATE) e funde contra o customValues FRESCO dentro
  // da transação, como em setPatientCustomValues. Antes a fusão lia-fundia-gravava
  // FORA de transação: dois usuários editando os campos personalizados do MESMO
  // agendamento ao mesmo tempo perdiam atualização — o último write sobrescrevia o
  // blob inteiro, sumindo com o campo que o outro acabara de salvar. Sob a trava, a
  // fusão usa o blob committed mais recente.
  let saved = false;
  await db.transaction(async (tx) => {
    const [owned] = await tx
      .select({ id: appointments.id, customValues: appointments.customValues })
      .from(appointments)
      .where(and(eq(appointments.id, appointmentId), tenantFilter(user, appointments.companyId, appointments.clinicId)))
      .for("update");
    if (!owned) return;
    const next: Record<string, string> = { ...(owned.customValues ?? {}) };
    for (const c of changes) {
      if (c.value === null) delete next[c.key];
      else next[c.key] = c.value;
    }
    await tx.update(appointments).set({ customValues: next }).where(eq(appointments.id, appointmentId));
    saved = true;
  });
  if (!saved) return;
  await logAudit(user, { action: "appointment.custom_values.update", targetType: "appointment", targetId: appointmentId, detail: "Atualizou os campos personalizados do agendamento." });
  revalidatePath(back);
  redirect(`${back}?cfOk=1`);
}
