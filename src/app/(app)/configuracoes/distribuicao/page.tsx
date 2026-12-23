import { requireUser, requireCap } from "@/lib/guard";
import { saveAssignmentSettings } from "@/lib/actions/assignment";
import { getAssignmentSettings, eligibleAssignees } from "@/lib/assignment-server";
import { ASSIGNMENT_MODES, ASSIGNMENT_MODE_LABEL, ASSIGNMENT_MODE_HINT, type AssignmentMode } from "@/lib/assignment";
import PageHeader from "@/components/PageHeader";
import ToastForm from "@/components/ui/ToastForm";
import { SubmitButton } from "@/components/ui/SubmitButton";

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

        <div>
          <label className="mb-1 block text-xs font-medium text-muted" htmlFor="fixedUserId">Pessoa fixa (quando a regra for “sempre a mesma pessoa”)</label>
          <select id="fixedUserId" name="fixedUserId" defaultValue={settings.fixedUserId ?? ""} className="select w-full" aria-label="Pessoa fixa" data-fixed-user>
            <option value="">—</option>
            {eligible.map((e) => (
              <option key={e.id} value={e.id}>{e.name}</option>
            ))}
          </select>
        </div>

        <SubmitButton className="btn btn-primary" pendingLabel="Salvando...">Salvar regra</SubmitButton>
      </ToastForm>
    </div>
  );
}
