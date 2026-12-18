/** Shared helpers for the research harness (run with tsx from frontend/, see research/README.md). */
import path from "node:path";
import { loadEnvConfig } from "@next/env";

export const ROOT = path.resolve(__dirname, "..", "..", "..");
loadEnvConfig(ROOT, true, { info: () => {}, error: console.error }, true);

export const BACKEND = (process.env.RESEARCH_BACKEND_URL ?? process.env.BACKEND_URL ?? "http://localhost:8000").replace(/\/$/, "");

export async function http<T>(method: string, p: string, token?: string, body?: unknown): Promise<T> {
  const res = await fetch(`${BACKEND}${p}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${p} -> ${res.status} ${text.slice(0, 300)}`);
  return (text ? JSON.parse(text) : null) as T;
}

export async function loginUserA() {
  const r = await http<{ access_token: string; user: { id: string; display_name: string } }>("POST", "/auth/login", undefined, {
    username: "user-a",
    password: process.env.DEMO_USER_A_PASSWORD,
  });
  return r;
}
