import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { waConversations, tasks } from "@/db/schema";

type DbOrTx = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

export type ReleasedWork = { conversations: number; tasks: number };

// Ao desativar um membro, o trabalho em aberto atribuído a ele NÃO pode ficar
// pendurado numa conta que não consegue mais entrar no sistema: a conversa
// atribuída deixa de aparecer no "Minhas" de qualquer um (o dono está inativo)
// e, como ainda tem assignee_id preenchido, também não entra na fila de não
// atribuídas. Resultado: o atendimento some das visões da equipe. O mesmo vale
// para tarefas em aberto. Então, ao inativar, devolvemos esse trabalho à fila:
//  - conversas abertas -> assignee_id = NULL (voltam para "Não atribuídas");
//  - tarefas todo/doing -> assignee_id = NULL (seguem na fila da equipe quando
//    têm assigned_team_id, senão aparecem como não atribuídas).
// Idempotente e barato: só toca linhas que ainda apontam para o usuário.
export async function releaseUserWork(
  companyId: string,
  userId: string,
  tx: DbOrTx = db,
): Promise<ReleasedWork> {
  const freedConvs = await tx
    .update(waConversations)
    .set({ assigneeId: null })
    .where(
      and(
        eq(waConversations.companyId, companyId),
        eq(waConversations.assigneeId, userId),
        eq(waConversations.status, "open"),
      ),
    )
    .returning({ id: waConversations.id });

  const freedTasks = await tx
    .update(tasks)
    .set({ assigneeId: null, updatedAt: new Date() })
    .where(
      and(
        eq(tasks.companyId, companyId),
        eq(tasks.assigneeId, userId),
        inArray(tasks.status, ["todo", "doing"]),
      ),
    )
    .returning({ id: tasks.id });

  return { conversations: freedConvs.length, tasks: freedTasks.length };
}
