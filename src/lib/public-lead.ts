import "server-only";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { clinics } from "@/db/schema";
import { tenantSuspended } from "@/lib/entitlements";

export type PublicLeadClinic = {
  id: string;
  companyId: string;
  name: string;
  brandColor: string | null;
  logoUrl: string | null;
  addressText: string | null;
  phone: string | null;
};

// Resolve a clínica da página pública de captação (/captar/<slug>) pelo slug. Só
// retorna quando a captação de leads está ativa (publicLeadForm) — independente do
// agendamento online. Inquilino suspenso não aceita novos leads (mesma regra do app
// e do agendamento público). Qualquer outro caso = null (a página mostra "indisponível").
export async function loadPublicLeadClinic(slug: string): Promise<PublicLeadClinic | null> {
  if (!slug) return null;
  const rows = await db
    .select({
      id: clinics.id,
      companyId: clinics.companyId,
      name: clinics.name,
      brandColor: clinics.brandColor,
      logoUrl: clinics.logoUrl,
      addressText: clinics.addressText,
      phone: clinics.phone,
      publicLeadForm: clinics.publicLeadForm,
    })
    .from(clinics)
    .where(eq(clinics.publicSlug, slug))
    .limit(1);
  const c = rows[0];
  if (!c || !c.publicLeadForm) return null;
  if (await tenantSuspended(c.companyId)) return null;
  return {
    id: c.id,
    companyId: c.companyId,
    name: c.name,
    brandColor: c.brandColor,
    logoUrl: c.logoUrl,
    addressText: c.addressText,
    phone: c.phone,
  };
}
