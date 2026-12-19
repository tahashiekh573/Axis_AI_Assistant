import { describe, expect, it } from "vitest";
import { buildHelpInstructions, HELP_SECTIONS, localAnswer, pageName } from "./knowledge";

describe("help knowledge", () => {
  it("answers offline from the closest section", () => {
    expect(localAnswer("how do I approve a plan?")).toContain("Plans and approvals");
    expect(localAnswer("quota limit error 429")).toContain("AI models, quota and speed");
    expect(localAnswer("upload business card image")).toContain("Business card upload");
  });

  it("falls back to the overview for unrelated questions", () => {
    expect(localAnswer("zzz")).toContain(HELP_SECTIONS[0].title);
  });

  it("names pages and puts live context in the instructions", () => {
    expect(pageName("/calendar")).toBe("Calendar & Meetings");
    expect(pageName("/assistant/x")).toBe("AI Assistant");
    const s = buildHelpInstructions({
      userName: "Amina", role: "admin", pathname: "/memory", provider: "gemini", model: "m1",
      fallbackModels: ["m2"], clock: { now: "2030-04-15T09:00", weekday: "Monday", timezone: "Asia/Karachi" },
    });
    expect(s).toContain("Current page: Memory");
    expect(s).toContain("fallback models: m2");
    expect(s).toContain("Plans and approvals");
  });
});
