// A janela de atendimento de 24h (§1.5) está aberta quando a última mensagem
// recebida do contato foi há menos de 24h. Fora dela, só um modelo aprovado
// pode reabrir a conversa.
export function windowOpen(windowExpiresAt: Date | null): boolean {
  return Boolean(windowExpiresAt && new Date(windowExpiresAt).getTime() > Date.now());
}
