"use server";

import { and, eq, ne, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { sessionPackages, sessionPackageUses, patients, services } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { parseAmountCents } from "@/lib/format";
import { logAudit } from "@/lib/audit";

// Pacotes de sessões são operados pela frente de caixa e pela equipe clínica
// (patients.view: secretária e médico). A gestão tem o mesmo acesso.
async function gate(patientId: string) {
  const user = await requireUser();
  await assertCap(user, "patients.view");
  const pat = await db
    .select({ id: patients.id, clinicId: patients.clinicId, lgpdStatus: patients.lgpdStatus })
    .from(patients)
    .where(and(eq(patients.id, patientId), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  return { user, patient: pat[0] };
}

export async function createSessionPackage(formData: FormData): Promise<void> {
  const patientId = String(formData.get("patientId") ?? "");
  if (!patientId) return;
  const { user, patient } = await gate(patientId);
  if (!patient) return;
  // LGPD: contato anonimizado é congelado — nenhuma nova atividade financeira/
  // clínica (pacote pré-pago é as duas coisas). Mesma recusa de createAppointment/
  // createPayment. Reverter/cancelar pacotes existentes continua permitido (é redução).
  if (patient.lgpdStatus === "anonymized") return redirect(`/pacientes/${patientId}/pacotes?err=anon`);

  const serviceIdRaw = String(formData.get("serviceId") ?? "").trim();
  let serviceId: string | null = null;
  let serviceName: string | null = null;
  if (serviceIdRaw) {
    const sv = await db.select({ id: services.id, name: services.name }).from(services).where(and(eq(services.id, serviceIdRaw), eq(services.companyId, user.companyId))).limit(1);
    if (sv[0]) { serviceId = sv[0].id; serviceName = sv[0].name; }
  }
  const name = (String(formData.get("name") ?? "").trim() || serviceName || "");
  const total = Math.floor(Number(formData.get("totalSessions") ?? 0) || 0);
  if (!name) return redirect(`/pacientes/${patientId}/pacotes?err=nome`);
  if (total < 1) return redirect(`/pacientes/${patientId}/pacotes?err=total`);
  // Preço do pacote (pré-pago): em branco = sem preço registrado (null, legítimo —
  // ex.: cortesia/convênio). Quando informado, usa o parser robusto pt-BR
  // (parseAmountCents aceita vírgula OU ponto + separador de milhar); um valor
  // ilegível (texto) ou no formato brasileiro "150,00" caía em NaN e o `|| 0` o
  // tornava R$0 SILENCIOSO — um pacote pré-pago registrado como GRÁTIS sem o
  // operador perceber (§52/§23, mesma classe de INC 1704/1705). Texto/negativo
  // aborta com aviso claro, nada é criado.
  const priceRaw = String(formData.get("price") ?? "").trim();
  let priceCents: number | null = null;
  if (priceRaw) {
    priceCents = parseAmountCents(priceRaw);
    if (!Number.isFinite(priceCents) || priceCents < 0) return redirect(`/pacientes/${patientId}/pacotes?err=preco`);
  }
  const note = String(formData.get("note") ?? "").trim().slice(0, 500) || null;

  const ins = await db.insert(sessionPackages).values({
    companyId: user.companyId,
    clinicId: patient.clinicId,
    patientId,
    serviceId,
    name,
    totalSessions: total,
    priceCents,
    note,
    createdBy: user.id,
    createdByName: user.name,
  }).returning({ id: sessionPackages.id });

  await logAudit(user, { action: "session_package.create", targetType: "patient", targetId: patientId, detail: `Criou o pacote "${name}" (${total} sessões).` });
  revalidatePath(`/pacientes/${patientId}/pacotes`);
  redirect(`/pacientes/${patientId}/pacotes?ok=criado&pkg=${ins[0].id}`);
}

export async function consumeSession(formData: FormData): Promise<void> {
  const patientId = String(formData.get("patientId") ?? "");
  const packageId = String(formData.get("packageId") ?? "");
  if (!patientId || !packageId) return;
  const { user, patient } = await gate(patientId);
  if (!patient) return;
  // LGPD: contato anonimizado é congelado — não registra novas sessões (consumo
  // de pacote = atividade clínica + baixa de dinheiro pré-pago).
  if (patient.lgpdStatus === "anonymized") return redirect(`/pacientes/${patientId}/pacotes?err=anon`);

  const note = String(formData.get("note") ?? "").trim().slice(0, 300) || null;

  // Reserva uma sessão de forma ATÔMICA: o incremento é condicional (ainda ativo
  // e com saldo) na própria linha, então dois registros simultâneos no mesmo
  // pacote serializam no lock da linha e o segundo revê o saldo já atualizado —
  // nunca estoura o total de um pacote pré-pago (um check-then-act com leitura
  // velha deixava registrar a 11ª sessão de um pacote de 10). A reserva, a linha
  // de uso e o fechamento ficam na MESMA transação: sem isso, uma falha entre o
  // incremento e o INSERT deixava usedSessions adiantado sem o uso correspondente
  // (sessão pré-paga = dinheiro do cliente; o saldo perdia uma sessão sem
  // registro). O redirect/auditoria ficam FORA (um redirect lança e abortaria a
  // transação). Só grava o uso físico se a reserva pegou um slot.
  const r = await db.transaction(async (tx) => {
    const reserved = await tx
      .update(sessionPackages)
      .set({ usedSessions: sql`${sessionPackages.usedSessions} + 1` })
      .where(
        and(
          eq(sessionPackages.id, packageId),
          eq(sessionPackages.patientId, patientId),
          eq(sessionPackages.companyId, user.companyId),
          eq(sessionPackages.status, "active"),
          sql`${sessionPackages.usedSessions} < ${sessionPackages.totalSessions}`,
        ),
      )
      .returning({ used: sessionPackages.usedSessions, total: sessionPackages.totalSessions, name: sessionPackages.name });
    const row = reserved[0];
    if (!row) return null;
    await tx.insert(sessionPackageUses).values({
      companyId: user.companyId,
      packageId,
      note,
      performedBy: user.id,
      performedByName: user.name,
    });
    // Esgotou com esta sessão: fecha o pacote (derivado do saldo já reservado).
    if (row.used >= row.total) {
      await tx.update(sessionPackages).set({ status: "completed" }).where(and(eq(sessionPackages.id, packageId), eq(sessionPackages.companyId, user.companyId)));
    }
    return row;
  });
  if (!r) return redirect(`/pacientes/${patientId}/pacotes?err=esgotado`);

  await logAudit(user, { action: "session_package.use", targetType: "patient", targetId: patientId, detail: `Registrou 1 sessão do pacote "${r.name}" (${r.used}/${r.total}).` });
  revalidatePath(`/pacientes/${patientId}/pacotes`);
  redirect(`/pacientes/${patientId}/pacotes?ok=sessao`);
}

// Resultado discriminado: desfazer uma sessão devolve DINHEIRO (saldo pré-pago),
// então o botão nunca pode afirmar "saldo devolvido" quando nada mudou. Cada
// recusa silenciosa (fora do acesso, uso inexistente/corrida, duplo-clique)
// retorna um motivo que o cliente mostra, em vez de um sucesso falso.
export type RevertUseResult = { ok: true } | { ok: false; error: string };

export async function revertSessionUse(formData: FormData): Promise<RevertUseResult> {
  const patientId = String(formData.get("patientId") ?? "");
  const useId = String(formData.get("useId") ?? "");
  if (!patientId || !useId) return { ok: false, error: "Não foi possível identificar a sessão a desfazer." };
  const { user, patient } = await gate(patientId);
  if (!patient) return { ok: false, error: "Paciente fora do seu acesso." };

  // Desfazer uma sessão registrada por engano (sessão pré-paga = dinheiro do
  // cliente; antes não havia correção). Confirma que o uso pertence a um pacote
  // DESTE paciente/empresa, depois reverte de forma atômica: só quem de fato
  // apaga a linha do uso (DELETE ... RETURNING) devolve o saldo — dois cliques
  // simultâneos no mesmo uso não decrementam duas vezes. Reabre o pacote se ele
  // havia fechado por ter esgotado (o slot liberado volta a valer).
  const owned = await db
    .select({ packageId: sessionPackageUses.packageId })
    .from(sessionPackageUses)
    .innerJoin(sessionPackages, eq(sessionPackageUses.packageId, sessionPackages.id))
    .where(
      and(
        eq(sessionPackageUses.id, useId),
        eq(sessionPackageUses.companyId, user.companyId),
        eq(sessionPackages.patientId, patientId),
        eq(sessionPackages.companyId, user.companyId),
      ),
    )
    .limit(1);
  const o = owned[0];
  // Sem redirect: a ação roda numa transição do cliente (botão confirma + avisa
  // + atualiza no lugar, como o cancelamento de pacote). Em caso de corrida ou
  // uso inexistente, apenas revalida e volta sem alterar nada.
  if (!o) {
    revalidatePath(`/pacientes/${patientId}/pacotes`);
    return { ok: false, error: "Esta sessão não está mais disponível para desfazer. Atualizamos a tela." };
  }

  // DELETE do uso + devolução do saldo na MESMA transação: sem isso, uma falha
  // entre apagar a linha e decrementar deixava usedSessions adiantado em relação
  // aos usos reais (o paciente perdia a sessão que acabou de ser estornada). Só
  // quem de fato apaga a linha (DELETE ... RETURNING) devolve o saldo — dois
  // cliques simultâneos no mesmo uso não decrementam duas vezes.
  const reverted = await db.transaction(async (tx) => {
    const deleted = await tx
      .delete(sessionPackageUses)
      .where(and(eq(sessionPackageUses.id, useId), eq(sessionPackageUses.companyId, user.companyId)))
      .returning({ id: sessionPackageUses.id });
    if (!deleted[0]) return false;
    // Devolve o saldo e lê o estado RESULTANTE da própria linha (RETURNING), sob o
    // lock da linha. Decidir a reabertura pelo status ATUAL — não por uma leitura
    // feita fora da transação: uma sessão consumida em paralelo podia FECHAR o
    // pacote depois daquele read, e reabrir condicionado ao status velho deixava um
    // pacote "completed" com saldo livre (sessão paga presa, inconsumível).
    const upd = await tx
      .update(sessionPackages)
      .set({ usedSessions: sql`GREATEST(${sessionPackages.usedSessions} - 1, 0)` })
      .where(and(eq(sessionPackages.id, o.packageId), eq(sessionPackages.companyId, user.companyId)))
      .returning({ status: sessionPackages.status });
    // Reabre só se o pacote está fechado por ter esgotado: o slot liberado volta a
    // valer. Um pacote cancelado permanece cancelado.
    if (upd[0]?.status === "completed") {
      await tx
        .update(sessionPackages)
        .set({ status: "active" })
        .where(and(eq(sessionPackages.id, o.packageId), eq(sessionPackages.companyId, user.companyId), eq(sessionPackages.status, "completed")));
    }
    return true;
  });
  if (!reverted) {
    revalidatePath(`/pacientes/${patientId}/pacotes`);
    return { ok: false, error: "Esta sessão já tinha sido desfeita. Atualizamos a tela." };
  }

  await logAudit(user, { action: "session_package.revert_use", targetType: "patient", targetId: patientId, detail: "Desfez 1 sessão registrada de um pacote (devolveu o saldo)." });
  revalidatePath(`/pacientes/${patientId}/pacotes`);
  return { ok: true };
}

export async function cancelSessionPackage(formData: FormData): Promise<void> {
  const patientId = String(formData.get("patientId") ?? "");
  const packageId = String(formData.get("packageId") ?? "");
  if (!patientId || !packageId) return;
  const { user, patient } = await gate(patientId);
  if (!patient) return;
  // Cancelamento condicionado a um pacote AINDA não cancelado (ne status) + RETURNING:
  // só o primeiro cancelamento registra a auditoria. Antes o UPDATE era incondicional
  // e a auditoria disparava sempre — um duplo-clique (o botão confirma e atualiza no
  // lugar, sem redirect) gravava "Cancelou um pacote" duas vezes, e um pedido de
  // escopo errado (0 linhas) ainda auditava. Pacote pré-pago = dinheiro do cliente:
  // a trilha precisa refletir o cancelamento real, uma vez.
  const cancelled = await db
    .update(sessionPackages)
    .set({ status: "cancelled" })
    .where(and(eq(sessionPackages.id, packageId), eq(sessionPackages.patientId, patientId), eq(sessionPackages.companyId, user.companyId), ne(sessionPackages.status, "cancelled")))
    .returning({ id: sessionPackages.id });
  if (!cancelled[0]) {
    revalidatePath(`/pacientes/${patientId}/pacotes`);
    return;
  }
  await logAudit(user, { action: "session_package.cancel", targetType: "patient", targetId: patientId, detail: "Cancelou um pacote de sessões." });
  // Sem redirect: o botão cliente confirma, dá o aviso e atualiza a página no lugar.
  revalidatePath(`/pacientes/${patientId}/pacotes`);
}
