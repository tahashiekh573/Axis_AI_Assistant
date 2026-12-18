# scripts

Operational commands live next to the code they run:

| Task | Command |
|---|---|
| Seed / reset demo data | `docker compose exec backend python -m scripts.seed --reset` (code: `backend/scripts/seed.py`) |
| Build the knowledge-base index | `cd frontend && npm run kb:index` (code: `frontend/scripts/index-kb.ts`) |
| Evaluation | `cd backend && .venv/Scripts/python ../evaluation/scripts/run_eval.py --skip-live` |
| Research | see `research/README.md` |
