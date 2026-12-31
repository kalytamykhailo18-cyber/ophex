"use server";

import { and, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { clinics, pipelines, pipelineStages } from "@/db/schema";
import { requireUser, assertCap } from "@/lib/guard";
import { checkFeature } from "@/lib/entitlements";
import { logAudit } from "@/lib/audit";
import { isHexColor, isLogoUrl, TIMEZONES, LANGUAGES, validateDay, WEEKDAYS } from "@/lib/clinic-profile";
import { okResult, errResult, type FormResult } from "@/lib/form-result";
import type { BusinessHours, DayHours } from "@/db/schema";
import type { CurrentUser } from "@/lib/auth";

const base = "/configuracoes/clinica";

// Carrega a clínica no escopo do usuário (mesma empresa; se preso a uma clínica,
// só a dele). Devolve null quando fora de alcance.
async function loadClinic(user: CurrentUser, clinicId: string) {
  if (user.clinicId && user.clinicId !== clinicId) return null;
  const [c] = await db.select().from(clinics).where(and(eq(clinics.id, clinicId), eq(clinics.companyId, user.companyId))).limit(1);
  return c ?? null;
}

// Cria uma nova unidade (clínica) na MESMA empresa (§11 "Múltiplas unidades",
// recurso de plano multi_clinic). O modelo de dados já escopa tudo por clinicId +
// tenantFilter(company, clinic), então uma 2ª unidade é só um insert company-scoped;
// o que faltava era o caminho de CRIAÇÃO (antes só a 1ª unidade nascia no signup).
// Gating gracioso via checkFeature (não lança, devolve FormResult) p/ o ToastForm
// mostrar o aviso de upgrade sem estourar. Só quem é de escopo-empresa (sem clinicId
// preso) cria unidade — um usuário amarrado a uma clínica não gerencia a estrutura.
export async function createClinic(_prev: FormResult, formData: FormData): Promise<FormResult> {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  if (user.clinicId) return errResult("Apenas um administrador da conta (sem vínculo a uma única unidade) pode criar novas unidades.");
  const feat = await checkFeature(user.companyId, "multi_clinic");
  if (!feat.ok) return errResult(feat.message ?? "Seu plano não inclui múltiplas unidades.");
  const name = String(formData.get("name") ?? "").trim().slice(0, 160);
  if (!name) return errResult("Informe o nome da nova unidade.");

  const [created] = await db
    .insert(clinics)
    .values({ companyId: user.companyId, name })
    .returning({ id: clinics.id });

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "clinic.created", targetType: "clinic", targetId: created.id, targetLabel: name, detail: `Criou a unidade "${name}".` },
  );

  revalidatePath(base);
  return okResult(`Unidade "${name}" criada. Configure seus dados abaixo.`);
}

export async function updateClinicProfile(_prev: FormResult, formData: FormData): Promise<FormResult> {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  const clinicId = String(formData.get("clinicId") ?? "");
  const c = await loadClinic(user, clinicId);
  if (!c) return errResult("Clínica fora do seu acesso.");

  const name = String(formData.get("name") ?? "").trim().slice(0, 160);
  const brandColor = String(formData.get("brandColor") ?? "").trim();
  const logoUrl = String(formData.get("logoUrl") ?? "").trim();
  const addressText = String(formData.get("addressText") ?? "").trim().slice(0, 300);
  const phone = String(formData.get("phone") ?? "").trim().slice(0, 40);
  const email = String(formData.get("email") ?? "").trim().slice(0, 160);
  const website = String(formData.get("website") ?? "").trim().slice(0, 200);
  const timezone = String(formData.get("timezone") ?? "");
  const language = String(formData.get("language") ?? "");

  if (!name) return errResult("Informe o nome da clínica.");
  if (brandColor && !isHexColor(brandColor)) return errResult("A cor da marca precisa ser um hexadecimal, por exemplo #22385D.");
  if (logoUrl && !isLogoUrl(logoUrl)) return errResult("O logotipo precisa ser uma URL de imagem (png, jpg, svg ou webp).");
  if (!TIMEZONES.some((t) => t.value === timezone)) return errResult("Selecione um fuso horário válido.");
  if (!LANGUAGES.some((l) => l.value === language)) return errResult("Selecione um idioma válido.");

  const tzChanged = timezone !== c.timezone;
  await db
    .update(clinics)
    .set({ name, brandColor: brandColor || null, logoUrl: logoUrl || null, addressText: addressText || null, phone: phone || null, email: email || null, website: website || null, timezone, language })
    .where(eq(clinics.id, clinicId));
  await logAudit(user, {
    action: "clinic.profile.update",
    targetType: "clinic",
    targetId: clinicId,
    targetLabel: name,
    detail: `Atualizou o perfil da clínica "${name}"${tzChanged ? `; fuso alterado para ${timezone} (afeta como horários aparecem e quando os lembretes disparam)` : ""}.`,
  });
  revalidatePath(base);
  return okResult("Perfil da clínica salvo.");
}

