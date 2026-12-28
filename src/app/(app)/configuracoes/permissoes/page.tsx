import { requireUser, requireCap } from "@/lib/guard";
import PageHeader from "@/components/PageHeader";
import { RBAC_MATRIX, MATRIX_ROLES, MATRIX_NOTES, LEVEL_ORDER, LEVEL_LABEL, LEVEL_HINT, LEVEL_BADGE } from "@/lib/rbac-matrix";

export const metadata = { title: "Matriz de permissões" };

export default async function PermissoesPage() {
  const user = await requireUser();
  await requireCap(user, "settings.view");

  return (
    <div className="stagger">
      <PageHeader backHref="/configuracoes" backLabel="Administração" title="Matriz de permissões" subtitle="O que cada papel padrão acessa, por módulo. Referência do modelo de acesso da clínica." />

      {/* Legenda */}
      <div className="card card-pad mb-4" data-legend>
        <h2 className="mb-2 text-sm font-semibold">Legenda</h2>
        <div className="flex flex-wrap gap-2">
          {LEVEL_ORDER.map((l) => (
            <span key={l} className="flex items-center gap-1 text-xs text-muted" title={LEVEL_HINT[l]}>
              <span className={`badge ${LEVEL_BADGE[l]}`}>{l}</span>
              {LEVEL_LABEL[l]}
            </span>
          ))}
        </div>
      </div>

      <div className="card overflow-x-auto">
        <table className="w-full min-w-[820px] text-sm" data-rbac-matrix>
          <thead>
            <tr className="border-b border-line text-left text-xs text-muted">
              <th className="p-3 font-medium">Módulo</th>
              {MATRIX_ROLES.map((r) => (
                <th key={r.key} className="p-3 font-medium" data-role-col={r.key}>{r.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {RBAC_MATRIX.map((row) => (
              <tr key={row.module} className="border-b border-line last:border-0 align-top" data-module={row.module}>
                <td className="p-3 font-medium text-ink">{row.module}</td>
                {MATRIX_ROLES.map((r) => {
                  const cell = row.cells[r.key];
                  return (
                    <td key={r.key} className="p-3" data-role={r.key} data-level={cell.level}>
                      <span className={`badge ${LEVEL_BADGE[cell.level]}`} title={LEVEL_HINT[cell.level]}>{cell.level}</span>
                      {cell.note && <span className="mt-1 block text-[11px] text-faint">{cell.note}</span>}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="mt-4 space-y-1 text-xs text-muted" data-notes>
        {MATRIX_NOTES.map((n, i) => (
          <p key={i}>• {n}</p>
        ))}
      </div>
    </div>
  );
}
