import Link from "next/link";
import PageHeader from "@/components/PageHeader";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { FilterSubmit } from "@/components/ui/FilterSubmit";
import { requireUser, requireCap } from "@/lib/guard";
import { formatPhone } from "@/lib/format";
import { getRetentionPolicies, searchPatients, findScopedPatient, getConsentHistory } from "@/lib/lgpd-server";
import {
  canManageLgpd,
  retentionLabel,
  CONSENT_LABEL,
  CONSENT_BADGE,
  ANONYMIZE_REMOVED,
  ANONYMIZE_KEPT,
  ANONYMIZE_CONFIRM_WORD,
  type ConsentStatus,
} from "@/lib/lgpd";
import { saveRetentionPolicy, setConsentFromLgpd, anonymizePatient } from "@/lib/actions/lgpd";
import AnonymizeConfirmField from "@/components/configuracoes/AnonymizeConfirmField";

export const metadata = { title: "LGPD e dados do titular" };

type SP = { q?: string; p?: string; saved?: string; err?: string };

function fmtDate(d: Date): string {
  return d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
}

export default async function LgpdPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireUser();
  await requireCap(user, "settings.view");
  const manage = canManageLgpd(user.role);
  const sp = await searchParams;

  const policies = await getRetentionPolicies(user);
  const q = (sp.q ?? "").trim();
  const results = q.length >= 2 ? await searchPatients(user, q) : [];
  const selected = sp.p ? await findScopedPatient(user, sp.p) : null;
  const history = selected ? await getConsentHistory(user, selected.id) : [];

  return (
    <div className="stagger mx-auto max-w-3xl">
      <PageHeader backHref="/configuracoes" backLabel="Administração" title="LGPD e dados do titular" subtitle="Consentimento, exportação, anonimização e retenção dos dados de saúde." />

      {sp.saved === "retencao" && <div className="anim-field mb-4 rounded-lg bg-success-50 p-3 text-sm text-success">Retenção salva.</div>}
      {sp.saved === "consent" && <div className="anim-field mb-4 rounded-lg bg-success-50 p-3 text-sm text-success">Consentimento atualizado.</div>}
      {sp.saved === "anon" && <div className="anim-field mb-4 rounded-lg bg-success-50 p-3 text-sm text-success">Titular anonimizado. Os dados pessoais foram removidos.</div>}
      {sp.err === "confirm" && <div className="anim-field mb-4 rounded-lg bg-warn-50 p-3 text-sm text-warn">Digite {ANONYMIZE_CONFIRM_WORD} para confirmar a anonimização.</div>}
      {sp.err === "jaanon" && <div className="anim-field mb-4 rounded-lg bg-surface-2 p-3 text-sm text-muted">Este titular já estava anonimizado.</div>}
      {sp.err === "anon" && <div className="anim-field mb-4 rounded-lg bg-surface-2 p-3 text-sm text-muted">Este titular foi anonimizado; o consentimento permanece retirado e não pode ser alterado.</div>}
      {/* saveRetentionPolicy redireciona ?err=tipo quando o tipo de dado não é
          reconhecido; antes a página não mostrava nada e o "Salvar" parecia não
          responder (recusa silenciosa numa tela de conformidade, §2/§12). */}
      {sp.err === "tipo" && <div className="anim-field mb-4 rounded-lg bg-warn-50 p-3 text-sm text-warn">Escolha um tipo de dado válido. A política de retenção não foi alterada.</div>}

      {!manage && (
        <div className="mb-4 rounded-lg bg-surface-2 p-3 text-sm text-muted">
          Apenas dono e administrador executam direitos do titular e retenção. Você vê esta página, mas as ações ficam bloqueadas.
        </div>
      )}

      {/* ---- Direitos do titular ---------------------------------------- */}
      <section className="card card-pad" data-section="subject" aria-labelledby="lgpd-subject-h">
        <h2 id="lgpd-subject-h" className="mb-1 text-sm font-semibold">Direitos do titular</h2>
        <p className="mb-3 text-xs text-muted">Encontre a pessoa para ver o consentimento, exportar tudo o que guardamos ou atender a um pedido de exclusão.</p>

        <form method="get" className="flex flex-wrap items-center gap-2">
          <input name="q" defaultValue={q} placeholder="Buscar por nome" className="input input-sm flex-1 min-w-[12rem]" aria-label="Buscar titular" />
          <FilterSubmit className="btn btn-sm btn-outline" pendingLabel="Buscando...">Buscar</FilterSubmit>
        </form>

        {q.length === 1 && !selected && (
          <p className="mt-2 text-xs text-faint" data-search-hint>Digite ao menos 2 letras para buscar.</p>
        )}

        {q.length >= 2 && !selected && (
          <div className="mt-3" data-results>
            {results.length === 0 ? (
              <p className="text-sm text-muted">Nenhum contato encontrado para "{q}".</p>
            ) : (
              <ul className="divide-y divide-line overflow-hidden rounded-lg border border-line">
                {results.map((r) => (
                  <li key={r.id} data-patient={r.id}>
                    <Link href={`/configuracoes/lgpd?q=${encodeURIComponent(q)}&p=${r.id}`} className="flex items-center justify-between gap-3 p-2.5 text-sm transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand">
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-ink">{r.name}</span>
                        <span className="block text-xs text-faint">{r.clinicName}{r.phone ? ` · ${formatPhone(r.phone)}` : ""}</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1">
                        {r.lgpdStatus === "anonymized" && <span className="badge badge-muted">anonimizado</span>}
                        <span className={`badge ${CONSENT_BADGE[r.consentStatus as ConsentStatus]}`}>{CONSENT_LABEL[r.consentStatus as ConsentStatus]}</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {selected && (
          <div className="mt-4 space-y-4 border-t border-line pt-4" data-selected={selected.id}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="truncate text-sm font-semibold text-ink">{selected.name}</div>
                <div className="text-xs text-faint">{selected.clinicName}</div>
              </div>
              <span className={`badge ${CONSENT_BADGE[selected.consentStatus as ConsentStatus]}`} data-consent={selected.consentStatus}>{CONSENT_LABEL[selected.consentStatus as ConsentStatus]}</span>
            </div>

            {selected.lgpdStatus === "anonymized" ? (
              <div className="rounded-lg bg-surface-2 p-3 text-sm text-muted" data-anon-state>
                Titular anonimizado{selected.anonymizedAt ? ` em ${fmtDate(selected.anonymizedAt)}` : ""}. Os dados pessoais foram removidos; o prontuário e o financeiro foram preservados por retenção legal.
              </div>
            ) : (
              <>
                {/* Consentimento: registrar (com finalidade) / retirar */}
                {selected.consentStatus === "granted" && selected.consentPurpose ? (
                  <p className="mb-2 text-xs text-muted" data-consent-purpose>Finalidade: {selected.consentPurpose}</p>
                ) : null}
                <div className="flex flex-wrap items-end gap-2" data-consent-actions>
                  {manage && selected.consentStatus !== "granted" && (
                    <form action={setConsentFromLgpd} className="flex items-end gap-2" data-consent-grant-form>
                      <input type="hidden" name="id" value={selected.id} />
                      <input type="hidden" name="status" value="granted" />
                      <label className="block text-xs">Finalidade
                        <input name="purpose" maxLength={200} placeholder="Ex.: comunicação e atendimento" className="input input-xs w-56" data-consent-purpose-input />
                      </label>
                      <SubmitButton className="btn btn-xs btn-outline" pendingLabel="Registrando...">Registrar consentimento</SubmitButton>
                    </form>
                  )}
                  {manage && selected.consentStatus !== "withdrawn" && (
                    <form action={setConsentFromLgpd}>
                      <input type="hidden" name="id" value={selected.id} />
                      <input type="hidden" name="status" value="withdrawn" />
                      <SubmitButton className="btn btn-xs btn-danger-ghost" pendingLabel="Retirando...">Retirar consentimento</SubmitButton>
                    </form>
                  )}
                  <span className="text-xs text-faint">A finalidade fica registrada com data. Retirar o consentimento interrompe o envio de mensagens a este contato.</span>
                </div>
              </>
            )}

            {/* Histórico de consentimento */}
            {history.length > 0 && (
              <div data-consent-history>
                <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-faint">Histórico de consentimento</div>
                <ul className="space-y-1 text-xs text-muted">
                  {history.map((h) => (
                    <li key={h.id} className="flex flex-wrap justify-between gap-2">
                      <span>{h.detail}</span>
                      <span className="text-faint">{fmtDate(h.createdAt)} · {h.actorName}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Exportação — ação privilegiada (dono/admin), igual às demais: a rota
                /export checa canManageLgpd e devolve 403. Sem este gate, um usuário
                com settings.view mas papel-base fora de dono/admin via o botão e só
                recebia 403 ao clicar (afordância órfã, contra o aviso de "ações
                bloqueadas" acima). */}
            {manage && (
              <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
                <a href={`/configuracoes/lgpd/export/${selected.id}`} className="btn btn-xs btn-outline" data-export>Exportar dados (JSON)</a>
                <span className="text-xs text-faint">Reúne tudo o que guardamos sobre a pessoa. A exportação é auditada.</span>
              </div>
            )}

            {/* Anonimização */}
            {manage && selected.lgpdStatus !== "anonymized" && (
              <form action={anonymizePatient} className="anim-field rounded-lg border border-danger/30 bg-danger-50/40 p-3" data-anon-form>
                <input type="hidden" name="id" value={selected.id} />
                <div className="text-sm font-semibold text-danger">Pedido de exclusão / anonimização</div>
                <div className="mt-2 grid gap-3 sm:grid-cols-2">
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-faint">Será removido</div>
                    <ul className="mt-1 space-y-0.5 text-xs text-muted">{ANONYMIZE_REMOVED.map((x) => <li key={x}>— {x}</li>)}</ul>
                  </div>
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-faint">Será preservado</div>
                    <ul className="mt-1 space-y-0.5 text-xs text-muted">{ANONYMIZE_KEPT.map((x) => <li key={x}>— {x}</li>)}</ul>
                  </div>
                </div>
                <p className="mt-2 text-xs text-muted">Esta ação é irreversível e auditada. Digite <strong>{ANONYMIZE_CONFIRM_WORD}</strong> para confirmar.</p>
                <AnonymizeConfirmField />
              </form>
            )}
          </div>
        )}
      </section>

      {/* ---- Retenção por tipo de dado ---------------------------------- */}
      <section className="card card-pad mt-5" data-section="retention" aria-labelledby="lgpd-retention-h">
        <h2 id="lgpd-retention-h" className="mb-1 text-sm font-semibold">Retenção por tipo de dado</h2>
        <p className="mb-3 text-xs text-muted">Por quanto tempo cada categoria é mantida. Há um piso legal que não pode ser reduzido.</p>
        <div className="space-y-3">
          {policies.map(({ type, months }) => (
            <form key={type.key} action={saveRetentionPolicy} className="rounded-lg border border-line p-3" data-retention-type={type.key}>
              <input type="hidden" name="dataType" value={type.key} />
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-ink">{type.label}</div>
                  <div className="text-xs text-muted">{type.desc}</div>
                  <div className="mt-0.5 text-[11px] text-faint">{type.legalNote}{type.minMonths > 0 ? ` Mínimo: ${retentionLabel(type.minMonths)}.` : ""}</div>
                </div>
                <span className="badge badge-muted" data-current>{retentionLabel(months)}</span>
              </div>
              {manage && (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-1 text-xs text-muted">
                    Guardar por
                    <input type="number" name="months" defaultValue={months} min={type.minMonths} step={1} className="input input-xs w-20" aria-label={`Meses de retenção de ${type.label}`} />
                    meses
                  </label>
                  <SubmitButton className="btn btn-xs btn-outline" pendingLabel="Salvando...">Salvar</SubmitButton>
                </div>
              )}
            </form>
          ))}
        </div>
      </section>
    </div>
  );
}
