/** POST /api/knowledge/search — direct retrieval (no LLM) for the Knowledge Base page. */
import { NextResponse } from "next/server";
import { z } from "zod";
import { embedTexts, spaceBody } from "@/lib/ai/embeddings";
import { classifyProviderError } from "@/lib/ai/providers/errors";
import { backendFetch, BackendError } from "@/lib/server/backend";
import { assertSameOrigin, errorResponse } from "@/lib/server/http";
import { requireSession } from "@/lib/server/session";

const Body = z.object({ query: z.string().min(2).max(500), include_superseded: z.boolean().optional() });

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const { token, me } = await requireSession();
    const parsed = Body.safeParse(await req.json());
    if (!parsed.success) throw new BackendError(422, "VALIDATION_FAILED", "Enter a search query.");
    let embedded;
    try {
      embedded = await embedTexts([parsed.data.query], "query", { userId: me.user.id });
    } catch (err) {
      const c = classifyProviderError(err);
      throw new BackendError(502, c.code, `Embedding failed: ${c.message}`, c.retryable);
    }
    const r = await backendFetch("/knowledge/search", {
      auth: { token },
      body: {
        ...spaceBody(embedded.space),
        query_embedding: embedded.embeddings[0],
        query_text: parsed.data.query,
        top_k: 5,
        include_superseded: parsed.data.include_superseded ?? false,
      },
    });
    return NextResponse.json({ ...(r as object), space: embedded.space });
  } catch (err) {
    return errorResponse(err);
  }
}
