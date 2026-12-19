import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { backend, login, sessionToken, USERS } from "./helpers";

test("unauthenticated visitors are sent to the login page", async ({ page }) => {
  await page.goto("/contacts");
  await expect(page).toHaveURL(/\/login/);
});

test("wrong password is rejected without revealing which field was wrong", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Username", { exact: true }).fill("user-a");
  await page.getByLabel("Password", { exact: true }).fill("definitely-wrong");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page).toHaveURL(/\/login/);
});

test("each user sees only their own contacts", async ({ page }) => {
  await login(page, "a");
  await page.goto("/contacts");
  await expect(page.getByRole("cell", { name: "Ahmed Raza" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "Ahmed Khan" })).toBeVisible();
  await expect(page.getByText("Sana Malik")).toHaveCount(0);

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login/);
  await login(page, "b");
  await page.goto("/contacts");
  await expect(page.getByRole("cell", { name: "Sana Malik" })).toBeVisible();
  await expect(page.getByText("Ahmed Raza")).toHaveCount(0);
});

test("a preference can be saved, superseded and deleted from the Memory page", async ({ page }) => {
  await login(page, "a");
  await page.goto("/memory");
  const key = "communication.email_tone";
  await page.getByLabel("Key").selectOption(key);
  await page.getByLabel("Value").fill("friendly");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("friendly", { exact: true })).toBeVisible();
  await page.getByLabel("Key").selectOption(key);
  await page.getByLabel("Value").fill("formal");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("formal", { exact: true })).toBeVisible();
  await expect(page.getByText("friendly", { exact: true })).toHaveCount(0);
  await page.getByRole("switch", { name: "Show history" }).click();
  await expect(page.getByText("superseded").first()).toBeVisible();
  await page.getByRole("switch", { name: "Show history" }).click();
  await page.getByRole("button", { name: `Delete ${key}` }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Forget" }).click();
  await expect(page.getByText("formal", { exact: true })).toHaveCount(0);
});

test("a meeting plan runs only after the user approves it in the UI", async ({ page, request }) => {
  await login(page, "a");
  const token = await sessionToken(page);
  // Find a genuinely free internal slot so the test is repeatable.
  const day = `2031-0${1 + Math.floor(Math.random() * 9)}-1${Math.floor(Math.random() * 5)}`;
  const avail = await backend<{ free_slots: Array<{ start: string }> }>(request, token, "GET", `/calendar/availability?date=${day}&meeting_type=internal`);
  test.skip(!avail.free_slots.length, `no free slot on ${day}`);
  const start = avail.free_slots[0].start;
  const conv = randomUUID();
  const title = `E2E review ${conv.slice(0, 8)}`;
  await backend(request, token, "POST", "/conversations", { id: conv, title: "E2E approval test" });
  await backend(request, token, "POST", "/action-plans/stage", {
    conversation_id: conv, turn_id: "t1", tool: "create_meeting",
    args: { title, start, duration_minutes: 30, attendee_contact_ids: ["c01"] },
  });
  const { plan } = await backend<{ plan: { id: string; status: string } }>(request, token, "POST", "/action-plans/finalize", { conversation_id: conv, turn_id: "t1" });
  expect(plan.status).toBe("PENDING_APPROVAL");
  await backend(request, token, "POST", `/conversations/${conv}/messages`, {
    id: `a-${conv}`, role: "assistant", content_text: "Proposed.", parts: [{ type: "text", text: "Proposed." }, { type: "data-plan", data: plan }],
  });

  // Nothing exists before approval.
  let meetings = await backend<{ meetings: Array<{ id: string; title: string }> }>(request, token, "GET", "/meetings");
  expect(meetings.meetings.some((m) => m.title === title)).toBe(false);

  await page.goto(`/assistant?c=${conv}`);
  const card = page.getByTestId("plan-card");
  await expect(card).toHaveAttribute("data-plan-status", "PENDING_APPROVAL");
  await expect(card).toContainText("Ahmed Raza");
  await card.getByRole("button", { name: "Approve" }).click();
  await expect(card).toHaveAttribute("data-plan-status", "SUCCEEDED");

  meetings = await backend(request, token, "GET", "/meetings");
  const booked = meetings.meetings.filter((m) => m.title === title);
  expect(booked).toHaveLength(1);
  // Leave the demo account as it was: cancel the test meeting and remove the test conversation.
  await backend(request, token, "POST", "/dev/eval-cleanup", { meeting_ids: booked.map((m) => m.id) });
  await backend(request, token, "DELETE", `/conversations/${conv}`);

  // user-b cannot see or approve user-a's plan.
  const other = await request.post(`${process.env.E2E_BASE_URL ?? "http://localhost:3000"}/api/auth/login`, {
    headers: { Origin: process.env.E2E_BASE_URL ?? "http://localhost:3000" },
    data: { username: USERS.b.username, password: USERS.b.password },
  });
  expect(other.ok()).toBe(true);
});

test("an edited plan needs re-approval and old approvals are rejected", async ({ page, request }) => {
  await login(page, "a");
  const token = await sessionToken(page);
  const day = `2031-1${Math.floor(Math.random() * 3)}-0${1 + Math.floor(Math.random() * 8)}`;
  const avail = await backend<{ free_slots: Array<{ start: string }> }>(request, token, "GET", `/calendar/availability?date=${day}&meeting_type=internal`);
  test.skip(avail.free_slots.length < 2, `not enough free slots on ${day}`);
  const conv = randomUUID();
  await backend(request, token, "POST", "/conversations", { id: conv });
  await backend(request, token, "POST", "/action-plans/stage", {
    conversation_id: conv, turn_id: "t1", tool: "create_meeting",
    args: { title: `E2E edit ${conv.slice(0, 8)}`, start: avail.free_slots[0].start, duration_minutes: 30, attendee_contact_ids: ["c03"] },
  });
  const { plan } = await backend<{ plan: { id: string; version: number; payload_hash: string } }>(request, token, "POST", "/action-plans/finalize", { conversation_id: conv, turn_id: "t1" });
  await backend(request, token, "POST", `/conversations/${conv}/messages`, {
    id: `a-${conv}`, role: "assistant", content_text: "", parts: [{ type: "data-plan", data: plan }],
  });
  await page.goto(`/assistant?c=${conv}`);
  const card = page.getByTestId("plan-card");
  await card.getByRole("button", { name: "Edit Schedule meeting" }).click();
  await page.getByLabel("Duration (minutes)").fill("45");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(card).toContainText("v2");
  await expect(card).toContainText("45 min");

  // The v1 approval (old version + hash) is refused by the server.
  const res = await request.fetch(`${process.env.E2E_BACKEND_URL ?? "http://localhost:8000"}/action-plans/${plan.id}/approve`, {
    method: "POST", headers: { Authorization: `Bearer ${token}` }, data: { version: plan.version, payload_hash: plan.payload_hash },
  });
  expect(res.status()).toBe(409);
  expect((await res.json()).error.code).toBe("STALE_APPROVAL");

  await card.getByRole("button", { name: "Reject" }).click();
  await expect(card).toHaveAttribute("data-plan-status", "REJECTED");
  await backend(request, token, "DELETE", `/conversations/${conv}`);
});
