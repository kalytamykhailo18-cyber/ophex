import { redirect } from "next/navigation";
import { requireOperator } from "@/lib/platform/auth";
import { canOp } from "@/lib/platform/rbac";
import { listAnnouncements, listFeatureFlags } from "@/lib/platform/rollout-server";
import { listTenants } from "@/lib/platform/tenants";
import { createAnnouncement, publishAnnouncement, archiveAnnouncement, createFlag, setFlagRollout, killFlag } from "@/lib/platform/rollout-actions";
import {
  ANNOUNCEMENT_LEVELS,
  ANNOUNCEMENT_LEVEL_LABEL,
  ANNOUNCEMENT_LEVEL_BADGE,
  FLAG_STATES,
  FLAG_STATE_LABEL,
  FLAG_STATE_BADGE,
  TENANT_ROLES,
  TENANT_ROLE_LABEL,
  TARGET_PLANS,
  type AnnouncementLevel,
  type FlagState,
} from "@/lib/platform/rollout";
import { SubmitButton } from "@/components/ui/SubmitButton";

export const metadata = { title: "Anúncios e flags — Ophex" };

type SP = { saved?: string; err?: string };

function fmtDateTime(d: Date | null): string {
  if (!d) return "—";
  return d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
}

const SAVED_MSG: Record<string, string> = {
  "anuncio-criado": "Anúncio salvo como rascunho.",
  "anuncio-publicado": "Anúncio publicado.",
  "anuncio-arquivado": "Anúncio arquivado.",
  "flag-criada": "Flag criada (desligada).",
  "flag-atualizada": "Liberação da flag atualizada.",
  "flag-kill": "Kill-switch acionado. O recurso está desligado para todos.",
};
const ERR_MSG: Record<string, string> = {
  anuncio: "Informe título e texto do anúncio.",
  flag: "Informe ao menos o nome da flag.",
  "flag-duplicada": "Já existe uma flag com essa chave.",
  "flag-estado": "Estado de liberação inválido.",
};

function annStatus(a: { publishedAt: Date | null; archivedAt: Date | null }): { label: string; badge: string; key: string } {
  if (a.archivedAt) return { label: "Arquivado", badge: "badge-muted", key: "archived" };
  if (a.publishedAt) return { label: "Publicado", badge: "badge-success", key: "published" };
  return { label: "Rascunho", badge: "badge-warn", key: "draft" };
}

function planNames(keys: string[]): string {
  if (keys.length === 0) return "Todos os planos";
  return TARGET_PLANS.filter((p) => keys.includes(p.key)).map((p) => p.name).join(", ");
}
function roleNames(keys: string[]): string {
  if (keys.length === 0) return "Todos os papéis";
  return keys.map((r) => TENANT_ROLE_LABEL[r as keyof typeof TENANT_ROLE_LABEL] ?? r).join(", ");
}

