"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { and, eq, gt, inArray, like, ne } from "drizzle-orm";
import { db } from "@/db";
import { patients, waConversations, waMessages, retentionPolicies, tissGuides, campaignRecipients, aiConversations, aiConversationTurns, automationRuns, automationJobs, appointmentWaitlist, contactEvents, encounterAiDrafts, tasks, appointments, patientTags, payments, documents } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { logContactEvent } from "@/lib/contact-events";
import { canManageLgpd, retentionType, effectiveMonths, ANONYMIZE_CONFIRM_WORD, ANONYMIZED_NAME } from "@/lib/lgpd";

// Conteúdo das mensagens do inbox após a anonimização: o corpo da mensagem é
// texto livre e carrega dado pessoal (nome, documento, queixa de saúde) — some
// junto com o resto, não há obrigação legal de reter o teor da conversa.
const ANONYMIZED_MESSAGE = "[conteúdo removido na anonimização (LGPD)]";

// Guarda comum: direitos do titular e retenção são de dono/admin. Negar é
// auditado como tentativa sem permissão (spec 14.14: tudo auditado).
async function requireLgpd(action: string, label: string) {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  if (!canManageLgpd(user.role)) {
    await logAudit(
      { id: user.id, name: user.name, companyId: user.companyId },
      { action: "access.denied", targetType: "capability", targetLabel: label, detail: `Tentou ${action} sem permissão.` },
    );
    throw new Error("Acesso negado.");
  }
  return user;
}

// --- Retenção por tipo de dado ----------------------------------------------

export async function saveRetentionPolicy(formData: FormData): Promise<void> {
  const user = await requireLgpd("alterar a retenção", "lgpd.retention");
  const dataType = String(formData.get("dataType") ?? "");
  const t = retentionType(dataType);
  if (!t) redirect("/configuracoes/lgpd?err=tipo");

  const raw = Number(formData.get("months"));
  const months = effectiveMonths(t, Number.isFinite(raw) ? raw : t.defaultMonths);

  await db
    .insert(retentionPolicies)
    .values({ companyId: user.companyId, dataType: t.key, months })
    .onConflictDoUpdate({ target: [retentionPolicies.companyId, retentionPolicies.dataType], set: { months, updatedAt: new Date() } });

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "lgpd.retention", targetType: "retention", targetLabel: t.label, detail: `Definiu a retenção de "${t.label}" para ${months} mês(es).` },
  );

  revalidatePath("/configuracoes/lgpd");
  redirect("/configuracoes/lgpd?saved=retencao");
}

// --- Consentimento (do titular) ---------------------------------------------

export async function setConsentFromLgpd(formData: FormData): Promise<void> {
  const user = await requireLgpd("alterar o consentimento", "lgpd.consent");
  const id = String(formData.get("id") ?? "");
  const status = String(formData.get("status") ?? "");
  if (!id || (status !== "granted" && status !== "withdrawn")) redirect("/configuracoes/lgpd");
  // Finalidade (LGPD §5.1): registrada ao conceder; ao retirar, limpa.
  const purpose = String(formData.get("purpose") ?? "").trim().slice(0, 200) || null;

  const owned = await db
    .select({ name: patients.name, companyId: patients.companyId, clinicId: patients.clinicId, consentStatus: patients.consentStatus, consentPurpose: patients.consentPurpose, lgpdStatus: patients.lgpdStatus })
    .from(patients)
    .where(and(eq(patients.id, id), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  const p = owned[0];
  if (!p) redirect("/configuracoes/lgpd");
  // Titular anonimizado: consentimento fica PERMANENTEMENTE retirado (a anonimização
  // já zerou consentStatus=withdrawn — o titular exerceu o apagamento). Reconceder
  // reabriria o portão `consentStatus === "granted"` que libera todo envio ao paciente
  // — reengajamento de um contato apagado. Rede de segurança para POST direto, paridade
  // com a ficha (setConsent) e com setPatientStage/setContactOwner. Não aplica nada.
  if (p.lgpdStatus === "anonymized") redirect(`/configuracoes/lgpd?p=${id}&err=anon`);

  // Finalidade efetiva: ao retirar, zera. Guarda COMPOSTA de "sem mudança" (status E
  // finalidade iguais): re-submeter os MESMOS dados de consentimento não deve
  // re-carimbar consentAt POR CIMA da data REAL da decisão (a LGPD precisa saber
  // QUANDO a decisão foi tomada, não quando o formulário foi reenviado) nem gravar
  // evento/auditoria duplicados. Diferente da ficha (setConsent, só alterna status),
  // aqui a finalidade pode mudar com o status ainda "granted" — por isso a guarda
  // olha os dois, não só o status.
  const effectivePurpose = status === "granted" ? purpose : null;
  if (p.consentStatus === status && (p.consentPurpose ?? null) === effectivePurpose) {
    revalidatePath(`/pacientes/${id}`);
    revalidatePath("/configuracoes/lgpd");
    redirect(`/configuracoes/lgpd?p=${id}&saved=consent`);
  }

  const now = new Date();
  await db
    .update(patients)
    .set({
      consentStatus: status as "granted" | "withdrawn",
      consentPurpose: effectivePurpose,
      consentAt: now,
    })
    .where(and(eq(patients.id, id), tenantFilter(user, patients.companyId, patients.clinicId)));

  const purposeNote = status === "granted" && purpose ? ` Finalidade: ${purpose}.` : "";
  await logContactEvent({
    companyId: p.companyId,
    clinicId: p.clinicId,
    patientId: id,
    actor: { id: user.id, name: user.name },
    kind: "lifecycle",
    detail: (status === "granted" ? "Consentimento LGPD registrado." : "Consentimento LGPD retirado.") + purposeNote,
  });
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "lgpd.consent", targetType: "patient", targetId: id, targetLabel: p.name, detail: (status === "granted" ? `Registrou o consentimento de ${p.name}.` : `Retirou o consentimento de ${p.name}.`) + purposeNote },
  );

  revalidatePath(`/pacientes/${id}`);
  revalidatePath("/configuracoes/lgpd");
  redirect(`/configuracoes/lgpd?p=${id}&saved=consent`);
}

