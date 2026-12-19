/**
 * POST /api/help — the floating "Axis Helper" robot.
 *
 * Answers questions about the application itself (no tools, no access to user data).
 * Uses the same model chain as the assistant (same-key Gemini fallbacks). If every model
 * fails (quota, outage, timeout) it answers from the built-in guide instead of erroring.
 */
import { randomUUID } from "node:crypto";
import { createUIMessageStream, createUIMessageStreamResponse, streamText, type ModelMessage } from "ai";
import { z } from "zod";
import { buildHelpInstructions, localAnswer } from "@/lib/ai/help/knowledge";
import { detectSpeechLang } from "@/lib/speech/text";
import { buildLanguageModel, providerOptions, resolveProvider, selectedProvider } from "@/lib/ai/providers/manager";
import { BackendError } from "@/lib/server/backend";
import { serverEnv } from "@/lib/server/env";
import { assertSameOrigin, errorResponse } from "@/lib/server/http";
import { allow } from "@/lib/server/rate-limit";
import { requireSession } from "@/lib/server/session";

export const runtime = "nodejs";
export const maxDuration = 60;

const Part = z.object({ type: z.string(), text: z.string().max(4000).optional() }).passthrough();
const Body = z.object({
  pathname: z.string().max(200).default("/"),
  messages: z
    .array(z.object({ id: z.string().max(100), role: z.enum(["user", "assistant"]), parts: z.array(Part).max(20) }).passthrough())
    .min(1)
    .max(40),
});

const REPLY_LANG = {
  en: "English.",
  "roman-urdu": "Roman Urdu (Urdu in Latin letters), casual and friendly. Not Urdu script.",
  urdu: "Urdu script (اردو).",
} as const;

const textOf = (parts: z.infer<typeof Part>[]) =>
  parts
    .filter((p) => p.type === "text")
    .map((p) => p.text ?? "")
    .join("\n")
    .trim()
    .slice(0, 2000);

export async function POST(req: Request) {
  let session;
  let body: z.infer<typeof Body>;
  try {
    assertSameOrigin(req);
    session = await requireSession();
    if (!allow(`help:${session.me.user.id}`, 15)) {
      throw new BackendError(429, "RATE_LIMITED", "Too many questions. Please wait a minute.", true);
    }
    const parsed = Body.safeParse(await req.json());
    if (!parsed.success) throw new BackendError(422, "VALIDATION_FAILED", "Invalid help request.");
    body = parsed.data;
  } catch (err) {
    return errorResponse(err);
  }
  const { me } = session;

  // Only the last few turns, text only: the helper needs no long history.
  const turns = body.messages
    .slice(-8)
    .map((m) => ({ role: m.role, content: textOf(m.parts) }))
    .filter((m) => m.content);
  const last = turns[turns.length - 1];
  if (!last || last.role !== "user") {
    return errorResponse(new BackendError(422, "EMPTY_MESSAGE", "Ask a question first."));
  }
  const question = last.content;
  const messages: ModelMessage[] = turns;
  const pathname = body.pathname.startsWith("/") ? body.pathname : "/";

  const env = serverEnv();
  const resolved = resolveProvider(await selectedProvider());

  const stream = createUIMessageStream({
    execute: async ({ writer }) => {
      const id = randomUUID();
      writer.write({ type: "start", messageId: randomUUID() });
      writer.write({ type: "text-start", id });
      let wrote = false;
      if (resolved.live) {
        try {
          const result = streamText({
            model: buildLanguageModel(resolved, { purpose: "chat", userId: me.user.id }),
            instructions: buildHelpInstructions({
              userName: me.user.display_name,
              role: me.user.role,
              pathname,
              provider: resolved.provider,
              model: resolved.model,
              fallbackModels: resolved.provider === "gemini" ? env.gemini.fallbackModels : [],
              clock: me.clock,
            }) + `\n\nREPLY LANGUAGE FOR THIS TURN: ${REPLY_LANG[detectSpeechLang(question)]}`,
            messages,
            maxRetries: 0, // the model chain already fails over; the offline guide is the last resort
            timeout: { totalMs: 45_000 },
            providerOptions: providerOptions(resolved.provider),
            abortSignal: req.signal,
          });
          for await (const part of result.fullStream) {
            if (part.type === "text-delta" && part.text) {
              writer.write({ type: "text-delta", id, delta: part.text });
              wrote = true;
            } else if (part.type === "error") {
              throw part.error;
            }
          }
        } catch (err) {
          if (req.signal.aborted) return;
          console.warn("[help] model unavailable, using built-in guide:", err instanceof Error ? err.message : err);
          if (wrote) writer.write({ type: "text-delta", id, delta: "\n\n_(The answer was cut off because the AI model stopped responding.)_" });
        }
      }
      if (!wrote) writer.write({ type: "text-delta", id, delta: localAnswer(question, pathname) });
      writer.write({ type: "text-end", id });
      writer.write({ type: "finish" });
    },
  });
  return createUIMessageStreamResponse({ stream });
}
