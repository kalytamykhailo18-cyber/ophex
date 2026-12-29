import { and, desc, eq, gte, ilike, like, lte, notLike, or, sql, type SQL } from "drizzle-orm";
import { csvCell } from "@/lib/csv";
import { likeContains } from "@/lib/sql-like";
import { getCurrentUser } from "@/lib/auth";
import { hasCap } from "@/lib/rbac";
import { logAudit } from "@/lib/audit";
import { db } from "@/db";
import { auditLogs } from "@/db/schema";
import { parseSaoPauloLocal } from "@/lib/tz";
import {
  AUDIT_CATEGORIES,
  AUDIT_PREFIXES,
  prefixesForCategory,
  isAiAction,
  actionLabel,
  auditCategory,
  type AuditCategory,
} from "@/lib/audit-review";

const CATEGORY_LABEL = new Map(AUDIT_CATEGORIES.map((c) => [c.key, c.label]));

// Exportação do trilho de auditoria (LGPD / revisão de conformidade): mesma
// filtragem da tela (categoria, período, texto, apenas IA), auditada e isolada
// por empresa. A própria exportação fica registrada. Teto defensivo de linhas
// com aviso de truncamento, para não carregar um histórico gigante de uma vez.
const MAX_ROWS = 20000;

const fmt = (d: Date): string =>
  d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });

export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return new Response("Não autenticado.", { status: 401 });
  if (!hasCap(user.capabilities, "settings.view")) {
    await logAudit(user, { action: "access.denied", targetType: "capability", targetLabel: "settings.view", detail: "Tentou exportar a auditoria sem permissão." });
    return new Response("Acesso negado.", { status: 403 });
  }

  const url = new URL(req.url);
  const cat = (url.searchParams.get("cat") ?? "").trim() as AuditCategory | "";
  const q = (url.searchParams.get("q") ?? "").trim();
  const from = url.searchParams.get("from") ?? "";
  const to = url.searchParams.get("to") ?? "";
  const aiOnly = url.searchParams.get("ai") === "1";

  // Mesma montagem de filtros da página (mantida em sincronia).
  const conds: SQL[] = [eq(auditLogs.companyId, user.companyId)];
  if (q.length >= 1) {
    const term = likeContains(q);
    const textMatch = or(ilike(auditLogs.detail, term), ilike(auditLogs.actorName, term), ilike(auditLogs.action, term));
    if (textMatch) conds.push(textMatch);
  }
  // Datas = dias do calendário de SP (paridade com a tela): parseSaoPauloLocal dá o
  // instante UTC real da parede SP; new Date no servidor (UTC) deslocava 3h.
  if (from) {
    const d = parseSaoPauloLocal(`${from}T00:00:00`);
    if (d) conds.push(gte(auditLogs.createdAt, d));
  }
  if (to) {
    const d = parseSaoPauloLocal(`${to}T23:59:59`);
    if (d) conds.push(lte(auditLogs.createdAt, d));
  }
  if (aiOnly) {
    const aiMatch = or(like(auditLogs.action, "ai.%"), like(auditLogs.action, "ai_agent.%"), like(auditLogs.actorName, "Agente:%"));
    if (aiMatch) conds.push(aiMatch);
  }
  if (cat) {
    if (cat === "outros") {
      for (const p of AUDIT_PREFIXES) conds.push(notLike(auditLogs.action, `${p}.%`));
    } else {
      const prefixes = prefixesForCategory(cat as AuditCategory);
      const catMatch = prefixes.length ? or(...prefixes.map((p) => like(auditLogs.action, `${p}.%`))) : sql`false`;
      if (catMatch) conds.push(catMatch);
    }
  }
  const where = and(...conds);

  const events = await db
    .select({ actorName: auditLogs.actorName, action: auditLogs.action, detail: auditLogs.detail, createdAt: auditLogs.createdAt })
    .from(auditLogs)
    .where(where)
    .orderBy(desc(auditLogs.createdAt))
    .limit(MAX_ROWS + 1);

  const truncated = events.length > MAX_ROWS;
  const rows = truncated ? events.slice(0, MAX_ROWS) : events;

  const header = ["Data/hora", "Ator", "Ação", "Categoria", "IA", "Detalhe"].map(csvCell).join(";");
  const lines: string[] = [header];
  if (truncated) {
    lines.push(["", "", "", "", "", `Exportação limitada aos ${MAX_ROWS} eventos mais recentes deste filtro. Estreite o período para exportar o restante.`].map(csvCell).join(";"));
  }
  for (const e of rows) {
    lines.push(
      [
        fmt(e.createdAt),
        e.actorName,
        actionLabel(e.action),
        CATEGORY_LABEL.get(auditCategory(e.action)) ?? "Outros",
        isAiAction(e.action, e.actorName) ? "Sim" : "",
        e.detail,
      ]
        .map(csvCell)
        .join(";"),
    );
  }

  await logAudit(user, {
    action: "audit.export",
    targetType: "audit",
    targetLabel: "auditoria",
    detail: `Exportou o trilho de auditoria (CSV, ${rows.length} evento(s)${cat ? `, categoria ${cat}` : ""}${aiOnly ? ", apenas IA" : ""}${from || to ? `, período ${from || "início"}–${to || "hoje"}` : ""})`,
  });

  const csv = "\ufeff" + lines.join("\r\n");
  return new Response(csv, {
    status: 200,
    headers: { "Content-Type": "text/csv; charset=utf-8", "Cache-Control": "no-store", "Content-Disposition": 'attachment; filename="auditoria.csv"' },
  });
}
