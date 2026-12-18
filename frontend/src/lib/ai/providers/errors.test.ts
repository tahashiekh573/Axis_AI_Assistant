import { describe, expect, it } from "vitest";
import { classifyProviderError, redactText } from "./errors";

const apiError = (statusCode: number, message = "", responseBody = "") => ({ name: "AI_APICallError", statusCode, message, responseBody });

describe("classifyProviderError", () => {
  it.each([
    [apiError(429, "Too many requests"), "RATE_LIMITED", true],
    [apiError(429, "", '{"error":{"code":"insufficient_quota"}}'), "QUOTA_EXHAUSTED", true],
    [apiError(503, "overloaded"), "UNAVAILABLE", true],
    [{ name: "TimeoutError", message: "timed out" }, "TIMEOUT", true],
    [{ name: "TypeError", message: "fetch failed", cause: { code: "ECONNRESET" } }, "NETWORK", true],
  ])("availability problems are fallback-eligible (%#)", (err, code, eligible) => {
    const c = classifyProviderError(err);
    expect(c.code).toBe(code);
    expect(c.fallbackEligible).toBe(eligible);
  });

  it.each([
    [apiError(401, "bad key"), "INVALID_KEY"],
    [apiError(400, "API key not valid. Please pass a valid API key."), "INVALID_KEY"],
    [apiError(403, "forbidden"), "PERMISSION_DENIED"],
    [apiError(404, "model not found"), "MODEL_NOT_FOUND"],
    [apiError(400, "invalid schema for function"), "BAD_REQUEST"],
    [{ name: "AI_LoadAPIKeyError", message: "missing" }, "NOT_CONFIGURED"],
  ])("auth, validation and configuration errors never trigger fallback (%#)", (err, code) => {
    const c = classifyProviderError(err);
    expect(c.code).toBe(code);
    expect(c.fallbackEligible).toBe(false);
  });

  it("unwraps the SDK RetryError to the last underlying error", () => {
    const c = classifyProviderError({ name: "AI_RetryError", lastError: apiError(429, "slow down") });
    expect(c.code).toBe("RATE_LIMITED");
  });
});

describe("redactText", () => {
  it("removes key-shaped strings and the configured key values", () => {
    process.env.OPENAI_API_KEY = "test-openai-secret-value-123";
    const text = "key=AIzaSyA1234567890abcdefghijklmnop and sk-proj-abcdefghijklmnopqrstu and test-openai-secret-value-123";
    const out = redactText(text);
    expect(out).not.toContain("AIzaSyA1234567890");
    expect(out).not.toContain("sk-proj-abcdefghijklmnop");
    expect(out).not.toContain("test-openai-secret-value-123");
    delete process.env.OPENAI_API_KEY;
  });
});
