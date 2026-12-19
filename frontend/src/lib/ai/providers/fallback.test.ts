import { describe, expect, it, vi } from "vitest";
import type { LanguageModelV4, LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { FallbackModel, isCoolingDown, resetCooldowns } from "./wrappers";

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };

function streamOf(parts: LanguageModelV4StreamPart[]) {
  return new ReadableStream<LanguageModelV4StreamPart>({
    start(c) {
      for (const p of parts) c.enqueue(p);
      c.close();
    },
  });
}

function model(name: string, behaviour: { throws?: unknown; parts?: LanguageModelV4StreamPart[] }) {
  const doStream = vi.fn(async () => {
    if (behaviour.throws) throw behaviour.throws;
    return { stream: streamOf(behaviour.parts ?? []) };
  });
  return { m: { specificationVersion: "v4", provider: name, modelId: `${name}-model`, supportedUrls: {}, doGenerate: vi.fn(), doStream } as unknown as LanguageModelV4, doStream };
}

const text = (t: string): LanguageModelV4StreamPart[] => [
  { type: "stream-start", warnings: [] },
  { type: "text-start", id: "1" },
  { type: "text-delta", id: "1", delta: t },
  { type: "text-end", id: "1" },
  { type: "finish", usage, finishReason: { unified: "stop", raw: "stop" } },
] as LanguageModelV4StreamPart[];

async function collect(s: ReadableStream<LanguageModelV4StreamPart>) {
  const out: string[] = [];
  const r = s.getReader();
  for (;;) {
    const { done, value } = await r.read();
    if (done) return out.join("");
    if (value.type === "text-delta") out.push(value.delta);
  }
}

const opts = { prompt: [] } as never;

describe("FallbackModel", () => {
  it("falls back on a rate limit raised before any output", async () => {
    const a = model("gemini", { throws: { name: "AI_APICallError", statusCode: 429, message: "rate" } });
    const b = model("openai", { parts: text("from fallback") });
    const onFallback = vi.fn();
    const r = await new FallbackModel(a.m, b.m, onFallback).doStream(opts);
    expect(await collect(r.stream)).toBe("from fallback");
    expect(onFallback).toHaveBeenCalledWith({ from: "gemini", to: "openai", code: "RATE_LIMITED" });
  });

  it("falls back on an error part that arrives before any content", async () => {
    const a = model("gemini", { parts: [{ type: "stream-start", warnings: [] }, { type: "error", error: { name: "AI_APICallError", statusCode: 503 } }] as LanguageModelV4StreamPart[] });
    const b = model("openai", { parts: text("ok") });
    const r = await new FallbackModel(a.m, b.m, () => {}).doStream(opts);
    expect(await collect(r.stream)).toBe("ok");
    expect(b.doStream).toHaveBeenCalledTimes(1);
  });

  it("never falls back on an invalid key", async () => {
    const a = model("gemini", { throws: { name: "AI_APICallError", statusCode: 401, message: "bad key" } });
    const b = model("openai", { parts: text("should not be used") });
    await expect(new FallbackModel(a.m, b.m, () => {}).doStream(opts)).rejects.toMatchObject({ statusCode: 401 });
    expect(b.doStream).not.toHaveBeenCalled();
  });

  it("does not switch providers once content has been produced", async () => {
    const parts = [
      { type: "stream-start", warnings: [] },
      { type: "text-start", id: "1" },
      { type: "text-delta", id: "1", delta: "partial" },
      { type: "error", error: { name: "AI_APICallError", statusCode: 503 } },
    ] as LanguageModelV4StreamPart[];
    const a = model("gemini", { parts });
    const b = model("openai", { parts: text("dup") });
    const r = await new FallbackModel(a.m, b.m, () => {}).doStream(opts);
    expect(await collect(r.stream)).toBe("partial");
    expect(b.doStream).not.toHaveBeenCalled();
  });

  it("skips a model that accepts the request but never starts answering", async () => {
    let sawAbort = false;
    const hanging = {
      specificationVersion: "v4", provider: "gemini", modelId: "slow", supportedUrls: {}, doGenerate: vi.fn(),
      doStream: vi.fn(async (o: { abortSignal?: AbortSignal }) => ({
        stream: new ReadableStream<LanguageModelV4StreamPart>({
          start(c) {
            o.abortSignal?.addEventListener("abort", () => {
              sawAbort = true;
              c.error(Object.assign(new Error("aborted"), { name: "AbortError" }));
            });
          },
        }),
      })),
    } as unknown as LanguageModelV4;
    const b = model("gemini", { parts: text("next model") });
    const onFallback = vi.fn();
    const r = await new FallbackModel(hanging, b.m, onFallback, 30).doStream(opts);
    expect(await collect(r.stream)).toBe("next model");
    expect(sawAbort).toBe(true);
    expect(onFallback).toHaveBeenCalledWith(expect.objectContaining({ code: "TIMEOUT" }));
  });

  it("never falls back when the caller aborted", async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const a = model("gemini", { throws: Object.assign(new Error("aborted"), { name: "AbortError" }) });
    const b = model("gemini", { parts: text("should not run") });
    await expect(new FallbackModel(a.m, b.m, () => {}, 30).doStream({ prompt: [], abortSignal: ctrl.signal } as never)).rejects.toThrow();
    expect(b.doStream).not.toHaveBeenCalled();
  });

  it("chains through several models until one answers", async () => {
    const q = { name: "AI_APICallError", statusCode: 429, message: "quota exceeded", responseBody: "exceeded your current quota" };
    const a = model("m1", { throws: q });
    const b = model("m2", { throws: { name: "AI_APICallError", statusCode: 503 } });
    const c = model("m3", { parts: text("third") });
    const r = await new FallbackModel(a.m, new FallbackModel(b.m, c.m, () => {}), () => {}).doStream(opts);
    expect(await collect(r.stream)).toBe("third");
  });

  it("with cooldown, skips a model that just ran out of quota", async () => {
    resetCooldowns();
    const q = { name: "AI_APICallError", statusCode: 429, message: "x", responseBody: "exceeded your current quota" };
    const a = model("cool", { throws: q });
    const b = model("next", { parts: text("ok") });
    const chain = new FallbackModel(a.m, b.m, () => {}, 0, true);
    await collect((await chain.doStream(opts)).stream);
    expect(isCoolingDown("cool-model")).toBe(true);
    await collect((await chain.doStream(opts)).stream);
    expect(a.doStream).toHaveBeenCalledTimes(1); // second call went straight to the next model
    expect(b.doStream).toHaveBeenCalledTimes(2);
    resetCooldowns();
  });
});
