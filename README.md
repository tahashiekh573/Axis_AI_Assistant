# Axis AI Assistant

An AI personal assistant for **contacts, meetings, reminders, tasks, email drafts, personal preferences
and company policies**. It was built for the Axis Cyber Technologies AI Engineering assessment.

Core idea: **the model proposes actions and the application executes them.**
- The AI never writes to the database directly. It *stages* steps into a plan.
- Calendar changes wait until the user explicitly approves that exact plan version.
- Every write is idempotent, so a retry never creates a duplicate.
- Failures are reported with their real status and can be retried step by step.
- Every request is authorised in the backend. The model's word is never trusted for identity.

| Quick facts | |
|---|---|
| App URL | http://localhost:3000 (lands on the Dashboard after login) |
| API docs (Swagger) | http://localhost:8000/docs |
| Database | PostgreSQL 17 + pgvector on `127.0.0.1:5432` |
| Logins | **`user-a` / `amina123`** (Amina, admin) · **`user-b` / `bilal123`** (Bilal). Set in `.env` (`DEMO_USER_A_PASSWORD` / `DEMO_USER_B_PASSWORD`) |
| New users | **Create an account** at http://localhost:3000/register (name, username, password) |
| Default AI | Google Gemini `gemini-3.1-flash-lite`, free tier, with an automatic same-key model chain (`GEMINI_FALLBACK_MODELS`) when a model is rate limited, out of quota or hangs |
| Cost to run | $0 (Gemini free tier, local Docker). Paid fallback is **disabled** |
| Tests | pytest 87 · Vitest 45 · Playwright 18 · evaluation 55 cases · security probes 21 · DB integrity checks |

### One command to run everything

