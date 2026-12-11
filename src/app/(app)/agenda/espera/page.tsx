import Link from "next/link";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { patients, users, services } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { listWaitlist } from "@/lib/waitlist";
import { removeFromWaitlist } from "@/lib/actions/waitlist";
import { formatPhone } from "@/lib/format";
import PageHeader from "@/components/PageHeader";
import WaitlistForm from "@/components/agenda/WaitlistForm";
import { IconCalendar } from "@/components/icons";

const dateFmt = (d: Date) => d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric" });

export default async function WaitlistPage() {
  const user = await requireUser();
  await requireCap(user, "agenda.view");

  const [entries, patientOpts, doctors, serviceOpts] = await Promise.all([
    listWaitlist(user),
    db
      .select({ id: patients.id, name: patients.name })
      .from(patients)
      .where(tenantFilter(user, patients.companyId, patients.clinicId))
      .orderBy(asc(patients.name)),
    db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(and(eq(users.companyId, user.companyId), eq(users.role, "doctor"), eq(users.active, true), tenantFilter(user, users.companyId, users.clinicId)))
      .orderBy(asc(users.name)),
    db
      .select({ id: services.id, name: services.name })
      .from(services)
      .where(and(eq(services.companyId, user.companyId), eq(services.active, true)))
      .orderBy(asc(services.name)),
  ]);

  return (
    <div>
      <PageHeader title="Lista de espera" subtitle="Contatos aguardando uma vaga mais cedo">
        <Link href="/agenda" className="btn btn-sm btn-outline">Voltar à agenda</Link>
      </PageHeader>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div className="lg:col-span-2">
          {entries.length === 0 ? (
            <div className="empty">
              <IconCalendar className="mb-2 h-6 w-6 text-faint" />
              <p className="text-sm font-medium text-ink">Ninguém na lista de espera</p>
              <p className="mt-1 text-xs text-muted">Adicione um contato no formulário ao lado. Quando abrir uma vaga, encaixe direto na agenda.</p>
            </div>
          ) : (
            <ul className="stagger space-y-3">
              {entries.map((e) => (
                <li key={e.id} className="card card-pad">
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link href={`/pacientes/${e.patientId}`} className="font-semibold text-ink hover:underline">{e.patientName}</Link>
                        {e.patientPhone ? <span className="text-xs text-faint">{formatPhone(e.patientPhone)}</span> : null}
                      </div>
                      <div className="mt-0.5 text-sm text-muted">
                        {e.serviceName ? <span className="font-medium text-ink">{e.serviceName}</span> : "Sem serviço definido"}
                        {e.doctorName ? ` · ${e.doctorName}` : " · qualquer profissional"}
                      </div>
                      {e.preference ? <div className="mt-0.5 text-xs text-faint">Prefere: {e.preference}</div> : null}
                      {e.note ? <div className="mt-0.5 text-xs text-faint">{e.note}</div> : null}
                      <div className="mt-0.5 text-[11px] text-faint">Na fila desde {dateFmt(e.createdAt)}</div>
                    </div>
                    <div className="flex shrink-0 flex-col gap-2">
                      <Link href={`/agenda?espera=${e.id}`} className="btn btn-sm btn-primary">Agendar</Link>
                      <form action={removeFromWaitlist}>
                        <input type="hidden" name="id" value={e.id} />
                        <button type="submit" className="btn btn-sm btn-danger-ghost w-full">Remover</button>
                      </form>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div>
          <div className="card card-pad">
            <div className="mb-3 flex items-center gap-2">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-50 text-brand"><IconCalendar className="h-4 w-4" /></span>
              <h2 className="text-sm font-semibold text-ink">Adicionar à lista</h2>
            </div>
            <WaitlistForm patients={patientOpts} doctors={doctors} services={serviceOpts} />
          </div>
        </div>
      </div>
    </div>
  );
}
