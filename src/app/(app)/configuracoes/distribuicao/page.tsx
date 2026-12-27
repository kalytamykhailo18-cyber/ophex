import { requireUser, requireCap } from "@/lib/guard";
import { saveAssignmentSettings } from "@/lib/actions/assignment";
import { getAssignmentSettings, eligibleAssignees } from "@/lib/assignment-server";
import { ASSIGNMENT_MODES, ASSIGNMENT_MODE_LABEL, ASSIGNMENT_MODE_HINT, type AssignmentMode } from "@/lib/assignment";
import PageHeader from "@/components/PageHeader";
import ToastForm from "@/components/ui/ToastForm";
import { SubmitButton } from "@/components/ui/SubmitButton";
import FixedAssigneeField from "@/components/configuracoes/FixedAssigneeField";

export const metadata = { title: "Distribuição de leads" };

export default async function DistribuicaoPage() {
  const user = await requireUser();
  await requireCap(user, "settings.view");
  const [settings, eligible] = await Promise.all([getAssignmentSettings(user.companyId), eligibleAssignees(user.companyId)]);

  return (
    <div className="mx-auto max-w-xl">
      <PageHeader backHref="/configuracoes" backLabel="Administração" title="Distribuição de leads" subtitle="Como cada novo contato é atribuído a um responsável no inbox." />

      <ToastForm action={saveAssignmentSettings} className="card card-pad space-y-4" data-dist-form>
        <fieldset className="space-y-3">
          {ASSIGNMENT_MODES.map((m) => (
            <label key={m} className="flex items-start gap-2" data-mode-option={m}>
              <input type="radio" name="mode" value={m} defaultChecked={settings.mode === m} className="mt-1" />
              <span>
                <span className="block text-sm font-medium text-ink">{ASSIGNMENT_MODE_LABEL[m as AssignmentMode]}</span>
                <span className="block text-xs text-muted">{ASSIGNMENT_MODE_HINT[m as AssignmentMode]}</span>
              </span>
            </label>
          ))}
        </fieldset>

        <FixedAssigneeField
          eligible={eligible.map((e) => ({ id: e.id, name: e.name }))}
          defaultUserId={settings.fixedUserId ?? ""}
          defaultMode={settings.mode}
        />

        {/* Quem de fato recebe leads: sem isto, "rodízio" não diz a quem, e um
            inbox sem ninguém elegível atribuiria os novos contatos a ninguém em
            silêncio. Mostra a lista (ou avisa quando está vazia). */}
        {eligible.length === 0 ? (
          <p className="rounded-lg border border-warn-50 bg-warn-50 px-3 py-2 text-xs text-warn" data-eligible-empty>
            Ninguém com acesso ao inbox pode receber leads automaticamente. Dê acesso ao inbox a alguém da equipe, ou os novos contatos ficarão sem responsável até alguém assumir.
          </p>
        ) : (
          <p className="rounded-lg bg-surface-2 px-3 py-2 text-xs text-muted" data-eligible-list>
            Entram na distribuição automática ({eligible.length}): {eligible.map((e) => e.name).join(", ")}.
          </p>
        )}

        <SubmitButton className="btn btn-primary" pendingLabel="Salvando...">Salvar regra</SubmitButton>
      </ToastForm>
    </div>
  );
}
