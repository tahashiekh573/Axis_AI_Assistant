import { NextResponse } from "next/server";
import { z } from "zod";
import { backendFetch, BackendError } from "@/lib/server/backend";
import { assertSameOrigin, errorResponse } from "@/lib/server/http";
import { setSessionCookie } from "@/lib/server/session";

const Body = z.object({ username: z.string().min(1).max(64), password: z.string().min(1).max(256) });

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const parsed = Body.safeParse(await req.json());
    if (!parsed.success) throw new BackendError(422, "VALIDATION_FAILED", "Enter a username and password.");
    const r = await backendFetch<{ access_token: string; expires_at: string; user: unknown }>("/auth/login", {
      auth: { none: true },
      body: parsed.data,
      headers: { "User-Agent": req.headers.get("user-agent") ?? "axis-web" },
    });
    await setSessionCookie(r.access_token, r.expires_at);
    // The token itself is never returned to browser JavaScript (HTTP-only cookie only).
    return NextResponse.json({ user: r.user });
  } catch (err) {
    return errorResponse(err);
  }
}
