import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser, requireCap } from "@/lib/guard";
import { canManageIntegrations } from "@/lib/integrations";
import { listTemplates } from "@/lib/whatsapp/templates";
import { createTemplate, submitTemplate, deleteTemplate } from "@/lib/actions/whatsapp-templates";
import PageHeader from "@/components/PageHeader";
import { SubmitButton } from "@/components/ui/SubmitButton";
import ConfirmFormButton from "@/components/ui/ConfirmFormButton";
import TemplateBodyField from "@/components/configuracoes/TemplateBodyField";

export const metadata = { title: "Modelos de WhatsApp" };

const STATUS_LABEL: Record<string, string> = { draft: "Rascunho", pending: "Em análise", approved: "Aprovado", rejected: "Recusado" };
const STATUS_BADGE: Record<string, string> = { draft: "badge-muted", pending: "badge-warn", approved: "badge-success", rejected: "badge-danger" };
const CAT_LABEL: Record<string, string> = { utility: "Utilitário", marketing: "Marketing", authentication: "Autenticação" };
const ERRORS: Record<string, string> = {
  dados: "Revise os campos: o nome usa apenas minúsculas, números e _ (mín. 3), e o corpo tem ao menos 5 caracteres.",
  nome: "Já existe um modelo com esse nome.",
  variaveis: "As variáveis {{1}}, {{2}}... precisam estar em sequência começando em 1, e a mensagem não pode ser só variáveis. A Meta recusaria o modelo.",
  emuso: "Este modelo está em uso por uma campanha agendada ou em envio. Cancele ou aguarde a conclusão da campanha antes de remover o modelo.",
  estado: "Este modelo já está aprovado. Não é preciso reenviá-lo: reenviar poderia tirá-lo da aprovação e quebrar campanhas que dependem dele.",
};

export default async function TemplatesPage({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const user = await requireUser();
  await requireCap(user, "settings.view");
  if (!canManageIntegrations(user.role)) redirect("/sem-permissao");
  const sp = await searchParams;
  const templates = await listTemplates(user);

  return (
    <div className="stagger mx-auto max-w-4xl">
      <PageHeader backHref="/configuracoes/whatsapp" backLabel="WhatsApp oficial" title="Modelos de mensagem" subtitle="Modelos aprovados pela Meta reabrem conversas fora da janela de 24h. Use variáveis como {{1}}, {{2}} para nome, data etc.">
        <Link href="/configuracoes/whatsapp" className="btn btn-sm btn-ghost">Números</Link>
      </PageHeader>

      {sp.err ? <div className="anim-field mb-4 rounded-lg bg-danger-50 p-3 text-sm text-danger">{ERRORS[sp.err] ?? "Não foi possível salvar."}</div> : null}
      {sp.ok ? <div className="anim-field mb-4 rounded-lg bg-success-50 p-3 text-sm text-success">Alteração salva.</div> : null}

      <div className="stagger-cards space-y-3" data-templates>
        {templates.length === 0 ? (
          <div className="card p-6 text-sm text-muted">Nenhum modelo ainda. Crie o primeiro no formulário abaixo.</div>
        ) : (
          templates.map((t) => (
            <div key={t.id} data-template className="card p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h3 className="font-mono text-sm font-semibold text-ink">{t.name}</h3>
                    <span data-status className={`badge ${STATUS_BADGE[t.status]}`}>{STATUS_LABEL[t.status]}</span>
                    <span className="badge badge-muted text-[10px]">{CAT_LABEL[t.category]}</span>
                    <span className="text-[11px] text-faint">{t.language}</span>
                  </div>
                  <p className="mt-1 whitespace-pre-wrap text-sm text-muted">{t.bodyText}</p>
                  {t.statusDetail ? <p className="mt-1 text-[11px] text-faint">{t.statusDetail}</p> : null}
                </div>
                <div className="flex shrink-0 gap-2">
                  {t.status !== "approved" ? (
                    <form action={submitTemplate}><input type="hidden" name="id" value={t.id} /><SubmitButton className="btn btn-sm btn-outline" pendingLabel="Enviando...">Enviar para aprovação</SubmitButton></form>
                  ) : null}
                  <ConfirmFormButton
                    action={deleteTemplate}
                    fields={{ id: t.id }}
                    triggerLabel="Remover"
                    triggerClassName="btn btn-sm btn-danger-ghost"
                    title="Remover este modelo?"
                    description={<>O modelo <strong>{t.name}</strong> será removido. Se já estava aprovado na Meta, precisará ser reenviado para aprovação caso queira usá-lo de novo. Se alguma campanha agendada ainda usar este modelo, a remoção será bloqueada.</>}
                    confirmLabel="Remover modelo"
                  />
                </div>
              </div>
            </div>
          ))
        )}
      </div>

      <form action={createTemplate} className="card mt-5 space-y-3 p-5" data-create-form>
        <h2 className="text-sm font-semibold text-ink">Novo modelo</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-sm">Nome (minúsculas, _)
            <input name="name" required maxLength={60} placeholder="lembrete_consulta" className="input input-sm mt-1 w-full font-mono" />
          </label>
          <label className="text-sm">Categoria
            <select name="category" className="input input-sm mt-1 w-full">
              <option value="utility">Utilitário</option>
              <option value="marketing">Marketing</option>
              <option value="authentication">Autenticação</option>
            </select>
          </label>
        </div>
        <TemplateBodyField />
        <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Criando...">Criar modelo</SubmitButton>
      </form>
    </div>
  );
}
