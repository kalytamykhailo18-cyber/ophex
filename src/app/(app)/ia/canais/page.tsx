import Link from "next/link";
import { and, asc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { aiChannelAssignments, aiAgents, chatbotFlows } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import {
  CHANNELS,
  channelLabel,
  modeBadge,
  modeLabel,
  cellSummary,
  coverageGaps,
  detectConflicts,
  WINDOWS,
  type Assignment,
  type Target,
  type Cell,
} from "@/lib/ai-channels";
import PageHeader from "@/components/PageHeader";
import ChannelRow from "@/components/ia/ChannelRow";
import { IconActivity } from "@/components/icons";

export const metadata = { title: "Canais e cobertura de IA" };

const EMPTY: Cell = { mode: "unassigned", agentId: null, flowId: null };

export default async function CanaisPage() {
  const user = await requireUser();
  await requireCap(user, "ai.view");

  const rows = await db
    .select()
    .from(aiChannelAssignments)
    .where(eq(aiChannelAssignments.companyId, user.companyId));
  const byChannel = new Map(rows.map((r) => [r.channel, r]));

  const agentRows = await db
    .select({ id: aiAgents.id, name: aiAgents.name, status: aiAgents.status, channels: aiAgents.channels })
    .from(aiAgents)
    .where(and(tenantFilter(user, aiAgents.companyId, aiAgents.clinicId), isNull(aiAgents.archivedAt)))
    .orderBy(asc(aiAgents.name));
  const flowRows = await db
    .select({ id: chatbotFlows.id, name: chatbotFlows.name, status: chatbotFlows.status })
    .from(chatbotFlows)
    .where(and(tenantFilter(user, chatbotFlows.companyId, chatbotFlows.clinicId), isNull(chatbotFlows.archivedAt)))
    .orderBy(asc(chatbotFlows.name));

  const agents: Target[] = agentRows.map((a) => ({ id: a.id, name: a.name, published: a.status === "published" }));
  const flows: Target[] = flowRows.map((f) => ({ id: f.id, name: f.name, published: f.status === "published" }));
  const agentChannelClaims: Record<string, string[]> = Object.fromEntries(agentRows.map((a) => [a.id, a.channels ?? []]));

  const assignments: Assignment[] = CHANNELS.map(({ key }) => {
    const r = byChannel.get(key);
    return {
      channel: key,
      business: r ? { mode: r.businessMode, agentId: r.businessAgentId, flowId: r.businessFlowId } : { ...EMPTY },
      after: r ? { mode: r.afterMode, agentId: r.afterAgentId, flowId: r.afterFlowId } : { ...EMPTY },
    };
  });

  const gaps = coverageGaps(assignments);
  const conflicts = detectConflicts(assignments, agents, flows, agentChannelClaims);

  return (
    <div className="mx-auto max-w-4xl stagger">
      <PageHeader
        backHref="/ia"
        backLabel="Inteligência"
        title="Canais e cobertura de IA"
        subtitle="Quem atende cada canal, em horário comercial e fora dele. Cada canal tem exatamente um comportamento definido a cada momento."
      >
        <Link href="/ia" className="btn btn-outline">Visão geral</Link>
      </PageHeader>

      {/* Resumo da cobertura (grade canais × janelas) */}
      <div className="card p-5">
        <h2 className="font-medium">Cobertura atual</h2>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-faint">
                <th className="py-2 pr-3 font-medium">Canal</th>
                {WINDOWS.map((w) => (
                  <th key={w.key} className="py-2 pr-3 font-medium">{w.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {assignments.map((a) => (
                <tr key={a.channel} className="border-t border-line">
                  <td className="py-2 pr-3 font-medium">{channelLabel[a.channel]}</td>
                  {(["business", "after"] as const).map((w) => (
                    <td key={w} className="py-2 pr-3">
                      <span className={`inline-block rounded-full px-2 py-0.5 text-xs ${modeBadge[a[w].mode]}`}>{modeLabel(a[w].mode)}</span>
                      <span className="ml-2 text-muted">{cellSummaryDetail(a[w], agents, flows)}</span>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Conflitos e lacunas */}
      {(conflicts.length > 0 || gaps.length > 0) && (
        <div className="mt-5 space-y-3">
          {conflicts.length > 0 && (
            <div className="anim-field rounded-lg border border-danger/30 bg-danger-50 p-4">
              <h2 className="text-sm font-semibold text-danger">Conflitos a resolver</h2>
              <ul className="mt-2 space-y-1 text-sm text-danger">
                {conflicts.map((c, i) => (
                  <li key={i}>• {c.message}</li>
                ))}
              </ul>
            </div>
          )}
          {gaps.length > 0 && (
            <div className="anim-field rounded-lg border border-warn/30 bg-warn-50 p-4">
              <h2 className="text-sm font-semibold text-warn">Lacunas (caem para a fila humana)</h2>
              <ul className="mt-2 space-y-1 text-sm text-warn">
                {gaps.map((g, i) => (
                  <li key={i}>• {g.message}</li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-warn">Um canal sem definição nunca fica em silêncio — cai para a fila de atendimento humano.</p>
            </div>
          )}
        </div>
      )}
      {conflicts.length === 0 && gaps.length === 0 && (
        <div className="anim-field mt-5 rounded-lg border border-success/30 bg-success-50 p-4 text-sm text-success">
          Todos os canais têm um comportamento definido em ambas as janelas, sem conflitos.
        </div>
      )}

      {/* Edição por canal */}
      <div className="stagger-cards mt-6 space-y-4">
        <h2 className="flex items-center gap-2 font-medium"><IconActivity className="h-4 w-4 text-muted" /> Definir cobertura</h2>
        {assignments.map((a) => (
          <ChannelRow
            key={a.channel}
            channel={a.channel}
            channelLabel={channelLabel[a.channel]}
            agents={agents}
            flows={flows}
            business={a.business}
            after={a.after}
          />
        ))}
      </div>
    </div>
  );
}

// Detalhe à direita do badge (nome do agente/fluxo ou vazio para modos simples).
function cellSummaryDetail(cell: Cell, agents: Target[], flows: Target[]): string {
  const full = cellSummary(cell, agents, flows);
  const label = modeLabel(cell.mode);
  const rest = full.startsWith(`${label}: `) ? full.slice(label.length + 2) : full === label ? "" : full.replace(label, "").trim();
  return rest;
}
