# AI-tool usage

Brief §09 asks for the tools used, the decisions made, at least one concrete AI-generated suggestion that was corrected or validated, and evidence of verification.

## Tools used

| Tool | Used for |
|---|---|
| Claude Code (Claude Opus 5.5, VS Code extension) | Most of the code, tests, Docker files, evaluation harness, research harness and these documents, written from the candidate's development prompt. |
| Official documentation, read during development | AI SDK v7 type declarations in `node_modules/ai`, Next.js 16 docs in `node_modules/next/dist/docs`, FastAPI, SQLAlchemy, pgvector, LangGraph, Gemini and OpenAI API docs. See the sources table in `research_report.md`. |
| Google Gemini (`gemini-3.8-flash`, `gemini-embedding-001`) | Runtime model for the app, live evaluation and the research experiment. Not used to write code. |

The candidate supplied the requirements and development rules (security constraints, provider policy, no fabricated results, no external publishing) and must review the result. **The candidate should read this whole file and the code before the live review**: brief §12 expects every part to be explained and changed live.

## Working method

1. Write the deterministic backend (approval engine, isolation, memory, retrieval) and its Pytest suite before connecting a model.
2. Check every behaviour claim with a test or a recorded live run, never with the model's own description.
3. When a test fails, fix the code, not the test, unless the test itself is wrong. Record which it was.
4. Record numbers (latency, tokens, pass counts) only from actual output files.

## Suggestions corrected or validated, with evidence

Each row is a case where the first AI-generated version was wrong and verification caught it.

| # | What was suggested / written first | What was wrong | How it was found | Fix and evidence |
|---|---|---|---|---|
| 1 | FastAPI DB session as a plain `yield` dependency (`Depends(get_db)`), the pattern most examples show. | In the installed FastAPI, yield-dependency teardown (the commit) ran **after** the response had been sent. A client that read straight after a write could see old data. | Playwright memory test: a saved preference was missing from the list that loaded right after the save. | `Depends(get_db, scope="function")` on all routes. Regression test `test_database_session_commits_before_the_response_is_sent` inspects every route's dependency scope. |
| 2 | Conversation messages upserted by client-provided message id. | A user could reuse a message id from another of their conversations and overwrite that message. | Playwright tests reused deterministic message ids across conversations, and the earlier conversation changed. | 409 `MESSAGE_ID_CONFLICT`. Regression test `test_message_id_cannot_overwrite_a_message_in_another_conversation`. |
| 3 | Load the root `.env` in `next.config.ts` with `loadEnvConfig(root, dev)`. | `@next/env` caches the first load. Next had already loaded `frontend/` (which has no `.env`), so the root keys were silently ignored and the app ran on the mock provider. | Settings page showed Gemini "not configured" although the key was in `.env`. | `loadEnvConfig(root, dev, console, true)` (forceReload). Comment in `frontend/next.config.ts`. Connection test then verified Gemini. |
| 4 | Show a key hint as `••••` plus the last 4 characters. | Any part of a key in an API response breaks the rule "never expose keys through API responses". | Review against the security rules. The first "fix" was recorded in the progress log but **had not been applied**. A later code check (`grep maskKey`) found the old code still in place. | `maskKey` returns `"set (hidden)"`. New Vitest `env.test.ts` asserts that no 4-character piece of the key appears. Lesson: check the code, not the log. |
| 5 | LangGraph approach (B) using `ChatGoogleGenerativeAI` with library defaults. | LangChain's default `temperature=0.7` differs from Approach A (AI SDK sends none, so the provider default applies). The comparison would not have been fair. | Reading the LangChain class defaults while making the settings match. | `temperature=None` in `research/approaches/langgraph/run.py:169`. Settings recorded in each result file. |
| 6 | Replace the shadcn-generated `cn` package with `clsx` + `tailwind-merge`, on the grounds that it looked unnecessary. | Neither package was installed. The current shadcn template generates the `cn` package, so the change would have added two dependencies and broken the build. | `npm ls` / typecheck. | Reverted. `cn` pinned to an exact version (`0.5.2`). |
| 7 | Approval card built from the model's tool-call arguments. | The arguments hold contact ids and relative values, not what will actually be booked (resolved attendees, 30-min default from preference, reminder time). The user would approve something they could not see. | Manual UI check during the live smoke test. | `action_steps.preview` (migration `0002_step_preview`) is filled by the backend from resolved values. Test `test_step_preview_shows_resolved_attendees_and_times`. |
| 8 | Docker build with Compose Bake, and Playwright with its bundled Chromium. | Bake failed with a privilege error on this Windows machine. The cached Playwright browser did not match the installed version. | Build and test output. | `COMPOSE_BAKE=false` / plain `docker build` (documented in README). Playwright uses `channel: "chrome"`. |
| 9 | `backend/requirements.lock.txt` produced by `pip freeze`. | It contained `-e d:\axis_ai_assistant\backend`, a local absolute path that breaks a clean install and the Docker build. | Docker build failure. | Line removed. Docker build then succeeded from a clean context. |

