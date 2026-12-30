import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { patients, dentalEntries } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { addDentalEntry, removeDentalEntry } from "@/lib/actions/dental";
import {
  PERMANENT_UPPER_RIGHT, PERMANENT_UPPER_LEFT, PERMANENT_LOWER_LEFT, PERMANENT_LOWER_RIGHT,
  DECIDUOUS_UPPER, DECIDUOUS_LOWER, isValidTooth, conditionLabel, conditionTone, CONDITION_ORDER, type ToothCondition,
} from "@/lib/dental";
import PageHeader from "@/components/PageHeader";
import { SubmitButton } from "@/components/ui/SubmitButton";
import ConfirmSubmitButton from "@/components/ui/ConfirmSubmitButton";

export const metadata = { title: "Odontograma" };

const dtime = (d: Date) => d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });

export default async function OdontogramaPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tooth?: string; ok?: string; err?: string }>;
}) {
  const user = await requireUser();
  await requireCap(user, "patients.view");
  const canViewClinical = user.role === "doctor" || user.role === "admin" || user.role === "owner";
  if (!canViewClinical) redirect("/sem-permissao");
  const canAuthor = user.role === "doctor";
  const { id } = await params;
  const { tooth: toothP, err, ok } = await searchParams;

  const patRows = await db
    .select({ id: patients.id, name: patients.name, lgpdStatus: patients.lgpdStatus })
    .from(patients)
    .where(and(eq(patients.id, id), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  const patient = patRows[0];
  if (!patient) notFound();
  // Titular anonimizado (LGPD §12): prontuário preservado só para LEITURA — sem
  // novos lançamentos. Esconde o formulário e mostra o motivo (o server também
  // recusa, para POST direto). Evita o clique sem efeito (regra "todo caso visível").
  const isAnonymized = patient.lgpdStatus === "anonymized";

  // Acesso a dado clínico é auditado (§1 "abrir prontuário vai ao log" / §12
  // "acesso clínico na trilha"): o odontograma é a evolução por dente do paciente,
  // conteúdo clínico como qualquer outra sub-página do prontuário (atendimento,
  // exame, procedimento, documentos já auditam o open). Sem isto, navegar direto
  // para esta sub-página exibia o histórico odontológico sem registro de acesso —
  // o único furo na trilha entre as sub-páginas clínicas. Só depois de resolver um
  // paciente real e no escopo do tenant; os perfis não clínicos já foram barrados
  // acima (redirect /sem-permissao), então só quem pode ver o clínico chega aqui.
  await logAudit(user, {
    action: "dental.chart.open",
    targetType: "patient",
    targetId: patient.id,
    targetLabel: patient.name,
    detail: "Abriu o odontograma",
  });

  const entries = await db
    .select({ id: dentalEntries.id, tooth: dentalEntries.tooth, condition: dentalEntries.condition, surface: dentalEntries.surface, note: dentalEntries.note, performedByName: dentalEntries.performedByName, createdAt: dentalEntries.createdAt })
    .from(dentalEntries)
    .where(and(eq(dentalEntries.patientId, id), tenantFilter(user, dentalEntries.companyId, dentalEntries.clinicId)))
    .orderBy(desc(dentalEntries.createdAt));

  // Estado atual de cada dente = lançamento mais recente (entries já vem desc).
  const current = new Map<string, ToothCondition>();
  for (const e of entries) if (!current.has(e.tooth)) current.set(e.tooth, e.condition as ToothCondition);

  const selected = toothP && isValidTooth(toothP) ? toothP : null;
  const selectedHistory = selected ? entries.filter((e) => e.tooth === selected) : [];
  // "arcada" é o lançamento geral (higiene, observação da boca) que o backend e o
  // isValidTooth já aceitam; damos a ele um ponto de entrada clicável no mapa para
  // não ficar uma capacidade órfã (regra "sem páginas órfãs" §66).
  const selLabel = selected === "arcada" ? "Arcada (geral)" : `Dente ${selected}`;

  const errMsg = err === "perfil" ? "Apenas o profissional registra no odontograma." : err === "dente" ? "Dente inválido." : err === "condicao" ? "Escolha uma condição." : err === "anonimizado" ? "Titular anonimizado (LGPD): o odontograma fica em leitura e não aceita novos lançamentos." : null;

  const base = `/pacientes/${id}/prontuario/odontograma`;
  const Tooth = ({ code }: { code: string }) => {
    const cond = current.get(code);
    const tone = cond ? conditionTone[cond] : "bg-surface-2 text-faint border-line";
    const isSel = selected === code;
    return (
      <Link
        href={`${base}?tooth=${code}`}
        data-tooth={code}
        data-tooth-condition={cond ?? ""}
        aria-label={`Dente ${code}, ${cond ? conditionLabel[cond] : "sem registro"}`}
        aria-current={isSel || undefined}
        className={`flex h-10 w-9 cursor-pointer flex-col items-center justify-center rounded border text-xs font-medium shadow-[0_1px_1px_rgba(16,24,40,0.05)] transition-all duration-150 ease-out hover:-translate-y-0.5 hover:border-brand hover:shadow-[var(--shadow-card)] active:translate-y-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${tone} ${isSel ? "-translate-y-0.5 ring-2 ring-brand ring-offset-1" : ""}`}
        title={cond ? conditionLabel[cond] : "Sem registro"}
      >
        {code}
      </Link>
    );
  };
  const Row = ({ teeth, label }: { teeth: string[]; label: string }) => (
    <div className="flex items-center gap-3">
      <span className="w-28 shrink-0 text-xs text-faint">{label}</span>
      <div className="flex flex-wrap gap-1">{teeth.map((t) => <Tooth key={t} code={t} />)}</div>
    </div>
  );

  return (
    <div data-odontograma className="stagger">
      <PageHeader backHref={`/pacientes/${id}/prontuario`} backLabel="Voltar ao prontuário" title="Odontograma" subtitle={patient.name} />

      {errMsg ? <p className="anim-field mb-4 rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">{errMsg}</p> : null}
      {ok === "1" ? <p className="anim-field mb-4 rounded-lg border border-success/30 bg-success-50 px-3 py-2 text-sm text-success" data-dental-ok>Lançamento registrado.</p> : null}

      {/* Legenda */}
      <div className="card card-pad mb-4">
        <h2 className="section-title mb-2">Legenda</h2>
        <div className="flex flex-wrap gap-2 text-xs">
          {CONDITION_ORDER.map((c) => (
            <span key={c} className={`rounded border px-2 py-0.5 ${conditionTone[c]}`}>{conditionLabel[c]}</span>
          ))}
        </div>
      </div>

      {/* Mapa dos dentes (FDI) */}
      <div className="card card-pad mb-4" data-tooth-map>
        <h2 className="section-title mb-3">Mapa dentário</h2>
        <div className="space-y-2">
          <Row teeth={PERMANENT_UPPER_RIGHT.concat(PERMANENT_UPPER_LEFT)} label="Superior (perm.)" />
          <Row teeth={PERMANENT_LOWER_RIGHT.concat(PERMANENT_LOWER_LEFT)} label="Inferior (perm.)" />
          <div className="mt-2 border-t border-line pt-2" />
          <Row teeth={DECIDUOUS_UPPER} label="Superior (decíduos)" />
          <Row teeth={DECIDUOUS_LOWER} label="Inferior (decíduos)" />
        </div>
        <div className="mt-3 flex items-center gap-3 border-t border-line pt-3">
          <span className="w-28 shrink-0 text-xs text-faint">Geral</span>
          <Link
            href={`${base}?tooth=arcada`}
            data-tooth="arcada"
            aria-label={`Arcada, lançamento geral${current.get("arcada") ? `, ${conditionLabel[current.get("arcada")!]}` : ", sem registro"}`}
            aria-current={selected === "arcada" || undefined}
            className={`inline-flex cursor-pointer items-center rounded border px-3 py-1.5 text-xs font-medium shadow-[0_1px_1px_rgba(16,24,40,0.05)] transition-all duration-150 ease-out hover:-translate-y-0.5 hover:border-brand hover:shadow-[var(--shadow-card)] active:translate-y-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${selected === "arcada" ? "-translate-y-0.5 border-brand bg-brand-50 text-brand ring-2 ring-brand ring-offset-1" : "bg-surface-2 text-muted border-line"}`}
            title="Lançamento geral da arcada (sem dente específico): higiene, observação da boca"
          >
            Arcada / geral
          </Link>
        </div>
        <p className="mt-3 text-xs text-faint">Clique num dente — ou em Arcada / geral — para ver a evolução e registrar.</p>
      </div>

      {/* Dente selecionado: evolução + registro */}
      {selected ? (
        <div className="anim-field card card-pad" data-tooth-detail data-selected-tooth={selected}>
          <h2 className="section-title mb-1">{selLabel}</h2>
          <p className="mb-3 text-xs text-faint">Estado atual: <span className="text-ink" data-tooth-current>{current.get(selected) ? conditionLabel[current.get(selected)!] : "sem registro"}</span></p>

          {isAnonymized ? (
            <p className="mb-4 rounded-lg border border-line bg-surface-2 px-3 py-2 text-xs text-muted" data-dental-anonymized>
              Titular anonimizado (LGPD): o odontograma fica preservado para retenção legal, em leitura. Não há novos lançamentos.
            </p>
          ) : canAuthor ? (
            <form action={addDentalEntry} className="mb-4 grid gap-2 border-b border-line pb-4 sm:grid-cols-4" data-dental-form>
              <input type="hidden" name="patientId" value={id} />
              <input type="hidden" name="tooth" value={selected} />
              <label className="block text-xs">Condição
                <select name="condition" required className="select select-sm w-full" data-dental-condition defaultValue="">
                  <option value="" disabled>Escolha</option>
                  {CONDITION_ORDER.map((c) => <option key={c} value={c}>{conditionLabel[c]}</option>)}
                </select>
              </label>
              <label className="block text-xs">Faces
                <input name="surface" maxLength={12} placeholder="O M D V L" className="input input-sm w-full" data-dental-surface />
              </label>
              <label className="block text-xs sm:col-span-2">Nota
                <input name="note" maxLength={500} placeholder="Observação do lançamento" className="input input-sm w-full" data-dental-note />
              </label>
              <div className="sm:col-span-4">
                <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Registrando..." data-dental-save>{selected === "arcada" ? "Registrar na arcada" : `Registrar no dente ${selected}`}</SubmitButton>
              </div>
            </form>
          ) : (
            <p className="mb-4 text-xs text-muted">Somente o profissional registra no odontograma.</p>
          )}

          <h3 className="mb-2 text-xs font-medium text-faint">Evolução</h3>
          {selectedHistory.length === 0 ? (
            <p className="text-sm text-muted">Nenhum registro para este dente.</p>
          ) : (
            <ul className="stagger-cards space-y-2" data-tooth-history>
              {selectedHistory.map((e) => (
                <li key={e.id} className="rounded-lg border border-line p-3 text-sm" data-tooth-history-item>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-ink">{conditionLabel[e.condition as ToothCondition]}{e.surface ? ` · ${e.surface}` : ""}</span>
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-faint">{dtime(e.createdAt)}</span>
                      {canAuthor ? (
                        <ConfirmSubmitButton
                          action={removeDentalEntry}
                          fields={{ patientId: id, entryId: e.id }}
                          triggerLabel="Remover"
                          triggerTitle="Remover este lançamento"
                          triggerProps={{ "data-dental-remove": e.id }}
                          title="Remover lançamento do odontograma?"
                          description={`Isto apaga o registro de "${conditionLabel[e.condition as ToothCondition]}" no dente ${e.tooth}. Para registrar uma evolução (ex.: tratamento concluído), adicione um novo lançamento em vez de remover.`}
                          confirmLabel="Remover"
                          successMessage="Lançamento removido."
                        />
                      ) : null}
                    </div>
                  </div>
                  {e.note ? <p className="mt-1 text-muted">{e.note}</p> : null}
                  <p className="mt-1 text-xs text-faint">{e.performedByName ?? "—"}</p>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <div className="card card-pad text-sm text-muted">Selecione um dente no mapa para ver a evolução e registrar.</div>
      )}
    </div>
  );
}
