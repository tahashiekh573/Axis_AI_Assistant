import { describe, expect, it } from "vitest";
import { toModelMessages, type StoredMessage } from "./agent";

describe("toModelMessages", () => {
  const big = "x".repeat(5000);
  const messages: StoredMessage[] = [
    { id: "1", role: "user", content_text: "Schedule a meeting", parts: [] },
    {
      id: "2",
      role: "assistant",
      content_text: "Proposed and waiting for your approval.",
      parts: [
        { type: "tool-search_contacts", state: "output-available", input: { query: "Ahmed" }, output: { ok: true, matches: [{ id: "c01", note: big }] } },
        { type: "tool-create_meeting", state: "output-available", input: { title: "T", description: big }, output: { ok: true, step_ref: "s1", resolved: { note: big } } },
        { type: "tool-create_reminder", state: "output-available", input: {}, output: { ok: false, error: { code: "INVALID_REFERENCE" } } },
      ],
    },
  ];

  it("keeps read results as short excerpts and staged steps as one-line notes", () => {
    const out = toModelMessages(messages);
    expect(out).toHaveLength(2);
    const text = String(out[1].content);
    expect(text).toContain("search_contacts(");
    expect(text).toContain("create_meeting -> staged s1");
    expect(text).toContain("create_reminder -> error INVALID_REFERENCE");
    expect(text).toContain("Proposed and waiting for your approval.");
    expect(text.length).toBeLessThan(900);
  });
});

describe("runAgentTurn provider errors", () => {
  it("reports the original quota error, not the generic 'no output' error that follows it", async () => {
    const { APICallError } = await import("@ai-sdk/provider");
    const { MockLanguageModelV4 } = await import("ai/test");
    const { runAgentTurn } = await import("./agent");
    const { classifyProviderError } = await import("./providers/errors");
    const quota = new APICallError({
      message: "You exceeded your current quota",
      url: "https://example.invalid",
      requestBodyValues: {},
      statusCode: 429,
      responseBody: '{"error":{"code":429,"status":"RESOURCE_EXHAUSTED","message":"You exceeded your current quota"}}',
      isRetryable: false,
    });
    const model = new MockLanguageModelV4({ doStream: async () => { throw quota; } });
    const seen: unknown[] = [];
    const result = runAgentTurn({
      model,
      provider: "gemini",
      userName: "Test",
      ctx: { token: "t", userId: "u", conversationId: "c", turnId: "x" },
      state: { clock: { mode: "demo_reference_clock", now: "2030-04-15T09:00:00+05:00", weekday: "Monday", timezone: "Asia/Karachi" }, plans: [], recent_messages: [{ id: "1", role: "user", content_text: "hi", parts: [] }], omitted_message_count: 0, card_extractions: [] },
      preferences: [],
      onProviderError: (e) => seen.push(e),
    });
    await expect(result.text).rejects.toThrow();
    expect(seen.length).toBeGreaterThan(0);
    expect(classifyProviderError(seen[0]).code).toBe("QUOTA_EXHAUSTED");
  });
});
