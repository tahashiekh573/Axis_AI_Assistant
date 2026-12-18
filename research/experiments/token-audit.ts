/**
 * Token audit: exact request size of every model call in a scripted conversation, measured with
 * Gemini's countTokens endpoint. NO generateContent request is made, so it uses no generation quota.
 *
 * It runs the PRODUCTION turn code (loadTurnContext + runAgentTurn, the same functions the
 * /api/chat route uses) against the real backend as user-a. Only the model is replaced: the
 * Gemini provider gets a fetch that (1) forwards the exact request body to countTokens and
 * (2) answers with the next scripted response (tool calls or final text). The script stands in for
 * model behaviour, so this measures request SIZE per call, not how many calls a real model makes.
 *
 *   cd frontend
 *   NODE_PATH=$PWD/node_modules npx tsx ../research/experiments/token-audit.ts --script baseline|parallel --label <name>
 *
 * Writes research/results/token-audit-<label>-<timestamp>.json and prints a table.
 * Needs GOOGLE_GENERATIVE_AI_API_KEY (countTokens only) and the backend on :8000.
 */
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { ROOT, http, loginUserA } from "../approaches/vercel-ai-sdk/common";
import { loadTurnContext, runAgentTurn } from "../../frontend/src/lib/ai/agent";

type Outputs = Record<string, unknown>;
type Call = { name: string; args: (o: Outputs) => Record<string, unknown> };
type Step = Call[] | { text: string };
type Turn = { user: string; steps: Step[] };

const MODEL = process.env.GEMINI_CHAT_MODEL || "gemini-3.8-flash";
const KEY = process.env.GOOGLE_GENERATIVE_AI_API_KEY ?? "";
const TOMORROW = "2030-04-16";

const ahmed = (o: Outputs) => ((o.search_contacts as { matches: Array<{ id: string }> }).matches[0].id);
const planId = (o: Outputs) => String((o.create_meeting as { plan_id?: string } | undefined)?.plan_id ?? "");

/** Turn 1 as observed live on 2026-12-17 (6 calls), then a correction and a policy question. */
const BASELINE: Turn[] = [
  {
    user: "Schedule a meeting with Ahmed Raza tomorrow at 4 PM, prepare a follow-up message to him and remind me one hour before the meeting.",
    steps: [
      [{ name: "search_contacts", args: () => ({ query: "Ahmed Raza" }) }],
      [{ name: "check_calendar_availability", args: (o) => ({ date: TOMORROW, attendee_contact_ids: [ahmed(o)] }) }],
      [{ name: "create_meeting", args: (o) => ({ title: "Meeting with Ahmed Raza", start: `${TOMORROW}T16:00:00+05:00`, attendee_contact_ids: [ahmed(o)] }) }],
      [{ name: "create_reminder", args: () => ({ title: "Meeting with Ahmed Raza", relative_to_step: "s1", offset_minutes: -60 }) }],
      [{ name: "draft_email", args: (o) => ({ subject: "Follow-up", body: "Hi Ahmed, following up on our meeting.", to_contact_id: ahmed(o), related_step_ref: "s1" }) }],
      { text: "I've proposed the meeting for tomorrow at 4 PM; it is waiting for your approval. A reminder and a draft are included." },
    ],
  },
  {
    user: "Make it 5 PM.",
    steps: [
      [{ name: "revise_planned_action", args: (o) => ({ plan_id: o.__plan_id as string, step_ref: "s1", changes: { start: `${TOMORROW}T17:00:00+05:00` } }) }],
      { text: "Updated to 5 PM (version 2); please approve again." },
    ],
  },
  {
    user: "What is our policy for scheduling external client meetings?",
    steps: [
      [{ name: "search_knowledge_base", args: () => ({ query: "external client meeting scheduling policy" }) }],
      { text: "External client meetings are 30 minutes, weekdays 10:00-16:00 [external_meetings_v2.txt v2.0 §1]." },
    ],
  },
];

/** Same requests, but the three write actions are staged in ONE parallel response, without the redundant availability check. */
const PARALLEL: Turn[] = [
  {
    user: BASELINE[0].user,
    steps: [
      [{ name: "search_contacts", args: () => ({ query: "Ahmed Raza" }) }],
      [
        { name: "create_meeting", args: (o) => ({ title: "Meeting with Ahmed Raza", start: `${TOMORROW}T16:00:00+05:00`, attendee_contact_ids: [ahmed(o)] }) },
        { name: "create_reminder", args: () => ({ title: "Meeting with Ahmed Raza", relative_to_step: "s1", offset_minutes: -60 }) },
        { name: "draft_email", args: (o) => ({ subject: "Follow-up", body: "Hi Ahmed, following up on our meeting.", to_contact_id: ahmed(o), related_step_ref: "s1" }) },
      ],
      BASELINE[0].steps[5],
    ],
  },
  BASELINE[1],
  BASELINE[2],
];

/** Latest output per tool name found in the request's functionResponse parts. */
function outputsFrom(contents: Array<{ parts?: Array<Record<string, unknown>> }>): Outputs {
  const o: Outputs = {};
  for (const c of contents) for (const p of c.parts ?? []) {
    const fr = p.functionResponse as { name: string; response: { content?: unknown } & Record<string, unknown> } | undefined;
    if (fr) o[fr.name] = fr.response.content ?? fr.response;
  }
  return o;
}

