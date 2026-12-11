"use client";

import { useActionState, useEffect, useState } from "react";
import { publicBook } from "@/lib/actions/public-booking";

type Service = { id: string; name: string; durationMin: number; priceCents: number };
type Professional = { id: string; name: string };
type Slot = { iso: string; label: string };

function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export default function PublicBookingForm({
  slug,
  services,
  professionals,
}: {
  slug: string;
  services: Service[];
  professionals: Professional[];
}) {
  const [state, action, pending] = useActionState(publicBook, undefined);
  const [serviceId, setServiceId] = useState("");
  const [doctorId, setDoctorId] = useState(professionals[0]?.id ?? "");
  const [date, setDate] = useState(todayISO());
  const [slots, setSlots] = useState<Slot[]>([]);
  const [selected, setSelected] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!doctorId || !date) {
      setSlots([]);
      return;
    }
    let active = true;
    setLoading(true);
    setSelected("");
    fetch(`/api/public/slots?slug=${encodeURIComponent(slug)}&doctorId=${doctorId}&date=${date}`)
      .then((r) => r.json())
      .then((d) => {
        if (active) setSlots(Array.isArray(d.slots) ? d.slots : []);
      })
      .catch(() => {
        if (active) setSlots([]);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [slug, doctorId, date]);

  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="startsAt" value={selected} />

      {services.length > 0 ? (
        <div>
          <label htmlFor="pb-service" className="mb-1 block text-sm font-medium text-ink">Serviço</label>
          <select id="pb-service" name="serviceId" value={serviceId} onChange={(e) => setServiceId(e.target.value)} className="select w-full">
            <option value="">A combinar</option>
            {services.map((s) => (
              <option key={s.id} value={s.id}>{s.name} ({s.durationMin} min)</option>
            ))}
          </select>
        </div>
      ) : null}

      <div>
        <label htmlFor="pb-prof" className="mb-1 block text-sm font-medium text-ink">Profissional</label>
        <select id="pb-prof" name="doctorId" value={doctorId} onChange={(e) => setDoctorId(e.target.value)} required className="select w-full">
          {professionals.map((pr) => (
            <option key={pr.id} value={pr.id}>{pr.name}</option>
          ))}
        </select>
      </div>

      <div>
        <label htmlFor="pb-date" className="mb-1 block text-sm font-medium text-ink">Dia</label>
        <input id="pb-date" type="date" value={date} min={todayISO()} onChange={(e) => setDate(e.target.value)} className="input w-full" />
      </div>

      <div>
        <span className="mb-1 block text-sm font-medium text-ink">Horário</span>
        {loading ? (
          <p className="rounded-lg bg-surface-2 px-3 py-2 text-sm text-muted">Carregando horários...</p>
        ) : slots.length === 0 ? (
          <p className="rounded-lg bg-surface-2 px-3 py-2 text-sm text-muted">Sem horários livres neste dia. Tente outra data.</p>
        ) : (
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4" role="group" aria-label="Horários disponíveis">
            {slots.map((s) => (
              <button
                type="button"
                key={s.iso}
                onClick={() => setSelected(s.iso)}
                aria-pressed={selected === s.iso}
                className={`rounded-lg border px-2 py-2 text-sm font-medium transition ${selected === s.iso ? "border-brand bg-brand text-white" : "border-line bg-surface text-ink hover:border-brand"}`}
              >
                {s.label}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="space-y-3 border-t border-line pt-4">
        <div>
          <label htmlFor="pb-name" className="mb-1 block text-sm font-medium text-ink">Seu nome</label>
          <input id="pb-name" name="name" required minLength={2} maxLength={160} className="input w-full" placeholder="Nome completo" />
        </div>
        <div>
          <label htmlFor="pb-phone" className="mb-1 block text-sm font-medium text-ink">Telefone (WhatsApp)</label>
          <input id="pb-phone" name="phone" required inputMode="tel" className="input w-full" placeholder="(62) 9 9999-9999" />
        </div>
        <div>
          <label htmlFor="pb-email" className="mb-1 block text-sm font-medium text-ink">E-mail (opcional)</label>
          <input id="pb-email" name="email" type="email" className="input w-full" placeholder="voce@email.com" />
        </div>
      </div>

      {state?.error ? <p className="rounded-lg bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p> : null}

      <button type="submit" disabled={pending || !selected} className="btn btn-primary w-full py-3 text-base">
        {pending ? "Agendando..." : selected ? "Confirmar agendamento" : "Escolha um horário"}
      </button>
      <p className="text-center text-xs text-muted">Ao agendar, você concorda em ser contatado pela clínica sobre esta consulta.</p>
    </form>
  );
}
