# Discarded run (not results)

`live-2026-12-17T13-56-12.json`: a `--resume` run while the Gemini free-tier daily quota was exhausted.
Every turn returned no model output (0 model calls). Because of a bug in the chat route, the provider
error showed up as a generic `UNKNOWN` "No output generated" notice instead of `QUOTA_EXHAUSTED`, and
the runner wrongly scored the empty replies (14 FAIL, 3 PASS, 2 NOT RUN).

These rows were reset to NOT RUN. Fixes:
- chat route keeps the original provider error (`onProviderError` in `agent.ts`; test in `agent.test.ts`)
- `run_eval.py` treats any error turn without model usage as a provider stop (never PASS/FAIL)
Kept only as evidence of the bug.
