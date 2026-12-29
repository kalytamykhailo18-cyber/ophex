import BackButton from "@/components/BackButton";
import { notFound } from "next/navigation";
import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { patients, clinics, documents } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { DOC_CATEGORIES, docSourceLabel, docKindLabel, formatKb } from "@/lib/documents";
import SafetyHeader from "@/components/pacientes/SafetyHeader";
import { UploadForm, ReplaceForm, DownloadButton, AttachInboxForm } from "@/components/pacientes/DocumentForms";
import DocumentAiActions from "@/components/pacientes/DocumentAiActions";
import { RecategorizeControl, DeleteDocumentButton } from "@/components/pacientes/DocumentRowActions";
import FilterLink from "@/components/relatorios/FilterLink";

export const metadata = { title: "Documentos" };

const CLINICAL = new Set(["doctor", "admin", "owner"]);
const dtime = (d: Date) => d.toLocaleString("pt-BR", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });

export default async function DocumentsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ cat?: string }>;
}) {
  const { id } = await params;
  const { cat } = await searchParams;
  const user = await requireUser();
  await requireCap(user, "patients.view");
  const canSeeClinical = CLINICAL.has(user.role);

  const pRows = await db
    .select({
      name: patients.name,
      sex: patients.sex,
      birthDate: patients.birthDate,
      allergies: patients.allergies,
      riskFlags: patients.riskFlags,
      payerType: patients.payerType,
      insuranceName: patients.insuranceName,
      responsibleName: patients.responsibleName,
      responsiblePhone: patients.responsiblePhone,
      consentStatus: patients.consentStatus,
      clinicName: clinics.name,
    })
    .from(patients)
    .innerJoin(clinics, eq(patients.clinicId, clinics.id))
    .where(and(eq(patients.id, id), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  const patient = pRows[0];
  if (!patient) notFound();

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "document.gallery.open", targetType: "patient", targetId: id, targetLabel: patient.name, detail: canSeeClinical ? "Abriu a galeria de documentos" : "Abriu a galeria de documentos (subconjunto administrativo)" },
  );

  // Documentos correntes (não substituídos, não excluídos). O balcão vê só os
  // administrativos (spec 8.6).
  const where = [
    eq(documents.patientId, id),
    tenantFilter(user, documents.companyId, documents.clinicId),
    isNull(documents.supersededById),
    isNull(documents.deletedAt),
  ];
  if (!canSeeClinical) where.push(eq(documents.administrative, true));
  const docs = await db.select().from(documents).where(and(...where)).orderBy(desc(documents.createdAt));

  // Filtro por categoria (navegação por query). As categorias oferecidas são só as
  // efetivamente presentes nos documentos deste paciente (e já escopadas ao perfil
  // pela própria consulta), na ordem canônica de DOC_CATEGORIES.
  const catCounts = new Map<string, number>();
  for (const d of docs) catCounts.set(d.category, (catCounts.get(d.category) ?? 0) + 1);
  const presentCats = [
    ...DOC_CATEGORIES.filter((c) => catCounts.has(c.name)).map((c) => c.name),
    ...[...catCounts.keys()].filter((k) => !DOC_CATEGORIES.some((c) => c.name === k)),
  ];
  const base = `/pacientes/${id}/prontuario/documentos`;
  const shown = cat ? docs.filter((d) => d.category === cat) : docs;

  const backLink = (
    <BackButton fallbackHref={`/pacientes/${id}/prontuario`} label="Voltar ao prontuário" className="link inline-flex items-center gap-1 text-sm font-medium" />
  );

  return (
    <div>
      {backLink}
      <div className="mt-3">
        <SafetyHeader patient={patient} right={<span className="badge badge-muted">Documentos</span>} />
      </div>

      <div className="grid gap-5 lg:grid-cols-3">
        <div className="lg:col-span-2 space-y-4">
          <div className="card card-pad space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="section-title">Documentos do paciente</h2>
              <span className="text-xs text-faint">{docs.length}</span>
            </div>
            {!canSeeClinical ? (
              <p className="rounded-lg bg-brand-50 px-3 py-2 text-xs text-brand-700">
                O seu perfil enxerga e envia apenas documentos administrativos (identidade, convênio, termos). Os documentos clínicos ficam restritos.
              </p>
            ) : null}

            {presentCats.length > 1 ? (
              <div className="flex flex-wrap gap-1.5" data-doc-cat-filter>
                <FilterLink href={base} active={!cat} data-doc-cat-all="yes">Todos <span className="ml-1 text-[11px] opacity-70">{docs.length}</span></FilterLink>
                {presentCats.map((name) => (
                  <FilterLink key={name} href={`${base}?cat=${encodeURIComponent(name)}`} active={cat === name} data-doc-cat={name}>
                    {name} <span className="ml-1 text-[11px] opacity-70">{catCounts.get(name)}</span>
                  </FilterLink>
                ))}
              </div>
            ) : null}

            {docs.length === 0 ? (
              <p className="text-sm text-muted">Nenhum documento {canSeeClinical ? "" : "administrativo "}anexado.</p>
            ) : shown.length === 0 ? (
              <p className="text-sm text-muted">
                Nenhum documento na categoria selecionada.{" "}
                <FilterLink href={base} className="link" data-doc-cat-clear="yes">Ver todos</FilterLink>
              </p>
            ) : (
              <ul className="stagger divide-y divide-line">
                {shown.map((d) => {
                  const canEditThis = canSeeClinical || d.administrative;
                  return (
                    <li key={d.id} className="py-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium text-ink">{d.fileName}</span>
                            <span className="badge badge-muted">{docKindLabel[d.kind]}</span>
                            {d.version > 1 ? <span className="text-[11px] text-faint">v{d.version}</span> : null}
                            {d.administrative ? <span className="text-[11px] text-faint">administrativo</span> : null}
                          </div>
                          <div className="mt-0.5 text-xs text-muted">
                            {d.category} · {docSourceLabel[d.source]} · {formatKb(d.sizeKb)} · {dtime(d.createdAt)}
                            {d.uploadedByName ? ` · ${d.uploadedByName}` : ""}
                          </div>
                          {d.note ? <p className="mt-0.5 text-xs text-faint">{d.note}</p> : null}
                          {canEditThis ? <ReplaceForm documentId={d.id} /> : null}
                          {canEditThis ? <DocumentAiActions documentId={d.id} patientId={id} administrative={d.administrative} /> : null}
                        </div>
                        <div className="flex shrink-0 flex-col items-end gap-2">
                          <DownloadButton documentId={d.id} />
                          {canEditThis ? (
                            <RecategorizeControl
                              documentId={d.id}
                              category={d.category}
                              options={DOC_CATEGORIES.filter((c) => canSeeClinical || c.administrative).map((c) => c.name)}
                            />
                          ) : null}
                          {canSeeClinical ? (
                            <DeleteDocumentButton documentId={d.id} fileName={d.fileName} />
                          ) : null}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>

        {/* Trilho: ações de envio */}
        <div className="space-y-4">
          <div className="card card-pad space-y-3">
            <h3 className="text-sm font-semibold text-ink">Anexar</h3>
            <UploadForm patientId={id} administrativeOnly={!canSeeClinical} />
            {canSeeClinical ? <AttachInboxForm patientId={id} /> : null}
          </div>
          <div className="card card-pad text-xs text-muted">
            O arquivo é validado por tipo e tamanho e verificado no envio. O armazenamento real (preview/stream do arquivo), a prévia em miniatura e a retenção automática entram com o módulo de arquivos; aqui a referência, o versionamento, o download e a exclusão já ficam auditados (LGPD).
          </div>
        </div>
      </div>
    </div>
  );
}
