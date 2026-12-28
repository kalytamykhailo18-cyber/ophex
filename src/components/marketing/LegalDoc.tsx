import { IconArrowRight } from "@/components/icons";

// Um bloco de conteúdo: uma string é um parágrafo; um array de strings vira uma
// lista com marcadores.
export type LegalBlock = string | string[];
export type LegalSection = { id: string; heading: string; blocks: LegalBlock[] };

export default function LegalDoc({
  eyebrow,
  title,
  updated,
  intro,
  sections,
}: {
  eyebrow: string;
  title: string;
  updated: string;
  intro: string;
  sections: LegalSection[];
}) {
  return (
    <div className="stagger">
      {/* Cabeçalho do documento */}
      <div className="border-b border-line pb-8">
        <span className="eyebrow text-brand">{eyebrow}</span>
        <h1 className="mt-2 font-display text-3xl font-bold tracking-tight text-ink sm:text-4xl">{title}</h1>
        <p className="mt-3 text-sm text-faint">Última atualização: {updated}</p>
        <p className="mt-4 max-w-2xl leading-relaxed text-muted">{intro}</p>
      </div>

      <div className="mt-10 grid gap-10 lg:grid-cols-[16rem_1fr]">
        {/* Índice (navegação dentro do documento) */}
        <aside className="lg:sticky lg:top-24 lg:self-start">
          <div className="text-xs font-semibold uppercase tracking-[0.12em] text-faint">Neste documento</div>
          <ul className="mt-3 space-y-1">
            {sections.map((s, i) => (
              <li key={s.id}>
                <a
                  href={`#${s.id}`}
                  className="group flex items-start gap-2 rounded-lg px-2 py-1.5 text-sm text-ink transition-colors hover:bg-canvas hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                >
                  <span className="mt-0.5 w-5 shrink-0 text-right text-xs font-semibold text-brand">
                    {i + 1}.
                  </span>
                  <span>{s.heading}</span>
                </a>
              </li>
            ))}
          </ul>
        </aside>

        {/* Conteúdo */}
        <article className="stagger-cards max-w-3xl space-y-10">
          {sections.map((s, i) => (
            <section key={s.id} id={s.id} className="scroll-mt-24">
              <h2 className="flex items-baseline gap-2 font-display text-xl font-bold tracking-tight text-ink">
                <span className="text-brand">{i + 1}.</span>
                {s.heading}
              </h2>
              <div className="mt-3 space-y-3">
                {s.blocks.map((b, j) =>
                  Array.isArray(b) ? (
                    <ul key={j} className="space-y-2">
                      {b.map((item, k) => (
                        <li key={k} className="flex items-start gap-2.5 text-[15px] leading-relaxed text-muted">
                          <IconArrowRight className="mt-1 h-4 w-4 shrink-0 text-brand-100" />
                          <span>{item}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p key={j} className="text-[15px] leading-relaxed text-muted">
                      {b}
                    </p>
                  ),
                )}
              </div>
            </section>
          ))}
        </article>
      </div>
    </div>
  );
}
