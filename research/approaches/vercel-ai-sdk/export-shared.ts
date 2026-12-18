/**
 * Exports the exact system prompt and tool definitions used by BOTH approaches, so the
 * only variable in the experiment is the orchestration framework.
 *   cd frontend && npx tsx ../research/approaches/vercel-ai-sdk/export-shared.ts
 */
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { ROOT, http, loginUserA } from "./common";
import { buildInstructions } from "../../../frontend/src/lib/ai/prompts/system";
import { buildTools } from "../../../frontend/src/lib/ai/tools";

async function main() {
  const { access_token, user } = await loginUserA();
  const me = await http<{ clock: { mode: string; now: string; weekday: string; timezone: string } }>("GET", "/auth/me", access_token);
  const instructions = buildInstructions({ userName: user.display_name, clock: me.clock, preferences: [], plans: [], cardExtractions: [], omittedMessages: 0 });
  const tools = buildTools({ token: "", userId: "", conversationId: "", turnId: "" });
  const defs = Object.entries(tools).map(([name, t]) => ({
    name,
    description: (t as { description?: string }).description ?? "",
    parameters: z.toJSONSchema((t as unknown as { inputSchema: z.ZodType }).inputSchema, { target: "draft-07" }),
  }));
  const out = path.join(ROOT, "research", "datasets", "shared");
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, "system_prompt.txt"), instructions, "utf-8");
  fs.writeFileSync(path.join(out, "tools.json"), JSON.stringify(defs, null, 2), "utf-8");
  console.log(`Exported prompt (${instructions.length} chars) and ${defs.length} tools to ${out}`);
}
main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
