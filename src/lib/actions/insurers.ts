"use server";

import { and, eq, ne, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { insurers, insurancePlans, patients } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";

const CFG = "/configuracoes/convenios";
const MANAGEMENT = new Set(["owner", "admin", "manager"]);

async function gate() {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  if (!MANAGEMENT.has(user.role)) redirect("/sem-permissao");
  return user;
}

export async function createInsurer(formData: FormData): Promise<void> {
  const user = await gate();
  const name = String(formData.get("name") ?? "").trim();
  const ansCode = String(formData.get("ansCode") ?? "").trim() || null;
  if (!name) return redirect(`${CFG}?err=nome`);
  try {
    await db.insert(insurers).values({ companyId: user.companyId, name, ansCode });
  } catch {
    return redirect(`${CFG}?err=duplicado`);
  }
  await logAudit(user, { action: "insurer.create", targetType: "insurer", targetLabel: name, detail: `Cadastrou a operadora ${name}${ansCode ? ` (ANS ${ansCode})` : ""}.` });
  revalidatePath(CFG);
  redirect(`${CFG}?ok=operadora`);
}

export async function setInsurerActive(formData: FormData): Promise<void> {
  const user = await gate();
  const id = String(formData.get("id") ?? "");
  const active = String(formData.get("active") ?? "") === "true";
  if (!id) return;
  // Audita só numa transição real (ne(active)): antes o audit disparava em todo
  // clique, inclusive id de outra empresa (0 linhas) ou re-clique no estado atual,
  // gravando "Reativou/Arquivou a operadora" sem nada mudar.
  const changed = await db
    .update(insurers)
    .set({ active })
    .where(and(eq(insurers.id, id), eq(insurers.companyId, user.companyId), ne(insurers.active, active)))
    .returning({ id: insurers.id });
  if (changed[0]) {
    await logAudit(user, { action: "insurer.toggle", targetType: "insurer", targetId: changed[0].id, detail: active ? "Reativou a operadora." : "Arquivou a operadora." });
  }
  revalidatePath(CFG);
  redirect(CFG);
}

export async function createPlan(formData: FormData): Promise<void> {
  const user = await gate();
  const insurerId = String(formData.get("insurerId") ?? "");
  const name = String(formData.get("name") ?? "").trim();
  const code = String(formData.get("code") ?? "").trim() || null;
  if (!insurerId || !name) return redirect(`${CFG}?err=plano`);
  // operadora precisa ser da empresa
  const owns = await db.select({ id: insurers.id }).from(insurers).where(and(eq(insurers.id, insurerId), eq(insurers.companyId, user.companyId))).limit(1);
  if (!owns[0]) return redirect(`${CFG}?err=plano`);
  // Dedup do plano (a tabela insurancePlans NÃO tem índice único, ao contrário de
  // insurers): sem este check, cadastrar o mesmo plano duas vezes na mesma operadora
  // gravava duplicatas silenciosas que depois apareciam repetidas no seletor de
  // convênio do paciente. Case-insensitive por nome, no escopo da operadora/empresa.
  // (Pré-check em vez de constraint: ação de config de baixa concorrência; evita uma
  // migração DDL na base viva. Espelha o err=duplicado gracioso de createInsurer.)
  const dup = await db
    .select({ id: insurancePlans.id })
    .from(insurancePlans)
    .where(and(
      eq(insurancePlans.companyId, user.companyId),
      eq(insurancePlans.insurerId, insurerId),
      sql`lower(${insurancePlans.name}) = ${name.toLowerCase()}`,
    ))
    .limit(1);
  if (dup[0]) return redirect(`${CFG}?err=planodup`);
  await db.insert(insurancePlans).values({ companyId: user.companyId, insurerId, name, code });
  await logAudit(user, { action: "insurance_plan.create", targetType: "insurance_plan", targetLabel: name, detail: `Cadastrou o plano ${name}.` });
  revalidatePath(CFG);
  redirect(`${CFG}?ok=plano`);
}

export async function setPlanActive(formData: FormData): Promise<void> {
  const user = await gate();
  const id = String(formData.get("id") ?? "");
  const active = String(formData.get("active") ?? "") === "true";
  if (!id) return;
  // Arquivar/reativar um plano é ação administrativa, mas esta era a única do
  // módulo SEM trilha de auditoria (createInsurer/createPlan/setInsurerActive todas
  // auditam). Passa a auditar, gated numa transição real de estado, com o nome do
  // plano via RETURNING (sem evento falso em id de outra empresa ou re-clique).
  const changed = await db
    .update(insurancePlans)
    .set({ active })
    .where(and(eq(insurancePlans.id, id), eq(insurancePlans.companyId, user.companyId), ne(insurancePlans.active, active)))
    .returning({ id: insurancePlans.id, name: insurancePlans.name });
  if (changed[0]) {
    await logAudit(user, { action: "insurance_plan.toggle", targetType: "insurance_plan", targetId: changed[0].id, targetLabel: changed[0].name, detail: active ? `Reativou o plano ${changed[0].name}.` : `Arquivou o plano ${changed[0].name}.` });
  }
  revalidatePath(CFG);
  redirect(CFG);
}

// Dados do convênio do paciente (frente de caixa): editável por quem vê o contato.
export async function setPatientInsurance(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "patients.view");
  const patientId = String(formData.get("patientId") ?? "");
  if (!patientId) return;
  const payerType = String(formData.get("payerType") ?? "private") === "insurance" ? "insurance" : "private";

  // valida escopo do paciente
  const pat = await db
    .select({ id: patients.id, lgpdStatus: patients.lgpdStatus })
    .from(patients)
    .where(and(eq(patients.id, patientId), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  if (!pat[0]) return;
  // Contato anonimizado (LGPD) não aceita nova atividade: gravar carteirinha/titular/
  // nome da operadora aqui reintroduziria exatamente o PII que a anonimização apagou
  // (anonymizePatient zera insuranceName/insuranceCardNumber/insuranceHolderName). As
  // ações clínicas já barram atividade em anonimizado; este formulário de convênio era
  // o único caminho de escrita de dado pessoal do paciente sem o guard. Recusa visível
  // por POST direto (a UI pode ocultar o form, mas a server action é alcançável).
  if (pat[0].lgpdStatus === "anonymized") return redirect(`/pacientes/${patientId}?insErr=anon`);

  if (payerType === "private") {
    // Zera TAMBÉM insuranceName (nome da operadora): a via canônica updatePatient
    // (patients.ts) o anula quando o pagador vira particular, mas aqui ele ficava
    // preso. Um paciente particular com insuranceName preso reaparece no campo de
    // convênio do formulário de edição (defaultValue) e, pior, sai como "convenio"
    // na exportação LGPD (lgpd-server), representando errado o dado pessoal de quem
    // já não é de convênio. Os campos gated por payer==="insurance" na UI não o
    // mostram, mas a exportação e o form não são gated.
    await db
      .update(patients)
      .set({ payerType: "private", insurerId: null, insurancePlanId: null, insuranceName: null, insuranceCardNumber: null, insuranceCardValidThru: null, insuranceHolderName: null })
      .where(eq(patients.id, patientId));
  } else {
    const insurerId = String(formData.get("insurerId") ?? "") || null;
    const insurancePlanId = String(formData.get("insurancePlanId") ?? "") || null;
    // valida que operadora/plano são da empresa. Um plano escolhido define a
    // operadora (deriva insurerId do plano), então não há como ficar inconsistente.
    let validInsurer: string | null = null;
    let validPlan: string | null = null;
    let insurerName: string | null = null;
    if (insurancePlanId) {
      const r = await db
        .select({ id: insurancePlans.id, insurerId: insurancePlans.insurerId, insurerName: insurers.name })
        .from(insurancePlans)
        .innerJoin(insurers, eq(insurancePlans.insurerId, insurers.id))
        .where(and(eq(insurancePlans.id, insurancePlanId), eq(insurancePlans.companyId, user.companyId)))
        .limit(1);
      if (r[0]) { validPlan = r[0].id; validInsurer = r[0].insurerId; insurerName = r[0].insurerName; }
    }
    if (!validInsurer && insurerId) {
      const r = await db.select({ id: insurers.id, name: insurers.name }).from(insurers).where(and(eq(insurers.id, insurerId), eq(insurers.companyId, user.companyId))).limit(1);
      if (r[0]) { validInsurer = r[0].id; insurerName = r[0].name; }
    }
    // Convênio SEM operadora resolvida é um estado inconsistente: o paciente ficaria
    // marcado como "insurance" com insurerId/plano/nome nulos, e isso alimenta o
    // preço de convênio (priceForPayer) e o TISS sem ter uma operadora para faturar.
    // É alcançável direto pela tela (escolher "Convênio" + "Sem plano específico",
    // já que o formulário só tem seletor de plano, não de operadora avulsa). Recusa
    // com erro visível em vez de gravar o registro quebrado.
    if (!validInsurer) {
      return redirect(`/pacientes/${patientId}?insErr=operadora`);
    }
    await db
      .update(patients)
      .set({
        payerType: "insurance",
        insurerId: validInsurer,
        insurancePlanId: validPlan,
        insuranceName: insurerName,
        insuranceCardNumber: String(formData.get("cardNumber") ?? "").trim() || null,
        insuranceCardValidThru: String(formData.get("cardValidThru") ?? "").trim() || null,
        insuranceHolderName: String(formData.get("holderName") ?? "").trim() || null,
      })
      .where(eq(patients.id, patientId));
  }
  await logAudit(user, { action: "patient.insurance_update", targetType: "patient", targetId: patientId, detail: `Atualizou os dados de convênio do paciente (${payerType}).` });
  revalidatePath(`/pacientes/${patientId}`);
  redirect(`/pacientes/${patientId}?insOk=1`);
}
