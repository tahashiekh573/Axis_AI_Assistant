import { NextResponse } from "next/server";
import { resolveEmbeddingSpace, resolveProvider, selectedProvider } from "@/lib/ai/providers/manager";
import { errorResponse } from "@/lib/server/http";
import { requireSession } from "@/lib/server/session";

export async function GET() {
  try {
    const { me } = await requireSession();
    const resolved = resolveProvider(await selectedProvider());
    const space = resolveEmbeddingSpace();
    return NextResponse.json({
      ...me,
      ai: {
        provider: resolved.provider, model: resolved.model, live: resolved.live, reason: resolved.reason,
        fallback: resolved.fallback,
        embedding: { provider: space.provider, model: space.model, dimensions: space.dimensions, live: space.live },
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
