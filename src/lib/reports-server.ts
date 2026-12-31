// Helper de servidor (NÃO é "use server"): carrega/garante as preferências de
// relatórios do usuário e registra o "visto recentemente". Chamado pelas páginas.
import { and, asc, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import { reportPreferences, patients, waConversations, waMessages, payments, patientTags } from "@/db/schema";
import { MAX_RECENT, reportByKey } from "@/lib/reports";
import { tenantFilter } from "@/lib/guard";
import { listStages } from "@/lib/pipelines-server";
import type { StageKind } from "@/lib/pipelines";
import type { ReportPreferences } from "@/db/schema";
import type { CurrentUser } from "@/lib/auth";

export async function ensureReportPrefs(user: CurrentUser): Promise<ReportPreferences> {
  const [row] = await db.select().from(reportPreferences).where(eq(reportPreferences.userId, user.id)).limit(1);
  if (row) return row;
  const [created] = await db
    .insert(reportPreferences)
    .values({ userId: user.id, companyId: user.companyId, pinned: [], recent: [], defaultRange: "30d" })
    .onConflictDoNothing()
    .returning();
  if (created) return created;
  // Corrida: alguém inseriu entre o select e o insert — relê.
  const [again] = await db.select().from(reportPreferences).where(eq(reportPreferences.userId, user.id)).limit(1);
  return again;
}

// Marca um relatório como visto recentemente (topo da lista, sem repetir, capado).
// Só registra chaves conhecidas e já disponíveis.
export async function recordRecent(user: CurrentUser, key: string): Promise<void> {
  const def = reportByKey(key);
  if (!def || !def.available) return;
  const prefs = await ensureReportPrefs(user);
  const next = [key, ...(prefs.recent ?? []).filter((k) => k !== key)].slice(0, MAX_RECENT);
  await db.update(reportPreferences).set({ recent: next, updatedAt: new Date() }).where(eq(reportPreferences.userId, user.id));
}

// §13.2/6.1 Funil de conversão a partir do funil configurável (§14.4), não do enum
// fixo: conta cada contato (não arquivado) do funil, criado no período, pela etapa
// atual. won/lost saem do tipo da etapa (ganho/perda), para a conversão refletir o
// funil que a própria clínica montou. Reaproveitado pela página e pela exportação.
export type FunnelRow = { key: string; label: string; color: string; kind: StageKind; count: number };
export type ConversionResult = {
  rows: FunnelRow[];
  total: number;
  won: number;
  lost: number;
  bySource: [string, number][];
  // Leads por campanha (spec 2 "campaign"): só contatos com campanha informada
  // (utm_campaign capturado nos links públicos). Vazio quando nenhum tem campanha —
  // a página esconde a seção nesse caso.
  byCampaign: [string, number][];
  // §6.2 perdas por motivo: contatos em etapas de perda, agrupados pelo motivo
  // informado (ou "Sem motivo informado").
  lostByReason: [string, number][];
  // §6.7 quebra por um campo personalizado do contato (quando escolhido): contagem
  // de contatos por valor do campo (ou "Sem valor").
  byCustomField: [string, number][];
};

const NO_REASON = "Sem motivo informado";

export async function conversionFunnel(
  user: CurrentUser,
  opts: { pipelineId: string; isDefault: boolean; start: Date | null; clinicFilter: string | null; tagId?: string | null; customFieldKey?: string | null },
): Promise<ConversionResult> {
  // Contatos do funil: os do pipelineId e, no padrão, também os sem funil (null).
  const pipeCond = opts.isDefault
    ? sql`(${patients.pipelineId} = ${opts.pipelineId} OR ${patients.pipelineId} IS NULL)`
    : eq(patients.pipelineId, opts.pipelineId);
  // Exclui contato anonimizado (LGPD) do funil de conversão, como o board (funil) e
  // a avaliação de público (segments-server) já fazem: um titular apagado não é lead
  // ativo e não deve entrar na analítica de conversão de CRM. Relatórios financeiros
  // (receita recorrente) seguem contando os registros retidos por retenção legal.
  const conds = [tenantFilter(user, patients.companyId, patients.clinicId), isNull(patients.archivedAt), eq(patients.lgpdStatus, "active"), pipeCond];
  if (opts.clinicFilter) conds.push(eq(patients.clinicId, opts.clinicFilter));
  if (opts.start) conds.push(gte(patients.createdAt, opts.start));
  // Filtro por etiqueta (§6.6): só contatos com a etiqueta escolhida (no escopo da empresa).
  if (opts.tagId) {
    conds.push(
      inArray(
        patients.id,
        db.select({ id: patientTags.patientId }).from(patientTags).where(and(eq(patientTags.companyId, user.companyId), eq(patientTags.tagId, opts.tagId))),
      ),
    );
  }
  const data = await db
    .select({ stage: patients.stage, source: patients.source, campaign: patients.sourceCampaign, lossReason: patients.lossReason, customValues: patients.customValues })
    .from(patients)
    .where(and(...conds));

  const stages = await listStages(user, opts.pipelineId, { activeOnly: true });
  const lostKeys = new Set(stages.filter((s) => s.kind === "lost").map((s) => s.key));
  const countByKey = new Map<string, number>();
  const bySource = new Map<string, number>();
  const byCampaign = new Map<string, number>();
  const byReason = new Map<string, number>();
  const byField = new Map<string, number>();
  const cfKey = opts.customFieldKey || null;
  for (const r of data) {
    countByKey.set(r.stage, (countByKey.get(r.stage) ?? 0) + 1);
    const src = (r.source && r.source.trim()) || "Sem origem";
    bySource.set(src, (bySource.get(src) ?? 0) + 1);
    const camp = r.campaign && r.campaign.trim();
    if (camp) byCampaign.set(camp, (byCampaign.get(camp) ?? 0) + 1);
    if (lostKeys.has(r.stage)) {
      const reason = (r.lossReason && r.lossReason.trim()) || NO_REASON;
      byReason.set(reason, (byReason.get(reason) ?? 0) + 1);
    }
    if (cfKey) {
      const raw = r.customValues?.[cfKey];
      const val = (raw && String(raw).trim()) || "Sem valor";
      byField.set(val, (byField.get(val) ?? 0) + 1);
    }
  }
  const rows: FunnelRow[] = stages.map((s) => ({
    key: s.key,
    label: s.label,
    color: s.color,
    kind: s.kind as StageKind,
    count: countByKey.get(s.key) ?? 0,
  }));
  const won = rows.filter((r) => r.kind === "won").reduce((a, b) => a + b.count, 0);
  const lost = rows.filter((r) => r.kind === "lost").reduce((a, b) => a + b.count, 0);
  return {
    rows,
    total: data.length,
    won,
    lost,
    bySource: [...bySource.entries()].sort((a, b) => b[1] - a[1]),
    byCampaign: [...byCampaign.entries()].sort((a, b) => b[1] - a[1]),
    lostByReason: [...byReason.entries()].sort((a, b) => b[1] - a[1]),
    byCustomField: [...byField.entries()].sort((a, b) => b[1] - a[1]),
  };
}

// §6.3 Tempo de resposta por atendente. Honesto: só conta quando há atribuição
// humana real — uma saída enviada pela caixa de entrada (senderUserId) que fecha
// uma espera iniciada por uma entrada do contato. Saídas de IA/automação fecham a
// espera mas não contam para ninguém (não houve atendente). A amostra é atribuída
// à resposta cujo envio caiu no período.
export type ResponseStat = { userId: string; replies: number; avgSeconds: number };
export async function responseTimesByUser(
  user: CurrentUser,
  opts: { start: Date | null; end: Date; clinicFilter: string | null },
): Promise<Map<string, ResponseStat>> {
  // Uma única varredura ordenada por (conversa, tempo), em vez de uma consulta por
  // conversa (N+1): com muitas conversas, o laço antigo disparava milhares de
  // round-trips e podia estourar o tempo do relatório. O JOIN com waConversations
  // aplica o escopo de inquilino/clínica; limitamos a mensagens até o fim do período
  // (nada depois dele conta) sem perder a espera iniciada antes do início. O
  // agrupamento por conversa é feito ao detectar a troca do conversationId na ordem.
  const convConds = [tenantFilter(user, waConversations.companyId, waConversations.clinicId)];
  if (opts.clinicFilter) convConds.push(eq(waConversations.clinicId, opts.clinicFilter));
  const msgs = await db
    .select({ conversationId: waMessages.conversationId, direction: waMessages.direction, senderUserId: waMessages.senderUserId, createdAt: waMessages.createdAt })
    .from(waMessages)
    .innerJoin(waConversations, eq(waMessages.conversationId, waConversations.id))
    .where(and(...convConds, lte(waMessages.createdAt, opts.end)))
    .orderBy(asc(waMessages.conversationId), asc(waMessages.createdAt));

  const agg = new Map<string, { replies: number; sumSeconds: number }>();
  let currentConv: string | null = null;
  let waitStart: Date | null = null;
  for (const m of msgs) {
    if (m.conversationId !== currentConv) {
      currentConv = m.conversationId;
      waitStart = null; // nova conversa: zera a espera
    }
    if (m.direction === "in") {
      if (waitStart === null) waitStart = m.createdAt;
    } else {
      if (waitStart !== null) {
        const inPeriod = !opts.start || m.createdAt >= opts.start; // createdAt <= end já garantido pelo filtro
        if (m.senderUserId && inPeriod) {
          const sec = Math.max(0, Math.round((m.createdAt.getTime() - waitStart.getTime()) / 1000));
          const a = agg.get(m.senderUserId) ?? { replies: 0, sumSeconds: 0 };
          a.replies += 1;
          a.sumSeconds += sec;
          agg.set(m.senderUserId, a);
        }
        waitStart = null; // qualquer saída fecha a espera
      }
    }
  }
  const out = new Map<string, ResponseStat>();
  for (const [userId, a] of agg) out.set(userId, { userId, replies: a.replies, avgSeconds: a.replies ? Math.round(a.sumSeconds / a.replies) : 0 });
  return out;
}

// Formata segundos como tempo de resposta curto (ex.: "18 min", "2 h", "45 s").
export function formatResponseTime(sec: number): string {
  if (sec < 60) return `${sec} s`;
  if (sec < 3600) return `${Math.round(sec / 60)} min`;
  if (sec < 86400) return `${Math.round((sec / 3600) * 10) / 10} h`;
  return `${Math.round((sec / 86400) * 10) / 10} d`;
}

// §6.5 Receita recorrente (MRR) a partir de dados reais. A clínica cobra por
// atendimento (não há assinatura/pacote do paciente ainda), então não existe MRR
// contratado. Esta visão é honesta: receita RECEBIDA mês a mês (regime de caixa,
// líquida de estorno, pelo mês do pagamento), um MRR estimado como média dos
// últimos meses fechados (run-rate) e o sinal real de recorrência — pacientes que
// pagaram em mais de um mês.
export type MrrMonth = { ym: string; label: string; netCents: number };
export type RecurringRevenueResult = {
  months: MrrMonth[]; // cronológico, mais antigo → atual (último é o mês em curso, parcial)
  mrrRunRate: number; // média líquida dos até 3 últimos meses FECHADOS (centavos)
  completeMonthsUsed: number;
  totalReceived: number; // soma líquida na janela
  payingPatients: number; // pacientes com recebimento líquido positivo na janela
  recurringPatients: number; // pacientes que pagaram em 2+ meses distintos
};

const SP_TZ = "America/Sao_Paulo";
const MONTH_LABELS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
// Ano-mês (YYYY-MM) de uma data no fuso de Brasília, sem depender do fuso do servidor.
function ymInSaoPaulo(d: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: SP_TZ, year: "numeric", month: "2-digit" }).formatToParts(d);
  const y = parts.find((p) => p.type === "year")!.value;
  const m = parts.find((p) => p.type === "month")!.value;
  return `${y}-${m}`;
}
function ymLabel(ym: string): string {
  const [y, m] = ym.split("-");
  return `${MONTH_LABELS[Number(m) - 1]}/${y.slice(2)}`;
}

