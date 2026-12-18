/** POST /api/knowledge/index — embed the signed-in user's un-indexed chunks in the active embedding space. */
import { NextResponse } from "next/server";
import { indexPendingChunks } from "@/lib/ai/embeddings";
import { classifyProviderError } from "@/lib/ai/providers/errors";
import { BackendError } from "@/lib/server/backend";
import { assertSameOrigin, errorResponse } from "@/lib/server/http";
import { requireSession } from "@/lib/server/session";

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const { token, me } = await requireSession();
    try {
      const r = await indexPendingChunks({ token }, me.user.id);
      return NextResponse.json({ stored: r.stored, space: r.space });
    } catch (err) {
      if (err instanceof BackendError) throw err;
      const c = classifyProviderError(err);
      throw new BackendError(502, c.code, `Embedding failed: ${c.message}`, c.retryable);
    }
  } catch (err) {
    return errorResponse(err);
  }
}