export async function saveBusinessHours(_prev: FormResult, formData: FormData): Promise<FormResult> {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  const clinicId = String(formData.get("clinicId") ?? "");
  const c = await loadClinic(user, clinicId);
  if (!c) return errResult("Clínica fora do seu acesso.");

  const hours: BusinessHours = {};
  for (const d of WEEKDAYS) {
    const closed = String(formData.get(`d${d.key}_closed`) ?? "") === "on";
    const open = String(formData.get(`d${d.key}_open`) ?? "08:00");
    const close = String(formData.get(`d${d.key}_close`) ?? "18:00");
    const bs = String(formData.get(`d${d.key}_breakStart`) ?? "").trim();
    const be = String(formData.get(`d${d.key}_breakEnd`) ?? "").trim();
    const day: DayHours = { closed, open, close };
    if (bs || be) { day.breakStart = bs; day.breakEnd = be; }
    // Bloqueia config inválida com o motivo REAL (formato inválido / abertura após
    // fechamento / ordem do intervalo / intervalo fora do expediente). Antes a
    // mensagem era fixa, então um erro de formato ou de ordem do intervalo era
    // rotulado como "abertura antes do fechamento" — enganoso.
    const reason = validateDay(day);
    if (reason) return errResult(`Há um horário inválido em ${d.label}: ${reason}.`);
    hours[d.key] = day;
  }

  await db.update(clinics).set({ businessHours: hours }).where(eq(clinics.id, clinicId));
  await logAudit(user, { action: "clinic.hours.update", targetType: "clinic", targetId: clinicId, targetLabel: c.name, detail: `Atualizou o horário de funcionamento da clínica "${c.name}".` });
  revalidatePath(base);
  return okResult("Horário de funcionamento salvo.");
}

// Gera um slug estável e legível para a página pública a partir do nome da
// clínica, com um sufixo curto aleatório para garantir unicidade.
function makeSlug(name: string): string {
  const stem = name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "clinica";
  return `${stem}-${Math.random().toString(36).slice(2, 8)}`;
}

export async function togglePublicPage(_prev: FormResult, formData: FormData): Promise<FormResult> {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  const clinicId = String(formData.get("clinicId") ?? "");
  const field = String(formData.get("field") ?? "");
  const c = await loadClinic(user, clinicId);
  if (!c) return errResult("Clínica fora do seu acesso.");
  if (field !== "booking" && field !== "payment" && field !== "autoconfirm" && field !== "lead") return errResult("Opção inválida.");

  // Cada toggle é um read-then-write (lê c.<campo>, inverte). Sem condicionar o
  // UPDATE ao valor OBSERVADO, dois cliques rápidos (ou duas abas) liam o mesmo
  // estado, ambos invertiam e ambos auditavam — "Ativou/Desativou" em duplicata; e
  // no booking cada um gerava um publicSlug aleatório (dois slugs, o 2o vence). Gated
  // em eq(campo, valor lido) + RETURNING: só o 1o a de fato virar o estado audita e
  // grava o slug; o 2o casa 0 linhas e vira no-op (mesmo padrão dos toggles gated).
  let message: string;
  if (field === "booking") {
    const next = !c.publicBooking;
    // Ao ativar pela primeira vez, garante um slug público estável.
    const slug = next && !c.publicSlug ? makeSlug(c.name) : c.publicSlug;
    const done = await db.update(clinics).set({ publicBooking: next, publicSlug: slug }).where(and(eq(clinics.id, clinicId), eq(clinics.publicBooking, c.publicBooking))).returning({ id: clinics.id });
    if (done[0]) await logAudit(user, { action: "clinic.public.toggle", targetType: "clinic", targetId: clinicId, targetLabel: c.name, detail: `${next ? "Ativou" : "Desativou"} o agendamento online (página pública) da clínica "${c.name}".` });
    message = next ? "Agendamento online ativado." : "Agendamento online desativado.";
  } else if (field === "lead") {
    const next = !c.publicLeadForm;
    // Ao ativar pela primeira vez, garante o mesmo slug público estável das demais
    // páginas (a captação pode ser ligada mesmo com o agendamento desligado).
    const slug = next && !c.publicSlug ? makeSlug(c.name) : c.publicSlug;
    const done = await db.update(clinics).set({ publicLeadForm: next, publicSlug: slug }).where(and(eq(clinics.id, clinicId), eq(clinics.publicLeadForm, c.publicLeadForm))).returning({ id: clinics.id });
    if (done[0]) await logAudit(user, { action: "clinic.public.toggle", targetType: "clinic", targetId: clinicId, targetLabel: c.name, detail: `${next ? "Ativou" : "Desativou"} a página pública de captação de leads da clínica "${c.name}".` });
    message = next ? "Página de captação ativada." : "Página de captação desativada.";
  } else if (field === "autoconfirm") {
    const next = !c.onlineAutoConfirm;
    const done = await db.update(clinics).set({ onlineAutoConfirm: next }).where(and(eq(clinics.id, clinicId), eq(clinics.onlineAutoConfirm, c.onlineAutoConfirm))).returning({ id: clinics.id });
    if (done[0]) await logAudit(user, { action: "clinic.public.autoconfirm", targetType: "clinic", targetId: clinicId, targetLabel: c.name, detail: `Agendamento online passou a ${next ? "confirmar automaticamente" : "exigir confirmação do balcão"} na clínica "${c.name}".` });
    message = next ? "Marcações online passam a confirmar automaticamente." : "Marcações online passam a aguardar confirmação do balcão.";
  } else {
    const next = !c.publicPayment;
    const done = await db.update(clinics).set({ publicPayment: next }).where(and(eq(clinics.id, clinicId), eq(clinics.publicPayment, c.publicPayment))).returning({ id: clinics.id });
    if (done[0]) await logAudit(user, { action: "clinic.public.toggle", targetType: "clinic", targetId: clinicId, targetLabel: c.name, detail: `${next ? "Ativou" : "Desativou"} a página pública de pagamento da clínica "${c.name}".` });
    message = next ? "Página de pagamento ativada." : "Página de pagamento desativada.";
  }
  revalidatePath(base);
  return okResult(message);
}

