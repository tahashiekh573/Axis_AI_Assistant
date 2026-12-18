/** PUT /api/providers/active — admin-only provider switch (authorization enforced by the backend). */
import { NextResponse } from "next/server";
import { z } from "zod";
import { isConfigured } from "@/lib/ai/providers/manager";
import { backendFetch, BackendError } from "@/lib/server/backend";
import { serverEnv } from "@/lib/server/env";
import { assertSameOrigin, errorResponse } from "@/lib/server/http";
import { requireSession } from "@/lib/server/session";

const Body = z.object({ provider: z.enum(["gemini", "openai", "mock"]) });

export async function PUT(req: Request) {
  try {
    assertSameOrigin(req);
    const { token } = await requireSession();
    const parsed = Body.safeParse(await req.json());
    if (!parsed.success) throw new BackendError(422, "VALIDATION_FAILED", "Unknown provider.");
    const p = parsed.data.provider;
    if (p !== "mock" && !isConfigured(serverEnv(), p)) {
      throw new BackendError(400, "NOT_CONFIGURED", `Cannot switch to ${p}: no API key is configured for it.`);
    }
    const r = await backendFetch("/providers/settings", { auth: { token }, method: "PUT", body: { active_provider: p } });
    return NextResponse.json(r);
  } catch (err) {
    return errorResponse(err);
  }
}
