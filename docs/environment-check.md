# Environment check (2026-12-17)

| Item | Found | Notes |
|---|---|---|
| OS | Windows 10 Pro 10.0.19045 | Git Bash + PowerShell |
| Node.js / npm | v22.20.0 / 10.9.3 | |
| Python / pip | 3.11.9 / 26.1.1 | backend virtualenv `backend/.venv` |
| Git | 2.54.0.windows.1 | no remote created (by instruction) |
| Docker / Compose | 29.9.1 / v5.6.0 | Docker Desktop was not running; started it. VM: 4 CPUs, ~3.8 GB |
| PostgreSQL | via `pgvector/pgvector:pg17` container | no local psql; `docker exec ... psql` used |
| Browsers | Google Chrome, Microsoft Edge installed | Playwright uses `channel: "chrome"`; no browser download |
| RAM | 7.9 GB (≈2.2 GB free at start) | container memory limits: db 512 MB, backend 512 MB, frontend 768 MB |
| Disk | D: 122.7 GB free, C: 7.8 GB free | project on D: |
| Ports | 3000, 5432, 8000 free | bound to 127.0.0.1 only |
| Not present | pnpm, uv, psql, poppler | not needed; nothing installed system-wide |

Installed into the project only: npm packages (`frontend/node_modules`), Python packages
(`backend/.venv`). No global installs, no cloud resources, no remote repository.

Workspace path: `D:\Axis_AI_Assistant` (the brief's example path `F:\Axis-AI-Assistant` did not exist;
the actual workspace was used).
