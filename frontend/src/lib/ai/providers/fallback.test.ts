import { describe, expect, it, vi } from "vitest";
import type { LanguageModelV4, LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { FallbackModel } from "./wrappers";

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
});
