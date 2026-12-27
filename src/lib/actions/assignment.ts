"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { waConversations, waMessages, assignmentSettings, clinics } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { emitNotification } from "@/lib/notify";
import { eligibleAssignees, resolveInboundAssignment } from "@/lib/assignment-server";
import { isAssignmentMode } from "@/lib/assignment";
import { withContactLock } from "@/lib/inbox/contact-lock";
import { okResult, errResult, type FormResult } from "@/lib/form-result";

// Assume/atribui/tira o responsável de uma conversa (spec §17). "" = sem
// responsável. Só quem tem inbox.view; o alvo precisa ser elegível na empresa.
export async function assignConversation(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const conversationId = String(formData.get("conversationId") ?? "");
  const assigneeIdRaw = String(formData.get("assigneeId") ?? "").trim();
  if (!conversationId) redirect("/mensagens");

  const conv = (
    await db
      .select({ id: waConversations.id, contactName: waConversations.contactName, assigneeId: waConversations.assigneeId })
      .from(waConversations)
      .where(and(eq(waConversations.id, conversationId), tenantFilter(user, waConversations.companyId, waConversations.clinicId)))
      .limit(1)
  )[0];
  if (!conv) redirect("/mensagens");

  const eligible = await eligibleAssignees(user.companyId);

  let assigneeId: string | null = null;
  let assigneeName = "Sem responsável";
  if (assigneeIdRaw) {
    const match = eligible.find((e) => e.id === assigneeIdRaw);
    if (!match) redirect(`/mensagens?c=${conversationId}&err=responsavel`);
    assigneeId = match.id;
    assigneeName = match.name;
  }

  // Conflito de concorrência (§4c): outro agente mudou o responsável desde que
  // esta tela carregou. Em vez de sobrescrever em silêncio, mostra quem está no
  // comando e pede confirmação — a menos que o envio já venha confirmado (force).
  const sentKnown = formData.has("knownAssigneeId");
  const knownAssigneeId = String(formData.get("knownAssigneeId") ?? "").trim();
  const force = String(formData.get("force") ?? "") === "1";
  const current = conv.assigneeId ?? "";
  if (sentKnown && !force && current !== knownAssigneeId) {
    const currentName = current ? eligible.find((e) => e.id === current)?.name ?? "outro responsável" : "ninguém (sem responsável)";
    redirect(`/mensagens?c=${conversationId}&conflict=${encodeURIComponent(currentName)}&want=${encodeURIComponent(assigneeIdRaw)}`);
  }

  // Reatribuir ao MESMO responsável (reselecionar o atual no seletor, ou duplo-clique),
  // ou deixar "sem responsável" quem já está sem, é um no-op: não reescreve nem grava
  // uma trilha falsa "Definiu o responsável". O aviso ao novo responsável abaixo já
  // era guardado contra isto; esta guarda espelha o setContactOwner (patients.ts).
  if (assigneeId === (conv.assigneeId ?? null)) {
    revalidatePath("/mensagens");
    redirect(`/mensagens?c=${conversationId}&saved=responsavel`);
  }

  // Compare-and-set no responsável OBSERVADO: a checagem §4c acima compara contra a
  // LEITURA (conv.assigneeId), anterior à escrita. Se outro agente atribuiu ENTRE a
  // carga da tela e este envio, o §4c (sobre o valor obsoleto) passava e o update por
  // id sobrescrevia em silêncio o responsável recém-definido, gravando ainda uma
  // trilha enganosa — justamente a corrida que o §4c existe para evitar. Condiciona a
  // escrita a quem estava no comando quando lemos (RETURNING); se não casar e não for
  // override explícito (force=1, já confirmado pelo agente), mostra o conflito com
  // quem está AGORA no comando em vez de sobrescrever.
  const applied = await db
    .update(waConversations)
    .set({ assigneeId })
    .where(and(
      eq(waConversations.id, conversationId),
      conv.assigneeId ? eq(waConversations.assigneeId, conv.assigneeId) : isNull(waConversations.assigneeId),
    ))
    .returning({ id: waConversations.id });
  if (applied.length === 0) {
    if (!force) {
      const fresh = (await db.select({ assigneeId: waConversations.assigneeId }).from(waConversations).where(eq(waConversations.id, conversationId)).limit(1))[0];
      const freshId = fresh?.assigneeId ?? "";
      const currentName = freshId ? eligible.find((e) => e.id === freshId)?.name ?? "outro responsável" : "ninguém (sem responsável)";
      redirect(`/mensagens?c=${conversationId}&conflict=${encodeURIComponent(currentName)}&want=${encodeURIComponent(assigneeIdRaw)}`);
    }
    // Override explícito: o agente já confirmou assumir; aplica mesmo assim.
    await db.update(waConversations).set({ assigneeId }).where(eq(waConversations.id, conversationId));
  }
  await logAudit(user, { action: "conversation.assign", targetType: "conversation", targetId: conversationId, targetLabel: conv.contactName, detail: `Definiu o responsável de ${conv.contactName}: ${assigneeName}.` });
  // Avisa o novo responsável (evento "new_conversation", toggle padrão-ligado que
  // não tinha emissor): atribuir uma conversa a um colega precisa chegar como aviso,
  // não só mudar um campo. Não avisa quem atribui a si mesmo (já sabe) nem quando o
  // responsável não mudou. Chave por minuto: deduplica duplo-clique, mas permite
  // reavisar numa reatribuição posterior. emitNotification nunca lança.
  if (assigneeId && assigneeId !== user.id && assigneeId !== (conv.assigneeId ?? "")) {
    await emitNotification({
      userId: assigneeId,
      companyId: user.companyId,
      event: "new_conversation",
      title: "Nova conversa atribuída a você",
      body: conv.contactName,
      href: `/mensagens?c=${conversationId}`,
      entityType: "conversation",
      entityId: conversationId,
      dedupeKey: `new_conversation:${conversationId}:${assigneeId}:${new Date().toISOString().slice(0, 16)}`,
    });
  }
  revalidatePath("/mensagens");
  redirect(`/mensagens?c=${conversationId}&saved=responsavel`);
}

