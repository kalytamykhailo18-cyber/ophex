import Link from "next/link";
import { redirect } from "next/navigation";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { services, serviceProfessionals, users } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import PageHeader from "@/components/PageHeader";
import { ServiceForm, ServiceRow, type Service, type Doctor } from "@/components/configuracoes/ServiceForms";

export const metadata = { title: "Serviços" };

export default async function ServicosPage() {
  const user = await requireUser();
  await requireCap(user, "agenda.view");
  // Catálogo de serviços é ação de gestão (spec 14.6: admin/manager).
  if (!(user.role === "owner" || user.role === "admin" || user.role === "manager")) {
    redirect("/sem-permissao");
  }

  const [doctors, list, links] = await Promise.all([
    db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(and(eq(users.companyId, user.companyId), eq(users.role, "doctor"), eq(users.active, true), tenantFilter(user, users.companyId, users.clinicId)))
      .orderBy(asc(users.name)),
    db
      .select({
        id: services.id,
        name: services.name,
        category: services.category,
        durationMin: services.durationMin,
        priceCents: services.priceCents,
        insurancePriceCents: services.insurancePriceCents,
        prepayRule: services.prepayRule,
        requiresConsent: services.requiresConsent,
        active: services.active,
      })
      .from(services)
      .where(eq(services.companyId, user.companyId))
      .orderBy(asc(services.name)),
    db
      .select({ serviceId: serviceProfessionals.serviceId, doctorId: serviceProfessionals.doctorId })
      .from(serviceProfessionals)
      .innerJoin(services, eq(serviceProfessionals.serviceId, services.id))
      .where(eq(services.companyId, user.companyId)),
  ]);

  const assignedBy = new Map<string, string[]>();
  for (const l of links) {
    const arr = assignedBy.get(l.serviceId) ?? [];
    arr.push(l.doctorId);
    assignedBy.set(l.serviceId, arr);
  }

  // Agrupa por categoria (nulo = "Sem categoria"), categorias em ordem alfabética.
  const groups = new Map<string, Service[]>();
  for (const s of list as Service[]) {
    const key = s.category ?? "Sem categoria";
    const arr = groups.get(key) ?? [];
    arr.push(s);
    groups.set(key, arr);
  }
  const categories = [...groups.keys()].sort((a, b) => a.localeCompare(b, "pt-BR"));

  return (
    <div>
      <PageHeader backHref="/configuracoes" backLabel="Administração" title="Serviços e procedimentos" subtitle="O que a clínica oferece, a duração, o preço e a regra de pagamento.">
        <Link href="/agenda" className="btn btn-outline">Ir para a agenda</Link>
      </PageHeader>

      <div className="grid gap-5 lg:grid-cols-3">
        <div className="stagger-cards lg:col-span-2 space-y-5">
          {list.length === 0 ? (
            <p className="card card-pad text-sm text-muted">Nenhum serviço cadastrado. Crie o primeiro no formulário ao lado.</p>
          ) : (
            categories.map((cat) => (
              <div key={cat} className="card card-pad">
                <h2 className="section-title mb-3">{cat}</h2>
                <ul className="space-y-2">
                  {groups.get(cat)!.map((s) => (
                    <ServiceRow key={s.id} service={s} doctors={doctors as Doctor[]} assigned={assignedBy.get(s.id) ?? []} />
                  ))}
                </ul>
              </div>
            ))
          )}
        </div>

        <div>
          <div className="card card-pad">
            <h2 className="section-title mb-1">Novo serviço</h2>
            <p className="mb-3 text-xs text-muted">Alterar um preço não muda cobranças já emitidas; vale para novos agendamentos.</p>
            <ServiceForm doctors={doctors as Doctor[]} />
          </div>
        </div>
      </div>
    </div>
  );
}
