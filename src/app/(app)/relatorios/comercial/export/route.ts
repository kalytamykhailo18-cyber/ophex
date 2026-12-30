import { getCurrentUser } from "@/lib/auth";
import { csvCell } from "@/lib/csv";
import { hasCap } from "@/lib/rbac";
import { logAudit } from "@/lib/audit";
import { rangeToDates, rangeLabel, isRange } from "@/lib/reports";
import { conversionFunnel } from "@/lib/reports-server";
import { listPipelines, getDefaultPipeline } from "@/lib/pipelines-server";
import { listFieldDefs } from "@/lib/custom-fields-server";
import { stageKindLabel } from "@/lib/pipelines";

// CSV do funil comercial (spec 13.2/13.0): exportação permissionada e auditada,
// honrando o período, o vínculo de clínica e o funil selecionado. Restrito a
// crm.view. Espelha o relatório: etapas do funil configurável, não do enum fixo.
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return new Response("Não autenticado.", { status: 401 });
  if (!hasCap(user.capabilities, "crm.view")) {
    await logAudit(user, { action: "access.denied", targetType: "capability", targetLabel: "crm.view", detail: "Tentou exportar o relatório comercial sem permissão." });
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
  const tagFilter = tagP || null;
  const cfFields = cfP ? await listFieldDefs(user, { entity: "contact", activeOnly: true }) : [];
  const cfField = cfP ? cfFields.find((f) => f.key === cfP) ?? null : null;

  const { rows, total, won, lost, bySource, byCampaign, lostByReason, byCustomField } = await conversionFunnel(user, {
    pipelineId: selected.id,
    isDefault: !!selected.isDefault,
    start,
    clinicFilter,
    tagId: tagFilter,
    customFieldKey: cfField?.key ?? null,
  });

  const lines: string[] = [];
  lines.push(["Seção", "Item", "Valor"].map(csvCell).join(";"));
  lines.push(["Funil", selected.name, ""].map(csvCell).join(";"));
  lines.push(["Período", rangeLabel(range), ""].map(csvCell).join(";"));
  lines.push(["Resumo", "Contatos no período", total].map(csvCell).join(";"));
  lines.push(["Resumo", "Ganhos", won].map(csvCell).join(";"));
  lines.push(["Resumo", "Perdas", lost].map(csvCell).join(";"));
  rows.forEach((st) => lines.push(["Por etapa", `${st.label} (${stageKindLabel(st.kind)})`, st.count].map(csvCell).join(";")));
  lostByReason.forEach(([reason, n]) => lines.push(["Perdas por motivo", reason, n].map(csvCell).join(";")));
  if (cfField) byCustomField.forEach(([val, n]) => lines.push([`Contatos por ${cfField.label}`, val, n].map(csvCell).join(";")));
  bySource.forEach(([src, n]) => lines.push(["Leads por origem", src, n].map(csvCell).join(";")));
  byCampaign.forEach(([camp, n]) => lines.push(["Leads por campanha", camp, n].map(csvCell).join(";")));

  await logAudit(user, { action: "report.export", targetType: "report", targetLabel: "comercial-funil", detail: `Exportou o funil comercial "${selected.name}" (CSV, ${rangeLabel(range)})` });

  const csv = "﻿" + lines.join("\r\n");
  return new Response(csv, {
    status: 200,
    headers: { "Content-Type": "text/csv; charset=utf-8", "Cache-Control": "no-store", "Content-Disposition": 'attachment; filename="funil-comercial.csv"' },
  });
}
