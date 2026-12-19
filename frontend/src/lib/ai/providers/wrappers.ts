/**
 * LanguageModelV4 wrappers:
 *  - InstrumentedModel: records real latency, token usage and errors for every call.
 *  - FallbackModel: tries the primary model; on an availability error that happens
 *    *before any output was produced* it retries the same call on the fallback model.
 *
 * Fallback happens per model call inside the agent loop. Tool calls that already ran
 * in earlier steps stay in the loop's message history and are not executed again;
 * the backend additionally de-duplicates identical staged actions within a turn.
 */
import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4StreamPart,
} from "@ai-sdk/provider";
import { classifyProviderError } from "./errors";

export type UsageEvent = {
  provider: string;
  model: string;
  ok: boolean;
  latencyMs: number;
  inputTokens?: number;
  outputTokens?: number;
  errorCode?: string;
  errorMessage?: string;
  finishReason?: string;
  fallbackFrom?: string;
};

type Recorder = (e: UsageEvent) => void;

const CONTENT_PARTS = new Set(["text-delta", "reasoning-delta", "tool-call", "tool-input-start", "tool-input-delta"]);

export class InstrumentedModel implements LanguageModelV4 {
  readonly specificationVersion = "v4" as const;
  constructor(
    private inner: LanguageModelV4,
    readonly providerId: string,
    private record: Recorder,
  ) {}
  get provider() {
    return this.inner.provider;
  }
  get modelId() {
    return this.inner.modelId;
  }
  get supportedUrls() {
    return this.inner.supportedUrls;
  }

  async doGenerate(options: LanguageModelV4CallOptions) {
    const t0 = Date.now();
    try {
      const r = await this.inner.doGenerate(options);
      this.record({
        provider: this.providerId, model: this.modelId, ok: true, latencyMs: Date.now() - t0,
        inputTokens: r.usage.inputTokens.total, outputTokens: r.usage.outputTokens.total,
        finishReason: r.finishReason.unified,
      });
      return r;
    } catch (err) {
      const c = classifyProviderError(err);
      this.record({ provider: this.providerId, model: this.modelId, ok: false, latencyMs: Date.now() - t0,
        errorCode: c.code, errorMessage: c.message });
      throw err;
    }
  }

  async doStream(options: LanguageModelV4CallOptions) {
    const t0 = Date.now();
    let res;
    try {
      res = await this.inner.doStream(options);
    } catch (err) {
      const c = classifyProviderError(err);
      this.record({ provider: this.providerId, model: this.modelId, ok: false, latencyMs: Date.now() - t0,
        errorCode: c.code, errorMessage: c.message });
      throw err;
    }
    const record = this.record;
    const meta = { provider: this.providerId, model: this.modelId };
    let recorded = false;
    const transform = new TransformStream<LanguageModelV4StreamPart, LanguageModelV4StreamPart>({
      transform(part, controller) {
        if (!recorded && part.type === "finish") {
          recorded = true;
          record({ ...meta, ok: true, latencyMs: Date.now() - t0, inputTokens: part.usage.inputTokens.total,
            outputTokens: part.usage.outputTokens.total, finishReason: part.finishReason.unified });
        } else if (!recorded && part.type === "error") {
          recorded = true;
          const c = classifyProviderError(part.error);
          record({ ...meta, ok: false, latencyMs: Date.now() - t0, errorCode: c.code, errorMessage: c.message });
        }
        controller.enqueue(part);
      },
    });
    return { ...res, stream: res.stream.pipeThrough(transform) };
  }
}

/**
 * Circuit breaker shared by all requests in this server process: a model that just failed with an
 * availability error is skipped for a while, so later calls go straight to the next model instead of
 * waiting for the same quota error or hang again.
 */
const COOLDOWN_MS: Partial<Record<string, number>> = {
  QUOTA_EXHAUSTED: 30 * 60_000,
  RATE_LIMITED: 60_000,
  TIMEOUT: 2 * 60_000,
  UNAVAILABLE: 2 * 60_000,
  NETWORK: 30_000,
};
const cooldownUntil = new Map<string, number>();

export function isCoolingDown(modelId: string, now = Date.now()): boolean {
  const until = cooldownUntil.get(modelId);
  if (until === undefined) return false;
  if (until > now) return true;
  cooldownUntil.delete(modelId);
  return false;
}

export function startCooldown(modelId: string, code: string, now = Date.now()) {
  const ms = COOLDOWN_MS[code];
  if (ms) cooldownUntil.set(modelId, now + ms);
}

export function resetCooldowns() {
  cooldownUntil.clear();
}

