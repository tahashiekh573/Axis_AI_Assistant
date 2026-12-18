# Development progress

Living log so work can resume across sessions. "Done" means implemented AND exercised (test or manual
smoke run listed in Evidence). Anything else says so.

## Status by phase

| Phase | Status | Evidence |
|---|---|---|
| 01 Assessment analysis & environment | Done | docs/environment-check.md, docs/requirements-analysis.md |
| 02-03 Research & architecture selection | Architecture done; both experiment approaches implemented; **comparison NOT RUN** (Gemini 503, then free-tier daily quota) | docs/research_report.md, research/results/attempts/ |
| 04 Project init & Docker | Done; images built, stack healthy | docker-compose.yml, infrastructure/docker/ |
| 05 Database, migrations, seeding | Done | alembic 0001 + 0002, scripts/seed.py |
| 06 Auth & isolation | Done | tests/test_auth_security.py; Playwright; live cross-user smoke |
| 07 Backend REST & tools | Done | backend/app/api/*, pytest |
| 08 OpenAI + Gemini providers | Gemini verified live (08:06 UTC), later unavailable/quota; OpenAI configured, NOT tested (chargeable, awaiting approval) | Settings test, research/results/attempts/README.md |
| 09 AI SDK orchestration | Done (live Gemini smoke) | src/lib/ai/agent.ts, src/app/api/chat/route.ts |
| 10 Context & memory | Done | pytest + Playwright + chat smoke |
| 11 Approval engine | Done | pytest + Playwright + live smoke |
| 12 Failure handling | Done | pytest + live inject/retry smoke |
| 13 RAG | Done | pytest + live search smoke |
| 14 Business card | Done | pytest + live extraction (phone=null) |
| 15 Frontend | Done; dashboard + 11 pages (V4 UI) | tsc, eslint (0 errors), next build, Playwright 16/16 |
| 16 Comparative experiment | **NOT RUN** (see Blockers) | research/results/attempts/ |
| 17 Tests & evaluation | pytest 79, Vitest 39, Playwright 16; eval 35 deterministic PASS, 20 live NOT RUN; security probes 20/20; DB integrity clean | docs/final-verification.md |
| 18 Docs & verification | Done (results pending live runs) | docs/ |

## Log

### 2026-12-17 (session 1)
- Workspace contained only `AI_Engineering_Assessment/` (no prior implementation). Read the brief (5 pages),
  START_HERE.txt, seed_data.json, all 4 policies, templates, and viewed business_card.png.
- Environment verified (see docs/environment-check.md). Docker Desktop was not running; started it.
- Verified current model IDs from official docs + SDK type lists: Gemini `gemini-3.8-flash`,
  `gemini-embedding-001`; OpenAI `gpt-6-luna`, `gpt-6.1-terra`, `text-embedding-3-small`.
- Read AI SDK v7 bundled docs (node_modules/ai/docs): v7 uses `instructions`, `isStepCount`, `onEnd`,
  `createUIMessageStreamResponse({stream: toUIMessageStream(...)})`, `LanguageModelV4`.
- Backend: schema migration, seed, auth (Argon2id + JWT bound to revocable sessions), tools, plan engine.
- `pytest`: 76 passed. Mutation check: disabling stale-approval check or idempotency makes tests fail.

### 2026-12-17 (session 2)
- BFF routes: backend proxy (allow-list; /internal and assistant-only staging endpoints unreachable),
  providers status/test/switch, vision card (magic-byte check), knowledge index/search.
- Migration 0002: `action_steps.preview` so the approval card shows server-resolved attendees, end time,
  reminder time and recipient (previously only raw args were visible).
- Fixed: root `.env` was ignored by Next.js because `@next/env` caches the first load; now force-reloaded.
- Fixed: key hint showed the last 4 key characters; now reveals none.
- UI: login, shell (sidebar, provider badge, demo clock, theme), assistant chat (streaming, tool chips,
  citations, plan cards with approve/reject/edit/retry, card upload + review), conversations, contacts,
  calendar, tasks & reminders, drafts, knowledge base, memory, settings, dev controls.
- Live Gemini smoke (synthetic data only): connection test verified; KB indexed; ambiguous "Ahmed" → asked
  which one; 2 PM conflict with seeded Engineering sync detected; 3 PM → 3-step plan pending approval with
  policy 30-min duration; stale version rejected; injected reminder failure → PARTIALLY_FAILED → retry ran
  only the reminder; idempotent replay; user-b got 404 for all of user-a's resources; card extraction
  left phone empty.

### 2026-12-17 (session 3)
- Fixes found by E2E: DB commit ran after the response (`scope="function"` on get_db); message-id overwrite
  across conversations (409 MESSAGE_ID_CONFLICT); both have regression tests.
- Found that the session-2 "key hint" fix had NOT been applied (`maskKey` still returned the last 4 chars).
  Fixed and added `env.test.ts`. The log entry above was written before the code was checked.
- Rate limits on chat (20/min) and vision (10/min). Docker images built and scanned (no `.env`).
- Research harnesses A (AI SDK) and B (LangGraph), shared dataset/prompt/tools, scorer. Evaluation runner and
  55 cases.
- Gemini: 503 UNAVAILABLE from about 08:35 UTC, then at 08:56 UTC 429 with quota id
  `GenerateRequestsPerDayPerProjectPerModel-FreeTier` (20 requests/day). Experiment and live cases postponed.
- Docs: testing, requirements analysis/traceability, ai-tool-usage, known-limitations, research report,
  demo script, interview guide, submission checklist, AWS proposal, research/evaluation READMEs.

### 2026-12-17 (session 4: $0 budget)
- Candidate decision: free resources only. No Gemini billing, no OpenAI calls, no paid fallback.
- Token audit with `countTokens` (no generation quota). Tool schemas cut 2,728 → 1,884 tokens per call.
  Prompt asks for batched calls, and plan mutations are serialised in call order so parallel staging keeps
  refs valid. Redundant availability/preferences calls skipped. History compacted. 15 → 14 tools
  (`update_preference` merged into `save_preference`).
- Evaluation and research runners are resumable and stop cleanly on quota. Fixed the eval client cookie
  (Secure cookie not sent by httpx) and the chat route hiding QUOTA_EXHAUSTED behind "No output generated".
  One bogus run (scored empty replies) was found, discarded and documented.
- Docker Desktop had stopped and was restarted. Images rebuilt. DB reseeded and KB re-indexed.
  pytest 79, Vitest 36, Playwright 6, eval deterministic 35/35.

### 2026-12-17 (session 5: V4 finalisation)
- UI: new design tokens and motion system, login redesign, collapsible app shell, new Dashboard, chat with conversation sidebar, Markdown, copy, execution timeline (real tool calls only), retry after a provider error, interactive plan cards (dependencies, approval flag, per-step retry). Search, filters, sorting and confirm dialogs on the pages.
- Bugs fixed: BUG-010 to BUG-015 (`docs/bug-fix-report.md`).
- Verification: pytest 79/79, Vitest 39/39, Playwright 16/16, eval deterministic 35/35, security probes 20/20, DB integrity 0 problems, secret scan clean. Logs in `evaluation/logs/`, screenshots in `evaluation/screenshots/`.
- No model calls made (quota still exhausted; V4 forbids probing).

## Blockers
- Gemini free-tier quota (20 requests/model/day): the remaining live work needs about 110–160 requests,
  so about 6–8 days of daily resumable runs (`docs/free-tier-runbook.md`).
- OpenAI: chargeable, so not run (budget $0).

## Next steps
- Daily after 08:00 UTC: `run_eval.py --resume`, research A, research B, then `score.py`.
- Then fill in `docs/research_report.md` §Results and `docs/final-verification.md` from the output files.
