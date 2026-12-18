import { NextResponse } from "next/server";
import { z } from "zod";
import { backendFetch, BackendError } from "@/lib/server/backend";
import { assertSameOrigin, errorResponse } from "@/lib/server/http";
import { setSessionCookie } from "@/lib/server/session";

/** POST /api/auth/register: create a member account in FastAPI, then sign in with an HTTP-only session cookie. */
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
    const r = await backendFetch<{ access_token: string; expires_at: string; user: unknown }>("/auth/register", {
      auth: { none: true },
      body: parsed.data,
      headers: { "User-Agent": req.headers.get("user-agent") ?? "axis-web" },
    });
    await setSessionCookie(r.access_token, r.expires_at);
    return NextResponse.json({ user: r.user }, { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}
