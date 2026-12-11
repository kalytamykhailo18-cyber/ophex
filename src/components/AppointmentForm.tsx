"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { createAppointment } from "@/lib/actions/appointments";
import { IconCalendar } from "@/components/icons";

type Opt = { id: string; name: string };
type Slot = { iso: string; label: string };

// Booking panel driven by real availability: pick a professional, then only the
// free slots for the selected day are offered (spec 7.1 "no impossible slot").
type ServiceOpt = { id: string; name: string; prepayRule: "none" | "optional" | "required" };

export default function AppointmentForm({
  patients,
  doctors,
  rooms,
  services,
  slotsByDoctor,
  dateLabel,
  initialPatientId,
  initialDoctorId,
  initialServiceId,
  waitlistId,
  waitlistName,
}: {
  patients: Opt[];
  doctors: Opt[];
  rooms: Opt[];
  services: ServiceOpt[];
  slotsByDoctor: Record<string, Slot[]>;
  dateLabel: string;
  initialPatientId?: string;
  initialDoctorId?: string;
  initialServiceId?: string;
  waitlistId?: string;
  waitlistName?: string;
}) {
  const [state, action, pending] = useActionState(createAppointment, undefined);
  const formRef = useRef<HTMLFormElement>(null);
  const preferredDoctor = initialDoctorId && doctors.some((d) => d.id === initialDoctorId) ? initialDoctorId : doctors[0]?.id ?? "";
  const [doctorId, setDoctorId] = useState<string>(preferredDoctor);

  useEffect(() => {
    if (state?.ok) {
      formRef.current?.reset();
      setDoctorId(preferredDoctor);
      setRepeat("none");
    }
  }, [state, preferredDoctor]);

  const [serviceId, setServiceId] = useState<string>(
    initialServiceId && services.some((s) => s.id === initialServiceId) ? initialServiceId : "",
  );
  const [repeat, setRepeat] = useState<string>("none");
  const slots = doctorId ? slotsByDoctor[doctorId] ?? [] : [];
  const selectedService = services.find((s) => s.id === serviceId);
  const prepayRequired = selectedService?.prepayRule === "required";

  return (
    <form ref={formRef} action={action} className="card card-pad space-y-3">
      <div className="flex items-center gap-2">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-50 text-brand"><IconCalendar className="h-4 w-4" /></span>
        <h2 className="text-sm font-semibold text-ink">{waitlistId ? "Encaixar da lista de espera" : "Novo agendamento"}</h2>
      </div>

      {waitlistId ? (
        <>
          <input type="hidden" name="waitlistId" value={waitlistId} />
          <p className="rounded-lg bg-brand-50 px-3 py-2 text-xs text-brand">
            Encaixando {waitlistName ? <strong>{waitlistName}</strong> : "um contato"} da lista de espera. Escolha o horário livre e confirme.
          </p>
        </>
      ) : null}

      {doctors.length === 0 ? (
        <p className="text-sm text-muted">Nenhum profissional com agenda configurada. Defina a disponibilidade em Configurações.</p>
      ) : patients.length === 0 ? (
        <p className="text-sm text-muted">Cadastre um paciente primeiro na aba Pacientes.</p>
      ) : (
        <>
          <div>
            <label htmlFor="ap-prof" className="label">Profissional</label>
            <select
              id="ap-prof"
              name="doctorId"
              required
              value={doctorId}
              onChange={(e) => setDoctorId(e.target.value)}
              className="select"
            >
              {doctors.map((d) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </select>
          </div>

          {services.length > 0 ? (
            <div>
              <label htmlFor="ap-service" className="label">Serviço</label>
              <select id="ap-service" name="serviceId" value={serviceId} onChange={(e) => setServiceId(e.target.value)} className="select">
                <option value="">Sem serviço definido</option>
                {services.map((s) => (<option key={s.id} value={s.id}>{s.name}</option>))}
              </select>
            </div>
          ) : null}

          <div>
            <label htmlFor="ap-patient" className="label">Paciente</label>
            <select id="ap-patient" name="patientId" required defaultValue={initialPatientId ?? ""} className="select">
              <option value="" disabled>Selecione o paciente</option>
              {patients.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="ap-slot" className="label">Horário livre — {dateLabel}</label>
            {slots.length === 0 ? (
              <p className="rounded-lg bg-surface-2 px-3 py-2 text-xs text-muted">
                Sem horários livres para este profissional neste dia. Tente outra data.
              </p>
            ) : (
              <select id="ap-slot" name="startsAt" required defaultValue="" className="select">
                <option value="" disabled>Selecione o horário</option>
                {slots.map((s) => (
                  <option key={s.iso} value={s.iso}>{s.label}</option>
                ))}
              </select>
            )}
          </div>

          {rooms.length > 0 ? (
            <div>
              <label htmlFor="ap-room" className="label">Sala</label>
              <select id="ap-room" name="roomId" defaultValue="" className="select">
                <option value="">Sem sala</option>
                {rooms.map((r) => (
                  <option key={r.id} value={r.id}>{r.name}</option>
                ))}
              </select>
            </div>
          ) : null}

          <div>
            <label htmlFor="ap-reason" className="label">Motivo</label>
            <input id="ap-reason" name="reason" type="text" placeholder="Opcional" className="input" />
          </div>

          {prepayRequired ? (
            <p className="rounded-lg bg-surface-2 px-3 py-2 text-xs text-muted">Este serviço exige pré-pagamento: a consulta entra como aguardando pagamento.</p>
          ) : (
            <label className="flex items-center gap-2 text-sm text-muted">
              <input type="checkbox" name="prepay" className="h-4 w-4 rounded border-line-strong" />
              Exigir pré-pagamento (entra como aguardando pagamento)
            </label>
          )}

          <div>
            <label htmlFor="ap-repeat" className="label">Repetir</label>
            <select id="ap-repeat" name="repeat" value={repeat} onChange={(e) => setRepeat(e.target.value)} className="select">
              <option value="none">Não repetir</option>
              <option value="weekly">Toda semana</option>
              <option value="biweekly">A cada 2 semanas</option>
            </select>
          </div>

          {repeat !== "none" ? (
            <div>
              <label htmlFor="ap-repeat-count" className="label">Quantas ocorrências</label>
              <input id="ap-repeat-count" name="repeatCount" type="number" min={2} max={12} defaultValue={4} className="input" />
              <p className="mt-1 text-xs text-muted">A partir do horário escolhido. Horários em conflito na série são pulados.</p>
            </div>
          ) : null}

          {state?.error ? <p className="rounded-lg bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p> : null}
          {state?.ok ? <p className="rounded-lg bg-success-50 px-3 py-2 text-sm text-success">{state.message ?? "Agendado."}</p> : null}

          <button type="submit" disabled={pending || slots.length === 0} className="btn btn-primary w-full">
            {pending ? "Salvando..." : "Agendar"}
          </button>
        </>
      )}
    </form>
  );
}