// --- Anonimização (exclusão com retenção) -----------------------------------

// Anonimiza um titular: remove os dados pessoais mas preserva o que a lei
// manda guardar (prontuário e financeiro). Exige a palavra de confirmação, é
// irreversível e auditada. Também retira o consentimento (interrompe o envio).
export async function anonymizePatient(formData: FormData): Promise<void> {
  const user = await requireLgpd("anonimizar um contato", "lgpd.anonymize");
  const id = String(formData.get("id") ?? "");
  const confirm = String(formData.get("confirm") ?? "").trim().toUpperCase();
  if (!id) redirect("/configuracoes/lgpd");
  if (confirm !== ANONYMIZE_CONFIRM_WORD) redirect(`/configuracoes/lgpd?p=${id}&err=confirm`);

  const owned = await db
    .select({ name: patients.name, companyId: patients.companyId, clinicId: patients.clinicId, lgpdStatus: patients.lgpdStatus })
    .from(patients)
    .where(and(eq(patients.id, id), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  const p = owned[0];
  if (!p) redirect("/configuracoes/lgpd");
  if (p.lgpdStatus === "anonymized") redirect(`/configuracoes/lgpd?p=${id}&err=jaanon`);

  // Reivindica a anonimização sob a trava da linha (UPDATE condicionado a
  // lgpdStatus != 'anonymized' + RETURNING): a palavra digitada não impede um duplo
  // envio do confirm, e a checagem p.lgpdStatus acima é uma leitura ANTES da
  // transação. Sem esta condição, duas chamadas concorrentes rodavam a transação
  // destrutiva duas vezes e gravavam DUAS entradas de auditoria LGPD para uma única
  // anonimização. A perdedora casa 0 linhas e aborta tudo (rollback), sem auditoria dupla.
  const ALREADY = "__already_anon__";
  try {
    await db.transaction(async (tx) => {
    const claimed = await tx
      .update(patients)
      .set({
        name: ANONYMIZED_NAME,
        phone: null,
        email: null,
        document: null,
        birthDate: null,
        notes: null,
        allergies: null,
        riskFlags: null,
        responsibleName: null,
        responsiblePhone: null,
        insuranceName: null,
        // Carteirinha e titular do convênio também são dados pessoais do titular
        // (a carteirinha é o mesmo tipo de dado que já limpamos em tissGuides.
        // beneficiaryCard); sem isto, anonimizar o contato deixava o número da
        // carteirinha e o nome do titular do plano no cadastro — apagamento incompleto.
        insuranceCardNumber: null,
        insuranceHolderName: null,
        source: null,
        customValues: {},
        consentStatus: "withdrawn",
        lgpdStatus: "anonymized",
        anonymizedAt: new Date(),
      })
      .where(and(eq(patients.id, id), tenantFilter(user, patients.companyId, patients.clinicId), ne(patients.lgpdStatus, "anonymized")))
      .returning({ id: patients.id });
    if (!claimed[0]) throw new Error(ALREADY); // outra chamada concorrente já anonimizou

    // Identificadores pessoais também saem das conversas do inbox. Em conversas
    // de e-mail/Instagram o identificador do contato fica em externalId (o e-mail
    // do remetente, ou o id do Instagram) — também é dado pessoal e precisa sair,
    // não só o telefone do WhatsApp. "" (em vez de null) segue o mesmo sentinel do
    // phone e cai fora do índice único parcial (predicado exclui ''), então duas
    // conversas anonimizadas não colidem.
    await tx
      .update(waConversations)
      .set({ contactName: ANONYMIZED_NAME, phone: "", externalId: "" })
      .where(and(eq(waConversations.patientId, id), eq(waConversations.companyId, p.companyId)));

    // ...e o TEOR das mensagens, não só o cabeçalho: o corpo de cada mensagem
    // (entrada e saída) costuma conter nome, documento e queixa do titular em
    // texto puro. Sem isto, anonimizar limpava o cabeçalho da conversa mas deixava
    // todo o dado pessoal nas mensagens — apagamento incompleto. Também zera o
    // nome/URL de anexos, que podem identificar o titular (ex.: "cpf_maria.pdf").
    await tx
      .update(waMessages)
      .set({ body: ANONYMIZED_MESSAGE, mediaUrl: null, fileName: null })
      .where(
        and(
          eq(waMessages.companyId, p.companyId),
          inArray(
            waMessages.conversationId,
            tx.select({ id: waConversations.id }).from(waConversations).where(eq(waConversations.patientId, id)),
          ),
        ),
      );

    // As guias TISS são retidas por obrigação fiscal, mas o nome e a carteirinha
    // do beneficiário (dados pessoais) saem do snapshot. Valor/numero permanecem.
    await tx
      .update(tissGuides)
      .set({ beneficiaryName: ANONYMIZED_NAME, beneficiaryCard: null })
      .where(and(eq(tissGuides.patientId, id), eq(tissGuides.companyId, p.companyId)));

    // A descrição da cobrança (payments.description) é texto livre digitado pelo
    // atendente ("Descreva a cobrança") ou passado pela assistente, e costuma trazer
    // o nome e o contexto clínico do titular ("Consulta de retorno — dor lombar,
    // Maria"). A exportação do titular (assembleSubjectData) JÁ revela essa descrição
    // como dado pessoal dele, então pela MESMA simetria export⟺anonimização que as
    // mensagens (waMessages.body) e o motivo da consulta (appointments.reason)
    // seguem, ela precisa sair no apagamento. Sem isto, a cobrança guardava o dado
    // pessoal em claro — apagamento incompleto. O REGISTRO financeiro (valor, estado,
    // datas, ids do provedor) é retido por obrigação fiscal, igual à guia TISS acima:
    // some só o teor pessoal, a linha fica. description é NOT NULL, então vira o
    // marcador anonimizado; statusReason/failureReason são códigos operacionais do
    // ciclo (não digitados pelo titular), que a exportação não revela, e permanecem.
    await tx
      .update(payments)
      .set({ description: ANONYMIZED_MESSAGE })
      .where(and(eq(payments.patientId, id), eq(payments.companyId, p.companyId)));

    // O NOME do arquivo dos documentos do titular (documents.fileName) é dado
    // pessoal: o usuário sobe o arquivo com o nome que quiser, que costuma embutir
    // o nome/CPF do titular ("cpf_maria.pdf") — exatamente a mesma classe de PII que
    // já limpamos em waMessages.fileName acima. A exportação (assembleSubjectData)
    // JÁ revela documents.fileName como dado pessoal do titular, então pela MESMA
    // simetria export⟺anonimização ele precisa sair no apagamento; sem isto, o nome
    // real sobrevivia no cadastro do documento. A note (texto livre da equipe sobre
    // o documento) é do mesmo tipo das demais notas que zeramos. A LINHA é mantida
    // (categoria/datas/tamanho/versão) como histórico clínico-administrativo retido,
    // junto do arquivo em si — some só o teor pessoal. fileName é NOT NULL, então vai
    // ao marcador anonimizado; note (nullable) vai a null.
    await tx
      .update(documents)
      .set({ fileName: "arquivo-anonimizado", note: null })
      .where(and(eq(documents.patientId, id), eq(documents.companyId, p.companyId)));

    // Destinatários de campanha guardam o telefone/e-mail usado no envio (snapshot
    // do identificador pessoal). O histórico de entrega permanece, mas o endereço
    // sai — mesmo tratamento do telefone no inbox acima.
    await tx
      .update(campaignRecipients)
      .set({ toAddress: null })
      .where(and(eq(campaignRecipients.patientId, id), eq(campaignRecipients.companyId, p.companyId)));

    // O painel de monitoramento de IA espelha o nome do contato das conversas
    // atendidas ao vivo; anonimiza junto (liga-se ao titular pela conversa do inbox).
    await tx
      .update(aiConversations)
      .set({ contactName: ANONYMIZED_NAME })
      .where(
        and(
          eq(aiConversations.companyId, p.companyId),
          inArray(
            aiConversations.waConversationId,
            tx.select({ id: waConversations.id }).from(waConversations).where(eq(waConversations.patientId, id)),
          ),
        ),
      );

    // ...e o TEOR dos turnos dessas conversas de IA, não só o nome no cabeçalho: o
    // monitor de IA guarda cada turno (role patient/agent) em texto puro, com as
    // mensagens cruas do titular (nome, documento, queixa) e a anotação de NLU
    // (entidades extraídas). Sem isto, anonimizar limpava o nome da conversa de IA
    // mas deixava todo o dado pessoal nos turnos — apagamento incompleto, igual ao
    // teor das mensagens do inbox (waMessages) acima.
    await tx
      .update(aiConversationTurns)
      .set({ text: ANONYMIZED_MESSAGE, annotation: null })
      .where(
        and(
          eq(aiConversationTurns.companyId, p.companyId),
          inArray(
            aiConversationTurns.conversationId,
            tx
              .select({ id: aiConversations.id })
              .from(aiConversations)
              .where(
                inArray(
                  aiConversations.waConversationId,
                  tx.select({ id: waConversations.id }).from(waConversations).where(eq(waConversations.patientId, id)),
                ),
              ),
          ),
        ),
      );

    // O histórico de automações (sequências) guarda o NOME do titular em
    // contactLabel (snapshot no momento da inscrição; contactId = patientId). O
    // run é retido como histórico operacional, mas o nome pessoal sai. summary
    // guarda o nome da AUTOMAÇÃO (não é PII do titular), então fica.
    await tx
      .update(automationRuns)
      .set({ contactLabel: ANONYMIZED_NAME })
      .where(and(eq(automationRuns.companyId, p.companyId), eq(automationRuns.contactId, id)));

    // Mensagens agendadas AINDA PENDENTES para as conversas do titular guardam o
    // TEXTO livre digitado pelo atendente em payload.body — que costuma trazer o
    // nome e o contexto clínico do titular ("Olá Maria, sobre sua dor lombar..."),
    // um snapshot de PII preso na fila de trabalhos. A anonimização (1) cancela
    // esses envios — não devem sair para um contato anonimizado e sem consentimento
    // — e (2) limpa o corpo do payload, senão o dado pessoal sobrevivia ao
    // apagamento. Lembrete/sequência guardam só ids (ruleId/runId), sem PII, e o
    // envio resolve os dados ao vivo (já zerados), então ficam fora deste escopo.
    await tx
      .update(automationJobs)
      .set({ status: "canceled", payload: {}, lastError: "Cancelada na anonimização (LGPD).", updatedAt: new Date() })
      .where(
        and(
          eq(automationJobs.companyId, p.companyId),
          eq(automationJobs.kind, "message.scheduled"),
          eq(automationJobs.status, "pending"),
          inArray(
            automationJobs.refId,
            tx.select({ id: waConversations.id }).from(waConversations).where(eq(waConversations.patientId, id)),
          ),
        ),
      );

    // A lista de espera guarda texto livre (preference/note) digitado pela equipe,
    // que costuma trazer o nome e o contexto clínico do titular ("Maria, manhãs,
    // depois da cirurgia do joelho") — mesmo tipo de PII em texto puro que já
    // limpamos no teor das mensagens/turnos e no payload dos envios agendados. Sem
    // isto, anonimizar deixava esse dado pessoal na fila de encaixe. Zera o texto
    // em TODAS as entradas do titular; e as que ainda estão "aguardando" são
    // encerradas (removed): um titular anonimizado, sem consentimento, não deve
    // seguir elegível para ser encaixado numa vaga — mesmo princípio do cancelamento
    // dos envios agendados pendentes acima.
    await tx
      .update(appointmentWaitlist)
      .set({ preference: null, note: null })
      .where(and(eq(appointmentWaitlist.patientId, id), eq(appointmentWaitlist.companyId, p.companyId)));
    await tx
      .update(appointmentWaitlist)
      .set({ status: "removed", resolvedAt: new Date() })
      .where(and(eq(appointmentWaitlist.patientId, id), eq(appointmentWaitlist.companyId, p.companyId), eq(appointmentWaitlist.status, "waiting")));

    // A linha do tempo do contato guarda as ANOTAÇÕES manuais (kind='note') em
    // texto livre digitado pela equipe (addContactNote) — mesmo tipo de PII em
    // texto puro que já limpamos no teor das mensagens, nos turnos de IA e na fila
    // de espera: costuma trazer nome, queixa e contexto do titular. Sem isto,
    // anonimizar deixava todo o histórico de anotações do CRM em claro. Zera só o
    // teor das anotações; os eventos estruturados (stage_change/lifecycle/
    // automation) são histórico operacional e permanecem.
    await tx
      .update(contactEvents)
      .set({ detail: ANONYMIZED_MESSAGE })
      .where(and(eq(contactEvents.patientId, id), eq(contactEvents.companyId, p.companyId), eq(contactEvents.kind, "note")));

    // O evento de MESCLAGEM (kind='lifecycle') embute o NOME do registro duplicado
    // mesclado neste contato — `Registro de "<nome>" mesclado neste contato.` (ver
    // mergePatients em patients.ts). Esse nome é dado pessoal do PRÓPRIO titular (um
    // duplicado é o mesmo titular em outra ficha, muitas vezes uma variante do nome),
    // e a exportação (assembleSubjectData → timeline) revela o detalhe de TODO evento
    // como dado pessoal dele. Pela MESMA simetria export⟺anonimização que o resto do
    // arquivo segue, o nome precisa sair no apagamento. Os demais eventos estruturados
    // (stage_change/lifecycle/automation) são histórico operacional SEM nome do titular
    // e permanecem — por isso o alvo é só o padrão da mesclagem, não todo lifecycle;
    // sem isto, o nome real do titular sobrevivia na linha do tempo após anonimizar.
    // Preserva o FATO operacional (houve uma mesclagem), só remove o nome. like (não
    // ilike) casa o texto exato gravado pela mesclagem, sem sobre-casar outros eventos.
    await tx
      .update(contactEvents)
      .set({ detail: "Registro duplicado mesclado neste contato (titular anonimizado)." })
      .where(and(eq(contactEvents.patientId, id), eq(contactEvents.companyId, p.companyId), eq(contactEvents.kind, "lifecycle"), like(contactEvents.detail, 'Registro de "%" mesclado neste contato.')));

    // Os rascunhos de IA da consulta (encounter_ai_drafts) guardam a TRANSCRIÇÃO
    // crua da consulta e o rascunho SOAP (subjetivo/objetivo/avaliação/plano) em
    // texto puro — com o nome, o documento e a queixa do titular ditados/redigidos,
    // o mesmo tipo de PII em texto livre que já limpamos no teor das mensagens e nos
    // turnos de IA. Diferente do prontuário final (encounters: queixa/diagnóstico/
    // notas), que é registro clínico retido por obrigação legal, o rascunho é
    // material de TRABALHO pré-registro, então o conteúdo pessoal sai. Mantém a
    // linha (status/metadados) como histórico operacional — igual ao turno de IA,
    // cujo teor some mas o registro fica. transcript segue o sentinel do teor; os
    // campos SOAP derivados vão a null (igual à annotation dos turnos).
    await tx
      .update(encounterAiDrafts)
      .set({ transcript: ANONYMIZED_MESSAGE, draftSubjective: null, draftObjective: null, draftAssessment: null, draftPlan: null })
      .where(and(eq(encounterAiDrafts.patientId, id), eq(encounterAiDrafts.companyId, p.companyId)));

    // Tarefas vinculadas ao contato (linkContactId) trazem o NOME do titular no
    // título — a assistente virtual cria "Acompanhar <nome>"/"Retorno — <nome>" — e
    // detalhes pessoais na descrição (o texto livre do pedido). Sem isto, anonimizar
    // deixava o nome e o contexto do titular em claro na lista de tarefas, um
    // apagamento incompleto como os demais. O título é NOT NULL, então vira um marcador
    // anonimizado; a descrição (texto livre) vai a null. A linha (status/prazo/
    // responsável) permanece como histórico operacional, igual às anotações do CRM.
    await tx
      .update(tasks)
      .set({ title: "Tarefa (titular anonimizado)", description: null, updatedAt: new Date() })
      .where(and(eq(tasks.linkContactId, id), eq(tasks.companyId, p.companyId)));

    // O motivo do agendamento (appointments.reason) é texto livre digitado na marcação
    // e costuma trazer a queixa/contexto do titular ("dor lombar há 3 meses", "retorno
    // pós-cirurgia de Maria") — e a exportação do titular (assembleSubjectData) JÁ o
    // revela como dado pessoal do titular, então pela MESMA simetria export⟺anonimização
    // que as mensagens (waMessages.body) seguem, ele precisa sair na anonimização. Sem
    // isto, a queixa pessoal sobrevivia ao apagamento no cadastro da consulta. canceledReason
    // é o mesmo tipo de texto livre (motivo do cancelamento) e sai junto. A LINHA da consulta
    // é mantida como histórico operacional (data/status) — o registro clínico retido por lei
    // é o prontuário (encounters), não o motivo da marcação. Mesmo tratamento das anotações
    // do CRM e da fila de espera: a linha fica, o teor pessoal é zerado.
    await tx
      .update(appointments)
      .set({ reason: null, canceledReason: null })
      .where(and(eq(appointments.patientId, id), eq(appointments.companyId, p.companyId)));

    // Cancela os agendamentos FUTUROS ainda ativos do titular. Um contato anonimizado,
    // sem consentimento, não deve manter uma consulta futura marcada — e ela ainda
    // seguraria uma vaga que ninguém consegue confirmar (o telefone/identificadores
    // foram apagados acima), além de aparecer na agenda como um titular apagado. Mesmo
    // princípio do encerramento (waiting→removed) da fila de espera logo acima e do
    // cancelamento dos envios agendados pendentes. Só o FUTURO em estado ativo
    // (scheduled/pending_payment/confirmed); consultas passadas e terminais (done/
    // canceled/no_show) ficam como histórico operacional (a linha já teve o motivo
    // pessoal zerado no update anterior). canceledReason recebe um marcador do sistema
    // (não é PII). A vaga liberada volta a ficar disponível (o motor ignora canceled).
    await tx
      .update(appointments)
      .set({ status: "canceled", canceledReason: "Cancelado na anonimização (LGPD)." })
      .where(and(
        eq(appointments.patientId, id),
        eq(appointments.companyId, p.companyId),
        gt(appointments.startsAt, new Date()),
        inArray(appointments.status, ["scheduled", "pending_payment", "confirmed"]),
      ));

    // As etiquetas aplicadas ao titular (patient_tags) são dado pessoal do titular:
    // uma categorização que pode revelar a situação de saúde/financeira dele
    // ("gestante", "inadimplente") — a própria exportação (assembleSubjectData)
    // JÁ as revela como dado pessoal do titular, então pela MESMA simetria
    // export⟺anonimização que os demais campos seguem, elas precisam sair no
    // apagamento. Diferente dos demais, aqui não há texto livre a zerar: a
    // ASSOCIAÇÃO em si é o dado, então removemos as linhas de junção deste titular.
    // O catálogo de etiquetas (tags.name), que é config compartilhada da empresa e
    // não PII do titular, permanece intacto. Sem isto, um registro anonimizado
    // seguia carimbado como "gestante"/"inadimplente" — apagamento incompleto.
    await tx
      .delete(patientTags)
      .where(and(eq(patientTags.patientId, id), eq(patientTags.companyId, p.companyId)));
    });
  } catch (e) {
    // Perdedora da corrida (já anonimizado): rollback feito, redireciona sem auditar.
    if (e instanceof Error && e.message === ALREADY) redirect(`/configuracoes/lgpd?p=${id}&err=jaanon`);
    throw e;
  }

  await logContactEvent({
    companyId: p.companyId,
    clinicId: p.clinicId,
    patientId: id,
    actor: { id: user.id, name: user.name },
    kind: "lifecycle",
    detail: "Titular anonimizado (LGPD): dados pessoais removidos, retenção legal preservada.",
  });
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "lgpd.anonymize", targetType: "patient", targetId: id, targetLabel: p.name, detail: `Anonimizou o titular ${p.name} a pedido (dados pessoais removidos, retenção clínica/financeira mantida).` },
  );

  revalidatePath(`/pacientes/${id}`);
  revalidatePath("/pacientes");
  revalidatePath("/configuracoes/lgpd");
  redirect(`/configuracoes/lgpd?p=${id}&saved=anon`);
}
