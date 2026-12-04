import Link from "next/link";
import { notFound } from "next/navigation";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { patients, clinics, appointments, encounters } from "@/db/schema";
import { requireUser, tenantFilter } from "@/lib/guard";
import { waLink } from "@/lib/whatsapp";
import { STAGE_ORDER, stageLabel, stageColor, apptStatusLabel, apptStatusBadge, type Stage } from "@/lib/stages";
import { setPatientStage } from "@/lib/actions/patients";
import EncounterForm from "@/components/EncounterForm";
import AiConsult from "@/components/AiConsult";
import { IconChevron, IconPhone, IconActivity, IconCalendar } from "@/components/icons";

function initials(name: string) {
  const p = name.trim().split(/\s+/);
  return ((p[0]?.[0] ?? "") + (p[p.length - 1]?.[0] ?? "")).toUpperCase();
}

export default async function PatientPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireUser();

  const rows = await db
    .select({
      id: patients.id,
      name: patients.name,
      phone: patients.phone,
      notes: patients.notes,
      stage: patients.stage,
      source: patients.source,
      clinicName: clinics.name,
    })
    .from(patients)
    .innerJoin(clinics, eq(patients.clinicId, clinics.id))
    .where(and(eq(patients.id, id), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);

  const patient = rows[0];
  if (!patient) notFound();

  const [appts, recs] = await Promise.all([
    db
      .select({ id: appointments.id, startsAt: appointments.startsAt, status: appointments.status, reason: appointments.reason })
      .from(appointments)
      .where(and(eq(appointments.patientId, id), tenantFilter(user, appointments.companyId, appointments.clinicId)))
      .orderBy(desc(appointments.startsAt)),
    db
      .select({ id: encounters.id, happenedAt: encounters.happenedAt, complaint: encounters.complaint, notes: encounters.notes, diagnosis: encounters.diagnosis })
      .from(encounters)
      .where(and(eq(encounters.patientId, id), tenantFilter(user, encounters.companyId, encounters.clinicId)))
      .orderBy(desc(encounters.happenedAt)),
  ]);

  const wa = waLink(patient.phone, `Olá ${patient.name.split(" ")[0]}, aqui é da ${patient.clinicName}.`);
  const canWriteRecord = user.role === "doctor" || user.role === "admin" || user.role === "owner";

  return (
    <div>
      <Link href="/pacientes" className="inline-flex items-center gap-1 text-sm font-medium text-muted hover:text-brand">
        <IconChevron className="h-4 w-4 rotate-180" /> Pacientes
      </Link>

      {/* Header card */}
      <div className="card card-pad mt-3">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-center gap-4">
            <span className="avatar h-14 w-14 text-lg">{initials(patient.name)}</span>
            <div>
              <h1 className="page-title">{patient.name}</h1>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
                <span className="inline-flex items-center gap-1"><IconActivity className="h-4 w-4 text-faint" /> {patient.clinicName}</span>
                {patient.phone ? <span className="inline-flex items-center gap-1"><IconPhone className="h-4 w-4 text-faint" /> {patient.phone}</span> : null}
                {patient.source ? <span className="text-faint">origem: {patient.source}</span> : null}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className={`badge ${stageColor[patient.stage as Stage]}`}>{stageLabel[patient.stage as Stage]}</span>
            {wa ? (
              <a href={wa} target="_blank" rel="noopener noreferrer" className="btn btn-sm btn-wa"><IconPhone className="h-4 w-4" /> WhatsApp</a>
            ) : null}
          </div>
        </div>

        <form action={setPatientStage} className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-4">
          <input type="hidden" name="id" value={patient.id} />
          <label className="text-xs font-medium text-muted">Etapa no funil</label>
          <select name="stage" defaultValue={patient.stage} className="select max-w-[200px] py-2">
            {STAGE_ORDER.map((s) => (
              <option key={s} value={s}>{stageLabel[s]}</option>
            ))}
          </select>
          <button type="submit" className="btn btn-sm btn-outline">Atualizar</button>
        </form>
      </div>

      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-5">
        {/* Prontuário */}
        <div className="lg:col-span-3">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="section-title">Prontuário</h2>
          </div>
          {canWriteRecord ? (
            <div className="mb-3 flex flex-wrap gap-2">
              <AiConsult patientId={patient.id} />
              <EncounterForm patientId={patient.id} />
            </div>
          ) : null}
          {recs.length === 0 ? (
            <div className="empty">
              <IconActivity className="mb-2 h-6 w-6 text-faint" />
              <p className="text-sm font-medium text-ink">Nenhum atendimento registrado</p>
            </div>
          ) : (
            <ul className="space-y-3">
              {recs.map((r) => (
                <li key={r.id} className="card card-pad">
                  <div className="text-xs font-medium text-faint">
                    {r.happenedAt.toLocaleDateString("pt-BR", { day: "2-digit", month: "long", year: "numeric" })}
                  </div>
                  {r.complaint ? <div className="mt-1 text-sm font-semibold text-ink">{r.complaint}</div> : null}
                  {r.notes ? <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed text-muted">{r.notes}</p> : null}
                  {r.diagnosis ? <div className="mt-2"><span className="badge badge-muted">{r.diagnosis}</span></div> : null}
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Consultas */}
        <div className="lg:col-span-2">
          <h2 className="section-title mb-3">Consultas</h2>
          {appts.length === 0 ? (
            <div className="empty">
              <IconCalendar className="mb-2 h-6 w-6 text-faint" />
              <p className="text-sm font-medium text-ink">Nenhuma consulta</p>
            </div>
          ) : (
            <ul className="space-y-2">
              {appts.map((a) => (
                <li key={a.id} className="card card-pad flex items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-semibold text-ink">
                      {a.startsAt.toLocaleDateString("pt-BR")} · {a.startsAt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}
                    </div>
                    {a.reason ? <div className="mt-0.5 text-xs text-muted">{a.reason}</div> : null}
                  </div>
                  <span className={`badge ${apptStatusBadge[a.status]}`}>{apptStatusLabel[a.status]}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
