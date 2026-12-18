import { defineConfig, devices } from "@playwright/test";

/**
 * E2E tests run against an already running stack (docker compose up, or backend + `npm start`).
 * They make NO AI provider calls unless E2E_LIVE=1 is set (see e2e/live.spec.ts).
 */
export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: [["list"], ["json", { outputFile: "test-results/e2e-results.json" }]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  // Uses the locally installed Google Chrome (channel "chrome") so no browser download is needed.
  projects: [{ name: "chrome", use: { ...devices["Desktop Chrome"], channel: "chrome" } }],
});
