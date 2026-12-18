/**
 * Deterministic MOCK provider.
 *
 * - `createNoticeMockModel()` is used by the app when no live provider is
 *   configured: it never pretends to understand the request; it returns a clearly
 *   labelled notice.
 * - `createScriptedMockModel()` replays a fixed script of tool calls/text. It is
 *   used only by automated tests to exercise the real tool → backend → database
 *   plumbing without network calls. Scripted runs say nothing about model quality.
 * - `mockEmbedding()` is a deterministic hashed bag-of-words vector (lexical, not
 *   semantic). It lives in its own embedding space ("mock/hash-bow-v1/256").
 */
import { createHash } from "node:crypto";
import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4Content,
  LanguageModelV4GenerateResult,
  LanguageModelV4StreamPart,
} from "@ai-sdk/provider";

export const MOCK_LABEL = "MOCK PROVIDER — not a real AI model";
export const MOCK_EMBEDDING = { provider: "mock" as const, model: "hash-bow-v1", dimensions: 256 };

export type ScriptStep =
  | { type: "text"; text: string }
  | { type: "tool-calls"; calls: Array<{ toolName: string; input: Record<string, unknown> }> };

const usage = (input: number, output: number) => ({
  inputTokens: { total: input, noCache: input, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: output, text: output, reasoning: 0 },
});

function stepToResult(step: ScriptStep, callIndex: number): LanguageModelV4GenerateResult {
  if (step.type === "text") {
    return {
      content: [{ type: "text", text: step.text }],
      finishReason: { unified: "stop", raw: "stop" },
      usage: usage(0, 0),
      warnings: [],
    } as LanguageModelV4GenerateResult;
  }
  const content: LanguageModelV4Content[] = step.calls.map((c, i) => ({
    type: "tool-call",
    toolCallId: `mock-call-${callIndex}-${i}`,
    toolName: c.toolName,
    input: JSON.stringify(c.input),
  }));
  return {
    content,
    finishReason: { unified: "tool-calls", raw: "tool_calls" },
    usage: usage(0, 0),
    warnings: [],
  } as LanguageModelV4GenerateResult;
}

function resultToStream(result: LanguageModelV4GenerateResult): ReadableStream<LanguageModelV4StreamPart> {
  const parts: LanguageModelV4StreamPart[] = [{ type: "stream-start", warnings: [] }];
  for (const c of result.content) {
    if (c.type === "text") {
      parts.push({ type: "text-start", id: "t0" }, { type: "text-delta", id: "t0", delta: c.text }, { type: "text-end", id: "t0" });
    } else if (c.type === "tool-call") {
      parts.push(c);
    }
  }
  parts.push({ type: "finish", usage: result.usage, finishReason: result.finishReason });
  return new ReadableStream({
    start(controller) {
      for (const p of parts) controller.enqueue(p);
      controller.close();
    },
  });
}

class ScriptedMockModel implements LanguageModelV4 {
  readonly specificationVersion = "v4" as const;
  readonly provider = "mock";
  readonly supportedUrls = {};
  private i = 0;
  readonly calls: LanguageModelV4CallOptions[] = [];
  constructor(
    readonly modelId: string,
    private script: (opts: LanguageModelV4CallOptions, index: number) => ScriptStep,
  ) {}
  async doGenerate(opts: LanguageModelV4CallOptions) {
    this.calls.push(opts);
    const idx = this.i++;
    return stepToResult(this.script(opts, idx), idx);
  }
  async doStream(opts: LanguageModelV4CallOptions) {
    const result = await this.doGenerate(opts);
    return { stream: resultToStream(result) };
  }
}

/** Replays `steps` in order (one per model call); after the script ends it returns a final text. */
export function createScriptedMockModel(steps: ScriptStep[], modelId = "scripted-mock") {
  return new ScriptedMockModel(modelId, (_opts, index) => steps[index] ?? { type: "text", text: "[mock] done" });
}

export function createNoticeMockModel(reason: string) {
  return new ScriptedMockModel("notice-mock", () => ({
    type: "text",
    text:
      `**${MOCK_LABEL}.** ${reason}\n\n` +
      "I cannot understand or act on requests in this mode, and nothing was executed. " +
      "Add a Gemini or OpenAI API key to the `.env` file in the project root (see docs/ai-provider-guide.md), " +
      "restart the app, and verify it on the Settings page. You can still use the Contacts, Calendar, Memory " +
      "and Knowledge pages directly.",
  }));
}

/** Deterministic hashed bag-of-words embedding. Matches backend/tests/conftest.py:hash_embed. */
export function mockEmbedding(text: string, dims = MOCK_EMBEDDING.dimensions): number[] {
  const v = new Array<number>(dims).fill(0);
  for (const tok of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    const h = BigInt("0x" + createHash("sha256").update(tok).digest("hex"));
    const idx = Number(h % BigInt(dims));
    v[idx] += (h >> BigInt(8)) % BigInt(2) === BigInt(1) ? 1 : -1;
  }
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / n);
}
