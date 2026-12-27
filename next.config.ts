import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // App multi-tenant por usuário: toda página lê a sessão (cookies) e é dinâmica.
  // Cache Components / PPR não trazem ganho aqui e atrapalham o prerender, então off.
  cacheComponents: false,
  partialPrefetching: false,
  // Parsers de documento (PDF/Word) ficam fora do bundle do servidor: são libs
  // pesadas de Node, carregadas sob demanda na ingestão de conhecimento.
  serverExternalPackages: ["pdf-parse", "mammoth"],
  experimental: {
    // Upload de arquivo de conhecimento vai por Server Action (limite padrão 1 MB).
    serverActions: { bodySizeLimit: "12mb" },
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
