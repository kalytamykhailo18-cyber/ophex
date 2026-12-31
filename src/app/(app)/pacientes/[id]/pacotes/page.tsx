import { notFound } from "next/navigation";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { patients, services, sessionPackages, sessionPackageUses } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { brl } from "@/lib/format";
import { createSessionPackage, consumeSession } from "@/lib/actions/session-packages";
import PageHeader from "@/components/PageHeader";
import { SubmitButton } from "@/components/ui/SubmitButton";
import CancelPackageButton from "@/components/pacientes/CancelPackageButton";
import RevertSessionUseButton from "@/components/pacientes/RevertSessionUseButton";

export const metadata = { title: "Pacotes de sessões" };

const statusLabel: Record<string, string> = { active: "Ativo", completed: "Concluído", cancelled: "Cancelado" };
const statusBadge: Record<string, string> = { active: "badge-success", completed: "badge-muted", cancelled: "badge-danger" };
const dt = (d: Date) => d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit", timeZone: "America/Sao_Paulo" });

export default async function PacotesPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ err?: string; ok?: string }>;
}) {
  const user = await requireUser();
  await requireCap(user, "patients.view");
  const { id } = await params;
  const { err, ok } = await searchParams;

  const patRows = await db
    .select({ id: patients.id, name: patients.name, lgpdStatus: patients.lgpdStatus })
    .from(patients)
    .where(and(eq(patients.id, id), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  const patient = patRows[0];
  if (!patient) notFound();
  // LGPD: contato anonimizado é congelado — pacotes existentes ficam visíveis
  // (retenção/leitura), mas não se cria pacote nem se registra sessão nova. As
  // ações de recuo (desfazer/cancelar) seguem disponíveis para encerrar pendências.
  const isAnonymized = patient.lgpdStatus === "anonymized";

  const pkgs = await db
    .select({
      id: sessionPackages.id,
      name: sessionPackages.name,
      total: sessionPackages.totalSessions,
      used: sessionPackages.usedSessions,
      priceCents: sessionPackages.priceCents,
      status: sessionPackages.status,
      note: sessionPackages.note,
      createdAt: sessionPackages.createdAt,
    })
    .from(sessionPackages)
    .where(and(eq(sessionPackages.patientId, id), tenantFilter(user, sessionPackages.companyId, sessionPackages.clinicId)))
    .orderBy(desc(sessionPackages.createdAt));

  // Consumos por pacote (para a evolução), carregados de uma vez — restritos aos
  // pacotes DESTE paciente no próprio SQL (inArray), não o histórico inteiro da
  // empresa filtrado em memória: numa clínica de fisioterapia os usos crescem sem
  // teto e puxar todos a cada render desperdiçava banco e memória. companyId
  // permanece como guarda de tenant; pkgIds já é desta clínica (tenantFilter acima).
  const pkgIds = pkgs.map((p) => p.id);
  const uses = pkgIds.length
    ? await db
        .select({ id: sessionPackageUses.id, packageId: sessionPackageUses.packageId, note: sessionPackageUses.note, performedByName: sessionPackageUses.performedByName, createdAt: sessionPackageUses.createdAt })
        .from(sessionPackageUses)
        .where(and(eq(sessionPackageUses.companyId, user.companyId), inArray(sessionPackageUses.packageId, pkgIds)))
        .orderBy(asc(sessionPackageUses.createdAt))
    : [];
  const usesByPkg = new Map<string, typeof uses>();
  for (const u of uses) {
    const arr = usesByPkg.get(u.packageId) ?? [];
    arr.push(u);
    usesByPkg.set(u.packageId, arr);
  }

  const serviceOpts = await db
    .select({ id: services.id, name: services.name })
    .from(services)
    .where(and(eq(services.active, true), eq(services.companyId, user.companyId)))
    .orderBy(asc(services.name));

  const errMsg = err === "nome" ? "Informe um nome ou escolha um serviço." : err === "total" ? "O total de sessões deve ser pelo menos 1." : err === "esgotado" ? "Pacote sem sessões disponíveis." : err === "anon" ? "Este contato foi anonimizado (LGPD). Não é possível criar pacotes nem registrar sessões." : err === "preco" ? "O preço informado é inválido. Use um número maior ou igual a zero (ponto ou vírgula no decimal), ou deixe em branco. Nada foi criado." : null;
  const okMsg = ok === "criado" ? "Pacote criado." : ok === "sessao" ? "Sessão registrada." : null;

  return (
    <div data-packages className="stagger">
      <PageHeader backHref={`/pacientes/${id}`} backLabel="Voltar ao contato" title="Pacotes de sessões" subtitle={patient.name} />

      {errMsg ? <p className="anim-field mb-4 rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">{errMsg}</p> : null}
      {okMsg ? <p className="anim-field mb-4 rounded-lg border border-success/30 bg-success-50 px-3 py-2 text-sm text-success" data-package-ok>{okMsg}</p> : null}

      {/* Novo pacote */}
      {isAnonymized ? (
        <div className="card card-pad mb-5 text-sm text-muted" data-package-anon>
          Contato anonimizado (LGPD). Os pacotes abaixo permanecem para fins de retenção, mas não é possível criar novos pacotes nem registrar sessões.
        </div>
      ) : (
      <div className="card card-pad mb-5" data-package-new>
        <h2 className="section-title mb-3">Novo pacote</h2>
        <form action={createSessionPackage} className="grid gap-2 sm:grid-cols-5" data-package-form>
          <input type="hidden" name="patientId" value={id} />
          <label className="block text-xs sm:col-span-2">Serviço (opcional)
            <select name="serviceId" className="select select-sm w-full" data-package-service defaultValue="">
              <option value="">Sem serviço específico</option>
              {serviceOpts.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
          <label className="block text-xs sm:col-span-2">Nome do pacote
            <input name="name" maxLength={120} placeholder="Ex.: Fisioterapia 10 sessões" className="input input-sm w-full" data-package-name />
          </label>
          <label className="block text-xs">Total de sessões
            <input name="totalSessions" type="number" min={1} defaultValue={10} className="input input-sm w-full" data-package-total />
          </label>
          <label className="block text-xs sm:col-span-2">Valor contratado (opcional)
            <input name="price" type="number" min={0} step="0.01" placeholder="0,00" className="input input-sm w-full" data-package-price />
          </label>
          <label className="block text-xs sm:col-span-2">Observação
            <input name="note" maxLength={500} className="input input-sm w-full" data-package-note />
          </label>
          <div className="sm:col-span-5">
            <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Criando..." data-package-create>Criar pacote</SubmitButton>
          </div>
        </form>
      </div>
      )}

      {pkgs.length === 0 ? (
        <div className="card card-pad text-sm text-muted">Nenhum pacote para este paciente.</div>
      ) : (
        <div className="stagger-cards space-y-4">
          {pkgs.map((p) => {
            const remaining = Math.max(0, p.total - p.used);
            const pctUsed = p.total > 0 ? Math.round((p.used / p.total) * 100) : 0;
            const pkgUses = usesByPkg.get(p.id) ?? [];
            return (
              <div key={p.id} className="card card-pad" data-package data-package-status={p.status}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-ink">{p.name}</h3>
                    <p className="text-xs text-faint">Criado em {dt(p.createdAt)}{p.priceCents != null ? ` · ${brl(p.priceCents)}` : ""}</p>
                  </div>
                  <span className={`badge ${statusBadge[p.status] ?? "badge-muted"}`}><span className="dot" /> {statusLabel[p.status] ?? p.status}</span>
                </div>

                <div className="mt-3">
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-muted">Sessões</span>
                    <span className="tabular-nums" data-package-count><span className="font-semibold text-ink">{p.used}</span> / {p.total} usadas · <span data-package-remaining>{remaining}</span> restantes</span>
                  </div>
                  <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-surface-2"><div className="bar-grow h-full rounded-full bg-brand" style={{ width: `${pctUsed}%` }} /></div>
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3">
                  {p.status === "active" && remaining > 0 && !isAnonymized ? (
                    <form action={consumeSession} className="flex items-center gap-2" data-package-consume-form>
                      <input type="hidden" name="patientId" value={id} />
                      <input type="hidden" name="packageId" value={p.id} />
                      <input name="note" maxLength={300} placeholder="Nota da sessão (opcional)" className="input input-sm w-56" data-package-consume-note />
                      <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Registrando..." data-package-consume>Registrar sessão</SubmitButton>
                    </form>
                  ) : p.status === "completed" ? (
                    <span className="text-xs text-success">Pacote concluído — todas as sessões usadas.</span>
                  ) : null}
                  {p.status !== "cancelled" ? (
                    <CancelPackageButton patientId={id} packageId={p.id} name={p.name} remaining={remaining} />
                  ) : null}
                </div>

                {pkgUses.length > 0 ? (
                  <div className="mt-3">
                    <h4 className="mb-1 text-xs font-medium text-faint">Sessões registradas</h4>
                    <ul className="space-y-1 text-xs" data-package-uses>
                      {pkgUses.map((u, i) => (
                        <li key={u.id} className="flex items-center justify-between gap-2 text-muted" data-package-use>
                          <span>#{i + 1}{u.note ? ` · ${u.note}` : ""}</span>
                          <span className="flex items-center gap-2">
                            <span className="text-faint">{dt(u.createdAt)} · {u.performedByName ?? "—"}</span>
                            {p.status !== "cancelled" ? (
                              <RevertSessionUseButton patientId={id} useId={u.id} label={`#${i + 1}`} />
                            ) : null}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
