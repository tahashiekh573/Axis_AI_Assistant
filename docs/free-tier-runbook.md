# Free-tier runbook ($0 budget)

How to run, test and finish the live work for this project without paying for anything. Every number in this file was measured; estimates are labelled as estimates.

## Budget rules in force

- **Gemini free tier only.** The development key is limited to 20 `generate_content` requests per day per model for `gemini-3.8-flash` (quota id `GenerateRequestsPerDayPerProjectPerModel-FreeTier`, seen in a 429 on 2026-12-17). Quotas are per project and reset at **midnight Pacific time (08:00 UTC in winter)**.
- **No billing** on the Gemini project. **No OpenAI requests**: the integration is implemented and unit-tested with mocks, but never called live.
- **No paid fallback**: `AI_FALLBACK_ENABLED` stays `false` (default).
- Local only: Docker Desktop, PostgreSQL + pgvector container, open-source libraries.

## Start the app

```bash
# from D:\Axis_AI_Assistant (Docker Desktop must be running)
docker compose up -d                                         # db + backend + frontend (images already built)
docker compose exec backend python -m scripts.seed --reset   # optional: clean demo data
cd frontend && npm run kb:index                              # after a reset: rebuild the policy embeddings
```

First build, or after code changes:

```bash
COMPOSE_BAKE=false docker compose build backend
docker build -f infrastructure/docker/frontend.Dockerfile -t axis-ai-assistant-frontend .
docker compose up -d
```

| URL | What |
|---|---|
| http://localhost:3000 | the app (redirects to /login) |
| http://localhost:3000/settings | provider status, connection test, usage |
| http://localhost:8000/docs | FastAPI OpenAPI docs (backend API) |
| localhost:5432 | PostgreSQL (`docker compose exec db psql -U axis -d axis_assistant`) |

All ports are bound to 127.0.0.1 only.

**Demo logins (synthetic users):**

| Username | Password | Notes |
|---|---|---|
| `user-a` | value of `DEMO_USER_A_PASSWORD` in `D:\Axis_AI_Assistant\.env` | Amina Test, admin (can switch provider) |
| `user-b` | value of `DEMO_USER_B_PASSWORD` in the same file | Bilal Test, for isolation checks |

The demo clock is fixed at **Mon 15 Apr 2030 09:00 (Asia/Karachi)**, so "tomorrow" is 16 Apr 2030.

## Manual testing without spending quota

These work with no model call:
- Contacts, Calendar, Tasks, Drafts, Memory (preferences), Knowledge search page (uses embeddings, a separate quota), Dev → failure injection, plan approve/reject/edit/retry on existing plans, user isolation (log in as `user-b`).
- To try the chat with **no** Gemini call, set `AI_PROVIDER=mock` in `.env` and restart the frontend. Replies are then from the labelled mock ("MOCK PROVIDER — not a real AI model") and are never reported as live results.

Each chat turn with Gemini uses 1–6 requests (one per model step). Check Settings → Usage to see what has been spent today.

## Token and request optimisation (done 2026-12-17)

Measured with `research/experiments/token-audit.ts`. It sends the exact request bodies the production code builds to Gemini `countTokens`, which does not use the generation quota, and replays a scripted response sequence. It measures request **size**. How many calls a real model makes is measured in the live runs.

| Measure | Before | After | Change |
|---|---|---|---|
| Tool schemas sent on every call | 2,728 tokens | 1,884 | −31% |
| Chat history added to a follow-up turn's first call | ~1,136 | ~173 | −85% |
| Same 10-call conversation (3 turns) | 51,965 | 40,812 | −21% |
| Multi-action turn ("meeting + follow-up + reminder") | 6 calls, 28,618 | 3 calls, 10,393 (if the model batches the writes) | −64% tokens, −50% requests |

What changed (nothing in the security model):
1. **Tool schemas** (`frontend/src/lib/ai/tools/index.ts`): shorter descriptions. Lengths, ranges and patterns are no longer repeated in the model-facing schemas, because the backend (Pydantic, `extra="forbid"`) enforces them and returns violations to the model as `ok:false`. `update_preference` was removed because `save_preference` already updates (same backend handler). 15 → 14 tools.
2. **Fewer model calls**: the prompt asks for independent calls in one response and explains that staged steps get refs `s1, s2, …` in call order. Meeting, reminder and draft can then be staged together. Plan mutations are serialised in call order, so parallel calls get the right refs (Vitest `tools.test.ts`). The redundant availability check before staging an exact time is skipped, since staging already checks conflicts and policy. So is `get_preferences`, because relevant preferences are already in the prompt.
3. **History** (`agent.ts`): staged steps appear in history as one-line notes. Their real state is in the plan block. Read-tool outputs are cut to 400 characters.
4. Retrieval was already bounded (top 4 chunks, owner-scoped, superseded excluded); unchanged.

Raw measurements: `research/results/token-audit-*.json`.

## Finishing the live work (resumable)

About 110–160 requests are still needed (estimate):
- 19 live evaluation cases: 23 turns + 2 vision calls.
- The research experiment: 15 turns × 2 approaches.

At 20 requests a day that is **about 6–8 days** of free quota. All three commands save progress after every case or scenario. They stop cleanly at the first quota error: the interrupted item is marked NOT RUN (never PASS/FAIL), and the same command continues next time.

Run once per day after 08:00 UTC (13:00 Pakistan time), in this order:

```bash
cd D:/Axis_AI_Assistant/backend
.venv/Scripts/python ../evaluation/scripts/run_eval.py --resume              # live evaluation cases

cd D:/Axis_AI_Assistant/frontend
NODE_PATH=$PWD/node_modules npx tsx ../research/approaches/vercel-ai-sdk/run.ts   # research A (resumes)
cd D:/Axis_AI_Assistant/backend
.venv/Scripts/python ../research/approaches/langgraph/run.py                       # research B (resumes)
.venv/Scripts/python ../research/experiments/score.py                              # compares the scenarios both finished
```

Notes:
- Before the first live day: `docker compose exec backend python -m scripts.seed --reset`, then `cd frontend && npm run kb:index`.
- `run_eval.py --resume` reruns only live cases that are not yet PASS/FAIL. Deterministic results are kept.
- Each research runner keeps its progress in `research/results/progress/`. Use `--fresh` to start over.
- `score.py` compares only scenarios completed by **both** approaches and says when the comparison is partial.
- After all runs: update `docs/research_report.md` §Results and `docs/final-verification.md` from the output files.
