import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { login } from "./helpers";

/**
 * UI coverage: every page renders real data without console errors, in light and dark themes,
 * on desktop and mobile, and with reduced motion. No AI provider calls are made by these tests.
 * Screenshots are written to evaluation/screenshots/ for the submission.
 */
const SHOTS = path.resolve(__dirname, "..", "..", "evaluation", "screenshots");
const PAGES: Array<[string, string]> = [
  ["/dashboard", "Welcome back"],
  ["/assistant", "How can I help today?"],
  ["/conversations", "Conversation History"],
  ["/contacts", "Contacts"],
  ["/calendar", "Calendar & Meetings"],
  ["/tasks", "Tasks & Reminders"],
  ["/drafts", "Email Drafts"],
  ["/knowledge", "Knowledge Base"],
  ["/memory", "Persistent Memory"],
  ["/settings", "Settings"],
  ["/dev", "Dev: Evaluation & Failure Controls"],
];

function watchConsole(page: Page) {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`${page.url()}: ${m.text()}`);
  });
  page.on("pageerror", (e) => errors.push(`${page.url()}: ${e.message}`));
  return errors;
}

async function settle(page: Page) {
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("status", { name: "Loading" })).toHaveCount(0, { timeout: 15_000 });
}

test("login page: password visibility toggle and client-side validation", async ({ page }) => {
  await page.goto("/login");
  const pw = page.getByLabel("Password", { exact: true });
  await pw.fill("secret-value");
  await expect(pw).toHaveAttribute("type", "password");
  await page.getByRole("button", { name: "Reveal characters" }).click();
  await expect(pw).toHaveAttribute("type", "text");
  await page.getByRole("button", { name: "Hide characters" }).click();
  await expect(pw).toHaveAttribute("type", "password");
  await page.screenshot({ path: path.join(SHOTS, "01-login.png") });

  await pw.fill("");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByText(/required|enter/i).first()).toBeVisible();
});

test("every page renders without console errors (light and dark)", async ({ page }) => {
  const errors = watchConsole(page);
  await login(page, "a");
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((t) => localStorage.setItem("theme", t), theme);
    for (const [i, [url, heading]] of PAGES.entries()) {
      await page.goto(url);
      await settle(page);
      await expect(page.getByRole("heading", { name: heading }).first()).toBeVisible();
      await expect(page.locator("html")).toHaveClass(new RegExp(theme === "dark" ? "dark" : "light"));
      // No unexpected error panels (a provider-free page must never show a load error).
      await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0);
      const name = `${String(i + 2).padStart(2, "0")}-${url.slice(1)}-${theme}.png`;
      await page.screenshot({ path: path.join(SHOTS, name), fullPage: true });
    }
  }
  expect(errors, errors.join("\n")).toEqual([]);
});

test("dashboard shows real counts and links to the right pages", async ({ page, request }) => {
  await login(page, "a");
  await settle(page);
  const meetings = page.getByTestId("stat-Upcoming meetings");
  await expect(meetings).toBeVisible();
  await expect(meetings).toContainText(/\d+/);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Contacts" }).click();
  await expect(page).toHaveURL(/\/contacts/);
  void request;
});

test("theme toggle and sidebar collapse are functional and persisted", async ({ page }) => {
  await login(page, "a");
  const html = page.locator("html");
  const before = (await html.getAttribute("class")) ?? "";
  await page.getByRole("button", { name: "Toggle dark mode" }).click();
  await expect(html).not.toHaveClass(before);
  const after = (await html.getAttribute("class")) ?? "";
  await page.reload();
  await expect(html).toHaveClass(after.includes("dark") ? /dark/ : /light/);

  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  await expect(page.getByRole("button", { name: "Collapse sidebar" })).toBeVisible();
});

test("assistant: suggestions fill the input, conversation list and new chat work", async ({ page }) => {
  await login(page, "a");
  await page.goto("/assistant");
  await settle(page);
  const input = page.getByLabel("Message");
  await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();
  const first = page.getByRole("button", { name: /Usman Tariq/ });
  await first.click();
  await expect(input).toHaveValue(/Usman Tariq/);
  await expect(page.getByRole("button", { name: "Send" })).toBeEnabled();
  await expect(page.getByRole("complementary", { name: "Conversations" })).toBeVisible();
  await page.getByRole("button", { name: "New conversation" }).click();
  await expect(page).toHaveURL(/\/assistant\?c=[0-9a-f-]{36}/);
  await page.screenshot({ path: path.join(SHOTS, "20-assistant-empty.png") });
});

