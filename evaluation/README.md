# Evaluation

- `cases/cases.json`: 55 cases. Expected outcomes were written before running.
  - T01–T35 `deterministic`: each maps to named Pytest / Vitest / Playwright tests (`refs`).
  - T36–T54 `live_gemini`: multi-turn chats through the real `/api/chat`, checked with a small check language (tool succeeded, plan status, text contains, DB state, …).
  - T55 `live_openai`.
- `scripts/run_eval.py`: runs everything and writes the results.
- `results/evaluation_results.csv`: the brief's template columns, one row per case, with actual outcomes.
- `results/summary.json`: counts by mode and status.
- `results/raw/`: per-run raw data (test reports, SSE transcripts for live cases).
- Inputs come from `AI_Engineering_Assessment/sample_data/` (seed data, policies, `business_card.png`). `fixtures/` is reserved for extra synthetic inputs and is currently empty.

## Run

```bash
docker compose up -d                                     # stack on :3000 / :8000 / :5432
cd backend
.venv/Scripts/python ../evaluation/scripts/run_eval.py --skip-live          # deterministic (no model calls)
.venv/Scripts/python ../evaluation/scripts/run_eval.py --only T36,T37       # selected live cases (real Gemini calls)
.venv/Scripts/python ../evaluation/scripts/run_eval.py                      # everything
.venv/Scripts/python ../evaluation/scripts/run_eval.py --resume             # only live cases not yet PASS/FAIL
```

Rules:
- A deterministic case is PASS only if all its referenced tests passed.
- A live case is PASS only if all its checks hold against the actual responses and the database state.
- A case that cannot run (no key, quota, provider down, no approval for a chargeable provider) is `NOT RUN` with the reason. It is never PASS.
- Latency, LLM calls and cost columns are filled only from measured values. Cost uses published per-token prices and is an estimate.
- Progress is saved after every case. The first quota, rate-limit or outage error stops the run. That case and the rest are NOT RUN, with the reason, and `--resume` continues after the quota resets. A turn with no model output is never scored PASS or FAIL.
- No connection test before a live run (it would spend a free-tier request); only the provider configuration is checked.
- Live cases run once each. Model output varies, so treat a single live PASS or FAIL as evidence, not proof.
