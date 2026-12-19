/**
 * Shared agent turn (Vercel AI SDK). Used by the chat route (streaming UI) and by
 * the research/evaluation harness (headless), so both measure the same code.
 */
import { isStepCount, streamText, type ModelMessage } from "ai";
import type { LanguageModelV4 } from "@ai-sdk/provider";
import { backendFetch } from "@/lib/server/backend";
import { serverEnv, type ProviderId } from "@/lib/server/env";
import { buildInstructions, relevantCategories, type ClockInfo, type PlanState, type Preference } from "./prompts/system";
import { providerOptions } from "./providers/manager";
import { buildTools, type ToolContext } from "./tools";
import { detectSpeechLang } from "@/lib/speech/text";

export type StoredMessage = {
  id: string;
  role: "user" | "assistant";
  content_text: string;
  parts: Array<Record<string, unknown>>;
};

export type ConversationState = {
  clock: ClockInfo;
  plans: PlanState[];
  recent_messages: StoredMessage[];
  omitted_message_count: number;
  card_extractions: Array<Record<string, unknown>>;
};

/**
 * Converts persisted messages into compact, provider-neutral model messages.
 * Previous tool activity is summarised as text (tool name + key results) rather than
 * replayed as provider-specific tool-call messages; the structured plan state carries
 * the authoritative facts. This keeps context bounded and safe to switch providers.
 */
const PLAN_TOOLS = new Set([
  "create_contact", "create_meeting", "update_meeting", "create_task", "create_reminder", "draft_email",
  "revise_planned_action", "cancel_planned_action",
]);

export function toModelMessages(messages: StoredMessage[]): ModelMessage[] {
  const out: ModelMessage[] = [];
  for (const m of messages) {
    if (m.role === "user") {
      const text = m.content_text?.trim();
      if (text) out.push({ role: "user", content: text });
      continue;
    }
    const toolLines: string[] = [];
    for (const p of m.parts ?? []) {
      const type = String(p.type ?? "");
      if (!type.startsWith("tool-") || p.state !== "output-available") continue;
      const name = type.slice(5);
      const out = (p.output ?? {}) as { ok?: boolean; step_ref?: string; error?: { code?: string } };
      if (PLAN_TOOLS.has(name)) {
        // The plan block in the instructions carries the authoritative state of staged steps.
        toolLines.push(`${name} -> ${out.ok === false ? `error ${out.error?.code ?? ""}` : `staged ${out.step_ref ?? ""}`}`.trim());
      } else {
        toolLines.push(`${name}(${JSON.stringify(p.input ?? {}).slice(0, 200)}) -> ${JSON.stringify(p.output ?? null).slice(0, 400)}`);
      }
    }
    const text = m.content_text?.trim() ?? "";
    const combined = [toolLines.length ? `[tool log]\n${toolLines.join("\n")}` : "", text].filter(Boolean).join("\n");
    if (combined) out.push({ role: "assistant", content: combined });
  }
  return out;
}

/** The language of the user's latest message (English, Roman Urdu or Urdu script). */
export function replyLanguageOf(messages: StoredMessage[]) {
  const users = messages.filter((m) => m.role === "user").map((m) => m.content_text?.trim() ?? "").filter(Boolean);
  const last = users.at(-1);
  if (!last) return undefined;
  const lang = detectSpeechLang(last);
  // A very short answer ("Husnain", "ok", "3 PM") carries no language signal: keep the language of the conversation.
  if (lang === "en" && last.split(/\s+/).length <= 3 && users.length > 1) {
    const prev = detectSpeechLang(users.at(-2)!);
    if (prev !== "en") return prev;
  }
  return lang;
}

export async function loadTurnContext(token: string, conversationId: string, latestUserText: string, extractionIds: string[] = []) {
  const q = new URLSearchParams({ recent: "12" });
  for (const id of extractionIds) q.append("extraction_ids", id);
  const [state, prefs] = await Promise.all([
    backendFetch<ConversationState>(`/conversations/${conversationId}/state?${q}`, { auth: { token } }),
    backendFetch<{ preferences: Preference[] }>("/preferences", { auth: { token } }),
  ]);
  const cats = relevantCategories(latestUserText);
  const preferences = prefs.preferences.filter((p) => cats.includes(p.key.split(".")[0]));
  return { state, preferences };
}

/**
 * True when the latest user message clearly asks for an action (create / schedule / remind / draft / save ...).
 * Used to require at least one tool call on the first step, so the model cannot claim "done" without acting.
 */
const ACTION_RE = new RegExp(
  [
    "\\b(schedule|reschedule|book|set ?up|arrange|add|create|remind|draft|save (this|the|a|my)|make (a|an)|move|cancel|delete|forget|put)\\b",
    "\\b(bana ?do|banado|bnado|bana ?dein|bana ?dain|laga ?do|lagado|laga ?dein|rakh ?do|rakhdo|rakh ?dein|kar ?do|kardo|kr ?do|krdo|kar ?dein|kardein|likh ?do|likh ?dein|bhej ?do|save kar|yaad dila|draft kar|schedule kar|schedule kr)\\b",
    "(بنا دیں|بنا دو|لگا دیں|لگا دو|رکھ دیں|رکھ دو|کر دیں|کر دو|لکھ دیں|لکھ دو|یاد دلا|محفوظ کر)",
  ].join("|"),
  "i",
);
export function isActionRequest(text: string | undefined): boolean {
  return !!text && ACTION_RE.test(text);
}

export function runAgentTurn(input: {
  model: LanguageModelV4;
  provider: ProviderId;
  userName: string;
  ctx: ToolContext;
  state: ConversationState;
  preferences: Preference[];
  abortSignal?: AbortSignal;
  /** Receives the ORIGINAL provider error (quota, outage, ...) before any generic follow-up error. */
  onProviderError?: (error: unknown) => void;
}) {
  const env = serverEnv();
  const instructions = buildInstructions({
    userName: input.userName,
    clock: input.state.clock,
    preferences: input.preferences,
    plans: input.state.plans.filter((p) => p.status !== "DRAFT").slice(0, 6),
    cardExtractions: input.state.card_extractions,
    omittedMessages: input.state.omitted_message_count,
    replyLanguage: replyLanguageOf(input.state.recent_messages),
  });
  const tools = buildTools(input.ctx);
  const lastUser = [...input.state.recent_messages].reverse().find((m) => m.role === "user")?.content_text;
  const mustAct = isActionRequest(lastUser);
  return streamText({
    model: input.model,
    instructions,
    messages: toModelMessages(input.state.recent_messages),
    tools,
    stopWhen: isStepCount(env.maxAgentSteps), // bounded tool loop
    // An action request must start with a tool call (search, check or stage); later steps are free to answer.
    prepareStep: ({ stepNumber }) => (mustAct && stepNumber === 0 ? { toolChoice: "required" } : undefined),
    maxRetries: 1, // the model chain already fails over between models; one SDK retry on top
    // totalMs bounds the whole multi-step turn; firstChunkMs fails fast (per step) when the
    // provider accepts the request but never starts streaming, instead of hanging until totalMs.
    timeout: { totalMs: env.chatTimeoutMs, firstChunkMs: env.chatFirstChunkTimeoutMs },
    // No temperature override: Gemini 3.x recommends its default, and GPT-6 reasoning models ignore it.
    providerOptions: providerOptions(input.provider),
    abortSignal: input.abortSignal,
    onError: ({ error }) => input.onProviderError?.(error),
  });
}
