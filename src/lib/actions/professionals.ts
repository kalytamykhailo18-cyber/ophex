"use server";

import { z } from "zod";
import { and, eq, gte, inArray, ne } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { users, services, serviceProfessionals, appointments } from "@/db/schema";
import { saoPauloWallNow } from "@/lib/tz";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { reopenWaitlistForAppointment } from "@/lib/waitlist";
import { syncAppointmentToCalendar, removeAppointmentFromCalendar } from "@/lib/calendar/sync";
import { checkBooking, withDoctorBookingLock, DEFAULT_DURATION_MIN } from "@/lib/availability";
import { seatCheck, underSeatCap } from "@/lib/entitlements";
import { releaseUserWork } from "@/lib/user-offboarding";

export type ProfState = { error?: string; ok?: boolean } | undefined;

// Gestão de profissionais é owner/admin (spec 14.7). settings.view = owner/admin.
async function requireOwnerAdmin() {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  return user;
}

async function loadDoctor(user: Awaited<ReturnType<typeof requireUser>>, doctorId: string) {
  const rows = await db
    .select({ id: users.id, name: users.name, active: users.active })
    .from(users)
    .where(and(eq(users.id, doctorId), eq(users.companyId, user.companyId), eq(users.role, "doctor")))
    .limit(1);
  return rows[0] ?? null;
}

async function futureApptIds(user: Awaited<ReturnType<typeof requireUser>>, doctorId: string): Promise<string[]> {
  const rows = await db
    .select({ id: appointments.id, status: appointments.status })
    .from(appointments)
    .where(and(eq(appointments.doctorId, doctorId), gte(appointments.startsAt, saoPauloWallNow()), tenantFilter(user, appointments.companyId, appointments.clinicId)));
  return rows.filter((r) => r.status !== "canceled").map((r) => r.id);
}

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

const updateSchema = z.object({
  doctorId: z.string().uuid(),
  specialty: z.string().trim().max(120).optional(),
  registration: z.string().trim().max(60).optional(),
  agendaColor: z.string().trim().optional(),
});

export async function updateProfessional(_prev: ProfState, formData: FormData): Promise<ProfState> {
  const user = await requireOwnerAdmin();
  const parsed = updateSchema.safeParse({
    doctorId: formData.get("doctorId"),
    specialty: formData.get("specialty") || undefined,
    registration: formData.get("registration") || undefined,
    agendaColor: formData.get("agendaColor") || undefined,
  });
  if (!parsed.success) return { error: "Dados inválidos." };

  const doc = await loadDoctor(user, parsed.data.doctorId);
  if (!doc) return { error: "Profissional inválido." };

  const color = parsed.data.agendaColor;
  if (color && !COLOR_RE.test(color)) return { error: "Cor inválida (use #RRGGBB)." };

  // Serviços que este profissional realiza (vínculo compartilhado com 14.6).
  const serviceIds = [...new Set(formData.getAll("services").map(String).filter(Boolean))];
  let validServiceIds: string[] = [];
  if (serviceIds.length > 0) {
    const rows = await db
      .select({ id: services.id })
      .from(services)
      .where(and(eq(services.companyId, user.companyId), inArray(services.id, serviceIds)));
    validServiceIds = rows.map((r) => r.id);
  }

  // Perfil + vínculos de serviço gravam numa ÚNICA transação (tudo ou nada). A
  // reconciliação dos serviços é apagar-tudo + reinserir: fora de uma transação, uma
  // falha (ou crash) entre o delete e o insert deixava o profissional SEM nenhum
  // serviço — perdendo em silêncio vínculos que deveriam continuar; e dois saves
  // concorrentes podiam intercalar delete/insert. A transação serializa e garante
  // que ou o conjunto novo de serviços entra inteiro, ou nada muda (mesmo cuidado da
  // reconciliação de elenco em teams.ts).
  await db.transaction(async (tx) => {
    await tx
      .update(users)
      .set({
        specialty: parsed.data.specialty?.trim() || null,
        registration: parsed.data.registration?.trim() || null,
        agendaColor: color || null,
      })
      .where(and(eq(users.id, doc.id), eq(users.companyId, user.companyId)));

    await tx.delete(serviceProfessionals).where(eq(serviceProfessionals.doctorId, doc.id));
    if (validServiceIds.length > 0) {
      await tx.insert(serviceProfessionals).values(validServiceIds.map((serviceId) => ({ serviceId, doctorId: doc.id })));
    }
  });

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "professional.update", targetType: "professional", targetLabel: doc.name, detail: `Atualizou o perfil de agenda de ${doc.name}.` },
  );
  revalidatePath("/configuracoes/profissionais");
  revalidatePath("/agenda");
  return { ok: true };
}

const deactivateSchema = z.object({
  doctorId: z.string().uuid(),
  mode: z.enum(["reassign", "cancel"]).optional(),
  targetDoctorId: z.string().uuid().optional(),
});

