/**
 * Provider error classification.
 *
 * Decides (a) what the user is told and (b) whether an error may trigger the
 * optional fallback provider. Only *availability* problems are fallback-eligible:
 * rate limits, quota exhaustion, timeouts, network failures and 5xx errors.
 * Authentication problems, invalid requests and safety refusals never are —
 * fallback must not be a way around configuration, validation or safety.
 */

export type ProviderErrorCode =
  | "RATE_LIMITED"
  | "QUOTA_EXHAUSTED"
  | "INVALID_KEY"
  | "PERMISSION_DENIED"
  | "MODEL_NOT_FOUND"
  | "BAD_REQUEST"
  | "TIMEOUT"
  | "NETWORK"
  | "UNAVAILABLE"
  | "NOT_CONFIGURED"
  | "SAFETY_REFUSAL"
  | "UNKNOWN";

export type ClassifiedError = {
  code: ProviderErrorCode;
  message: string;
  retryable: boolean;
  fallbackEligible: boolean;
  status?: number;
};

const KEY_PATTERNS = [
  /AIza[0-9A-Za-z_-]{20,}/g,
  /sk-[A-Za-z0-9_-]{16,}/g,
  /(key=)[^&\s"']+/gi,
  /(Bearer\s+)[A-Za-z0-9._-]{16,}/gi,
];

export function redactText(text: string): string {
  let out = text;
  for (const p of KEY_PATTERNS) out = out.replace(p, (_m, g1) => (typeof g1 === "string" ? `${g1}[REDACTED]` : "[REDACTED]"));
  for (const name of ["OPENAI_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY", "INTERNAL_API_TOKEN", "JWT_SECRET"]) {
    const v = process.env[name];
    if (v && v.length >= 8) out = out.split(v).join("[REDACTED]");
  }
  return out;
}

function unwrap(err: unknown): unknown {
  // RetryError (after the SDK's bounded retries) keeps the last underlying error.
  const e = err as { lastError?: unknown; cause?: unknown; name?: string };
  if (e && typeof e === "object" && e.name === "AI_RetryError" && e.lastError) return unwrap(e.lastError);
  return err;
}

export function classifyProviderError(err: unknown): ClassifiedError {
  const e = unwrap(err) as {
    name?: string;
    message?: string;
    statusCode?: number;
    responseBody?: string;
    code?: string;
    cause?: { code?: string; name?: string };
  };
  const name = e?.name ?? "";
  const status = typeof e?.statusCode === "number" ? e.statusCode : undefined;
  const body = `${e?.message ?? ""} ${e?.responseBody ?? ""}`.toLowerCase();
  const make = (code: ProviderErrorCode, message: string, retryable: boolean, fallbackEligible: boolean) => ({
    code,
    message: redactText(message),
    retryable,
    fallbackEligible,
    status,
  });

  if (name === "AI_LoadAPIKeyError") return make("NOT_CONFIGURED", "The API key for this provider is not configured.", false, false);
  if (name === "TimeoutError" || name === "AbortError" || e?.cause?.name === "TimeoutError")
    return make("TIMEOUT", "The AI provider did not respond in time.", true, true);
  if (status === 429) {
    if (/quota|insufficient_quota|billing|resource_exhausted.*(day|quota)|exceeded your current/.test(body))
      return make("QUOTA_EXHAUSTED", "The provider's quota for this API key is exhausted.", false, true);
    return make("RATE_LIMITED", "The AI provider is rate limiting requests. Please wait and retry.", true, true);
  }
  if (status === 401) return make("INVALID_KEY", "The API key was rejected by the provider (invalid or revoked).", false, false);
  if (status === 403) return make("PERMISSION_DENIED", "This API key is not allowed to use the configured model.", false, false);
  if (status === 404) return make("MODEL_NOT_FOUND", "The configured model ID was not found for this API key.", false, false);
  if (status === 400) {
    if (/api key not valid|api_key_invalid|invalid api key/.test(body))
      return make("INVALID_KEY", "The API key was rejected by the provider (invalid or revoked).", false, false);
    return make("BAD_REQUEST", `The provider rejected the request: ${(e?.message ?? "").slice(0, 200)}`, false, false);
  }
  if (status && status >= 500) return make("UNAVAILABLE", "The AI provider is temporarily unavailable.", true, true);
  const netCode = e?.code ?? e?.cause?.code ?? "";
  if (/ECONNRESET|ENOTFOUND|ECONNREFUSED|EAI_AGAIN|UND_ERR|ETIMEDOUT/.test(netCode) || /fetch failed|network/.test(body))
    return make("NETWORK", "Could not reach the AI provider (network error).", true, true);
  return make("UNKNOWN", `AI provider error: ${(e?.message ?? String(err)).slice(0, 200)}`, false, false);
}
