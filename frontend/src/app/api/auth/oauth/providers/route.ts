/** GET /api/auth/oauth/providers: which "Continue with …" buttons are configured (no secrets returned). */
import { NextResponse } from "next/server";
import { isConfigured, OAUTH_PROVIDERS } from "@/lib/server/oauth";

export const dynamic = "force-dynamic";

export function GET() {
  return NextResponse.json(Object.fromEntries(OAUTH_PROVIDERS.map((p) => [p, isConfigured(p)])));
}
