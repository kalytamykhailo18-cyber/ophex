"use server";

import { z } from "zod";
import bcrypt from "bcryptjs";
import { randomUUID } from "crypto";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { whatsappChannels, clinics, teams } from "@/db/schema";
import { requireUser, assertCap } from "@/lib/guard";
import { canManageIntegrations, last4 } from "@/lib/integrations";
import { encryptSecret } from "@/lib/secrets";
import { providerVerify } from "@/lib/whatsapp/provider";
import { logAudit } from "@/lib/audit";

const base = "/configuracoes/whatsapp";
const ret = (err?: string) => redirect(`${base}${err ? `?err=${err}` : "?ok=1"}`);

async function guard() {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  if (!canManageIntegrations(user.role)) redirect("/sem-permissao");
  return user;
}

const connectSchema = z.object({
  label: z.string().trim().min(2, "label").max(60),
  mode: z.enum(["sandbox", "live"]),
  clinicId: z.string().uuid().optional(),
  displayPhone: z.string().trim().max(40).optional(),
  phoneNumberId: z.string().trim().max(80).optional(),
  wabaId: z.string().trim().max(80).optional(),
  token: z.string().trim().max(400).optional(),
});

// Conecta um novo número oficial de WhatsApp (Meta Cloud API). No sandbox, basta
// um rótulo e um telefone de exibição; no live, exige phone_number_id + token.
export async function connectChannel(formData: FormData): Promise<void> {
  const user = await guard();
  const parsed = connectSchema.safeParse({
    label: formData.get("label"),
    mode: formData.get("mode") === "live" ? "live" : "sandbox",
    clinicId: formData.get("clinicId") || undefined,
    displayPhone: formData.get("displayPhone")?.toString().trim() || undefined,
    phoneNumberId: formData.get("phoneNumberId")?.toString().trim() || undefined,
    wabaId: formData.get("wabaId")?.toString().trim() || undefined,
    token: formData.get("token")?.toString().trim() || undefined,
  });
  if (!parsed.success) return ret("dados");
  const d = parsed.data;

  // Clínica (opcional) precisa ser da empresa.
  let clinicId: string | null = null;
  if (d.clinicId) {
    const c = await db.select({ id: clinics.id }).from(clinics).where(and(eq(clinics.id, d.clinicId), eq(clinics.companyId, user.companyId))).limit(1);
    if (!c[0]) return ret("clinica");
    clinicId = c[0].id;
  }

  if (d.mode === "live" && (!d.phoneNumberId || !d.token)) return ret("live");

  // Rótulo único por empresa.
  const dup = await db.select({ id: whatsappChannels.id }).from(whatsappChannels).where(and(eq(whatsappChannels.companyId, user.companyId), eq(whatsappChannels.label, d.label))).limit(1);
  if (dup[0]) return ret("rotulo");

  const verify = await providerVerify({ mode: d.mode, phoneNumberId: d.phoneNumberId ?? null, accessToken: d.token ?? null });

  // O índice único (empresa, rótulo) é checado acima (dup), mas a pré-checagem é
  // read-then-insert: dois "Conectar" simultâneos com o MESMO rótulo passam os dois
  // pela checagem e só o 2o insert viola o índice. Sem este catch, a corrida (ou um
  // POST forjado) estourava um 500 em vez do aviso amigável de rótulo repetido —
  // mesma classe que o createTeam (INC700) trata. Só o 23505 (unique_violation) vira
  // "rotulo"; qualquer outro erro sobe para não mascarar falha real como duplicidade.
  try {
    await db.insert(whatsappChannels).values({
      companyId: user.companyId,
      clinicId,
      label: d.label,
      mode: d.mode,
      phoneNumberId: d.phoneNumberId ?? null,
      displayPhone: d.displayPhone ?? (d.mode === "sandbox" ? "+55 62 90000-0000" : null),
      wabaId: d.wabaId ?? null,
      accessTokenLast4: d.token ? last4(d.token) : null,
      accessTokenHash: d.token ? await bcrypt.hash(d.token, 8) : null,
      accessTokenEnc: d.token ? encryptSecret(d.token) : null,
      verifyToken: randomUUID().replace(/-/g, "").slice(0, 24),
      status: verify.ok ? "connected" : "error",
      statusDetail: verify.detail,
      connectedAt: verify.ok ? new Date() : null,
    });
  } catch (e) {
    if (e && typeof e === "object" && (e as { code?: string }).code === "23505") return ret("rotulo");
    throw e;
  }

  await logAudit(user, { action: "whatsapp.channel.connect", targetType: "whatsapp_channel", targetLabel: d.label, detail: `Conectou um número de WhatsApp "${d.label}" (${d.mode}).` });
  revalidatePath(base);
  ret();
}

