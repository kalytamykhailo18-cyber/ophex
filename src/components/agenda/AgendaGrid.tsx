import Link from "next/link";
import type { ApptStatus } from "@/db/schema";
import { apptStatusBadge, apptStatusLabel } from "@/lib/stages";
import { IconCalendar } from "@/components/icons";

// Grade de horários do dia (spec §375/§376): uma coluna por profissional, o
// tempo no eixo vertical em passos de 30 min. Consultas aparecem como blocos
// (clique abre o detalhe); horários livres são células clicáveis que abrem o
// formulário já com o profissional e a hora preenchidos. Read-only (sem
// arrastar — o reagendamento fica no detalhe/seletor de horários, confiável).

const STEP = 30;
const pad = (n: number) => String(n).padStart(2, "0");
const label = (min: number) => `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;
function parseHHMM(s: string): number | null {
  const m = /^(\d{2}):(\d{2})/.exec(s);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

type Appt = {
  id: string;
  startsAt: Date;
  endsAt: Date | null;
  status: ApptStatus;
  doctorId: string | null;
  patientName: string;
  serviceName: string | null;
};
type Doctor = { id: string; name: string; color: string | null };
type Slot = { iso: string; label: string };
type Cell = { type: "none" } | { type: "appt"; appts: Appt[] } | { type: "cont" } | { type: "free"; slot: Slot };

const hhmm = (d: Date) => d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

export default function AgendaGrid({
  date,
  view,
  filterQs,
  doctors,
  appts,
  slotsByDoctor,
}: {
  date: string;
  view: string;
  filterQs: string;
  doctors: Doctor[];
  appts: Appt[];
  slotsByDoctor: Record<string, Slot[]>;
}) {
  if (doctors.length === 0) {
    return (
      <div className="empty">
        <IconCalendar className="mb-2 h-6 w-6 text-faint" />
        <p className="text-sm font-medium text-ink">Nenhum profissional com agenda</p>
        <p className="mt-1 text-xs text-muted">Configure a disponibilidade de um profissional para ver a grade.</p>
      </div>
    );
  }

  // Janela de tempo a partir dos horários livres e das consultas do dia.
  const mins: number[] = [];
  for (const d of doctors) for (const s of slotsByDoctor[d.id] ?? []) { const m = parseHHMM(s.label); if (m != null) mins.push(m, m + STEP); }
  for (const a of appts) { const s = parseHHMM(hhmm(a.startsAt)); if (s != null) mins.push(s); const e = a.endsAt ? parseHHMM(hhmm(a.endsAt)) : null; if (e != null) mins.push(e); }
  const winStart = mins.length ? Math.floor(Math.min(...mins) / 60) * 60 : 8 * 60;
  const winEnd = mins.length ? Math.ceil(Math.max(...mins) / 60) * 60 : 19 * 60;
  const rows = Math.max(1, Math.round((winEnd - winStart) / STEP));
  const rowIdx = (min: number) => Math.round((min - winStart) / STEP);

  // Monta as células de cada profissional.
  const byDoctor = doctors.map((d) => {
    const cells: Cell[] = Array.from({ length: rows }, () => ({ type: "none" }));
    const doctorAppts = appts.filter((x) => x.doctorId === d.id);
    // 1ª passada: posiciona o INÍCIO de cada consulta. Duas consultas que caem na
    // mesma linha (granularidade de 30min; ex.: duas de 15min às 10:00 e 10:10, ou
    // uma sobreposição importada/fora do fluxo com trava) são EMPILHADAS, nunca
    // sobrescritas — antes a segunda apagava a primeira e o paciente sumia da grade
    // (silencioso e perigoso). O início sempre vence a continuação de outra consulta.
    for (const a of doctorAppts) {
      const sMin = parseHHMM(hhmm(a.startsAt));
      if (sMin == null) continue;
      const sRow = rowIdx(sMin);
      if (sRow < 0 || sRow >= rows) continue;
      const existing = cells[sRow];
      if (existing.type === "appt") existing.appts.push(a);
      else cells[sRow] = { type: "appt", appts: [a] };
    }
    // 2ª passada: pinta as linhas de continuação (duração > 1 passo), só sobre células
    // vazias — nunca cobre o início de outra consulta.
    for (const a of doctorAppts) {
      const sMin = parseHHMM(hhmm(a.startsAt));
      if (sMin == null) continue;
      const sRow = rowIdx(sMin);
      if (sRow < 0 || sRow >= rows) continue;
      const eMin = a.endsAt ? parseHHMM(hhmm(a.endsAt)) : sMin + STEP;
      const span = Math.max(1, Math.round(((eMin ?? sMin + STEP) - sMin) / STEP));
      for (let r = sRow + 1; r < sRow + span && r < rows; r++) if (cells[r].type === "none") cells[r] = { type: "cont" };
    }
    for (const s of slotsByDoctor[d.id] ?? []) {
      const m = parseHHMM(s.label);
      if (m == null) continue;
      const r = rowIdx(m);
      if (r >= 0 && r < rows && cells[r].type === "none") cells[r] = { type: "free", slot: s };
    }
    return cells;
  });

  const gridCols = `4.5rem repeat(${doctors.length}, minmax(10rem, 1fr))`;

  return (
    <div className="card overflow-x-auto p-0" data-agenda-grid>
      <div className="grid min-w-max" style={{ gridTemplateColumns: gridCols }}>
        {/* Header row */}
        <div className="sticky left-0 z-10 border-b border-line bg-surface px-2 py-2 text-[11px] font-semibold text-faint">Hora</div>
        {doctors.map((d) => (
          <div key={d.id} className="border-b border-l border-line bg-surface px-2 py-2 text-xs font-semibold text-ink">
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: d.color ?? "#22385D" }} aria-hidden />
              {d.name}
            </span>
          </div>
        ))}

        {/* Time rows */}
        {Array.from({ length: rows }, (_, r) => {
          const min = winStart + r * STEP;
          const onHour = min % 60 === 0;
          return (
            <div key={`t-${r}`} className={`sticky left-0 z-10 border-b border-line bg-surface px-2 py-1 text-right text-[11px] ${onHour ? "font-semibold text-ink" : "text-faint"}`}>
              {label(min)}
            </div>
          );
        }).map((timeCell, r) => (
          <GridRow key={`row-${r}`} timeCell={timeCell} r={r} doctors={doctors} byDoctor={byDoctor} date={date} view={view} filterQs={filterQs} />
        ))}
      </div>
    </div>
  );
}

// Uma linha de tempo: a célula de hora (já montada) + uma célula por profissional.
function GridRow({
  timeCell,
  r,
  doctors,
  byDoctor,
  date,
  view,
  filterQs,
}: {
  timeCell: React.ReactNode;
  r: number;
  doctors: Doctor[];
  byDoctor: Cell[][];
  date: string;
  view: string;
  filterQs: string;
}) {
  return (
    <>
      {timeCell}
      {doctors.map((d, c) => {
        const cell = byDoctor[c][r];
        if (cell.type === "appt") {
          const list = cell.appts;
          // Caso comum: uma consulta na linha — render idêntico ao anterior.
          if (list.length === 1) {
            const a = list[0];
            const closed = a.status === "done" || a.status === "canceled";
            return (
              <Link
                key={d.id}
                href={`/agenda/${a.id}`}
                className={`block border-b border-l border-line px-2 py-1 text-[11px] transition hover:bg-brand-50 focus-visible:bg-brand-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand ${closed ? "opacity-60" : ""}`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="font-semibold text-ink">{hhmm(a.startsAt)}</span>
                  <span className={`badge ${apptStatusBadge[a.status]} text-[9px]`}>{apptStatusLabel[a.status]}</span>
                </div>
                <div className="truncate font-medium text-ink" title={a.patientName}>{a.patientName}</div>
                {a.serviceName ? <div className="truncate text-faint" title={a.serviceName}>{a.serviceName}</div> : null}
              </Link>
            );
          }
          // Mais de uma consulta no mesmo horário: empilha, com aviso visível de
          // conflito. Cada uma continua clicável; nada some da grade.
          return (
            <div key={d.id} className="border-b border-l border-line bg-warn-50" data-agenda-conflict>
              <div className="flex items-center gap-1 px-2 pt-1 text-[9px] font-semibold uppercase tracking-wide text-warn">
                <span className="inline-block h-1.5 w-1.5 rounded-full bg-warn" aria-hidden />
                {list.length} consultas neste horário
              </div>
              {list.map((a) => {
                const closed = a.status === "done" || a.status === "canceled";
                return (
                  <Link
                    key={a.id}
                    href={`/agenda/${a.id}`}
                    className={`block border-t border-warn/20 px-2 py-1 text-[11px] transition first:border-t-0 hover:bg-brand-50 focus-visible:bg-brand-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand ${closed ? "opacity-60" : ""}`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-semibold text-ink">{hhmm(a.startsAt)}</span>
                      <span className={`badge ${apptStatusBadge[a.status]} text-[9px]`}>{apptStatusLabel[a.status]}</span>
                    </div>
                    <div className="truncate font-medium text-ink" title={a.patientName}>{a.patientName}</div>
                    {a.serviceName ? <div className="truncate text-faint" title={a.serviceName}>{a.serviceName}</div> : null}
                  </Link>
                );
              })}
            </div>
          );
        }
        if (cell.type === "cont") {
          return <div key={d.id} className="border-b border-l border-line bg-brand-50/40" />;
        }
        if (cell.type === "free") {
          return (
            <Link
              key={d.id}
              href={`/agenda?date=${date}&view=${view}${filterQs}&slot=${encodeURIComponent(cell.slot.iso)}&slotdoc=${d.id}`}
              className="group flex items-center border-b border-l border-line px-2 py-1 text-[11px] text-faint transition-colors hover:bg-success-50 hover:text-success focus-visible:bg-success-50 focus-visible:text-success focus-visible:outline-none"
              data-free-slot
            >
              <span className="opacity-0 transition group-hover:opacity-100 group-focus-visible:opacity-100">+ Agendar {cell.slot.label}</span>
            </Link>
          );
        }
        return <div key={d.id} className="border-b border-l border-line bg-surface-2/40" />;
      })}
    </>
  );
}
