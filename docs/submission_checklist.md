# Submission checklist

Based on `AI_Engineering_Assessment/templates/submission_checklist.md`. Ticked items were checked on 2026-12-17 by the assistant. Unticked items need the candidate.

## From the assessment template

- [ ] Private repository shared with the hiring contact. **Candidate**: create the private repo, push, share. No remote was created here, as instructed.
- [x] Reproducible setup, seed/reset and test instructions: `README.md` §1–5, `docs/testing.md`
- [x] Architecture and data-flow diagram: `docs/architecture.md`, `docs/data-flow.md` (Mermaid)
- [ ] Research report and experiment evidence: report and both approaches are done (`docs/research_report.md`, `research/`). **The measured comparison is missing**: Gemini free-tier quota and outage (see report status).
- [x] Working app or API: Docker stack healthy; deterministic and Playwright suites pass (`docs/final-verification.md`)
- [x] At least 20 evaluation cases with actual outcomes: 55 cases. 35 deterministic have actual outcomes. The live ones are honestly `NOT RUN` until quota or approval is available.
- [x] Feature status (completed / partial / not implemented): `README.md` §7, `docs/requirements-traceability.md`, `docs/final-verification.md`
- [x] Limitations and AI-tool usage documented: `docs/known-limitations.md`, `docs/ai-tool-usage.md`
- [ ] Demo recording (5–10 minutes). **Candidate**: follow `docs/demo-script.md`.
- [x] No real credentials or personal data committed: keys only in the git-ignored root `.env`; images checked for `.env`; workspace secret scan on 2026-12-17 found no real secret outside `.env`. Re-check before pushing (below).
- [x] V4 verification evidence: `evaluation/logs/` (pytest, Playwright, eval, security probes, DB integrity, builds) and `evaluation/screenshots/` (25 UI screenshots)

## Before pushing (candidate)

```bash
git init && git add -A
git status --short | grep -E '(^|/)\.env($|\.)' | grep -v '.env.example'   # must print nothing
git ls-files | grep -iE 'secret|\.pem|\.key$'                               # must print nothing
git grep -nE 'AIza[0-9A-Za-z_-]{20,}|sk-[A-Za-z0-9_-]{20,}'                 # must print nothing
```

- [ ] Run the three checks above. All must print nothing.
- [ ] Replace the generated values in `.env` only if they have ever been shared. They are never committed.
- [ ] Optional: reset the demo data (`python -m scripts.seed --reset`, then `npm run kb:index`) to remove E2E test meetings before recording.
- [ ] Run the manual checklist in `docs/manual-testing-report.md` with live Gemini.
- [ ] Read `docs/ai-tool-usage.md` and the main code paths in `docs/interview-guide.md`.
- [ ] Run the daily resumable live commands in `docs/free-tier-runbook.md` until nothing is left, then update `docs/research_report.md` §Results and `docs/final-verification.md`.
- [ ] Clean-environment check (brief §13): fresh clone → `.env` from `.env.example` → `docker compose up -d --build` → login works.

## Candidate review checklist (understand before the live review)

- [ ] I can explain how a chat turn becomes a plan, and why the model cannot execute anything itself.
- [ ] I can show where the user id comes from and why `user_id` in a tool call is rejected.
- [ ] I can explain version + payload hash approval and the Idempotency-Key.
- [ ] I can explain PARTIALLY_FAILED → retry and why no duplicate meeting appears.
- [ ] I can explain how preferences are stored, enforced and versioned.
- [ ] I can explain how superseded and untrusted documents are handled.
- [ ] I can add a tool, with a test, in under 20 minutes.
- [ ] I know which results are measured and which are NOT RUN, and why.
