"use client";

// Rede de segurança de último recurso (spec §134/§140): só dispara se o próprio
// layout raiz falhar, quando o limite de erro do app não existe mais. Precisa
// renderizar o próprio <html>/<body>. Sem dependências de estilo do app para
// funcionar mesmo que o CSS não tenha carregado.
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="pt-BR">
      <body style={{ fontFamily: "system-ui, sans-serif", margin: 0, minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: "#f8fafc", color: "#0f172a" }}>
        <div style={{ maxWidth: 420, padding: 24, textAlign: "center" }}>
          <h1 style={{ fontSize: 18, fontWeight: 600, margin: "0 0 8px" }}>Algo deu errado</h1>
          <p style={{ fontSize: 14, color: "#475569", margin: "0 0 16px" }}>
            A página encontrou uma falha inesperada. Tente recarregar; nenhum dado foi perdido.
            {error.digest ? <span style={{ display: "block", marginTop: 6, color: "#94a3b8" }}>Código: {error.digest}</span> : null}
          </p>
          <button
            onClick={() => reset()}
            style={{ background: "#2563eb", color: "#fff", border: 0, borderRadius: 8, padding: "8px 16px", fontSize: 14, cursor: "pointer" }}
          >
            Tentar novamente
          </button>
        </div>
      </body>
    </html>
  );
}