// Desativar um profissional com consultas futuras NÃO as descarta em silêncio
// (spec 14.7): é preciso reatribuir a outro profissional ou cancelá-las.
export async function deactivateProfessional(formData: FormData): Promise<void> {
  const user = await requireOwnerAdmin();
  const parsed = deactivateSchema.safeParse({
    doctorId: formData.get("doctorId"),
    mode: formData.get("mode") || undefined,
    targetDoctorId: formData.get("targetDoctorId") || undefined,
  });
  if (!parsed.success) return;

  const doc = await loadDoctor(user, parsed.data.doctorId);
  if (!doc) return;
  // Já inativo: nada a fazer. Evita reprocessar as consultas futuras e gravar uma
  // segunda auditoria "Desativou" num reenvio (duplo clique / POST repetido) — mesma
  // honestidade de trilha das demais ativações/arquivamentos gated do app.
  if (!doc.active) return;

  const future = await futureApptIds(user, doc.id);
  if (future.length > 0) {
    if (parsed.data.mode === "reassign") {
      if (!parsed.data.targetDoctorId || parsed.data.targetDoctorId === doc.id) return;
      const target = await loadDoctor(user, parsed.data.targetDoctorId);
      if (!target || !target.active) return;
      // Reatribuir não pode gerar overbooking: mover as consultas em massa ignorando
      // a disponibilidade do destino violaria a regra "nenhum encaixe impossível"
      // (checkBooking/withDoctorBookingLock, que todo o resto respeita) — o destino
      // acabaria com duas consultas no mesmo horário ou com consultas fora da própria
      // agenda. Carrega os horários, serializa sob o advisory lock do destino e move
      // TUDO OU NADA: se qualquer consulta conflita com a agenda do destino (ocupado,
      // bloqueio, fora da janela, feriado), não move nenhuma e aborta com aviso — o
      // gestor escolhe outro destino ou o modo cancelar. O lock garante que nada é
      // agendado no destino entre a checagem e o UPDATE.
      const toMove = await db
        .select({ id: appointments.id, clinicId: appointments.clinicId, startsAt: appointments.startsAt, endsAt: appointments.endsAt })
        .from(appointments)
        .where(and(inArray(appointments.id, future), tenantFilter(user, appointments.companyId, appointments.clinicId)));
      const outcome = await withDoctorBookingLock(target.id, null, async (tx) => {
        for (const a of toMove) {
          const durationMin = a.endsAt ? Math.max(1, Math.round((a.endsAt.getTime() - a.startsAt.getTime()) / 60000)) : DEFAULT_DURATION_MIN;
          const check = await checkBooking(
            { companyId: user.companyId, clinicId: a.clinicId },
            { doctorId: target.id, startsAt: a.startsAt, durationMin, excludeApptId: a.id },
          );
          if (!check.ok) return { ok: false as const };
        }
        if (toMove.length > 0) {
          await tx
            .update(appointments)
            .set({ doctorId: target.id })
            .where(and(inArray(appointments.id, toMove.map((a) => a.id)), tenantFilter(user, appointments.companyId, appointments.clinicId)));
        }
        return { ok: true as const };
      });
      if (!outcome.ok) {
        await logAudit(
          { id: user.id, name: user.name, companyId: user.companyId },
          { action: "professional.reassign_blocked", targetType: "professional", targetLabel: doc.name, detail: `Não reatribuiu as consultas de ${doc.name}: ao menos uma conflita com a agenda de ${target.name}. ${doc.name} segue ativo.` },
        );
        redirect("/configuracoes/profissionais?err=conflito");
      }
      // Reespelha cada consulta na agenda externa do NOVO profissional (mesmo
      // cuidado da remarcação em public-booking/appointments): sem isto, o evento
      // espelhado continuava apontando o profissional desativado. Best-effort.
      for (const apptId of future) await syncAppointmentToCalendar(user.companyId, apptId);
      await logAudit(
        { id: user.id, name: user.name, companyId: user.companyId },
        { action: "professional.reassign", targetType: "professional", targetLabel: doc.name, detail: `Reatribuiu ${future.length} consulta(s) de ${doc.name} para ${target.name}.` },
      );
    } else if (parsed.data.mode === "cancel") {
      // Cancela só o que AINDA não está cancelado (ne(status,"canceled") + RETURNING):
      // `future` foi lido lá em cima (antes desta escrita). Numa corrida (dois POSTs
      // de desativação, ou um reenvio) o outro caminho podia ter cancelado essas
      // consultas no intervalo; sem o gate, reabríamos a fila de espera e removíamos
      // o espelho da agenda DE NOVO para cada uma (duplo reopen de vaga) e auditávamos
      // "Cancelou N" contando consultas que esta chamada não cancelou. Agindo só sobre
      // as IDs de fato canceladas AQUI, o efeito colateral e a contagem ficam fiéis.
      const canceled = await db
        .update(appointments)
        .set({ status: "canceled", canceledReason: "Profissional desativado" })
        .where(and(inArray(appointments.id, future), ne(appointments.status, "canceled"), tenantFilter(user, appointments.companyId, appointments.clinicId)))
        .returning({ id: appointments.id });
      // Mesmo cuidado dos outros caminhos de cancelamento: quem havia sido
      // encaixado de uma vaga da fila de espera volta à lista ativa, em vez de
      // sumir ao cancelar a consulta em massa pela desativação do profissional; e
      // o espelho na agenda externa é removido (como em publicCancel/lembrete),
      // senão o evento cancelado ficava pendurado na agenda do profissional.
      for (const { id: apptId } of canceled) {
        await reopenWaitlistForAppointment(user, apptId);
        await removeAppointmentFromCalendar(user.companyId, apptId);
      }
      if (canceled.length > 0) {
        await logAudit(
          { id: user.id, name: user.name, companyId: user.companyId },
          { action: "professional.cancel_appts", targetType: "professional", targetLabel: doc.name, detail: `Cancelou ${canceled.length} consulta(s) ao desativar ${doc.name}.` },
        );
      }
    } else {
      // Sem resolução escolhida: não desativa (a UI exige reatribuir ou cancelar).
      return;
    }
  }

  // Desativação condicionada a AINDA estar ativo (eq active true) + RETURNING: numa
  // corrida (dois POSTs simultâneos que passaram ambos pelo guard acima), só quem de
  // fato virou o estado devolve o trabalho à fila e audita — sem releaseUserWork
  // redundante nem segunda trilha "Desativou". Mesmo padrão dos toggles gated do app.
  const flipped = await db
    .update(users)
    .set({ active: false })
    .where(and(eq(users.id, doc.id), eq(users.companyId, user.companyId), eq(users.active, true)))
    .returning({ id: users.id });
  if (flipped.length === 0) {
    revalidatePath("/configuracoes/profissionais");
    revalidatePath("/agenda");
    return;
  }
  // Além das consultas futuras (reatribuídas/canceladas acima), um profissional
  // também pode ter conversas e tarefas em aberto atribuídas a ele; sem devolvê-
  // las à fila, somem das visões da equipe quando a conta fica inativa.
  const released = await releaseUserWork(user.companyId, doc.id);
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    {
      action: "professional.deactivate",
      targetType: "professional",
      targetLabel: doc.name,
      detail: `Desativou o profissional ${doc.name}${
        released.conversations > 0 || released.tasks > 0
          ? ` (devolveu à fila ${released.conversations} conversa(s) e ${released.tasks} tarefa(s))`
          : ""
      }.`,
    },
  );
  revalidatePath("/configuracoes/profissionais");
  revalidatePath("/agenda");
}

