/** GET /api/auth/oauth/{google|microsoft}/callback: verify the response, create or find the account, sign in. */
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { backendFetch, BackendError } from "@/lib/server/backend";
import { appOrigin, finishAuth, isConfigured, isOAuthProvider, OAUTH_COOKIE, OAuthError, type PendingAuth } from "@/lib/server/oauth";
import { setSessionCookie } from "@/lib/server/session";

const back = (error: string) => NextResponse.redirect(new URL(`/login?error=${error}`, appOrigin()));

export async function GET(req: Request, ctx: { params: Promise<{ provider: string }> }) {
  const { provider } = await ctx.params;
  if (!isOAuthProvider(provider) || !isConfigured(provider)) return back("oauth_not_configured");
  const url = new URL(req.url);
  const jar = await cookies();
  const raw = jar.get(OAUTH_COOKIE)?.value;
  jar.delete({ name: OAUTH_COOKIE, path: "/api/auth/oauth" }); // one-time use
  if (url.searchParams.get("error")) return back("oauth_cancelled"); // user closed or denied the consent screen

  let pending: PendingAuth | null = null;
  try {
    pending = raw ? (JSON.parse(raw) as PendingAuth) : null;
  } catch {
    pending = null;
  }
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!pending || pending.p !== provider || !state || state !== pending.state || !code || Date.now() - pending.t > 600_000) {
    return back("oauth_state");
  }
  try {
    const identity = await finishAuth(provider, code, pending);
    const r = await backendFetch<{ access_token: string; expires_at: string }>("/auth/oauth", {
      auth: { internal: true },
      body: identity,
      headers: { "User-Agent": req.headers.get("user-agent") ?? "axis-web" },
    });
    await setSessionCookie(r.access_token, r.expires_at);
    return NextResponse.redirect(new URL("/dashboard", appOrigin()));
  } catch (err) {
    // Log only a code; never tokens, codes or personal data.
    const code = err instanceof OAuthError ? err.code : err instanceof BackendError ? err.code : "UNEXPECTED";
    console.warn(`[oauth] ${provider} sign-in failed: ${code}`);
    return back(err instanceof BackendError && err.code === "REGISTRATION_DISABLED" ? "registration_disabled" : "oauth_failed");
  }
}