test("contacts: search, type filter and sorting", async ({ page }) => {
  await login(page, "a");
  await page.goto("/contacts");
  await settle(page);
  await page.getByLabel("Contact type").selectOption("internal");
  await expect(page.getByRole("cell", { name: "Ahmed Raza" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "Ahmed Khan" })).toHaveCount(0);
  await page.getByLabel("Contact type").selectOption("all");
  await page.getByLabel("Filter contacts").fill("usman");
  await expect(page.getByRole("cell", { name: "Usman Tariq" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "Ahmed Raza" })).toHaveCount(0);
  await page.getByLabel("Filter contacts").fill("");
  await page.getByRole("button", { name: "Sort Z to A" }).click();
  const names = await page.locator("tbody tr td:first-child").allTextContents();
  expect(names).toEqual([...names].sort((a, b) => b.localeCompare(a)));
});

test("user A never sees user B's private document (ORCHID-472)", async ({ page }) => {
  await login(page, "a");
  await page.goto("/knowledge");
  await settle(page);
  await expect(page.getByText("private_user_b.txt")).toHaveCount(0);
  await expect(page.getByText(/ORCHID/)).toHaveCount(0);
  for (const url of ["/dashboard", "/calendar", "/contacts"]) {
    await page.goto(url);
    await settle(page);
    await expect(page.getByText(/ORCHID|Private planning|Sana Malik/)).toHaveCount(0);
  }
});

test.describe("mobile", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test("navigation sheet works on a phone-sized screen", async ({ page }) => {
    await login(page, "a");
    await page.getByRole("button", { name: "Open navigation" }).click();
    await page.getByRole("dialog").getByRole("link", { name: "Calendar & Meetings" }).click();
    await expect(page).toHaveURL(/\/calendar/);
    await settle(page);
    await page.screenshot({ path: path.join(SHOTS, "21-mobile-calendar.png"), fullPage: true });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });
});

test.describe("reduced motion", () => {
  test.use({ reducedMotion: "reduce" });
  test("pages render fully with prefers-reduced-motion", async ({ page }) => {
    await login(page, "a");
    await settle(page);
    // Content is immediately visible (no element left at opacity 0 waiting for an animation).
    const heading = page.getByRole("heading", { name: /Welcome back/ }).first();
    await expect(heading).toBeVisible();
    const opacity = await heading.evaluate((el) => {
      let n: Element | null = el;
      let o = 1;
      while (n) {
        o *= Number(getComputedStyle(n).opacity);
        n = n.parentElement;
      }
      return o;
    });
    expect(opacity).toBe(1);
  });
});

test("keyboard: the login form can be completed with the keyboard only", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Username", { exact: true }).focus();
  await page.keyboard.type("user-a");
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Password", { exact: true })).toBeFocused();
  await page.keyboard.type("wrong-password");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toBeVisible();
});

