import Link from "next/link";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { clinics, clinicHolidays } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { updateClinicProfile, saveBusinessHours, togglePublicPage } from "@/lib/actions/clinic-profile";
import { WEEKDAYS, TIMEZONES, LANGUAGES, tzLabel, dayHours, dayHoursSummary, defaultBusinessHours } from "@/lib/clinic-profile";
import PageHeader from "@/components/PageHeader";

export const metadata = { title: "Perfil da clínica" };

const ERRORS: Record<string, string> = {
  profile: "Revise os dados do perfil: o nome é obrigatório e o fuso/idioma precisam ser válidos.",
  color: "A cor da marca precisa ser um hexadecimal, por exemplo #22385D.",
  logo: "O logotipo precisa ser uma URL de imagem (png, jpg, svg ou webp).",
  hours: "Há um horário inválido: a abertura precisa ser antes do fechamento e o intervalo cabe dentro do expediente.",
};

type SP = { clinic?: string; err?: string };

export default async function ClinicProfilePage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireUser();
  await requireCap(user, "settings.view");
  const sp = await searchParams;

  const clinicList = await db.select({ id: clinics.id, name: clinics.name }).from(clinics).where(and(eq(clinics.companyId, user.companyId), tenantFilter(user, clinics.companyId, clinics.id))).orderBy(asc(clinics.name));
  const selectedId = user.clinicId ?? (sp.clinic && clinicList.some((c) => c.id === sp.clinic) ? sp.clinic : clinicList[0]?.id);
  if (!selectedId) {
    return (
      <div>
        <PageHeader title="Perfil da clínica" subtitle="Identidade da clínica no app, nas mensagens e nas páginas públicas." />
        <div className="card p-6 text-sm opacity-70">Nenhuma clínica no seu acesso.</div>
      </div>
    );
  }

  const [clinic] = await db.select().from(clinics).where(eq(clinics.id, selectedId)).limit(1);
  const hours = clinic.businessHours ?? defaultBusinessHours();
  const holidays = await db.select({ id: clinicHolidays.id, date: clinicHolidays.date, name: clinicHolidays.name }).from(clinicHolidays).where(eq(clinicHolidays.clinicId, selectedId)).orderBy(asc(clinicHolidays.date));
  const brand = clinic.brandColor || "#2563eb";

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader title="Perfil da clínica" subtitle="A identidade da clínica no app, nas mensagens, nos documentos e nas páginas públicas.">
        <Link href="/configuracoes" className="btn btn-sm btn-ghost">Administração</Link>
      </PageHeader>

      {/* Seletor de clínica (empresa multi-clínica) */}
      {!user.clinicId && clinicList.length > 1 && (
        <div className="mb-4 flex flex-wrap items-center gap-2 text-xs">
          <span className="opacity-50">Clínica:</span>
          {clinicList.map((c) => (
            <Link key={c.id} href={`/configuracoes/clinica?clinic=${c.id}`} className={`rounded px-2 py-0.5 ${selectedId === c.id ? "bg-brand-50 text-brand" : "opacity-60 hover:opacity-100"}`}>{c.name}</Link>
          ))}
        </div>
      )}

      {sp.err && <div className="mb-4 rounded-lg bg-red-50 p-3 text-sm text-red-800">{ERRORS[sp.err] ?? "Não foi possível salvar. Revise os campos."}</div>}

      <div className="grid gap-5 lg:grid-cols-[1fr_320px]">
        <div className="space-y-5">
          {/* Identidade, contato e idioma */}
          <form action={updateClinicProfile} className="card space-y-4 p-5">
            <input type="hidden" name="clinicId" value={selectedId} />
            <h2 className="text-sm font-semibold">Identidade e marca</h2>
            <label className="block text-sm"><span className="mb-1 block text-xs font-medium opacity-60">Nome da clínica</span>
              <input name="name" required maxLength={160} defaultValue={clinic.name} className="input input-sm w-full" /></label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-sm"><span className="mb-1 block text-xs font-medium opacity-60">Cor da marca</span>
                <input name="brandColor" type="color" defaultValue={brand} className="h-9 w-full rounded border border-black/10" /></label>
              <label className="block text-sm"><span className="mb-1 block text-xs font-medium opacity-60">Logotipo (URL de imagem)</span>
                <input name="logoUrl" defaultValue={clinic.logoUrl ?? ""} placeholder="https://.../logo.png" className="input input-sm w-full" /></label>
            </div>
            <p className="text-[11px] opacity-50">O envio de arquivo com recorte chega junto do armazenamento de imagens; por ora, informe a URL pública do logotipo.</p>

            <h2 className="pt-2 text-sm font-semibold">Contato e endereço</h2>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-sm"><span className="mb-1 block text-xs font-medium opacity-60">Telefone</span>
                <input name="phone" defaultValue={clinic.phone ?? ""} className="input input-sm w-full" /></label>
              <label className="block text-sm"><span className="mb-1 block text-xs font-medium opacity-60">E-mail</span>
                <input name="email" type="email" defaultValue={clinic.email ?? ""} className="input input-sm w-full" /></label>
            </div>
            <label className="block text-sm"><span className="mb-1 block text-xs font-medium opacity-60">Site</span>
              <input name="website" defaultValue={clinic.website ?? ""} placeholder="https://..." className="input input-sm w-full" /></label>
            <label className="block text-sm"><span className="mb-1 block text-xs font-medium opacity-60">Endereço</span>
              <input name="addressText" defaultValue={clinic.addressText ?? ""} placeholder="Rua, número, bairro, cidade" className="input input-sm w-full" /></label>

            <h2 className="pt-2 text-sm font-semibold">Fuso e idioma</h2>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-sm"><span className="mb-1 block text-xs font-medium opacity-60">Fuso horário</span>
                <select name="timezone" defaultValue={clinic.timezone} className="input input-sm w-full">{TIMEZONES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}</select></label>
              <label className="block text-sm"><span className="mb-1 block text-xs font-medium opacity-60">Idioma</span>
                <select name="language" defaultValue={clinic.language} className="input input-sm w-full">{LANGUAGES.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}</select></label>
            </div>
            <p className="text-[11px] opacity-50">Mudar o fuso altera como os horários aparecem e quando os lembretes disparam.</p>
            <button type="submit" className="btn btn-sm btn-primary">Salvar perfil</button>
          </form>

          {/* Horário de funcionamento */}
          <form action={saveBusinessHours} className="card space-y-3 p-5">
            <input type="hidden" name="clinicId" value={selectedId} />
            <h2 className="text-sm font-semibold">Horário de funcionamento</h2>
            <p className="text-xs opacity-60">O horário que a clínica mostra aos pacientes. A janela de agendamento, os buffers e os feriados ficam em <Link href="/configuracoes/disponibilidade" className="text-brand hover:underline">Disponibilidade</Link>.</p>
            <div className="space-y-2">
              {WEEKDAYS.map((d) => {
                const dh = dayHours(hours, d.key);
                return (
                  <div key={d.key} className="grid grid-cols-[90px_auto_1fr] items-center gap-2 text-sm">
                    <span className="opacity-70">{d.label}</span>
                    <label className="flex items-center gap-1 text-xs"><input type="checkbox" name={`d${d.key}_closed`} defaultChecked={dh.closed} /> Fechado</label>
                    <span className="flex flex-wrap items-center gap-1">
                      <input type="time" name={`d${d.key}_open`} defaultValue={dh.open} className="input input-xs w-24" />
                      <span className="opacity-40">até</span>
                      <input type="time" name={`d${d.key}_close`} defaultValue={dh.close} className="input input-xs w-24" />
                      <span className="ml-1 opacity-40">intervalo</span>
                      <input type="time" name={`d${d.key}_breakStart`} defaultValue={dh.breakStart ?? ""} className="input input-xs w-24" />
                      <input type="time" name={`d${d.key}_breakEnd`} defaultValue={dh.breakEnd ?? ""} className="input input-xs w-24" />
                    </span>
                  </div>
                );
              })}
            </div>
            <button type="submit" className="btn btn-sm btn-primary">Salvar horários</button>
          </form>

          {/* Páginas públicas */}
          <div className="card space-y-3 p-5">
            <h2 className="text-sm font-semibold">Páginas públicas</h2>
            <PublicToggle clinicId={selectedId} field="booking" on={clinic.publicBooking} title="Agendamento online" desc="Deixe o paciente marcar sozinho pelos horários disponíveis." />
            {clinic.publicBooking && clinic.publicSlug ? (
              <div className="rounded-lg bg-surface-2 p-3 text-xs">
                <p className="mb-1 font-medium opacity-70">Link público da clínica</p>
                <code className="block break-all rounded bg-black/5 px-2 py-1 text-[11px]">/agendar/{clinic.publicSlug}</code>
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
            <PublicToggle clinicId={selectedId} field="payment" on={clinic.publicPayment} title="Página de pagamento" desc="Uma página pública para o paciente pagar uma cobrança." />
            <p className="text-[11px] opacity-50">O funcionamento real do agendamento online depende das regras em Disponibilidade; o pagamento depende do provedor conectado em Canais e integrações.</p>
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
                <div><p className="text-sm font-semibold leading-tight">{clinic.name}</p><p className="text-xs opacity-80">{tzLabel(clinic.timezone)}</p></div>
              </div>
            </div>
            <div className="space-y-1 p-4 text-xs">
              <p className="font-medium opacity-70">Como o paciente vê</p>
              {clinic.addressText && <p className="opacity-70">{clinic.addressText} · <a className="text-brand hover:underline" href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(clinic.addressText)}`} target="_blank" rel="noreferrer">mapa</a></p>}
              {clinic.phone && <p className="opacity-70">Telefone: {clinic.phone}</p>}
              {clinic.email && <p className="opacity-70">E-mail: {clinic.email}</p>}
            </div>
            <div className="border-t border-black/5 p-4">
              <p className="mb-1 text-xs font-medium opacity-70">Horário</p>
              <ul className="space-y-0.5 text-xs opacity-70">
                {WEEKDAYS.map((d) => <li key={d.key} className="flex justify-between"><span>{d.short}</span><span className="tabular-nums">{dayHoursSummary(dayHours(hours, d.key))}</span></li>)}
              </ul>
              {holidays.length > 0 && <p className="mt-2 text-[11px] opacity-50">{holidays.length} feriado(s) cadastrado(s) em Disponibilidade.</p>}
            </div>
          </div>
          <p className="text-[11px] opacity-50">Esta prévia reflete o que foi salvo. Edite à esquerda e salve para atualizar.</p>
        </div>
      </div>
    </div>
  );
}

function PublicToggle({ clinicId, field, on, title, desc }: { clinicId: string; field: string; on: boolean; title: string; desc: string }) {
  return (
    <form action={togglePublicPage} className="flex items-center justify-between gap-3">
      <input type="hidden" name="clinicId" value={clinicId} />
      <input type="hidden" name="field" value={field} />
      <div><p className="text-sm font-medium">{title} {on ? <span className="badge badge-success ml-1">ativa</span> : <span className="badge badge-muted ml-1">desativada</span>}</p><p className="text-xs opacity-60">{desc}</p></div>
      <button type="submit" className="btn btn-xs btn-outline shrink-0">{on ? "Desativar" : "Ativar"}</button>
    </form>
  );
}
