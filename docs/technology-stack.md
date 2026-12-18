# Technology stack

| Layer | Choice (version) | Why | Alternative considered |
|---|---|---|---|
| UI + BFF | Next.js 16.5 App Router, React, TypeScript strict | Server routes keep keys and session tokens off the browser; one deployable for UI + AI streaming | Separate SPA + API gateway (more moving parts) |
| UI kit | Tailwind 4, shadcn/ui (base-nova on Base UI), lucide, Framer Motion (respects reduced motion) | Accessible primitives, fast to build, owned source | MUI (heavier) |
| AI orchestration | Vercel AI SDK 7.1 (`streamText`, tools, `stopWhen`, UI message stream, `Output.object`) | Listed in Axis' stack; provider-agnostic; streaming tool calls to React with typed data parts | LangGraph (Python) — implemented for the comparison (research_report.md) |
| Providers | `@ai-sdk/google` 4.0, `@ai-sdk/openai` 4.0 | Same code path for Gemini and OpenAI; Gemini free tier for development | Direct REST clients |
| Business API | FastAPI 0.168, Pydantic 2.14, SQLAlchemy 2.0, Alembic | Strict validation (`extra="forbid"`), transactions/savepoints, easy to test with pytest | Doing everything in Next.js route handlers (authorization and DB rules spread across the model path) |
| Database | PostgreSQL 17 + pgvector 0.8 (HNSW), btree_gist | One store for relational data, constraints (no overlap, composite FKs) and vectors | Separate vector DB (extra service, harder isolation) |
| Auth | Argon2id (argon2-cffi), PyJWT HS256 bound to server-side sessions, HTTP-only cookie | Revocable sessions, no token in JS | NextAuth (adds a provider layer not needed for 2 demo users) |
| Tests | pytest 9, Vitest 5, Playwright 1.66, evaluation runner | Unit, integration (real Postgres), E2E (real browser), live AI cases | — |
| Research | LangGraph 1.3.4, langchain-google-genai 4.6 | The most common Python agent-graph framework; same model | OpenAI Agents SDK (would fix the provider) |
| Packaging | Docker Compose, Next standalone output, non-root containers | Reproducible start from a clean machine | — |

Dependency policy: exact versions for AI/SDK packages (`package.json`, `backend/requirements.lock.txt`),
no packages added without a use. The `cn` package is the class-name helper used by the shadcn base-nova
components (from the shadcn-ui organization; it replaces clsx + tailwind-merge).
