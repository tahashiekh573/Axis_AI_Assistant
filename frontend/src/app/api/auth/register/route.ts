import { after, NextResponse } from "next/server";
import { z } from "zod";
import { indexPendingChunks } from "@/lib/ai/embeddings";
import { backendFetch, BackendError } from "@/lib/server/backend";
import { assertSameOrigin, errorResponse } from "@/lib/server/http";

/**
 * POST /api/auth/register: create a member account in FastAPI. The browser is NOT signed in:
 * the page sends the person back to the sign-in screen. The one-time token FastAPI returns is
 * used only server-side, after the response, to embed the copied company documents so knowledge
 * search works on first sign-in; that session is then revoked.
 */
const Body = z.strictObject({
  display_name: z.string().min(2).max(80),
  username: z.string().min(3).max(32),
  password: z.string().min(8).max(256),
});

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const parsed = Body.safeParse(await req.json());
    if (!parsed.success) throw new BackendError(422, "VALIDATION_FAILED", "Enter your name, a username (3+ characters) and a password (8+ characters).");
    const r = await backendFetch<{ access_token: string; expires_at: string; user: { id: string; username: string } }>("/auth/register", {
      auth: { none: true },
      body: parsed.data,
      headers: { "User-Agent": req.headers.get("user-agent") ?? "axis-web" },
    });
    const token = r.access_token;
    after(async () => {
      // Failures are visible later on the Knowledge page (un-indexed documents can be indexed there).
      await indexPendingChunks({ token }, r.user.id).catch(() => undefined);
      await backendFetch("/auth/logout", { auth: { token }, method: "POST" }).catch(() => undefined);
    });
    return NextResponse.json({ user: r.user }, { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}
