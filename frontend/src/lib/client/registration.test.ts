import { describe, expect, it } from "vitest";
import { validateRegistration } from "./registration";

const ok = { name: "Sara Khan", username: "sara.khan", password: "garden-lamp-42", confirm: "garden-lamp-42" };

describe("validateRegistration", () => {
  it("accepts a valid registration", () => {
    expect(Object.values(validateRegistration(ok)).every((v) => v === null)).toBe(true);
  });
  it("rejects bad names, usernames, weak or mismatched passwords", () => {
    expect(validateRegistration({ ...ok, name: " " }).name).not.toBeNull();
    expect(validateRegistration({ ...ok, username: "ab" }).username).not.toBeNull();
    expect(validateRegistration({ ...ok, username: "has space" }).username).not.toBeNull();
    expect(validateRegistration({ ...ok, password: "short", confirm: "short" }).password).not.toBeNull();
    expect(validateRegistration({ ...ok, password: "aaaaaaaa", confirm: "aaaaaaaa" }).password).not.toBeNull();
    expect(validateRegistration({ ...ok, password: "sara.khan", confirm: "sara.khan" }).password).not.toBeNull();
    expect(validateRegistration({ ...ok, confirm: "different-1" }).confirm).not.toBeNull();
  });
});