/** Links a fresh AbortController to the caller's signal and aborts it after `ms` (if > 0). */
function attemptSignal(parent: AbortSignal | undefined, ms: number) {
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort(parent?.reason);
  if (parent?.aborted) ctrl.abort(parent.reason);
  else parent?.addEventListener("abort", onAbort, { once: true });
  const timer =
    ms > 0
      ? setTimeout(() => ctrl.abort(Object.assign(new Error("Model did not start responding in time."), { name: "TimeoutError" })), ms)
      : null;
  return {
    signal: ctrl.signal,
    /** Stops the per-attempt timer; the attempt stays linked to the caller's signal. */
    clearTimer: () => {
      if (timer) clearTimeout(timer);
    },
    /** Fully detaches (used when the attempt is abandoned). */
    dispose: () => {
      if (timer) clearTimeout(timer);
      parent?.removeEventListener("abort", onAbort);
    },
  };
}

function asTimeout(err: unknown, signal: AbortSignal): unknown {
  // An attempt aborted by our own timer surfaces as an AbortError; report it as a timeout.
  const reason = signal.reason as { name?: string } | undefined;
  return signal.aborted && reason?.name === "TimeoutError" ? reason : err;
}

/**
 * Tries the primary model; on an availability error (rate limit, quota, timeout, outage, network)
 * raised before any output, the same call is retried on the secondary. Chains are built by nesting
 * (primary -> FallbackModel(secondary, tertiary) -> ...).
 *
 * `attemptTimeoutMs` (> 0) bounds how long the primary may take to *start* answering (stream) or to
 * answer (generate, x3). A model that accepts the request but hangs is then skipped instead of
 * stalling the whole turn. The caller's own abort never triggers a fallback.
 *
 * With `useCooldown`, a primary that failed recently (see COOLDOWN_MS) is skipped outright.
 */
export class FallbackModel implements LanguageModelV4 {
  readonly specificationVersion = "v4" as const;
  constructor(
    private primary: LanguageModelV4,
    private secondary: LanguageModelV4,
    private onFallback: (info: { from: string; to: string; code: string }) => void,
    private attemptTimeoutMs = 0,
    private useCooldown = false,
  ) {}
  get provider() {
    return this.primary.provider;
  }
  get modelId() {
    return this.primary.modelId;
  }
  get supportedUrls() {
    return this.primary.supportedUrls;
  }

  private shouldFallback(err: unknown, options: LanguageModelV4CallOptions) {
    if (options.abortSignal?.aborted) return false; // the user/caller cancelled: never switch models
    const c = classifyProviderError(err);
    if (c.fallbackEligible) {
      if (this.useCooldown) startCooldown(this.primary.modelId, c.code);
      this.onFallback({ from: this.primary.provider, to: this.secondary.provider, code: c.code });
    }
    return c.fallbackEligible;
  }

  private skipPrimary() {
    return this.useCooldown && isCoolingDown(this.primary.modelId);
  }

  async doGenerate(options: LanguageModelV4CallOptions) {
    if (this.skipPrimary()) return this.secondary.doGenerate(options);
    const a = attemptSignal(options.abortSignal, this.attemptTimeoutMs * 3);
    try {
      return await this.primary.doGenerate({ ...options, abortSignal: a.signal });
    } catch (err) {
      if (!this.shouldFallback(asTimeout(err, a.signal), options)) throw err;
      return this.secondary.doGenerate(options);
    } finally {
      a.dispose();
    }
  }

  async doStream(options: LanguageModelV4CallOptions) {
    if (this.skipPrimary()) return this.secondary.doStream(options);
    const a = attemptSignal(options.abortSignal, this.attemptTimeoutMs);
    let res;
    try {
      res = await this.primary.doStream({ ...options, abortSignal: a.signal });
    } catch (err) {
      a.dispose();
      if (!this.shouldFallback(asTimeout(err, a.signal), options)) throw err;
      return this.secondary.doStream(options);
    }
    // Peek until the first content part. An error before any content can still fall back;
    // after content has been emitted we never switch mid-answer.
    const reader = res.stream.getReader();
    const buffered: LanguageModelV4StreamPart[] = [];
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value.type === "error") {
          if (this.shouldFallback(asTimeout(value.error, a.signal), options)) {
            a.dispose();
            await reader.cancel().catch(() => undefined);
            return this.secondary.doStream(options);
          }
          buffered.push(value);
          break;
        }
        buffered.push(value);
        if (CONTENT_PARTS.has(value.type) || value.type === "finish") break;
      }
    } catch (err) {
      a.dispose();
      await reader.cancel().catch(() => undefined);
      if (!this.shouldFallback(asTimeout(err, a.signal), options)) throw err;
      return this.secondary.doStream(options);
    }
    a.clearTimer();
    const stream = new ReadableStream<LanguageModelV4StreamPart>({
      start(controller) {
        for (const p of buffered) controller.enqueue(p);
      },
      async pull(controller) {
        const { done, value } = await reader.read();
        if (done) {
          a.dispose();
          controller.close();
        } else controller.enqueue(value);
      },
      cancel(reason) {
        a.dispose();
        return reader.cancel(reason);
      },
    });
    return { ...res, stream };
  }
}
