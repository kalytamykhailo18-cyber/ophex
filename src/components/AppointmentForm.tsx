"use client";

import { useActionState, useEffect, useMemo, useRef, useState } from "react";
import { createAppointment } from "@/lib/actions/appointments";
import { IconCalendar } from "@/components/icons";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { FieldError } from "@/components/ui/FieldError";
import { FieldHint } from "@/components/ui/FieldHint";
import { useInlineValidation, type FieldValidators } from "@/components/ui/useInlineValidation";
import { useUnsavedGuard } from "@/components/ui/UnsavedGuard";
import { useToast } from "@/components/ui/Toast";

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
  initialSlotIso,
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
  initialSlotIso?: string;
  waitlistId?: string;
  waitlistName?: string;
}) {
  const [state, action] = useActionState(createAppointment, undefined);
  const toast = useToast();
  const lastShown = useRef<typeof state>(undefined);
  const preferredDoctor = initialDoctorId && doctors.some((d) => d.id === initialDoctorId) ? initialDoctorId : doctors[0]?.id ?? "";
  const [doctorId, setDoctorId] = useState<string>(preferredDoctor);

  const [serviceId, setServiceId] = useState<string>(
    initialServiceId && services.some((s) => s.id === initialServiceId) ? initialServiceId : "",
  );
  const [repeat, setRepeat] = useState<string>("none");
  // Campos controlados (como no PatientForm): com useActionState o React 19 reseta
  // o <form> ao concluir a ação (requestFormReset), inclusive quando ela retorna
  // {error} (ex.: conflito de horário). Sem estado próprio, paciente/horário/sala
  // escolhidos seriam apagados num erro de validação.
  const [patientId, setPatientId] = useState<string>(initialPatientId ?? "");
  const [roomId, setRoomId] = useState<string>("");
  const [startsAt, setStartsAt] = useState<string>(() => {
    const s = preferredDoctor ? slotsByDoctor[preferredDoctor] ?? [] : [];
    return initialSlotIso && s.some((x) => x.iso === initialSlotIso) ? initialSlotIso : "";
  });
  const [dirty, setDirty] = useState(false);
  useUnsavedGuard(dirty);

  // Inline validation (§136) only for the uncontrolled required fields — the
  // controlled selects (profissional/serviço/repetir) keep their own onChange.
  const validators = useMemo<FieldValidators>(
    () => ({
      patientId: (value) => (value ? null : "Selecione um paciente."),
      startsAt: (value) => (value ? null : "Escolha um horário livre."),
      repeatCount: (value) => {
        if (repeat === "none") return null;
        const n = Number(value);
        if (!value.trim() || !Number.isInteger(n)) return "Informe quantas ocorrências.";
        if (n < 2) return "Mínimo de 2 ocorrências.";
        if (n > 12) return "Máximo de 12 ocorrências.";
        return null;
      },
    }),
    [repeat],
  );
  const { validateAll, reset: resetValidation, fieldProps, errorFor, formRef } = useInlineValidation(validators);

  useEffect(() => {
    if (!state || state === lastShown.current) return;
    lastShown.current = state;
    if (state.ok) {
      toast.success(state.message ?? "Agendado.");
      formRef.current?.reset();
      resetValidation();
      setDoctorId(preferredDoctor);
      setRepeat("none");
      // O horário recém-criado some da lista; limpa a seleção controlada também.
      setPatientId(initialPatientId ?? "");
      setStartsAt("");
      setRoomId("");
      setDirty(false);
    } else if (state.error) {
      toast.error(state.error);
    }
  }, [state, preferredDoctor, initialPatientId, toast, resetValidation, formRef]);
  const slots = doctorId ? slotsByDoctor[doctorId] ?? [] : [];
  // Trocar de profissional muda a lista de horários: se o horário escolhido não
  // existe mais para o novo profissional, limpa a seleção (evita enviar um slot
  // que não está entre as opções visíveis).
  useEffect(() => {
    if (startsAt && !slots.some((s) => s.iso === startsAt)) setStartsAt("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doctorId]);
  const selectedService = services.find((s) => s.id === serviceId);
  const prepayRequired = selectedService?.prepayRule === "required";
  // Horário vindo de um clique na grade (só vale se ainda está livre para o profissional).
  const slotFromGrid = initialSlotIso && slots.some((s) => s.iso === initialSlotIso) ? initialSlotIso : "";

  return (
    <form
      ref={formRef}
      action={action}
      noValidate
      onChange={() => { if (!dirty) setDirty(true); }}
      onSubmit={(e) => {
        if (!validateAll()) e.preventDefault();
      }}
      className="card card-pad space-y-3"
    >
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
            <select id="ap-patient" name="patientId" required className="select" {...fieldProps("patientId")} value={patientId} onChange={(e) => { setPatientId(e.target.value); setDirty(true); fieldProps("patientId").onChange?.(e); }}>
              <option value="" disabled>Selecione o paciente</option>
              {patients.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
            <FieldError id="patientId-error" message={errorFor("patientId")} />
          </div>

          <div>
            <label htmlFor="ap-slot" className="label">Horário livre — {dateLabel}</label>
            {slots.length === 0 ? (
              <p className="rounded-lg bg-surface-2 px-3 py-2 text-xs text-muted">
                Sem horários livres para este profissional neste dia. Tente outra data.
              </p>
            ) : (
              <select id="ap-slot" name="startsAt" required className="select" {...fieldProps("startsAt")} value={startsAt} onChange={(e) => { setStartsAt(e.target.value); setDirty(true); fieldProps("startsAt").onChange?.(e); }}>
                <option value="" disabled>Selecione o horário</option>
                {slots.map((s) => (
                  <option key={s.iso} value={s.iso}>{s.label}</option>
                ))}
              </select>
            )}
            {slots.length > 0 ? <FieldError id="startsAt-error" message={errorFor("startsAt")} /> : null}
            {slotFromGrid ? <p className="anim-field mt-1 text-xs text-success">Horário selecionado na grade.</p> : null}
          </div>

          {rooms.length > 0 ? (
            <div>
              <label htmlFor="ap-room" className="label">Sala</label>
              <select id="ap-room" name="roomId" value={roomId} onChange={(e) => { setRoomId(e.target.value); setDirty(true); }} className="select">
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
              <FieldHint label="Exigir pré-pagamento">
                Marque para que esta consulta só seja confirmada após o pagamento. Ela entra na agenda como aguardando pagamento até o link ser quitado.
              </FieldHint>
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
            <div className="anim-field">
              <label htmlFor="ap-repeat-count" className="label">Quantas ocorrências</label>
              <input id="ap-repeat-count" name="repeatCount" type="number" min={2} max={12} defaultValue={4} className="input" {...fieldProps("repeatCount", "ap-repeat-hint")} />
              <FieldError id="repeatCount-error" message={errorFor("repeatCount")} />
              <p id="ap-repeat-hint" className="mt-1 text-xs text-muted">A partir do horário escolhido. Horários em conflito na série são pulados.</p>
            </div>
          ) : null}

          <SubmitButton className="btn btn-primary w-full" pendingLabel="Salvando..." disabled={slots.length === 0}>
            Agendar
          </SubmitButton>
        </>
      )}
    </form>
  );
}
