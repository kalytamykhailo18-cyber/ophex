"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { parseCsv } from "@/lib/csv";
import { IMPORT_TYPES, importSpec, guessMapping, type ImportType } from "@/lib/import-spec";
import { runImport, type ImportResult } from "@/lib/actions/import";
import { useToast } from "@/components/ui/Toast";

const STEPS = ["Arquivo", "Mapear colunas", "Conferir", "Confirmar"];

// Para onde ir depois de importar, para o usuário conferir os dados recém-trazidos
// (fecha o laço importar -> verificar).
const VIEW_ROUTE: Record<ImportType, { href: string; label: string }> = {
  patients: { href: "/pacientes", label: "Ver pacientes" },
  services: { href: "/configuracoes/servicos", label: "Ver serviços" },
  professionals: { href: "/configuracoes/profissionais", label: "Ver profissionais" },
  appointments: { href: "/agenda", label: "Ver agenda" },
};

export default function ImportWizard() {
  const [step, setStep] = useState(1);
  const [type, setType] = useState<ImportType>("patients");
  const [fileName, setFileName] = useState("");
  const [headers, setHeaders] = useState<string[]>([]);
  const [rows, setRows] = useState<string[][]>([]);
  const [mapping, setMapping] = useState<Record<string, number>>({});
  const [parseError, setParseError] = useState<string | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [pending, startTransition] = useTransition();
  const fileRef = useRef<HTMLInputElement>(null);
  const toast = useToast();
  const shownResult = useRef<ImportResult | null>(null);

  const spec = importSpec(type)!;

  function reset(toType?: ImportType) {
    setStep(1);
    if (toType) setType(toType);
    setFileName(""); setHeaders([]); setRows([]); setMapping({}); setParseError(null); setResult(null);
    if (fileRef.current) fileRef.current.value = "";
    shownResult.current = null;
  }

  // Avisa por toast assim que o resultado chega (uma vez por importação).
  useEffect(() => {
    if (!result || shownResult.current === result) return;
    shownResult.current = result;
    if (!result.ok) {
      toast.error(result.error || "Não foi possível importar o arquivo.");
      return;
    }
    const added = result.imported ?? 0;
    const ignored = result.skipped?.length ?? 0;
    const failed = result.failed?.length ?? 0;
    const parts = [`${added} ${added === 1 ? "registro adicionado" : "registros adicionados"}`];
    if (ignored > 0) parts.push(`${ignored} ignorado${ignored === 1 ? "" : "s"}`);
    if (failed > 0) parts.push(`${failed} com erro`);
    const msg = `Importação concluída: ${parts.join(", ")}.`;
    if (failed > 0) toast.error(msg);
    else toast.success(msg);
  }, [result, toast]);

  async function onFile(file: File | undefined) {
    setParseError(null);
    if (!file) return;
    // Erro comum no onboarding: a clínica exporta do Excel/sistema atual como
    // .xlsx/.xls e tenta enviar direto. Uma dica específica (como gerar o CSV)
    // evita o "não consegui ler" genérico.
    if (/\.(xlsx|xls|xlsm|ods|numbers)$/i.test(file.name)) {
      setParseError("Este é um arquivo de planilha (Excel). Abra-o e use Arquivo > Salvar como / Exportar > CSV, depois envie o arquivo .csv.");
      return;
    }
    if (!/\.(csv|txt)$/i.test(file.name)) { setParseError("Envie um arquivo .csv."); return; }
    if (file.size > 10 * 1024 * 1024) { setParseError("Arquivo muito grande (máx. 10 MB)."); return; }
    try {
      const text = await file.text();
      const parsed = parseCsv(text);
      if (parsed.headers.length === 0) { setParseError("Não foi possível ler o cabeçalho do arquivo."); return; }
      if (parsed.rows.length === 0) { setParseError("O arquivo não tem linhas de dados."); return; }
      setFileName(file.name);
      setHeaders(parsed.headers);
      setRows(parsed.rows);
      setMapping(guessMapping(spec, parsed.headers));
    } catch {
      setParseError("Não foi possível ler o arquivo.");
    }
  }

  const requiredMissing = spec.fields.filter((f) => f.required && (mapping[f.key] == null || mapping[f.key] < 0));

  // Colunas relacionadas a mais de um campo: quase sempre engano (a mesma
  // coluna seria copiada para dois campos). Avisa sem bloquear.
  const duplicateCols = useMemo(() => {
    const byCol = new Map<number, string[]>();
    for (const f of spec.fields) {
      const idx = mapping[f.key];
      if (idx != null && idx >= 0) {
        const arr = byCol.get(idx) ?? [];
        arr.push(f.label);
        byCol.set(idx, arr);
      }
    }
    return [...byCol.entries()].filter(([, labels]) => labels.length > 1);
  }, [mapping, spec]);

  // Amostra por coluna: primeiro valor não vazio encontrado naquela coluna
  // (não só a 1ª linha, que às vezes vem em branco). Mostrada no mapeamento
  // para o usuário confirmar o conteúdo real de uma coluna de cabeçalho vago.
  const columnSample = useMemo(() => {
    const out: (string | null)[] = headers.map(() => null);
    for (let ci = 0; ci < headers.length; ci++) {
      for (const r of rows) {
        const v = (r[ci] ?? "").trim();
        if (v !== "") { out[ci] = v; break; }
      }
    }
    return out;
  }, [headers, rows]);

  // Prévia client-side: linhas sem os campos obrigatórios preenchidos são
  // sinalizadas (o servidor revalida de forma autoritativa ao confirmar).
  const preview = useMemo(() => {
    let valid = 0, invalid = 0;
    for (const r of rows) {
      const okRow = spec.fields.every((f) => {
        if (!f.required) return true;
        const idx = mapping[f.key];
        return idx != null && idx >= 0 && (r[idx] ?? "").trim() !== "";
      });
      if (okRow) valid++; else invalid++;
    }
    return { valid, invalid };
  }, [rows, mapping, spec]);

  function doImport() {
    if (pending) return;
    // Mostra o estado "Importando..." na hora do clique e impede reenvio duplo.
    setResult(null);
    shownResult.current = null;
    setStep(4);
    startTransition(async () => {
      try {
        const res = await runImport({ type, mapping, rows });
        setResult(res);
      } catch {
        // Falha inesperada (servidor/conexão): sem isto o passo 4 ficaria preso
        // no spinner "Importando..." para sempre, sem como voltar nem tentar de novo.
        setResult({ ok: false, error: "Não foi possível importar agora. Verifique a conexão e tente novamente." });
      }
    });
  }

  function errorCsvHref(): string {
    const r = result;
    if (!r) return "#";
    const lines = [["linha", "situacao", "motivo"]];
    for (const s of r.skipped ?? []) lines.push([String(s.line), "ignorada", s.reason]);
    for (const f of r.failed ?? []) lines.push([String(f.line), "erro", f.reason]);
    const csv = lines.map((c) => c.map((v) => `"${v.replace(/"/g, '""')}"`).join(",")).join("\n");
    return "data:text/csv;charset=utf-8," + encodeURIComponent("﻿" + csv);
  }

  return (
    <div>
      <ol className="mb-5 flex flex-wrap gap-2">
        {STEPS.map((s, i) => {
          const n = i + 1;
          const done = step > n;
          const cur = step === n;
          return (
            <li key={s} aria-current={cur ? "step" : undefined} className={`flex items-center gap-1.5 rounded-full px-3 py-1 text-[12px] transition-colors duration-200 ${cur ? "bg-brand text-white" : done ? "bg-brand-50 text-brand" : "bg-surface-2 text-faint"}`}>
              <span className="flex h-4 w-4 items-center justify-center rounded-full border border-current text-[10px]">{n}</span>
              {s}
            </li>
          );
        })}
      </ol>

      <div className="card card-pad">
        {/* ---- Step 1: file ---- */}
        {step === 1 ? (
          <div className="anim-field space-y-4">
            <div>
              <label className="label">O que você quer importar?</label>
              <select
                className="select"
                value={type}
                onChange={(e) => { const t = e.target.value as ImportType; setType(t); if (headers.length) setMapping(guessMapping(importSpec(t)!, headers)); }}
              >
                {IMPORT_TYPES.map((t) => <option key={t.type} value={t.type}>{t.label}</option>)}
              </select>
            </div>
            <div>
              <label className="label">Arquivo CSV</label>
              <input ref={fileRef} type="file" accept=".csv,text/csv" className="block w-full text-sm text-muted file:mr-3 file:rounded-lg file:border-0 file:bg-brand-50 file:px-3 file:py-2 file:text-sm file:text-brand" onChange={(e) => onFile(e.target.files?.[0])} />
              <p className="mt-1 text-[11px] text-faint">A primeira linha deve ser o cabeçalho com os nomes das colunas.</p>
            </div>
            {parseError ? <p className="anim-field rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">{parseError}</p> : null}
            {fileName && rows.length ? (
              <p className="rounded-lg bg-surface-2 px-3 py-2 text-sm text-ink">
                <span className="font-medium">{fileName}</span> · {rows.length} {rows.length === 1 ? "linha" : "linhas"} · {headers.length} colunas
              </p>
            ) : null}
            <div className="flex justify-end border-t border-line pt-4">
              <button disabled={!rows.length} onClick={() => setStep(2)} className="btn btn-primary">Continuar</button>
            </div>
          </div>
        ) : null}

        {/* ---- Step 2: mapping ---- */}
        {step === 2 ? (
          <div className="anim-field space-y-4">
            <h2 className="text-sm font-semibold text-ink">Relacione as colunas do arquivo</h2>
            <div className="grid gap-3">
              {spec.fields.map((f) => {
                const idx = mapping[f.key];
                const sample = idx != null && idx >= 0 ? columnSample[idx] : null;
                return (
                  <div key={f.key} className="grid grid-cols-[1fr_1.4fr] items-start gap-3">
                    <label className="pt-2 text-sm text-ink">
                      {f.label}{f.required ? <span className="text-danger"> *</span> : null}
                    </label>
                    <div>
                      <select
                        className="select"
                        value={mapping[f.key] ?? -1}
                        onChange={(e) => setMapping((m) => ({ ...m, [f.key]: Number(e.target.value) }))}
                      >
                        <option value={-1}>— não importar —</option>
                        {headers.map((h, i) => <option key={i} value={i}>{h || `Coluna ${i + 1}`}</option>)}
                      </select>
                      {idx != null && idx >= 0 ? (
                        <p className="anim-field mt-1 truncate text-[11px] text-faint" data-col-sample={f.key} title={sample ?? ""}>
                          {sample ? <>Ex.: <span className="text-muted">{sample}</span></> : "Coluna sem valores de exemplo."}
                        </p>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
            {requiredMissing.length ? (
              <p className="anim-field rounded-lg border border-warn/30 bg-warn-50 px-3 py-2 text-sm text-warn">
                Relacione os campos obrigatórios: {requiredMissing.map((f) => f.label).join(", ")}.
              </p>
            ) : null}
            {duplicateCols.length ? (
              <div className="anim-field rounded-lg border border-warn/30 bg-warn-50 px-3 py-2 text-sm text-warn" data-col-duplicate>
                A mesma coluna foi relacionada a mais de um campo — confira se não é engano:
                <ul className="mt-1 list-disc pl-5">
                  {duplicateCols.map(([ci, labels]) => (
                    <li key={ci}><span className="font-medium">{headers[ci] || `Coluna ${ci + 1}`}</span> → {labels.join(", ")}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            <div className="flex justify-between border-t border-line pt-4">
              <button onClick={() => setStep(1)} className="btn btn-outline">Voltar</button>
              <button disabled={requiredMissing.length > 0} onClick={() => setStep(3)} className="btn btn-primary">Continuar</button>
            </div>
          </div>
        ) : null}

        {/* ---- Step 3: review ---- */}
        {step === 3 ? (
          <div className="anim-field space-y-4">
            <h2 className="text-sm font-semibold text-ink">Confira antes de importar</h2>
            <div className="flex flex-wrap gap-3 text-sm">
              <span className="rounded-lg bg-surface-2 px-3 py-2">Total: <b>{rows.length}</b></span>
              <span className="rounded-lg border border-success/30 bg-success-50 px-3 py-2 text-success">Prontas: <b>{preview.valid}</b></span>
              {preview.invalid > 0 ? <span className="rounded-lg border border-warn/30 bg-warn-50 px-3 py-2 text-warn">Sem campo obrigatório: <b>{preview.invalid}</b></span> : null}
            </div>
            <div className="overflow-x-auto rounded-lg border border-line">
              <table className="w-full text-left text-[13px]">
                <thead className="bg-surface-2 text-faint">
                  <tr>{spec.fields.map((f) => <th key={f.key} className="px-3 py-2 font-medium">{f.label}</th>)}</tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {rows.slice(0, 8).map((r, ri) => (
                    <tr key={ri}>
                      {spec.fields.map((f) => {
                        const idx = mapping[f.key];
                        return <td key={f.key} className="px-3 py-1.5 text-ink">{idx != null && idx >= 0 ? (r[idx] ?? "") : <span className="text-faint">—</span>}</td>;
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {rows.length > 8 ? <p className="text-[11px] text-faint">Mostrando as 8 primeiras de {rows.length} linhas.</p> : null}
            <p className="text-[12px] text-muted">Linhas duplicadas (já existentes) são ignoradas automaticamente. Nada é gravado até você confirmar.</p>
            <div className="flex justify-between border-t border-line pt-4">
              <button onClick={() => setStep(2)} className="btn btn-outline">Voltar</button>
              <button onClick={doImport} disabled={pending} aria-busy={pending} data-pending={pending ? "true" : undefined} className="btn btn-primary">
                {pending ? (
                  <span className="inline-flex items-center gap-2">
                    <span aria-hidden className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white border-t-transparent" />
                    Importando...
                  </span>
                ) : (
                  <>Importar {rows.length} {rows.length === 1 ? "linha" : "linhas"}</>
                )}
              </button>
            </div>
          </div>
        ) : null}

        {/* ---- Step 4: confirm / result ---- */}
        {step === 4 ? (
          <div className="anim-field space-y-4">
            {pending || !result ? (
              <div className="flex items-center gap-3 py-8 text-sm text-muted">
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-brand border-t-transparent" />
                Importando... não feche esta página.
              </div>
            ) : !result.ok ? (
              <>
                <p className="anim-field rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">{result.error}</p>
                <button onClick={() => setStep(3)} className="btn btn-outline">Voltar</button>
              </>
            ) : (
              <>
                <h2 className="text-sm font-semibold text-ink">Importação concluída</h2>
                <div className="flex flex-wrap gap-3 text-sm">
                  <span className="rounded-lg border border-success/30 bg-success-50 px-3 py-2 text-success">Adicionados: <b>{result.imported}</b></span>
                  <span className="rounded-lg bg-surface-2 px-3 py-2">Ignorados (duplicados): <b>{result.skipped?.length ?? 0}</b></span>
                  {(result.failed?.length ?? 0) > 0 ? <span className="rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-danger">Com erro: <b>{result.failed!.length}</b></span> : null}
                </div>
                {((result.skipped?.length ?? 0) + (result.failed?.length ?? 0)) > 0 ? (
                  <details className="rounded-lg border border-line p-3 text-[13px]">
                    <summary className="link w-fit cursor-pointer text-[13px]">Ver linhas ignoradas e com erro</summary>
                    <ul className="mt-2 space-y-1 text-muted">
                      {[...(result.failed ?? []).map((x) => ({ ...x, k: "erro" })), ...(result.skipped ?? []).map((x) => ({ ...x, k: "ignorada" }))].slice(0, 50).map((x, i) => (
                        <li key={i}>Linha {x.line} — {x.k}: {x.reason}</li>
                      ))}
                      {((result.skipped?.length ?? 0) + (result.failed?.length ?? 0)) > 50 ? (
                        <li className="text-faint" data-import-rows-capped>Mostrando as 50 primeiras de {(result.skipped?.length ?? 0) + (result.failed?.length ?? 0)}. Baixe o CSV para a lista completa.</li>
                      ) : null}
                    </ul>
                    <a href={errorCsvHref()} download="importacao-erros.csv" className="link mt-3 inline-block">Baixar lista completa (CSV)</a>
                  </details>
                ) : null}
                <div className="flex flex-wrap gap-2 border-t border-line pt-4">
                  <button onClick={() => reset(type)} className="btn btn-primary">Importar outro arquivo</button>
                  {(result.imported ?? 0) > 0 ? (
                    <Link href={VIEW_ROUTE[type].href} className="btn btn-outline" data-import-view>{VIEW_ROUTE[type].label}</Link>
                  ) : null}
                </div>
              </>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
