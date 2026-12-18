# Testing

All numbers below are from actual runs on the candidate's machine. Nothing here is estimated.
`docs/final-verification.md` holds the final run log; this file explains what each layer covers and how to run it.

## Layers

| Layer | Tool | Location | Count | Needs |
|---|---|---|---|---|
| Backend unit + integration | Pytest | `backend/tests/` | 79 tests | PostgreSQL + pgvector (Docker `db` service) |
| Frontend unit | Vitest | `frontend/src/**/*.test.ts` | 39 tests (10 files) | nothing |
| End-to-end (browser) | Playwright (system Chrome) | `frontend/e2e/` (`app.spec.ts` 6, `ui.spec.ts` 10) | 16 tests | full stack running on :3000 / :8000 |
| Evaluation harness | Python | `evaluation/` | 55 cases | deterministic: the above; live: a Gemini/OpenAI key |
| Research experiment | TS + Python | `research/` | 13 scenarios × 2 approaches | Gemini key |

Pytest files:

| File | Tests | Covers |
|---|---|---|
| `test_auth_security.py` | 25 | login, Argon2id, token forgery (`alg:none`, other secret, swapped subject, expiry), logout revocation, login rate limit, per-user isolation of every resource, audit of cross-user attempts, `user_id` injection into tools, internal token, admin-only provider switch, error redaction, failure injection scoping and absence in production |
| `test_plans_execution.py` | 21 | approval gate, dependency order, stale version, replay, Idempotency-Key, revision, contextual correction, update vs duplicate, reject, partial failure + retry, BLOCKED dependents, bounded retries, de-duplication, concurrent approvals, DB exclusion constraint |
| `test_scheduling_memory.py` | 15 | ambiguous contact, availability, conflicts, past times, preferences (enforced, override, history, contradiction, delete, persistence across restart), policy enforcement, reminders, drafts never sent |
| `test_rag_cards.py` | 15 | index-missing, citations, superseded filtering, private document isolation, embedding space separation, dimension checks, untrusted text, upload validation, business-card extraction validation / correction / duplicates / isolation |
| `test_consistency.py` | 3 | DB commit happens before the response is sent, message-id overwrite across conversations, step preview content |

The tests use a deterministic hash embedding (`conftest.py`), so no model is called. The same vectors are produced in TypeScript (`frontend/src/test/fixtures/hash_embed_python.json` is checked by Vitest), which keeps the two sides from drifting.

## Commands

```bash
# Database (once)
docker compose up -d db

# Backend
cd backend
.venv/Scripts/python -m pytest          # Windows; use .venv/bin/python on Linux/macOS

# Frontend unit
cd frontend
npm test                                   # vitest run
npm run typecheck
npm run lint

# End-to-end (stack must be running: docker compose up -d, or the dev servers)
cd frontend
npm run test:e2e

# Evaluation harness (writes evaluation/results/)
cd backend
.venv/Scripts/python ../evaluation/scripts/run_eval.py --skip-live         # deterministic only, no model calls
.venv/Scripts/python ../evaluation/scripts/run_eval.py --only T36,T37      # selected live Gemini cases
```

`run_eval.py` runs Pytest, Vitest and Playwright itself and maps each deterministic case to named tests (see `refs` in `evaluation/cases/cases.json`). A case passes only if every referenced test passed.

New Vitest files (2026-12-17):
- `tools/tools.test.ts`: parallel tool calls in one response are staged one at a time, in call order (refs s1/s2/s3 match, even when the first backend call is slowest); the queue survives a failed call; no `user_id` or `update_preference` in the model-facing schemas.
- `agent.test.ts`: history compaction, and a quota error inside the stream is reported as `QUOTA_EXHAUSTED`, not as the generic error.
- `server/env.test.ts`: the key hint shows no key characters.

New tests (V4 pass, 2026-12-17):
- `components/app/markdown.test.ts` (3): the chat Markdown renderer builds React elements only, drops `<script>`/`<img>` injection and allows only `http(s)` links.
- `e2e/ui.spec.ts` (10): login toggle and validation; every page in light and dark with **no console errors** (screenshots to `evaluation/screenshots/`); dashboard counts; theme and sidebar persistence; assistant suggestions and New conversation; contacts search, filter and sort; ORCHID-472 isolation in the UI; mobile navigation without horizontal overflow; reduced motion; keyboard-only login.

Additional checks (outside the test runners):

```bash
# Local security probes (auth, Origin, proxy allow-list, SQLi, IDOR, header spoofing, key exposure)
backend/.venv/Scripts/python evaluation/scripts/security_probes.py evaluation/logs/security-probes.json
# Read-only database integrity checks against the real PostgreSQL
docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -F " | " -f -' < evaluation/scripts/db_integrity.sql
```

If every Vitest suite fails with `Cannot read properties of undefined (reading 'config')`, the module cache `frontend/node_modules/.vitest-cache` is stale. Move it away (it is regenerated) and run again.

## Modes are reported separately

| Mode | Model calls | Cost | Where reported |
|---|---|---|---|
| deterministic | none (hash embeddings, staged tools called directly) | 0 | CSV rows T01–T35 |
| mock | labeled mock provider (`AXIS_PROVIDER=mock` or no key) | 0 | Vitest `mock.test.ts`; never counted as live |
| live_gemini | real Gemini calls via the app's `/api/chat` | metered tokens, priced at published paid-tier rates | CSV rows T36–T54 |
| live_openai | real OpenAI calls | chargeable | CSV row T55, NOT RUN until the candidate approves |

A case that could not run (provider down, no approval, no key) is recorded as `NOT RUN` with the reason. It is never counted as PASS.

## Failure injection

Failure injection exists only for testing. `/dev/failure-injections` is mounted only when `APP_ENV` is not `production` (test: `test_dev_router_absent_in_production`). Each injection applies only to the user who created it (`test_dev_failure_injection_scoped_to_caller`). The Dev page in the UI calls the same endpoint.

## Bugs that tests found during development

- **Commit after response.** FastAPI's default yield-dependency scope ran the DB commit after the response had been sent, so a quick follow-up read could return stale data. The Playwright memory test caught this. Fix: `Depends(get_db, scope="function")` on every route. Regression test: `test_database_session_commits_before_the_response_is_sent`.
- **Message-id overwrite.** A client-chosen message id that was reused in another conversation of the same user overwrote the earlier message. Fix: 409 `MESSAGE_ID_CONFLICT`. Regression test added.
- **Approval card lacked resolved details.** Fix: step `preview` column (migration `0002_step_preview`). Regression test added.

## Not covered

- No load or soak testing. Rate limits are in-process and were only unit-tested.
- No pixel-diff visual regression and no automated WCAG audit (axe). Accessibility is checked through roles, labels, keyboard use and reduced motion in Playwright, and screenshots were reviewed by eye.
- Live model behaviour is non-deterministic. Live evaluation cases are single runs, not repeated trials.
