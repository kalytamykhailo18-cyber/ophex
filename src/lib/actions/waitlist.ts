"use server";

import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { appointmentWaitlist, patients, users, services } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { withContactLock } from "@/lib/inbox/contact-lock";

export type WaitlistState = { error?: string; ok?: boolean } | undefined;

const addSchema = z.object({
  patientId: z.string().uuid("Selecione um paciente."),
  doctorId: z.string().uuid().optional(),
  serviceId: z.string().uuid().optional(),
  preference: z.string().max(200).optional(),
  note: z.string().max(500).optional(),
});

// Adiciona um contato à fila de espera (spec 7). Profissional e serviço são
// preferências opcionais; a clínica da entrada herda a do paciente.
export async function addToWaitlist(_prev: WaitlistState, formData: FormData): Promise<WaitlistState> {
  const user = await requireUser();
  await assertCap(user, "agenda.view");

  const parsed = addSchema.safeParse({
    patientId: formData.get("patientId"),
    doctorId: formData.get("doctorId") || undefined,
    serviceId: formData.get("serviceId") || undefined,
    preference: formData.get("preference")?.toString().trim() || undefined,
    note: formData.get("note")?.toString().trim() || undefined,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };

  // Paciente precisa estar no escopo; a clínica da entrada vem do paciente.
  const pt = await db
    .select({ id: patients.id, clinicId: patients.clinicId, name: patients.name, lgpdStatus: patients.lgpdStatus })
    .from(patients)
    .where(and(eq(patients.id, parsed.data.patientId), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  if (!pt[0]) return { error: "Paciente fora do seu acesso." };
  // Contato anonimizado (LGPD): não entra na lista de espera — a fila é um passo de
  // agendamento (vira consulta via createAppointment), atividade nova num titular
  // apagado. Paridade com createAppointment (INC 1666); rede para POST direto.
  if (pt[0].lgpdStatus === "anonymized") return { error: "Este contato foi anonimizado (LGPD). Não é possível adicioná-lo à lista de espera." };

  // Profissional preferido (se escolhido) precisa ser médico da empresa.
  let doctorId: string | null = null;
  if (parsed.data.doctorId) {
    const d = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, parsed.data.doctorId), eq(users.companyId, user.companyId), eq(users.role, "doctor")))
      .limit(1);
    if (!d[0]) return { error: "Profissional inválido." };
    doctorId = d[0].id;
  }

  // Serviço preferido (se escolhido) precisa ser da empresa.
  let serviceId: string | null = null;
  if (parsed.data.serviceId) {
    const s = await db
      .select({ id: services.id })
      .from(services)
      .where(and(eq(services.id, parsed.data.serviceId), eq(services.companyId, user.companyId)))
      .limit(1);
    if (!s[0]) return { error: "Serviço inválido." };
    serviceId = s[0].id;
  }

  // Evita duplicar: mesmo paciente já aguardando na fila. A checagem e o insert
  // eram separados (read-then-act): dois adds concorrentes do MESMO paciente
  // (duplo clique em "Adicionar à lista", ou duas secretárias) passavam ambos
  // pelo "não existe" e inseriam DUAS entradas "waiting". Serializa a seção
  // crítica por (empresa, paciente) com advisory lock (mesmo primitivo do
  // inbox): o segundo pedido espera o primeiro comitar e o re-check já enxerga
  // a entrada recém-criada. Só o re-check + insert ficam dentro do lock.
  const inserted = await withContactLock(user.companyId, `waitlist:${pt[0].id}`, async (tx) => {
    const dup = await tx
      .select({ id: appointmentWaitlist.id })
      .from(appointmentWaitlist)
      .where(
        and(
          eq(appointmentWaitlist.patientId, pt[0].id),
          eq(appointmentWaitlist.status, "waiting"),
          tenantFilter(user, appointmentWaitlist.companyId, appointmentWaitlist.clinicId),
        ),
      )
      .limit(1);
    if (dup[0]) return false;
    await tx.insert(appointmentWaitlist).values({
      companyId: user.companyId,
      clinicId: pt[0].clinicId,
      patientId: pt[0].id,
      doctorId,
      serviceId,
      preference: parsed.data.preference ?? null,
      note: parsed.data.note ?? null,
      status: "waiting",
      createdBy: user.id,
    });
    return true;
  });
  if (!inserted) return { error: "Este contato já está na lista de espera." };

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "waitlist.add", targetType: "patient", targetId: pt[0].id, detail: `Adicionou ${pt[0].name} à lista de espera` },
  );
  revalidatePath("/agenda/espera");
  revalidatePath("/agenda");
  return { ok: true };
}

const idSchema = z.object({ id: z.string().uuid() });

// Remove um contato da fila (desistiu ou não é mais necessário).
export type RemoveFromWaitlistResult = { ok: true } | { ok: false; error: string };

export async function removeFromWaitlist(formData: FormData): Promise<RemoveFromWaitlistResult> {
  const user = await requireUser();
  await assertCap(user, "agenda.view");
  const parsed = idSchema.safeParse({ id: formData.get("id") });
  if (!parsed.success) return { ok: false, error: "Não foi possível identificar a entrada. Atualizamos a tela." };

  // Remoção atômica e condicionada a entrada AINDA "waiting" (mesmo padrão de
  // resolveWaitlistEntry/reopenWaitlistForCanceledAppointment). O read-then-write
  // separado abria uma corrida: se um encaixe resolvesse a entrada (waiting ->
  // scheduled, gravando scheduledApptId) no mesmo instante do clique em remover,
  // o remover (sem filtro de status) sobrescrevia para "removed" deixando o
  // scheduledApptId órfão; se depois a consulta encaixada fosse cancelada, a
  // reabertura (que exige status 'scheduled') não casava e o paciente sumia da
  // lista ativa sem nunca ter sido atendido. A UI só mostra entradas "waiting",
  // então condicionar a "waiting" preserva o comportamento real e fecha a corrida.
  // Só quem de fato virou (RETURNING com linha) audita e revalida.
  const removed = await db
    .update(appointmentWaitlist)
    .set({ status: "removed", resolvedAt: new Date() })
    .where(and(
      eq(appointmentWaitlist.id, parsed.data.id),
      eq(appointmentWaitlist.status, "waiting"),
      tenantFilter(user, appointmentWaitlist.companyId, appointmentWaitlist.clinicId),
    ))
    .returning({ patientId: appointmentWaitlist.patientId });
  // Sem falso sucesso (§52-56): o botão é ciente-de-resultado. Antes era void — se um
  // encaixe tivesse resolvido a entrada (waiting -> scheduled) em paralelo entre
  // carregar a lista e confirmar, o retorno silencioso deixava o botão afirmar
  // "removido da lista de espera" embora o paciente tivesse na verdade sido ENCAIXADO
  // numa vaga (estado "scheduled", com consulta). Agora mostra o desfecho real.
  if (!removed[0]) {
    return { ok: false, error: "Esta pessoa já saiu da lista de espera (encaixada numa vaga ou removida em paralelo). Atualizamos a tela." };
  }

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "waitlist.remove", targetType: "patient", targetId: removed[0].patientId, detail: "Removeu da lista de espera" },
  );
  revalidatePath("/agenda/espera");
  revalidatePath("/agenda");
  return { ok: true };
}
