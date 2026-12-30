"use client";

import { useActionState } from "react";
import { submitLead } from "@/lib/actions/public-lead";
import { FieldError } from "@/components/ui/FieldError";
import { Spinner } from "@/components/ui/SubmitButton";
import { useInlineValidation, type FieldValidators } from "@/components/ui/useInlineValidation";

// Validação inline (§136) casando com o servidor (submitLead): nome com ao menos
// 2 caracteres, telefone com ao menos 8, e-mail opcional mas válido se preenchido.
// Mensagens no próprio campo, não o balão nativo, para o visitante não desistir.
const validators: FieldValidators = {
  name: (v) => (v.trim().length >= 2 ? null : "Informe seu nome completo."),
  phone: (v) => (v.trim().length >= 8 ? null : "Informe um telefone válido."),
  email: (v) => {
    const t = v.trim();
    if (!t) return null;
    return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(t) ? null : "E-mail inválido.";
  },
};

export default function PublicLeadForm({ slug, channel, campaign }: { slug: string; channel?: string; campaign?: string }) {
  const [state, action, pending] = useActionState(submitLead, undefined);
  const { validateAll, fieldProps, errorFor, formRef } = useInlineValidation(validators);

  // Sucesso: tela própria (não há redirect, diferente do agendamento). O visitante
  // vê a confirmação clara de que o contato chegou.
  if (state?.ok) {
    return (
      <div className="anim-field text-center" role="status" aria-live="polite">
        <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-success-50 text-success">
          <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>
        </div>
        <h2 className="text-base font-semibold text-ink">Recebemos o seu contato</h2>
        <p className="mt-1 text-sm text-muted">A equipe da clínica vai falar com você em breve. Obrigado!</p>
      </div>
    );
  }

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
      {channel ? <input type="hidden" name="channel" value={channel} /> : null}
      {campaign ? <input type="hidden" name="campaign" value={campaign} /> : null}

      <div>
        <label htmlFor="pl-name" className="mb-1 block text-sm font-medium text-ink">Seu nome</label>
        <input id="pl-name" name="name" required minLength={2} maxLength={160} className="input w-full" placeholder="Nome completo" {...fieldProps("name")} />
        <FieldError id="name-error" message={errorFor("name")} />
      </div>
      <div>
        <label htmlFor="pl-phone" className="mb-1 block text-sm font-medium text-ink">Telefone (WhatsApp)</label>
        <input id="pl-phone" name="phone" required inputMode="tel" maxLength={40} className="input w-full" placeholder="(62) 9 9999-9999" {...fieldProps("phone")} />
        <FieldError id="phone-error" message={errorFor("phone")} />
      </div>
      <div>
        <label htmlFor="pl-email" className="mb-1 block text-sm font-medium text-ink">E-mail (opcional)</label>
        <input id="pl-email" name="email" type="email" maxLength={160} className="input w-full" placeholder="voce@email.com" {...fieldProps("email")} />
        <FieldError id="email-error" message={errorFor("email")} />
      </div>
      <div>
        <label htmlFor="pl-message" className="mb-1 block text-sm font-medium text-ink">Como podemos ajudar? (opcional)</label>
        <textarea id="pl-message" name="message" rows={3} maxLength={1000} className="input w-full resize-y" placeholder="Conte o que você procura." />
      </div>

      {state?.error ? <p className="anim-field rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger" role="alert">{state.error}</p> : null}

      <button type="submit" disabled={pending} aria-busy={pending || undefined} data-pending={pending ? "" : undefined} className="btn btn-primary w-full py-3 text-base">
        {pending ? <Spinner className="mr-2" /> : null}
        {pending ? "Enviando..." : "Enviar contato"}
      </button>
      <p className="text-center text-xs text-muted">Ao enviar, você concorda em ser contatado pela clínica.</p>
    </form>
  );
}
