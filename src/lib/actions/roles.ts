"use server";

import { z } from "zod";
import { and, eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { roles, users, clinics, roleEnum } from "@/db/schema";
import { requireUser, assertCap } from "@/lib/guard";
import { hashPassword } from "@/lib/auth";
import { sanitizeCapabilities, grantableCapabilities, defaultCapabilitiesFor } from "@/lib/rbac";
import { seatCheck, underSeatCap } from "@/lib/entitlements";
import { logAudit } from "@/lib/audit";
import { releaseUserWork } from "@/lib/user-offboarding";

// underSeatCap (consumo de assento serializado por advisory lock + recontagem) é
// compartilhado com o onboarding em @/lib/entitlements: todos os caminhos que criam/
// reativam usuário contendem na mesma trava "seats" por empresa (fecha o furo do teto
// do plano sob concorrência).

export type RoleState = { error?: string; ok?: boolean } | undefined;

const roleNameSchema = z
  .string()
  .trim()
  .min(2, "Dê um nome ao papel.")
  .max(40, "Nome muito longo.");

// Lê a lista de capacidades marcadas no formulário (checkboxes name="cap").
function readCaps(formData: FormData): string[] {
  return formData.getAll("cap").map((v) => String(v));
}

// --- Custom roles (capability profiles) -------------------------------------

export async function createRole(_prev: RoleState, formData: FormData): Promise<RoleState> {
  const user = await requireUser();
  await assertCap(user, "settings.view");

  const name = roleNameSchema.safeParse(formData.get("name"));
  if (!name.success) return { error: name.error.issues[0]?.message ?? "Nome inválido." };

  const caps = sanitizeCapabilities(readCaps(formData));
  if (caps.length === 0) return { error: "Selecione ao menos uma permissão." };
  // Teto de concessão: ninguém cria um papel com permissões que não possui (barra
  // a autoescalonamento via papel personalizado). Ver grantableCapabilities.
  const grantable = new Set(grantableCapabilities(user));
  if (caps.some((c) => !grantable.has(c))) return { error: "Você não pode conceder permissões que você mesmo não possui." };

  try {
    await db.insert(roles).values({
      companyId: user.companyId,
      name: name.data,
      capabilities: caps,
    });
  } catch {
    // Índice único (empresa, nome).
    return { error: "Já existe um papel com esse nome." };
  }

  await logAudit(user, {
    action: "role.create",
    targetType: "role",
    targetLabel: name.data,
    detail: `Criou o papel "${name.data}" com ${caps.length} ${caps.length === 1 ? "permissão" : "permissões"}.`,
  });
  revalidatePath("/configuracoes/papeis");
  return { ok: true };
}

export async function updateRole(_prev: RoleState, formData: FormData): Promise<RoleState> {
  const user = await requireUser();
  await assertCap(user, "settings.view");

  const id = String(formData.get("id") ?? "");
  if (!id) return { error: "Papel inválido." };

  const name = roleNameSchema.safeParse(formData.get("name"));
  if (!name.success) return { error: name.error.issues[0]?.message ?? "Nome inválido." };

  const caps = sanitizeCapabilities(readCaps(formData));
  if (caps.length === 0) return { error: "Selecione ao menos uma permissão." };

  // Teto de concessão na edição. O ator pode conceder só o que possui, MAS pode
  // preservar permissões que o papel já tinha e que ele não possui (ex.: um papel
  // de financeiro criado pelo dono, editado depois por um admin sem billing.manage):
  // renomear/ajustar não pode cunhar NOVAS permissões acima do ator, mas também não
  // deve derrubar em silêncio o que o dono já concedeu. allowed = concedíveis ∪ atuais.
  const [existing] = await db
    .select({ capabilities: roles.capabilities })
    .from(roles)
    .where(and(eq(roles.id, id), eq(roles.companyId, user.companyId)))
    .limit(1);
  if (!existing) return { error: "Papel não encontrado." };
  const allowed = new Set([...grantableCapabilities(user), ...sanitizeCapabilities(existing.capabilities)]);
  if (caps.some((c) => !allowed.has(c))) return { error: "Você não pode conceder permissões que você mesmo não possui." };

  try {
    const res = await db
      .update(roles)
      .set({ name: name.data, capabilities: caps })
      .where(and(eq(roles.id, id), eq(roles.companyId, user.companyId)))
      .returning({ id: roles.id });
    if (res.length === 0) return { error: "Papel não encontrado." };
  } catch {
    return { error: "Já existe um papel com esse nome." };
  }

  await logAudit(user, {
    action: "role.update",
    targetType: "role",
    targetLabel: name.data,
    detail: `Atualizou o papel "${name.data}" (agora com ${caps.length} ${caps.length === 1 ? "permissão" : "permissões"}).`,
  });
  revalidatePath("/configuracoes/papeis");
  return { ok: true };
}

export async function deleteRole(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  const id = String(formData.get("id") ?? "");
  if (!id) return;
  // A FK em users.custom_role_id é ON DELETE SET NULL: quem usava este papel
  // volta automaticamente às permissões padrão do papel-base.
  const deleted = await db
    .delete(roles)
    .where(and(eq(roles.id, id), eq(roles.companyId, user.companyId)))
    .returning({ name: roles.name });
  if (deleted[0]) {
    await logAudit(user, {
      action: "role.delete",
      targetType: "role",
      targetLabel: deleted[0].name,
      detail: `Excluiu o papel "${deleted[0].name}".`,
    });
  }
  revalidatePath("/configuracoes/papeis");
  revalidatePath("/configuracoes/usuarios");
}

// --- Team (users) -----------------------------------------------------------

const baseRoleSchema = z.enum(roleEnum.enumValues);

// Teto de concessão para o PAPEL-BASE (espelha o de resolveCustomRole para papéis
// personalizados, INC608/1474). O papel-base também carrega um conjunto padrão de
// permissões (ver MATRIX em rbac): base "admin" concede quase tudo. Sem este teto,
// quem tem settings.view mas poucas permissões (ex.: um papel "administrativo"
// enxuto = só {settings.view} atribuído pelo dono a uma recepcionista) podia CRIAR
// ou PROMOVER uma conta para base "admin"/"manager" — permissões muito acima das
// próprias — e, no createUser, definindo a senha dessa conta, entrar como ela e
// escalar privilégio. O dono tem todas, então concede qualquer base. Retorna false
// quando o ator tentaria conceder uma permissão padrão do base que ele não possui.
function canGrantBaseRole(
  actor: Awaited<ReturnType<typeof requireUser>>,
  role: (typeof roleEnum.enumValues)[number],
): boolean {
  const grantable = new Set(grantableCapabilities(actor));
  return defaultCapabilitiesFor(role).every((c) => grantable.has(c));
}

// Resolve o customRoleId do formulário garantindo que pertence à empresa E que o
// ator pode conceder TODAS as permissões do papel (mesmo teto de createRole/
// updateRole, INC608). Sem este teto, um admin podia ATRIBUIR a outra pessoa — ou,
// ao criar usuário, a uma conta cuja senha ele mesmo define — um papel feito pelo
// dono com permissões acima das próprias (ex.: billing.manage, spec 9.3), espalhando
// privilégio por atribuição mesmo sem poder criá-lo. `keepId` isenta o papel que o
// alvo JÁ tem: trocar só os outros campos (clínica/ativo) não deve ser bloqueado.
async function resolveCustomRole(
  actor: Awaited<ReturnType<typeof requireUser>>,
  raw: FormDataEntryValue | null,
  keepId: string | null,
): Promise<{ ok: true; value: string | null } | { ok: false; reason: "invalid" | "escalate" }> {
  const v = String(raw ?? "").trim();
  if (!v) return { ok: true, value: null };
  const [owned] = await db
    .select({ id: roles.id, capabilities: roles.capabilities })
    .from(roles)
    .where(and(eq(roles.id, v), eq(roles.companyId, actor.companyId)))
    .limit(1);
  if (!owned) return { ok: false, reason: "invalid" };
  if (v !== keepId) {
    const grantable = new Set(grantableCapabilities(actor));
    const caps = sanitizeCapabilities(owned.capabilities);
    if (caps.some((c) => !grantable.has(c))) return { ok: false, reason: "escalate" };
  }
  return { ok: true, value: v };
}

// Resolve o clinicId garantindo que pertence à empresa (vazio = todas).
async function resolveClinic(
  companyId: string,
  raw: FormDataEntryValue | null,
): Promise<{ ok: true; value: string | null } | { ok: false }> {
  const v = String(raw ?? "").trim();
  if (!v) return { ok: true, value: null };
  const owned = await db
    .select({ id: clinics.id })
    .from(clinics)
    .where(and(eq(clinics.id, v), eq(clinics.companyId, companyId)))
    .limit(1);
  if (!owned[0]) return { ok: false };
  return { ok: true, value: v };
}

const createUserSchema = z.object({
  name: z.string().trim().min(2, "Informe o nome."),
  email: z.string().trim().toLowerCase().email("E-mail inválido."),
  password: z.string().min(8, "A senha deve ter ao menos 8 caracteres."),
});

export async function createUser(_prev: RoleState, formData: FormData): Promise<RoleState> {
  const user = await requireUser();
  await assertCap(user, "settings.view");

  const parsed = createUserSchema.safeParse({
    name: formData.get("name"),
    email: formData.get("email"),
    password: formData.get("password"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };

  const roleParsed = baseRoleSchema.safeParse(formData.get("role"));
  if (!roleParsed.success) return { error: "Papel-base inválido." };
  // Só um dono pode criar outro dono.
  if (roleParsed.data === "owner" && user.role !== "owner") {
    return { error: "Apenas o dono pode criar outro dono." };
  }
  // Teto do papel-base: não concede um base com permissões acima das próprias.
  if (!canGrantBaseRole(user, roleParsed.data)) {
    return { error: "Você não pode atribuir um papel com permissões que você mesmo não possui." };
  }

  const custom = await resolveCustomRole(user, formData.get("customRoleId"), null);
  if (!custom.ok) return { error: custom.reason === "escalate" ? "Você não pode atribuir um papel com permissões que você mesmo não possui." : "Papel personalizado inválido." };
  const clinic = await resolveClinic(user.companyId, formData.get("clinicId"));
  if (!clinic.ok) return { error: "Clínica inválida." };

  // Limite de assentos do plano (Fase 7 §6.2): barra criar além do teto de
  // usuários ativos, com mensagem clara e registro em auditoria.
  const seat = await seatCheck(user.companyId);
  if (!seat.ok) {
    await logAudit(user, { action: "plan.seat_blocked", targetType: "subscription", targetLabel: "usuarios", detail: `Tentou adicionar usuário acima do limite do plano (${seat.used}/${seat.limit}).` });
    return { error: seat.message };
  }

  const passwordHash = await hashPassword(parsed.data.password);

  // Insere SOB a trava de assento com recontagem (fecha a corrida do teto do plano).
  // A violação do índice único de e-mail propaga para FORA (aborta a transação) e é
  // tratada aqui — capturá-la dentro deixaria a transação abortada tentar commitar.
  let seatOver = false;
  try {
    seatOver = await underSeatCap(user.companyId, seat.limit, async (tx) => {
      await tx.insert(users).values({
        companyId: user.companyId,
        clinicId: clinic.value,
        name: parsed.data.name,
        email: parsed.data.email,
        passwordHash,
        role: roleParsed.data,
        customRoleId: custom.value,
        active: true,
      });
    });
  } catch {
    // Índice único global de e-mail.
    return { error: "Já existe uma conta com esse e-mail." };
  }
  if (seatOver) {
    const s = await seatCheck(user.companyId);
    await logAudit(user, { action: "plan.seat_blocked", targetType: "subscription", targetLabel: "usuarios", detail: `Tentou adicionar usuário acima do limite do plano (${s.used}/${s.limit}).` });
    return { error: s.message ?? "Limite de usuários do plano atingido." };
  }

  await logAudit(user, {
    action: "user.create",
    targetType: "user",
    targetLabel: parsed.data.email,
    detail: `Adicionou ${parsed.data.name} (${parsed.data.email}) como ${roleParsed.data}.`,
  });
  revalidatePath("/configuracoes/usuarios");
  return { ok: true };
}

export async function updateUser(_prev: RoleState, formData: FormData): Promise<RoleState> {
  const user = await requireUser();
  await assertCap(user, "settings.view");

  const id = String(formData.get("id") ?? "");
  if (!id) return { error: "Usuário inválido." };

  // Não deixa o próprio usuário mudar o próprio papel/acesso (evita se trancar
  // para fora). Outro administrador faz essa alteração.
  if (id === user.id) {
    return { error: "Peça a outro administrador para alterar o seu próprio acesso." };
  }

  // O alvo precisa ser da mesma empresa.
  const targetRows = await db
    .select({ id: users.id, role: users.role, name: users.name, email: users.email, active: users.active, customRoleId: users.customRoleId })
    .from(users)
    .where(and(eq(users.id, id), eq(users.companyId, user.companyId)))
    .limit(1);
  const target = targetRows[0];
  if (!target) return { error: "Usuário não encontrado." };

  const roleParsed = baseRoleSchema.safeParse(formData.get("role"));
  if (!roleParsed.success) return { error: "Papel-base inválido." };

  // Mexer num dono, ou promover alguém a dono, é exclusivo de um dono.
  if ((target.role === "owner" || roleParsed.data === "owner") && user.role !== "owner") {
    return { error: "Apenas o dono pode gerenciar a conta de um dono." };
  }
  // Teto do papel-base na edição: só barra quando o base MUDA (promover/trocar),
  // isentando manter o que o alvo já tem — espelha o keepId de resolveCustomRole,
  // para que ajustar só clínica/ativo não seja bloqueado. Fecha a promoção a um
  // base acima das permissões do próprio ator.
  if (roleParsed.data !== target.role && !canGrantBaseRole(user, roleParsed.data)) {
    return { error: "Você não pode atribuir um papel com permissões que você mesmo não possui." };
  }

  const custom = await resolveCustomRole(user, formData.get("customRoleId"), target.customRoleId ?? null);
  if (!custom.ok) return { error: custom.reason === "escalate" ? "Você não pode atribuir um papel com permissões que você mesmo não possui." : "Papel personalizado inválido." };
  const clinic = await resolveClinic(user.companyId, formData.get("clinicId"));
  if (!clinic.ok) return { error: "Clínica inválida." };
  const active = String(formData.get("active") ?? "") === "on";

  // Reativar uma conta (inativa -> ativa) também consome um assento: barra se o
  // plano já está no teto (Fase 7 §6.2). Pré-checagem para falha rápida; a decisão
  // autoritativa (sob trava + recontagem) acontece junto do update, abaixo.
  const reactivating = active && !target.active;
  let seatLimit = 0;
  if (reactivating) {
    const seat = await seatCheck(user.companyId);
    seatLimit = seat.limit;
    if (!seat.ok) {
      await logAudit(user, { action: "plan.seat_blocked", targetType: "user", targetLabel: target.email, detail: `Tentou reativar ${target.name} acima do limite do plano (${seat.used}/${seat.limit}).` });
      return { error: seat.message };
    }
  }

  // Redefinição de senha opcional: só mexe na senha se um valor for informado.
  const rawPassword = String(formData.get("password") ?? "");
  let newHash: string | null = null;
  if (rawPassword) {
    if (rawPassword.length < 8) {
      return { error: "A nova senha deve ter ao menos 8 caracteres." };
    }
    newHash = await hashPassword(rawPassword);
  }

  const setValues = {
    role: roleParsed.data,
    customRoleId: custom.value,
    clinicId: clinic.value,
    active,
    // Redefinir a senha derruba as sessões do membro na MESMA escrita (bump de
    // tokenVersion), não num revokeSessions separado depois. Antes eram duas UPDATEs
    // na linha do alvo (senha; depois tokenVersion); se a 2a falhasse entre elas, a
    // senha mudava mas as sessões antigas seguiam válidas — exatamente o que um reset
    // feito por admin deve matar (ex.: cortar o acesso de uma conta comprometida ou
    // de quem saiu). Mesma atomicidade do changeOwnPassword. No-op sem troca de senha.
    ...(newHash ? { passwordHash: newHash, tokenVersion: sql`${users.tokenVersion} + 1` } : {}),
  };
  const whereUser = and(eq(users.id, id), eq(users.companyId, user.companyId));

  if (reactivating) {
    // Reativação consome assento: aplica SOB a trava por empresa com recontagem, na
    // MESMA transação (serializa com createUser e outras reativações). Se outro
    // pedido encheu o teto entre a pré-checagem e aqui, barra sem reativar.
    const seatOver = await underSeatCap(user.companyId, seatLimit, async (tx) => {
      await tx.update(users).set(setValues).where(whereUser);
    });
    if (seatOver) {
      const s = await seatCheck(user.companyId);
      await logAudit(user, { action: "plan.seat_blocked", targetType: "user", targetLabel: target.email, detail: `Tentou reativar ${target.name} acima do limite do plano (${s.used}/${s.limit}).` });
      return { error: s.message ?? "Limite de usuários do plano atingido." };
    }
  } else {
    await db.update(users).set(setValues).where(whereUser);
  }

  // Inativou a conta (ativa -> inativa): devolve à equipe o trabalho em aberto
  // que estava atribuído a ela, senão conversas e tarefas ficam penduradas num
  // dono que não entra mais no sistema e somem das filas (ver releaseUserWork).
  let released = { conversations: 0, tasks: 0 };
  if (!active && target.active) {
    released = await releaseUserWork(user.companyId, id);
  }

  await logAudit(user, {
    action: "user.update",
    targetType: "user",
    targetLabel: target.email,
    detail: `Atualizou o acesso de ${target.name}: cargo ${roleParsed.data}${
      custom.value ? ", com papel personalizado" : ""
    }${active ? "" : ", conta inativada"}${
      !active && (released.conversations > 0 || released.tasks > 0)
        ? ` (devolveu à fila ${released.conversations} conversa(s) e ${released.tasks} tarefa(s))`
        : ""
    }.`,
  });
  if (newHash) {
    // A senha mudou: as sessões ativas do membro já caíram no UPDATE acima
    // (tokenVersion++ na mesma escrita do passwordHash) — sem revokeSessions extra.
    await logAudit(user, {
      action: "auth.password_reset",
      targetType: "user",
      targetLabel: target.email,
      detail: `Redefiniu a senha de ${target.name}.`,
    });
  }
  revalidatePath("/configuracoes/usuarios");
  return { ok: true };
}
