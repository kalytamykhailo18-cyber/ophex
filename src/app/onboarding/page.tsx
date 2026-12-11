import { redirect } from "next/navigation";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { companies, clinics, users, services } from "@/db/schema";
import { requireUser } from "@/lib/guard";
import { hasCap } from "@/lib/rbac";
import OnboardingWizard from "@/components/onboarding/OnboardingWizard";

export const metadata = { title: "Configuração inicial" };

export default async function OnboardingPage() {
  const user = await requireUser();
  // Só dono/admin configuram o onboarding; os demais vão ao painel.
  if (!hasCap(user.capabilities, "settings.view")) redirect("/dashboard");
  // Já concluído: nada a fazer aqui.
  if (user.onboardingComplete) redirect("/dashboard");

  const [companyRow] = await db
    .select({ name: companies.name, specialty: companies.specialty, step: companies.onboardingStep })
    .from(companies)
    .where(eq(companies.id, user.companyId))
    .limit(1);

  const [clinic] = await db
    .select({
      id: clinics.id,
      name: clinics.name,
      phone: clinics.phone,
      addressText: clinics.addressText,
      timezone: clinics.timezone,
    })
    .from(clinics)
    .where(eq(clinics.companyId, user.companyId))
    .orderBy(asc(clinics.createdAt))
    .limit(1);

  const memberRows = await db
    .select({ id: users.id, name: users.name, email: users.email, role: users.role })
    .from(users)
    .where(eq(users.companyId, user.companyId))
    .orderBy(asc(users.createdAt));

  const serviceRows = await db
    .select({ id: services.id, name: services.name, durationMin: services.durationMin, priceCents: services.priceCents })
    .from(services)
    .where(eq(services.companyId, user.companyId))
    .orderBy(asc(services.name));

  const professionals = memberRows.filter((m) => m.role === "doctor");
  const invited = memberRows.filter((m) => m.id !== user.id && m.role !== "doctor");

  return (
    <OnboardingWizard
      step={companyRow?.step ?? 0}
      ownerName={user.name}
      clinic={clinic ?? { id: "", name: companyRow?.name ?? "", phone: null, addressText: null, timezone: "America/Sao_Paulo" }}
      specialty={companyRow?.specialty ?? null}
      invited={invited}
      services={serviceRows}
      professionals={professionals}
    />
  );
}
