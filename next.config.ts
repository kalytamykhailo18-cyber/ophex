import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // App multi-tenant por usuário: toda página lê a sessão (cookies) e é dinâmica.
  // Cache Components / PPR não trazem ganho aqui e atrapalham o prerender, então off.
  cacheComponents: false,
  partialPrefetching: false,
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
