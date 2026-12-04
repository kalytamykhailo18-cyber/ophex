import { requireUser } from "@/lib/guard";
import { aiConfigured, aiModelName } from "@/lib/ai";

export default async function IaPage() {
  await requireUser();
  const connected = aiConfigured();

  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="text-xl font-semibold text-slate-900">Inteligência Artificial</h1>
      <p className="mt-1 text-sm text-slate-500">
        Recursos de IA do MedFlow e estado da conexão.
      </p>

      <div className="mt-6 rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex items-center gap-2">
          <span
            className={`h-2.5 w-2.5 rounded-full ${connected ? "bg-green-500" : "bg-slate-300"}`}
          />
          <span className="text-sm font-medium text-slate-800">
            {connected ? "IA conectada" : "IA não conectada"}
          </span>
        </div>
        <p className="mt-2 text-sm text-slate-500">
          {connected ? (
            <>
              Usando o modelo <span className="font-medium text-slate-700">{aiModelName()}</span>.
              Os recursos de IA estão ativos.
            </>
          ) : (
            <>
              Defina a variável <code className="rounded bg-slate-100 px-1">MEDFLOW_AI_KEY</code> no
              ambiente para ativar. Enquanto não houver chave, a interface funciona e o médico pode
              trabalhar manualmente; a IA apenas não gera sugestões.
            </>
          )}
        </p>
      </div>

      <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Feature
          title="Atendimento e qualificação"
          body="No inbox de WhatsApp, a IA lê a conversa, qualifica o paciente (o que precisa, urgência, particular ou convênio) e sugere a resposta, avançando para o agendamento."
        />
        <Feature
          title="Resumo de consulta"
          body="Na ficha do paciente, grave ou cole a transcrição da consulta e a IA gera um rascunho estruturado (queixa, evolução, diagnóstico) para o médico revisar e salvar no prontuário."
        />
      </div>

      <div className="mt-6 rounded-xl border border-slate-200 bg-white p-5">
        <h2 className="text-sm font-semibold text-slate-800">Custo controlado</h2>
        <ul className="mt-2 space-y-1 text-sm text-slate-600">
          <li>Modelo barato por padrão para tarefas comuns; modelo forte só quando necessário.</li>
          <li>A IA recebe só o trecho relevante, nunca o prontuário inteiro. Menos tokens.</li>
          <li>Transcrição sob demanda, quando o médico pedir, não de forma automática.</li>
          <li>Troca de provedor (OpenAI, Gemini ou modelos abertos) por configuração, sem reescrever código.</li>
        </ul>
      </div>
    </div>
  );
}

function Feature({ title, body }: { title: string; body: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5">
      <h3 className="text-sm font-semibold text-slate-800">{title}</h3>
      <p className="mt-1 text-sm text-slate-600">{body}</p>
    </div>
  );
}
