import Link from "next/link";
import { redirect } from "next/navigation";
import { and, eq, gte, lte } from "drizzle-orm";
import { db } from "@/db";
import { encounters, procedures, procedureMaterials, examRequests, users as usersTable, clinics as clinicsTable } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { recordRecent } from "@/lib/reports-server";
import { rangeToDates, rangeLabel, isRange } from "@/lib/reports";
import { isClinicalRole } from "@/lib/referrals";
import PageHeader from "@/components/PageHeader";
import { IconArrowRight } from "@/components/icons";

export const metadata = { title: "Indicadores clínicos" };
const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 100) : 0);
const inRange = (d: Date | string | null, start: Date | null, end: Date) => {
  if (!d) return false;
  const t = new Date(d);
  return (!start || t >= start) && t <= end;
};
// Supressão de células de contagem pequena para quem não tem acesso clínico
// (spec 13.7): um valor baixo num recorte por profissional/procedimento poderia
// identificar um paciente. Gestão não-clínica vê "< 5"; papel clínico vê o exato.
const MIN_CELL = 5;

type SP = { range?: string; clinic?: string; prof?: string };

export default async function ClinicalReportPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireUser();
  await requireCap(user, "patients.view");
  const clinical = isClinicalRole(user.role); // médico / admin / dono
  // O balcão (secretária) tem patients.view mas nunca vê indicadores clínicos;
  // só papéis clínicos e de gestão (gerente) entram.
  if (!clinical && user.role !== "manager") redirect("/sem-permissao");
  await recordRecent(user, "clinico-indicadores");

  const { range: rangeP, clinic: clinicP, prof: profP } = await searchParams;
  const range = isRange(rangeP) ? rangeP! : "30d";
  const { start, end, partial } = rangeToDates(range);
  const isDoctor = user.role === "doctor";
  const clinicFilter = user.clinicId ? null : clinicP || null;
  // Médico só enxerga os próprios indicadores; os demais escolhem o profissional.
  const profFilter = isDoctor ? user.id : profP || null;

  // Máscara de célula pequena: papel clínico vê exato; gestão não-clínica vê "< 5".
  const cell = (n: number) => (clinical || n === 0 || n >= MIN_CELL ? String(n) : `< ${MIN_CELL}`);

  // --- Atendimentos (encounters): carrega todos no escopo para derivar período,
  // retrato de rascunhos e taxa de retorno de forma honesta.
  const encConds = [tenantFilter(user, encounters.companyId, encounters.clinicId)];
  if (clinicFilter) encConds.push(eq(encounters.clinicId, clinicFilter));
  if (profFilter) encConds.push(eq(encounters.doctorId, profFilter));
  const encRows = await db
    .select({ patientId: encounters.patientId, doctorId: encounters.doctorId, status: encounters.status, happenedAt: encounters.happenedAt, signedAt: encounters.signedAt, createdAt: encounters.createdAt })
    .from(encounters)
    .where(and(...encConds));

  const signedInPeriod = encRows.filter((e) => e.status === "signed" && inRange(e.signedAt, start, end));
  const pendingSignature = encRows.filter((e) => e.status === "draft").length;
  // Tempo para finalizar (assinar) a nota: assinatura menos criação.
  let finSum = 0, finN = 0;
  for (const e of signedInPeriod) {
    if (e.signedAt && e.createdAt) {
      const h = (new Date(e.signedAt).getTime() - new Date(e.createdAt).getTime()) / 3600000;
      if (h >= 0) { finSum += h; finN += 1; }
    }
  }
  const avgFinalizeH = finN > 0 ? finSum / finN : 0;
  // Taxa de retorno: atendimentos do período de pacientes que já tinham um
  // atendimento anterior (primeiro atendimento do paciente = captação, não retorno).
  const firstVisit = new Map<string, number>();
  for (const e of encRows) {
    const t = new Date(e.happenedAt).getTime();
    const cur = firstVisit.get(e.patientId);
    if (cur === undefined || t < cur) firstVisit.set(e.patientId, t);
  }
  const returns = signedInPeriod.filter((e) => (firstVisit.get(e.patientId) ?? 0) < new Date(e.happenedAt).getTime()).length;

  // --- Procedimentos no período.
  const procConds = [tenantFilter(user, procedures.companyId, procedures.clinicId), lte(procedures.performedAt, end)];
  if (start) procConds.push(gte(procedures.performedAt, start));
  if (clinicFilter) procConds.push(eq(procedures.clinicId, clinicFilter));
  if (profFilter) procConds.push(eq(procedures.performedBy, profFilter));
  const procRows = await db
    .select({ performedBy: procedures.performedBy, name: procedures.name })
    .from(procedures)
    .where(and(...procConds));
  const procByName = new Map<string, number>();
  for (const p of procRows) procByName.set(p.name, (procByName.get(p.name) ?? 0) + 1);
  const procNameRows = [...procByName.entries()].sort((a, b) => b[1] - a[1]);

  // --- Exames: solicitados (criados) e revisados no período; retrato de
  // resultados aguardando revisão.
  const examConds = [tenantFilter(user, examRequests.companyId, examRequests.clinicId)];
  if (clinicFilter) examConds.push(eq(examRequests.clinicId, clinicFilter));
  if (profFilter) examConds.push(eq(examRequests.doctorId, profFilter));
  const examRows = await db
    .select({ status: examRequests.status, createdAt: examRequests.createdAt, reviewedAt: examRequests.reviewedAt })
    .from(examRequests)
    .where(and(...examConds));
  const examRequested = examRows.filter((x) => inRange(x.createdAt, start, end)).length;
  const examReviewed = examRows.filter((x) => inRange(x.reviewedAt, start, end)).length;
  const examAwaitingReview = examRows.filter((x) => x.status === "result_received" && !x.reviewedAt).length;

  // --- Consumo de materiais no período (ligado à data do procedimento).
  const matConds = [tenantFilter(user, procedures.companyId, procedures.clinicId), lte(procedures.performedAt, end)];
  if (start) matConds.push(gte(procedures.performedAt, start));
  if (clinicFilter) matConds.push(eq(procedures.clinicId, clinicFilter));
  if (profFilter) matConds.push(eq(procedures.performedBy, profFilter));
  const matRows = await db
    .select({ name: procedureMaterials.name, quantity: procedureMaterials.quantity, shortfall: procedureMaterials.shortfall })
    .from(procedureMaterials)
    .innerJoin(procedures, eq(procedureMaterials.procedureId, procedures.id))
    .where(and(...matConds));
  const matByName = new Map<string, number>();
  let shortfalls = 0;
  for (const m of matRows) { matByName.set(m.name, (matByName.get(m.name) ?? 0) + m.quantity); if (m.shortfall) shortfalls += 1; }
  const matRowsAgg = [...matByName.entries()].sort((a, b) => b[1] - a[1]);

  // --- Por profissional (encounters assinados / procedimentos / exames revisados).
  const perProf = new Map<string, { enc: number; proc: number; exam: number }>();
  const bump = (id: string | null, k: "enc" | "proc" | "exam") => {
    if (!id) return;
    const v = perProf.get(id) ?? { enc: 0, proc: 0, exam: 0 };
    v[k] += 1; perProf.set(id, v);
  };
  for (const e of signedInPeriod) bump(e.doctorId, "enc");
  for (const p of procRows) bump(p.performedBy, "proc");

  const docs = await db.select({ id: usersTable.id, name: usersTable.name, role: usersTable.role }).from(usersTable).where(eq(usersTable.companyId, user.companyId));
  const docName = (id: string) => docs.find((d) => d.id === id)?.name ?? "Profissional";
  const professionals = docs.filter((d) => d.role === "doctor"); // filtro só por quem atende
  const profRows = [...perProf.entries()].map(([id, v]) => ({ id, name: docName(id), ...v })).sort((a, b) => b.enc + b.proc - (a.enc + a.proc));

  const clinicList = user.clinicId ? [] : await db.select({ id: clinicsTable.id, name: clinicsTable.name }).from(clinicsTable).where(eq(clinicsTable.companyId, user.companyId));

  const qs = (over: Partial<SP>) => {
    const p = new URLSearchParams();
    const merged = { range, clinic: clinicFilter ?? undefined, prof: profFilter ?? undefined, ...over };
    if (merged.range) p.set("range", merged.range);
    if (merged.clinic) p.set("clinic", merged.clinic);
    if (merged.prof) p.set("prof", merged.prof);
    const s = p.toString();
    return s ? `?${s}` : "";
  };

  return (
    <div>
      <PageHeader title="Indicadores clínicos" subtitle={isDoctor ? "Seus indicadores operacionais: contagens e taxas, nunca o conteúdo das notas." : "Indicadores operacionais da clínica: contagens e taxas, nunca o conteúdo das notas."}>
        <div className="flex items-center gap-2">
          {clinical && <a href={`/relatorios/clinico/export${qs({})}`} className="btn btn-sm btn-outline">Exportar CSV</a>}
          <Link href="/relatorios" className="btn btn-sm btn-ghost">Relatórios</Link>
        </div>
      </PageHeader>

      {/* Período + clínica + profissional */}
      <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
        <span className="opacity-50">Período:</span>
        {["7d", "30d", "90d", "mtd", "ytd", "all"].map((k) => (
          <Link key={k} href={`/relatorios/clinico${qs({ range: k })}`} className={`rounded px-2 py-0.5 ${range === k ? "bg-brand-50 text-brand" : "opacity-60 hover:opacity-100"}`}>{rangeLabel(k)}</Link>
        ))}
        {!user.clinicId && clinicList.length > 0 && (
          <>
            <span className="ml-2 opacity-50">Clínica:</span>
            <Link href={`/relatorios/clinico${qs({ clinic: undefined })}`} className={`rounded px-2 py-0.5 ${!clinicFilter ? "bg-brand-50 text-brand" : "opacity-60 hover:opacity-100"}`}>Todas</Link>
            {clinicList.map((c) => (
              <Link key={c.id} href={`/relatorios/clinico${qs({ clinic: c.id })}`} className={`rounded px-2 py-0.5 ${clinicFilter === c.id ? "bg-brand-50 text-brand" : "opacity-60 hover:opacity-100"}`}>{c.name}</Link>
            ))}
          </>
        )}
        {!isDoctor && professionals.length > 0 && (
          <>
            <span className="ml-2 opacity-50">Profissional:</span>
            <Link href={`/relatorios/clinico${qs({ prof: undefined })}`} className={`rounded px-2 py-0.5 ${!profFilter ? "bg-brand-50 text-brand" : "opacity-60 hover:opacity-100"}`}>Todos</Link>
            {professionals.map((p) => (
              <Link key={p.id} href={`/relatorios/clinico${qs({ prof: p.id })}`} className={`rounded px-2 py-0.5 ${profFilter === p.id ? "bg-brand-50 text-brand" : "opacity-60 hover:opacity-100"}`}>{p.name}</Link>
            ))}
          </>
        )}
      </div>

      <p className="mb-4 text-xs opacity-60">
        {rangeLabel(range)} · fuso de Brasília · só contagens e taxas; nenhum texto clínico aparece aqui.
        {!clinical && <span className="ml-1 rounded bg-zinc-100 px-1.5 py-0.5 text-zinc-700">células pequenas aparecem como &lt; {MIN_CELL} para proteger a identificação do paciente</span>}
        {partial && <span className="ml-1 rounded bg-amber-100 px-1.5 py-0.5 text-amber-800">período em curso (parcial)</span>}
      </p>

      {/* Destaques */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Atendimentos assinados" value={cell(signedInPeriod.length)} />
        <Stat label="Aguardando assinatura" value={cell(pendingSignature)} tone={pendingSignature > 0 ? "warn" : undefined} />
        <Stat label="Procedimentos" value={cell(procRows.length)} />
        <Stat label="Taxa de retorno" value={`${pct(returns, signedInPeriod.length)}%`} />
      </div>

      {/* Nota e exames */}
      <div className="mt-5 grid gap-4 lg:grid-cols-2">
        <div className="card p-5">
          <h2 className="text-sm font-medium">Finalização das notas</h2>
          <p className="mt-2 text-sm">Tempo médio para assinar a nota: <span className="font-semibold">{finN > 0 ? fmtDur(avgFinalizeH) : "—"}</span></p>
          <p className="mt-1 text-xs opacity-60">Da criação do atendimento até a assinatura, nos atendimentos assinados no período. {pendingSignature > 0 && <>Há {cell(pendingSignature)} aguardando assinatura agora.</>}</p>
        </div>
        <div className="card p-5">
          <h2 className="text-sm font-medium">Exames</h2>
          <ul className="mt-2 space-y-1 text-sm">
            <li className="flex items-center justify-between"><span>Solicitados no período</span><span className="tabular-nums font-semibold">{cell(examRequested)}</span></li>
            <li className="flex items-center justify-between"><span>Revisados no período</span><span className="tabular-nums font-semibold">{cell(examReviewed)}</span></li>
            <li className="flex items-center justify-between"><span>Resultado aguardando revisão</span><span className={`tabular-nums font-semibold ${examAwaitingReview > 0 ? "text-amber-700" : ""}`}>{cell(examAwaitingReview)}</span></li>
          </ul>
        </div>
      </div>

      {/* Procedimentos por tipo */}
      {procNameRows.length > 0 && (
        <div className="card mt-4 p-5">
          <h2 className="text-sm font-medium">Procedimentos por tipo</h2>
          <ul className="mt-2 space-y-1 text-sm">
            {procNameRows.map(([name, n]) => (
              <li key={name} className="flex items-center justify-between"><span>{name}</span><span className="tabular-nums opacity-70">{cell(n)}</span></li>
            ))}
          </ul>
        </div>
      )}

      {/* Consumo de materiais */}
      {matRowsAgg.length > 0 && (
        <div className="card mt-4 p-5">
          <h2 className="text-sm font-medium">Consumo de materiais</h2>
          <ul className="mt-2 space-y-1 text-sm">
            {matRowsAgg.map(([name, q]) => (
              <li key={name} className="flex items-center justify-between"><span>{name}</span><span className="tabular-nums opacity-70">{cell(q)}</span></li>
            ))}
          </ul>
          {shortfalls > 0 && <p className="mt-2 text-xs text-amber-700">{shortfalls} baixa(s) de material acima do disponível no estoque no período (divergência a revisar).</p>}
          <p className="mt-1 text-xs opacity-50">Consumo pelos materiais lançados em procedimentos com data no período.</p>
        </div>
      )}

      {/* Por profissional */}
      {!isDoctor && profRows.length > 0 && (
        <div className="card mt-4 p-5">
          <h2 className="text-sm font-medium">Por profissional</h2>
          <table className="mt-3 w-full text-sm">
            <thead>
              <tr className="text-left text-xs opacity-60">
                <th className="pb-1 font-medium">Profissional</th>
                <th className="pb-1 text-right font-medium">Atendimentos assinados</th>
                <th className="pb-1 text-right font-medium">Procedimentos</th>
              </tr>
            </thead>
            <tbody>
              {profRows.map((d) => (
                <tr key={d.id} className="border-t border-black/5">
                  <td className="py-1.5">{d.name}</td>
                  <td className="py-1.5 text-right tabular-nums">{cell(d.enc)}</td>
                  <td className="py-1.5 text-right tabular-nums">{cell(d.proc)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Notas de honestidade e privacidade */}
      <div className="card mt-4 border-dashed p-5 text-xs opacity-70">
        <p>Este relatório mostra apenas contagens e taxas. O conteúdo das notas, diagnósticos e resultados nunca aparece aqui, nem para quem tem acesso clínico.</p>
        <p className="mt-2">A exportação do detalhe clínico é um acesso à parte e auditado: fica disponível para papéis com acesso clínico (médico, administrador, dono), não para a gestão não-clínica.</p>
      </div>

      {clinical && (
        <Link href="/pacientes" className="mt-4 inline-flex items-center gap-1 text-sm text-brand hover:underline">Ver pacientes <IconArrowRight className="h-4 w-4" /></Link>
      )}
    </div>
  );
}

function fmtDur(hours: number): string {
  if (hours < 1) return `${Math.round(hours * 60)} min`;
  if (hours < 48) return `${hours.toFixed(1)} h`;
  return `${(hours / 24).toFixed(1)} dias`;
}

function Stat({ label, value, tone }: { label: string; value: number | string; tone?: "warn" }) {
  return (
    <div className="card p-4">
      <p className="text-xs opacity-60">{label}</p>
      <p className={`mt-1 text-xl font-semibold tabular-nums ${tone === "warn" ? "text-amber-700" : ""}`}>{value}</p>
    </div>
  );
}
