import path from "node:path";
import { loadEnvConfig } from "@next/env";
import type { NextConfig } from "next";

// Single source of configuration: the repository-root .env (git-ignored).
// In Docker the same variables arrive through `env_file`, so this is a no-op there.
// forceReload=true is required: Next.js has already called loadEnvConfig for frontend/ (no .env there)
// and @next/env returns that cached result otherwise, silently ignoring the root .env.
loadEnvConfig(path.resolve(__dirname, ".."), process.env.NODE_ENV !== "production", console, true);

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  // Every page is per-user and authenticated; Cache Components would add Suspense/"use cache: private"
  // plumbing with no benefit here, so the classic dynamic rendering model is used.
  cacheComponents: false,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "same-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
};

export default nextConfig;
