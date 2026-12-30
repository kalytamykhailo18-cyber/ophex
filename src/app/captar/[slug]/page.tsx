import { loadPublicLeadClinic } from "@/lib/public-lead";
import PublicLeadForm from "@/components/public/PublicLeadForm";

export const metadata = { title: "Fale com a clínica" };

// Primeiro valor de um parâmetro de busca como string limpa (searchParams pode
// trazer string | string[] | undefined).
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

export default async function PublicLeadPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { slug } = await params;
  const sp = await searchParams;
  const clinic = await loadPublicLeadClinic(slug);
  // Rastreio de campanha (spec 2): canal = utm_source (ou utm_medium); campanha =
  // utm_campaign. Capturados do link que a clínica divulga no anúncio/post.
  const channel = one(sp.utm_source) ?? one(sp.utm_medium);
  const campaign = one(sp.utm_campaign);

  if (!clinic) {
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center p-6 text-center">
        <h1 className="text-lg font-semibold text-ink">Página indisponível</h1>
        <p className="mt-2 text-sm text-muted">Este link não está ativo. Entre em contato com a clínica.</p>
      </main>
    );
  }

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
            <p className="text-xs opacity-80">Deixe seu contato</p>
          </div>
        </div>
        {clinic.addressText ? <p className="mt-3 text-xs opacity-80">{clinic.addressText}</p> : null}
      </header>

      <div className="card card-pad">
        <PublicLeadForm slug={slug} channel={channel} campaign={campaign} />
      </div>
    </main>
  );
}
