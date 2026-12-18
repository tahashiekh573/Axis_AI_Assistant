import { afterEach, describe, expect, it } from "vitest";
import { isConfigured, startAuth, validateClaims } from "./oauth";

const NOW = Date.UTC(2026, 11, 17, 12, 0, 0);
const sec = Math.floor(NOW / 1000);
const TID = "9188040d-6c67-4c5b-b112-36a304b66dad";
const base = { sub: "abc", aud: "client-1", exp: sec + 600, iat: sec, nonce: "n-1", email: "zara@example.com", name: "Zara Ahmed" };
const google = { ...base, iss: "https://accounts.google.com" };
const ms = { ...base, iss: `https://login.microsoftonline.com/${TID}/v2.0`, tid: TID };
const exp = { clientId: "client-1", nonce: "n-1", now: NOW };

afterEach(() => {
  delete process.env.GOOGLE_OAUTH_CLIENT_ID;
  delete process.env.GOOGLE_OAUTH_CLIENT_SECRET;
  delete process.env.MICROSOFT_OAUTH_TENANT;
});

describe("validateClaims", () => {
  it("accepts valid Google and Microsoft ID-token claims", () => {
    expect(validateClaims("google", google, exp)).toEqual({ provider: "google", subject: "abc", email: "zara@example.com", name: "Zara Ahmed" });
    expect(validateClaims("microsoft", ms, exp).subject).toBe(`${TID}:abc`);
  });
  it("rejects wrong audience, issuer, nonce, expired tokens and missing subject", () => {
    expect(() => validateClaims("google", { ...google, aud: "other" }, exp)).toThrow("BAD_AUDIENCE");
    expect(() => validateClaims("google", { ...google, iss: "https://evil.example" }, exp)).toThrow("BAD_ISSUER");
    expect(() => validateClaims("google", { ...google, nonce: "replayed" }, exp)).toThrow("BAD_NONCE");
    expect(() => validateClaims("google", { ...google, exp: sec - 3600 }, exp)).toThrow("TOKEN_EXPIRED");
    expect(() => validateClaims("google", { ...google, sub: "" }, exp)).toThrow("NO_SUBJECT");
    expect(() => validateClaims("microsoft", { ...ms, iss: "https://login.microsoftonline.com/other/v2.0" }, exp)).toThrow("BAD_ISSUER");
  });
  it("enforces the configured tenant for single-tenant Microsoft apps", () => {
    process.env.MICROSOFT_OAUTH_TENANT = "11111111-1111-1111-1111-111111111111";
    expect(() => validateClaims("microsoft", ms, exp)).toThrow("BAD_ISSUER");
  });
});

describe("startAuth", () => {
  it("is disabled without credentials and uses PKCE, state, nonce and minimal scopes when configured", () => {
    expect(isConfigured("google")).toBe(false);
    process.env.GOOGLE_OAUTH_CLIENT_ID = "client-1";
    process.env.GOOGLE_OAUTH_CLIENT_SECRET = "secret-1";
    expect(isConfigured("google")).toBe(true);
    const { url, pending } = startAuth("google");
    const q = new URL(url).searchParams;
    expect(q.get("scope")).toBe("openid email profile");
    expect(q.get("code_challenge_method")).toBe("S256");
    expect(q.get("state")).toBe(pending.state);
    expect(q.get("nonce")).toBe(pending.nonce);
    expect(q.get("code_challenge")).not.toBe(pending.verifier);
    expect(url).not.toContain("secret-1");
  });
});
