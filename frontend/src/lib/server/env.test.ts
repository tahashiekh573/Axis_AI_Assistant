import { describe, expect, it } from "vitest";
import { maskKey } from "./env";

describe("maskKey", () => {
  it("reveals no character of the key, only whether one is set", () => {
    const key = "AIza-synthetic-test-value-1234567890";
    const shown = maskKey(key);
    expect(shown).toBe("set (hidden)");
    for (let i = 0; i + 4 <= key.length; i++) expect(shown).not.toContain(key.slice(i, i + 4));
    expect(maskKey("")).toBeNull();
  });
});
