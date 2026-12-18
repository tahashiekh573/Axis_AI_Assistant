/**
 * POST /api/providers/test — explicit, bounded live connection test for one provider.
 * Makes one tiny chat call and one tiny embedding call. The result shown in the UI is
 * exactly what the provider returned; it is recorded by the backend with a timestamp.
 */
import { embed, generateText } from "ai";
import { NextResponse } from "next/server";
import { z } from "zod";
import { classifyProviderError } from "@/lib/ai/providers/errors";
import { buildLanguageModel, embeddingProviderOptions, isConfigured, liveEmbeddingModel, usageRecorder } from "@/lib/ai/providers/manager";
import { backendFetch, BackendError } from "@/lib/server/backend";
import { serverEnv } from "@/lib/server/env";
import { assertSameOrigin, errorResponse } from "@/lib/server/http";
import { requireSession } from "@/lib/server/session";

const Body = z.object({ provider: z.enum(["gemini", "openai"]) });

function statusFor(code: string) {
  if (code === "RATE_LIMITED") return "rate_limited";
  if (code === "QUOTA_EXHAUSTED") return "quota_unavailable";
  if (code === "INVALID_KEY" || code === "PERMISSION_DENIED") return "invalid_key";
  return "failed";
}

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const { me } = await requireSession();
    const parsed = Body.safeParse(await req.json());
    if (!parsed.success) throw new BackendError(422, "VALIDATION_FAILED", "Unknown provider.");
    const provider = parsed.data.provider;
    const env = serverEnv();
    if (!isConfigured(env, provider)) {
      throw new BackendError(400, "NOT_CONFIGURED", `No API key is configured for ${provider}. Add it to the .env file.`);
    }
    const cfg = env[provider];
    const t0 = Date.now();
    let status = "verified";
    let detail = "";
    try {
      const model = buildLanguageModel(
        { provider, model: cfg.chatModel, live: true, reason: "connection test", selected: provider, fallback: null },
        { purpose: "chat", userId: me.user.id },
      );
      const r = await generateText({
        model,
        prompt: "Reply with the single word OK.",
        maxOutputTokens: 256,
        maxRetries: 0,
        timeout: 30_000,
      });
      detail = `chat ok (${cfg.chatModel}: "${r.text.trim().slice(0, 20)}")`;
      const space = { provider, model: cfg.embeddingModel, dimensions: cfg.embeddingDimensions, live: true } as const;
      const t1 = Date.now();
      const e = await embed({
        model: liveEmbeddingModel(space, env),
        value: "connection test",
        providerOptions: embeddingProviderOptions(space, "query"),
        maxRetries: 0,
      });
      usageRecorder("embedding", me.user.id)({ provider, model: cfg.embeddingModel, ok: true, latencyMs: Date.now() - t1 });
      if (e.embedding.length !== cfg.embeddingDimensions) {
        status = "failed";
        detail += `; embedding returned ${e.embedding.length} dims, expected ${cfg.embeddingDimensions}`;
      } else {
        detail += `; embedding ok (${cfg.embeddingModel}, ${e.embedding.length} dims)`;
      }
    } catch (err) {
      const c = classifyProviderError(err);
      status = statusFor(c.code);
      detail = `${detail ? detail + "; " : ""}${c.code}: ${c.message}`;
    }
    const latency = Date.now() - t0;
    await backendFetch("/providers/connection-checks", {
      auth: { internal: true },
      body: { provider, status, chat_model: cfg.chatModel, embedding_model: cfg.embeddingModel, detail: detail.slice(0, 500), latency_ms: latency, checked_by: me.user.id },
    });
    return NextResponse.json({ provider, status, detail, latency_ms: latency, checked_at: new Date().toISOString() });
  } catch (err) {
    return errorResponse(err);
  }
}
