import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db";

// Executor da transação do Drizzle (mesma superfície de query que `db`).
export type ContactTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Serializa, por (empresa, identidade do contato), a seção crítica "procurar o
// contato/conversa e criar se faltar". checkagem e insert eram separados e sem
// guard: duas entregas concorrentes do MESMO contato novo (webhook at-least-once
// da Meta, ou dois POSTs do servidor em paralelo) passavam ambas pelo "não
// existe" e criavam DOIS pacientes-lead e/ou DUAS conversas no inbox. Aqui
// abrimos UMA transação e pegamos um advisory lock do Postgres chaveado por
// empresa+identidade (telefone no WhatsApp, externalId no Instagram/e-mail,
// patientId na automação de saída), liberado no fim da transação: o segundo
// pedido espera o primeiro comitar e então o re-check já enxerga a linha
// recém-gravada e a reaproveita, em vez de duplicar. Todos os caminhos de
// criação de conversa passam por aqui. A seção crítica deve conter APENAS o
// re-check + os inserts do contato/conversa — efeitos pesados (gravar a
// mensagem, roteamento, IA, envio) ficam FORA para não segurar o lock.
export async function withContactLock<T>(
  companyId: string,
  identity: string,
  fn: (tx: ContactTx) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`contact:${companyId}:${identity}`}, 0))`);
    return fn(tx);
  });
}
