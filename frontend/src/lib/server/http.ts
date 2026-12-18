import "server-only";
import { NextResponse } from "next/server";
import { BackendError } from "./backend";
import { redactText } from "@/lib/ai/providers/errors";

/** Rejects state-changing requests whose Origin is not this site (CSRF defence in depth). */
export function assertSameOrigin(req: Request): void {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return;
  const origin = req.headers.get("origin");
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  if (!origin || !host) throw new BackendError(403, "CSRF_REJECTED", "Cross-site request rejected.");
  try {
    if (new URL(origin).host !== host) throw new Error("mismatch");
  } catch {
    throw new BackendError(403, "CSRF_REJECTED", "Cross-site request rejected.");
  }
}

export function errorResponse(err: unknown): NextResponse {
  if (err instanceof BackendError) {
    return NextResponse.json({ error: err.toJSON() }, { status: err.status });
  }
  console.error("[api] unhandled:", redactText(err instanceof Error ? `${err.name}: ${err.message}` : String(err)));
  return NextResponse.json(
    { error: { code: "INTERNAL_ERROR", message: "Something went wrong.", retryable: true, details: {} } },
    { status: 500 },
  );
}
