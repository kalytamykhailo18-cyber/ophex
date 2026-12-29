import Link from "next/link";
import { requireUser, requireCap } from "@/lib/guard";
import { hasCap } from "@/lib/rbac";
import { aiConfigured } from "@/lib/ai";
import PageHeader from "@/components/PageHeader";
import { IconSparkles, IconMessage, IconActivity, IconCheck, IconArrowRight, IconChart } from "@/components/icons";

export const metadata = { title: "Inteligência Artificial" };

export default async function IaPage() {
  const user = await requireUser();
  await requireCap(user, "ai.view");
  const connected = aiConfigured();
  const canConfigCost = hasCap(user.capabilities, "settings.view");

  return (
    <div className="stagger mx-auto max-w-4xl">
      <PageHeader Icon={IconSparkles} iconColor="#7c3aed" title="Inteligência Artificial" subtitle="Recursos de IA do Ophex e estado da conexão." />

      <div className="card card-pad">
        <div className="flex items-center gap-2.5">
          <span className={`h-2.5 w-2.5 rounded-full ${connected ? "bg-success" : "bg-line-strong"}`} />
          <span className="text-sm font-semibold text-ink">{connected ? "IA conectada" : "IA não conectada"}</span>
        </div>
        <p className="mt-2 text-sm text-muted">
          {connected ? (
            <>
              Os recursos de IA estão ativos nesta conta e já funcionam no inbox de WhatsApp e na ficha do
              paciente.
            </>
          ) : (
            <>
              Os recursos de IA ainda não estão ativos nesta conta. A ativação é feita pela nossa equipe. Até lá,
              o sistema funciona normalmente e a equipe pode trabalhar de forma manual; apenas as sugestões
              automáticas ficam indisponíveis.
            </>
          )}
        </p>
      </div>

      <Link href="/ia/agentes" className="group card card-hover card-pad mt-5 flex items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-ink"><IconSparkles className="h-4 w-4 text-[#7c3aed]" /> Agentes de IA</h2>
          <p className="mt-1 text-sm text-muted">Crie, teste e publique agentes que atendem no WhatsApp e demais canais, em linguagem simples e com ações confirmadas pelo sistema (nunca inventadas).</p>
        </div>
        <span className="btn btn-sm btn-primary shrink-0">Gerenciar agentes <IconArrowRight className="h-4 w-4 transition-transform duration-150 group-hover:translate-x-0.5" /></span>
      </Link>

      <Link href="/ia/conhecimento" className="group card card-hover card-pad mt-4 flex items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-ink"><IconActivity className="h-4 w-4 text-[#0891b2]" /> Base de conhecimento</h2>
          <p className="mt-1 text-sm text-muted">Cadastre serviços, preços, horários e FAQs em coleções. A IA responde com base nelas, sem inventar, e você atualiza sem programador.</p>
        </div>
        <span className="btn btn-sm btn-outline shrink-0">Gerenciar conhecimento <IconArrowRight className="h-4 w-4 transition-transform duration-150 group-hover:translate-x-0.5" /></span>
      </Link>

      <Link href="/ia/chatbot" className="group card card-hover card-pad mt-4 flex items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-ink"><IconMessage className="h-4 w-4 text-[#2563eb]" /> Chatbot de menu</h2>
          <p className="mt-1 text-sm text-muted">A alternativa estruturada sem IA: menus e respostas fixas com ações confirmadas pelo sistema. Útil sozinho ou junto de um agente de IA.</p>
        </div>
        <span className="btn btn-sm btn-outline shrink-0">Abrir chatbot <IconArrowRight className="h-4 w-4 transition-transform duration-150 group-hover:translate-x-0.5" /></span>
      </Link>

      <Link href="/ia/canais" className="group card card-hover card-pad mt-4 flex items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-ink"><IconMessage className="h-4 w-4 text-[#0d9488]" /> Canais e cobertura</h2>
          <p className="mt-1 text-sm text-muted">Defina quem atende cada canal (WhatsApp, Instagram, e-mail) em horário comercial e fora dele — agente de IA, chatbot de menu ou humano. Conflitos e lacunas ficam à vista.</p>
        </div>
        <span className="btn btn-sm btn-outline shrink-0">Definir canais <IconArrowRight className="h-4 w-4 transition-transform duration-150 group-hover:translate-x-0.5" /></span>
      </Link>

      <Link href="/ia/conversas" className="group card card-hover card-pad mt-4 flex items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-ink"><IconActivity className="h-4 w-4 text-[#e11d48]" /> Conversas de IA</h2>
          <p className="mt-1 text-sm text-muted">Acompanhe o que a IA atendeu em produção: o desfecho de cada conversa, o transcrito anotado com o que causou cada resposta, e as perguntas sem resposta para melhorar a base de conhecimento.</p>
        </div>
        <span className="btn btn-sm btn-outline shrink-0">Ver conversas <IconArrowRight className="h-4 w-4 transition-transform duration-150 group-hover:translate-x-0.5" /></span>
      </Link>

      <Link href="/ia/uso" className="group card card-hover card-pad mt-4 flex items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-ink"><IconChart className="h-4 w-4 text-[#15935f]" /> Uso e custo de IA</h2>
          <p className="mt-1 text-sm text-muted">Acompanhe quanto a IA está atendendo e custando no mês, o roteamento por nível de modelo e quanto resta do limite do plano, com alerta antes de chegar ao teto.</p>
        </div>
        <span className="btn btn-sm btn-outline shrink-0">Ver uso e custo <IconArrowRight className="h-4 w-4 transition-transform duration-150 group-hover:translate-x-0.5" /></span>
      </Link>

      {canConfigCost && (
        <Link href="/ia/roteamento" className="group card card-hover card-pad mt-4 flex items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-ink"><IconSparkles className="h-4 w-4 text-[#d97706]" /> Roteamento e custo</h2>
            <p className="mt-1 text-sm text-muted">Os botões por trás da escolha de modelo: favorecer custo ou qualidade, nível por tarefa, cache e recuperação de conhecimento — sempre dentro do que o plano permite.</p>
          </div>
          <span className="btn btn-sm btn-outline shrink-0">Ajustar roteamento <IconArrowRight className="h-4 w-4 transition-transform duration-150 group-hover:translate-x-0.5" /></span>
        </Link>
      )}

      <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Feature
          Icon={IconMessage}
          color="#2563eb"
          title="Atendimento e qualificação"
          body="No inbox de WhatsApp, a IA lê a conversa, qualifica o paciente (o que precisa, urgência, particular ou convênio) e sugere a resposta, avançando para o agendamento."
        />
        <Feature
          Icon={IconActivity}
          color="#dc2626"
          title="Resumo de consulta"
          body="Na ficha do paciente, grave ou cole a transcrição da consulta e a IA gera um rascunho estruturado (queixa, evolução, diagnóstico) para o médico revisar e salvar no prontuário."
        />
      </div>

      <div className="card card-pad mt-5">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-ink">
          <IconSparkles className="h-4 w-4 text-[#15935f]" /> Custo controlado
        </h2>
        <ul className="mt-3 space-y-2 text-sm text-muted">
          {[
            "Modelo barato por padrão para tarefas comuns; modelo forte só quando necessário.",
            "A IA recebe só o trecho relevante, nunca o prontuário inteiro. Menos tokens.",
            "Transcrição sob demanda, quando o médico pedir, não de forma automática.",
            "Troca de provedor (OpenAI, Gemini ou modelos abertos) por configuração, sem reescrever código.",
          ].map((t) => (
            <li key={t} className="flex items-start gap-2.5">
              <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-accent-50 text-accent">
                <IconCheck className="h-3 w-3" />
              </span>
              {t}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function Feature({ Icon, title, body, color }: { Icon: (p: { className?: string }) => React.ReactNode; title: string; body: string; color?: string }) {
  return (
    <div className="card card-pad">
      <span className="flex h-9 w-9 items-center justify-center rounded-xl" style={color ? { backgroundColor: `${color}1a`, color } : undefined}><Icon className="h-5 w-5" /></span>
      <h3 className="mt-3 text-sm font-semibold text-ink">{title}</h3>
      <p className="mt-1 text-sm text-muted">{body}</p>
    </div>
  );
}
