import Link from "next/link";
import { notFound } from "next/navigation";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { tissGuides, tissGuideItems, patients } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { brl } from "@/lib/format";
import { addGuideItem, removeGuideItem, issueTissGuide, cancelTissGuide, updateGuideHead } from "@/lib/actions/tiss";
import PageHeader from "@/components/PageHeader";
import ConfirmSubmitButton from "@/components/ui/ConfirmSubmitButton";
import ConfirmFormButton from "@/components/ui/ConfirmFormButton";
import { SubmitButton } from "@/components/ui/SubmitButton";

export const metadata = { title: "Guia de convênio" };

const MANAGEMENT = new Set(["owner", "admin", "manager"]);
const typeLabel: Record<string, string> = { consulta: "Consulta", sp_sadt: "SP/SADT" };
const statusLabel: Record<string, string> = { draft: "Rascunho", issued: "Emitida", cancelled: "Cancelada" };
const statusBadge: Record<string, string> = { draft: "badge-muted", issued: "badge-success", cancelled: "badge-danger" };

export default async function GuiaDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ err?: string }> }) {
  const user = await requireUser();
  await requireCap(user, "finance.view");
  const { id } = await params;
  const { err } = await searchParams;

  const rows = await db
    .select({
      id: tissGuides.id,
      number: tissGuides.number,
      guideType: tissGuides.guideType,
      status: tissGuides.status,
      insurerName: tissGuides.insurerName,
      planName: tissGuides.planName,
      ansCode: tissGuides.ansCode,
      authorizationCode: tissGuides.authorizationCode,
      beneficiaryCard: tissGuides.beneficiaryCard,
      beneficiaryName: tissGuides.beneficiaryName,
      professionalName: tissGuides.professionalName,
      totalCents: tissGuides.totalCents,
      issuedAt: tissGuides.issuedAt,
      createdByName: tissGuides.createdByName,
      createdAt: tissGuides.createdAt,
      appointmentId: tissGuides.appointmentId,
      patientId: tissGuides.patientId,
      patientName: patients.name,
    })
    .from(tissGuides)
    .leftJoin(patients, eq(tissGuides.patientId, patients.id))
    .where(and(eq(tissGuides.id, id), tenantFilter(user, tissGuides.companyId, tissGuides.clinicId)))
    .limit(1);
  const g = rows[0];
  if (!g) notFound();

  const items = await db
    .select({ id: tissGuideItems.id, tussCode: tissGuideItems.tussCode, description: tissGuideItems.description, quantity: tissGuideItems.quantity, unitCents: tissGuideItems.unitCents, totalCents: tissGuideItems.totalCents })
    .from(tissGuideItems)
    .where(eq(tissGuideItems.guideId, g.id))
    .orderBy(asc(tissGuideItems.createdAt));

  const isManagement = MANAGEMENT.has(user.role);
  const isDraft = g.status === "draft";
  const hasItems = items.length > 0;

  return (
    <div data-guide-detail data-guide-status={g.status} className="stagger">
      <PageHeader backHref="/financeiro/guias" backLabel="Voltar às guias" title={`Guia TISS nº ${g.number}`} subtitle={`${typeLabel[g.guideType] ?? g.guideType} · ${g.patientName ?? ""}`}>
      </PageHeader>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <span className={`badge ${statusBadge[g.status] ?? "badge-muted"}`} data-guide-badge><span className="dot" /> {statusLabel[g.status] ?? g.status}</span>
        {g.issuedAt ? <span className="text-xs text-faint">Emitida em {g.issuedAt.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}</span> : null}
      </div>

      <div className="grid gap-5 lg:grid-cols-3">
        <div className="stagger-cards lg:col-span-2 space-y-5">
          <div className="card card-pad">
            <h2 className="section-title mb-3">Beneficiário e convênio</h2>
            <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 text-sm" data-guide-head>
              <div><dt className="text-faint">Operadora</dt><dd className="text-ink">{g.insurerName ?? "—"}</dd></div>
              <div><dt className="text-faint">Plano</dt><dd className="text-ink">{g.planName ?? "—"}</dd></div>
              <div><dt className="text-faint">Registro ANS</dt><dd className="text-ink">{g.ansCode ?? "—"}</dd></div>
              <div><dt className="text-faint">Autorização / senha</dt><dd className="text-ink" data-guide-auth>{g.authorizationCode || "—"}</dd></div>
              <div><dt className="text-faint">Carteirinha</dt><dd className="text-ink" data-guide-card>{g.beneficiaryCard || "—"}</dd></div>
              <div><dt className="text-faint">Titular</dt><dd className="text-ink">{g.beneficiaryName || "—"}</dd></div>
              <div><dt className="text-faint">Profissional executante</dt><dd className="text-ink">{g.professionalName ?? "—"}</dd></div>
              <div><dt className="text-faint">Paciente</dt><dd className="text-ink">{g.patientName ?? "—"}</dd></div>
            </dl>
            {g.appointmentId ? (
              <div className="mt-4 border-t border-line pt-4">
                <Link href={`/agenda/${g.appointmentId}`} className="btn btn-sm btn-outline">Abrir a consulta de origem</Link>
              </div>
            ) : null}

            {isDraft && isManagement ? (
              <details className="mt-4 border-t border-line pt-4" data-guide-head-edit>
                <summary className="link w-fit cursor-pointer text-sm">Editar identificação (autorização, carteirinha, titular)</summary>
                <form action={updateGuideHead} className="anim-field mt-3 grid gap-3 sm:grid-cols-2">
                  <input type="hidden" name="id" value={g.id} />
                  <label className="block text-sm">
                    <span className="mb-1 block text-xs text-faint">Autorização / senha</span>
                    <input name="authorizationCode" defaultValue={g.authorizationCode ?? ""} placeholder="Senha da operadora" className="input input-sm w-full" data-guide-edit-auth />
                  </label>
                  <label className="block text-sm">
                    <span className="mb-1 block text-xs text-faint">Carteirinha</span>
                    <input name="beneficiaryCard" defaultValue={g.beneficiaryCard ?? ""} placeholder="Número da carteirinha" className="input input-sm w-full" data-guide-edit-card />
                  </label>
                  <label className="block text-sm sm:col-span-2">
                    <span className="mb-1 block text-xs text-faint">Titular do plano</span>
                    <input name="beneficiaryName" defaultValue={g.beneficiaryName ?? ""} placeholder="Nome do titular" className="input input-sm w-full" data-guide-edit-holder />
                  </label>
                  <div className="sm:col-span-2">
                    <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Salvando..." data-guide-head-save>Salvar identificação</SubmitButton>
                    <span className="ml-2 text-xs text-faint">Operadora, plano e ANS vêm do plano do paciente.</span>
                  </div>
                </form>
              </details>
            ) : null}
          </div>

          <div className="card card-pad">
            <h2 className="section-title mb-3">Procedimentos</h2>
            <ul className="space-y-2 md:hidden" data-guide-item-cards>
              {items.map((it) => (
                <li key={it.id} className="rounded-lg border border-line p-3" data-guide-item>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm text-ink">{it.description}</p>
                      <p className="mt-0.5 text-xs text-faint">TUSS {it.tussCode ?? "—"} · Qtd {it.quantity}</p>
                    </div>
                    <span className="shrink-0 text-sm font-medium text-ink">{brl(it.totalCents)}</span>
                  </div>
                  {isDraft ? (
                    <form action={removeGuideItem} className="mt-2">
                      <input type="hidden" name="guideId" value={g.id} />
                      <input type="hidden" name="itemId" value={it.id} />
                      <SubmitButton className="btn btn-xs btn-outline" pendingLabel="Removendo..." data-guide-item-remove>Remover</SubmitButton>
                    </form>
                  ) : null}
                </li>
              ))}
              {items.length === 0 ? <li className="rounded-lg border border-line p-3 text-sm text-muted">Sem procedimentos.</li> : null}
              <li className="flex items-center justify-between rounded-lg border border-line bg-surface px-3 py-2 text-sm font-medium text-ink">
                <span>Total</span>
                <span>{brl(g.totalCents)}</span>
              </li>
            </ul>
            <div className="hidden overflow-x-auto md:block">
            <table className="w-full min-w-[34rem] text-sm" data-guide-items>
              <thead>
                <tr className="border-b border-line text-left text-xs text-faint">
                  <th className="px-2 py-2">TUSS</th>
                  <th className="px-2 py-2">Descrição</th>
                  <th className="px-2 py-2">Qtd</th>
                  <th className="px-2 py-2">Valor</th>
                  {isDraft ? <th className="px-2 py-2"></th> : null}
                </tr>
              </thead>
              <tbody>
                {items.map((it) => (
                  <tr key={it.id} className="border-b border-line last:border-0" data-guide-item>
                    <td className="px-2 py-2 text-muted">{it.tussCode ?? "—"}</td>
                    <td className="px-2 py-2 text-ink">{it.description}</td>
                    <td className="px-2 py-2 text-muted">{it.quantity}</td>
                    <td className="px-2 py-2 text-ink">{brl(it.totalCents)}</td>
                    {isDraft ? (
                      <td className="px-2 py-2 text-right">
                        <form action={removeGuideItem}>
                          <input type="hidden" name="guideId" value={g.id} />
                          <input type="hidden" name="itemId" value={it.id} />
                          <SubmitButton className="btn btn-sm btn-outline" pendingLabel="Removendo..." data-guide-item-remove>Remover</SubmitButton>
                        </form>
                      </td>
                    ) : null}
                  </tr>
                ))}
                {items.length === 0 ? (
                  <tr><td colSpan={isDraft ? 5 : 4} className="px-2 py-3 text-muted">Sem procedimentos.</td></tr>
                ) : null}
              </tbody>
              <tfoot>
                <tr className="border-t border-line font-medium text-ink">
                  <td className="px-2 py-2" colSpan={isDraft ? 3 : 3}>Total</td>
                  <td className="px-2 py-2" data-guide-total>{brl(g.totalCents)}</td>
                  {isDraft ? <td /> : null}
                </tr>
              </tfoot>
            </table>
            </div>

            {isDraft && err === "item" ? (
              <p className="anim-field mt-4 rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-xs text-danger" data-guide-item-error>
                Informe uma descrição e valores válidos para o procedimento. Nada foi adicionado.
              </p>
            ) : null}
            {isDraft && err === "valor" ? (
              <p className="anim-field mt-4 rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-xs text-danger" data-guide-item-error>
                O valor unitário informado é inválido. Use um número maior ou igual a zero (ponto ou vírgula no decimal), ou deixe em branco. Nada foi adicionado.
              </p>
            ) : null}
            {err === "emitida" ? (
              <p className="anim-field mt-4 rounded-lg border border-warn/30 bg-warn-50 px-3 py-2 text-xs text-warn" data-guide-emitida-error>
                Esta guia já foi emitida e não aceita mais procedimentos. Atualizamos a tela.
              </p>
            ) : null}
            {isDraft ? (
              <form action={addGuideItem} className="mt-4 grid gap-2 border-t border-line pt-4 sm:grid-cols-5" data-guide-additem>
                <input type="hidden" name="guideId" value={g.id} />
                <input name="tussCode" placeholder="TUSS" className="input input-sm" data-guide-tuss />
                <input name="description" placeholder="Descrição do procedimento" className="input input-sm sm:col-span-2" required data-guide-desc />
                <input name="quantity" type="number" min={1} defaultValue={1} className="input input-sm" data-guide-qty />
                <input name="unitValue" type="number" min={0} step="0.01" placeholder="Valor" className="input input-sm" data-guide-value />
                <div className="sm:col-span-5">
                  <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Adicionando..." data-guide-additem-submit>Adicionar procedimento</SubmitButton>
                </div>
              </form>
            ) : null}
          </div>
        </div>

        <div className="stagger-cards space-y-5">
          <div className="card card-pad">
            <h2 className="section-title mb-3">Ações</h2>
            {!isManagement ? (
              <p className="text-xs text-muted">A emissão e o cancelamento da guia são feitos pela gestão.</p>
            ) : g.status === "draft" ? (
              <div className="space-y-2">
                {err === "sem-itens" ? (
                  <p className="anim-field rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-xs text-danger" data-guide-issue-error>
                    Adicione ao menos um procedimento antes de emitir a guia.
                  </p>
                ) : null}
                {hasItems ? (
                  <form action={issueTissGuide}>
                    <input type="hidden" name="id" value={g.id} />
                    <SubmitButton className="btn btn-sm btn-primary w-full" pendingLabel="Emitindo..." data-guide-issue>Emitir guia</SubmitButton>
                  </form>
                ) : (
                  <div>
                    <button type="button" disabled className="btn btn-sm btn-primary w-full" data-guide-issue-disabled>Emitir guia</button>
                    <p className="mt-1 text-xs text-faint" data-guide-issue-hint>Adicione ao menos um procedimento para emitir.</p>
                  </div>
                )}
                <ConfirmSubmitButton
                  action={cancelTissGuide}
                  fields={{ id: g.id }}
                  triggerLabel="Cancelar guia"
                  triggerClassName="btn btn-sm btn-outline w-full"
                  triggerProps={{ "data-guide-cancel": "" }}
                  danger={false}
                  title="Cancelar esta guia?"
                  description={<>A guia <strong>{g.number}</strong> passa a Cancelada e sai de qualquer lote em aberto. O registro é mantido.</>}
                  confirmLabel="Cancelar guia"
                  cancelLabel="Voltar"
                  successMessage="Guia cancelada."
                />
                <p className="text-xs text-faint">A transmissão eletrônica ao convênio entra com as credenciais da operadora.</p>
              </div>
            ) : g.status === "issued" ? (
              <div className="space-y-2">
                <p className="text-xs text-muted">Guia emitida. Entra no próximo lote de faturamento ao convênio.</p>
                {err === "lote-conciliado" ? (
                  <p className="anim-field rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-xs text-danger" data-guide-cancel-error>
                    Esta guia está em um lote já conciliado. Cancele o lote antes de cancelar a guia.
                  </p>
                ) : null}
                <ConfirmFormButton
                  action={cancelTissGuide}
                  fields={{ id: g.id }}
                  triggerLabel="Cancelar guia"
                  triggerClassName="btn btn-sm btn-outline w-full"
                  triggerProps={{ "data-guide-cancel": "" }}
                  danger={false}
                  title="Cancelar esta guia?"
                  description={<>A guia <strong>{g.number}</strong> passa a Cancelada e sai de qualquer lote em aberto. O registro é mantido.</>}
                  confirmLabel="Cancelar guia"
                  cancelLabel="Voltar"
                />
              </div>
            ) : (
              <p className="text-xs text-muted">Guia cancelada.</p>
            )}
          </div>

          <div className="card card-pad text-xs text-faint">
            <p>Gerada por {g.createdByName ?? "—"}</p>
            <p>{g.createdAt.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}</p>
          </div>
        </div>
      </div>
    </div>
  );
}
