import Link from "next/link";
import { notFound } from "next/navigation";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { patients, clinics, appointments, encounters } from "@/db/schema";
import { requireUser, tenantFilter } from "@/lib/guard";
import { waLink } from "@/lib/whatsapp";
import { STAGE_ORDER, stageLabel, stageColor, apptStatusLabel, type Stage } from "@/lib/stages";
import { setPatientStage } from "@/lib/actions/patients";
import EncounterForm from "@/components/EncounterForm";
import AiConsult from "@/components/AiConsult";

export default async function PatientPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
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
      .select({
        id: appointments.id,
        startsAt: appointments.startsAt,
        status: appointments.status,
        reason: appointments.reason,
      })
      .from(appointments)
      .where(and(eq(appointments.patientId, id), tenantFilter(user, appointments.companyId, appointments.clinicId)))
      .orderBy(desc(appointments.startsAt)),
    db
      .select({
        id: encounters.id,
        happenedAt: encounters.happenedAt,
        complaint: encounters.complaint,
        notes: encounters.notes,
        diagnosis: encounters.diagnosis,
      })
      .from(encounters)
      .where(and(eq(encounters.patientId, id), tenantFilter(user, encounters.companyId, encounters.clinicId)))
      .orderBy(desc(encounters.happenedAt)),
  ]);

  const wa = waLink(patient.phone, `Olá ${patient.name.split(" ")[0]}, aqui é da ${patient.clinicName}.`);
  const canWriteRecord = user.role === "doctor" || user.role === "admin" || user.role === "owner";

  return (
    <div className="mx-auto max-w-5xl">
      <Link href="/pacientes" className="text-sm text-slate-500 hover:text-slate-900">
        &larr; Pacientes
      </Link>

      <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">{patient.name}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-slate-500">
            <span>{patient.clinicName}</span>
            {patient.phone ? <span>· {patient.phone}</span> : null}
            {patient.source ? <span>· origem: {patient.source}</span> : null}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${stageColor[patient.stage as Stage]}`}>
            {stageLabel[patient.stage as Stage]}
          </span>
          {wa ? (
            <a
              href={wa}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-lg bg-green-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-green-700"
            >
              WhatsApp
            </a>
          ) : null}
        </div>
      </div>

      {/* Mudar etapa no funil */}
      <form action={setPatientStage} className="mt-4 flex items-center gap-2">
        <input type="hidden" name="id" value={patient.id} />
        <label className="text-xs text-slate-500">Etapa:</label>
        <select
          name="stage"
          defaultValue={patient.stage}
          className="rounded-lg border border-slate-300 px-2 py-1 text-sm"
        >
          {STAGE_ORDER.map((s) => (
            <option key={s} value={s}>
              {stageLabel[s]}
            </option>
          ))}
        </select>
        <button type="submit" className="rounded-lg border border-slate-300 px-3 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100">
          Atualizar
        </button>
      </form>

      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-5">
        {/* Prontuário */}
        <div className="lg:col-span-3">
          <h2 className="mb-3 text-sm font-semibold text-slate-800">Prontuário</h2>
          {canWriteRecord ? (
            <div className="mb-3 flex flex-wrap gap-2">
              <AiConsult patientId={patient.id} />
              <EncounterForm patientId={patient.id} />
            </div>
          ) : null}
          {recs.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center text-sm text-slate-500">
              Nenhum atendimento registrado.
            </div>
          ) : (
            <ul className="space-y-3">
              {recs.map((r) => (
                <li key={r.id} className="rounded-xl border border-slate-200 bg-white p-4">
                  <div className="text-xs text-slate-400">
                    {r.happenedAt.toLocaleDateString("pt-BR", { day: "2-digit", month: "long", year: "numeric" })}
                  </div>
                  {r.complaint ? (
                    <div className="mt-1 text-sm font-medium text-slate-800">{r.complaint}</div>
                  ) : null}
                  {r.notes ? <p className="mt-1 text-sm text-slate-600">{r.notes}</p> : null}
                  {r.diagnosis ? (
                    <div className="mt-2 inline-block rounded bg-slate-100 px-2 py-0.5 text-xs text-slate-600">
                      {r.diagnosis}
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Histórico de consultas */}
        <div className="lg:col-span-2">
          <h2 className="mb-3 text-sm font-semibold text-slate-800">Consultas</h2>
          {appts.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center text-sm text-slate-500">
              Nenhuma consulta.
            </div>
          ) : (
            <ul className="space-y-2">
              {appts.map((a) => (
                <li key={a.id} className="rounded-lg border border-slate-200 bg-white p-3 text-sm">
                  <div className="font-medium text-slate-800">
                    {a.startsAt.toLocaleDateString("pt-BR")}{" "}
                    {a.startsAt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}
                  </div>
                  <div className="text-xs text-slate-500">
                    {apptStatusLabel[a.status]}
                    {a.reason ? ` · ${a.reason}` : ""}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
