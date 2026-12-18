# Interview guide (for the candidate)

Prepares for the live technical review (brief §12): explain the code, investigate failures and make changes live.

## Know these files

| Question you may get | Open this |
|---|---|
| Where does a chat turn start? | `frontend/src/app/api/chat/route.ts`: session, rate limit, load state, `runAgent`, stream, finalize the plan |
| How does the model call tools? | `frontend/src/lib/ai/agent.ts` (tool loop, 10-step cap), `frontend/src/lib/ai/tools/index.ts` (14 tools, Zod schemas) |
| What does the prompt say? | `frontend/src/lib/ai/prompts/system.ts` (rules, not example dialogues) |
| How is a provider chosen, and when does it fall back? | `frontend/src/lib/ai/providers/manager.ts`, `wrappers.ts`, `errors.ts` |
| How is an action staged, approved and executed? | `backend/app/services/plans.py`: `stage_step`, `validate_step`, `finalize_turn`, `revise_step`, `approve_plan`, `retry_plan`, `_exec_*` |
| How is cross-user access prevented? | `backend/app/auth/deps.py` (identity from the token), `backend/app/repositories/owned.py` (owner-scoped queries), `backend/app/tools/schemas.py` (`extra="forbid"`) |
| How do preferences work? | `backend/app/memory/preferences.py` |
| How does retrieval work? | `backend/app/retrieval/knowledge.py` (search, superseded/untrusted handling), `documents.py` (ingest, chunk) |
| Business card? | `frontend/src/app/api/vision/card/route.ts`, `frontend/src/lib/ai/schemas/card.ts`, `backend/app/vision/cards.py` |
| Schema? | `backend/alembic/versions/0001_initial_schema.py` (exclusion constraint, vector indexes), `docs/database-schema.md` |

## One-minute explanations to practise

1. **"Asked vs executed."** The model can only *stage* steps into a draft plan. At the end of the turn the backend finalizes it. With no calendar change, it runs at once. Otherwise it waits for approval. Approval must quote the current `version` and `payload_hash`, so approving something that has since changed fails with 409. Execution runs each step in its own savepoint with an idempotency key, and status comes from the database.
2. **Why no duplicates on retry.** Each step has an idempotency key from `(plan, ref, tool, canonical args)`. Retry runs only FAILED/BLOCKED steps. The approval endpoint stores the response under the Idempotency-Key. The exclusion constraint on meetings blocks overlaps even if two approvals race.
3. **Why the model cannot act as another user.** The user id never comes from the model or the chat. Tool calls go to FastAPI with the user's session token; the backend reads the user from the token. Schemas reject unknown fields. Every query filters by owner. Foreign ids get 404 and an audit row.
4. **Memory design.** Structured, typed preferences with history, not chat replay. They are loaded into the prompt and also *enforced* at staging, so a model mistake still cannot book a 09:00 internal meeting.
5. **RAG design.** Chunks are owner-scoped, with version, superseded and untrusted flags. Superseded chunks are excluded unless asked for. Untrusted text is wrapped as data. Policy *rules* that the backend enforces come only from trusted documents.
6. **Provider policy.** Gemini by default. OpenAI only by explicit admin choice. Fallback is off by default. When enabled, it is used only for availability errors before any output, never for auth, validation, policy or safety errors.

## How to investigate a failure live

1. Read the plan in the UI (status per step) and **Dev → Tool executions** (attempt, error code, latency).
2. Check the audit log: **Dev → Audit**, or `SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 20;` (`docker compose exec db psql -U axis -d axis_assistant`).
3. Read the backend logs: `docker compose logs backend --since 5m`.
4. Reproduce without the model: call the backend directly (`POST /action-plans/stage`, `/action-plans/{id}/approve`) or write a Pytest using the fixtures in `backend/tests/conftest.py`.
5. Fix, add a regression test, then run `pytest` and `npm test`.

## Likely live changes and where they go

| Change | Where |
|---|---|
| New tool (e.g. `cancel_meeting`) | Pydantic schema + `APPROVAL_REQUIRED_TOOLS` in `backend/app/tools/schemas.py`. Validation and `_exec_cancel_meeting` in `plans.py`. Zod tool in `tools/index.ts`. Label in `plan-card.tsx`. Tests in `test_plans_execution.py`. |
| New preference type | `backend/app/memory/preferences.py` (type, validation, contradiction rule). Enforcement in `validate_step`. Memory page labels. |
| Make drafts need approval | Add `draft_email` to `APPROVAL_REQUIRED_TOOLS`. Update `test_non_protected_actions_execute_without_approval`. |
| Change the default duration | Seeded preference, or the fallback constant in `validate_step` / `calendar.py`. |
| New evaluation case | `evaluation/cases/cases.json` (refs or live turns + checks), then run `run_eval.py --only T56`. |

## Weak spots to admit up front
See `known-limitations.md`, especially:
- The research comparison has not been run on live Gemini (free-tier quota).
- Rate limits are in-memory; there is no CSP and no RLS.
- Live cases are single trials.

## UI questions to expect (V4)

- **"Is the execution timeline showing the model's reasoning?"** No. It renders the AI SDK tool-call parts of the streamed message: input state, output state and the actual tool result (`frontend/src/components/app/execution-timeline.tsx`). Model reasoning is never requested or displayed.
- **"Where does the 'working' indicator come from?"** From `useChat`'s `status` and the running tool parts. There is no timer and no fake progress.
- **"Can the UI approve something the backend would not?"** No. Approve sends `{version, payload_hash}` and an Idempotency-Key. The backend decides, and the card shows the stored result.
- **"How is reduced motion handled?"** `MotionConfig reducedMotion="user"` plus a global CSS rule. Playwright checks that content is fully visible with `prefers-reduced-motion: reduce`.
- **"How do you know there are no hydration errors?"** `e2e/ui.spec.ts` loads every page in both themes and fails on any console error. It found BUG-011, which is now fixed.
