import { requireUser } from "@/lib/guard";
import { aiConfigured, aiModelName } from "@/lib/ai";
import PageHeader from "@/components/PageHeader";
import { IconSparkles, IconMessage, IconActivity, IconCheck } from "@/components/icons";

export default async function IaPage() {
  await requireUser();
  const connected = aiConfigured();

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Inteligência Artificial" subtitle="Recursos de IA do MedFlow e estado da conexão." />

      <div className="card card-pad">
        <div className="flex items-center gap-2.5">
          <span className={`h-2.5 w-2.5 rounded-full ${connected ? "bg-success" : "bg-line-strong"}`} />
          <span className="text-sm font-semibold text-ink">{connected ? "IA conectada" : "IA não conectada"}</span>
        </div>
        <p className="mt-2 text-sm text-muted">
          {connected ? (
            <>
              Usando o modelo <span className="font-semibold text-ink">{aiModelName()}</span>. Os recursos de IA estão ativos.
            </>
          ) : (
            <>
              Defina a variável <code className="rounded bg-brand-50 px-1.5 py-0.5 text-xs text-brand">MEDFLOW_AI_KEY</code> no
              ambiente para ativar. Enquanto não houver chave, a interface funciona e o médico pode trabalhar
              manualmente; a IA apenas não gera sugestões.
            </>
          )}
        </p>
      </div>

      <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Feature
          Icon={IconMessage}
          title="Atendimento e qualificação"
          body="No inbox de WhatsApp, a IA lê a conversa, qualifica o paciente (o que precisa, urgência, particular ou convênio) e sugere a resposta, avançando para o agendamento."
        />
        <Feature
          Icon={IconActivity}
          title="Resumo de consulta"
          body="Na ficha do paciente, grave ou cole a transcrição da consulta e a IA gera um rascunho estruturado (queixa, evolução, diagnóstico) para o médico revisar e salvar no prontuário."
        />
      </div>

      <div className="card card-pad mt-5">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-ink">
          <IconSparkles className="h-4 w-4 text-accent" /> Custo controlado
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

function Feature({ Icon, title, body }: { Icon: (p: { className?: string }) => React.ReactNode; title: string; body: string }) {
  return (
    <div className="card card-pad">
      <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-50 text-brand"><Icon className="h-5 w-5" /></span>
      <h3 className="mt-3 text-sm font-semibold text-ink">{title}</h3>
      <p className="mt-1 text-sm text-muted">{body}</p>
    </div>
  );
}
