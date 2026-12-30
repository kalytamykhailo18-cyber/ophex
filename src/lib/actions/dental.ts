"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { dentalEntries, patients } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { isValidTooth, conditionLabel, CONDITION_ORDER, type ToothCondition } from "@/lib/dental";

// Autoria do odontograma é do profissional (como o resto do prontuário: só médico/
// dentista escreve). Visualização mais ampla é tratada na página.
export async function addDentalEntry(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "patients.view");
  const patientId = String(formData.get("patientId") ?? "");
  if (!patientId) return;
  if (user.role !== "doctor") redirect(`/pacientes/${patientId}/prontuario/odontograma?err=perfil`);

  const pat = await db
    .select({ id: patients.id, clinicId: patients.clinicId, lgpd: patients.lgpdStatus })
    .from(patients)
    .where(and(eq(patients.id, patientId), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  if (!pat[0]) return;
  // Titular anonimizado (LGPD §12): o prontuário é preservado por retenção legal
  // apenas para LEITURA; gravar um NOVO lançamento clínico ressuscitaria atividade
  // numa ficha legalmente apagada. Recusa de forma visível (a página mostra o aviso
  // e já esconde o formulário; isto é a rede de segurança para POST direto/corrida).
  if (pat[0].lgpd === "anonymized") return redirect(`/pacientes/${patientId}/prontuario/odontograma?err=anonimizado`);

  const tooth = String(formData.get("tooth") ?? "").trim();
  const condition = String(formData.get("condition") ?? "") as ToothCondition;
  if (!isValidTooth(tooth)) return redirect(`/pacientes/${patientId}/prontuario/odontograma?err=dente`);
  if (!CONDITION_ORDER.includes(condition)) return redirect(`/pacientes/${patientId}/prontuario/odontograma?err=condicao`);
  const surface = String(formData.get("surface") ?? "").trim().toUpperCase().slice(0, 12) || null;
  const note = String(formData.get("note") ?? "").trim().slice(0, 500) || null;

  await db.insert(dentalEntries).values({
    companyId: user.companyId,
    clinicId: pat[0].clinicId,
    patientId,
    tooth,
    condition,
    surface,
    note,
    performedBy: user.id,
    performedByName: user.name,
  });

  await logAudit(user, {
    action: "dental_entry.create",
    targetType: "patient",
    targetId: patientId,
    detail: `Odontograma: dente ${tooth} marcado como ${conditionLabel[condition]}${surface ? ` (${surface})` : ""}.`,
  });
  revalidatePath(`/pacientes/${patientId}/prontuario/odontograma`);
  revalidatePath(`/pacientes/${patientId}/prontuario`);
  redirect(`/pacientes/${patientId}/prontuario/odontograma?ok=1&tooth=${tooth}`);
}

// Remove um lançamento errado do odontograma (dente/condição marcado por engano).
// A evolução longitudinal se corrige ADICIONANDO um lançamento novo (ex.: "cárie"
// depois "restaurado"); isto é só para o erro de digitação — paridade com o resto
// do prontuário, que sempre oferece um caminho de correção auditado (cancelar
// documento/receita/material). Autoria clínica: só o profissional (como escrever).
// Revalidate-only (sem redirect): é chamada pelo ConfirmSubmitButton, que atualiza
// a página no lugar. Reivindica a remoção com DELETE ... RETURNING ANTES de auditar
// (como removeProcedureMaterial): dois cliques simultâneos não geram dois registros
// de auditoria para uma linha que só existia uma vez.
export async function removeDentalEntry(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "patients.view");
  if (user.role !== "doctor") return;
  const patientId = String(formData.get("patientId") ?? "");
  const entryId = String(formData.get("entryId") ?? "");
  if (!patientId || !entryId) return;

  const deleted = await db
    .delete(dentalEntries)
    .where(and(eq(dentalEntries.id, entryId), eq(dentalEntries.patientId, patientId), tenantFilter(user, dentalEntries.companyId, dentalEntries.clinicId)))
    .returning({ id: dentalEntries.id, tooth: dentalEntries.tooth, condition: dentalEntries.condition, surface: dentalEntries.surface });
  if (!deleted[0]) return;

  const e = deleted[0];
  await logAudit(user, {
    action: "dental_entry.remove",
    targetType: "patient",
    targetId: patientId,
    detail: `Odontograma: removeu o lançamento do dente ${e.tooth} (${conditionLabel[e.condition as ToothCondition]}${e.surface ? ` · ${e.surface}` : ""}).`,
  });
  revalidatePath(`/pacientes/${patientId}/prontuario/odontograma`);
  revalidatePath(`/pacientes/${patientId}/prontuario`);
}
