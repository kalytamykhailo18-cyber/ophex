import { loadPublicClinic, publicServices, publicProfessionals } from "@/lib/public-booking";
import PublicBookingForm from "@/components/public/PublicBookingForm";

export const metadata = { title: "Agendar consulta" };

export default async function PublicBookingPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const clinic = await loadPublicClinic(slug);

  if (!clinic) {
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center p-6 text-center">
        <h1 className="text-lg font-semibold text-ink">Agendamento indisponível</h1>
        <p className="mt-2 text-sm text-muted">Este link de agendamento não está ativo. Entre em contato com a clínica.</p>
      </main>
    );
  }

  const [services, professionals] = await Promise.all([
    publicServices(clinic.companyId),
    publicProfessionals(clinic.companyId, clinic.id),
  ]);

  const brand = clinic.brandColor || "#22385D";

  return (
    <main className="stagger mx-auto min-h-screen max-w-md p-4 sm:p-6">
      <header className="mb-5 rounded-2xl p-5 text-white" style={{ backgroundColor: brand }}>
        <div className="flex items-center gap-3">
          {clinic.logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={clinic.logoUrl} alt="" className="h-11 w-11 rounded-lg bg-white/20 object-contain" />
          ) : (
            <span className="flex h-11 w-11 items-center justify-center rounded-lg bg-white/20 text-base font-bold">{clinic.name.slice(0, 2).toUpperCase()}</span>
          )}
          <div>
            <p className="text-base font-semibold leading-tight">{clinic.name}</p>
            <p className="text-xs opacity-80">Agendamento online</p>
          </div>
        </div>
        {clinic.addressText ? <p className="mt-3 text-xs opacity-80">{clinic.addressText}</p> : null}
      </header>

      {professionals.length === 0 ? (
        <div className="card card-pad text-center text-sm text-muted">
          Esta clínica ainda não tem horários disponíveis para agendamento online. Entre em contato{clinic.phone ? ` pelo telefone ${clinic.phone}` : ""}.
        </div>
      ) : (
        <div className="card card-pad">
          <PublicBookingForm slug={slug} services={services} professionals={professionals} />
        </div>
      )}
    </main>
  );
}
