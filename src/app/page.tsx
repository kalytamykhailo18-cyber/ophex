import Link from "next/link";
import { PLANS as BILLING_PLANS, type PlanId } from "@/lib/billing";
import LandingNav from "@/components/marketing/LandingNav";
import SmoothScroll from "@/components/marketing/SmoothScroll";
import Reveal from "@/components/marketing/Reveal";
import Counter from "@/components/marketing/Counter";
import Faq from "@/components/marketing/Faq";
import {
  IconActivity,
  IconCalendar,
  IconUsers,
  IconFunnel,
  IconMessage,
  IconWallet,
  IconBolt,
  IconSparkles,
  IconShield,
  IconLock,
  IconStar,
  IconArrowRight,
  IconChart,
  IconHeart,
  IconCheck,
  IconGlobe,
  IconPhone,
  IconClock,
} from "@/components/icons";

export const metadata = {
  title: "Ophex — A gestão completa da sua clínica",
  description:
    "Prontuário, agenda, CRM, WhatsApp, pagamentos, automações e inteligência artificial em uma só plataforma. Feito para clínicas e consultórios.",
};

export default function LandingPage() {
  return (
    <div className="bg-surface text-ink">
      <SmoothScroll />
      <LandingNav />

      {/* ============================ HERO ============================ */}
      <section className="relative overflow-hidden bg-brand-700 pt-16 text-white">
        <div className="mf-grid-bg absolute inset-0 opacity-50" />
        <div className="mf-blob pointer-events-none absolute -left-24 top-10 h-96 w-96 rounded-full bg-accent/30 blur-3xl" />
        <div className="mf-blob-2 pointer-events-none absolute -right-24 top-40 h-[28rem] w-[28rem] rounded-full bg-brand-600/60 blur-3xl" />
        <div className="relative mx-auto grid max-w-6xl items-center gap-12 px-5 py-20 lg:grid-cols-2 lg:px-8 lg:py-28">
          <div>
            <Reveal variant="up">
              <span className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/10 px-3 py-1 text-xs font-semibold text-white/90 backdrop-blur">
                <span className="relative flex h-2 w-2">
                  <span className="mf-ring absolute inline-flex h-full w-full rounded-full bg-accent" />
                  <span className="relative inline-flex h-2 w-2 rounded-full bg-accent" />
                </span>
                Plataforma completa para clínicas
              </span>
            </Reveal>
            <Reveal variant="up" delay={80}>
              <h1 className="mt-5 font-display text-4xl font-extrabold leading-[1.08] tracking-tight sm:text-5xl lg:text-[3.4rem]">
                A gestão da sua clínica,
                <br />
                <span className="mf-gradient-text">simples e inteligente.</span>
              </h1>
            </Reveal>
            <Reveal variant="up" delay={160}>
              <p className="mt-5 max-w-lg text-lg leading-relaxed text-white/75">
                Prontuário, agenda, WhatsApp, pagamentos e automações em um só lugar — com
                inteligência artificial que atende, qualifica e resume consultas. Menos faltas,
                mais tempo para o paciente.
              </p>
            </Reveal>
            <Reveal variant="up" delay={240}>
              <div className="mt-8 flex flex-wrap items-center gap-3">
                <Link href="/login" className="mf-shine inline-flex items-center gap-2 rounded-xl bg-white px-6 py-3.5 text-sm font-bold text-brand shadow-xl transition-transform hover:scale-[1.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/90 focus-visible:ring-offset-2 focus-visible:ring-offset-brand-700">
                  Ver demonstração <IconArrowRight className="h-4 w-4" />
                </Link>
                <a href="#recursos" className="inline-flex items-center gap-2 rounded-xl border border-white/20 bg-white/5 px-6 py-3.5 text-sm font-semibold text-white backdrop-blur transition-colors hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:ring-offset-2 focus-visible:ring-offset-brand-700">
                  Conhecer recursos
                </a>
              </div>
            </Reveal>
            <Reveal variant="up" delay={320}>
              <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-white/70">
                {["Sem instalação", "Dados isolados por clínica", "Custo de IA controlado"].map((t) => (
                  <span key={t} className="inline-flex items-center gap-1.5">
                    <IconCheck className="h-4 w-4 text-accent" /> {t}
                  </span>
                ))}
              </div>
            </Reveal>
          </div>

          <Reveal variant="scale" delay={200}>
            <HeroMock />
          </Reveal>
        </div>

        <div className="relative h-16 w-full">
          <svg viewBox="0 0 1440 80" preserveAspectRatio="none" className="absolute bottom-0 h-16 w-full">
            <path d="M0 80V40C240 10 480 0 720 10s480 40 720 30v40Z" fill="var(--color-surface)" />
          </svg>
        </div>
      </section>

      {/* ============================ MARQUEE ============================ */}
      <section className="border-b border-line bg-surface py-8">
        <p className="mb-5 text-center text-xs font-semibold uppercase tracking-[0.12em] text-faint">
          Feito para a rotina de consultórios e clínicas
        </p>
        <div className="mf-marquee-group relative flex overflow-hidden [mask-image:linear-gradient(90deg,transparent,#000_12%,#000_88%,transparent)]">
          <div className="mf-marquee flex shrink-0 items-center gap-10 pr-10">
            {[...MARQUEE, ...MARQUEE].map((m, i) => (
              <span key={i} className="whitespace-nowrap text-lg font-semibold text-line-strong">
                {m}
              </span>
            ))}
          </div>
        </div>
      </section>

      {/* ============================ STATS ============================ */}
      <section className="bg-surface py-16">
        <div className="mx-auto grid max-w-6xl grid-cols-2 gap-6 px-5 lg:grid-cols-4 lg:px-8">
          {STATS.map((s, i) => (
            <Reveal key={s.label} variant="up" delay={i * 90}>
              <div className="text-center">
                <div className="font-display text-4xl font-extrabold tracking-tight text-brand lg:text-5xl">
                  {s.prefix}
                  <Counter to={s.to} suffix={s.suffix} />
                </div>
                <div className="mt-2 text-sm text-muted">{s.label}</div>
              </div>
            </Reveal>
          ))}
        </div>
      </section>

      {/* ============================ PROBLEM ============================ */}
      <section className="mf-dot-bg bg-canvas py-20">
        <div className="mx-auto max-w-6xl px-5 lg:px-8">
          <Reveal variant="up">
            <div className="mx-auto max-w-2xl text-center">
              <span className="eyebrow text-danger">O problema</span>
              <h2 className="mt-2 font-display text-3xl font-bold tracking-tight sm:text-4xl">
                A clínica perde tempo e pacientes no caminho
              </h2>
              <p className="mt-3 text-muted">
                Informação espalhada em caderno, planilha, WhatsApp pessoal e papel. O resultado
                aparece no fim do mês.
              </p>
            </div>
          </Reveal>
          <div className="mt-12 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {PROBLEMS.map((p, i) => (
              <Reveal key={p.title} variant="up" delay={i * 80}>
                <div className="card card-pad h-full">
                  <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-danger-50 text-danger">
                    <p.Icon className="h-5 w-5" />
                  </span>
                  <h3 className="mt-3 font-semibold text-ink">{p.title}</h3>
                  <p className="mt-1 text-sm text-muted">{p.body}</p>
                </div>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      {/* ============================ FEATURES GRID ============================ */}
      <section id="recursos" className="scroll-mt-20 bg-surface py-20">
        <div className="mx-auto max-w-6xl px-5 lg:px-8">
          <Reveal variant="up">
            <div className="mx-auto max-w-2xl text-center">
              <span className="eyebrow text-accent">Tudo integrado</span>
              <h2 className="mt-2 font-display text-3xl font-bold tracking-tight sm:text-4xl">
                Oito módulos, uma plataforma
              </h2>
              <p className="mt-3 text-muted">
                Cada área da clínica conversa com a próxima. O paciente entra como lead e segue
                até o retorno, sem retrabalho.
              </p>
            </div>
          </Reveal>
          <div className="mt-12 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {FEATURES.map((f, i) => (
              <Reveal key={f.title} variant="up" delay={(i % 4) * 70}>
                <div className="card card-hover card-pad h-full">
                  <span className={`flex h-11 w-11 items-center justify-center rounded-xl ${f.tone}`}>
                    <f.Icon className="h-5 w-5" />
                  </span>
                  <h3 className="mt-4 font-semibold text-ink">{f.title}</h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-muted">{f.body}</p>
                </div>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      {/* ============================ SPOTLIGHT 1 — prontuário/agenda ============================ */}
      <section className="bg-canvas py-20">
        <div className="mx-auto grid max-w-6xl items-center gap-12 px-5 lg:grid-cols-2 lg:px-8">
          <Reveal variant="left">
            <div>
              <span className="eyebrow text-brand">Prontuário + Agenda</span>
              <h2 className="mt-2 font-display text-3xl font-bold tracking-tight sm:text-4xl">
                O histórico do paciente e o dia inteiro em uma tela
              </h2>
              <p className="mt-4 text-muted">
                Registre a evolução, veja consultas anteriores e confirme o dia por WhatsApp em um
                clique. A agenda já sabe quem confirmou, quem faltou e quem precisa de retorno.
              </p>
              <ul className="mt-6 space-y-3">
                {["Prontuário com evolução, queixa e CID", "Confirmação automática por WhatsApp", "Status de cada consulta em tempo real"].map((t) => (
                  <li key={t} className="flex items-start gap-3">
                    <span className="mt-0.5 flex h-5 w-5 items-center justify-center rounded-full bg-brand-50 text-brand"><IconCheck className="h-3.5 w-3.5" /></span>
                    <span className="text-sm text-ink">{t}</span>
                  </li>
                ))}
              </ul>
            </div>
          </Reveal>
          <Reveal variant="right" delay={120}>
            <RecordMock />
          </Reveal>
        </div>
      </section>

      {/* ============================ SPOTLIGHT 2 — WhatsApp ============================ */}
      <section className="bg-surface py-20">
        <div className="mx-auto grid max-w-6xl items-center gap-12 px-5 lg:grid-cols-2 lg:px-8">
          <Reveal variant="left" className="order-2 lg:order-1">
            <ChatMock />
          </Reveal>
          <Reveal variant="right" delay={120} className="order-1 lg:order-2">
            <div>
              <span className="eyebrow text-[color:var(--color-wa)]">WhatsApp integrado</span>
              <h2 className="mt-2 font-display text-3xl font-bold tracking-tight sm:text-4xl">
                Toda a clínica atende no mesmo número
              </h2>
              <p className="mt-4 text-muted">
                Um inbox compartilhado onde secretária e equipe veem a conversa, respondem e
                marcam a consulta — sem usar o celular pessoal de ninguém. Cada mensagem fica
                ligada à ficha do paciente.
              </p>
              <ul className="mt-6 space-y-3">
                {["Inbox único para toda a equipe", "Conversa ligada ao prontuário", "Sugestão de resposta por IA"].map((t) => (
                  <li key={t} className="flex items-start gap-3">
                    <span className="mt-0.5 flex h-5 w-5 items-center justify-center rounded-full bg-[color:var(--color-wa)]/10 text-[color:var(--color-wa)]"><IconCheck className="h-3.5 w-3.5" /></span>
                    <span className="text-sm text-ink">{t}</span>
                  </li>
                ))}
              </ul>
            </div>
          </Reveal>
        </div>
      </section>

      {/* ============================ AI SECTION ============================ */}
      <section id="ia" className="relative scroll-mt-20 overflow-hidden bg-brand-700 py-24 text-white">
        <div className="mf-grid-bg absolute inset-0 opacity-40" />
        <div className="mf-blob-2 pointer-events-none absolute -right-20 top-10 h-96 w-96 rounded-full bg-accent/25 blur-3xl" />
        <div className="relative mx-auto grid max-w-6xl items-center gap-14 px-5 lg:grid-cols-2 lg:px-8">
          <Reveal variant="left">
            <div>
              <span className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/10 px-3 py-1 text-xs font-semibold backdrop-blur">
                <IconSparkles className="h-3.5 w-3.5 text-accent" /> Inteligência artificial
              </span>
              <h2 className="mt-4 font-display text-3xl font-bold tracking-tight sm:text-4xl">
                A IA que trabalha com a clínica — sem explodir o custo
              </h2>
              <p className="mt-4 max-w-lg text-white/75">
                No WhatsApp ela lê a conversa, qualifica o paciente e sugere a resposta que leva ao
                agendamento. No consultório, transcreve e resume a consulta em um rascunho que o
                médico revisa antes de salvar.
              </p>
              <div className="mt-8 grid gap-4 sm:grid-cols-2">
                {AI_POINTS.map((p) => (
                  <div key={p.title} className="rounded-2xl border border-white/10 bg-white/5 p-4 backdrop-blur">
                    <p.Icon className="h-5 w-5 text-accent" />
                    <div className="mt-2 text-sm font-semibold">{p.title}</div>
                    <div className="mt-0.5 text-xs text-white/65">{p.body}</div>
                  </div>
                ))}
              </div>
            </div>
          </Reveal>
          <Reveal variant="right" delay={120}>
            <AiMock />
          </Reveal>
        </div>
      </section>

      {/* ============================ HOW IT WORKS ============================ */}
      <section className="bg-surface py-20">
        <div className="mx-auto max-w-6xl px-5 lg:px-8">
          <Reveal variant="up">
            <div className="mx-auto max-w-2xl text-center">
              <span className="eyebrow text-accent">Simples de começar</span>
              <h2 className="mt-2 font-display text-3xl font-bold tracking-tight sm:text-4xl">Em três passos</h2>
            </div>
          </Reveal>
          <div className="relative mt-14 grid gap-8 lg:grid-cols-3">
            <div className="absolute left-0 right-0 top-7 hidden h-px bg-gradient-to-r from-transparent via-line-strong to-transparent lg:block" />
            {STEPS.map((s, i) => (
              <Reveal key={s.title} variant="up" delay={i * 120}>
                <div className="relative text-center">
                  <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-brand text-lg font-extrabold text-white shadow-[var(--shadow-lift)]">
                    {i + 1}
                  </div>
                  <h3 className="mt-5 font-semibold text-ink">{s.title}</h3>
                  <p className="mt-1.5 text-sm text-muted">{s.body}</p>
                </div>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      {/* ============================ FUNNEL SPOTLIGHT ============================ */}
      <section className="bg-canvas py-20">
        <div className="mx-auto grid max-w-6xl items-center gap-12 px-5 lg:grid-cols-2 lg:px-8">
          <Reveal variant="left">
            <div>
              <span className="eyebrow text-brand">CRM + Funil</span>
              <h2 className="mt-2 font-display text-3xl font-bold tracking-tight sm:text-4xl">
                Nenhum paciente cai no esquecimento
              </h2>
              <p className="mt-4 text-muted">
                Do primeiro contato ao retorno, cada paciente tem uma etapa. Você vê onde ele está,
                de onde veio e o que falta fazer — e a automação cuida dos lembretes.
              </p>
              <div className="mt-6 flex flex-wrap gap-2">
                {["Novo lead", "Em contato", "Agendado", "Atendido", "Retorno"].map((s) => (
                  <span key={s} className="badge badge-info">{s}</span>
                ))}
              </div>
            </div>
          </Reveal>
          <Reveal variant="right" delay={120}>
            <FunnelMock />
          </Reveal>
        </div>
      </section>

      {/* ============================ SECURITY ============================ */}
      <section id="seguranca" className="scroll-mt-20 bg-surface py-20">
        <div className="mx-auto max-w-6xl px-5 lg:px-8">
          <Reveal variant="up">
            <div className="mx-auto max-w-2xl text-center">
              <span className="eyebrow text-brand">Confiança</span>
              <h2 className="mt-2 font-display text-3xl font-bold tracking-tight sm:text-4xl">
                Dados de saúde pedem seriedade
              </h2>
              <p className="mt-3 text-muted">
                Cada clínica enxerga apenas os seus próprios pacientes. Isolamento testado, acesso
                por função e boas práticas de LGPD desde o primeiro dia.
              </p>
            </div>
          </Reveal>
          <div className="mt-12 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {SECURITY.map((s, i) => (
              <Reveal key={s.title} variant="scale" delay={i * 80}>
                <div className="card card-pad h-full text-center">
                  <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-50 text-brand">
                    <s.Icon className="h-6 w-6" />
                  </span>
                  <h3 className="mt-4 font-semibold text-ink">{s.title}</h3>
                  <p className="mt-1 text-sm text-muted">{s.body}</p>
                </div>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      {/* ============================ PERSONAS ============================ */}
      <section className="mf-dot-bg bg-canvas py-20">
        <div className="mx-auto max-w-6xl px-5 lg:px-8">
          <Reveal variant="up">
            <div className="mx-auto max-w-2xl text-center">
              <span className="eyebrow text-accent">Para a equipe toda</span>
              <h2 className="mt-2 font-display text-3xl font-bold tracking-tight sm:text-4xl">
                Cada pessoa da clínica ganha algo
              </h2>
            </div>
          </Reveal>
          <div className="mt-12 grid gap-6 lg:grid-cols-3">
            {PERSONAS.map((p, i) => (
              <Reveal key={p.role} variant="up" delay={i * 100}>
                <div className="card card-pad h-full">
                  <div className="flex items-center gap-1 text-accent">
                    {Array.from({ length: 5 }).map((_, k) => (
                      <IconStar key={k} className="h-4 w-4 fill-current" />
                    ))}
                  </div>
                  <p className="mt-4 text-[15px] leading-relaxed text-ink">&ldquo;{p.quote}&rdquo;</p>
                  <div className="mt-5 flex items-center gap-3 border-t border-line pt-4">
                    <span className="avatar">{p.initials}</span>
                    <div>
                      <div className="text-sm font-semibold text-ink">{p.role}</div>
                      <div className="text-xs text-faint">{p.detail}</div>
                    </div>
                  </div>
                </div>
              </Reveal>
            ))}
          </div>
          <p className="mt-6 text-center text-xs text-faint">Cenários ilustrativos de uso da plataforma.</p>
        </div>
      </section>

      {/* ============================ PRICING ============================ */}
      <section id="precos" className="scroll-mt-20 bg-surface py-20">
        <div className="mx-auto max-w-6xl px-5 lg:px-8">
          <Reveal variant="up">
            <div className="mx-auto max-w-2xl text-center">
              <span className="eyebrow text-brand">Planos</span>
              <h2 className="mt-2 font-display text-3xl font-bold tracking-tight sm:text-4xl">
                Preço que cabe na clínica
              </h2>
              <p className="mt-3 text-muted">Mensal, sem fidelidade. Comece pequeno e cresça quando fizer sentido.</p>
            </div>
          </Reveal>
          <div className="mt-12 grid items-stretch gap-6 lg:grid-cols-3">
            {PLANS.map((p, i) => (
              <Reveal key={p.name} variant="up" delay={i * 100}>
                <div className={`relative flex h-full flex-col rounded-3xl border p-7 ${p.featured ? "border-brand bg-brand-700 text-white shadow-[var(--shadow-pop)]" : "border-line bg-surface shadow-[var(--shadow-card)]"}`}>
                  {p.featured ? (
                    <span className="absolute -top-3 left-1/2 -translate-x-1/2 rounded-full bg-accent px-3 py-1 text-xs font-bold text-white shadow">
                      Mais escolhido
                    </span>
                  ) : null}
                  <h3 className={`font-display text-lg font-bold ${p.featured ? "text-white" : "text-ink"}`}>{p.name}</h3>
                  <p className={`mt-1 text-sm ${p.featured ? "text-white/70" : "text-muted"}`}>{p.tagline}</p>
                  <div className="mt-5 flex items-end gap-1">
                    <span className={`text-sm ${p.featured ? "text-white/70" : "text-faint"}`}>R$</span>
                    <span className="font-display text-4xl font-extrabold tracking-tight">
                      {(BILLING_PLANS[p.planId].priceCents / 100).toLocaleString("pt-BR", { maximumFractionDigits: 2 })}
                    </span>
                    <span className={`pb-1 text-sm ${p.featured ? "text-white/70" : "text-faint"}`}>/mês</span>
                  </div>
                  <ul className="mt-6 flex-1 space-y-2.5">
                    {p.features.map((f) => (
                      <li key={f} className="flex items-start gap-2.5 text-sm">
                        <IconCheck className={`mt-0.5 h-4 w-4 shrink-0 ${p.featured ? "text-accent" : "text-brand"}`} />
                        <span className={p.featured ? "text-white/85" : "text-ink"}>{f}</span>
                      </li>
                    ))}
                  </ul>
                  <Link
                    href="/login"
                    className={`mf-shine mt-7 inline-flex items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm font-bold transition-transform hover:scale-[1.02] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 ${
                      p.featured ? "bg-white text-brand" : "bg-brand text-white"
                    }`}
                  >
                    Começar <IconArrowRight className="h-4 w-4" />
                  </Link>
                </div>
              </Reveal>
            ))}
          </div>
          <p className="mt-6 text-center text-xs text-faint">Valores de referência por unidade. Planos finais definidos com a clínica.</p>
        </div>
      </section>

      {/* ============================ INTEGRATIONS ============================ */}
      <section className="bg-canvas py-16">
        <div className="mx-auto max-w-5xl px-5 text-center lg:px-8">
          <Reveal variant="up">
            <span className="eyebrow text-faint">Conecta com o que você já usa</span>
            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              {INTEGRATIONS.map((n) => (
                <span key={n} className="rounded-full border border-line bg-surface px-5 py-2.5 text-sm font-semibold text-muted shadow-[var(--shadow-card)]">
                  {n}
                </span>
              ))}
            </div>
          </Reveal>
        </div>
      </section>

      {/* ============================ FAQ ============================ */}
      <section id="faq" className="scroll-mt-20 bg-surface py-20">
        <div className="mx-auto max-w-6xl px-5 lg:px-8">
          <Reveal variant="up">
            <div className="mx-auto mb-12 max-w-2xl text-center">
              <span className="eyebrow text-brand">Dúvidas</span>
              <h2 className="mt-2 font-display text-3xl font-bold tracking-tight sm:text-4xl">Perguntas frequentes</h2>
            </div>
          </Reveal>
          <Reveal variant="up" delay={80}>
            <Faq items={FAQ} />
          </Reveal>
        </div>
      </section>

      {/* ============================ FINAL CTA ============================ */}
      <section className="bg-surface px-5 pb-20 lg:px-8">
        <Reveal variant="scale">
          <div className="relative mx-auto max-w-5xl overflow-hidden rounded-[2rem] bg-brand-700 px-8 py-16 text-center text-white shadow-[var(--shadow-pop)]">
            <div className="mf-grid-bg absolute inset-0 opacity-40" />
            <div className="mf-blob pointer-events-none absolute -left-16 -top-16 h-72 w-72 rounded-full bg-accent/30 blur-3xl" />
            <div className="relative">
              <h2 className="font-display text-3xl font-bold tracking-tight sm:text-4xl">
                Pronto para organizar a sua clínica?
              </h2>
              <p className="mx-auto mt-3 max-w-xl text-white/75">
                Entre na demonstração e veja a plataforma funcionando com dados de exemplo — sem
                compromisso.
              </p>
              <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
                <Link href="/login" className="mf-shine inline-flex items-center gap-2 rounded-xl bg-white px-6 py-3.5 text-sm font-bold text-brand shadow-xl transition-transform hover:scale-[1.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/90 focus-visible:ring-offset-2 focus-visible:ring-offset-brand-700">
                  Ver demonstração <IconArrowRight className="h-4 w-4" />
                </Link>
                <a href="#precos" className="inline-flex items-center gap-2 rounded-xl border border-white/20 px-6 py-3.5 text-sm font-semibold text-white transition-colors hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:ring-offset-2 focus-visible:ring-offset-brand-700">
                  Ver planos
                </a>
              </div>
            </div>
          </div>
        </Reveal>
      </section>

      {/* ============================ FOOTER ============================ */}
      <footer className="border-t border-line bg-canvas py-12">
        <div className="mx-auto grid max-w-6xl gap-8 px-5 lg:grid-cols-4 lg:px-8">
          <div>
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand text-white"><IconActivity className="h-5 w-5" /></span>
              <span className="font-display text-lg font-extrabold tracking-tight text-ink">Ophex</span>
            </div>
            <p className="mt-3 max-w-xs text-sm text-muted">
              A plataforma completa para clínicas e consultórios: gestão, atendimento e
              inteligência em um só lugar.
            </p>
          </div>
          {FOOTER_COLS.map((col) => (
            <div key={col.title}>
              <div className="text-sm font-semibold text-ink">{col.title}</div>
              <ul className="mt-3 space-y-2">
                {col.links.map((l) => (
                  <li key={l.label}>
                    <a href={l.href} className="rounded text-sm text-muted transition-colors hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas">{l.label}</a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <div className="mx-auto mt-10 flex max-w-6xl flex-col items-center justify-between gap-3 border-t border-line px-5 pt-6 text-xs text-faint lg:flex-row lg:px-8">
          <span>© {new Date().getFullYear()} Ophex. Todos os direitos reservados.</span>
          <span className="flex items-center gap-1.5"><IconHeart className="h-3.5 w-3.5 text-danger" /> Feito para quem cuida de pessoas</span>
        </div>
      </footer>
    </div>
  );
}

/* ======================================================================
   Data
====================================================================== */
const MARQUEE = ["Ortopedia", "Fisioterapia", "Dermatologia", "Odontologia", "Pediatria", "Nutrição", "Psicologia", "Cardiologia"];

const STATS = [
  { prefix: "", to: 40, suffix: "%", label: "menos faltas com lembretes" },
  { prefix: "+", to: 3, suffix: "h", label: "economizadas por dia" },
  { prefix: "", to: 8, suffix: "", label: "módulos integrados" },
  { prefix: "", to: 1, suffix: "", label: "número para toda a equipe" },
];

const PROBLEMS = [
  { Icon: IconClock, title: "Faltas e esquecimentos", body: "Paciente não confirma, não aparece, e o horário fica vazio." },
  { Icon: IconMessage, title: "WhatsApp no celular pessoal", body: "A conversa fica com uma pessoa só e some quando ela sai." },
  { Icon: IconFunnel, title: "Leads que esfriam", body: "Quem pediu orçamento e não agendou simplesmente some." },
  { Icon: IconWallet, title: "Cobranças perdidas", body: "Você só descobre o que ficou pendente no fim do mês." },
  { Icon: IconActivity, title: "Prontuário em papel", body: "Histórico espalhado, difícil de achar na hora da consulta." },
  { Icon: IconChart, title: "Sem visão do negócio", body: "Nenhum número claro de agenda, receita ou retorno." },
];

const FEATURES = [
  { Icon: IconActivity, tone: "bg-brand-50 text-brand", title: "Prontuário eletrônico", body: "Evolução, queixa, diagnóstico e histórico sempre à mão." },
  { Icon: IconUsers, tone: "bg-accent-50 text-accent", title: "CRM de pacientes", body: "Cadastro, origem e etapa de cada pessoa em um lugar." },
  { Icon: IconCalendar, tone: "bg-warn-50 text-warn", title: "Agenda inteligente", body: "Status de cada consulta e confirmação por WhatsApp." },
  { Icon: IconMessage, tone: "bg-[color:var(--color-wa)]/10 text-[color:var(--color-wa)]", title: "WhatsApp Business", body: "Inbox compartilhado ligado à ficha do paciente." },
  { Icon: IconWallet, tone: "bg-success-50 text-success", title: "Pagamentos", body: "Cobranças em PIX, cartão e boleto, pago e a receber." },
  { Icon: IconBolt, tone: "bg-brand-50 text-brand", title: "Automações", body: "Lembretes, follow-up e reativação de leads no automático." },
  { Icon: IconFunnel, tone: "bg-accent-50 text-accent", title: "Funil de captação", body: "Do lead ao retorno, sem ninguém cair no esquecimento." },
  { Icon: IconSparkles, tone: "bg-warn-50 text-warn", title: "Inteligência artificial", body: "Atende, qualifica e resume consultas — com custo controlado." },
];

const AI_POINTS = [
  { Icon: IconMessage, title: "Atende e qualifica", body: "Lê a conversa e sugere a resposta certa." },
  { Icon: IconActivity, title: "Resume a consulta", body: "Rascunho estruturado para o médico revisar." },
  { Icon: IconWallet, title: "Custo controlado", body: "Modelo barato por padrão, trecho relevante só." },
  { Icon: IconGlobe, title: "Provedor flexível", body: "OpenAI, Gemini ou modelos abertos por config." },
];

const STEPS = [
  { title: "Conecte a clínica", body: "Crie as unidades, cadastre a equipe e importe os pacientes." },
  { title: "Atenda e organize", body: "Agenda, WhatsApp e prontuário no mesmo fluxo de trabalho." },
  { title: "Cresça com dados", body: "Automação e IA cuidam do retorno e do que não pode esfriar." },
];

const SECURITY = [
  { Icon: IconShield, title: "Isolamento por clínica", body: "Cada empresa vê só os seus dados. Testado de verdade." },
  { Icon: IconLock, title: "Acesso por função", body: "Dono, admin, médico e secretária com permissões próprias." },
  { Icon: IconActivity, title: "Boas práticas LGPD", body: "Dados tratados com responsabilidade desde o início." },
  { Icon: IconHeart, title: "Feito com médicos", body: "Construído ouvindo a rotina real do consultório." },
];

const PERSONAS = [
  { initials: "SE", role: "Secretária", detail: "Recepção e agenda", quote: "Vejo tudo em uma tela e confirmo o dia por WhatsApp sem sair do sistema." },
  { initials: "MD", role: "Médico", detail: "Atendimento", quote: "A consulta vira um resumo pronto para revisar. O prontuário fica completo sem digitar tudo." },
  { initials: "DO", role: "Dono", detail: "Gestão", quote: "Finalmente enxergo agenda, receita e retorno sem pedir relatório para ninguém." },
];

// Copy de marketing por plano (nome exibido, tagline, bullets, destaque) fica aqui;
// o PREÇO vem de lib/billing (planId), fonte única do que é realmente cobrado. Sem
// isto o preço anunciado era um literal duplicado ("197"/"347"/"497") e mudar o
// valor cobrado em billing.ts deixaria a landing anunciando o preço antigo.
const PLANS: { planId: PlanId; name: string; tagline: string; featured: boolean; features: string[] }[] = [
  {
    planId: "essencial",
    name: "Essencial",
    tagline: "Para quem está começando a organizar",
    featured: false,
    features: ["Prontuário eletrônico", "Agenda e pacientes", "Funil de captação", "1 unidade"],
  },
  {
    planId: "profissional",
    name: "Profissional",
    tagline: "A clínica rodando no automático",
    featured: true,
    features: ["Tudo do Essencial", "WhatsApp compartilhado", "Pagamentos e financeiro", "Automações de follow-up", "Até 3 unidades"],
  },
  {
    planId: "premium",
    name: "Clínica",
    tagline: "Escala com inteligência",
    featured: false,
    features: ["Tudo do Profissional", "IA de atendimento e resumo", "Unidades ilimitadas", "Suporte prioritário"],
  },
];

const INTEGRATIONS = ["WhatsApp Business", "PIX", "Asaas", "Mercado Pago", "Stripe", "Google Calendar", "OpenAI", "Gemini"];

const FAQ = [
  { q: "Preciso instalar algo?", a: "Não. O Ophex roda no navegador, em qualquer computador ou celular. Você acessa com e-mail e senha." },
  { q: "Os dados de uma clínica aparecem para outra?", a: "Nunca. Cada clínica enxerga apenas os seus próprios pacientes, agendas e financeiro. O isolamento é aplicado em cada leitura e escrita e é testado automaticamente." },
  { q: "A IA é obrigatória? E o custo?", a: "Não é obrigatória. Sem uma chave de IA, todos os módulos funcionam manualmente. Quando ativada, usa um modelo barato por padrão e recebe só o trecho relevante, para manter o custo baixo." },
  { q: "Consigo usar meu WhatsApp atual?", a: "O atendimento começa pelo inbox com link direto e, na ativação da API oficial do WhatsApp Business, passa a enviar e receber pelo número da clínica." },
  { q: "Serve para mais de uma unidade?", a: "Sim. A plataforma é multiunidade desde a base: uma empresa pode ter várias clínicas, cada usuário com o acesso certo." },
  { q: "Como funciona a cobrança dos pacientes?", a: "Você registra cobranças em PIX, cartão ou boleto e acompanha o que foi pago e o que está pendente. A emissão real conecta a um provedor como Asaas, Mercado Pago ou Stripe." },
];

const FOOTER_COLS = [
  { title: "Produto", links: [{ label: "Recursos", href: "#recursos" }, { label: "Inteligência", href: "#ia" }, { label: "Preços", href: "#precos" }, { label: "Segurança", href: "#seguranca" }] },
  { title: "Plataforma", links: [{ label: "Entrar", href: "/login" }, { label: "Demonstração", href: "/login" }, { label: "FAQ", href: "#faq" }] },
  { title: "Legal", links: [{ label: "Política de Privacidade", href: "/privacidade" }, { label: "Termos de uso", href: "/termos" }] },
];

/* ======================================================================
   Mockups (built in HTML, no screenshots)
====================================================================== */
function HeroMock() {
  return (
    <div aria-hidden="true" className="mf-bob relative mx-auto w-full max-w-md rounded-3xl border border-white/15 bg-white/10 p-3 shadow-2xl backdrop-blur-sm">
      <div className="rounded-2xl bg-surface p-4 text-ink">
        <div className="flex items-center justify-between">
          <div className="text-sm font-bold">Painel</div>
          <span className="badge badge-success"><span className="dot" /> Ao vivo</span>
        </div>
        <div className="mt-3 grid grid-cols-3 gap-2">
          {[["Hoje", "8"], ["A confirmar", "3"], ["Receita", "R$ 7,2k"]].map(([l, v]) => (
            <div key={l} className="rounded-xl bg-canvas p-2.5">
              <div className="font-display text-lg font-bold text-brand">{v}</div>
              <div className="text-[10px] text-muted">{l}</div>
            </div>
          ))}
        </div>
        <div className="mt-3 rounded-xl border border-line p-3">
          <div className="mb-2 text-[11px] font-semibold text-faint">Funil</div>
          {[["Leads", 90, "bg-sky-400"], ["Agendado", 62, "bg-amber-400"], ["Atendido", 44, "bg-emerald-500"]].map(([l, w, c]) => (
            <div key={l as string} className="mb-2 last:mb-0">
              <div className="mb-1 flex justify-between text-[10px] text-muted"><span>{l}</span></div>
              <div className="h-1.5 w-full rounded-full bg-brand-50"><div className={`h-1.5 rounded-full ${c}`} style={{ width: `${w}%` }} /></div>
            </div>
          ))}
        </div>
      </div>
      <div className="absolute -bottom-5 -left-5 hidden rotate-[-4deg] rounded-2xl border border-line bg-surface p-3 shadow-xl sm:block">
        <div className="flex items-center gap-2">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[color:var(--color-wa)]/10 text-[color:var(--color-wa)]"><IconMessage className="h-4 w-4" /></span>
          <div>
            <div className="text-[11px] font-bold text-ink">Nova mensagem</div>
            <div className="text-[10px] text-muted">Confirmar consulta?</div>
          </div>
        </div>
      </div>
    </div>
  );
}

function RecordMock() {
  return (
    <div aria-hidden="true" className="mx-auto w-full max-w-md space-y-3">
      <div className="card card-pad">
        <div className="flex items-center gap-3">
          <span className="avatar h-11 w-11">MS</span>
          <div>
            <div className="font-semibold text-ink">Maria Silva</div>
            <div className="text-xs text-faint">Unidade Centro · Retorno</div>
          </div>
          <span className="ml-auto badge badge-success"><span className="dot" /> Confirmada</span>
        </div>
      </div>
      {[
        { d: "12 de março", c: "Dor lombar", n: "Melhora após fisioterapia. Mantida conduta.", cid: "M54.5" },
        { d: "20 de fevereiro", c: "Avaliação inicial", n: "Encaminhada para exames de imagem.", cid: "M51" },
      ].map((r) => (
        <div key={r.d} className="card card-pad">
          <div className="text-xs font-medium text-faint">{r.d}</div>
          <div className="mt-1 text-sm font-semibold text-ink">{r.c}</div>
          <p className="mt-1 text-sm text-muted">{r.n}</p>
          <span className="mt-2 inline-block badge badge-muted">{r.cid}</span>
        </div>
      ))}
    </div>
  );
}

function ChatMock() {
  return (
    <div aria-hidden="true" className="mx-auto w-full max-w-sm overflow-hidden rounded-3xl border border-line bg-surface shadow-[var(--shadow-pop)]">
      <div className="flex items-center gap-3 border-b border-line px-4 py-3">
        <span className="avatar">AC</span>
        <div>
          <div className="text-sm font-semibold text-ink">Ana Costa</div>
          <div className="text-[11px] text-[color:var(--color-wa)]">online</div>
        </div>
      </div>
      <div className="space-y-2 p-4" style={{ background: "linear-gradient(180deg,#f4f6fb,#eef2f8)" }}>
        <Bubble side="in">Oi! Quanto custa a consulta e atende meu convênio?</Bubble>
        <Bubble side="out">Olá, Ana! A particular é R$ 350. Quer que eu veja um horário?</Bubble>
        <Bubble side="in">Pode ser quinta de manhã?</Bubble>
        <div className="flex justify-end">
          <span className="inline-flex items-center gap-1 rounded-full bg-accent-50 px-2.5 py-1 text-[11px] font-semibold text-accent">
            <IconSparkles className="h-3 w-3" /> IA sugeriu resposta
          </span>
        </div>
      </div>
    </div>
  );
}

function Bubble({ side, children }: { side: "in" | "out"; children: React.ReactNode }) {
  const out = side === "out";
  return (
    <div className={`flex ${out ? "justify-end" : "justify-start"}`}>
      <div className={`max-w-[80%] rounded-2xl px-3 py-2 text-sm shadow-[var(--shadow-card)] ${out ? "rounded-br-sm bg-[color:var(--color-wa)] text-white" : "rounded-bl-sm border border-line bg-surface text-ink"}`}>
        {children}
      </div>
    </div>
  );
}

function AiMock() {
  return (
    <div aria-hidden="true" className="mx-auto w-full max-w-md rounded-3xl border border-white/10 bg-white/5 p-5 backdrop-blur">
      <div className="flex items-center gap-2 text-sm font-semibold">
        <span className="relative flex h-8 w-8 items-center justify-center rounded-xl bg-accent/20 text-accent">
          <span className="mf-ring absolute inline-flex h-full w-full rounded-xl bg-accent/40" />
          <IconSparkles className="relative h-4 w-4" />
        </span>
        Resumo da consulta
      </div>
      <div className="mt-4 space-y-3">
        {[
          { k: "Queixa", v: "Dor no joelho ao subir escadas há 2 semanas." },
          { k: "Evolução", v: "Edema leve, sem trauma. Indicado repouso e fisioterapia." },
          { k: "Diagnóstico", v: "Condromalácia patelar (M22.4)." },
        ].map((r) => (
          <div key={r.k} className="rounded-2xl border border-white/10 bg-brand-700/40 p-3">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-accent">{r.k}</div>
            <div className="mt-1 text-sm text-white/85">{r.v}</div>
          </div>
        ))}
      </div>
      <div className="mt-4 flex items-center justify-between rounded-xl bg-white/5 px-3 py-2 text-xs text-white/70">
        <span>Rascunho — o médico revisa antes de salvar</span>
        <span className="rounded-lg bg-white px-2.5 py-1 text-[11px] font-bold text-brand">Salvar</span>
      </div>
    </div>
  );
}

function FunnelMock() {
  const cols = [
    { t: "Novo lead", c: "bg-sky-400", items: ["Ana Costa", "Rafael Souza"] },
    { t: "Agendado", c: "bg-amber-400", items: ["João Pereira"] },
    { t: "Retorno", c: "bg-teal-500", items: ["Maria Silva", "Beatriz Lima"] },
  ];
  return (
    <div aria-hidden="true" className="mx-auto grid w-full max-w-md grid-cols-3 gap-2.5">
      {cols.map((col) => (
        <div key={col.t} className="rounded-2xl border border-line bg-surface-2 p-2">
          <div className="mb-2 flex items-center gap-1.5 px-1 text-[11px] font-semibold text-ink">
            <span className={`h-1.5 w-1.5 rounded-full ${col.c}`} /> {col.t}
          </div>
          <div className="space-y-2">
            {col.items.map((n) => (
              <div key={n} className="rounded-xl border border-line bg-surface p-2.5 shadow-[var(--shadow-card)]">
                <div className="flex items-center gap-2">
                  <span className="avatar h-6 w-6 text-[9px]">{n.split(" ").map((x) => x[0]).join("")}</span>
                  <span className="truncate text-[11px] font-medium text-ink">{n}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