// Novo contato/lead entrando (spec §17). Em produção é o webhook do WhatsApp; no
// painel, a secretária registra um lead que chegou por telefone/balcão. Aplica a
// regra de distribuição para já cair com (ou sem) responsável.
export async function createLead(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const name = String(formData.get("name") ?? "").trim();
  const phone = String(formData.get("phone") ?? "").trim();
  if (!name || !phone) redirect("/mensagens/novo?err=dados");

  // Clínica do lead: a do usuário, se preso a uma. Para nível empresa, respeita a
  // unidade escolhida no formulário (se válida); senão cai na primeira da empresa.
  let clinicId = user.clinicId;
  if (!clinicId) {
    const chosen = String(formData.get("clinicId") ?? "").trim();
    if (chosen) {
      const picked = (await db.select({ id: clinics.id }).from(clinics).where(and(eq(clinics.id, chosen), eq(clinics.companyId, user.companyId))).limit(1))[0];
      if (picked) clinicId = picked.id;
    }
    if (!clinicId) {
      const c = (await db.select({ id: clinics.id }).from(clinics).where(eq(clinics.companyId, user.companyId)).orderBy(asc(clinics.id)).limit(1))[0];
      if (!c) redirect("/mensagens/novo?err=clinica");
      clinicId = c.id;
    }
  }

  // O telefone é gravado em DÍGITOS, como a entrada do WhatsApp (inbound.ts) grava
  // e procura. Gravar o formato cru digitado pela secretária abria uma brecha de
  // duplicação: quando esse lead manual escrevesse pelo WhatsApp, a entrada buscaria
  // por dígitos, não acharia o cru e criaria uma 2a thread.
  const digits = phone.replace(/\D/g, "");
  const storedPhone = digits || phone;

  const eligible = await eligibleAssignees(user.companyId);
  // Mesma distribuição da entrada do WhatsApp: reusa resolveInboundAssignment, que
  // escolhe o responsável e, no rodízio, avança o rrCursor ATOMICAMENTE sob advisory
  // lock por empresa (relendo o cursor committed). Antes, o lead manual lia o cursor
  // e o avançava em escritas SOLTAS fora de qualquer trava — a mesma corrida
  // read-modify-write que a entrada já corrigiu: um lead manual concorrente com uma
  // mensagem recebida (ou dois leads ao mesmo tempo) liam o MESMO cursor, atribuíam
  // ao MESMO atendente e o avanço de um sobrescrevia o do outro, quebrando o rodízio
  // (um recebe em dobro, o próximo é pulado). Lead manual não roteia por setor:
  // clínica/equipes nulas caem na fila geral da empresa.
  const { assigneeId } = await resolveInboundAssignment(user.companyId, null, { businessTeamId: null, afterTeamId: null });

  // Re-check + criação sob o advisory lock por (empresa, telefone): não duplica a
  // caixa (conversa criada à mão OU aberta por mensagem recebida) e serializa
  // contra a entrada do WhatsApp criando a mesma conversa ao mesmo tempo. Casa
  // pelos últimos 8 dígitos, como o matchPatient do inbound, para não errar por
  // formatação. O redirect fica FORA da transação (NEXT_REDIRECT abortaria o tx).
  const outcome = await withContactLock(user.companyId, `wa:${digits}`, async (tx) => {
    if (digits.length >= 8) {
      const dupe = (
        await tx
          .select({ id: waConversations.id })
          .from(waConversations)
          .where(
            and(
              eq(waConversations.companyId, user.companyId),
              sql`right(regexp_replace(coalesce(${waConversations.phone}, ''), '[^0-9]', '', 'g'), 8) = ${digits.slice(-8)}`,
            ),
          )
          .limit(1)
      )[0];
      if (dupe) {
        await tx.update(waConversations).set({ unread: true, status: "open" }).where(eq(waConversations.id, dupe.id));
        return { id: dupe.id, existed: true as const };
      }
    }
    const conv = (
      await tx
        .insert(waConversations)
        .values({ companyId: user.companyId, clinicId, contactName: name, phone: storedPhone, assigneeId, unread: true })
        .returning({ id: waConversations.id })
    )[0];
    await tx.insert(waMessages).values({ companyId: user.companyId, conversationId: conv.id, direction: "in", body: "Olá, gostaria de informações." });
    return { id: conv.id, existed: false as const };
  });

  if (outcome.existed) {
    await logAudit(user, { action: "lead.create", targetType: "conversation", targetId: outcome.id, targetLabel: name, detail: `Tentou registrar o lead ${name}; já havia conversa com este número, reaberta a existente.` });
    revalidatePath("/mensagens");
    redirect(`/mensagens?c=${outcome.id}&saved=existente`);
  }

  // O avanço do cursor do rodízio é feito por resolveInboundAssignment (sob trava),
  // junto com a escolha do responsável acima — não há mais escrita de cursor aqui.
  const who = assigneeId ? eligible.find((e) => e.id === assigneeId)?.name ?? "um responsável" : "sem responsável";
  await logAudit(user, { action: "lead.create", targetType: "conversation", targetId: outcome.id, targetLabel: name, detail: `Novo lead ${name} registrado (${who}).` });

  // Avisa quem recebeu o lead novo (mesma cobertura do assignConversation): o
  // rodízio/fixo joga a conversa para um colega, mas até aqui ninguém o avisava.
  // Só quando há responsável e não sou eu mesmo; bucket de minuto evita duplicar
  // num duplo-clique do formulário. entityId = id da conversa (uuid real).
  if (assigneeId && assigneeId !== user.id) {
    await emitNotification({
      userId: assigneeId,
      companyId: user.companyId,
      clinicId,
      event: "new_conversation",
      title: "Nova conversa atribuída a você",
      body: name,
      href: `/mensagens?c=${outcome.id}`,
      entityType: "conversation",
      entityId: outcome.id,
      dedupeKey: `new_conversation:${outcome.id}:${assigneeId}:${new Date().toISOString().slice(0, 16)}`,
    });
  }

  revalidatePath("/mensagens");
  redirect(`/mensagens?c=${outcome.id}&saved=lead`);
}

