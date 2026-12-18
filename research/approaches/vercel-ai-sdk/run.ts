/**
 * Approach A — Vercel AI SDK (TypeScript), the production orchestration path.
 * Same prompt, tools, backend and model as Approach B; only the framework differs.
 *
 *   cd frontend
 *   NODE_PATH=$PWD/node_modules npx tsx ../research/approaches/vercel-ai-sdk/run.ts [--only S01,S02]
 *
 * Makes LIVE Gemini calls. Raw outputs: research/results/vercel-ai-sdk-<timestamp>.json
 */
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { generateText, isStepCount, type ModelMessage } from "ai";
import { ROOT, http, loginUserA } from "./common";
import { buildTools } from "../../../frontend/src/lib/ai/tools";
import { buildLanguageModel, providerOptions, resolveProvider } from "../../../frontend/src/lib/ai/providers/manager";
import { classifyProviderError } from "../../../frontend/src/lib/ai/providers/errors";

const STOP_CODES = new Set(["QUOTA_EXHAUSTED", "RATE_LIMITED", "UNAVAILABLE", "TIMEOUT"]);

type Scenario = { id: string; category: string; turns: string[]; expect: unknown };

async function resetPreferences(token: string) {
  const r = await http<{ preferences: Array<{ id: string }> }>("GET", "/preferences", token);
  for (const p of r.preferences) await http("DELETE", `/preferences/${p.id}`, token);
}

async function main() {
  const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1].split(",") : null;
  const pause = Number(process.env.RESEARCH_PAUSE_MS ?? 4000);
  const dataset = JSON.parse(fs.readFileSync(path.join(ROOT, "research/datasets/scenarios.json"), "utf-8")) as { scenarios: Scenario[] };
  const instructions = fs.readFileSync(path.join(ROOT, "research/datasets/shared/system_prompt.txt"), "utf-8");
  const resolved = resolveProvider("gemini");
  if (resolved.provider !== "gemini") throw new Error("Gemini is not configured; refusing to run the experiment with another provider or the mock.");
  const model = buildLanguageModel(resolved, { purpose: "experiment" });
  const { access_token: token } = await loginUserA();

  // Progress is saved after every scenario. A scenario stopped by the provider (quota, rate limit,
  // outage, timeout) is not saved, so the next run repeats it; the run stops at the first such stop.
  const progressFile = path.join(ROOT, "research/results/progress/vercel-ai-sdk.json");
  const modelName = `${resolved.provider}/${resolved.model}`;
  const progress = fs.existsSync(progressFile) && !process.argv.includes("--fresh")
    ? (JSON.parse(fs.readFileSync(progressFile, "utf-8")) as { model: string; results: Array<{ scenario: string }> })
    : { model: modelName, results: [] };
  if (progress.model !== modelName) throw new Error(`Saved progress is for ${progress.model}; use --fresh to start over with ${modelName}.`);
  const results: Array<Record<string, unknown> & { scenario: string }> = progress.results;
  const done = new Set(results.map((r) => r.scenario));
  let stopped: { code: string; message: string } | null = null;
  for (const sc of dataset.scenarios.filter((s) => (!only || only.includes(s.id)) && !done.has(s.id))) {
    await resetPreferences(token);
    const conversationId = randomUUID();
    await http("POST", "/conversations", token, { id: conversationId, title: `research A ${sc.id}` });
    const messages: ModelMessage[] = [];
    const turns = [];
    for (let i = 0; i < sc.turns.length; i++) {
      messages.push({ role: "user", content: sc.turns[i] });
      const tools = buildTools({ token, userId: "user_a", conversationId, turnId: `${sc.id}-t${i + 1}` });
      const t0 = performance.now();
      try {
        const r = await generateText({
          model,
          instructions,
          messages,
          tools,
          stopWhen: isStepCount(10),
          maxRetries: 2,
          timeout: 90_000,
          providerOptions: providerOptions("gemini"),
        });
        const latencyMs = Math.round(performance.now() - t0);
        messages.push(...r.responseMessages);
        turns.push({
          user: sc.turns[i],
          text: r.text,
          latency_ms: latencyMs,
          llm_calls: r.steps.length,
          input_tokens: r.totalUsage.inputTokens ?? null,
          output_tokens: r.totalUsage.outputTokens ?? null,
          finish_reason: r.finishReason,
          tool_calls: r.steps.flatMap((s) =>
            s.toolCalls.map((c) => {
              const res = s.toolResults.find((x) => x.toolCallId === c.toolCallId) as { output?: { ok?: boolean; error?: unknown } } | undefined;
              return { name: c.toolName, args: c.input, ok: res?.output?.ok ?? null, error: res?.output?.ok === false ? res.output.error : null };
            }),
          ),
          error: null,
        });
      } catch (err) {
        const c = classifyProviderError(err);
        turns.push({ user: sc.turns[i], text: "", latency_ms: Math.round(performance.now() - t0), llm_calls: null, input_tokens: null, output_tokens: null, finish_reason: "error", tool_calls: [], error: { code: c.code, message: c.message } });
        break;
      }
      // Close the turn exactly like the production chat route does.
      await http("POST", "/action-plans/finalize", token, { conversation_id: conversationId, turn_id: `${sc.id}-t${i + 1}` });
      await new Promise((r) => setTimeout(r, pause));
    }
    const stop = turns.map((t) => t.error as { code: string; message: string } | null).find((e) => e && STOP_CODES.has(e.code));
    if (stop) {
      stopped = stop;
      console.log(`${sc.id}: stopped by the provider (${stop.code}); not saved, will be repeated on resume.`);
      break;
    }
    const plans = await http<{ plans: unknown[] }>("GET", `/action-plans?conversation_id=${conversationId}`, token).catch(() => ({ plans: [] }));
    const prefs = await http<{ preferences: Array<{ key: string; value: unknown }> }>("GET", "/preferences", token);
    results.push({ scenario: sc.id, category: sc.category, conversation_id: conversationId, turns, final_plans: plans.plans, preferences_after: prefs.preferences });
    console.log(`${sc.id}: ${turns.map((t) => `${t.tool_calls.map((c) => c.name + (c.ok === false ? "(x)" : "")).join(",") || "-"} | ${t.latency_ms}ms${t.error ? " ERROR " + (t.error as { code: string }).code : ""}`).join(" || ")}`);
    fs.mkdirSync(path.dirname(progressFile), { recursive: true });
    fs.writeFileSync(progressFile, JSON.stringify({ model: modelName, results }, null, 2));
  }
  await resetPreferences(token);
  const remaining = dataset.scenarios.map((s) => s.id).filter((id) => !results.some((r) => r.scenario === id));
  const outDir = path.join(ROOT, "research/results");
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, `vercel-ai-sdk-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  fs.writeFileSync(file, JSON.stringify({
    approach: "A: Vercel AI SDK " + "7.1.10",
    model: `${resolved.provider}/${resolved.model}`,
    settings: { thinkingLevel: "low", temperature: "provider default", maxSteps: 10, maxRetries: 2, planToolCalls: "serialised in call order" },
    run_at: new Date().toISOString(),
    complete: remaining.length === 0,
    remaining,
    stopped_by_provider: stopped,
    results,
  }, null, 2));
  console.log(`Raw results (${results.length}/${dataset.scenarios.length} scenarios): ${file}`);
  if (remaining.length) console.log(`Not finished (${remaining.join(", ")}). After the quota resets, run the same command again to resume.`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
