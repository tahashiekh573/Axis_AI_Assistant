import { describe, expect, it } from "vitest";
import { replyLanguageOf } from "./agent";

const msg = (role: "user" | "assistant", content_text: string) => ({ id: content_text, role, content_text, parts: [] }) as never;

describe("replyLanguageOf", () => {
  it("uses the language of the latest user message", () => {
    expect(replyLanguageOf([msg("user", "Schedule a meeting with Usman tomorrow at 3 PM")])).toBe("en");
    expect(replyLanguageOf([msg("user", "husnain kay saath purpose interview")])).toBe("roman-urdu");
  });
  it("keeps the conversation language for a very short answer", () => {
    expect(replyLanguageOf([msg("user", "mere meeting schedule kr do kal 8pm ki"), msg("assistant", "Kis ke saath?"), msg("user", "Husnain")])).toBe("roman-urdu");
    expect(replyLanguageOf([msg("user", "Book a call with Sana"), msg("assistant", "When?"), msg("user", "3 PM")])).toBe("en");
  });
});

describe("isActionRequest", () => {
  it("detects action requests in English, Roman Urdu and Urdu", async () => {
    const { isActionRequest } = await import("./agent");
    for (const t of ["Add a task to call the plumber by Friday", "Schedule a meeting with Usman tomorrow at 3 PM",
      "Parson subah 10 baje tak budget report bhejne ka task bana do", "kal 9 baje reminder laga do", "theek hai kal 3 baje kar do",
      "mere meeting schedule kr do kal 8pm ki", "کل 3 بجے میٹنگ رکھ دیں"]) expect(isActionRequest(t), t).toBe(true);
    for (const t of ["What do our company documents say about external meetings?", "Husnain", "hello", "kya haal hai",
      "How does approval work?"]) expect(isActionRequest(t), t).toBe(false);
  });
});
