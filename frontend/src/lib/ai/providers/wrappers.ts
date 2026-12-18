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

export class FallbackModel implements LanguageModelV4 {
  readonly specificationVersion = "v4" as const;
  constructor(
    private primary: LanguageModelV4,
    private secondary: LanguageModelV4,
    private onFallback: (info: { from: string; to: string; code: string }) => void,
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

  private shouldFallback(err: unknown) {
    const c = classifyProviderError(err);
    if (c.fallbackEligible) this.onFallback({ from: this.primary.provider, to: this.secondary.provider, code: c.code });
    return c.fallbackEligible;
  }

  async doGenerate(options: LanguageModelV4CallOptions) {
    try {
      return await this.primary.doGenerate(options);
    } catch (err) {
      if (!this.shouldFallback(err)) throw err;
      return this.secondary.doGenerate(options);
    }
  }

  async doStream(options: LanguageModelV4CallOptions) {
    let res;
    try {
      res = await this.primary.doStream(options);
    } catch (err) {
      if (!this.shouldFallback(err)) throw err;
      return this.secondary.doStream(options);
    }
    // Peek until the first content part. An error before any content can still fall back;
    // after content has been emitted we never switch mid-answer.
    const reader = res.stream.getReader();
    const buffered: LanguageModelV4StreamPart[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.type === "error") {
        if (this.shouldFallback(value.error)) {
          await reader.cancel().catch(() => undefined);
          return this.secondary.doStream(options);
        }
        buffered.push(value);
        break;
      }
      buffered.push(value);
      if (CONTENT_PARTS.has(value.type) || value.type === "finish") break;
    }
    const stream = new ReadableStream<LanguageModelV4StreamPart>({
      start(controller) {
        for (const p of buffered) controller.enqueue(p);
      },
      async pull(controller) {
        const { done, value } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
      },
      cancel(reason) {
        return reader.cancel(reason);
      },
    });
    return { ...res, stream };
  }
}
