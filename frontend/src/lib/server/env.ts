
/**
 * Server-only configuration. API keys are read here and never leave the server:
 * nothing in this module is exported to client components, and no NEXT_PUBLIC_
 * variables are used for secrets.
 */

export type ProviderId = "gemini" | "openai" | "mock";

function str(name: string, fallback = ""): string {
  const v = process.env[name];
  return v === undefined || v === null ? fallback : String(v).trim();
}

function int(name: string, fallback: number): number {
  const n = Number.parseInt(str(name), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function bool(name: string, fallback = false): boolean {
  const v = str(name).toLowerCase();
  if (!v) return fallback;
  return v === "true" || v === "1" || v === "yes";
}

export function serverEnv() {
  return {
    backendUrl: str("BACKEND_URL", "http://localhost:8000").replace(/\/$/, ""),
    internalToken: str("INTERNAL_API_TOKEN"),
    appEnv: str("APP_ENV", "development"),
    demoMode: bool("DEMO_MODE", true),
    aiProvider: (str("AI_PROVIDER", "gemini") || "gemini") as ProviderId,
    fallbackEnabled: bool("AI_FALLBACK_ENABLED", false),
    fallbackProvider: (str("AI_FALLBACK_PROVIDER", "openai") || "openai") as ProviderId,
    embeddingProvider: (str("EMBEDDING_PROVIDER", "gemini") || "gemini") as ProviderId,
    openai: {
      apiKey: str("OPENAI_API_KEY"),
      chatModel: str("OPENAI_CHAT_MODEL", "gpt-6-luna"),
      visionModel: str("OPENAI_VISION_MODEL", "gpt-6.1-terra"),
      embeddingModel: str("OPENAI_EMBEDDING_MODEL", "text-embedding-3-small"),
      embeddingDimensions: int("OPENAI_EMBEDDING_DIMENSIONS", 1536),
    },
    gemini: {
      apiKey: str("GOOGLE_GENERATIVE_AI_API_KEY"),
      chatModel: str("GEMINI_CHAT_MODEL", "gemini-3.8-flash"),
      visionModel: str("GEMINI_VISION_MODEL", "gemini-3.8-flash"),
      embeddingModel: str("GEMINI_EMBEDDING_MODEL", "gemini-embedding-001"),
      embeddingDimensions: int("GEMINI_EMBEDDING_DIMENSIONS", 768),
    },
    chatTimeoutMs: int("AI_CHAT_TIMEOUT_MS", 60_000),
    maxAgentSteps: int("AI_MAX_AGENT_STEPS", 10),
  };
}

export type ServerEnv = ReturnType<typeof serverEnv>;

/** Shows only that a key exists. Never any part of the key. */
export function maskKey(key: string): string | null {
  if (!key) return null;
  return "set (hidden)";
}
