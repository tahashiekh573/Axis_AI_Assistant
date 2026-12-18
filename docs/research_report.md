# Research and technical decisions

> **Status of the experiment (2026-12-17):** both approaches are implemented, resumable and ready to run on the free tier. **No full comparison run has completed.** Two smoke attempts failed with Gemini `503 UNAVAILABLE`. After that, the key's free-tier quota (20 requests per day per model) was used up. All attempts are recorded in `research/results/attempts/`. The results table below is empty, not filled with expected values. Budget is $0, so the runs continue day by day on the free quota (about 6–8 days for evaluation + experiment; see `docs/free-tier-runbook.md`). Each day, run the commands in [Reproducing](#reproducing), then fill in §Results from `research/results/comparison-*.md`.

## Problem and constraints

A personal assistant has to turn free-form requests into correct, ordered, authorized actions on stored data. The brief stresses that *what the user asked for* must be kept apart from *what the system actually executed*.

Constraints:
- Core features F1–F3, F6–F8 must be reliable, and F4/F5 are advanced.
- Data is synthetic and services are simulated.
- No real credentials in the repo.
- Model and API costs must be documented.
- The candidate's environment preference is TypeScript, the Vercel AI SDK, OpenAI, PostgreSQL + pgvector, REST and AWS.
- Gemini is the development provider (a free-tier key was available). OpenAI is supported but chargeable.

## Sources consulted

