"use client";

import { useCallback, useEffect, useState } from "react";

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public retryable = false, public details: Record<string, unknown> = {}) {
    super(message);
  }
}

/** Calls a same-origin Next.js route. Paths not starting with /api go through the backend proxy. */
export async function api<T = unknown>(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<T> {
  const url = path.startsWith("/api/") ? path : `/api/backend/${path.replace(/^\//, "")}`;
  const headers: Record<string, string> = { ...(init.headers ?? {}) };
  let body: BodyInit | undefined;
  if (init.body instanceof FormData) body = init.body;
  else if (init.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(init.body);
  }
  const res = await fetch(url, { method: init.method ?? (body ? "POST" : "GET"), headers, body, credentials: "same-origin" });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const e = data?.error ?? {};
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- a full reload is intended here
    if (res.status === 401 && typeof window !== "undefined" && !url.includes("/auth/login")) window.location.assign("/login"); // full reload clears client state after the session ended
    throw new ApiError(res.status, e.code ?? `HTTP_${res.status}`, e.message ?? "Request failed.", !!e.retryable, e.details ?? {});
  }
  return data as T;
}

/** Minimal data hook: loads on mount and when the path changes; reload() refetches. */
export function useApi<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(!!path);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    api<T>(path)
      .then((d) => {
        if (cancelled) return;
        setData(d);
        setError(null);
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof ApiError ? e : new ApiError(0, "NETWORK", "Network error."));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [path, tick]);
  const reload = useCallback(() => {
    setLoading(true);
    setTick((t) => t + 1);
  }, []);
  return { data, error, loading, reload, setData };
}

export function fmtDateTime(iso: string | null | undefined, tz = "Asia/Karachi") {
  if (!iso) return "—";
  return new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
}
