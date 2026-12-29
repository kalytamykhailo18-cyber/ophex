"use client";

import { useActionState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import {
  saveClinicStep,
  saveSpecialtyStep,
  addUserStep,
  addServiceStep,
  addProfessionalStep,
  goToStep,
  finishOnboarding,
  type OnbState,
} from "@/lib/actions/onboarding";
import { SPECIALTIES, ONBOARDING_STEPS } from "@/lib/onboarding";
import { IconCheck } from "@/components/icons";
import { Spinner, SubmitButton } from "@/components/ui/SubmitButton";
import { PasswordInput } from "@/components/ui/PasswordInput";

type Clinic = { id: string; name: string; phone: string | null; addressText: string | null; timezone: string };
type Member = { id: string; name: string; email: string; role: string };
type Service = { id: string; name: string; durationMin: number; priceCents: number };

const roleLabel: Record<string, string> = {
  admin: "Administrador", manager: "Gerente", doctor: "Médico", secretary: "Secretária",
};

const TIMEZONES = [
  "America/Sao_Paulo", "America/Manaus", "America/Belem", "America/Fortaleza",
  "America/Recife", "America/Bahia", "America/Cuiaba", "America/Rio_Branco",
];

function brl(cents: number) {
  return (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function ErrorBanner({ state }: { state: OnbState }) {
  if (!state?.error) return null;
  return <p className="anim-field rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p>;
}

// Botões de navegação entre passos (Voltar / Pular / Continuar), server-driven.
function Nav({ step, canSkip, continueLabel }: { step: number; canSkip?: boolean; continueLabel?: string }) {
  return (
    <div className="mt-6 flex flex-wrap items-center gap-2 border-t border-line pt-4">
      {step > 0 ? (
        <form action={goToStep}>
          <input type="hidden" name="to" value={step - 1} />
          <SubmitButton className="btn btn-outline" pendingLabel="Voltando...">Voltar</SubmitButton>
        </form>
      ) : null}
      <div className="ml-auto flex gap-2">
        {canSkip ? (
          <form action={goToStep}>
            <input type="hidden" name="to" value={step + 1} />
            <SubmitButton className="btn btn-ghost" pendingLabel="Pulando...">Pular</SubmitButton>
          </form>
        ) : null}
        <form action={goToStep}>
          <input type="hidden" name="to" value={step + 1} />
          <SubmitButton className="btn btn-primary" pendingLabel="Abrindo...">{continueLabel ?? "Continuar"}</SubmitButton>
        </form>
      </div>
    </div>
  );
}

export default function OnboardingWizard(props: {
  step: number;
  ownerName: string;
  clinic: Clinic;
  specialty: string | null;
  invited: Member[];
  services: Service[];
  professionals: Member[];
}) {
  const { step } = props;

  return (
    <div className="stagger">
      <div className="mb-6">
        <h1 className="font-display text-2xl font-bold text-ink">Vamos configurar a sua clínica</h1>
        <p className="mt-1 text-sm text-muted">
          Olá, {props.ownerName}. Alguns passos rápidos e você está pronto para usar. Pode parar e voltar quando quiser.
        </p>
      </div>

      {/* Stepper */}
      <ol className="mb-6 flex flex-wrap gap-2">
        {ONBOARDING_STEPS.map((s, i) => {
          const done = i < step;
          const current = i === step;
          return (
            <li
              key={s.key}
              className={`flex items-center gap-1.5 rounded-full px-3 py-1 text-[12px] ${
                current ? "bg-brand text-white" : done ? "bg-brand-50 text-brand" : "bg-surface-2 text-faint"
              }`}
            >
              <span className="flex h-4 w-4 items-center justify-center rounded-full border border-current text-[10px]">
                {done ? <IconCheck className="h-3 w-3" /> : i + 1}
              </span>
              {s.title}
            </li>
          );
        })}
      </ol>

      <div key={step} className="anim-field card card-pad">
        {step === 0 ? <ClinicStep clinic={props.clinic} /> : null}
        {step === 1 ? <SpecialtyStep specialty={props.specialty} /> : null}
        {step === 2 ? <UsersStep invited={props.invited} /> : null}
        {step === 3 ? <ServicesStep services={props.services} specialty={props.specialty} /> : null}
        {step === 4 ? <ProfessionalsStep professionals={props.professionals} /> : null}
        {step >= 5 ? <FinishStep /> : null}
      </div>
    </div>
  );
}

// ---- Step 0 ----------------------------------------------------------------
function ClinicStep({ clinic }: { clinic: Clinic }) {
  const [state, action, pending] = useActionState(saveClinicStep, undefined);
  return (
    <form action={action} className="space-y-4">
      <h2 className="text-sm font-semibold text-ink">Identidade da clínica</h2>
      <div>
        <label className="label">Nome da clínica</label>
        <input name="clinicName" required minLength={2} defaultValue={clinic.name} className="input" />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label">Telefone (opcional)</label>
          <input name="phone" defaultValue={clinic.phone ?? ""} className="input" placeholder="(11) 90000-0000" />
        </div>
        <div>
          <label className="label">Fuso horário</label>
          <select name="timezone" defaultValue={clinic.timezone} className="select">
            {TIMEZONES.map((tz) => <option key={tz} value={tz}>{tz}</option>)}
          </select>
        </div>
      </div>
      <div>
        <label className="label">Endereço (opcional)</label>
        <input name="addressText" defaultValue={clinic.addressText ?? ""} className="input" placeholder="Rua, número, cidade" />
      </div>
      <ErrorBanner state={state} />
      <div className="flex justify-end border-t border-line pt-4">
        <button type="submit" disabled={pending} aria-busy={pending || undefined} data-pending={pending ? "" : undefined} className="btn btn-primary">
          {pending && <Spinner className="mr-2" />}
          {pending ? "Salvando..." : "Salvar e continuar"}
        </button>
      </div>
    </form>
  );
}

// ---- Step 1 ----------------------------------------------------------------
function SpecialtyStep({ specialty }: { specialty: string | null }) {
  const [state, action, pending] = useActionState(saveSpecialtyStep, undefined);
  return (
    <form action={action} className="space-y-4">
      <h2 className="text-sm font-semibold text-ink">Especialidade principal</h2>
      <p className="text-[13px] text-muted">
        Usamos isso para sugerir os serviços da sua clínica. Você pode ajustar tudo depois.
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        {SPECIALTIES.map((s) => (
          <label key={s.key} className="flex cursor-pointer items-center gap-2 rounded-lg border border-line px-3 py-2.5 transition-colors hover:border-brand/40 hover:bg-brand-50/40 has-[:checked]:border-[1.5px] has-[:checked]:border-brand has-[:checked]:bg-brand-50 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-inset has-[:focus-visible]:ring-brand">
            <input type="radio" name="specialty" value={s.key} defaultChecked={specialty === s.key} required className="h-4 w-4 accent-brand" />
            <span className="text-sm text-ink">{s.label}</span>
          </label>
        ))}
      </div>
      <ErrorBanner state={state} />
      <div className="flex justify-between border-t border-line pt-4">
        {/* Botão "Voltar" DENTRO do mesmo form (forms aninhados são HTML
            inválido: no SSR o parser desmonta o form interno). formAction troca
            o destino p/ goToStep, name/value carregam o passo e formNoValidate
            pula o required do rádio (não se deve preencher p/ voltar). */}
        <button type="submit" formAction={goToStep} formNoValidate name="to" value="0" className="btn btn-outline">Voltar</button>
        <button type="submit" disabled={pending} aria-busy={pending || undefined} data-pending={pending ? "" : undefined} className="btn btn-primary">
          {pending && <Spinner className="mr-2" />}
          {pending ? "Salvando..." : "Salvar e continuar"}
        </button>
      </div>
    </form>
  );
}

// ---- Step 2 ----------------------------------------------------------------
function UsersStep({ invited }: { invited: Member[] }) {
  const router = useRouter();
  const ref = useRef<HTMLFormElement>(null);
  const [state, action, pending] = useActionState(addUserStep, undefined);
  useEffect(() => {
    if (state?.ok) { ref.current?.reset(); router.refresh(); }
  }, [state, router]);

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-sm font-semibold text-ink">Equipe</h2>
        <p className="text-[13px] text-muted">Convide quem vai usar o sistema. Você pode pular e fazer isso depois.</p>
      </div>

      {invited.length > 0 ? (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {invited.map((m) => (
            <li key={m.id} className="anim-field flex items-center justify-between px-3 py-2 text-sm">
              <span className="min-w-0 truncate text-ink">{m.name} <span className="text-faint">· {m.email}</span></span>
              <span className="shrink-0 badge badge-muted">{roleLabel[m.role] ?? m.role}</span>
            </li>
          ))}
        </ul>
      ) : null}

      <form ref={ref} action={action} className="space-y-3 rounded-lg border border-dashed border-line p-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <div><label className="label">Nome</label><input name="name" required className="input" /></div>
          <div><label className="label">E-mail</label><input name="email" type="email" required className="input" /></div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label">Cargo</label>
            <select name="role" defaultValue="secretary" className="select">
              <option value="admin">Administrador</option>
              <option value="manager">Gerente</option>
              <option value="secretary">Secretária</option>
            </select>
          </div>
          <div><label className="label">Senha provisória</label><PasswordInput name="password" minLength={8} required placeholder="Ao menos 8 caracteres" /></div>
        </div>
        <ErrorBanner state={state} />
        <button type="submit" disabled={pending} aria-busy={pending || undefined} data-pending={pending ? "" : undefined} className="btn btn-outline">
          {pending && <Spinner className="mr-2" />}
          {pending ? "Adicionando..." : "Adicionar pessoa"}
        </button>
      </form>

      <Nav step={2} canSkip />
    </div>
  );
}

// ---- Step 3 ----------------------------------------------------------------
function ServicesStep({ services, specialty }: { services: Service[]; specialty: string | null }) {
  const router = useRouter();
  const ref = useRef<HTMLFormElement>(null);
  const [state, action, pending] = useActionState(addServiceStep, undefined);
  useEffect(() => {
    if (state?.ok) { ref.current?.reset(); router.refresh(); }
  }, [state, router]);

  const spec = SPECIALTIES.find((s) => s.key === specialty);

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-sm font-semibold text-ink">Serviços</h2>
        <p className="text-[13px] text-muted">
          O que a clínica oferece. Se você pular, aplicamos uma lista inicial de {spec?.label ?? "sua especialidade"} ao concluir.
        </p>
      </div>

      {services.length > 0 ? (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {services.map((s) => (
            <li key={s.id} className="anim-field flex items-center justify-between px-3 py-2 text-sm">
              <span className="text-ink">{s.name} <span className="text-faint">· {s.durationMin} min</span></span>
              <span className="shrink-0 text-muted">{brl(s.priceCents)}</span>
            </li>
          ))}
        </ul>
      ) : null}

      <form ref={ref} action={action} className="space-y-3 rounded-lg border border-dashed border-line p-3">
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="sm:col-span-1"><label className="label">Serviço</label><input name="name" required className="input" placeholder="Consulta" /></div>
          <div><label className="label">Duração (min)</label><input name="durationMin" type="number" min={5} max={480} defaultValue={30} required className="input" /></div>
          <div><label className="label">Preço (R$)</label><input name="price" type="number" min={0} step="0.01" defaultValue={0} required className="input" /></div>
        </div>
        <ErrorBanner state={state} />
        <button type="submit" disabled={pending} aria-busy={pending || undefined} data-pending={pending ? "" : undefined} className="btn btn-outline">
          {pending && <Spinner className="mr-2" />}
          {pending ? "Adicionando..." : "Adicionar serviço"}
        </button>
      </form>

      <Nav step={3} canSkip />
    </div>
  );
}

// ---- Step 4 ----------------------------------------------------------------
function ProfessionalsStep({ professionals }: { professionals: Member[] }) {
  const router = useRouter();
  const ref = useRef<HTMLFormElement>(null);
  const [state, action, pending] = useActionState(addProfessionalStep, undefined);
  useEffect(() => {
    if (state?.ok) { ref.current?.reset(); router.refresh(); }
  }, [state, router]);

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-sm font-semibold text-ink">Profissionais e horários</h2>
        <p className="text-[13px] text-muted">Quem atende os pacientes. O horário é opcional e vale de segunda a sexta.</p>
      </div>

      {professionals.length > 0 ? (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {professionals.map((m) => (
            <li key={m.id} className="anim-field flex items-center justify-between px-3 py-2 text-sm">
              <span className="min-w-0 truncate text-ink">{m.name} <span className="text-faint">· {m.email}</span></span>
              <span className="shrink-0 badge badge-muted">Médico</span>
            </li>
          ))}
        </ul>
      ) : null}

      <form ref={ref} action={action} className="space-y-3 rounded-lg border border-dashed border-line p-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <div><label className="label">Nome</label><input name="name" required className="input" /></div>
          <div><label className="label">E-mail</label><input name="email" type="email" required className="input" /></div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div><label className="label">Especialidade (opcional)</label><input name="specialty" className="input" placeholder="Ex.: Ortopedia" /></div>
          <div><label className="label">Senha provisória</label><PasswordInput name="password" minLength={8} required placeholder="Ao menos 8 caracteres" /></div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div><label className="label">Início do expediente (opcional)</label><input name="start" type="time" className="input" /></div>
          <div><label className="label">Fim do expediente (opcional)</label><input name="end" type="time" className="input" /></div>
        </div>
        <ErrorBanner state={state} />
        <button type="submit" disabled={pending} aria-busy={pending || undefined} data-pending={pending ? "" : undefined} className="btn btn-outline">
          {pending && <Spinner className="mr-2" />}
          {pending ? "Adicionando..." : "Adicionar profissional"}
        </button>
      </form>

      <Nav step={4} canSkip />
    </div>
  );
}

// ---- Step 5 (finish) -------------------------------------------------------
function FinishStep() {
  return (
    <div className="space-y-4">
      <h2 className="text-sm font-semibold text-ink">Tudo pronto</h2>
      <p className="text-[13px] text-muted">
        Você pode importar pacientes e serviços depois, em Administração. Conclua para entrar no sistema.
        Se você não cadastrou serviços, aplicamos uma lista inicial da sua especialidade agora.
      </p>
      <div className="flex justify-between border-t border-line pt-4">
        <form action={goToStep}>
          <input type="hidden" name="to" value={4} />
          <SubmitButton className="btn btn-outline" pendingLabel="Voltando...">Voltar</SubmitButton>
        </form>
        <form action={finishOnboarding}>
          <SubmitButton className="btn btn-primary" pendingLabel="Concluindo...">Concluir configuração</SubmitButton>
        </form>
      </div>
    </div>
  );
}
