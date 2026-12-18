import { NextResponse } from "next/server";
import { backendFetch } from "@/lib/server/backend";

export async function GET() {
  let backend = "unavailable";
  try {
    const h = await backendFetch<{ status: string }>("/health", { auth: { none: true }, timeoutMs: 3000 });
    backend = h.status;
  } catch {
    /* reported below */
  }
  return NextResponse.json({ status: "ok", backend });
}