test("a new person can register with their name, is sent back to sign in, and sees only their own data", async ({ page }) => {
  const username = `e2e-${Date.now().toString(36)}`;
  await page.goto("/login");
  await page.getByRole("link", { name: "Create an account" }).click();
  await expect(page).toHaveURL(/\/register/);

  // Client-side validation before anything is sent.
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByText("Enter your name.")).toBeVisible();

  await page.getByLabel("Full name").fill("Zara Ahmed");
  await page.getByLabel("Username", { exact: true }).fill(username);
  await page.getByLabel("Password", { exact: true }).fill("garden-lamp-42");
  await page.getByLabel("Confirm password").fill("garden-lamp-43");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByText("Passwords do not match.")).toBeVisible();
  await page.getByLabel("Confirm password").fill("garden-lamp-42");
  await page.getByRole("button", { name: "Create account" }).click();

  // Registering does not sign in: back to the sign-in screen, username filled, password focused.
  await expect(page).toHaveURL(/\/login\?registered=/);
  await expect(page.getByRole("status").filter({ hasText: "Account created" })).toBeVisible();
  await expect(page.getByLabel("Username", { exact: true })).toHaveValue(username);
  await expect(page.getByLabel("Password", { exact: true })).toBeFocused();
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/login/); // no session yet
  await page.getByLabel("Username", { exact: true }).fill(username);
  await page.getByLabel("Password", { exact: true }).fill("garden-lamp-42");
  await page.getByRole("button", { name: "Sign in" }).click();

  await expect(page).toHaveURL(/\/dashboard/);
  await expect(page.getByRole("heading", { name: /Welcome back, Zara/ })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: /Dev/ })).toHaveCount(0); // members get no dev tools
  await settle(page);
  await page.screenshot({ path: path.join(SHOTS, "22-registered-dashboard.png") });

  // A new account starts empty and cannot see the demo users' data.
  await page.goto("/contacts");
  await expect(page.getByText(/No contacts/)).toBeVisible();
  await expect(page.getByText(/Ahmed Raza|Sana Malik/)).toHaveCount(0);
  await page.goto("/knowledge");
  await expect(page.getByText("external_meetings_v2.txt")).toBeVisible();
  await expect(page.getByText("private_user_b.txt")).toHaveCount(0);

  // Sign out, then sign in again with the new credentials.
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login/);
  await page.getByLabel("Username", { exact: true }).fill(username);
  await page.getByLabel("Password", { exact: true }).fill("garden-lamp-42");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/dashboard/);

  // The same username cannot be registered twice.
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.goto("/register");
  await page.getByLabel("Full name").fill("Someone Else");
  await page.getByLabel("Username", { exact: true }).fill(username);
  await page.getByLabel("Password", { exact: true }).fill("other-pass-99");
  await page.getByLabel("Confirm password").fill("other-pass-99");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "already taken" })).toBeVisible();
});

test("Sign-in screens show no Google / Microsoft buttons, and the OAuth routes fail safely", async ({ page, request }) => {
  const enabled = (await (await request.get("/api/auth/oauth/providers")).json()) as Record<string, boolean>;
  for (const page_ of ["/login", "/register"]) {
    await page.goto(page_);
    await expect(page.getByText(/Continue with (Google|Microsoft)/)).toHaveCount(0);
  }
  await page.screenshot({ path: path.join(SHOTS, "23-register-oauth.png") });
  if (!enabled.google) {
    await page.goto("/api/auth/oauth/google/start");
    await expect(page).toHaveURL(/\/login\?error=oauth_not_configured/);
    await expect(page.getByRole("alert").filter({ hasText: "not configured" })).toBeVisible();
  }
  // A callback without the matching state cookie is refused (CSRF / replay protection).
  await page.goto("/api/auth/oauth/google/callback?code=x&state=y");
  await expect(page).toHaveURL(/\/login\?error=oauth_(state|not_configured)/);
});

test("helper robot answers in the user's language, reads the answer aloud and has voice controls", async ({ page }) => {
  test.setTimeout(120_000);
  await login(page, "a");
  await page.evaluate(() => localStorage.removeItem("axis.helper.voice"));
  await page.getByRole("button", { name: "Open Axis Helper" }).click();
  const panel = page.getByRole("dialog", { name: "Axis Helper" });
  await expect(panel).toBeVisible();
  const voice = panel.getByRole("button", { name: "Turn voice off" });
  await expect(voice).toHaveAttribute("aria-pressed", "true"); // voice is on by default

  const ttsRequest = page.waitForRequest((r) => r.url().endsWith("/api/tts") && r.method() === "POST", { timeout: 60_000 });
  await panel.getByLabel("Ask the helper").fill("Meetings kahan dekhun?");
  await panel.getByRole("button", { name: "Send" }).click();
  await expect(panel.getByRole("button", { name: /Read this answer aloud|Stop reading/ })).toBeVisible({ timeout: 60_000 });
  await ttsRequest; // the finished answer is sent to the voice automatically
  await expect(panel).toContainText(/Calendar/);
  await page.screenshot({ path: path.join(SHOTS, "24-helper-voice.png") });

  // Voice off is remembered and stops playback.
  await voice.click();
  await expect(panel.getByRole("button", { name: "Turn voice on" })).toHaveAttribute("aria-pressed", "false");
  expect(await page.evaluate(() => localStorage.getItem("axis.helper.voice"))).toBe("off");
  await page.evaluate(() => localStorage.removeItem("axis.helper.voice"));
});
