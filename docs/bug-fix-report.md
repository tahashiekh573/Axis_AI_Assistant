# Bug fix report

Bugs found while building and verifying the Axis AI Assistant, each with how it was found, its fix and the check that now covers it.
Severity: **Critical** means security or data integrity, **High** means wrong results or a broken core flow, **Medium** means degraded behaviour or misleading evidence, **Low** means cosmetic or tooling.

| ID | Severity | Area | Symptom | Root cause | Fix | Regression check | Status |
|---|---|---|---|---|---|---|---|
| BUG-001 | Critical | Security | Settings showed the last 4 characters of API keys (an earlier log wrongly said this was fixed) | `maskKey` kept a suffix | Returns only "set (hidden)" / "not set" | V: `env.test.ts` | Fixed |
| BUG-002 | High | Backend | A response could be returned before its DB transaction committed | Commit ran after the response was serialised | Commit before returning | pytest plan tests | Fixed |
| BUG-003 | High | Chat persistence | A stored assistant message could overwrite another one with the same id | Upsert by message id was not scoped to the conversation | Ids scoped and checked per owner/conversation | pytest conversation tests | Fixed |
| BUG-004 | Medium | Config | Changes to the environment were not picked up | Settings cache held stale values | Cache cleared where reconfiguration is expected | V: `manager.test.ts` | Fixed |
| BUG-005 | High | Evaluation | Live evaluation client was never authenticated | httpx does not send a `Secure` cookie to `http://localhost` | Cookie header set explicitly | Runner stop path verified | Fixed |
| BUG-006 | High | Chat / evaluation | Gemini quota exhaustion appeared as "UNKNOWN: No output generated", and a bogus run scored 14 FAIL / 3 PASS | `streamText` swallowed the provider error | `onProviderError` captures the first provider error; runner treats no-output turns as provider stops; bogus results discarded with a README | V: `agent.test.ts` (quota → QUOTA_EXHAUSTED) | Fixed |
| BUG-007 | Medium | Research (LangGraph) | Parallel tool calls raced on the shared plan | `ToolNode` executed plan mutations concurrently | Sequential tool node for plan tools | Research runner | Fixed |
| BUG-008 | Medium | Agent tools | Parallel staging could assign refs out of order | Concurrent plan mutations | Promise queue (`serial`) for stage/revise/cancel | V: `tools.test.ts` | Fixed |
| BUG-009 | Medium | Token use | About 36k input tokens per turn | Verbose tool schemas, full history replay, repeated rules | Lean schemas, compact history, single rule set (turn 1: 28.6k → 10.4k measured with `countTokens`) | `research/results/token-audit-*.json` | Fixed |
| BUG-010 | High | Frontend build | Docker build failed: `Cannot apply unknown utility class shadow-soft` | Tailwind v4 needs `@utility`, not `@layer utilities`, for classes used with `@apply` | Converted to `@utility` blocks | `npm run build`, Docker build | Fixed |
| BUG-011 | Medium | Frontend | React hydration error #418 on every app page | Theme icon rendered from `resolvedTheme`, which is undefined on the server | Theme-dependent icon rendered after mount | E: "every page renders without console errors" | Fixed |
| BUG-012 | Low | Tooling | All Vitest suites failed with "Cannot read properties of undefined (reading 'config')" | Stale `node_modules/.vitest-cache` module cache | Cache moved aside (regenerated automatically) | `npx vitest run` 39/39 | Fixed (workaround documented in `docs/testing.md`) |
| BUG-013 | Medium | Security hardening | Demo passwords had built-in code defaults, so seeding could silently use known values | Defaults in `Settings` | No default; seeding refuses when unset | pytest 79/79; manual seed check | Fixed |
| BUG-014 | Low | UX | Deleting a conversation used the browser `confirm()`; deleting a memory had no confirmation | — | Accessible `useConfirm` dialog | E: memory test confirms "Forget" | Fixed |
| BUG-015 | Low | Evidence | Evaluation logs would be excluded from Git by `*.log` | Global ignore rule | `!evaluation/logs/*.log` exception (logs secret-scanned) | `.gitignore` | Fixed |
| BUG-016 | High | Authorisation | With self-service registration, any new member could open the Dev failure-injection controls (the router only checked "not production") | Dev router had no role check | Dev router requires admin; the nav hides it for members | pytest `test_dev_failure_injection_scoped_to_caller` (members get 403); E2E registered-user test | Fixed |
| BUG-017 | Medium | Evidence | Security probe "non-admin cannot use dev injection" passed for the wrong reason | Probe called a non-existent path (`/dev/failures`) and accepted 404 | Probe uses the real path and requires 403; an admin positive check was added | `security_probes.py` 21/21 | Fixed |

## Found but not changed

| ID | Severity | Note |
|---|---|---|
| OBS-001 | Low | The demo database still holds test data from earlier E2E and evaluation runs (for example "E2E review …" meetings in 2031). It was not deleted, because V4 forbids deleting data without authorisation or a backup. `cd backend && .venv/Scripts/python -m scripts.seed --reset` (README §4) restores a clean demo; it wipes all application data, so the knowledge index must be rebuilt afterwards (`npm run kb:index`, free embedding quota). |
| OBS-002 | Low | ESLint keeps one intentional warning: `window.location.assign("/login")` after a 401, so that a full reload clears client state. |