export async function reactivateProfessional(formData: FormData): Promise<void> {
  const user = await requireOwnerAdmin();
  const id = String(formData.get("doctorId") ?? "");
  const doc = id ? await loadDoctor(user, id) : null;
  if (!doc) return;
  // Só reativa quem está inativo (idempotente: reativar um já ativo é no-op). A
  // reativação consome um assento do plano.
  if (!doc.active) {
    // Pré-checagem para um erro amigável e rápido (e para obter o teto).
    const seat = await seatCheck(user.companyId);
    if (!seat.ok) {
      await logAudit(
        { id: user.id, name: user.name, companyId: user.companyId },
        { action: "plan.seat_blocked", targetType: "user", targetId: doc.id, targetLabel: doc.name, detail: `Tentou reativar ${doc.name} acima do limite do plano (${seat.used}/${seat.limit}).` },
      );
      redirect("/configuracoes/profissionais?err=limite");
    }
    // Flip AUTORITATIVO sob a trava por empresa com recontagem (underSeatCap), igual
    // ao caminho da Equipe (roles.ts updateUser, INC661). Antes a pré-checagem acima
    // (seatCheck) era a ÚNICA barreira e NÃO era atômica: duas reativações concorrentes
    // nesta página — ou uma reativação correndo contra um createUser/importação/
    // onboarding — liam o mesmo total e ambas reativavam, furando o teto do plano (o
    // mesmo buraco que o INC661 fechou nos outros caminhos; o comentário antigo alegava
    // paridade com a Equipe sem de fato ter a trava). Mantém o gate eq(active,false) +
    // RETURNING: só o vencedor da transição audita (reativar um já ativo não re-grava).
    let flippedId: string | null = null;
    const seatOver = await underSeatCap(user.companyId, seat.limit, async (tx) => {
      const r = await tx
        .update(users)
        .set({ active: true })
        .where(and(eq(users.id, doc.id), eq(users.companyId, user.companyId), eq(users.active, false)))
        .returning({ id: users.id });
      flippedId = r[0]?.id ?? null;
    });
    if (seatOver) {
      const s = await seatCheck(user.companyId);
      await logAudit(
        { id: user.id, name: user.name, companyId: user.companyId },
        { action: "plan.seat_blocked", targetType: "user", targetId: doc.id, targetLabel: doc.name, detail: `Tentou reativar ${doc.name} acima do limite do plano (${s.used}/${s.limit}).` },
      );
      redirect("/configuracoes/profissionais?err=limite");
    }
    if (flippedId) {
      await logAudit(
        { id: user.id, name: user.name, companyId: user.companyId },
        { action: "professional.reactivate", targetType: "professional", targetLabel: doc.name, detail: `Reativou o profissional ${doc.name}.` },
      );
    }
  }
  revalidatePath("/configuracoes/profissionais");
  revalidatePath("/agenda");
}