export async function recurringRevenue(
  user: CurrentUser,
  opts: { clinicFilter: string | null; monthsBack?: number; now?: Date },
): Promise<RecurringRevenueResult> {
  const monthsBack = opts.monthsBack ?? 12;
  const now = opts.now ?? new Date();
  const currentYm = ymInSaoPaulo(now);

  // Sequência de ym da janela, do mais antigo ao atual.
  const order: string[] = [];
  {
    const [cy, cm] = currentYm.split("-").map(Number);
    for (let i = monthsBack - 1; i >= 0; i--) {
      const d = new Date(Date.UTC(cy, cm - 1 - i, 1));
      order.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
    }
  }
  const windowStartYm = order[0];

  const conds = [tenantFilter(user, payments.companyId, payments.clinicId)];
  if (opts.clinicFilter) conds.push(eq(payments.clinicId, opts.clinicFilter));
  const rows = await db
    .select({ paid: payments.amountPaidCents, refunded: payments.amountRefundedCents, paidAt: payments.paidAt, patientId: payments.patientId })
    .from(payments)
    .where(and(...conds));

  const netByYm = new Map<string, number>();
  for (const ym of order) netByYm.set(ym, 0);
  // paciente → conjunto de ym com líquido positivo.
  const patientMonths = new Map<string, Set<string>>();
  for (const r of rows) {
    if (!r.paidAt) continue;
    const ym = ymInSaoPaulo(r.paidAt);
    if (ym < windowStartYm || ym > currentYm) continue;
    const net = (r.paid ?? 0) - (r.refunded ?? 0);
    if (net === 0) continue;
    netByYm.set(ym, (netByYm.get(ym) ?? 0) + net);
    if (net > 0 && r.patientId) {
      let s = patientMonths.get(r.patientId);
      if (!s) { s = new Set(); patientMonths.set(r.patientId, s); }
      s.add(ym);
    }
  }

  const months: MrrMonth[] = order.map((ym) => ({ ym, label: ymLabel(ym), netCents: netByYm.get(ym) ?? 0 }));
  // Meses fechados = todos menos o atual. Run-rate = média dos até 3 últimos fechados.
  const closed = months.filter((m) => m.ym !== currentYm);
  const lastClosed = closed.slice(-3);
  const mrrRunRate = lastClosed.length ? Math.round(lastClosed.reduce((a, b) => a + b.netCents, 0) / lastClosed.length) : 0;

  let payingPatients = 0;
  let recurringPatients = 0;
  for (const s of patientMonths.values()) {
    payingPatients += 1;
    if (s.size >= 2) recurringPatients += 1;
  }

  return {
    months,
    mrrRunRate,
    completeMonthsUsed: lastClosed.length,
    totalReceived: months.reduce((a, b) => a + b.netCents, 0),
    payingPatients,
    recurringPatients,
  };
}
