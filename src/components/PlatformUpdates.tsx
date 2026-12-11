import { getActiveAnnouncements, getEnabledTenantFeatures } from "@/lib/platform/rollout-server";
import { ANNOUNCEMENT_LEVEL_LABEL, ANNOUNCEMENT_LEVEL_BADGE } from "@/lib/platform/rollout";

// Faixa de novidades da plataforma no app do inquilino (spec 15.6): anúncios
// publicados que casam com o plano da empresa e o papel do usuário, mais os
// recursos em teste (feature flags) habilitados para este inquilino. É só
// leitura; o direcionamento e o kill-switch vivem no back-office.
export default async function PlatformUpdates({ companyId, role }: { companyId: string; role: string }) {
  const [announcements, features] = await Promise.all([getActiveAnnouncements(companyId, role), getEnabledTenantFeatures(companyId)]);
  if (announcements.length === 0 && features.length === 0) return null;

  return (
    <div className="mb-4 space-y-2" data-platform-updates>
      {features.length > 0 && (
        <div className="flex flex-wrap items-center gap-2" data-beta-features>
          <span className="text-[11px] font-semibold uppercase tracking-wide text-faint">Em teste</span>
          {features.map((f) => (
            <span key={f.key} className="badge badge-info" data-beta={f.key}>{f.label}</span>
          ))}
        </div>
      )}
      {announcements.map((a) => (
        <div key={a.id} className="card flex items-start gap-3 p-3" data-announcement={a.id}>
          <span className={`badge ${ANNOUNCEMENT_LEVEL_BADGE[a.level]} mt-0.5`}>{ANNOUNCEMENT_LEVEL_LABEL[a.level]}</span>
          <div>
            <div className="text-sm font-semibold text-ink">{a.title}</div>
            <p className="text-sm text-muted">{a.body}</p>
          </div>
        </div>
      ))}
    </div>
  );
}