// Destino da captação de leads (spec 2 "chosen pipeline and stage"): define em qual
// funil + etapa o contato novo cai. Vazio = volta ao padrão (funil padrão + 1a
// etapa). Valida que o funil e a etapa pertencem à empresa e estão ativos — nunca
// grava um destino órfão. settings.view (mesmo cap das demais páginas públicas).
export async function setLeadTarget(_prev: FormResult, formData: FormData): Promise<FormResult> {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  const clinicId = String(formData.get("clinicId") ?? "");
  const c = await loadClinic(user, clinicId);
  if (!c) return errResult("Clínica fora do seu acesso.");
  const pipelineRaw = String(formData.get("pipelineId") ?? "").trim();
  const stageRaw = String(formData.get("stageKey") ?? "").trim();

  if (!pipelineRaw) {
    await db
      .update(clinics)
      .set({ publicLeadPipelineId: null, publicLeadStageKey: null })
      .where(and(eq(clinics.id, clinicId), eq(clinics.companyId, user.companyId)));
    await logAudit(user, { action: "clinic.public.leadtarget", targetType: "clinic", targetId: clinicId, targetLabel: c.name, detail: `Captação de leads voltou a usar o funil padrão na clínica "${c.name}".` });
    revalidatePath(base);
    return okResult("Captação volta a usar o funil padrão.");
  }

  const [pipe] = await db
    .select({ id: pipelines.id, name: pipelines.name })
    .from(pipelines)
    .where(and(eq(pipelines.id, pipelineRaw), eq(pipelines.companyId, user.companyId), isNull(pipelines.archivedAt)))
    .limit(1);
  if (!pipe) return errResult("Escolha um funil válido.");
  if (!stageRaw) return errResult("Escolha a etapa de entrada do funil.");
  const [stage] = await db
    .select({ key: pipelineStages.key, label: pipelineStages.label })
    .from(pipelineStages)
    .where(and(eq(pipelineStages.companyId, user.companyId), eq(pipelineStages.pipelineId, pipelineRaw), eq(pipelineStages.key, stageRaw), isNull(pipelineStages.archivedAt)))
    .limit(1);
  if (!stage) return errResult("Essa etapa não existe nesse funil.");

  await db
    .update(clinics)
    .set({ publicLeadPipelineId: pipelineRaw, publicLeadStageKey: stageRaw })
    .where(and(eq(clinics.id, clinicId), eq(clinics.companyId, user.companyId)));
  await logAudit(user, { action: "clinic.public.leadtarget", targetType: "clinic", targetId: clinicId, targetLabel: c.name, detail: `Definiu o destino da captação de leads: funil "${pipe.name}", etapa "${stage.label}" na clínica "${c.name}".` });
  revalidatePath(base);
  return okResult(`Novos leads caem no funil "${pipe.name}", etapa "${stage.label}".`);
}