export default async function LancamentosPage({ searchParams }: { searchParams: Promise<SP> }) {
  const op = await requireOperator();
  if (!canOp(op.role, "platform.rollout")) redirect("/operador");
  const sp = await searchParams;

  const [announcements, flags, tenants] = await Promise.all([listAnnouncements(), listFeatureFlags(), listTenants()]);

  return (
    <div className="stagger mx-auto max-w-5xl">
      <div className="mb-5">
        <h1 className="text-lg font-semibold text-ink">Anúncios e flags</h1>
        <p className="text-sm text-muted">Comunique mudanças aos inquilinos e libere recursos em etapas. Anúncios respeitam o plano e o papel; flags ligam para um grupo e têm kill-switch para reverter na hora.</p>
      </div>

      {sp.saved && SAVED_MSG[sp.saved] && <div className="anim-field mb-4 rounded-lg border border-success/30 bg-success-50 p-3 text-sm text-success">{SAVED_MSG[sp.saved]}</div>}
      {sp.err && ERR_MSG[sp.err] && <div className="anim-field mb-4 rounded-lg border border-warn/30 bg-warn-50 p-3 text-sm text-warn">{ERR_MSG[sp.err]}</div>}

      {/* ---- Anúncios ---- */}
      <section className="card card-pad" data-announcements>
        <h2 className="mb-3 text-sm font-semibold">Anúncios in-app</h2>

        <form action={createAnnouncement} className="mb-5 space-y-2 border-b border-line pb-5" data-ann-form>
          <input type="text" name="title" placeholder="Título" className="input input-sm w-full" aria-label="Título do anúncio" />
          <textarea name="body" rows={2} placeholder="Texto do anúncio" className="textarea w-full" aria-label="Texto do anúncio" />
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-1 text-xs text-muted">
              Tipo
              <select name="level" defaultValue="update" className="select select-sm" aria-label="Tipo">
                {ANNOUNCEMENT_LEVELS.map((l) => (
                  <option key={l} value={l}>{ANNOUNCEMENT_LEVEL_LABEL[l as AnnouncementLevel]}</option>
                ))}
              </select>
            </label>
          </div>
          <fieldset className="flex flex-wrap items-center gap-3 text-xs text-muted">
            <span className="font-medium">Planos:</span>
            {TARGET_PLANS.map((p) => (
              <label key={p.key} className="flex items-center gap-1"><input type="checkbox" name="plans" value={p.key} /> {p.name}</label>
            ))}
            <span className="text-faint">(nenhum = todos)</span>
          </fieldset>
          <fieldset className="flex flex-wrap items-center gap-3 text-xs text-muted">
            <span className="font-medium">Papéis:</span>
            {TENANT_ROLES.map((r) => (
              <label key={r} className="flex items-center gap-1"><input type="checkbox" name="roles" value={r} /> {TENANT_ROLE_LABEL[r]}</label>
            ))}
            <span className="text-faint">(nenhum = todos)</span>
          </fieldset>
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-1 text-xs text-muted"><input type="checkbox" name="publish" /> Publicar agora</label>
            <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Salvando...">Salvar anúncio</SubmitButton>
          </div>
        </form>

        {announcements.length === 0 ? (
          <p className="text-sm text-muted" data-no-ann>Nenhum anúncio ainda.</p>
        ) : (
          <ul className="stagger-cards space-y-3" data-ann-list>
            {announcements.map((a) => {
              const st = annStatus(a);
              return (
                <li key={a.id} className="rounded-lg border border-line p-3" data-ann={a.id} data-ann-status={st.key}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-center gap-2">
                      <span className={`badge ${ANNOUNCEMENT_LEVEL_BADGE[a.level]}`}>{ANNOUNCEMENT_LEVEL_LABEL[a.level]}</span>
                      <span className="font-medium text-ink">{a.title}</span>
                      <span className={`badge ${st.badge}`}>{st.label}</span>
                    </span>
                    <span className="flex items-center gap-2">
                      {!a.archivedAt && !a.publishedAt && (
                        <form action={publishAnnouncement}><input type="hidden" name="id" value={a.id} /><SubmitButton className="btn btn-xs btn-outline" pendingLabel="Publicando...">Publicar</SubmitButton></form>
                      )}
                      {!a.archivedAt && (
                        <form action={archiveAnnouncement}><input type="hidden" name="id" value={a.id} /><SubmitButton className="btn btn-xs btn-ghost" pendingLabel="Arquivando...">Arquivar</SubmitButton></form>
                      )}
                    </span>
                  </div>
                  <p className="mt-1 text-sm text-muted">{a.body}</p>
                  <p className="mt-1 text-[11px] text-faint">{planNames(a.targetPlans)} · {roleNames(a.targetRoles)} · {a.createdByName} · {fmtDateTime(a.publishedAt ?? a.createdAt)}</p>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* ---- Feature flags ---- */}
      <section className="card card-pad mt-5" data-flags>
        <h2 className="mb-3 text-sm font-semibold">Feature flags</h2>

        <form action={createFlag} className="mb-5 grid gap-2 border-b border-line pb-5 sm:grid-cols-2" data-flag-form>
          <input type="text" name="label" placeholder="Nome do recurso" className="input input-sm" aria-label="Nome da flag" />
          <input type="text" name="key" placeholder="Chave (opcional, ex.: nova_agenda)" className="input input-sm" aria-label="Chave da flag" />
          <input type="text" name="description" placeholder="Descrição (interna)" className="input input-sm sm:col-span-2" aria-label="Descrição" />
          <input type="text" name="tenantLabel" placeholder="Rótulo visível ao inquilino (opcional)" className="input input-sm sm:col-span-2" aria-label="Rótulo ao inquilino" />
          <div className="sm:col-span-2"><SubmitButton className="btn btn-sm btn-primary" pendingLabel="Criando...">Criar flag</SubmitButton></div>
        </form>

        {flags.length === 0 ? (
          <p className="text-sm text-muted" data-no-flags>Nenhuma flag criada ainda.</p>
        ) : (
          <ul className="stagger-cards space-y-4" data-flag-list>
            {flags.map((f) => (
              <li key={f.id} className="rounded-lg border border-line p-3" data-flag={f.key}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex items-center gap-2">
                    <span className="font-medium text-ink">{f.label}</span>
                    <code className="text-[11px] text-faint">{f.key}</code>
                    <span className={`badge ${FLAG_STATE_BADGE[f.state]}`} data-flag-state={f.state}>{FLAG_STATE_LABEL[f.state]}</span>
                  </span>
                  {f.state !== "killed" && (
                    <form action={killFlag} data-flag-kill><input type="hidden" name="id" value={f.id} /><SubmitButton className="btn btn-xs btn-danger-ghost" pendingLabel="Desativando...">Kill-switch</SubmitButton></form>
                  )}
                </div>
                {f.description && <p className="mt-1 text-xs text-muted">{f.description}</p>}
                {f.tenantLabel && <p className="mt-1 text-[11px] text-faint">Visível ao inquilino como “{f.tenantLabel}”.</p>}

                <form action={setFlagRollout} className="mt-3 space-y-2" data-rollout-form>
                  <input type="hidden" name="id" value={f.id} />
                  <div className="flex flex-wrap items-center gap-3 text-xs text-muted">
                    <label className="flex items-center gap-1">
                      Estado
                      <select name="state" defaultValue={f.state} className="select select-sm" aria-label={`Estado da flag ${f.key}`}>
                        {FLAG_STATES.map((s) => (
                          <option key={s} value={s}>{FLAG_STATE_LABEL[s as FlagState]}</option>
                        ))}
                      </select>
                    </label>
                    <SubmitButton className="btn btn-xs btn-outline" pendingLabel="Salvando...">Salvar liberação</SubmitButton>
                  </div>
                  <fieldset className="flex flex-wrap items-center gap-3 text-xs text-muted">
                    <span className="font-medium">Planos (em etapas):</span>
                    {TARGET_PLANS.map((p) => (
                      <label key={p.key} className="flex items-center gap-1"><input type="checkbox" name="plans" value={p.key} defaultChecked={f.targetPlans.includes(p.key)} /> {p.name}</label>
                    ))}
                  </fieldset>
                  <fieldset className="flex flex-wrap items-center gap-3 text-xs text-muted">
                    <span className="font-medium">Inquilinos:</span>
                    {tenants.map((t) => (
                      <label key={t.id} className="flex items-center gap-1"><input type="checkbox" name="companies" value={t.id} defaultChecked={f.targetCompanyIds.includes(t.id)} /> {t.name}</label>
                    ))}
                  </fieldset>
                </form>
                <p className="mt-1 text-[11px] text-faint">Atualizado por {f.updatedByName} · {fmtDateTime(f.updatedAt)}</p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
