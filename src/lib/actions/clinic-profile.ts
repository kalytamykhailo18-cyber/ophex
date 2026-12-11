"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { clinics } from "@/db/schema";
import { requireUser, assertCap } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { isHexColor, isLogoUrl, TIMEZONES, LANGUAGES, validateDay, WEEKDAYS } from "@/lib/clinic-profile";
import type { BusinessHours, DayHours } from "@/db/schema";
import type { CurrentUser } from "@/lib/auth";

const base = "/configuracoes/clinica";

// Carrega a clínica no escopo do usuário (mesma empresa; se preso a uma clínica,
// só a dele). Devolve null quando fora de alcance.
async function loadClinic(user: CurrentUser, clinicId: string) {
  if (user.clinicId && user.clinicId !== clinicId) return null;
  const [c] = await db.select().from(clinics).where(and(eq(clinics.id, clinicId), eq(clinics.companyId, user.companyId))).limit(1);
  return c ?? null;
}
const ret = (clinicId: string, err?: string) => redirect(`${base}?clinic=${clinicId}${err ? `&err=${err}` : ""}`);

export async function updateClinicProfile(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  const clinicId = String(formData.get("clinicId") ?? "");
  const c = await loadClinic(user, clinicId);
  if (!c) return;

  const name = String(formData.get("name") ?? "").trim().slice(0, 160);
  const brandColor = String(formData.get("brandColor") ?? "").trim();
  const logoUrl = String(formData.get("logoUrl") ?? "").trim();
  const addressText = String(formData.get("addressText") ?? "").trim().slice(0, 300);
  const phone = String(formData.get("phone") ?? "").trim().slice(0, 40);
  const email = String(formData.get("email") ?? "").trim().slice(0, 160);
  const website = String(formData.get("website") ?? "").trim().slice(0, 200);
  const timezone = String(formData.get("timezone") ?? "");
  const language = String(formData.get("language") ?? "");

  if (!name) return ret(clinicId, "profile");
  if (brandColor && !isHexColor(brandColor)) return ret(clinicId, "color");
  if (logoUrl && !isLogoUrl(logoUrl)) return ret(clinicId, "logo");
  if (!TIMEZONES.some((t) => t.value === timezone)) return ret(clinicId, "profile");
  if (!LANGUAGES.some((l) => l.value === language)) return ret(clinicId, "profile");

  const tzChanged = timezone !== c.timezone;
  await db
    .update(clinics)
    .set({ name, brandColor: brandColor || null, logoUrl: logoUrl || null, addressText: addressText || null, phone: phone || null, email: email || null, website: website || null, timezone, language })
    .where(eq(clinics.id, clinicId));
  await logAudit(user, {
    action: "clinic.profile.update",
    targetType: "clinic",
    targetId: clinicId,
    targetLabel: name,
    detail: `Atualizou o perfil da clínica "${name}"${tzChanged ? `; fuso alterado para ${timezone} (afeta como horários aparecem e quando os lembretes disparam)` : ""}.`,
  });
  revalidatePath(base);
  ret(clinicId);
}

export async function saveBusinessHours(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  const clinicId = String(formData.get("clinicId") ?? "");
  const c = await loadClinic(user, clinicId);
  if (!c) return;

  const hours: BusinessHours = {};
  for (const d of WEEKDAYS) {
    const closed = String(formData.get(`d${d.key}_closed`) ?? "") === "on";
    const open = String(formData.get(`d${d.key}_open`) ?? "08:00");
    const close = String(formData.get(`d${d.key}_close`) ?? "18:00");
    const bs = String(formData.get(`d${d.key}_breakStart`) ?? "").trim();
    const be = String(formData.get(`d${d.key}_breakEnd`) ?? "").trim();
    const day: DayHours = { closed, open, close };
    if (bs || be) { day.breakStart = bs; day.breakEnd = be; }
    if (validateDay(day)) return ret(clinicId, "hours"); // bloqueia config inválida com motivo
    hours[d.key] = day;
  }

  await db.update(clinics).set({ businessHours: hours }).where(eq(clinics.id, clinicId));
  await logAudit(user, { action: "clinic.hours.update", targetType: "clinic", targetId: clinicId, targetLabel: c.name, detail: `Atualizou o horário de funcionamento da clínica "${c.name}".` });
  revalidatePath(base);
  ret(clinicId);
}

// Gera um slug estável e legível para a página pública a partir do nome da
// clínica, com um sufixo curto aleatório para garantir unicidade.
function makeSlug(name: string): string {
  const stem = name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "clinica";
  return `${stem}-${Math.random().toString(36).slice(2, 8)}`;
}

export async function togglePublicPage(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  const clinicId = String(formData.get("clinicId") ?? "");
  const field = String(formData.get("field") ?? "");
  const c = await loadClinic(user, clinicId);
  if (!c || (field !== "booking" && field !== "payment" && field !== "autoconfirm")) return;

  if (field === "booking") {
    const next = !c.publicBooking;
    // Ao ativar pela primeira vez, garante um slug público estável.
    const slug = next && !c.publicSlug ? makeSlug(c.name) : c.publicSlug;
    await db.update(clinics).set({ publicBooking: next, publicSlug: slug }).where(eq(clinics.id, clinicId));
    await logAudit(user, { action: "clinic.public.toggle", targetType: "clinic", targetId: clinicId, targetLabel: c.name, detail: `${next ? "Ativou" : "Desativou"} o agendamento online (página pública) da clínica "${c.name}".` });
  } else if (field === "autoconfirm") {
    const next = !c.onlineAutoConfirm;
    await db.update(clinics).set({ onlineAutoConfirm: next }).where(eq(clinics.id, clinicId));
    await logAudit(user, { action: "clinic.public.autoconfirm", targetType: "clinic", targetId: clinicId, targetLabel: c.name, detail: `Agendamento online passou a ${next ? "confirmar automaticamente" : "exigir confirmação do balcão"} na clínica "${c.name}".` });
  } else {
    const next = !c.publicPayment;
    await db.update(clinics).set({ publicPayment: next }).where(eq(clinics.id, clinicId));
    await logAudit(user, { action: "clinic.public.toggle", targetType: "clinic", targetId: clinicId, targetLabel: c.name, detail: `${next ? "Ativou" : "Desativou"} a página pública de pagamento da clínica "${c.name}".` });
  }
  revalidatePath(base);
  ret(clinicId);
}
