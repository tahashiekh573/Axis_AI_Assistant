import path from "node:path";
import { loadEnvConfig } from "@next/env";
import { expect, type APIRequestContext, type Page } from "@playwright/test";

loadEnvConfig(path.resolve(__dirname, "..", ".."), true, { info: () => {}, error: console.error }, true);

export const BACKEND = process.env.E2E_BACKEND_URL ?? "http://localhost:8000";
export const USERS = {
  a: { username: "user-a", password: process.env.DEMO_USER_A_PASSWORD ?? "", name: "Amina Test" },
  b: { username: "user-b", password: process.env.DEMO_USER_B_PASSWORD ?? "", name: "Bilal Test" },
};

export async function login(page: Page, who: keyof typeof USERS) {
  await page.goto("/login");
  await page.getByLabel("Username", { exact: true }).fill(USERS[who].username);
  await page.getByLabel("Password", { exact: true }).fill(USERS[who].password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/dashboard/);
}

/** Session token from the HTTP-only cookie (test setup only; the browser app never reads it). */
export async function sessionToken(page: Page) {
  const c = (await page.context().cookies()).find((x) => x.name === "axis_session");
  if (!c) throw new Error("no session cookie");
  return c.value;
}

export async function backend<T>(request: APIRequestContext, token: string, method: string, p: string, data?: unknown): Promise<T> {
  const res = await request.fetch(`${BACKEND}${p}`, { method, headers: { Authorization: `Bearer ${token}` }, data });
  if (!res.ok()) throw new Error(`${method} ${p} -> ${res.status()} ${await res.text()}`);
  return (await res.json()) as T;
}
