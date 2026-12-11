import { getCurrentUser } from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { canManageLgpd } from "@/lib/lgpd";
import { assembleSubjectData } from "@/lib/lgpd-server";

// Exportação de dados do titular (spec 14.14): reúne tudo o que a clínica
// guarda sobre a pessoa num arquivo JSON. É uma ação sensível, restrita a
// dono/admin e auditada.
export async function GET(_req: Request, ctx: { params: Promise<{ patientId: string }> }) {
  const user = await getCurrentUser();
  if (!user) return new Response("Não autenticado.", { status: 401 });

  const { patientId } = await ctx.params;

  if (!canManageLgpd(user.role)) {
    await logAudit(user, { action: "access.denied", targetType: "capability", targetLabel: "lgpd.export", detail: "Tentou exportar dados de um titular sem permissão." });
    return new Response("Acesso negado.", { status: 403 });
  }

  const data = await assembleSubjectData(user, patientId);
  if (!data) return new Response("Contato não encontrado.", { status: 404 });

  await logAudit(user, {
    action: "lgpd.export",
    targetType: "patient",
    targetId: patientId,
    targetLabel: String(data.contact.nome ?? patientId),
    detail: `Exportou os dados do titular "${data.contact.nome ?? patientId}" (JSON).`,
  });

  const body = JSON.stringify(data, null, 2);
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="titular-${patientId}.json"`,
      "Cache-Control": "no-store",
    },
  });
}
