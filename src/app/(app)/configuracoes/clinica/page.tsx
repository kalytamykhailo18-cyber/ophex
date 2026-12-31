import Link from "next/link";
import { headers } from "next/headers";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { clinics, clinicHolidays } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { updateClinicProfile, saveBusinessHours, togglePublicPage, createClinic } from "@/lib/actions/clinic-profile";
import { hasFeature } from "@/lib/entitlements";
import { WEEKDAYS, TIMEZONES, LANGUAGES, tzLabel, dayHours, dayHoursSummary, defaultBusinessHours } from "@/lib/clinic-profile";
import PageHeader from "@/components/PageHeader";
import ToastForm from "@/components/ui/ToastForm";
import { SubmitButton } from "@/components/ui/SubmitButton";
import FilterLink from "@/components/relatorios/FilterLink";
import CopyLinkButton from "@/components/ui/CopyLinkButton";
import LeadTargetForm from "@/components/configuracoes/LeadTargetForm";
import { listPipelines, listStages } from "@/lib/pipelines-server";

export const metadata = { title: "Perfil da clínica" };

type SP = { clinic?: string };

export default async function ClinicProfilePage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireUser();
  await requireCap(user, "settings.view");
  const sp = await searchParams;

  const clinicList = await db.select({ id: clinics.id, name: clinics.name }).from(clinics).where(and(eq(clinics.companyId, user.companyId), tenantFilter(user, clinics.companyId, clinics.id))).orderBy(asc(clinics.name));
  // "Múltiplas unidades" (§11, plano multi_clinic): quem cria nova unidade é um
  // administrador de escopo-empresa (sem vínculo a uma única clínica) e só quando o
  // plano libera. A visibilidade do botão casa o gating da ação (sem shown-but-403).
  const canAddClinic = !user.clinicId && (await hasFeature(user.companyId, "multi_clinic"));
  const selectedId = user.clinicId ?? (sp.clinic && clinicList.some((c) => c.id === sp.clinic) ? sp.clinic : clinicList[0]?.id);
  if (!selectedId) {
    return (
      <div>
        <PageHeader backHref="/configuracoes" backLabel="Administração" title="Perfil da clínica" subtitle="Identidade da clínica no app, nas mensagens e nas páginas públicas." />
        <div className="card p-6 text-sm text-muted">Nenhuma clínica no seu acesso.</div>
      </div>
    );
  }

  const [clinic] = await db.select().from(clinics).where(eq(clinics.id, selectedId)).limit(1);
  const hours = clinic.businessHours ?? defaultBusinessHours();
  const holidays = await db.select({ id: clinicHolidays.id, date: clinicHolidays.date, name: clinicHolidays.name }).from(clinicHolidays).where(eq(clinicHolidays.clinicId, selectedId)).orderBy(asc(clinicHolidays.date));
  const brand = clinic.brandColor || "#2563eb";
  // Link público de agendamento que a clínica divulga (bio do Instagram, WhatsApp):
  // precisa ser ABSOLUTO para abrir fora do app. Copiar só o caminho relativo
  // (/agendar/slug) gera um link quebrado quando colado em qualquer lugar externo.
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "";
  const proto = h.get("x-forwarded-proto") ?? "https";
  const bookingUrl = clinic.publicSlug && host ? `${proto}://${host}/agendar/${clinic.publicSlug}` : null;
  const leadUrl = clinic.publicSlug && host ? `${proto}://${host}/captar/${clinic.publicSlug}` : null;
  // Opções de destino da captação (funil + etapas ativas), só quando a captação está
  // ligada — alimenta o seletor "onde o lead cai no funil".
  const leadPipes = clinic.publicLeadForm
    ? await (async () => {
        const ps = await listPipelines(user);
        return Promise.all(
          ps.map(async (p) => ({
            id: p.id,
            name: p.name,
            stages: (await listStages(user, p.id, { activeOnly: true })).map((s) => ({ key: s.key, label: s.label })),
          })),
        );
      })()
    : [];

  return (
    <div className="stagger mx-auto max-w-5xl">
      <PageHeader backHref="/configuracoes" backLabel="Administração" title="Perfil da clínica" subtitle="A identidade da clínica no app, nas mensagens, nos documentos e nas páginas públicas." />

      {/* Seletor de clínica (empresa multi-clínica) + criar nova unidade */}
      {(( !user.clinicId && clinicList.length > 1) || canAddClinic) && (
        <div className="mb-4 flex flex-wrap items-center gap-2 text-xs">
          {!user.clinicId && clinicList.length > 1 && (
            <>
              <span className="text-faint">Clínica:</span>
              {clinicList.map((c) => (
                <FilterLink key={c.id} href={`/configuracoes/clinica?clinic=${c.id}`} active={selectedId === c.id}>{c.name}</FilterLink>
              ))}
            </>
          )}
          {canAddClinic && (
            <ToastForm action={createClinic} className="flex flex-wrap items-center gap-1.5" data-new-clinic-form>
              <input name="name" required maxLength={160} placeholder="Nome da nova unidade" aria-label="Nome da nova unidade" className="input input-xs max-w-[200px]" />
              <SubmitButton className="btn btn-xs btn-outline" pendingLabel="Criando...">Nova unidade</SubmitButton>
            </ToastForm>
          )}
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-[1fr_320px]">
        <div className="stagger-cards space-y-5">
          {/* Identidade, contato e idioma */}
          <ToastForm action={updateClinicProfile} className="card space-y-4 p-5">
            <input type="hidden" name="clinicId" value={selectedId} />
            <h2 className="text-sm font-semibold">Identidade e marca</h2>
            <label className="block text-sm"><span className="mb-1 block text-xs font-medium text-faint">Nome da clínica</span>
              <input name="name" required maxLength={160} defaultValue={clinic.name} className="input input-sm w-full" /></label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-sm"><span className="mb-1 block text-xs font-medium text-faint">Cor da marca</span>
                <input name="brandColor" type="color" defaultValue={brand} className="h-9 w-full rounded border border-line" /></label>
              <label className="block text-sm"><span className="mb-1 block text-xs font-medium text-faint">Logotipo (URL de imagem)</span>
                <input name="logoUrl" defaultValue={clinic.logoUrl ?? ""} placeholder="https://.../logo.png" className="input input-sm w-full" /></label>
            </div>
            <p className="text-[11px] text-faint">O envio de arquivo com recorte chega junto do armazenamento de imagens; por ora, informe a URL pública do logotipo.</p>

            <h2 className="pt-2 text-sm font-semibold">Contato e endereço</h2>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-sm"><span className="mb-1 block text-xs font-medium text-faint">Telefone</span>
                <input name="phone" defaultValue={clinic.phone ?? ""} className="input input-sm w-full" /></label>
              <label className="block text-sm"><span className="mb-1 block text-xs font-medium text-faint">E-mail</span>
                <input name="email" type="email" defaultValue={clinic.email ?? ""} className="input input-sm w-full" /></label>
            </div>
            <label className="block text-sm"><span className="mb-1 block text-xs font-medium text-faint">Site</span>
              <input name="website" defaultValue={clinic.website ?? ""} placeholder="https://..." className="input input-sm w-full" /></label>
            <label className="block text-sm"><span className="mb-1 block text-xs font-medium text-faint">Endereço</span>
              <input name="addressText" defaultValue={clinic.addressText ?? ""} placeholder="Rua, número, bairro, cidade" className="input input-sm w-full" /></label>

            <h2 className="pt-2 text-sm font-semibold">Fuso e idioma</h2>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-sm"><span className="mb-1 block text-xs font-medium text-faint">Fuso horário</span>
                <select name="timezone" defaultValue={clinic.timezone} className="input input-sm w-full">{TIMEZONES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}</select></label>
              <label className="block text-sm"><span className="mb-1 block text-xs font-medium text-faint">Idioma</span>
                <select name="language" defaultValue={clinic.language} className="input input-sm w-full">{LANGUAGES.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}</select></label>
            </div>
            <p className="text-[11px] text-faint">Mudar o fuso altera como os horários aparecem e quando os lembretes disparam.</p>
            <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Salvando...">Salvar perfil</SubmitButton>
          </ToastForm>

          {/* Horário de funcionamento */}
          <ToastForm action={saveBusinessHours} className="card space-y-3 p-5">
            <input type="hidden" name="clinicId" value={selectedId} />
            <h2 className="text-sm font-semibold">Horário de funcionamento</h2>
            <p className="text-xs text-faint">O horário que a clínica mostra aos pacientes. A janela de agendamento, os buffers e os feriados ficam em <Link href="/configuracoes/disponibilidade" className="link">Disponibilidade</Link>.</p>
            <div className="space-y-2">
              {WEEKDAYS.map((d) => {
                const dh = dayHours(hours, d.key);
                return (
                  <div key={d.key} className="grid grid-cols-[90px_auto_1fr] items-center gap-2 text-sm [&:has(input[type=checkbox]:checked)_[data-hours-times]]:pointer-events-none [&:has(input[type=checkbox]:checked)_[data-hours-times]]:opacity-40">
                    <span className="text-muted">{d.label}</span>
                    <label className="flex items-center gap-1 text-xs"><input type="checkbox" name={`d${d.key}_closed`} defaultChecked={dh.closed} /> Fechado</label>
                    <span data-hours-times className="flex flex-wrap items-center gap-1 transition-opacity">
                      <input type="time" name={`d${d.key}_open`} defaultValue={dh.open} className="input input-xs w-24" />
                      <span className="text-faint">até</span>
                      <input type="time" name={`d${d.key}_close`} defaultValue={dh.close} className="input input-xs w-24" />
                      <span className="ml-1 text-faint">intervalo</span>
                      <input type="time" name={`d${d.key}_breakStart`} defaultValue={dh.breakStart ?? ""} className="input input-xs w-24" />
                      <input type="time" name={`d${d.key}_breakEnd`} defaultValue={dh.breakEnd ?? ""} className="input input-xs w-24" />
                    </span>
                  </div>
                );
              })}
            </div>
            <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Salvando...">Salvar horários</SubmitButton>
          </ToastForm>

          {/* Páginas públicas */}
          <div className="card space-y-3 p-5">
            <h2 className="text-sm font-semibold">Páginas públicas</h2>
            <PublicToggle clinicId={selectedId} field="booking" on={clinic.publicBooking} title="Agendamento online" desc="Deixe o paciente marcar sozinho pelos horários disponíveis." offHint="Ative para gerar um link público de agendamento que você pode copiar, abrir e compartilhar." />
            {clinic.publicBooking && clinic.publicSlug ? (
              <div className="rounded-lg bg-surface-2 p-3 text-xs">
                <p className="mb-1 font-medium text-muted">Link público da clínica</p>
                <div className="flex flex-wrap items-center gap-2">
                  <code className="min-w-0 flex-1 break-all rounded bg-surface px-2 py-1 text-[11px]" data-public-link>{bookingUrl ?? `/agendar/${clinic.publicSlug}`}</code>
                  <CopyLinkButton value={bookingUrl ?? `/agendar/${clinic.publicSlug}`} className="btn btn-xs btn-outline shrink-0" />
                  <a href={`/agendar/${clinic.publicSlug}`} target="_blank" rel="noreferrer" className="btn btn-xs btn-ghost shrink-0">Abrir</a>
                </div>
                <div className="mt-2">
                  <PublicToggle
                    clinicId={selectedId}
                    field="autoconfirm"
                    on={clinic.onlineAutoConfirm}
                    title="Confirmar automaticamente"
                    desc={clinic.onlineAutoConfirm ? "As marcações online já entram confirmadas." : "As marcações online entram como solicitadas e aguardam o balcão confirmar."}
                  />
                </div>
              </div>
            ) : null}
            <PublicToggle clinicId={selectedId} field="lead" on={clinic.publicLeadForm} title="Página de captação de leads" desc="Um link para o visitante deixar o contato e virar lead no funil, sem marcar horário." offHint="Ative para gerar um link de captação que você pode copiar, abrir e compartilhar." />
            {clinic.publicLeadForm && clinic.publicSlug ? (
              <div className="rounded-lg bg-surface-2 p-3 text-xs">
                <p className="mb-1 font-medium text-muted">Link de captação</p>
                <div className="flex flex-wrap items-center gap-2">
                  <code className="min-w-0 flex-1 break-all rounded bg-surface px-2 py-1 text-[11px]" data-lead-link>{leadUrl ?? `/captar/${clinic.publicSlug}`}</code>
                  <CopyLinkButton value={leadUrl ?? `/captar/${clinic.publicSlug}`} className="btn btn-xs btn-outline shrink-0" />
                  <a href={`/captar/${clinic.publicSlug}`} target="_blank" rel="noreferrer" className="btn btn-xs btn-ghost shrink-0">Abrir</a>
                </div>
                <p className="mt-2 text-[11px] text-faint">Os contatos chegam como lead no funil, marcados com a origem &ldquo;Formulário de captação&rdquo;.</p>
                <LeadTargetForm
                  clinicId={selectedId}
                  pipelines={leadPipes}
                  currentPipelineId={clinic.publicLeadPipelineId ?? null}
                  currentStageKey={clinic.publicLeadStageKey ?? null}
                />
              </div>
            ) : null}
            <PublicToggle clinicId={selectedId} field="payment" on={clinic.publicPayment} title="Página de pagamento" desc="Uma página pública para o paciente pagar uma cobrança." offHint="Ative para liberar a página de pagamento público (o link da cobrança é gerado em cada cobrança)." />
            <p className="text-[11px] text-faint">O funcionamento real do agendamento online depende das regras em Disponibilidade; o pagamento depende do provedor conectado em Canais e integrações.</p>
          </div>
        </div>

        {/* Prévia */}
        <div className="space-y-4">
          <div className="card overflow-hidden p-0">
            <div className="p-4 text-white" style={{ backgroundColor: brand }}>
              <div className="flex items-center gap-3">
                {clinic.logoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={clinic.logoUrl} alt="" className="h-10 w-10 rounded bg-white/20 object-contain" />
                ) : (
                  <span className="flex h-10 w-10 items-center justify-center rounded bg-white/20 text-sm font-bold">{clinic.name.slice(0, 2).toUpperCase()}</span>
                )}
                <div><p className="text-sm font-semibold leading-tight">{clinic.name}</p><p className="text-xs text-muted">{tzLabel(clinic.timezone)}</p></div>
              </div>
            </div>
            <div className="space-y-1 p-4 text-xs">
              <p className="font-medium text-muted">Como o paciente vê</p>
              {clinic.addressText && <p className="text-muted">{clinic.addressText} · <a className="link" href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(clinic.addressText)}`} target="_blank" rel="noreferrer">mapa</a></p>}
              {clinic.phone && <p className="text-muted">Telefone: {clinic.phone}</p>}
              {clinic.email && <p className="text-muted">E-mail: {clinic.email}</p>}
            </div>
            <div className="border-t border-line p-4">
              <p className="mb-1 text-xs font-medium text-muted">Horário</p>
              <ul className="space-y-0.5 text-xs text-muted">
                {WEEKDAYS.map((d) => <li key={d.key} className="flex justify-between"><span>{d.short}</span><span className="tabular-nums">{dayHoursSummary(dayHours(hours, d.key))}</span></li>)}
              </ul>
              {holidays.length > 0 && <p className="mt-2 text-[11px] text-faint">{holidays.length} feriado(s) cadastrado(s) em Disponibilidade.</p>}
            </div>
          </div>
          <p className="text-[11px] text-faint">Esta prévia reflete o que foi salvo. Edite à esquerda e salve para atualizar.</p>
        </div>
      </div>
    </div>
  );
}

function PublicToggle({ clinicId, field, on, title, desc, offHint }: { clinicId: string; field: string; on: boolean; title: string; desc: string; offHint?: string }) {
  return (
    <div>
      <ToastForm action={togglePublicPage} className="flex items-center justify-between gap-3">
        <input type="hidden" name="clinicId" value={clinicId} />
        <input type="hidden" name="field" value={field} />
        <div><p className="text-sm font-medium">{title} {on ? <span className="badge badge-success ml-1">ativa</span> : <span className="badge badge-muted ml-1">desativada</span>}</p><p className="text-xs text-faint">{desc}</p></div>
        <SubmitButton className="btn btn-xs btn-outline shrink-0" pendingLabel={on ? "Desativando..." : "Ativando..."}>{on ? "Desativar" : "Ativar"}</SubmitButton>
      </ToastForm>
      {!on && offHint ? <p className="anim-field mt-1 text-[11px] text-faint">{offHint}</p> : null}
    </div>
  );
}
