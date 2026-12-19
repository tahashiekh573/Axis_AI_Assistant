import type { SharedV4ProviderOptions } from "@ai-sdk/provider";
/**
 * Central AI provider manager.
 *
 * One place decides which provider/model serves chat, vision and embeddings.
 * Business logic (tools, approvals, authorization) is provider-independent and
 * never changes with the provider.
 *
 * Selection rules:
 *  - The admin-selected provider (Settings page, stored by the backend) or
 *    AI_PROVIDER is used if its API key is configured.
 *  - Otherwise the other real provider is used if it is configured.
 *  - Otherwise a clearly labelled MOCK notice model is used (live = false).
 *  - A fallback provider is attached only when AI_FALLBACK_ENABLED=true and the
 *    fallback provider has its own key.
 */
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import type { EmbeddingModelV4, LanguageModelV4 } from "@ai-sdk/provider";
import { backendFetch } from "@/lib/server/backend";
import { maskKey, serverEnv, type ProviderId, type ServerEnv } from "@/lib/server/env";
import { createNoticeMockModel, MOCK_EMBEDDING } from "./mock";
import { FallbackModel, InstrumentedModel, type UsageEvent } from "./wrappers";

export type LiveProvider = "gemini" | "openai";
export type Purpose = "chat" | "vision" | "embedding" | "connection_test" | "experiment";

export type ResolvedProvider = {
  provider: ProviderId;
  model: string;
  live: boolean;
  reason: string;
  selected: ProviderId;
  fallback: LiveProvider | null;
};

export type EmbeddingSpace = { provider: ProviderId; model: string; dimensions: number; live: boolean; note?: string };

export function isConfigured(env: ServerEnv, p: ProviderId): boolean {
  if (p === "gemini") return Boolean(env.gemini.apiKey);
  if (p === "openai") return Boolean(env.openai.apiKey);
  return true;
}

export function providerSummary(env = serverEnv()) {
  return (["gemini", "openai"] as const).map((p) => ({
    id: p,
    name: p === "gemini" ? "Google Gemini" : "OpenAI",
    configured: isConfigured(env, p),
    keyHint: maskKey(env[p].apiKey),
    chatModel: env[p].chatModel,
    visionModel: env[p].visionModel,
    embeddingModel: env[p].embeddingModel,
    embeddingDimensions: env[p].embeddingDimensions,
  }));
}

/** Reads the admin-selected provider from the backend (falls back to AI_PROVIDER). */
export async function selectedProvider(env = serverEnv()): Promise<ProviderId> {
  try {
    const s = await backendFetch<{ active_provider: ProviderId | null }>("/providers/settings/internal", {
      auth: { internal: true },
      timeoutMs: 5_000,
    });
    if (s.active_provider === "gemini" || s.active_provider === "openai" || s.active_provider === "mock")
      return s.active_provider;
  } catch {
    /* backend unreachable: use env default */
  }
  return env.aiProvider;
}

export function resolveProvider(selected: ProviderId, env = serverEnv(), purpose: "chat" | "vision" = "chat"): ResolvedProvider {
  const other: LiveProvider = selected === "openai" ? "gemini" : "openai";
  let provider: ProviderId;
  let reason: string;
  if (selected === "mock") {
    provider = "mock";
    reason = "Mock mode was selected explicitly in Settings.";
  } else if (isConfigured(env, selected)) {
    provider = selected;
    reason = `${selected} selected and configured.`;
  } else if (isConfigured(env, other)) {
    provider = other;
    reason = `${selected} has no API key configured, so ${other} (the only configured provider) is used.`;
  } else {
    provider = "mock";
    reason = "No API key is configured for Gemini or OpenAI.";
  }
  const live = provider !== "mock";
  const fb = env.fallbackProvider;
  const fallback =
    live && env.fallbackEnabled && (fb === "gemini" || fb === "openai") && fb !== provider && isConfigured(env, fb)
      ? fb
      : null;
  const model =
    provider === "mock" ? "notice-mock" : purpose === "vision" ? env[provider].visionModel : env[provider].chatModel;
  return { provider, model, live, reason, selected, fallback };
}

function liveModel(p: LiveProvider, modelId: string, env: ServerEnv): LanguageModelV4 {
  if (p === "gemini") return createGoogleGenerativeAI({ apiKey: env.gemini.apiKey })(modelId);
  return createOpenAI({ apiKey: env.openai.apiKey })(modelId);
}

