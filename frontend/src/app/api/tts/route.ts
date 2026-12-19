/**
 * POST /api/tts — speaks a helper answer with a natural Gemini voice. Returns audio/wav.
 *
 * Tries GEMINI_TTS_MODELS in order (each has its own free-tier quota); a model that just ran out
 * of quota or failed is skipped for a while. Only the cleaned answer text is sent: these models
 * read any instruction aloud, so the voice (GEMINI_TTS_VOICE) carries the tone.
 * 503 TTS_UNAVAILABLE tells the browser to use its own speech synthesis instead.
 */
import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { BackendError } from "@/lib/server/backend";
import { serverEnv } from "@/lib/server/env";
import { assertSameOrigin, errorResponse } from "@/lib/server/http";
import { allow } from "@/lib/server/rate-limit";
import { requireSession } from "@/lib/server/session";
import { cleanForSpeech } from "@/lib/speech/text";
import { toWav } from "@/lib/speech/wav";

export const runtime = "nodejs";
export const maxDuration = 60;

const Body = z.object({ text: z.string().min(1).max(8000) });

const ATTEMPT_TIMEOUT_MS = 20_000;
const cooldownUntil = new Map<string, number>();
// Small in-memory cache: replaying an answer costs no quota.
const cache = new Map<string, Buffer>();
const CACHE_MAX = 40;

async function synthesize(model: string, text: string, voice: string, apiKey: string, signal: AbortSignal) {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text }] }],
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
      },
    }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(ATTEMPT_TIMEOUT_MS)]),
  });
  if (!res.ok) throw Object.assign(new Error(`TTS ${model} HTTP ${res.status}`), { status: res.status });
  const json = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { data?: string; mimeType?: string } }> } }>;
  };
  const inline = json.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData;
  if (!inline?.data) throw new Error(`TTS ${model} returned no audio`);
  return toWav(Buffer.from(inline.data, "base64"), inline.mimeType ?? "");
}

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const { me } = await requireSession();
    if (!allow(`tts:${me.user.id}`, 20)) throw new BackendError(429, "RATE_LIMITED", "Too many voice requests. Please wait a minute.", true);
    const parsed = Body.safeParse(await req.json());
    if (!parsed.success) throw new BackendError(422, "VALIDATION_FAILED", "Invalid voice request.");
    const text = cleanForSpeech(parsed.data.text);
    if (!text) throw new BackendError(422, "EMPTY_TEXT", "Nothing to speak.");

    const env = serverEnv();
    const unavailable = (why: string) =>
      NextResponse.json({ error: { code: "TTS_UNAVAILABLE", message: why, retryable: true } }, { status: 503 });
    if (!env.gemini.apiKey) return unavailable("No Gemini key is configured for voice.");

    const voice = env.gemini.ttsVoice;
    const key = createHash("sha256").update(`${voice}\n${text}`).digest("hex");
    const hit = cache.get(key);
    const wavResponse = (wav: Buffer, model: string) =>
      new NextResponse(new Uint8Array(wav), {
        headers: { "Content-Type": "audio/wav", "Cache-Control": "private, max-age=3600", "X-TTS-Model": model },
      });
    if (hit) return wavResponse(hit, "cache");

    const now = Date.now();
    for (const model of env.gemini.ttsModels) {
      if ((cooldownUntil.get(model) ?? 0) > now) continue;
      try {
        const wav = await synthesize(model, text, voice, env.gemini.apiKey, req.signal);
        cache.set(key, wav);
        if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
        return wavResponse(wav, model);
      } catch (err) {
        if (req.signal.aborted) throw err;
        const status = (err as { status?: number }).status;
        // Quota/rate limit: skip this model for 30 min; other failures: 2 min. Bad requests are not retried later either.
        cooldownUntil.set(model, Date.now() + (status === 429 ? 30 * 60_000 : 2 * 60_000));
        console.warn("[tts]", err instanceof Error ? err.message : err);
      }
    }
    return unavailable("All voice models are busy or out of quota right now.");
  } catch (err) {
    return errorResponse(err);
  }
}
