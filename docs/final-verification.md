# Final verification

Last run on 2026-12-17 at about 14:50–15:20 UTC (V4 pass) on the candidate's Windows 10 machine. It ran against the Docker stack (`db`, `backend`, `frontend` on 127.0.0.1), rebuilt with the V4 UI, the hydration and Tailwind fixes, and the removed demo-password defaults. Every number here comes from tool output in that session. Logs are in `evaluation/logs/`.

## Results

| Check | Command | Result |
|---|---|---|
| Backend tests | `cd backend && .venv/Scripts/python -m pytest` | **79 passed** (0 failed, 0 skipped), `evaluation/logs/pytest.log`, `pytest-junit.xml` |
| Frontend unit tests | `cd frontend && npm test` | **39 passed** (10 files) |
| Type check | `npm run typecheck` | 0 errors |
| Lint | `npm run lint` | 0 errors, 1 warning (intentional `window.location.assign` on 401) |
| Production build | `npm run build` and the frontend Docker image build | compiled, type-checked, image built (`evaluation/logs/next-build-local.log`, `frontend-build.log`) |
| End-to-end (browser) | `npm run test:e2e` (system Chrome, against Docker stack) | **16 passed** (`evaluation/logs/playwright-final.log`; 25 screenshots in `evaluation/screenshots/`) |
| Evaluation, deterministic | `run_eval.py --skip-live …` | **35 / 35 PASS** (`evaluation/logs/eval-deterministic.log`) |
| Security probes | `evaluation/scripts/security_probes.py` | **20 / 20 PASS** (`evaluation/logs/security-probes.json`) |
| Database integrity | `evaluation/scripts/db_integrity.sql` (read-only) | **0 problems** in 10 checks (`evaluation/logs/db-integrity.log`) |
| Secret scan | workspace scan for `.env` values and key patterns | no real secrets outside `.env`; matches only in synthetic test fixtures. Synthetic demo passwords are in `.env.example` by design |
| Evaluation, live Gemini | `run_eval.py --resume` | **19 NOT RUN**: free-tier daily quota exhausted. The stop path was checked live at 14:03 UTC: it stopped at T36 with `QUOTA_EXHAUSTED`, progress saved, resume printed. |
| Evaluation, live OpenAI | — | **1 NOT RUN** (chargeable; budget $0) |
| Research experiment | both runners | **NOT RUN**: same quota. Resume path checked for A and B at 14:04 UTC. Request sizes measured with `countTokens`: see `free-tier-runbook.md`. |
| Stack health | `docker compose ps`, `GET /api/health` | db, backend, frontend healthy; 200 |
| Secrets in images | `find / -name ".env*"` in frontend image; same check on backend image earlier | none found |
| Key exposure | `GET /api/providers` | `keyHint: "set (hidden)"` for both providers (no key characters) |
| Gemini connection | Settings → Test | verified at 08:06 UTC (2,521 ms, chat "OK", 768-dim embedding); 503/timeouts from 08:35; 429 quota from 08:56 |

## Live smoke evidence (Gemini, before the outage, synthetic data)

Done by hand through the app, recorded in `docs/development-progress.md` session 2. These are **not** evaluation results, and each was a single run.
- Ambiguous "Ahmed": the assistant asked which one; 2 model calls, 7,927 input / 74 output tokens.
- 2 PM conflict with the seeded "Engineering sync" was detected. "Make it 3 PM" produced a plan PENDING_APPROVAL with create_meeting (30 min from policy), create_reminder 14:00 and draft_email (6 calls, 36,349 / 582 tokens).
- With a reminder failure injected: a stale-version approval got 409. Approve gave PARTIALLY_FAILED. An idempotent replay returned the stored result. Retry gave SUCCEEDED, the reminder succeeded on attempt 2, and there was one meeting.
- user-b received 404 for user-a's plan, approval, contact and conversation.
- Business card: Sara Noor / NORTHSTAR DEMO STUDIO / Partnerships Lead / sara.noor@example.com / phone **null** / northstar.example.com. A fake PNG was rejected.

## Requirement status

| Requirement | Status |
|---|---|
| F1 Request understanding | Implemented and verified (deterministic); observed live in smoke tests; live eval NOT RUN |
| F2 Contextual conversation | Implemented and verified (deterministic + Playwright); live eval NOT RUN |
| F3 Persistent memory | Implemented and verified (incl. restart); live eval NOT RUN |
| F4 Business card image-to-action | Implemented and verified (validation, duplicates, isolation); live extraction observed once; live eval NOT RUN |
| F5 Knowledge (RAG) | Implemented and verified (citations, superseded, isolation, untrusted); live search observed; live eval NOT RUN |
| F6 Tools + approval | Implemented and verified (14 tools; approval, versioning, idempotency; Playwright UI approval) |
| F7 Failure handling | Implemented and verified (injection, partial failure, retry, no duplicates, concurrency) |
| F8 Security and isolation | Implemented and verified (auth, token forgery, isolation, audit, redaction; local probes 20/20). Not implemented: CSP, DB row-level security |
| Gemini provider | Implemented and verified live (connection, chat, tools, vision, embeddings) |
| OpenAI provider | Implemented but not verified (mock-tested only; no chargeable call made; budget $0) |
| Provider settings / switching / fallback rules | Implemented and verified (unit + backend tests) |
| Research comparison (A vs B) | Partially implemented: both approaches, dataset and scorer exist; measured comparison not run |
| Evaluation ≥ 20 cases | 55 defined; 35 run (all PASS); 20 NOT RUN |
| AWS | Not implemented (proposal only, as instructed) |
| Premium UI (V4) | Implemented and verified (Playwright UI suite, screenshots; see `ui-ux-improvement-report.md`) |
| Demo recording, Git repository | Not done here (candidate's tasks) |
