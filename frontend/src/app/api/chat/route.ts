/**
 * POST /api/chat — one assistant turn, streamed.
 *
 * 1. Authenticate (session cookie → backend-verified user). CSRF origin check.
 * 2. Persist the user's message; load bounded history + structured state from the backend
 *    (the browser only sends its newest message; it cannot inject fake history).
 * 3. Resolve the provider (Gemini/OpenAI/mock) and stream the agent loop with tools.
 * 4. When the model finishes, finalize the turn's action plan on the backend and stream the
 *    ACTUAL plan state (pending approval / executed / failed) as a data part.
 * 5. Persist the assistant message with provider, model and token usage.
 */
import { randomUUID } from "node:crypto";
import { createUIMessageStream, createUIMessageStreamResponse, toUIMessageStream, type UIMessage } from "ai";
import { z } from "zod";
import { loadTurnContext, runAgentTurn } from "@/lib/ai/agent";
import { classifyProviderError } from "@/lib/ai/providers/errors";
import { buildLanguageModel, resolveProvider, selectedProvider } from "@/lib/ai/providers/manager";
import { backendFetch, BackendError } from "@/lib/server/backend";
import { assertSameOrigin, errorResponse } from "@/lib/server/http";
import { allow } from "@/lib/server/rate-limit";
import { requireSession } from "@/lib/server/session";

export const runtime = "nodejs";
export const maxDuration = 120;

const Body = z.object({
  id: z.string().uuid(),
  message: z.object({
    id: z.string().min(1).max(100),
    role: z.literal("user"),
    parts: z.array(z.object({ type: z.string(), text: z.string().optional() }).passthrough()).max(20),
  }),
  extractionIds: z.array(z.string().uuid()).max(3).optional(),
});

export async function POST(req: Request) {
  let session;
  let body: z.infer<typeof Body>;
  try {
    assertSameOrigin(req);
    session = await requireSession();
    if (!allow(`chat:${session.me.user.id}`, Number(process.env.CHAT_RATE_LIMIT_PER_MINUTE ?? 20))) {
      throw new BackendError(429, "RATE_LIMITED", "Too many messages. Please wait a minute and try again.", true);
    }
    const parsed = Body.safeParse(await req.json());
    if (!parsed.success) throw new BackendError(422, "VALIDATION_FAILED", "Invalid chat request.");
    body = parsed.data;
  } catch (err) {
    return errorResponse(err);
  }
  const { token, me } = session;
  const conversationId = body.id;
  const userText = body.message.parts
    .filter((p) => p.type === "text")
    .map((p) => p.text ?? "")
    .join("\n")
    .trim()
    .slice(0, 4000);
  if (!userText) return errorResponse(new BackendError(422, "EMPTY_MESSAGE", "Message is empty."));
  const extractionIds = body.extractionIds ?? [];

  try {
    await backendFetch("/conversations", { auth: { token }, body: { id: conversationId } });
    await backendFetch(`/conversations/${conversationId}/messages`, {
      auth: { token },
      body: {
        id: body.message.id,
        role: "user",
        content_text: userText,
        parts: [{ type: "text", text: userText }, ...extractionIds.map((id) => ({ type: "data-card-ref", data: { id } }))],
      },
    });
  } catch (err) {
    return errorResponse(err);
  }

  const resolved = resolveProvider(await selectedProvider());
  const turnId = randomUUID();
  const assistantMessageId = randomUUID();
  let fallbackNote: string | null = null;
  const model = buildLanguageModel(resolved, {
    purpose: "chat",
    userId: me.user.id,
    onFallback: (i) => {
      fallbackNote = `Primary provider failed (${i.code}); this answer used the configured fallback provider.`;
    },
  });

  const stream = createUIMessageStream({
    execute: async ({ writer }) => {
      writer.write({ type: "start", messageId: assistantMessageId });
      writer.write({
        type: "data-provider",
        data: { provider: resolved.provider, model: resolved.model, live: resolved.live, reason: resolved.reason, fallback: resolved.fallback },
      });

      let providerError: ReturnType<typeof classifyProviderError> | null = null;
      // The first error the provider raised. When a stream fails, the SDK's final promises reject
      // with a generic "No output generated" error; reporting that would hide e.g. QUOTA_EXHAUSTED.
      let firstProviderError: ReturnType<typeof classifyProviderError> | null = null;
      try {
        const { state, preferences } = await loadTurnContext(token, conversationId, userText, extractionIds);
        const result = runAgentTurn({
          model,
          provider: resolved.provider,
          userName: me.user.display_name,
          ctx: { token, userId: me.user.id, conversationId, turnId },
          state,
          preferences,
          abortSignal: req.signal,
          onProviderError: (e) => {
            firstProviderError ??= classifyProviderError(e);
          },
        });
        writer.merge(
          toUIMessageStream({
            stream: result.stream,
            sendStart: false,
            sendFinish: false,
            onError: (e) => {
              providerError = firstProviderError ?? classifyProviderError(e);
              return providerError.message;
            },
          }),
        );
        const [usage, finishReason, steps] = await Promise.all([result.totalUsage, result.finishReason, result.steps]);
        writer.write({
          type: "data-usage",
          data: {
            provider: resolved.provider,
            model: resolved.model,
            inputTokens: usage.inputTokens ?? null,
            outputTokens: usage.outputTokens ?? null,
            modelCalls: steps.length,
            finishReason,
            fallbackNote,
          },
        });
        if (finishReason === "content-filter") {
          writer.write({
            type: "data-notice",
            data: { level: "warning", message: "The provider declined to answer (safety filter). No fallback provider is used for refusals." },
          });
        }
      } catch (err) {
        providerError = firstProviderError ?? providerError ?? classifyProviderError(err);
      }
      if (providerError) {
        writer.write({
          type: "data-notice",
          data: { level: "error", code: providerError.code, message: `${providerError.message} Actions already staged in this turn are shown below with their real status.` },
        });
      }
      // Close the turn: request approval or run safe actions; stream the REAL plan state.
      try {
        const fin = await backendFetch<{ plan: unknown }>("/action-plans/finalize", {
          auth: { token },
          body: { conversation_id: conversationId, turn_id: turnId },
        });
        if (fin.plan) writer.write({ type: "data-plan", id: `plan-${turnId}`, data: fin.plan });
      } catch (err) {
        const e = err instanceof BackendError ? err : null;
        writer.write({ type: "data-notice", data: { level: "error", message: e?.message ?? "Could not finalize the action plan." } });
      }
      writer.write({ type: "finish" });
    },
    onEnd: async ({ responseMessage }) => {
      const msg = responseMessage as UIMessage;
      const text = msg.parts.filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join("\n");
      const usagePart = msg.parts.find((p) => p.type === "data-usage") as { data?: Record<string, unknown> } | undefined;
      await backendFetch(`/conversations/${conversationId}/messages`, {
        auth: { token },
        body: {
          id: msg.id || assistantMessageId,
          role: "assistant",
          content_text: text.slice(0, 20000),
          parts: msg.parts,
          provider: resolved.provider,
          model: resolved.model,
          usage: usagePart?.data ?? null,
        },
      }).catch((e) => console.error("[chat] failed to persist assistant message:", e instanceof Error ? e.message : e));
    },
  });

  return createUIMessageStreamResponse({ stream });
}
