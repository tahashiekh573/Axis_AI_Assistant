import { describe, expect, it } from "vitest";
import { serverEnv } from "@/lib/server/env";
import { resolveEmbeddingSpace, resolveProvider } from "./manager";

function env(keys: { gemini?: boolean; openai?: boolean }, extra: Partial<ReturnType<typeof serverEnv>> = {}) {
  const base = serverEnv();
  return {
    ...base,
    gemini: { ...base.gemini, apiKey: keys.gemini ? "g-test" : "" },
    openai: { ...base.openai, apiKey: keys.openai ? "o-test" : "" },
    fallbackEnabled: false,
    ...extra,
  };
}

describe("provider selection rules", () => {
  it("only Gemini configured → Gemini", () => {
    expect(resolveProvider("gemini", env({ gemini: true })).provider).toBe("gemini");
    expect(resolveProvider("openai", env({ gemini: true })).provider).toBe("gemini");
  });
  it("only OpenAI configured → OpenAI", () => {
    expect(resolveProvider("gemini", env({ openai: true })).provider).toBe("openai");
  });
  it("both configured → the admin selection is honoured", () => {
    expect(resolveProvider("gemini", env({ gemini: true, openai: true })).provider).toBe("gemini");
    expect(resolveProvider("openai", env({ gemini: true, openai: true })).provider).toBe("openai");
  });
  it("neither configured → clearly labeled mock, not live", () => {
    const r = resolveProvider("gemini", env({}));
    expect(r.provider).toBe("mock");
    expect(r.live).toBe(false);
  });
  it("fallback is off by default and only used when enabled and configured", () => {
    expect(resolveProvider("gemini", env({ gemini: true, openai: true })).fallback).toBeNull();
    expect(resolveProvider("gemini", env({ gemini: true, openai: true }, { fallbackEnabled: true, fallbackProvider: "openai" })).fallback).toBe("openai");
    expect(resolveProvider("gemini", env({ gemini: true }, { fallbackEnabled: true, fallbackProvider: "openai" })).fallback).toBeNull();
  });
  it("vision uses the provider's vision model", () => {
    const e = env({ openai: true });
    expect(resolveProvider("openai", e, "vision").model).toBe(e.openai.visionModel);
  });
});

describe("embedding space", () => {
  it("is independent of the chat provider and falls back to the labeled mock space without a key", () => {
    expect(resolveEmbeddingSpace(env({ gemini: true }, { embeddingProvider: "gemini" }))).toMatchObject({ provider: "gemini", dimensions: 768, live: true });
    expect(resolveEmbeddingSpace(env({ openai: true }, { embeddingProvider: "gemini" }))).toMatchObject({ provider: "mock", live: false });
  });
});