async function countTokens(req: Record<string, unknown>): Promise<number> {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:countTokens`, {
    method: "POST",
    headers: { "x-goog-api-key": KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ generateContentRequest: { model: `models/${MODEL}`, ...req } }),
  });
  const j = (await res.json()) as { totalTokens?: number; error?: { message: string } };
  if (!res.ok || j.totalTokens === undefined) throw new Error(`countTokens failed: ${res.status} ${j.error?.message ?? ""}`);
  return j.totalTokens;
}

async function main() {
  const arg = (n: string) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : undefined);
  const scriptName = arg("--script") ?? "baseline";
  const label = arg("--label") ?? scriptName;
  const script = scriptName === "parallel" ? PARALLEL : BASELINE;
  if (!KEY) throw new Error("GOOGLE_GENERATIVE_AI_API_KEY is not set (needed for countTokens only).");

  const { access_token: token, user } = await loginUserA();
  const conversationId = randomUUID();
  await http("POST", "/conversations", token, { id: conversationId, title: `token audit ${label}` });

  const rows: Array<Record<string, unknown>> = [];
  let queue: Step[] = [];
  let turnNo = 0;
  let stepNo = 0;
  let carriedPlanId = "";

  const fakeFetch = async (_url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown> & { contents: Array<{ parts?: Array<Record<string, unknown>> }> };
    const full = await countTokens({ contents: body.contents, systemInstruction: body.systemInstruction, tools: body.tools });
    const probe = [{ role: "user", parts: [{ text: "." }] }];
    const [system, tools] = stepNo === 0
      ? await Promise.all([countTokens({ contents: probe, systemInstruction: body.systemInstruction }), countTokens({ contents: probe, tools: body.tools })])
      : [null, null];
    stepNo += 1;
    rows.push({ turn: turnNo, call: stepNo, input_tokens: full, system_tokens: system, tool_schema_tokens: tools });
    const outputs = outputsFrom(body.contents);
    if (planId(outputs)) carriedPlanId = planId(outputs);
    outputs.__plan_id = carriedPlanId;
    const step = queue.shift();
    if (!step) throw new Error("script exhausted");
    const parts = Array.isArray(step) ? step.map((c) => ({ functionCall: { name: c.name, args: c.args(outputs) } })) : [{ text: step.text }];
    const chunk = { candidates: [{ content: { role: "model", parts }, finishReason: "STOP", index: 0 }], usageMetadata: { promptTokenCount: full, candidatesTokenCount: 10, totalTokenCount: full + 10 } };
    return new Response(`data: ${JSON.stringify(chunk)}\n\n`, { headers: { "Content-Type": "text/event-stream" } });
  };
  const model = createGoogleGenerativeAI({ apiKey: "not-used-by-fake-fetch", fetch: fakeFetch as typeof fetch })(MODEL);

  for (const turn of script) {
    turnNo += 1;
    stepNo = 0;
    queue = [...turn.steps];
    const turnId = randomUUID();
    await http("POST", `/conversations/${conversationId}/messages`, token, { id: randomUUID(), role: "user", content_text: turn.user, parts: [{ type: "text", text: turn.user }] });
    const { state, preferences } = await loadTurnContext(token, conversationId, turn.user);
    const result = runAgentTurn({ model, provider: "gemini", userName: user.display_name, ctx: { token, userId: user.id, conversationId, turnId }, state, preferences });
    const steps = await result.steps;
    const text = await result.text;
    const parts: Array<Record<string, unknown>> = [];
    for (const s of steps) for (const r of s.toolResults) parts.push({ type: `tool-${r.toolName}`, toolCallId: r.toolCallId, state: "output-available", input: r.input, output: r.output });
    if (text) parts.push({ type: "text", text });
    await http("POST", "/action-plans/finalize", token, { conversation_id: conversationId, turn_id: turnId });
    await http("POST", `/conversations/${conversationId}/messages`, token, { id: randomUUID(), role: "assistant", content_text: text, parts });
    const failed = steps.flatMap((s) => s.toolResults).filter((r) => (r.output as { ok?: boolean })?.ok === false);
    if (failed.length) console.warn(`turn ${turnNo}: tool errors: ${failed.map((f) => `${f.toolName}: ${JSON.stringify((f.output as { error?: unknown }).error)}`).join("; ")}`);
  }
  // Leave no pending plan behind.
  const plans = await http<{ plans: Array<{ id: string; status: string }> }>("GET", `/action-plans?conversation_id=${conversationId}`, token);
  for (const p of plans.plans) if (p.status === "PENDING_APPROVAL") await http("POST", `/action-plans/${p.id}/cancel`, token).catch(() => {});

  const perTurn = [...new Set(rows.map((r) => r.turn as number))].map((t) => {
    const r = rows.filter((x) => x.turn === t);
    return { turn: t, calls: r.length, input_tokens: r.reduce((a, x) => a + (x.input_tokens as number), 0) };
  });
  const out = {
    label, script: scriptName, model: MODEL, measured_at: new Date().toISOString(), method: "Gemini countTokens on the exact request bodies built by the AI SDK; scripted responses",
    calls: rows, per_turn: perTurn, total_input_tokens: perTurn.reduce((a, x) => a + x.input_tokens, 0), total_calls: rows.length,
  };
  const dir = path.join(ROOT, "research/results");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `token-audit-${label}-${out.measured_at.replace(/[:.]/g, "-")}.json`);
  fs.writeFileSync(file, JSON.stringify(out, null, 2));
  console.table(rows);
  console.table(perTurn);
  console.log(`total: ${out.total_calls} calls, ${out.total_input_tokens} input tokens -> ${path.relative(ROOT, file)}`);
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