const idSchema = z.object({ id: z.string().uuid() });

// Define quem (setor/equipe) atende o número dentro e fora do horário comercial
// (§4.5). "" = cai na fila geral da empresa. AI/chatbot vem na Fase 3.
const routingSchema = z.object({
  id: z.string().uuid(),
  businessTeamId: z.string().uuid().optional().nullable(),
  afterTeamId: z.string().uuid().optional().nullable(),
});
export async function setChannelRouting(formData: FormData): Promise<void> {
  const user = await guard();
  const parsed = routingSchema.safeParse({
    id: formData.get("id"),
    businessTeamId: formData.get("businessTeamId") || undefined,
    afterTeamId: formData.get("afterTeamId") || undefined,
  });
  if (!parsed.success) return ret("dados");
  const d = parsed.data;

  const ch = await db.select({ id: whatsappChannels.id, label: whatsappChannels.label }).from(whatsappChannels).where(and(eq(whatsappChannels.id, d.id), eq(whatsappChannels.companyId, user.companyId))).limit(1);
  if (!ch[0]) return;

  // Os setores precisam ser da empresa; senão, viram nulos (fila geral).
  const validTeam = async (teamId: string | null | undefined) => {
    if (!teamId) return null;
    const t = await db.select({ id: teams.id }).from(teams).where(and(eq(teams.id, teamId), eq(teams.companyId, user.companyId))).limit(1);
    return t[0]?.id ?? null;
  };
  const businessTeamId = await validTeam(d.businessTeamId);
  const afterTeamId = await validTeam(d.afterTeamId);

  await db.update(whatsappChannels).set({ businessTeamId, afterTeamId }).where(eq(whatsappChannels.id, ch[0].id));
  await logAudit(user, { action: "whatsapp.channel.routing", targetType: "whatsapp_channel", targetLabel: ch[0].label, detail: `Ajustou o roteamento do número "${ch[0].label}".` });
  revalidatePath(base);
  ret();
}

// Testa a conexão de um canal e atualiza o status.
export async function testChannel(formData: FormData): Promise<void> {
  const user = await guard();
  const parsed = idSchema.safeParse({ id: formData.get("id") });
  if (!parsed.success) return;
  const rows = await db.select().from(whatsappChannels).where(and(eq(whatsappChannels.id, parsed.data.id), eq(whatsappChannels.companyId, user.companyId))).limit(1);
  const c = rows[0];
  if (!c) return;
  const verify = await providerVerify({ mode: c.mode, phoneNumberId: c.phoneNumberId, accessToken: null });
  await db.update(whatsappChannels).set({ status: verify.ok ? "connected" : "error", statusDetail: verify.detail, connectedAt: verify.ok ? (c.connectedAt ?? new Date()) : c.connectedAt }).where(eq(whatsappChannels.id, c.id));
  await logAudit(user, { action: "whatsapp.channel.test", targetType: "whatsapp_channel", targetLabel: c.label, detail: `Testou o número "${c.label}": ${verify.ok ? "ok" : "falha"}.` });
  revalidatePath(base);
  ret();
}

// Desconecta (remove) um canal.
export async function disconnectChannel(formData: FormData): Promise<void> {
  const user = await guard();
  const parsed = idSchema.safeParse({ id: formData.get("id") });
  if (!parsed.success) return;
  // Reivindica a remoção com DELETE ... RETURNING e audita só quando uma linha foi de
  // fato apagada (id válido no escopo), como deleteRoom/deleteTimeBlock/deleteHoliday.
  // O select-then-delete-then-audit antigo gravava um "Desconectou o número" falso num
  // duplo-clique/POST forjado: os dois liam a linha e ambos auditavam, mas o 2o DELETE
  // nao apagava nada. O perdedor casa 0 linhas e sai sem auditar.
  const removed = await db
    .delete(whatsappChannels)
    .where(and(eq(whatsappChannels.id, parsed.data.id), eq(whatsappChannels.companyId, user.companyId)))
    .returning({ label: whatsappChannels.label });
  if (!removed[0]) return;
  await logAudit(user, { action: "whatsapp.channel.disconnect", targetType: "whatsapp_channel", targetLabel: removed[0].label, detail: `Desconectou o número "${removed[0].label}".` });
  revalidatePath(base);
  ret();
}