| Source | Finding | Impact on the decision |
|---|---|---|
| AI SDK v7 type declarations and README (`frontend/node_modules/ai`, v7.1.10) | `generateText`/`streamText` run a bounded tool loop (`stopWhen: isStepCount(n)`). They return per-step tool calls/results and `totalUsage`. `Output.object({schema})` gives schema-validated structured output. `createUIMessageStream` lets custom `data-*` parts (plan, usage, notices) be streamed next to the model output. | The tool loop for the app and for Approach A. Token usage is read from `totalUsage`, not estimated. Business-card extraction uses `Output.object`. Plan state is streamed as a `data-plan` part. |
| Next.js 16 docs bundled in `node_modules/next/dist/docs` | Middleware is renamed `proxy.ts`. `cookies()` is async. Standalone output. Env loading via `@next/env`. | Auth redirect in `proxy.ts`. HTTP-only session cookie read on the server only. Standalone Docker image. Found the env-cache problem (see `ai-tool-usage.md` #3). |
| Gemini API: Models, Gemini 3.8 Flash page — https://ai.google.dev/gemini-api/docs/models, https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash | `gemini-3.8-flash` is stable and supports function calling, structured output and image input. A thinking level can be set. | One model for chat, tools and vision. `thinkingLevel: "low"` in both approaches to keep latency and cost down. |
| Gemini embeddings — https://ai.google.dev/gemini-api/docs/embeddings | `gemini-embedding-001` with configurable `output_dimensionality` and task types. | 768-dimension vectors (smaller pgvector index). Separate `RETRIEVAL_DOCUMENT` / `RETRIEVAL_QUERY` task types. Spaces keyed by provider + dimensions so they are never mixed. |
| Gemini rate limits — https://ai.google.dev/gemini-api/docs/rate-limits | The free tier is limited per model per day. | Confirmed in practice: `GenerateRequestsPerDayPerProjectPerModel-FreeTier = 20`. That is what blocked the experiment. Pacing (`RESEARCH_PAUSE_MS`) avoids per-minute limits but cannot help with a daily limit. |
| OpenAI models, embeddings and pricing pages — https://developers.openai.com/api/docs/models, …/guides/embeddings, …/pricing | Model ids for chat, vision and `text-embedding-3-small` (1536 dimensions). | OpenAI provider configured as an alternative with its own embedding space. Not used live without approval, because it is chargeable. |
| LangGraph 1.3.4 / langchain-google-genai 4.6.0 (installed packages; class signatures and defaults) | `StateGraph` with an agent node and a `ToolNode`, conditional edge on tool calls. `ChatGoogleGenerativeAI` defaults `temperature=0.7`. | Approach B graph shape. `temperature=None` so both approaches use the provider default. |
| FastAPI 0.168 dependency docs / source | Yield dependencies have a `scope` and, by default, tear down after the response is sent. | `Depends(get_db, scope="function")` so the commit happens before the response (`ai-tool-usage.md` #1). |
| pgvector 0.5.1 / PostgreSQL docs on exclusion constraints | HNSW cosine indexes. `EXCLUDE USING gist` with `tstzrange` prevents overlapping rows. | Vector search in the database, with no separate vector store. Overlapping meetings are impossible even under concurrent approval. |

## Architecture alternatives

| | **A. TypeScript-first: Vercel AI SDK in Next.js + FastAPI domain backend (selected)** | **B. Python-first: LangGraph agent inside the backend** | C. Single Next.js app (no Python) |
|---|---|---|---|
| Orchestration | AI SDK tool loop in a Next.js route handler. Tools are thin HTTP calls to FastAPI. | LangGraph state graph (agent ↔ ToolNode) in Python. | AI SDK, with DB access from TS. |
| Streaming to UI | Native (`useChat`, UI message stream, typed tool parts). | Needs a custom SSE bridge to the frontend. | Native. |
| Fit with Axis stack | Matches the stated stack (TS, AI SDK, OpenAI, REST). | Python and LangGraph are fine, but the stack names the AI SDK. | Matches, but loses Python. |
| Deterministic safety layer | FastAPI: approval engine, isolation, policies. Independent of the model library. | Same backend. The agent runs in-process, so the boundary is enforced by convention. | Mixed into the same runtime as the model calls. |
| State / memory | PostgreSQL (plans, preferences, conversations). The model is stateless per turn. | Could use LangGraph checkpointers. Still needs PostgreSQL for domain state. | PostgreSQL. |
| Risk | Two runtimes to run. | Extra framework and a second streaming protocol. | Tests and data science tooling are weaker. |

**Selected: A.** Approval, idempotency, isolation and policy enforcement live in one deterministic Python service with 79 tests. That holds whichever orchestration library drives the model. Orchestration in the AI SDK gives native streaming and matches the stated stack. Option B is kept as the experimental comparison (below), because the brief asks for two approaches to be compared on a real problem, not only described.

## Experiment

- **Question / hypothesis.** For tool routing and multi-turn action planning over the same tool set and backend, does the orchestration library change correctness (tool selection, ordering, clarification, not acting on forbidden or injected instructions), latency, call count or token cost? Hypothesis: correctness depends mainly on the model, prompt and tool schemas, so both approaches should score about the same. Differences would come from loop and retry behaviour and message formatting, and would show up mainly in calls, tokens and latency.
- **Approach A.** Vercel AI SDK v7 `generateText` with 14 tools, `stopWhen: isStepCount(10)`, `maxRetries: 2` (`research/approaches/vercel-ai-sdk/run.ts`).
- **Approach B.** LangGraph `StateGraph` (agent node + a sequential tool node, conditional edge), the same 14 tools built from the same JSON schemas, 10-step cap, `max_retries=2` (`research/approaches/langgraph/run.py`).
- **Shared test dataset and settings.**
  - `research/datasets/scenarios.json`: 13 scenarios, 15 turns. They cover single action, ambiguity, missing information, multi-action ordering, RAG, policy-aware scheduling, memory save, correction, follow-up, untrusted-document injection, private-document isolation, email draft and calendar conflict.
  - Same system prompt (`research/datasets/shared/system_prompt.txt`, exported from the app) and the same tool schemas (`tools.json`).
  - Same model `gemini-3.8-flash`, thinking level low, provider-default temperature.
  - Same FastAPI backend and seeded data. Preferences are reset before each scenario. Each turn is finalized like in the app.
  - Expected outcomes were written in `scenarios.json` (`expect`) **before** any run.
- **Metrics and measurement method.** `research/experiments/score.py` reads the raw result files. For each scenario it checks:
  - required tools called
  - no forbidden tool *succeeded*
  - order of staged actions
  - clarification asked when expected
  - required actions staged
  - text must / must not contain
  - no successful meeting at a forbidden time
  - preference saved

  It also records latency per turn (wall clock around the model call), LLM calls (steps), input and output tokens (from the SDK usage objects) and estimated cost at the paid list price ($0.75 / 1M input, $3.75 / 1M output). Provider errors are recorded as `ERROR` with the error code, never as PASS or FAIL.
- **Results (include failures).**

  | Run | When (UTC) | Outcome |
  |---|---|---|
  | A, S01 smoke | 2026-12-17 08:35 | ERROR: Gemini 503 UNAVAILABLE ("high demand"); the SDK retried until the 90 s timeout. |
  | B, S01 smoke | 2026-12-17 08:39 | ERROR: Gemini 503 UNAVAILABLE after LangChain retries (181 s). |
  | A full / B full | — | **NOT RUN**: free-tier daily quota (20 requests/model/day) exhausted at 08:56 UTC; retry window about 23 h. |

  Comparison metrics (tool selection, ordering, clarification, latency, calls, tokens, cost): **not available**. None are reported, because none were measured.

  **Measured without quota: request size (token audit, 2026-12-17).** `research/experiments/token-audit.ts` sends the exact request bodies built by the production code to Gemini `countTokens`, which uses no generation quota, with scripted model responses:

  | | Before optimisation | After |
  |---|---|---|
  | Tool schemas per call | 2,728 tokens | 1,884 |
  | Same 10-call, 3-turn conversation | 51,965 tokens | 40,812 |
  | Multi-action turn | 6 calls / 28,618 tokens | 3 calls / 10,393 (if the model batches writes) |

  The fixed part of every call (system prompt + tool schemas, about 3.1k tokens) dominates. On a request-limited free tier, the number of model calls per turn matters even more, because each call is one request. Details: `docs/free-tier-runbook.md`.

  For context only, not part of the comparison: two live chat turns through the app (Approach A code path) on the same day, before the outage, measured these token counts. An ambiguous-contact turn used 7,927 input / 74 output tokens in 2 calls. A multi-action turn with conflict detection used 36,349 input / 582 output tokens in 6 calls. These show that the system prompt and 15 tool schemas cost about 4k input tokens per call, which dominates cost.
- **Interpretation and limitations.**
  - No comparative conclusion can be drawn yet.
  - The failed attempts show a real operational point that both approaches share. Both libraries retry 503s internally, and every retry counts against a per-day request quota. With a 20-request daily limit, retries can use the budget quickly. Retry settings must therefore be set deliberately, and the experiment needs a paid tier or a multi-day schedule.
  - When run, each scenario is a single trial. Model output varies from run to run, so small differences between A and B should not be read as significant without repeated trials.

## Final implementation decisions

| Area | Decision | Reason |
|---|---|---|
| Orchestration | Vercel AI SDK v7 in Next.js route handlers, bounded tool loop (max 10 steps) | Native streaming, typed tool parts, matches the stack. LangGraph kept for research only. |
| Model | Gemini `gemini-3.8-flash` (dev default); OpenAI selectable by an admin; labeled mock when no key | Free development tier, tools + vision + structured output in one model. No silent switch to a paid provider. |
| Tool calling | Model *stages* actions; the backend validates, resolves and executes | Separates "asked" from "executed". The model cannot bypass approval, policy or ownership checks. |
| Structured output | Zod schemas for tools (exported as JSON Schema to the Python side); Pydantic `extra="forbid"` on the backend; `Output.object` for business cards | Rejects smuggled fields such as `user_id`. The same contract is used on both sides. |
| State and memory | PostgreSQL: action plans with versions; typed preferences with history; last 12 messages as context | Survives restarts. No need to replay the whole history. Preferences are enforced in code, not only in the prompt. |
| Retrieval | pgvector in the same database, 768-dim Gemini embeddings, version/superseded/untrusted metadata, citations from tool output | One datastore, owner-scoped queries, and outdated or untrusted content handled explicitly. |
| Security | Server-side session identity, owner-scoped repositories, 404 + audit on cross-user ids, approval bound to version + hash, keys server-side only | See `security.md`. |
| Evaluation | 35 deterministic cases mapped to named tests; 20 live cases reported separately; NOT RUN when they could not run | Deterministic checks prove the safety logic without a model. Live cases measure model behaviour. |
| Cost | Usage recorded per turn and estimated from list price; fallback to a paid provider off by default | Required by the brief and the candidate's rules. |

## AI tool usage and verification

See `docs/ai-tool-usage.md`. It lists nine concrete AI-generated suggestions that were wrong, how each was found, and the test or file that shows the fix.

## Known limitations and next steps

See `docs/known-limitations.md`. For this report specifically:
1. Run A and B in full once quota is available (paid tier, or the next day's free quota with low retries), then run `score.py`, and replace the "not available" lines above with the measured numbers and failures.
2. Repeat each scenario at least 3 times per approach to estimate variance.
3. Add scenarios for update-after-execution and business-card actions.

Changes made for fairness before the first full run: both approaches now run the tool calls of one response one at a time, in call order. A uses a per-turn queue for plan mutations; B uses a sequential tool node instead of LangGraph's concurrent `ToolNode`. This matters because staged steps are numbered in arrival order. Both use the same optimised prompt and 14 tool schemas (re-exported).

## Reproducing

```bash
docker compose up -d                       # db + backend (+ frontend)
cd frontend && NODE_PATH=$PWD/node_modules npx tsx ../research/approaches/vercel-ai-sdk/run.ts      # Approach A
cd backend && .venv/Scripts/python ../research/approaches/langgraph/run.py                         # Approach B
cd backend && .venv/Scripts/python ../research/experiments/score.py                                # comparison-<ts>.md/json
# both runners resume from research/results/progress/ (use --fresh to restart); --only S01 ; RESEARCH_PAUSE_MS (default 4000)
```
