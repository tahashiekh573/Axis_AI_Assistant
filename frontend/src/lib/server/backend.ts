import { serverEnv } from "./env";

/** Structured error returned by the FastAPI backend. */
export class BackendError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public retryable = false,
    public details: Record<string, unknown> = {},
  ) {
    super(message);
  }
  toJSON() {
    return { code: this.code, message: this.message, retryable: this.retryable, details: this.details };
  }
}

type Auth = { token: string } | { internal: true } | { none: true };

export async function backendFetch<T = unknown>(
  path: string,
  init: { method?: string; body?: unknown; auth: Auth; headers?: Record<string, string>; timeoutMs?: number } = {
    auth: { none: true },
  },
): Promise<T> {
  const env = serverEnv();
  const headers: Record<string, string> = { Accept: "application/json", ...(init.headers ?? {}) };
  if ("token" in init.auth) headers.Authorization = `Bearer ${init.auth.token}`;
  if ("internal" in init.auth) headers["X-Internal-Token"] = env.internalToken;
  let body: BodyInit | undefined;
  if (init.body instanceof FormData) body = init.body;
  else if (init.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(init.body);
  }
  let res: Response;
  try {
    res = await fetch(`${env.backendUrl}${path}`, {
      method: init.method ?? (body ? "POST" : "GET"),
      headers,
      body,
      cache: "no-store",
      signal: AbortSignal.timeout(init.timeoutMs ?? 30_000),
    });
  } catch (err) {
    throw new BackendError(503, "BACKEND_UNAVAILABLE", "The assistant backend is not reachable.", true, {
      cause: err instanceof Error ? err.name : "unknown",
    });
  }
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const e = (data as { error?: { code?: string; message?: string; retryable?: boolean; details?: object } })?.error;
    throw new BackendError(
      res.status,
      e?.code ?? `HTTP_${res.status}`,
      e?.message ?? "The backend rejected the request.",
      e?.retryable ?? res.status >= 500,
      (e?.details as Record<string, unknown>) ?? {},
    );
  }
  return data as T;
}
