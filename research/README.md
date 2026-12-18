# Research: Vercel AI SDK vs LangGraph for tool routing

Full write-up: `docs/research_report.md`.

```
research/
  datasets/
    scenarios.json            13 scenarios (15 turns) with expected outcomes written before any run
    shared/system_prompt.txt  exported from the app's prompt (same text for both approaches)
    shared/tools.json         14 tool JSON Schemas exported from the app's Zod schemas
  approaches/
    vercel-ai-sdk/            Approach A (TypeScript): export-shared.ts, common.ts, run.ts
    langgraph/run.py          Approach B (Python): StateGraph agent + ToolNode
  experiments/score.py        scores both raw files, writes comparison-<ts>.json/.md
  results/                    raw outputs (git-ignored in Docker builds); attempts/ holds failed runs
```

Both approaches call the same FastAPI backend as the seeded user A, with the same model (`gemini-3.8-flash`, thinking level low, provider-default temperature), a 10-step cap and 2 retries.

## Run

Needs the stack (`docker compose up -d`) and `GOOGLE_GENERATIVE_AI_API_KEY` in the root `.env`. **Each full run makes real Gemini calls**: 15 turns per approach, several calls per turn. On the free tier (20 requests per model per day) a full run does not fit into one day's quota.

```bash
cd frontend && NODE_PATH=$PWD/node_modules npx tsx ../research/approaches/vercel-ai-sdk/export-shared.ts   # only if prompt/tools changed
cd frontend && NODE_PATH=$PWD/node_modules npx tsx ../research/approaches/vercel-ai-sdk/run.ts [--only S01]
cd backend  && .venv/Scripts/python ../research/approaches/langgraph/run.py [--only S01]
cd backend  && .venv/Scripts/python ../research/experiments/score.py
```

Both runners save progress after each scenario in `results/progress/` and stop at the first quota or outage error. Run the same command again after the quota resets to continue (`--fresh` restarts). `score.py` compares only the scenarios both approaches finished.

`experiments/token-audit.ts` measures request sizes with `countTokens` (no generation quota).

Current state: see `results/attempts/README.md`. No full run has completed yet.
