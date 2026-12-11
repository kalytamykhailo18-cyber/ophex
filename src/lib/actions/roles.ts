"use server";

import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { roles, users, clinics, roleEnum } from "@/db/schema";
import { requireUser, assertCap } from "@/lib/guard";
import { hashPassword, revokeSessions } from "@/lib/auth";
import { sanitizeCapabilities } from "@/lib/rbac";
import { seatCheck } from "@/lib/entitlements";
import { logAudit } from "@/lib/audit";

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

// Resolve o customRoleId do formulário garantindo que pertence à empresa.
async function resolveCustomRole(
  companyId: string,
  raw: FormDataEntryValue | null,
): Promise<{ ok: true; value: string | null } | { ok: false }> {
  const v = String(raw ?? "").trim();
  if (!v) return { ok: true, value: null };
  const owned = await db
    .select({ id: roles.id })
    .from(roles)
    .where(and(eq(roles.id, v), eq(roles.companyId, companyId)))
    .limit(1);
  if (!owned[0]) return { ok: false };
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

  const custom = await resolveCustomRole(user.companyId, formData.get("customRoleId"));
  if (!custom.ok) return { error: "Papel personalizado inválido." };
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

  try {
    await db.insert(users).values({
      companyId: user.companyId,
      clinicId: clinic.value,
      name: parsed.data.name,
      email: parsed.data.email,
      passwordHash,
      role: roleParsed.data,
      customRoleId: custom.value,
      active: true,
    });
  } catch {
    // Índice único global de e-mail.
    return { error: "Já existe uma conta com esse e-mail." };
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
    .select({ id: users.id, role: users.role, name: users.name, email: users.email, active: users.active })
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

  const custom = await resolveCustomRole(user.companyId, formData.get("customRoleId"));
  if (!custom.ok) return { error: "Papel personalizado inválido." };
  const clinic = await resolveClinic(user.companyId, formData.get("clinicId"));
  if (!clinic.ok) return { error: "Clínica inválida." };
  const active = String(formData.get("active") ?? "") === "on";

  // Reativar uma conta (inativa -> ativa) também consome um assento: barra se o
  // plano já está no teto (Fase 7 §6.2).
  if (active && !target.active) {
    const seat = await seatCheck(user.companyId);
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

  await db
    .update(users)
    .set({
      role: roleParsed.data,
      customRoleId: custom.value,
      clinicId: clinic.value,
      active,
      ...(newHash ? { passwordHash: newHash } : {}),
    })
    .where(and(eq(users.id, id), eq(users.companyId, user.companyId)));

  await logAudit(user, {
    action: "user.update",
    targetType: "user",
    targetLabel: target.email,
    detail: `Atualizou o acesso de ${target.name}: cargo ${roleParsed.data}${
      custom.value ? ", com papel personalizado" : ""
    }${active ? "" : ", conta inativada"}.`,
  });
  if (newHash) {
    // A senha mudou: derruba todas as sessões ativas do membro.
    await revokeSessions(id);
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