/** Fire-and-forget usage recording (backend stores counters; never blocks a response). */
export function usageRecorder(kind: Purpose, userId?: string) {
  return (e: UsageEvent) => {
    void backendFetch("/providers/usage", {
      auth: { internal: true },
      body: {
        provider: e.provider === "mock" ? "mock" : e.provider,
        model: e.model.slice(0, 100),
        kind,
        ok: e.ok,
        error_code: e.errorCode ?? null,
        error_message: e.errorMessage?.slice(0, 500) ?? null,
        input_tokens: e.inputTokens ?? null,
        output_tokens: e.outputTokens ?? null,
        latency_ms: e.latencyMs,
        fallback_from: e.fallbackFrom ?? null,
        user_id: userId ?? null,
      },
      timeoutMs: 5_000,
    }).catch(() => undefined);
  };
}

/** Model ids to try for a provider, in order: the configured model, then its same-key fallbacks. */
export function modelChain(provider: LiveProvider, primaryModel: string, env: ServerEnv): string[] {
  const extra = provider === "gemini" ? env.gemini.fallbackModels : [];
  return [...new Set([primaryModel, ...extra])];
}

export function buildLanguageModel(
  resolved: ResolvedProvider,
  opts: { purpose: "chat" | "vision" | "experiment"; userId?: string; env?: ServerEnv; onFallback?: (i: { from: string; to: string; code: string }) => void },
): LanguageModelV4 {
  const env = opts.env ?? serverEnv();
  if (!resolved.live) return createNoticeMockModel(resolved.reason);
  const record = usageRecorder(opts.purpose, opts.userId);
  const provider = resolved.provider as LiveProvider;
  // 1) The selected model, 2) other models of the SAME provider and key (separate quotas, no extra
  // billing permission needed), 3) the other provider only when AI_FALLBACK_ENABLED=true.
  const models: LanguageModelV4[] = modelChain(provider, resolved.model, env).map(
    (id) => new InstrumentedModel(liveModel(provider, id, env), provider, record),
  );
  if (resolved.fallback) {
    const fb = resolved.fallback;
    const fbModelId = opts.purpose === "vision" ? env[fb].visionModel : env[fb].chatModel;
    models.push(new InstrumentedModel(liveModel(fb, fbModelId, env), fb, (e) => record({ ...e, fallbackFrom: provider })));
  }
  let chain = models[models.length - 1];
  for (let i = models.length - 2; i >= 0; i--) {
    const from = models[i];
    const to = chain;
    chain = new FallbackModel(
      from,
      to,
      (info) => opts.onFallback?.({ ...info, from: from.modelId, to: to.modelId }),
      env.modelAttemptTimeoutMs,
      true,
    );
  }
  return chain;
}

/** Provider-specific call options (applied only to the matching provider). */
export function providerOptions(provider: ProviderId): SharedV4ProviderOptions {
  if (provider === "gemini") {
    // Gemini 3.x thinking: "low" keeps latency down for tool routing; verified on every model in the default chain.
    return { google: { thinkingConfig: { thinkingLevel: "low" as const } } };
  }
  return {};
}

// ---------------------------------------------------------------- embeddings

export function resolveEmbeddingSpace(env = serverEnv()): EmbeddingSpace {
  const p = env.embeddingProvider;
  if ((p === "gemini" || p === "openai") && isConfigured(env, p)) {
    return { provider: p, model: env[p].embeddingModel, dimensions: env[p].embeddingDimensions, live: true };
  }
  return {
    ...MOCK_EMBEDDING,
    live: false,
    note:
      p === "mock"
        ? "Mock embeddings selected (deterministic, lexical — not semantic)."
        : `EMBEDDING_PROVIDER=${p} has no API key; using deterministic mock embeddings (lexical, not semantic).`,
  };
}

export function liveEmbeddingModel(space: EmbeddingSpace, env = serverEnv()): EmbeddingModelV4 {
  if (space.provider === "gemini") return createGoogleGenerativeAI({ apiKey: env.gemini.apiKey }).embedding(space.model);
  if (space.provider === "openai") return createOpenAI({ apiKey: env.openai.apiKey }).embedding(space.model);
  throw new Error("mock embedding space has no live model");
}

export function embeddingProviderOptions(space: EmbeddingSpace, task: "document" | "query"): SharedV4ProviderOptions {
  if (space.provider === "gemini")
    return {
      google: { outputDimensionality: space.dimensions, taskType: task === "query" ? "RETRIEVAL_QUERY" : "RETRIEVAL_DOCUMENT" },
    };
  if (space.provider === "openai") return { openai: { dimensions: space.dimensions } };
  return {};
}
