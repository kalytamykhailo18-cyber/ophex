import { getCurrentUser } from "@/lib/auth";
import { hasCap } from "@/lib/rbac";
import { logAudit } from "@/lib/audit";
import { rangeToDates, rangeLabel, isRange } from "@/lib/reports";
import { conversionFunnel } from "@/lib/reports-server";
import { listPipelines, getDefaultPipeline } from "@/lib/pipelines-server";
import { listFieldDefs } from "@/lib/custom-fields-server";
import { stageKindLabel } from "@/lib/pipelines";
import { textPdf, type PdfLine } from "@/lib/pdf";

// §6.7 PDF do funil comercial (feito à mão, sem dependência): espelha o CSV e a
// página, honrando funil/período/clínica/etiqueta e a quebra por campo. Restrito a
// crm.view, auditado.
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return new Response("Não autenticado.", { status: 401 });
  if (!hasCap(user.capabilities, "crm.view")) {
    await logAudit(user, { action: "access.denied", targetType: "capability", targetLabel: "crm.view", detail: "Tentou exportar o funil comercial (PDF) sem permissão." });
    return new Response("Acesso negado.", { status: 403 });
  }

  const url = new URL(req.url);
  const rangeP = url.searchParams.get("range") ?? undefined;
  const clinicP = url.searchParams.get("clinic") ?? undefined;
  const pipelineP = url.searchParams.get("pipeline") ?? undefined;
  const tagP = url.searchParams.get("tag") ?? undefined;
  const cfP = url.searchParams.get("cf") ?? undefined;
  const range = isRange(rangeP) ? rangeP! : "30d";
  const { start } = rangeToDates(range);

  const clinicFilter = user.clinicId ? null : clinicP || null;
  const pipes = await listPipelines(user);
  const def = await getDefaultPipeline(user);
  const selected = (pipelineP && pipes.find((p) => p.id === pipelineP)) || def || pipes[0] || null;
  if (!selected) return new Response("Nenhum funil configurado.", { status: 404 });
  const cfFields = cfP ? await listFieldDefs(user, { entity: "contact", activeOnly: true }) : [];
  const cfField = cfP ? cfFields.find((f) => f.key === cfP) ?? null : null;

  const { rows, total, won, lost, bySource, lostByReason, byCustomField } = await conversionFunnel(user, {
    pipelineId: selected.id,
    isDefault: !!selected.isDefault,
    start,
    clinicFilter,
    tagId: tagP || null,
    customFieldKey: cfField?.key ?? null,
  });
  const pctOf = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 100) : 0);

  const lines: PdfLine[] = [];
  lines.push({ text: `Funil: ${selected.name}  ·  ${rangeLabel(range)}`, size: 11, gap: 2 });
  lines.push({ text: "Fuso de Brasília. Contatos criados no período, pela etapa atual.", size: 9, gap: 10 });

  lines.push({ text: "Resumo", size: 13, bold: true, gap: 4 });
  lines.push({ text: `Contatos no período: ${total}`, indent: 12 });
  lines.push({ text: `Ganhos: ${won}    Perdas: ${lost}    Conversão (ganho): ${pctOf(won, total)}%`, indent: 12, gap: 10 });

  lines.push({ text: "Por etapa", size: 13, bold: true, gap: 4 });
  for (const st of rows) lines.push({ text: `${st.label} (${stageKindLabel(st.kind)}): ${st.count}  (${pctOf(st.count, total)}%)`, indent: 12 });
  lines.push({ text: "", size: 4, gap: 8 });

  if (lostByReason.length) {
    lines.push({ text: "Perdas por motivo", size: 13, bold: true, gap: 4 });
    for (const [reason, n] of lostByReason) lines.push({ text: `${reason}: ${n}  (${pctOf(n, lost)}%)`, indent: 12 });
    lines.push({ text: "", size: 4, gap: 8 });
  }

  if (cfField) {
    lines.push({ text: `Contatos por ${cfField.label}`, size: 13, bold: true, gap: 4 });
    for (const [val, n] of byCustomField) lines.push({ text: `${val}: ${n}  (${pctOf(n, total)}%)`, indent: 12 });
    lines.push({ text: "", size: 4, gap: 8 });
  }

  lines.push({ text: "Leads por origem", size: 13, bold: true, gap: 4 });
  for (const [src, n] of bySource) lines.push({ text: `${src}: ${n}  (${pctOf(n, total)}%)`, indent: 12 });

  const pdf = textPdf("Funil de conversão", lines);

  await logAudit(user, { action: "report.export", targetType: "report", targetLabel: "comercial-funil", detail: `Exportou o funil comercial "${selected.name}" (PDF, ${rangeLabel(range)})` });

  return new Response(new Uint8Array(pdf), {
    status: 200,
    headers: { "Content-Type": "application/pdf", "Cache-Control": "no-store", "Content-Disposition": 'attachment; filename="funil-comercial.pdf"' },
  });
}
