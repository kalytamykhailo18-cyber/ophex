import Link from "next/link";
import { and, asc, eq, isNull, ne } from "drizzle-orm";
import { db } from "@/db";
import { patients, users, services } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { listWaitlist } from "@/lib/waitlist";
import { removeFromWaitlist } from "@/lib/actions/waitlist";
import { formatPhone } from "@/lib/format";
import { waLink, waitlistOfferMessage } from "@/lib/whatsapp";
import PageHeader from "@/components/PageHeader";
import WaitlistForm from "@/components/agenda/WaitlistForm";
import ConfirmSubmitButton from "@/components/ui/ConfirmSubmitButton";
import LinkPending from "@/components/ui/LinkPending";
import { IconCalendar, IconPhone } from "@/components/icons";

// createdAt (entrada na fila) é um instante REAL: formata a data no fuso da
// clínica (Brasília), senão perto da meia-noite o dia do calendário sai errado
// (ex.: entrou 25/12 22:00 BRT = 26/12 01:00 UTC apareceria como 26/12).
const dateFmt = (d: Date) => d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "America/Sao_Paulo" });
// upcomingApptAt é horário de CONSULTA (flutuante): renderiza SEM timeZone para
// bater com a agenda (mesma convenção do INC351). NÃO adicionar timeZone aqui.
const dateTimeFmt = (d: Date) => d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

export const metadata = { title: "Lista de espera" };

export default async function WaitlistPage() {
  const user = await requireUser();
  await requireCap(user, "agenda.view");

  const [entries, patientOpts, doctors, serviceOpts] = await Promise.all([
    listWaitlist(user),
    db
      .select({ id: patients.id, name: patients.name })
      .from(patients)
      // Só contatos ativos na lista de espera: arquivado/anonimizado (LGPD) não entram
      // na fila de agendamento (paridade com o seletor da agenda e com addToWaitlist).
      .where(and(tenantFilter(user, patients.companyId, patients.clinicId), isNull(patients.archivedAt), ne(patients.lgpdStatus, "anonymized")))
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
      <PageHeader Icon={IconCalendar} iconColor="#2563eb" title="Lista de espera" subtitle="Contatos aguardando uma vaga mais cedo">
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
              {entries.map((e) => {
                const offerLink = waLink(e.patientPhone, waitlistOfferMessage({ patientName: e.patientName, clinicName: e.clinicName, serviceName: e.serviceName }));
                return (
                <li key={e.id} className="card card-pad">
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link href={`/pacientes/${e.patientId}`} className="link font-semibold">{e.patientName}</Link>
                        {e.patientPhone ? <span className="text-xs text-faint">{formatPhone(e.patientPhone)}</span> : null}
                      </div>
                      <div className="mt-0.5 text-sm text-muted">
                        {e.serviceName ? <span className="font-medium text-ink">{e.serviceName}</span> : "Sem serviço definido"}
                        {e.doctorName ? ` · ${e.doctorName}` : " · qualquer profissional"}
                      </div>
                      {e.preference ? <div className="mt-0.5 text-xs text-faint">Prefere: {e.preference}</div> : null}
                      {e.note ? <div className="mt-0.5 text-xs text-faint">{e.note}</div> : null}
                      <div className="mt-0.5 text-[11px] text-faint">Na fila desde {dateFmt(e.createdAt)}</div>
                      {e.upcomingApptAt ? (
                        <div className="mt-1.5 inline-flex items-center gap-1 rounded-md bg-warn-50 px-2 py-1 text-[11px] text-warn" data-waitlist-booked={e.id}>
                          Já tem consulta em {dateTimeFmt(e.upcomingApptAt)}.
                          <Link href={`/agenda/${e.upcomingApptId}`} className="link-inherit">ver</Link>
                        </div>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 flex-col gap-2">
                      <Link href={`/agenda?espera=${e.id}`} className="btn btn-sm btn-primary w-full">Agendar<LinkPending /></Link>
                      {offerLink ? (
                        <a href={offerLink} target="_blank" rel="noopener noreferrer" className="btn btn-sm btn-wa w-full" data-waitlist-offer={e.id}>
                          <IconPhone className="h-4 w-4" /> Avisar vaga
                        </a>
                      ) : (
                        <span className="inline-flex w-full items-center justify-center gap-1 rounded-md border border-dashed border-line px-2 py-1.5 text-[11px] text-faint" title="Cadastre um telefone no perfil do paciente para avisar pelo WhatsApp" data-waitlist-nophone={e.id}>
                          <IconPhone className="h-3.5 w-3.5" /> Sem telefone
                        </span>
                      )}
                      <ConfirmSubmitButton
                        action={removeFromWaitlist}
                        fields={{ id: e.id }}
                        triggerLabel="Remover"
                        triggerClassName="btn btn-sm btn-danger-ghost w-full"
                        triggerProps={{ "data-waitlist-remove": e.id }}
                        title="Remover da lista de espera?"
                        description={`${e.patientName} perderá o lugar na fila. Esta ação não pode ser desfeita.`}
                        confirmLabel="Remover"
                        successMessage={`${e.patientName} removido da lista de espera.`}
                      />
                    </div>
                  </div>
                </li>
                );
              })}
            </ul>
          )}
        </div>

        <div>
          <div className="card card-pad">
            <div className="mb-3 flex items-center gap-2">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg" style={{ backgroundColor: "#2563eb1a", color: "#2563eb" }}><IconCalendar className="h-4 w-4" /></span>
              <h2 className="text-sm font-semibold text-ink">Adicionar à lista</h2>
            </div>
            <WaitlistForm patients={patientOpts} doctors={doctors} services={serviceOpts} />
          </div>
        </div>
      </div>
    </div>
  );
}
