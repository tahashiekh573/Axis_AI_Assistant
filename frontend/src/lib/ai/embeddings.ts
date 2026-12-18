/**
 * Embedding generation for the knowledge base, in the configured embedding space.
 * The chat provider and the embedding provider are independent settings.
 */
import { embedMany } from "ai";
import { backendFetch } from "@/lib/server/backend";
import { serverEnv } from "@/lib/server/env";
import { mockEmbedding } from "./providers/mock";
import {
  embeddingProviderOptions,
  liveEmbeddingModel,
  resolveEmbeddingSpace,
  usageRecorder,
  type EmbeddingSpace,
} from "./providers/manager";
import { classifyProviderError } from "./providers/errors";

export async function embedTexts(
  values: string[],
  task: "document" | "query",
  opts: { space?: EmbeddingSpace; userId?: string } = {},
): Promise<{ space: EmbeddingSpace; embeddings: number[][] }> {
  const env = serverEnv();
  const space = opts.space ?? resolveEmbeddingSpace(env);
  if (!space.live) return { space, embeddings: values.map((v) => mockEmbedding(v, space.dimensions)) };
  const record = usageRecorder("embedding", opts.userId);
  const t0 = Date.now();
  try {
    const result = await embedMany({
      model: liveEmbeddingModel(space, env),
      values,
      providerOptions: embeddingProviderOptions(space, task),
      maxRetries: 2,
    });
    record({ provider: space.provider, model: space.model, ok: true, latencyMs: Date.now() - t0,
      inputTokens: result.usage?.tokens });
    for (const e of result.embeddings) {
      if (e.length !== space.dimensions)
        throw new Error(`Embedding model returned ${e.length} dimensions; expected ${space.dimensions}.`);
    }
    return { space, embeddings: result.embeddings };
  } catch (err) {
    const c = classifyProviderError(err);
    record({ provider: space.provider, model: space.model, ok: false, latencyMs: Date.now() - t0,
      errorCode: c.code, errorMessage: c.message });
    throw err;
  }
}

type Pending = { chunks: Array<{ chunk_id: string; embedding_text: string }> };

/**
 * Embeds chunks that are missing in the active space. With a user token it only
 * touches that user's documents; with `internal` (seed CLI) it indexes all users.
 */
export async function indexPendingChunks(auth: { token: string } | { internal: true }, userId?: string) {
  const space = resolveEmbeddingSpace();
  const q = new URLSearchParams({ provider: space.provider, model: space.model, dimensions: String(space.dimensions) });
  const base = "internal" in auth ? "/internal/knowledge" : "/knowledge";
  let stored = 0;
  for (let round = 0; round < 20; round++) {
    const pending = await backendFetch<Pending>(`${base}/pending-chunks?${q}`, { auth });
    if (!pending.chunks.length) break;
    const batch = pending.chunks.slice(0, 50);
    const { embeddings } = await embedTexts(batch.map((c) => c.embedding_text), "document", { space, userId });
    const r = await backendFetch<{ stored: number }>(`${base}/embeddings`, {
      auth,
      body: { ...spaceBody(space), items: batch.map((c, i) => ({ chunk_id: c.chunk_id, embedding: embeddings[i] })) },
    });
    stored += r.stored;
    if (r.stored === 0) break;
  }
  return { space, stored };
}

export function spaceBody(space: EmbeddingSpace) {
  return { provider: space.provider, model: space.model, dimensions: space.dimensions };
}
