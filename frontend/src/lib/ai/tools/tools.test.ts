import { generateText, isStepCount } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Fake backend: staging assigns refs s1, s2, ... in ARRIVAL order (like the real backend), and the
// first request is the slowest, so without serialisation the arrival order would differ from call order.
const arrivals: string[] = [];
let inFlight = 0;
let maxInFlight = 0;
vi.mock("@/lib/server/backend", () => ({
  BackendError: class BackendError extends Error {},
  backendFetch: vi.fn(async (path: string, init: { body?: { tool?: string } }) => {
    if (path !== "/action-plans/stage") return {};
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    const tool = init.body?.tool ?? "?";
    await new Promise((r) => setTimeout(r, tool === "create_meeting" ? 40 : 1));
    arrivals.push(tool);
    inFlight -= 1;
    return { step_ref: `s${arrivals.length}`, status: "PROPOSED" };
  }),
}));

const { buildTools } = await import("./index");
const { createScriptedMockModel } = await import("../providers/mock");

describe("parallel staging", () => {
  beforeEach(() => {
    arrivals.length = 0;
    inFlight = 0;
    maxInFlight = 0;
  });

  it("stages tool calls from one response one at a time, in call order, so refs match", async () => {
    const model = createScriptedMockModel([
      {
        type: "tool-calls",
        calls: [
          { toolName: "create_meeting", input: { title: "Sync", start: "2030-04-16T16:00:00+05:00", attendee_contact_ids: ["c01"] } },
          { toolName: "create_reminder", input: { title: "Sync", relative_to_step: "s1", offset_minutes: -60 } },
          { toolName: "draft_email", input: { subject: "Hi", body: "Hello", to_contact_id: "c01", related_step_ref: "s1" } },
        ],
      },
      { type: "text", text: "Proposed." },
    ]);
    const r = await generateText({
      model,
      messages: [{ role: "user", content: "x" }],
      tools: buildTools({ token: "t", userId: "u", conversationId: "c", turnId: "turn" }),
      stopWhen: isStepCount(3),
    });
    expect(r.steps).toHaveLength(2); // one model call staged all three actions
    expect(arrivals).toEqual(["create_meeting", "create_reminder", "draft_email"]);
    expect(maxInFlight).toBe(1);
    const refs = r.steps[0].toolResults.map((t) => (t.output as { step_ref: string }).step_ref);
    expect(refs).toEqual(["s1", "s2", "s3"]);
  });

  it("keeps the queue going after a failed staging call", async () => {
    const tools = buildTools({ token: "t", userId: "u", conversationId: "c", turnId: "turn" });
    const { backendFetch } = await import("@/lib/server/backend");
    vi.mocked(backendFetch).mockRejectedValueOnce(new Error("boom"));
    const exec = (name: "create_task", input: { title: string }) =>
      tools[name].execute!(input, { toolCallId: name, messages: [], context: {} } as never) as Promise<{ ok: boolean }>;
    const [a, b] = await Promise.all([exec("create_task", { title: "a" }), exec("create_task", { title: "b" })]);
    expect(a.ok).toBe(false);
    expect(b.ok).toBe(true);
  });
});

describe("model-facing tool schemas", () => {
  it("do not offer a user id or update_preference (save_preference updates)", () => {
    const tools = buildTools({ token: "t", userId: "u", conversationId: "c", turnId: "turn" });
    expect(Object.keys(tools)).not.toContain("update_preference");
    expect(JSON.stringify(Object.values(tools).map((t) => t.inputSchema))).not.toMatch(/user_?id/i);
  });
});
