/**
 * POST /api/vision/card — business-card extraction with the active provider's vision model.
 *
 * Upload safety: authenticated, same-origin, 5 MB limit, MIME allow-list AND magic-byte
 * check (the declared type must match the actual bytes). The image is sent to the model
 * and hashed; it is not stored. The model output is structured (schema-validated) and then
 * re-validated by the backend, which also checks duplicates. Nothing is saved as a contact
 * until the user reviews it.
 */
import { createHash } from "node:crypto";
import { generateText, Output } from "ai";
import { NextResponse } from "next/server";
import { CARD_PROMPT, CardSchema } from "@/lib/ai/schemas/card";
import { classifyProviderError } from "@/lib/ai/providers/errors";
import { buildLanguageModel, providerOptions, resolveProvider, selectedProvider } from "@/lib/ai/providers/manager";
import { backendFetch, BackendError } from "@/lib/server/backend";
import { assertSameOrigin, errorResponse } from "@/lib/server/http";
import { allow } from "@/lib/server/rate-limit";
import { requireSession } from "@/lib/server/session";

export const runtime = "nodejs";
const MAX_BYTES = 5 * 1024 * 1024;

function sniff(bytes: Uint8Array): string | null {
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length > 12 && String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP")
    return "image/webp";
  return null;
}

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const { token, me } = await requireSession();
    if (!allow(`vision:${me.user.id}`, 10)) throw new BackendError(429, "RATE_LIMITED", "Too many uploads. Please wait a minute.", true);
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) throw new BackendError(422, "NO_FILE", "Attach an image file.");
    if (file.size === 0 || file.size > MAX_BYTES) throw new BackendError(422, "IMAGE_TOO_LARGE", "Image must be between 1 byte and 5 MB.");
    const bytes = new Uint8Array(await file.arrayBuffer());
    const actual = sniff(bytes);
    if (!actual || actual !== file.type) {
      throw new BackendError(422, "UNSUPPORTED_MEDIA_TYPE", "Only PNG, JPEG or WebP images are accepted (content must match the file type).");
    }
    const resolved = resolveProvider(await selectedProvider(), undefined, "vision");
    if (!resolved.live) {
      throw new BackendError(503, "NO_LIVE_PROVIDER", `Image extraction needs a live AI provider. ${resolved.reason}`);
    }
    const model = buildLanguageModel(resolved, { purpose: "vision", userId: me.user.id });
    let output;
    try {
      const r = await generateText({
        model,
        output: Output.object({ schema: CardSchema }),
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: CARD_PROMPT },
              { type: "image", image: bytes, mediaType: actual },
            ],
          },
        ],
        maxRetries: 2,
        timeout: 60_000,
        providerOptions: providerOptions(resolved.provider),
      });
      output = r.output;
    } catch (err) {
      const c = classifyProviderError(err);
      throw new BackendError(502, c.code, c.message, c.retryable);
    }
    const extraction = await backendFetch("/card-extractions", {
      auth: { token },
      body: {
        fields: output,
        provider: resolved.provider,
        model: resolved.model,
        image_sha256: createHash("sha256").update(bytes).digest("hex"),
        image_mime: actual,
        image_bytes: bytes.length,
      },
    });
    return NextResponse.json(extraction);
  } catch (err) {
    return errorResponse(err);
  }
}