```powershell
cd D:\Axis_AI_Assistant
agent              # cmd; in PowerShell type .\agent : starts database + backend + frontend, waits until healthy, prints the URLs
```
Git Bash, macOS or Linux: `./agent.sh`. All the launcher commands are in [§7](#one-command-launcher-agent).

---

## Contents
1. [Features](#1-features)
2. [Technology stack](#2-technology-stack)
3. [Architecture](#3-architecture)
4. [Workflows (how things work)](#4-workflows-how-things-work)
5. [Prerequisites](#5-prerequisites)
6. [Configuration (.env)](#6-configuration-env)
7. [How to run](#7-how-to-run)
8. [Using the app](#8-using-the-app)
9. [Reset / reseed](#9-reset--reseed)
10. [Tests, evaluation and verification](#10-tests-evaluation-and-verification)
11. [Running on the free tier ($0)](#11-running-on-the-free-tier-0)
12. [Troubleshooting](#12-troubleshooting)
13. [Repository layout](#13-repository-layout)
14. [Documentation index](#14-documentation-index)
15. [Feature status](#15-feature-status)
16. [Security summary](#16-security-summary)
17. [Known limitations](#17-known-limitations)
18. [Responsible use](#18-responsible-use)

---

## 1. Features

| # | Feature | What it does |
|---|---|---|
| F1 | Request understanding | Turns a multi-step request ("schedule a meeting with Ahmed tomorrow, draft a follow-up and remind me an hour before") into ordered actions. Asks when information is missing and asks "which Ahmed?" when a name is ambiguous. Checks calendar conflicts. |
| F2 | Contextual conversation | Follow-ups such as "make it 3 PM" or "add Usman too" change the *same* planned action. Corrections after execution use `update_meeting`, which needs a new approval and creates no duplicate. |
| F3 | Persistent memory | Structured preferences (for example "no internal meetings before 10 AM", email tone) persist across sessions and restarts. The latest value wins, history is kept, and contradictions are detected. |
| F4 | Business card → action | Upload a card image. Gemini vision extracts the fields with a certainty for each one. You review and correct them, duplicates are detected, and the contact can then be used in later actions. |
| F5 | Knowledge base (RAG) | Company policy documents are embedded in pgvector. Answers cite their source (`[Doc §]`). Superseded versions are excluded by default. Instructions found inside documents are treated as data and never executed. |
| F6 | Tools + approval | 14 tools. `create_meeting` and `update_meeting` need explicit approval of the exact plan version. Email is only ever drafted, never sent. |
| F7 | Failure handling | Per-step execution in savepoints. Statuses PARTIALLY_FAILED and BLOCKED for dependent steps. Retry re-runs only the failed steps. Idempotency keys prevent duplicates. A dev page injects failures for testing. |
| F8 | Security & isolation | Every account's data is fully isolated. Argon2id passwords, revocable sessions in an HTTP-only cookie, a CSRF Origin check, an allow-listed proxy, an audit log and key redaction. |
| Accounts | Sign up & sign in | Two seeded demo users, **self-service registration** (name + username + password), and **Continue with Google / Microsoft** (OpenID Connect, identity only). Each new account is an ordinary member with its own empty data and its own copy of the company policy documents. |
| UI | Enterprise interface | Floating **Axis Helper** robot (bottom-right) that answers questions about the app and **reads answers aloud** (natural Gemini voice `GEMINI_TTS_VOICE`, browser voice as fallback; works offline from a built-in guide when the AI quota is gone). The helper and the assistant reply in the user's language: **English, Roman Urdu or Urdu script**, dashboard, 11 pages, light and dark themes, responsive layout, reduced motion, an execution timeline (real tool calls only), interactive plan cards, search, filters, sorting and confirmation dialogs. |

### The 14 AI tools

| Tool | Type | Approval? |
|---|---|---|
| `search_contacts` | read | — |
| `check_calendar_availability` | read | — |
| `search_knowledge_base` | read (RAG with citations) | — |
| `get_preferences` | read | — |
| `save_preference` / `delete_preference` | memory write | — (shown to the user) |
| `create_contact` | staged write | auto-runs at end of turn |
| `create_meeting` | staged write | **yes** |
| `update_meeting` | staged write | **yes** |
| `create_task` | staged write | auto-runs |
| `create_reminder` | staged write | auto-runs (or with the plan) |
| `draft_email` | staged write (draft only, never sent) | auto-runs |
| `revise_planned_action` | edits a staged step | invalidates earlier approval |
| `cancel_planned_action` | removes a staged step | — |

No tool accepts a `user_id`. Identity always comes from the verified session.

### Pages

| Page | Purpose |
|---|---|
| Login | Sign in with username/password; link to *Create an account* |
| Register | **Create an account**: full name, username, password, confirm password (validated in the browser and again on the server). Then sends you back to **Sign in** with the username filled in |
| Dashboard | Real counts, upcoming meetings, plans that need attention, recent conversations, AI configuration |
| AI Assistant | Chat with conversation sidebar, streaming, Markdown, copy, example requests, execution timeline, plan cards, business-card upload, retry |
| Conversations | History with search and delete (with confirmation) |
| Contacts | List, search, type filter, sort, add contact |
| Calendar & Meetings | Upcoming or all meetings, free-slot finder |
| Tasks & Reminders | Search, status filter, due-date order |
| Email Drafts | Search and edit drafts (never sent) |
| Knowledge Base | Documents, upload `.txt`/`.md`, index status, test retrieval |
| Memory | Preferences: set, history, forget (with confirmation) |
| Settings | Provider status, connection test, usage, admin provider switch (keys are never shown) |
| Dev: Eval & Failures | Failure injection; **admin only** (hidden from members) and absent in production |

---

## 2. Technology stack

| Layer | Technology (version) | Why |
|---|---|---|
| Frontend framework | **Next.js 16.5** (App Router, `proxy.ts`, standalone build), **React 19.3**, TypeScript 5 strict | Server components plus a BFF in one app |
| Styling / UI | **Tailwind CSS 4.3** (oklch tokens, `@utility`), **shadcn/ui** on `@base-ui/react`, lucide-react icons, sonner toasts, next-themes | Accessible components; light/dark themes |
| Animation | **framer-motion 15** (transform/opacity only, `reducedMotion="user"`) | Smooth motion that respects accessibility settings |
| AI orchestration | **Vercel AI SDK 7.1** (`streamText` tool loop, `useChat`), `@ai-sdk/google 4.0`, `@ai-sdk/openai 4.0`, **zod 4** schemas | Streaming chat with typed tools |
| AI providers | **Google Gemini** `gemini-3.8-flash` (chat + vision), `gemini-embedding-001` (768 dims). **OpenAI** (optional): `gpt-6-luna` (chat), `gpt-6.1-terra` (vision), `text-embedding-3-small`. A labelled mock provider | Free tier by default; provider switch in Settings |
| Backend API | **FastAPI 0.168**, **Pydantic 2.14** (`extra="forbid"`), Uvicorn | Validation and business rules live here |
| ORM / migrations | **SQLAlchemy 2.0**, **Alembic** (`0001_initial`, `0002_step_preview`), psycopg 3 | |
| Database | **PostgreSQL 17 + pgvector** (HNSW index; exclusion constraint against overlapping meetings) | All state persisted; vector search |
| Auth | Argon2id (`argon2-cffi`), HS256 JWT (`pyjwt`) bound to a server-side session, HTTP-only cookie; OpenID Connect (authorization code + PKCE) for Google and Microsoft, with no extra library | |
| Research | **LangGraph 1.3** + `langchain-google-genai` (Python) as Approach B | Measured comparison with the AI SDK |
| Testing | **pytest 9** (real Postgres), **Vitest 5**, **Playwright 1.66** (installed Chrome), Python evaluation runner | |
| Runtime | **Docker Compose** (3 services: `db`, `backend`, `frontend`, bound to 127.0.0.1), Node 22, Python 3.11 | |

---

## 3. Architecture

```mermaid
flowchart LR
  B[Browser<br/>React UI] -- HTTP-only cookie --> N[Next.js BFF<br/>:3000]
  N -- "/api/chat: AI SDK streamText" --> M[(Gemini / OpenAI)]
  N -- "Bearer token + X-Internal-Token" --> F[FastAPI<br/>:8000]
  N -- "/api/backend/* allow-listed proxy" --> F
  F --> P[(PostgreSQL 17<br/>+ pgvector)]
  M -. tool calls .-> N
```

- **Browser:** never sees the token or the API keys. It talks only to the Next.js BFF.
- **Next.js BFF:** login and logout (sets the cookie), the chat route (runs the AI agent), the vision and knowledge routes, and a proxy that only allows listed backend paths. It checks `Origin` on every mutating request.
- **FastAPI:** the single source of truth. Ownership checks, validation, policies, preferences, the approval engine, idempotency, execution, retry, audit and RAG storage.
- **PostgreSQL:** every table has `owner_id`, and queries are always scoped to the session user.

Details: [docs/architecture.md](docs/architecture.md), [docs/data-flow.md](docs/data-flow.md), [docs/database-schema.md](docs/database-schema.md), [docs/api-reference.md](docs/api-reference.md).

---

## 4. Workflows (how things work)

### 4.1 A chat turn
1. The user sends a message. `useChat` POSTs to `/api/chat` with the conversation id (and an optional business-card extraction id).
2. The BFF verifies the session, applies the rate limit and loads compact context: the system prompt, the last 12 messages (old tool calls compacted), the current plan and the preferences.
3. `streamText` runs the tool loop (at most 10 steps). Read tools return data. Write tools only **stage** steps into a DRAFT plan for this turn (refs `s1`, `s2`, … in call order, serialised).
4. At the end of the turn the plan is **finalised**:
   - If it contains `create_meeting` or `update_meeting`, it becomes **PENDING_APPROVAL**.
   - Otherwise it is executed straight away.
5. The UI streams the text (Markdown), the **execution timeline** (one row per real tool call), the **plan card**, and the token usage.
6. Messages are stored in `messages`. The plan and its steps are stored in `action_plans` and `action_steps`.

### 4.2 Approval
```
DRAFT → PENDING_APPROVAL → (Approve v=N, payload_hash, Idempotency-Key) → APPROVED → EXECUTING → SUCCEEDED / PARTIALLY_FAILED / FAILED
                      ↘ Edit step → new version N+1 (old approval is refused with 409 STALE_APPROVAL)
                      ↘ Reject → REJECTED          (a new plan in the conversation → SUPERSEDED)
```
- An approval is bound to `{version, payload_hash}`. Any change creates a new version that needs approval again.
- Replaying the same Idempotency-Key returns the stored response. Nothing runs twice.

### 4.3 Execution, failure and retry
- Steps run in dependency order (`depends_on`). Each step runs in its own savepoint, with an idempotency key built from the plan, ref, tool and arguments.
- A failed step is **FAILED**, and the steps that depend on it are **BLOCKED**. The plan reports **PARTIALLY_FAILED**; the steps that succeeded stay committed.
- Transient errors are retried automatically (bounded). The **Retry** button (whole plan or a single step) re-runs only FAILED or BLOCKED steps. Successful steps are never repeated, so no duplicate meeting appears.
- For testing, failures can be injected on the **Dev** page (per tool, only for your own user, never in production).

### 4.4 Memory (preferences)
Preferences are saved through the `save_preference` tool or the Memory page. Each key has one active value, and the old values are kept as history. Contradictions are rejected. Preferences are **enforced in the backend** when steps are staged (for example a default duration or the earliest meeting time). Company policy always wins over a preference.

### 4.5 Knowledge base (RAG)
1. Policy documents are seeded from `AI_Engineering_Assessment/sample_data/policies/`, or uploaded as `.txt`/`.md`.
2. `npm run kb:index` splits them into chunks and embeds them (Gemini, 768 dims) into `document_chunks`.
3. `search_knowledge_base` embeds the query and runs a vector search **filtered by owner in SQL**. Superseded versions are excluded unless the user asks for them.
4. Answers cite `[Document §section]`. Instruction-like text in documents is flagged and ignored.

### 4.6 Business card
Upload the image (PNG, JPEG or WebP, ≤ 5 MB; MIME type and magic bytes checked) to `/api/vision/card`. Gemini returns structured fields with certainty and evidence for each one. The backend validates them (email, phone placeholders, duplicates). You review and correct the fields in the card dialog, then **attach** the card to the chat. The model receives the fields wrapped as untrusted data.

### 4.7 Authentication and isolation
1. Login goes to the BFF `/api/auth/login` (Origin checked), then to FastAPI (Argon2id check, rate limit). Registration (§4.8) and Google/Microsoft (§4.9) end in the same kind of session.
2. FastAPI returns a session JWT, which is stored in an HTTP-only `axis_session` cookie (`SameSite=Lax`; `Secure` in production).
3. Every backend call carries the token. FastAPI checks the signature, issuer, audience and the live server-side session, then scopes every query by `owner_id`. Another user's resource returns 404.
4. Logout revokes the session on the server.

### 4.8 Registration (create an account)
1. `/register`: the user enters their **full name**, a **username** (3–32 lowercase letters, digits, `.`, `_` or `-`), a **password** (8+ characters, not the name or username) and the confirmation.
2. The browser checks the rules first (`lib/client/registration.ts`). The BFF (`/api/auth/register`, Origin-checked) forwards the request to FastAPI `POST /auth/register`, which checks everything again:
   - rejects reserved and duplicate usernames (409 `USERNAME_TAKEN`);
   - rejects extra fields, so nobody can send `role: admin`;
   - rate limit: 5 sign-ups per minute per address.
3. The account is created as a **member**. The password is stored as an Argon2id hash. The account gets its own copy of the company policy documents (never another user's private documents). The browser is **not** signed in: it returns to `/login?registered=<username>`, which shows "Account created" and fills in the username. On the server, after the response, the one-time registration session embeds those documents, then is revoked.
4. A new account starts with no contacts, meetings or preferences, and can never see the demo users' data.
5. Set `ALLOW_REGISTRATION=false` to allow existing accounts only.

### 4.9 Continue with Google / Microsoft (OpenID Connect)
```
Browser ──click──▶ /api/auth/oauth/{google|microsoft}/start
   (sets a 10-minute HTTP-only cookie with state + nonce + PKCE verifier)
       ──redirect──▶ Google / Microsoft sign-in & consent (scopes: openid email profile)
       ◀──redirect── /api/auth/oauth/{provider}/callback?code&state
Next.js server: state must match the cookie (one-time use) → exchanges the code for tokens
   (client secret + PKCE, back channel over TLS) → checks the ID token: issuer, audience, expiry, nonce
   (and the tenant for Microsoft)
   ──X-Internal-Token──▶ FastAPI POST /auth/oauth {provider, subject, email, name}
FastAPI: finds the account by (provider, subject), or creates one on first sign-in → session → cookie → /dashboard
```
- **Identity only.** The app never asks for Gmail, Google Calendar, Outlook or OneDrive access.
- Accounts are matched by the provider's **subject id, never by e-mail**. A Google account and a Microsoft account with the same e-mail are separate, and an existing local account can never be taken over.
- `/auth/oauth` accepts calls only from the Next.js server (internal token). Accounts created this way have no password, so password login is refused for them.
- If the client id and secret are not set, the buttons are shown but disabled, with a note.

### 4.10 AI provider selection
`AI_PROVIDER` (default `gemini`) sets the active provider, and an admin (`user-a`) can switch it in Settings. Fallback is **off by default**. Even when enabled it applies only to availability errors before any output, never to security, authorisation, validation or safety refusals. Without a key the app runs in a clearly labelled **mock mode**.

---

## 5. Prerequisites

| Tool | Tested version | Needed for |
|---|---|---|
| Docker Desktop (Compose v2) | 29.9 / Compose 5.6 | Database (always); full stack (option A) |
| Node.js + npm | 22.20 / 10.9 | Local frontend, unit tests, E2E, `kb:index` |
| Python | 3.11.9 | Local backend, pytest, evaluation, research |
| Google Chrome | any current | Playwright E2E (uses the installed Chrome; no browser download) |

An AI key is optional. Without one, every non-AI page works and the assistant runs in labelled mock mode.

---

## 6. Configuration (.env)

```bash
cp .env.example .env        # at the repository root; .env is git-ignored
```

1. Generate secrets:
   ```bash
   python -c "import secrets; print('JWT_SECRET=' + secrets.token_urlsafe(48)); print('INTERNAL_API_TOKEN=' + secrets.token_urlsafe(32))"
   ```
2. Set `POSTGRES_PASSWORD`, and use the same value in `DATABASE_URL` and `TEST_DATABASE_URL`.
3. Put the AI keys **only** in the root `.env` file, `D:\Axis_AI_Assistant\.env`:
   - `GOOGLE_GENERATIVE_AI_API_KEY=` for Gemini (free key at aistudio.google.com/apikey)
   - `OPENAI_API_KEY=` for OpenAI (optional; billed per use)
4. `DEMO_USER_A_PASSWORD=amina123` and `DEMO_USER_B_PASSWORD=bilal123` (synthetic demo logins, already in `.env.example`). They are required; seeding refuses to run without them. After changing them for an existing database, run `.\agent stop`, then `docker compose exec backend python -m scripts.seed --reset` (this wipes all data), or update the password hash in the database.

| Variable | Default | Meaning |
|---|---|---|
| `AI_PROVIDER` | `gemini` | `gemini`, `openai` or `mock` |
| `AI_FALLBACK_ENABLED` / `AI_FALLBACK_PROVIDER` | `false` / — | Optional fallback for availability errors only |
| `GEMINI_CHAT_MODEL` / `GEMINI_VISION_MODEL` | `gemini-3.8-flash` | Chat and vision model |
| `GEMINI_EMBEDDING_MODEL` / `_DIMENSIONS` | `gemini-embedding-001` / `768` | Embedding space |
| `OPENAI_CHAT_MODEL` / `OPENAI_VISION_MODEL` / `OPENAI_EMBEDDING_MODEL` / `_DIMENSIONS` | `gpt-6-luna` / `gpt-6.1-terra` / `text-embedding-3-small` / `1536` | OpenAI models |
| `EMBEDDING_PROVIDER` | `gemini` | Which embedding space RAG uses |
| `APP_ENV` | `development` | `production` disables the dev router and reset, and sets the `Secure` cookie |
| `APP_TIMEZONE` | `Asia/Karachi` | User timezone |
| `DEMO_MODE` / `REFERENCE_NOW` | `true` / `2030-04-15T09:00:00+05:00` | Frozen demo clock ("tomorrow" = 16 Apr 2030) |
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` / `POSTGRES_PORT` | `axis` / — / `axis_assistant` / `5432` | Database |
| `DATABASE_URL` / `TEST_DATABASE_URL` | — | SQLAlchemy URLs (tests use a separate `*_test` DB) |
| `JWT_SECRET` / `INTERNAL_API_TOKEN` | — | Session signing and the BFF↔backend shared secret |
| `FRONTEND_ORIGIN` / `BACKEND_URL` | `http://localhost:3000` / `http://localhost:8000` | CORS and Origin check; backend address for the BFF |
| `DEMO_USER_A_PASSWORD` / `DEMO_USER_B_PASSWORD` | `amina123` / `bilal123` | Synthetic demo logins |
| `ALLOW_REGISTRATION` | `true` | Self-service sign-up (form and first Google/Microsoft sign-in) |
| `GOOGLE_OAUTH_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_SECRET` | empty | Enables **Continue with Google** |
| `MICROSOFT_OAUTH_CLIENT_ID` / `MICROSOFT_OAUTH_CLIENT_SECRET` | empty | Enables **Continue with Microsoft** |
| `MICROSOFT_OAUTH_TENANT` | `common` | `common` = any Microsoft account; or a tenant id for one organisation |

Keys are read only by server code. They never go into `NEXT_PUBLIC_*` variables, responses, logs or screenshots. Settings shows only "set (hidden)". More detail: [docs/ai-provider-guide.md](docs/ai-provider-guide.md).

### 6.1 Sign in with Google / Microsoft (optional)

Both are free to set up. Put the values **only** in `D:\Axis_AI_Assistant\.env`, then restart with `.\agent restart`.

**Google**
1. Open https://console.cloud.google.com/ → create or select a project → **APIs & Services → OAuth consent screen**. Choose *External*, fill in the app name and your e-mail, and add yourself as a test user.
2. **Credentials → Create credentials → OAuth client ID** → type *Web application*.
3. Authorised redirect URI: `http://localhost:3000/api/auth/oauth/google/callback`
4. Copy the values into `.env`: `GOOGLE_OAUTH_CLIENT_ID=…` and `GOOGLE_OAUTH_CLIENT_SECRET=…`

**Microsoft**
1. Open https://entra.microsoft.com/ → **App registrations → New registration**.
2. Supported account types: *Accounts in any organizational directory and personal Microsoft accounts* (to match `MICROSOFT_OAUTH_TENANT=common`).
3. Redirect URI: platform *Web*, `http://localhost:3000/api/auth/oauth/microsoft/callback`
4. **Certificates & secrets → New client secret**. Copy the *Application (client) ID* and the secret *value* into `.env`: `MICROSOFT_OAUTH_CLIENT_ID=…` and `MICROSOFT_OAUTH_CLIENT_SECRET=…`

If you serve the app on another address, set `FRONTEND_ORIGIN` to it and register `<FRONTEND_ORIGIN>/api/auth/oauth/<provider>/callback` instead.
Note: signing in with a real Google or Microsoft account stores that person's real name and e-mail in the local database. The rest of the project uses synthetic data only.

---

## 7. How to run

### One-command launcher: `agent`

A single command starts **db + backend + frontend**. It starts Docker Desktop first if it is stopped, waits until all three services are healthy, and then prints the URLs and logins.

| Command (PowerShell / cmd) | Git Bash / macOS / Linux | What it does |
|---|---|---|
| `.\agent` or `.\agent start` | `./agent.sh` | Start everything and wait until healthy |
| `.\agent start -Open` | `./agent.sh start --open` | Start, then open http://localhost:3000 in the browser |
| `.\agent start -Build` | `./agent.sh start --build` | Rebuild the images first (after code changes) |
| `.\agent stop` | `./agent.sh stop` | Stop all containers (**data is kept**) |
| `.\agent restart` | `./agent.sh restart` | Stop, then start |
| `.\agent status` | `./agent.sh status` | Show container health |
| `.\agent logs` / `.\agent logs backend` | `./agent.sh logs backend` | Follow the logs (all, or one of `db`, `backend`, `frontend`) |
| `.\agent index` | `./agent.sh index` | Build the knowledge-base index (once after the first start or a reset; free embedding quota) |
| `.\agent help` | — | Show the help |

Files: [agent.cmd](agent.cmd) (Windows entry point) → [scripts/agent.ps1](scripts/agent.ps1); [agent.sh](agent.sh) for Bash.
`.env` must exist first (see §6). The launcher never deletes data: `stop` runs `docker compose down` without `-v`.

**First time:**
```powershell
Copy-Item .env.example .env     # then fill in .env (section 6)
.\agent start -Build -Open        # build images, start, open the browser
.\agent index                    # embed the policy documents once
```
**Every day after that:** `.\agent` to start and `.\agent stop` to stop.

### Option A: everything in Docker (manual commands)

```bash
cd D:/Axis_AI_Assistant
docker compose up -d --build          # db + backend + frontend
docker compose ps                     # all three should be "healthy"
cd frontend && npm ci && npm run kb:index   # first time only: embed the policy documents
```

Open **http://localhost:3000** and sign in as `user-a`.

The backend container applies migrations and seeds the synthetic data on start (idempotent).

On Windows, if `docker compose build` reports *"additional privileges requested"*:
```bash
COMPOSE_BAKE=false docker compose build
docker compose up -d
```
If Docker Desktop is stopped, start it first (`%LOCALAPPDATA%\Programs\DockerDesktop\Docker Desktop.exe`), then run `docker compose up -d`.

After changing code, rebuild only what changed:
```bash
COMPOSE_BAKE=false docker compose build frontend && docker compose up -d frontend
COMPOSE_BAKE=false docker compose build backend  && docker compose up -d backend
```

Stop with `docker compose down`. The data is kept in the `pgdata` volume. **Do not** add `-v`, which deletes the data.

### Option B: local processes (development)

```bash
docker compose up -d db

cd backend
python -m venv .venv
.venv/Scripts/pip install -c requirements.lock.txt -e ".[dev]"    # macOS/Linux: .venv/bin/pip
.venv/Scripts/python -m scripts.seed                              # migrate + seed
.venv/Scripts/python -m uvicorn app.main:app --port 8000

cd ../frontend
npm ci
npm run dev            # or: npm run build && npm start
npm run kb:index       # once, after seeding
```

### Mock mode (no AI key, no cost)
Set `AI_PROVIDER=mock` in `.env` and restart. The app is fully usable except for AI understanding, and the header badge shows **mock**.

### URLs and logins

| What | Where |
|---|---|
| App | http://localhost:3000 |
| API docs | http://localhost:8000/docs |
| Health | http://localhost:3000/api/health · http://localhost:8000/health |
| `user-a` | Amina Test, **admin** (may switch provider, sees the Dev page). Password: **`amina123`** |
| `user-b` | Bilal Test, member. Password: **`bilal123`** |
| Your own account | http://localhost:3000/register, or *Continue with Google / Microsoft* (member role, empty data, company policies included) |

Seed data: user-a has contacts Ahmed Raza (internal), Ahmed Khan, Usman Tariq and Development Team, and a meeting "Engineering sync" on 16 Apr 2030 at 14:00. user-b has Sana Malik, "Private planning" and a private document (marker ORCHID-472) that user-a must never see.

---

## 8. Using the app

Example requests to try in **AI Assistant**:

| Try | What you should see |
|---|---|
| "Schedule a meeting with Ahmed tomorrow at 2 PM" | It asks which Ahmed, then reports the conflict with the Engineering sync and suggests free slots |
| "Set up a 30 minute sync with Usman Tariq on Wednesday at 11 AM and remind me 15 minutes before" | A plan card (PENDING_APPROVAL) with a meeting and a reminder. Approve it, then check Calendar and Tasks |
| "Make it 45 minutes instead" | Version 2 of the same plan, which must be approved again |
| "What do our company documents say about meetings with external clients?" | An answer with a `[Doc §]` citation |
| "From now on, keep my internal meetings to 30 minutes" | A preference is saved and visible on the Memory page |
| "Draft an email to Ahmed Khan thanking him for his time" | A draft appears on Email Drafts and is never sent |
| Image button → upload `AI_Engineering_Assessment/sample_data/business_card.png` | A review dialog with fields and certainty. Attach it, then ask to save the contact |

Failure demo: on **Dev**, inject a failure for `create_reminder`, run a meeting + reminder request and approve it. The plan shows **PARTIALLY_FAILED**. Click **Retry** on the failed step and it ends **SUCCEEDED**, with only one meeting.

Isolation demo: sign in as `user-b` in a private window. None of user-a's data is visible.

New-user demo: open http://localhost:3000/register, create an account with your name, and you return to the Sign in screen with your username filled in. Sign in with the new password to land on your own empty dashboard. The Knowledge Base already holds the company policies.

The full recording script is in [docs/demo-script.md](docs/demo-script.md).

---

## 9. Reset / reseed

```bash
cd backend && .venv/Scripts/python -m scripts.seed --reset     # local
docker compose exec backend python -m scripts.seed --reset     # Docker
cd frontend && npm run kb:index                                # re-embed after a reset
```
`--reset` **wipes all application data**, including test meetings left by earlier E2E runs. It refuses to run with `APP_ENV=production`.

---

## 10. Tests, evaluation and verification

```bash
# Backend (real PostgreSQL, separate *_test database)
cd backend  && .venv/Scripts/python -m pytest            # 87 tests

# Frontend
cd frontend && npm test                                  # 45 Vitest unit tests
cd frontend && npm run typecheck && npm run lint && npm run build
cd frontend && npm run test:e2e                          # 18 Playwright tests (stack must be running); screenshots → evaluation/screenshots/

# Evaluation (writes evaluation/results/evaluation_results.csv in the assessment template format)
cd backend && .venv/Scripts/python ../evaluation/scripts/run_eval.py --skip-live    # deterministic only, no AI calls
cd backend && .venv/Scripts/python ../evaluation/scripts/run_eval.py --resume       # continue live Gemini cases after a quota stop

# Security probes and DB integrity (local only)
backend/.venv/Scripts/python evaluation/scripts/security_probes.py evaluation/logs/security-probes.json
docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -f -' < evaluation/scripts/db_integrity.sql
```

| Check | Last result (2026-12-17) |
|---|---|
| pytest | 87/87 (incl. registration and Google/Microsoft account rules) |
| Vitest | 45/45 (incl. ID-token validation, PKCE/state/nonce) |
| Playwright | 18/18 (every page in light and dark, no console errors, mobile, reduced motion, keyboard, isolation, registration, OAuth buttons) |
| Evaluation, deterministic | 35/35 PASS |
| Evaluation, live Gemini | 19 NOT RUN (free-tier daily quota) |
| Evaluation, live OpenAI | 1 NOT RUN (chargeable, budget $0) |
| Security probes | 21/21 PASS |
| DB integrity | 0 problems |

Results are labelled **deterministic**, **mock** or **live**. Mock results are never reported as live, and anything that could not run is marked `NOT RUN` with the reason.
Logs: `evaluation/logs/`. Details: [docs/testing.md](docs/testing.md), [docs/final-verification.md](docs/final-verification.md).

Research experiment (AI SDK vs LangGraph, live Gemini): [research/README.md](research/README.md) and [docs/research_report.md](docs/research_report.md).

---

## 11. Running on the free tier ($0)

- The Gemini free tier allows **20 chat requests per day per model**. The quota resets at midnight Pacific (08:00 UTC). Embeddings have a separate quota.
- A token audit cut the input for one turn from about 28.6k to about 10.4k tokens: lean tool schemas, compacted history and parallel tool calls.
- The live evaluation and research runners **save progress after every case** and stop cleanly on `QUOTA_EXHAUSTED`. Each day after 08:00 UTC, run:

```bash
cd D:/Axis_AI_Assistant/backend  && .venv/Scripts/python ../evaluation/scripts/run_eval.py --resume
cd D:/Axis_AI_Assistant/frontend && NODE_PATH=$PWD/node_modules npx tsx ../research/approaches/vercel-ai-sdk/run.ts
cd D:/Axis_AI_Assistant/backend  && .venv/Scripts/python ../research/approaches/langgraph/run.py
cd D:/Axis_AI_Assistant/backend  && .venv/Scripts/python ../research/experiments/score.py
```

Full runbook: [docs/free-tier-runbook.md](docs/free-tier-runbook.md).

---

## 12. Troubleshooting

| Problem | Fix |
|---|---|
| Containers not running / connection refused | `.\agent start` (it starts Docker Desktop if needed), then `.\agent status` |
| A service is not healthy | `.\agent logs backend` (or `frontend` / `db`) to see why |
| "additional privileges requested" on build (Windows) | `COMPOSE_BAKE=false docker compose build` |
| Assistant says the quota is exhausted (429) | The model chain already switches to the next Gemini model automatically; this appears only when **every** model in `GEMINI_CHAT_MODEL` + `GEMINI_FALLBACK_MODELS` is exhausted. Wait until 08:00 UTC, enable billing on the key, or use `AI_PROVIDER=mock` |
| Knowledge search returns nothing / `INDEX_MISSING` | Run `cd frontend && npm run kb:index` |
| Seeding fails: "DEMO_USER_A_PASSWORD … must be set" | Set both demo passwords in `.env` |
| Every Vitest file fails with "reading 'config'" or "failed to find the current suite" | Run `npm test` from PowerShell or cmd. If it still fails, move away `frontend/node_modules/.vite` and `.vitest-cache` (both are regenerated) |
| Google/Microsoft says `redirect_uri_mismatch` | The registered redirect URI must be exactly `<FRONTEND_ORIGIN>/api/auth/oauth/<provider>/callback` |
| "This username is already taken" | Choose another username; each username is unique |
| Login works in the browser, but scripts get 401 | In production the cookie is `Secure`. Send it as a `Cookie` header explicitly (see `run_eval.py`) |
| Old test meetings on the Dashboard | Run the reset in §9 (wipes all data) |

---

## 13. Repository layout

```
frontend/                    Next.js app
  src/app/                   pages: login, register, (app)/dashboard, assistant, conversations, contacts, calendar,
                             tasks, drafts, knowledge, memory, settings, dev; API routes under src/app/api/
                             (auth: login, logout, me, register, oauth/[provider]/start|callback; chat,
                             backend proxy, vision, knowledge, providers, health)
  src/components/app/        auth-layout (sign-in/up UI, Google/Microsoft buttons), app-shell, assistant-chat, execution-timeline, plan-card, card-review,
                             markdown, confirm-dialog, data-state, motion
  src/lib/ai/                agent.ts (tool loop), tools/ (14 tools), prompts/, providers/ (gemini, openai,
                             mock, fallback), schemas/, embeddings.ts
  src/lib/server/            session, env, backend client, rate limits, oauth (OpenID Connect)
  e2e/                       Playwright: app.spec.ts, ui.spec.ts
  scripts/index-kb.ts        knowledge-base indexer (npm run kb:index)
backend/
  app/api/                   auth, conversations, plans, resources, memory, knowledge, cards, providers, tools, dev
  app/services/              plans (approval/execution engine), calendar, contacts
  app/{auth,security,memory,retrieval,vision,repositories,models,schemas,database,core}/
  alembic/                   migrations 0001_initial, 0002_step_preview, 0003_oauth_identities
  scripts/seed.py            migrate + seed (--reset)
  tests/                     87 pytest tests
research/                    Approach A (AI SDK) vs B (LangGraph): datasets, runners, scorer, results
evaluation/                  cases (55), scripts (run_eval, security_probes, db_integrity), results CSV, logs, screenshots
docs/                        all documentation (see §14)
infrastructure/              Dockerfiles; AWS deployment proposal (nothing provisioned)
AI_Engineering_Assessment/   original assessment material (never modified)
agent.cmd · agent.sh · scripts/agent.ps1   one-command launcher (start/stop/status/logs/index)
docker-compose.yml · .env.example · .gitignore
```

---

## 14. Documentation index

| Document | Content |
|---|---|
| [requirements-analysis.md](docs/requirements-analysis.md) | The brief broken down into requirements |
| [requirements-traceability.md](docs/requirements-traceability.md) | Requirement → code → API → UI → DB → tests → evidence → status |
| [technology-stack.md](docs/technology-stack.md) | Stack choices and reasons |
| [architecture.md](docs/architecture.md) · [data-flow.md](docs/data-flow.md) | Diagrams (Mermaid) |
| [database-schema.md](docs/database-schema.md) · [api-reference.md](docs/api-reference.md) | Tables and endpoints |
| [ai-provider-guide.md](docs/ai-provider-guide.md) | Gemini/OpenAI/mock, models, fallback, costs |
| [free-tier-runbook.md](docs/free-tier-runbook.md) | $0 operation, quota, resumable commands |
| [research_report.md](docs/research_report.md) | AI SDK vs LangGraph comparison |
| [security.md](docs/security.md) | Threat model, controls, verification |
| [testing.md](docs/testing.md) · [final-verification.md](docs/final-verification.md) | Test layers and last run results |
| [bug-fix-report.md](docs/bug-fix-report.md) | BUG-001 to BUG-015 with fixes |
| [manual-testing-report.md](docs/manual-testing-report.md) | Browser checks and a manual live checklist |
| [ui-ux-improvement-report.md](docs/ui-ux-improvement-report.md) | Design system and UI changes |
| [known-limitations.md](docs/known-limitations.md) | What is not done and why |
| [ai-tool-usage.md](docs/ai-tool-usage.md) | How AI coding tools were used and corrected |
| [demo-script.md](docs/demo-script.md) · [interview-guide.md](docs/interview-guide.md) | Recording and review preparation |
| [submission_checklist.md](docs/submission_checklist.md) | What is done and what the candidate still does |
| [development-progress.md](docs/development-progress.md) | Session log |

---

## 15. Feature status

| Feature | Status |
|---|---|
| F1 Request understanding | Implemented; deterministic tests pass; observed live on Gemini in smoke tests (live evaluation cases NOT RUN: free-tier quota) |
| F2 Contextual conversation | Implemented (plan revisions, update_meeting, re-approval) |
| F3 Persistent memory | Implemented (structured preferences, history, conflicts, restart) |
| F4 Business card | Implemented (vision extraction, validation, duplicates, review UI) |
| F5 Knowledge base | Implemented (pgvector, versions, citations, superseded handling, isolation) |
| F6 Tools + approval | Implemented (14 tools, exact-version approvals, idempotency) |
| F7 Failure handling | Implemented (injection, partial failure, step retry, no duplicates) |
| F8 Security | Implemented (Argon2id, revocable JWT sessions, HTTP-only cookie, CSRF Origin check, isolation, audit) |
| Registration | Implemented and tested (form sign-up, validation, unique usernames, rate limit, isolated new accounts) |
| Google / Microsoft sign-in | Implemented and unit/E2E-tested up to the provider redirect. **A real Google/Microsoft sign-in has not been run here**: it needs your own client id and secret (§6.1) |
| Gemini provider | Implemented and verified live (chat, tools, vision, embeddings) |
| OpenAI provider | Implemented and configured; **not live-tested** (chargeable; budget $0) |
| UI | Dashboard and 11 pages, light/dark, responsive, reduced motion, execution timeline, interactive plan cards |
| Research comparison | Both approaches built; measured run NOT RUN yet (quota) |
| AWS | Proposal only ([infrastructure/aws/README.md](infrastructure/aws/README.md)); nothing provisioned |

---

## 16. Security summary
- Keys are server-side only and live in the git-ignored `.env`. They are excluded from Docker images and redacted in errors and logs.
- Registration and Google/Microsoft sign-in create **member** accounts only: no role can be chosen, and the Dev tools are admin-only. Google/Microsoft accounts are matched by provider subject, never by e-mail.
- Sessions use an HTTP-only cookie with a revocable server-side session. Tokens are pinned to HS256 and checked for issuer and audience.
- There is an Origin (CSRF) check on mutations, and the backend proxy allows only listed paths.
- Every query is scoped by `owner_id`, and another user's resource returns 404. Isolation is enforced in the application; PostgreSQL row-level security is **not** used and not claimed.
- Uploaded and retrieved content is treated as untrusted. Policies and approvals are enforced in the backend whatever the model says.
- Local verification: security probes 20/20 and the secret scan is clean. See [docs/security.md](docs/security.md).

## 17. Known limitations
- Live evaluation and research are not run yet (free-tier quota). OpenAI is not live-tested.
- No Content-Security-Policy header, no row-level security, rate limits are in-memory, and there is no automated WCAG audit.
- Frozen demo clock, single timezone, no recurring meetings, approval is per plan.

Full list: [docs/known-limitations.md](docs/known-limitations.md).

## 18. Responsible use
Synthetic data only. There are no real email, calendar or messaging integrations, and drafts are never sent. Only synthetic assessment data is sent to AI providers. See [docs/ai-tool-usage.md](docs/ai-tool-usage.md) for how AI tools were used to build this project.
