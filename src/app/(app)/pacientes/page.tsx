import Link from "next/link";
import { and, asc, count, eq, ilike, isNull, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { patients, clinics, users } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { getDefaultPipeline, listStages, stageLabelMap } from "@/lib/pipelines-server";
import { colorBadge } from "@/lib/pipelines";
import { formatPhone } from "@/lib/format";
import { likeContains } from "@/lib/sql-like";
import PatientForm from "@/components/PatientForm";
import PatientFilters from "@/components/pacientes/PatientFilters";
import AutofocusHashTarget from "@/components/ui/AutofocusHashTarget";
import LinkPending from "@/components/ui/LinkPending";
import PageHeader from "@/components/PageHeader";
import { IconUsers, IconChevron } from "@/components/icons";

function initials(name: string) {
  const p = name.trim().split(/\s+/);
  return ((p[0]?.[0] ?? "") + (p[p.length - 1]?.[0] ?? "")).toUpperCase();
}

export const metadata = { title: "Pacientes" };

export default async function PacientesPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; stage?: string; owner?: string; pg?: string }>;
}) {
  const user = await requireUser();
  await requireCap(user, "patients.view");
  const { q, stage, owner, pg } = await searchParams;
  const query = (q ?? "").trim();
  const PAGE_SIZE = 25;
  const pgParam = Math.max(1, parseInt(pg ?? "1", 10) || 1);

  // Etapas do funil padrão para o filtro, e o mapa de rótulos/cores para a lista.
  const def = await getDefaultPipeline(user);
  const defStages = def ? await listStages(user, def.id, { activeOnly: true }) : [];
  const stageOptions = defStages.map((s) => ({ value: s.key, label: s.label }));
  const labels = await stageLabelMap(user);
  const stageFilter = stageOptions.some((o) => o.value === stage) ? (stage as string) : "";

  // Responsáveis (equipe ativa) para o filtro e os rótulos da coluna.
  const ownerOptions = await db
    .select({ value: users.id, label: users.name })
    .from(users)
    .where(and(eq(users.companyId, user.companyId), eq(users.active, true)))
    .orderBy(asc(users.name));
  // "none" = sem responsável; senão um id válido de usuário da empresa.
  const ownerFilter = owner === "none" || ownerOptions.some((o) => o.value === owner) ? (owner as string) : "";

  // Contatos arquivados somem das listas ativas (spec 5.3), mas o registro fica.
  const conditions = [tenantFilter(user, patients.companyId, patients.clinicId), isNull(patients.archivedAt)];
  if (query) {
    // Busca por telefone é tolerante a formatação: o número fica salvo só com
    // dígitos (ex.: "5562999990004"), então "(62) 99999-0004" ou "99999-0004"
    // não casavam num ilike cru. Quando a busca tem dígitos, comparamos os
    // dígitos dos dois lados; senão, ilike normal (para busca por nome/e-mail).
    const phoneDigits = query.replace(/\D/g, "");
    const like = likeContains(query);
    const ors = [ilike(patients.name, like), ilike(patients.email, like)];
    if (phoneDigits.length >= 3) {
      ors.push(sql`regexp_replace(coalesce(${patients.phone}, ''), '[^0-9]', '', 'g') LIKE ${`%${phoneDigits}%`}`);
    } else {
      ors.push(ilike(patients.phone, like));
    }
    conditions.push(or(...ors)!);
  }
  if (stageFilter) {
    conditions.push(eq(patients.stage, stageFilter));
  }
  if (ownerFilter === "none") {
    conditions.push(isNull(patients.ownerId));
  } else if (ownerFilter) {
    conditions.push(eq(patients.ownerId, ownerFilter));
  }

  // Contagens (filtrada p/ a paginação; total não-arquivado p/ o cabeçalho).
  // count(*) no servidor — não traz as linhas só para contá-las.
  const [filteredRes, totalRes, clinicOpts] = await Promise.all([
    db.select({ n: count() }).from(patients).where(and(...conditions)),
    db
      .select({ n: count() })
      .from(patients)
      .where(and(tenantFilter(user, patients.companyId, patients.clinicId), isNull(patients.archivedAt))),
    db
      .select({ id: clinics.id, name: clinics.name })
      .from(clinics)
      .where(eq(clinics.companyId, user.companyId))
      .orderBy(asc(clinics.name)),
  ]);
  const filteredCount = Number(filteredRes[0]?.n ?? 0);
  const totalCount = Number(totalRes[0]?.n ?? 0);
  const pageCount = Math.max(1, Math.ceil(filteredCount / PAGE_SIZE));
  const page = Math.min(pgParam, pageCount);

  // Só a página atual é carregada (lista limitada) — não a clínica inteira.
  const list = await db
    .select({
      id: patients.id,
      name: patients.name,
      phone: patients.phone,
      stage: patients.stage,
      clinicName: clinics.name,
      ownerName: users.name,
    })
    .from(patients)
    .innerJoin(clinics, eq(patients.clinicId, clinics.id))
    .leftJoin(users, eq(patients.ownerId, users.id))
    .where(and(...conditions))
    .orderBy(asc(patients.name))
    .limit(PAGE_SIZE)
    .offset((page - 1) * PAGE_SIZE);

  const pageHref = (n: number) => {
    const sp = new URLSearchParams();
    if (query) sp.set("q", query);
    if (stageFilter) sp.set("stage", stageFilter);
    if (ownerFilter) sp.set("owner", ownerFilter);
    if (n > 1) sp.set("pg", String(n));
    const qs = sp.toString();
    return qs ? `/pacientes?${qs}` : "/pacientes";
  };

  return (
    <div>
      <PageHeader Icon={IconUsers} iconColor="#0891b2" title="Pacientes" subtitle={`${totalCount} ${totalCount === 1 ? "paciente cadastrado" : "pacientes cadastrados"}`} />

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div className="lg:col-span-2">
          {totalCount > 0 ? <PatientFilters q={query} stage={stageFilter} stageOptions={stageOptions} owner={ownerFilter} ownerOptions={ownerOptions} /> : null}

          {totalCount === 0 ? (
            <div className="empty">
              <IconUsers className="mb-2 h-6 w-6 text-faint" />
              <p className="text-sm font-medium text-ink">Nenhum paciente ainda</p>
              <p className="mt-1 text-xs text-muted">Cadastre o primeiro paciente no formulário ao lado.</p>
            </div>
          ) : list.length === 0 ? (
            <div className="empty">
              <IconUsers className="mb-2 h-6 w-6 text-faint" />
              <p className="text-sm font-medium text-ink">Nenhum paciente encontrado</p>
              <p className="mt-1 text-xs text-muted">Nenhum contato corresponde à busca ou aos filtros atuais.</p>
              <Link href="/pacientes" className="btn btn-sm btn-outline mt-3">Limpar busca e filtros</Link>
            </div>
          ) : (
            <>
              {/* Tabela em telas médias/grandes; no celular vira lista de
                  cartões empilhados (§ responsivo: tabelas→cartões), para não
                  exigir rolagem horizontal para ler etapa/telefone/clínica. */}
              <div className="table-wrap hidden md:block">
                <table className="w-full">
                  <thead className="t-head">
                    <tr>
                      <th>Paciente</th>
                      <th>Etapa</th>
                      <th>Responsável</th>
                      <th>WhatsApp</th>
                      <th>Clínica</th>
                    </tr>
                  </thead>
                  <tbody className="stagger">
                    {list.map((p) => (
                      <tr key={p.id} className="t-row">
                        <td>
                          <Link href={`/pacientes/${p.id}`} className="group/name inline-flex items-center gap-3 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand">
                            <span className="avatar transition-transform duration-150 group-hover/name:scale-105">{initials(p.name)}</span>
                            <span className="font-semibold text-brand underline decoration-brand/25 decoration-1 underline-offset-2 transition-colors group-hover/name:decoration-brand">{p.name}</span>
                          </Link>
                        </td>
                        <td>
                          <span className={`badge ${labels.get(p.stage)?.badge ?? colorBadge("slate")}`}>{labels.get(p.stage)?.label ?? p.stage}</span>
                        </td>
                        <td className={p.ownerName ? "text-muted" : "text-faint"}>{p.ownerName ?? "Sem responsável"}</td>
                        <td className="text-muted">{formatPhone(p.phone)}</td>
                        <td className="text-faint">{p.clinicName}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <ul className="stagger-cards space-y-2 md:hidden" data-patient-cards>
                {list.map((p) => (
                  <li key={p.id}>
                    <Link
                      href={`/pacientes/${p.id}`}
                      className="card card-hover card-pad flex items-center gap-3 active:bg-brand-50"
                    >
                      <span className="avatar">{initials(p.name)}</span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2">
                          <span className="truncate font-medium text-ink" title={p.name}>{p.name}</span>
                          <span className={`badge shrink-0 ${labels.get(p.stage)?.badge ?? colorBadge("slate")}`}>{labels.get(p.stage)?.label ?? p.stage}</span>
                        </span>
                        <span className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted">
                          <span>{formatPhone(p.phone)}</span>
                          <span className="text-faint">{p.clinicName}</span>
                          <span className="text-faint">{p.ownerName ? `Resp.: ${p.ownerName}` : "Sem responsável"}</span>
                        </span>
                      </span>
                      <IconChevron className="h-4 w-4 shrink-0 text-faint" />
                    </Link>
                  </li>
                ))}
              </ul>

              {pageCount > 1 ? (
                <nav className="mt-4 flex items-center justify-between gap-3 text-sm" aria-label="Paginação de pacientes" data-patients-pagination>
                  <span className="text-muted">
                    {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, filteredCount)} de {filteredCount}
                  </span>
                  <div className="flex items-center gap-2">
                    {page > 1 ? (
                      <Link href={pageHref(page - 1)} className="btn btn-sm btn-outline" data-page-prev>Anterior<LinkPending /></Link>
                    ) : (
                      <span className="btn btn-sm btn-outline pointer-events-none opacity-50">Anterior</span>
                    )}
                    <span className="text-faint">Página {page} de {pageCount}</span>
                    {page < pageCount ? (
                      <Link href={pageHref(page + 1)} className="btn btn-sm btn-outline" data-page-next>Próxima<LinkPending /></Link>
                    ) : (
                      <span className="btn btn-sm btn-outline pointer-events-none opacity-50">Próxima</span>
                    )}
                  </div>
                </nav>
              ) : null}
            </>
          )}
        </div>

        <div id="novo" className="scroll-mt-24">
          <AutofocusHashTarget id="novo" />
          <PatientForm clinics={clinicOpts} fixedClinic={Boolean(user.clinicId)} />
        </div>
      </div>
    </div>
  );
}