| 10 | Evaluation client sent the session cookie through `httpx`'s cookie jar. | In the production build the cookie is `Secure`. Browsers send it to `http://localhost`; `httpx` does not. So every live case would have run unauthenticated, and no live case could ever have run. | The first `--resume` attempt reported "Gemini is not the active live provider: {}". Checking showed a 401 behind it. | The client passes the cookie explicitly (`evaluation/scripts/run_eval.py`). The app's cookie stays `Secure`. |
| 11 | Chat route classified whatever error reached its `catch`. | When a stream fails, the SDK's final promises reject with a generic "No output generated". That replaced the real `QUOTA_EXHAUSTED`: users saw a vague error, and the evaluation runner scored the empty turns, giving 14 FAIL and 3 PASS that were not real. | Reading the raw stream of the bogus run. | `onProviderError` keeps the first provider error (`agent.ts`, `route.ts`); regression test in `agent.test.ts`. The runner never scores a turn without model output. The bogus rows were reset to NOT RUN, and the raw file is kept in `evaluation/results/raw/discarded/` with an explanation. |
| 12 | LangGraph's prebuilt `ToolNode` for Approach B. | It runs the tool calls of one response concurrently. The backend numbers staged steps in arrival order, so `relative_to_step: "s1"` could point at the wrong step. That would differ from Approach A, which now serialises plan mutations. | Reviewing parallel tool calls while optimising call counts. | Sequential tool node in `research/approaches/langgraph/run.py`. A's ordering is checked by `tools.test.ts`. |
| 13 | Custom CSS classes written as `@layer utilities` and used with `@apply` (Tailwind v3 habit). | Tailwind v4 rejects this: the production Docker build failed with "Cannot apply unknown utility class `shadow-soft`". The dev server had not shown it. | The Docker build log. | `@utility` blocks in `globals.css`. Verified by `npm run build` and the image build. |
| 14 | Theme toggle icon chosen from `resolvedTheme` during render. | `resolvedTheme` is undefined on the server, so every app page had a React hydration error (#418). | The new Playwright console-error test across all pages. | Icon rendered after mount (`app-shell.tsx`); the test now passes with zero console errors. |
| 15 | First draft of the security-probe script checked SQL-injection responses for the word "Sana" anywhere in the body. | The API echoes the query string, so it reported 2 false FAILs, and a skipped IDOR case was counted as PASS. | Reading the raw responses. | Checks now inspect `matches` only. The IDOR case creates its own synthetic conversation, so it really runs. |

## Validated without change

- **Approval binding.** The design binds approval to `{version, payload_hash}` and requires an Idempotency-Key. It was checked by tests for stale versions, replay and concurrent approval (`test_concurrent_approvals_execute_once` runs two approvals in parallel threads).
- **Isolation.** Every resource type was checked with a second user, by Pytest and by Playwright, and live with curl against the Docker stack (404 on user A's plan, contact and conversation for user B).
- **Docker images** were checked for a `.env` file; none is present.

## What was not delegated

- The decision not to make chargeable OpenAI calls without the candidate's explicit approval.
- Interpreting results: pass/fail comes from test runners and the evaluation script's checks, never from a model's opinion of its own output.
