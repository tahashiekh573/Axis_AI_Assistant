/** GET /api/providers — configuration, selection, usage and last verified status (no secrets). */
import { NextResponse } from "next/server";
import { providerSummary, resolveEmbeddingSpace, resolveProvider, selectedProvider } from "@/lib/ai/providers/manager";
import { backendFetch } from "@/lib/server/backend";
import { serverEnv } from "@/lib/server/env";
import { errorResponse } from "@/lib/server/http";
import { requireSession } from "@/lib/server/session";

export async function GET() {
  try {
    const { token, me } = await requireSession();
    const env = serverEnv();
    const selected = await selectedProvider(env);
    const resolved = resolveProvider(selected, env);
    const status = await backendFetch<{ providers: Record<string, unknown> }>("/providers/status", { auth: { token } });
    const space = resolveEmbeddingSpace(env);
    return NextResponse.json({
      canSwitch: me.user.role === "admin",
      selected,
      active: resolved,
      fallback: { enabled: env.fallbackEnabled, provider: env.fallbackProvider, effective: resolved.fallback },
      embedding: { configuredProvider: env.embeddingProvider, ...space },
      providers: providerSummary(env).map((p) => ({ ...p, status: status.providers[p.id] ?? null })),
      mock: { status: status.providers.mock ?? null },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
