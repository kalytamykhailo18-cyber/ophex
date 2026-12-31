"use client";

import { useActionState, useEffect, useState } from "react";
import { publicBook } from "@/lib/actions/public-booking";
import { FieldError } from "@/components/ui/FieldError";
import { Spinner } from "@/components/ui/SubmitButton";
import { useInlineValidation, type FieldValidators } from "@/components/ui/useInlineValidation";

type Service = { id: string; name: string; durationMin: number; priceCents: number };
type Professional = { id: string; name: string };
type Slot = { iso: string; label: string };

// Validação inline (§136) casando com o servidor (publicBook): nome com ao
// menos 2 caracteres, telefone com ao menos 8, e-mail opcional mas válido se
// preenchido. Mensagens localizadas no próprio campo, em vez do balão nativo
// do navegador, para o paciente não desistir do agendamento num erro confuso.
const validators: FieldValidators = {
  name: (v) => (v.trim().length >= 2 ? null : "Informe seu nome completo."),
  phone: (v) => (v.trim().length >= 8 ? null : "Informe um telefone válido."),
  email: (v) => {
    const t = v.trim();
    if (!t) return null;
    return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(t) ? null : "E-mail inválido.";
  },
};

function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export default function PublicBookingForm({
  slug,
  services,
  professionals,
  channel,
  campaign,
}: {
  slug: string;
  services: Service[];
  professionals: Professional[];
  channel?: string;
  campaign?: string;
}) {
  const [state, action, pending] = useActionState(publicBook, undefined);
  const [serviceId, setServiceId] = useState("");
  const [doctorId, setDoctorId] = useState(professionals[0]?.id ?? "");
  const [date, setDate] = useState(todayISO());
  const [slots, setSlots] = useState<Slot[]>([]);
  const [selected, setSelected] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const { validateAll, fieldProps, errorFor, formRef } = useInlineValidation(validators);

  // O horário escolhido pode ter sido ocupado entre a busca da grade e o envio (o
  // servidor recusa sob lock e devolve slotTaken). Sem isto, a grade continuava com
  // o horário indisponível ainda marcado e o paciente reenviava o mesmo slot morto.
  // Limpa só a seleção e recarrega os horários livres — os dados (nome/telefone/
  // e-mail) ficam preservados; erros não relacionados ao horário não mexem na grade.
  useEffect(() => {
    if (state?.slotTaken) {
      setSelected("");
      setReloadKey((k) => k + 1);
    }
  }, [state]);

  useEffect(() => {
    if (!doctorId || !date) {
      setSlots([]);
      return;
    }
    let active = true;
    setLoading(true);
    setLoadError(false);
    setSelected("");
    // Envia o serviço escolhido para a grade refletir a duração real (um serviço
    // longo numa grade curta esconde os horários que não comportam a consulta),
    // casando com o que o publicBook aceita no envio.
    const svcParam = serviceId ? `&serviceId=${encodeURIComponent(serviceId)}` : "";
    fetch(`/api/public/slots?slug=${encodeURIComponent(slug)}&doctorId=${doctorId}&date=${date}${svcParam}`)
      .then((r) => r.json())
      .then((d) => {
        if (active) setSlots(Array.isArray(d.slots) ? d.slots : []);
      })
      .catch(() => {
        // Falha de rede ao buscar os horários: distingue do caso "dia cheio" para
        // não dizer ao paciente que não há vaga quando na verdade a busca falhou.
        if (active) {
          setSlots([]);
          setLoadError(true);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [slug, doctorId, date, serviceId, reloadKey]);

  return (
    <form
      ref={formRef}
      action={action}
      noValidate
      onSubmit={(e) => {
        if (!validateAll()) e.preventDefault();
      }}
      className="space-y-4"
    >
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="startsAt" value={selected} />
      {channel ? <input type="hidden" name="channel" value={channel} /> : null}
      {campaign ? <input type="hidden" name="campaign" value={campaign} /> : null}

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
          <p className="anim-field rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm text-muted">Carregando horários...</p>
        ) : loadError ? (
          <div className="anim-field rounded-lg border border-warn/30 bg-warn-50 px-3 py-2 text-sm text-warn" role="alert">
            Não foi possível carregar os horários.
            <button type="button" onClick={() => setReloadKey((k) => k + 1)} className="ml-1 font-semibold underline underline-offset-2 transition hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warn">Tentar de novo</button>
          </div>
        ) : slots.length === 0 ? (
          <p className="anim-field rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm text-muted">Sem horários livres neste dia. Tente outra data.</p>
        ) : (
          <div className="anim-field grid grid-cols-3 gap-2 sm:grid-cols-4" role="group" aria-label="Horários disponíveis">
            {slots.map((s) => (
              <button
                type="button"
                key={s.iso}
                onClick={() => setSelected(s.iso)}
                aria-pressed={selected === s.iso}
                className={`rounded-lg border px-2 py-2 text-sm font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-1 ${selected === s.iso ? "border-[1.5px] border-brand bg-brand text-white shadow-sm" : "border-line bg-surface text-ink shadow-sm hover:border-brand hover:bg-brand-50"}`}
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
          <input id="pb-name" name="name" required minLength={2} maxLength={160} className="input w-full" placeholder="Nome completo" {...fieldProps("name")} />
          <FieldError id="name-error" message={errorFor("name")} />
        </div>
        <div>
          <label htmlFor="pb-phone" className="mb-1 block text-sm font-medium text-ink">Telefone (WhatsApp)</label>
          <input id="pb-phone" name="phone" required inputMode="tel" className="input w-full" placeholder="(62) 9 9999-9999" {...fieldProps("phone")} />
          <FieldError id="phone-error" message={errorFor("phone")} />
        </div>
        <div>
          <label htmlFor="pb-email" className="mb-1 block text-sm font-medium text-ink">E-mail (opcional)</label>
          <input id="pb-email" name="email" type="email" className="input w-full" placeholder="voce@email.com" {...fieldProps("email")} />
          <FieldError id="email-error" message={errorFor("email")} />
        </div>
      </div>

      {state?.error ? <p className="anim-field rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p> : null}

      <button type="submit" disabled={pending || !selected} aria-busy={pending || undefined} className="btn btn-primary w-full py-3 text-base">
        {pending ? <Spinner className="mr-2" /> : null}
        {pending ? "Agendando..." : selected ? "Confirmar agendamento" : "Escolha um horário"}
      </button>
      <p className="text-center text-xs text-muted">Ao agendar, você concorda em ser contatado pela clínica sobre esta consulta.</p>
    </form>
  );
}
