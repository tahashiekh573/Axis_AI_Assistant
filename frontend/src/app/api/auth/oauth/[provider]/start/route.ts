/** GET /api/auth/oauth/{google|microsoft}/start: redirect to the provider's sign-in page. */
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { appOrigin, isConfigured, isOAuthProvider, OAUTH_COOKIE, startAuth } from "@/lib/server/oauth";

export async function GET(_req: Request, ctx: { params: Promise<{ provider: string }> }) {
  const { provider } = await ctx.params;
  if (!isOAuthProvider(provider) || !isConfigured(provider)) {
    return NextResponse.redirect(new URL("/login?error=oauth_not_configured", appOrigin()));
  }
  const { url, pending } = startAuth(provider);
  (await cookies()).set(OAUTH_COOKIE, JSON.stringify(pending), {
    httpOnly: true,
    sameSite: "lax", // must survive the top-level redirect back from the provider
    secure: process.env.NODE_ENV === "production" && process.env.COOKIE_SECURE !== "false",
    path: "/api/auth/oauth",
    maxAge: 600,
  });
  return NextResponse.redirect(url);
}
