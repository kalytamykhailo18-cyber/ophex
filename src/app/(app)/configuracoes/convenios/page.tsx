import { redirect } from "next/navigation";
import PageHeader from "@/components/PageHeader";
import { requireUser, requireCap } from "@/lib/guard";
import { listInsurers, listPlans, insurerPatientCounts, planPatientCounts } from "@/lib/insurers-server";
import { createInsurer, setInsurerActive, createPlan, setPlanActive } from "@/lib/actions/insurers";
import { SubmitButton } from "@/components/ui/SubmitButton";
import ConfirmFormButton from "@/components/ui/ConfirmFormButton";

export const metadata = { title: "Convênios" };
const MANAGEMENT = new Set(["owner", "admin", "manager"]);
const ERR: Record<string, string> = { nome: "Informe o nome da operadora.", duplicado: "Já existe uma operadora com esse nome.", plano: "Informe a operadora e o nome do plano.", planodup: "Já existe um plano com esse nome nesta operadora." };

export default async function ConveniosPage({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const user = await requireUser();
  await requireCap(user, "settings.view");
  if (!MANAGEMENT.has(user.role)) redirect("/sem-permissao");
  const sp = await searchParams;

  const [allInsurers, allPlans, patientCounts, planCounts] = await Promise.all([listInsurers(user), listPlans(user), insurerPatientCounts(user), planPatientCounts(user)]);
  const plansByInsurer = new Map<string, typeof allPlans>();
  for (const p of allPlans) {
    const arr = plansByInsurer.get(p.insurerId) ?? [];
    arr.push(p);
    plansByInsurer.set(p.insurerId, arr);
  }

  return (
    <div>
      <PageHeader backHref="/configuracoes" backLabel="Administração" title="Convênios" subtitle="Operadoras de saúde e planos aceitos pela clínica." />

      {sp.err ? <div className="mb-4 rounded-lg bg-red-50 p-3 text-sm text-red-800">{ERR[sp.err] ?? "Não foi possível salvar."}</div> : null}
      {sp.ok ? <div className="mb-4 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">Salvo.</div> : null}

      <div className="grid gap-5 lg:grid-cols-[320px_1fr]">
        {/* Nova operadora */}
        <form action={createInsurer} className="card h-fit space-y-3 p-4">
          <p className="text-xs font-medium opacity-60">Nova operadora</p>
          <label className="block text-xs">Nome
            <input name="name" required maxLength={120} placeholder="Ex.: Unimed" className="input input-sm w-full" />
          </label>
          <label className="block text-xs">Registro ANS (opcional)
            <input name="ansCode" maxLength={20} placeholder="Ex.: 123456" className="input input-sm w-full" />
          </label>
          <SubmitButton className="btn btn-sm btn-primary w-full" pendingLabel="Adicionando...">Adicionar operadora</SubmitButton>
        </form>

        {/* Lista de operadoras + planos */}
        <div className="stagger-cards space-y-3" data-insurers-list>
          {allInsurers.length === 0 ? (
            <div className="empty"><p className="text-sm font-medium text-ink">Nenhuma operadora ainda</p><p className="text-xs text-muted">Cadastre as operadoras que a clínica atende.</p></div>
          ) : (
            allInsurers.map((ins) => {
              const used = patientCounts.get(ins.id) ?? 0;
              return (
              <div key={ins.id} data-insurer={ins.id} data-insurer-name={ins.name} className={`card p-4 ${ins.active ? "" : "opacity-60"}`}>
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <span className="text-sm font-semibold text-ink">{ins.name}</span>
                    {ins.ansCode ? <span className="ml-2 text-xs text-faint">ANS {ins.ansCode}</span> : null}
                    {used > 0 ? <span className="ml-2 text-xs text-muted" data-insurer-usage>{used} paciente{used === 1 ? "" : "s"}</span> : null}
                    {!ins.active ? <span className="badge badge-muted ml-2 text-[9px]">Arquivada</span> : null}
                  </div>
                  {ins.active && used > 0 ? (
                    <ConfirmFormButton
                      action={setInsurerActive}
                      fields={{ id: ins.id, active: "false" }}
                      triggerLabel="Arquivar"
                      triggerClassName="btn btn-xs btn-outline"
                      triggerProps={{ "data-insurer-archive": ins.id }}
                      title="Arquivar esta operadora?"
                      description={<>{used} paciente{used === 1 ? " está vinculado" : "s estão vinculados"} a <strong>{ins.name}</strong>. Arquivar esconde a operadora de novos cadastros e guias; os pacientes atuais mantêm o vínculo e você pode reativá-la quando quiser.</>}
                      confirmLabel="Arquivar operadora"
                      cancelLabel="Voltar"
                    />
                  ) : (
                    <form action={setInsurerActive}>
                      <input type="hidden" name="id" value={ins.id} />
                      <input type="hidden" name="active" value={ins.active ? "false" : "true"} />
                      <SubmitButton className="btn btn-xs btn-outline" pendingLabel={ins.active ? "Arquivando..." : "Reativando..."}>{ins.active ? "Arquivar" : "Reativar"}</SubmitButton>
                    </form>
                  )}
                </div>

                <ul className="mt-3 space-y-1" data-plans>
                  {(plansByInsurer.get(ins.id) ?? []).map((pl) => {
                    const planUsed = planCounts.get(pl.id) ?? 0;
                    return (
                    <li key={pl.id} data-plan={pl.id} className="flex items-center justify-between gap-2 rounded bg-surface-2 px-2.5 py-1.5 text-sm">
                      <span className={pl.active ? "text-ink" : "text-faint line-through"}>
                        {pl.name}{pl.code ? ` · ${pl.code}` : ""}
                        {planUsed > 0 ? <span className="ml-2 text-[11px] text-muted" data-plan-usage>{planUsed} paciente{planUsed === 1 ? "" : "s"}</span> : null}
                      </span>
                      {pl.active && planUsed > 0 ? (
                        <ConfirmFormButton
                          action={setPlanActive}
                          fields={{ id: pl.id, active: "false" }}
                          triggerLabel="arquivar"
                          triggerClassName="text-[11px] text-faint hover:text-danger"
                          triggerProps={{ "data-plan-archive": pl.id }}
                          title="Arquivar este plano?"
                          description={<>{planUsed} paciente{planUsed === 1 ? " está" : "s estão"} no plano <strong>{pl.name}</strong>. Arquivar o esconde de novos cadastros e guias; os pacientes atuais mantêm o vínculo e você pode reativá-lo quando quiser.</>}
                          confirmLabel="Arquivar plano"
                          cancelLabel="Voltar"
                        />
                      ) : (
                        <form action={setPlanActive}>
                          <input type="hidden" name="id" value={pl.id} />
                          <input type="hidden" name="active" value={pl.active ? "false" : "true"} />
                          <SubmitButton className="text-[11px] text-faint hover:text-danger" pendingLabel={pl.active ? "arquivando..." : "reativando..."}>{pl.active ? "arquivar" : "reativar"}</SubmitButton>
                        </form>
                      )}
                    </li>
                    );
                  })}
                  {(plansByInsurer.get(ins.id) ?? []).length === 0 ? <li className="text-xs text-faint">Nenhum plano ainda.</li> : null}
                </ul>

                <form action={createPlan} className="mt-2 flex flex-wrap items-end gap-2">
                  <input type="hidden" name="insurerId" value={ins.id} />
                  <input name="name" required maxLength={120} placeholder="Nome do plano" className="input input-xs w-40" />
                  <input name="code" maxLength={40} placeholder="Código (opcional)" className="input input-xs w-32" />
                  <SubmitButton className="btn btn-xs btn-outline" pendingLabel="Adicionando...">Adicionar plano</SubmitButton>
                </form>
              </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