// Salva a regra de distribuição (spec §17). Administração (settings.view).
export async function saveAssignmentSettings(_prev: FormResult, formData: FormData): Promise<FormResult> {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  const modeRaw = String(formData.get("mode") ?? "");
  const mode = isAssignmentMode(modeRaw) ? modeRaw : "manual";
  let fixedUserId: string | null = String(formData.get("fixedUserId") ?? "").trim() || null;

  // "Sempre a mesma pessoa" sem pessoa escolhida é uma regra inválida: os leads
  // cairiam calados em "sem responsável", o oposto do que o admin configurou.
  // Recusa o salvamento em vez de gravar um estado incoerente.
  if (mode === "fixed") {
    if (!fixedUserId) return errResult("Escolha a pessoa fixa para esta regra.");
    const eligible = await eligibleAssignees(user.companyId);
    if (!eligible.some((e) => e.id === fixedUserId)) return errResult("A pessoa escolhida não está mais disponível. Escolha outra.");
  } else {
    fixedUserId = null;
  }

  await db
    .insert(assignmentSettings)
    .values({ companyId: user.companyId, mode, fixedUserId })
    .onConflictDoUpdate({ target: assignmentSettings.companyId, set: { mode, fixedUserId, updatedAt: new Date() } });

  await logAudit(user, { action: "assignment.settings", targetType: "assignment", detail: `Regra de distribuição de leads: ${mode}.` });
  revalidatePath("/configuracoes/distribuicao");
  return okResult("Regra de distribuição salva.");
}
