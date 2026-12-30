import Link from "next/link";
import { redirect } from "next/navigation";
import { and, asc, eq, gte } from "drizzle-orm";
import { db } from "@/db";
import { users, services, serviceProfessionals, availabilityRules, appointments } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { hasCap } from "@/lib/rbac";
import { saoPauloWallNow } from "@/lib/tz";
import PageHeader from "@/components/PageHeader";
import { PlanUpgradeLink } from "@/components/PlanUpgradeLink";
import { ProfessionalForm, ProfessionalDeactivate } from "@/components/configuracoes/ProfessionalForms";
import { reactivateProfessional } from "@/lib/actions/professionals";
import { SubmitButton } from "@/components/ui/SubmitButton";

export const metadata = { title: "Profissionais" };

export default async function ProfissionaisPage({ searchParams }: { searchParams: Promise<{ err?: string }> }) {
  const { err } = await searchParams;
  const user = await requireUser();
  await requireCap(user, "agenda.view");
  // Gestão de profissionais é owner/admin (spec 14.7).
  if (!(user.role === "owner" || user.role === "admin")) {
    redirect("/sem-permissao");
  }
  const canUpgrade = hasCap(user.capabilities, "billing.manage");

  const [doctors, serviceList, links, availRows, futureRows] = await Promise.all([
    db
      .select({ id: users.id, name: users.name, email: users.email, active: users.active, specialty: users.specialty, registration: users.registration, agendaColor: users.agendaColor })
      .from(users)
      .where(and(eq(users.companyId, user.companyId), eq(users.role, "doctor"), tenantFilter(user, users.companyId, users.clinicId)))
      .orderBy(asc(users.name)),
    db
      .select({ id: services.id, name: services.name })
      .from(services)
      .where(and(eq(services.companyId, user.companyId), eq(services.active, true)))
      .orderBy(asc(services.name)),
    db
      .select({ serviceId: serviceProfessionals.serviceId, doctorId: serviceProfessionals.doctorId })
      .from(serviceProfessionals)
      .innerJoin(services, eq(serviceProfessionals.serviceId, services.id))
      .where(eq(services.companyId, user.companyId)),
    db
      .select({ doctorId: availabilityRules.doctorId })
      .from(availabilityRules)
      .where(tenantFilter(user, availabilityRules.companyId, availabilityRules.clinicId)),
    db
      .select({ doctorId: appointments.doctorId, status: appointments.status })
      .from(appointments)
      .where(and(gte(appointments.startsAt, saoPauloWallNow()), tenantFilter(user, appointments.companyId, appointments.clinicId))),
  ]);

  const servicesByDoctor = new Map<string, string[]>();
  for (const l of links) {
    const arr = servicesByDoctor.get(l.doctorId) ?? [];
    arr.push(l.serviceId);
    servicesByDoctor.set(l.doctorId, arr);
  }
  const hasAvailability = new Set(availRows.map((r) => r.doctorId).filter(Boolean) as string[]);
  const futureCount = new Map<string, number>();
  for (const r of futureRows) {
    if (!r.doctorId || r.status === "canceled") continue;
    futureCount.set(r.doctorId, (futureCount.get(r.doctorId) ?? 0) + 1);
  }
  const activeDoctors = doctors.filter((d) => d.active);
  const serviceNameById = new Map(serviceList.map((s) => [s.id, s.name]));

  return (
    <div className="stagger">
      <PageHeader backHref="/configuracoes" backLabel="Administração" title="Profissionais" subtitle="Quem atende, o que realizam e como aparecem na agenda.">
        <Link href="/configuracoes/usuarios" className="btn btn-outline">Adicionar pela Equipe</Link>
      </PageHeader>

      {err === "limite" ? (
        <div role="alert" data-reactivate-error className="anim-pop card card-pad mb-5 border-danger/40 bg-danger/5 text-sm text-danger">
          Limite de usuários do plano atingido. Para reativar este profissional, desative outro usuário ativo ou{" "}
          <PlanUpgradeLink canUpgrade={canUpgrade} className="link font-semibold text-danger underline">faça upgrade do plano</PlanUpgradeLink>
          {canUpgrade ? "." : " (peça a quem cuida da assinatura da clínica)."}
        </div>
      ) : null}

      {err === "conflito" ? (
        <div role="alert" data-reassign-conflict className="anim-pop card card-pad mb-5 border-danger/40 bg-danger/5 text-sm text-danger">
          Não foi possível reatribuir as consultas: ao menos uma conflita com a agenda do profissional de destino (horário ocupado, bloqueado ou fora da agenda dele). Escolha outro profissional de destino, ajuste a agenda dele, ou use a opção de cancelar as consultas. O profissional segue ativo.
        </div>
      ) : null}

      {doctors.length === 0 ? (
        <p className="card card-pad text-sm text-muted">
          Nenhum profissional cadastrado. Convide uma pessoa com o cargo &quot;Médico&quot; em <Link href="/configuracoes/usuarios" className="link">Equipe</Link>.
        </p>
      ) : (
        <div className="stagger-cards space-y-5">
          {doctors.map((d) => {
            const assigned = servicesByDoctor.get(d.id) ?? [];
            const bookableReasons: string[] = [];
            if (!hasAvailability.has(d.id)) bookableReasons.push("sem disponibilidade");
            if (assigned.length === 0) bookableReasons.push("sem serviços");
            const bookable = bookableReasons.length === 0;
            const others = activeDoctors.filter((o) => o.id !== d.id).map((o) => ({ id: o.id, name: o.name }));

            return (
              <div key={d.id} className={`card card-pad ${d.active ? "" : "opacity-70"}`}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-block h-3 w-3 rounded-full" style={{ backgroundColor: d.agendaColor ?? "#22385D" }} aria-hidden />
                      <span className="font-semibold text-ink">{d.name}</span>
                      {!d.active ? <span className="badge badge-muted">Inativo</span> : bookable ? <span className="badge badge-success"><span className="dot" /> Agendável</span> : <span className="badge badge-warn"><span className="dot" /> Ainda não agendável</span>}
                    </div>
                    <div className="mt-0.5 text-xs text-faint">
                      {[d.specialty, d.registration, d.email].filter(Boolean).join(" · ")}
                    </div>
                    <div className="mt-1 text-sm text-muted">
                      {assigned.length > 0 ? assigned.map((id) => serviceNameById.get(id)).filter(Boolean).join(", ") : "Nenhum serviço atribuído"}
                    </div>
                    {!bookable && d.active ? (
                      <p className="mt-1 text-xs text-warn">Ainda não agendável: {bookableReasons.join(" e ")}.</p>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Link href={`/configuracoes/disponibilidade?doctor=${d.id}`} className="btn btn-sm btn-outline">Disponibilidade</Link>
                    {d.active ? (
                      <ProfessionalDeactivate doctorId={d.id} futureCount={futureCount.get(d.id) ?? 0} others={others} />
                    ) : (
                      <form action={reactivateProfessional} className="inline">
                        <input type="hidden" name="doctorId" value={d.id} />
                        <SubmitButton className="btn btn-sm btn-ghost" pendingLabel="Reativando...">Reativar</SubmitButton>
                      </form>
                    )}
                  </div>
                </div>

                {d.active ? (
                  <div className="mt-4 border-t border-line pt-4">
                    <ProfessionalForm
                      doctorId={d.id}
                      specialty={d.specialty}
                      registration={d.registration}
                      agendaColor={d.agendaColor}
                      services={serviceList}
                      assigned={assigned}
                    />
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
