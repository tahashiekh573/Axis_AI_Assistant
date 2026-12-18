import { NextResponse } from "next/server";
import { backendFetch } from "@/lib/server/backend";
import { assertSameOrigin, errorResponse } from "@/lib/server/http";
import { clearSessionCookie, getToken } from "@/lib/server/session";

export async function POST(req: Request) {
  try {
    assertSameOrigin(req);
    const token = await getToken();
    if (token) await backendFetch("/auth/logout", { auth: { token }, method: "POST" }).catch(() => undefined);
    await clearSessionCookie();
    return NextResponse.json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}
