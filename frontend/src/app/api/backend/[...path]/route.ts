/**
 * Allow-listed proxy from the browser to the FastAPI backend.
 *
 * The browser never sees the session token or talks to FastAPI directly. This
 * handler attaches the HTTP-only session token server-side; FastAPI performs all
 * authorization. Internal/service endpoints and the assistant-only staging
 * endpoints are not reachable through here.
 */
import { NextResponse } from "next/server";
import { backendFetch, BackendError } from "@/lib/server/backend";
import { assertSameOrigin, errorResponse } from "@/lib/server/http";
import { getToken } from "@/lib/server/session";

const ALLOWED: Array<[string, RegExp]> = [
  ["GET", /^contacts(\/[\w-]+)?$/],
  ["POST", /^contacts$/],
  ["GET", /^contacts-duplicates$/],
  ["GET", /^meetings(\/[\w-]+)?$/],
  ["GET", /^calendar\/availability$/],
  ["GET", /^(tasks|reminders|drafts|audit-logs|tool-executions)$/],
  ["PATCH", /^drafts\/[\w-]+$/],
  ["GET", /^preferences$/],
  ["PUT", /^preferences$/],
  ["DELETE", /^preferences\/[\w-]+$/],
  ["GET", /^conversations(\/[\w-]+)?$/],
  ["DELETE", /^conversations\/[\w-]+$/],
  ["GET", /^action-plans(\/[\w-]+)?$/],
  ["POST", /^action-plans\/[\w-]+\/(approve|reject|retry|cancel)$/],
  ["PATCH", /^action-plans\/[\w-]+\/steps\/s\d{1,2}$/],
  ["GET", /^documents(\/[\w-]+)?$/],
  ["POST", /^documents$/],
  ["GET", /^knowledge\/index-status$/],
  ["GET", /^card-extractions(\/[\w-]+)?$/],
  ["PATCH", /^card-extractions\/[\w-]+$/],
  ["POST", /^card-extractions\/[\w-]+\/save-contact$/],
  ["GET", /^providers\/(status|settings)$/],
  ["GET", /^dev\/failure-injections$/],
  ["POST", /^dev\/failure-injections$/],
  ["DELETE", /^dev\/failure-injections$/],
];

async function handle(req: Request, ctx: { params: Promise<{ path: string[] }> }) {
  try {
    assertSameOrigin(req);
    const { path } = await ctx.params;
    const joined = path.join("/");
    if (!ALLOWED.some(([m, re]) => m === req.method && re.test(joined))) {
      throw new BackendError(404, "NOT_FOUND", "Not found.");
    }
    const token = await getToken();
    if (!token) throw new BackendError(401, "UNAUTHENTICATED", "Please sign in.");
    const url = new URL(req.url);
    const headers: Record<string, string> = {};
    const idem = req.headers.get("idempotency-key");
    if (idem) headers["Idempotency-Key"] = idem.slice(0, 100);
    let body: unknown;
    if (!["GET", "DELETE"].includes(req.method)) {
      const ct = req.headers.get("content-type") ?? "";
      body = ct.includes("multipart/form-data") ? await req.formData() : await req.json().catch(() => ({}));
    }
    const data = await backendFetch(`/${joined}${url.search}`, { auth: { token }, method: req.method, body, headers });
    return NextResponse.json(data);
  } catch (err) {
    return errorResponse(err);
  }
}

export { handle as GET, handle as POST, handle as PUT, handle as PATCH, handle as DELETE };
