import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { and, asc, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { patients, clinics, documentTemplates, clinicalDocuments } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { requestDocSignature, simulateDocSignature, markDocSent } from "@/lib/actions/clinical-documents";
import { docKindLabel, docStatusLabel, docStatusBadge, renderTemplate, type DocKind } from "@/lib/clinical-documents";
import PageHeader from "@/components/PageHeader";
import CancelDocumentButton from "@/components/pacientes/CancelDocumentButton";
import IssueDocumentForm from "@/components/pacientes/IssueDocumentForm";
import { PrintButton } from "@/components/pacientes/RxForms";
import { SubmitButton } from "@/components/ui/SubmitButton";

export const metadata = { title: "Documentos clínicos" };

const KINDS: DocKind[] = ["certificate", "declaration", "report", "other"];
const dtime = (d: Date) => d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });

export default async function DocumentosClinicosPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tpl?: string; doc?: string; err?: string; ok?: string }>;
}) {
  const user = await requireUser();
  await requireCap(user, "patients.view");
  const canViewClinical = user.role === "doctor" || user.role === "admin" || user.role === "owner";
  if (!canViewClinical) redirect("/sem-permissao");
  const canAuthor = user.role === "doctor";
  const { id } = await params;
  const { tpl, doc: docP, err, ok } = await searchParams;
  // createClinicalDocument redireciona com ok=emitido; antes a página lia só err,
  // então a emissão não dava a confirmação explícita que as telas irmãs dão (§75).
  const okMsg = ok === "emitido" ? "Documento emitido." : null;

  const patRows = await db
    .select({ id: patients.id, name: patients.name, clinicId: patients.clinicId })
    .from(patients)
    .where(and(eq(patients.id, id), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  const patient = patRows[0];
  if (!patient) notFound();
  const clinicName = (await db.select({ name: clinics.name }).from(clinics).where(eq(clinics.id, patient.clinicId)).limit(1))[0]?.name ?? "";

  const templates = await db
    .select({ id: documentTemplates.id, kind: documentTemplates.kind, title: documentTemplates.title, body: documentTemplates.body })
    .from(documentTemplates)
    .where(and(eq(documentTemplates.active, true), eq(documentTemplates.companyId, user.companyId)))
    .orderBy(asc(documentTemplates.title));

  const docs = await db
    .select({ id: clinicalDocuments.id, kind: clinicalDocuments.kind, title: clinicalDocuments.title, body: clinicalDocuments.body, status: clinicalDocuments.status, issuedBy: clinicalDocuments.issuedBy, issuedByName: clinicalDocuments.issuedByName, signatureRef: clinicalDocuments.signatureRef, signatureError: clinicalDocuments.signatureError, signedAt: clinicalDocuments.signedAt, sentAt: clinicalDocuments.sentAt, createdAt: clinicalDocuments.createdAt })
    .from(clinicalDocuments)
    .where(and(eq(clinicalDocuments.patientId, id), tenantFilter(user, clinicalDocuments.companyId, clinicalDocuments.clinicId)))
    .orderBy(desc(clinicalDocuments.createdAt));

  const today = new Date().toLocaleDateString("pt-BR", { day: "2-digit", month: "long", year: "numeric", timeZone: "America/Sao_Paulo" });
  const ctx = { paciente: patient.name, data: today, profissional: user.name, clinica: clinicName };
  const picked = tpl ? templates.find((t) => t.id === tpl) : null;
  const prefill = picked
    ? { templateId: picked.id, kind: picked.kind as DocKind, title: picked.title, body: renderTemplate(picked.body, ctx) }
    : { templateId: "", kind: "certificate" as DocKind, title: "", body: "" };

  const selected = docP ? docs.find((d) => d.id === docP) : null;

  return (
    <div data-clinical-docs>
      <PageHeader backHref={`/pacientes/${id}/prontuario`} backLabel="Voltar ao prontuário" title="Documentos clínicos" subtitle={patient.name} />

      {err === "perfil" ? <p className="mb-4 rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">Apenas o profissional emite ou assina documentos.</p> : null}
      {err === "anonimizado" ? <p className="anim-field mb-4 rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm text-muted" data-doc-anonymized>Titular anonimizado (LGPD): a ficha fica em leitura e não aceita a emissão de novos documentos.</p> : null}
      {err === "dados" ? <p className="mb-4 rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">Informe o título e o corpo do documento.</p> : null}
      {err === "consentimento" ? <p className="anim-field mb-4 rounded-lg border border-warn/30 bg-warn-50 px-3 py-2 text-sm text-warn" data-doc-consent-block>Envio bloqueado: o paciente não consentiu o compartilhamento de dados. Registre o consentimento no cadastro do paciente antes de enviar o documento. (Imprimir e emitir seguem liberados.)</p> : null}
      {okMsg ? <p className="anim-field mb-4 rounded-lg border border-success/30 bg-success-50 px-3 py-2 text-sm text-success" data-doc-ok>{okMsg}</p> : null}

      <div className="grid gap-5 lg:grid-cols-3">
        <div className="lg:col-span-2 space-y-5">
          {/* Emitir */}
          {canAuthor ? (
            <div className="card card-pad" data-doc-issue data-no-print>
              <h2 className="section-title mb-3">Emitir documento</h2>
              {templates.length > 0 ? (
                <div className="mb-3 flex flex-wrap items-center gap-2" data-doc-templates-picker>
                  <span className="text-xs text-faint">Usar modelo:</span>
                  {/* "Livre" volta ao documento em branco: sem isto, depois de
                      clicar um modelo (tpl= na URL) não havia como desmarcar e
                      emitir um documento livre sem navegar/limpar a URL na mão. */}
                  <Link href={`/pacientes/${id}/prontuario/documentos-clinicos`} aria-current={!picked || undefined} className={`rounded border px-2 py-0.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand ${!picked ? "border-brand bg-brand-50 text-brand" : "border-line text-muted hover:border-brand/40 hover:text-brand"}`} data-doc-template-free>Livre</Link>
                  {templates.map((t) => (
                    <Link key={t.id} href={`/pacientes/${id}/prontuario/documentos-clinicos?tpl=${t.id}`} className={`rounded border px-2 py-0.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand ${picked?.id === t.id ? "border-brand bg-brand-50 text-brand" : "border-line text-muted hover:border-brand/40 hover:text-brand"}`} data-doc-template-use={t.id}>{t.title}</Link>
                  ))}
                </div>
              ) : (
                <p className="mb-3 text-xs text-muted">Nenhum modelo cadastrado. A gestão cria modelos em Administração › Modelos de documentos. Você ainda pode emitir um documento livre.</p>
              )}
              <IssueDocumentForm
                key={prefill.templateId || "free"}
                patientId={id}
                templateId={prefill.templateId}
                kind={prefill.kind}
                title={prefill.title}
                body={prefill.body}
                kinds={KINDS.map((k) => ({ value: k, label: docKindLabel[k] }))}
              />
            </div>
          ) : (
            <p className="card card-pad text-sm text-muted">Somente o profissional emite documentos clínicos. Você pode consultar e imprimir os já emitidos.</p>
          )}

          {/* Documento selecionado (impressão) */}
          {selected ? (
            <div className="card card-pad" data-doc-view data-doc-status={selected.status}>
              <div className="flex items-center justify-between gap-2">
                <h2 className="section-title">{selected.title}</h2>
                <div className="flex items-center gap-2">
                  <span className={`badge ${docStatusBadge[selected.status] ?? "badge-muted"}`} data-doc-badge><span className="dot" /> {docStatusLabel[selected.status] ?? selected.status}</span>
                  <span data-no-print><PrintButton /></span>
                </div>
              </div>
              <p className="mt-1 text-xs text-faint">{docKindLabel[selected.kind]} · emitido por {selected.issuedByName ?? "—"} · {dtime(selected.createdAt)}</p>
              <div className="mt-3 whitespace-pre-wrap rounded-lg border border-line bg-surface-2 p-4 text-sm text-ink" data-doc-printable>{selected.body}</div>
              {selected.status === "signed" ? <p className="mt-2 text-xs text-success" data-doc-sigref>Assinado digitalmente · ref {selected.signatureRef} · {selected.signedAt ? dtime(selected.signedAt) : ""}</p> : null}
              {selected.status === "signature_failed" ? <p className="mt-2 text-xs text-danger">{selected.signatureError}</p> : null}
              {selected.sentAt ? <p className="mt-1 text-xs text-faint">Enviado em {dtime(selected.sentAt)}</p> : null}

              {canAuthor && selected.issuedBy === user.id ? (
                <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3" data-no-print>
                  {(selected.status === "issued" || selected.status === "signature_failed") ? (
                    <form action={requestDocSignature}><input type="hidden" name="id" value={selected.id} /><SubmitButton className="btn btn-sm btn-outline" pendingLabel="Enviando..." data-doc-sign-request>Assinar (Memed/ICP)</SubmitButton></form>
                  ) : null}
                  {selected.status === "signature_pending" ? (
                    <>
                      <form action={simulateDocSignature}><input type="hidden" name="id" value={selected.id} /><input type="hidden" name="outcome" value="signed" /><SubmitButton className="btn btn-sm btn-primary" pendingLabel="Confirmando..." data-doc-sign-confirm>Confirmar assinatura (simulado)</SubmitButton></form>
                      <span className="text-xs text-faint">Aguardando o provedor. A assinatura real chega por retorno do Memed/ICP quando as credenciais estiverem configuradas.</span>
                    </>
                  ) : null}
                  {selected.status !== "cancelled" ? (
                    <>
                      <form action={markDocSent}><input type="hidden" name="id" value={selected.id} /><SubmitButton className="btn btn-sm btn-ghost" pendingLabel="Registrando..." data-doc-send>Registrar envio</SubmitButton></form>
                      <CancelDocumentButton documentId={selected.id} title={selected.title} />
                    </>
                  ) : null}
                </div>
              ) : canAuthor ? (
                // Outro médico emitiu este documento: assinar, enviar e cancelar são
                // exclusivos de quem emitiu (as ações no servidor recusam com ?err=perfil).
                // Antes os botões apareciam para qualquer médico e só erravam ao clicar
                // (visibilidade divergia da regra do servidor, §32). Agora não são
                // renderizados; o médico vê por que, em vez de um controle que só falha.
                <p className="mt-3 border-t border-line pt-3 text-xs text-faint" data-no-print data-doc-not-author>
                  Assinatura, envio e cancelamento ficam com {selected.issuedByName ?? "o médico que emitiu"}, que emitiu este documento.
                </p>
              ) : null}
            </div>
          ) : null}
        </div>

        {/* Emitidos */}
        <div className="space-y-2" data-no-print>
          <h2 className="section-title">Documentos emitidos</h2>
          {docs.length === 0 ? (
            <p className="card card-pad text-sm text-muted">Nenhum documento emitido.</p>
          ) : (
            <ul className="stagger-cards space-y-2" data-doc-list>
              {docs.map((d) => (
                <li key={d.id}>
                  <Link href={`/pacientes/${id}/prontuario/documentos-clinicos?doc=${d.id}`} className={`card card-hover card-pad block ${selected?.id === d.id ? "border-brand" : ""}`} data-doc-item data-doc-item-status={d.status}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-medium text-ink">{d.title}</span>
                      <span className={`badge ${docStatusBadge[d.status] ?? "badge-muted"}`}>{docStatusLabel[d.status] ?? d.status}</span>
                    </div>
                    <p className="mt-0.5 text-xs text-faint">{docKindLabel[d.kind]} · {dtime(d.createdAt)}</p>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
