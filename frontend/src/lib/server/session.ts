import "server-only";
import { cookies } from "next/headers";
import { backendFetch, BackendError } from "./backend";

export const SESSION_COOKIE = "axis_session";

export type SessionUser = { id: string; username: string; display_name: string; role: "admin" | "member" };
export type MeResponse = {
  user: SessionUser;
  clock: { mode: string; now: string; weekday: string; timezone: string };
  dev_tools_enabled: boolean;
};

export async function getToken(): Promise<string | null> {
  return (await cookies()).get(SESSION_COOKIE)?.value ?? null;
}

export async function setSessionCookie(token: string, expiresAt: string) {
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true, // not readable by browser JavaScript
    sameSite: "lax", // not sent on cross-site POSTs (CSRF defence, together with the Origin check)
    secure: process.env.NODE_ENV === "production" && process.env.COOKIE_SECURE !== "false",
    path: "/",
    expires: new Date(expiresAt),
  });
}

export async function clearSessionCookie() {
  (await cookies()).delete(SESSION_COOKIE);
}

/**
 * Validates the session against the backend on every call. The identity used for
 * all data access is the backend-verified user, never anything sent by the browser.
 */
export async function requireSession(): Promise<{ token: string; me: MeResponse }> {
  const token = await getToken();
  if (!token) throw new BackendError(401, "UNAUTHENTICATED", "Please sign in.");
  const me = await backendFetch<MeResponse>("/auth/me", { auth: { token } });
  return { token, me };
}
