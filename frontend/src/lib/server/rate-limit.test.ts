import { describe, expect, it } from "vitest";
import { allow } from "./rate-limit";

describe("allow", () => {
  it("permits up to the limit per window, then refuses, per key", () => {
    const k = `t-${Math.random()}`;
    expect([1, 2, 3].map(() => allow(k, 2, 10_000))).toEqual([true, true, false]);
    expect(allow(`${k}-other`, 2, 10_000)).toBe(true);
  });
});
