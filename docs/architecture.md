# Architecture

## 1. Principles

1. **The model proposes, the application executes.** Write tools only *stage* actions into a plan.
   The backend validates, enforces policy/preferences, and executes; calendar changes need the user's
   approval of an exact plan version.
2. **Identity comes from the session, never from the model or chat text.** Tools carry no user id;
   the backend rejects unknown fields and scopes every query by the authenticated owner.
3. **Persisted, structured state.** Preferences, plans, steps, executions and documents live in
   PostgreSQL; the model context is rebuilt from storage each turn (not by replaying the whole history).
4. **Honest status.** The UI shows the stored plan/step status after execution, not what the model said.

## 2. Components and trust boundaries

```mermaid
flowchart LR
  subgraph Browser["Browser (untrusted)"]
    UI["Next.js pages<br/>useChat, plan cards, review UI"]
  end
  subgraph Next["Next.js server (BFF) — holds API keys"]
    R1["/api/auth/*<br/>HTTP-only session cookie"]
    R2["/api/chat<br/>AI SDK streamText tool loop"]
    R3["/api/backend/* proxy<br/>allow-list, Origin check"]
    R4["/api/vision/card<br/>/api/knowledge/*<br/>/api/providers/*"]
    PM["Provider manager<br/>Gemini · OpenAI · mock<br/>fallback (off by default)"]
    T["14 tools<br/>(HTTP calls with the user's token)"]
  end
  subgraph API["FastAPI (business layer) — authorization boundary"]
    AU["Auth: Argon2id, JWT bound to<br/>revocable sessions"]
    PL["Approval engine<br/>plans · versions · payload hash"]
    EX["Executor<br/>idempotency, savepoints,<br/>failure injection (dev)"]
    SV["Services: contacts, calendar,<br/>preferences, policy rules"]
    KB["RAG storage + search<br/>(owner + embedding space filter)"]
  end
  DB[("PostgreSQL 17 + pgvector")]
  LLM["Gemini / OpenAI APIs"]

  UI -- "cookie (same-origin)" --> R1 & R2 & R3 & R4
  R2 --> PM --> LLM
  R2 --> T -- "Bearer session token" --> API
  R3 -- "Bearer session token" --> API
  R4 --> PM
  R4 -- "Bearer / internal token" --> API
  AU & PL & EX & SV & KB --> DB
```

| Boundary | Enforced by |
|---|---|
| Browser → Next | HTTP-only `SameSite=Lax` cookie, Origin check on every mutating route, proxy allow-list (no `/internal/*`, no assistant-only staging endpoints) |
| Next → FastAPI | Bearer token (the user's session) or `X-Internal-Token` (service only: usage records, index build) |
| FastAPI → DB | Every query filtered by `owner_id`; composite foreign keys `(id, owner_id)` make cross-user references impossible at the storage layer; exclusion constraint prevents overlapping meetings |
| Model → tools | Strict schemas (`extra="forbid"`), no identity fields, writes only stage; approval is a UI action the model cannot perform |
| Documents / card text → model | Wrapped as `<untrusted_document_excerpt>` / `<untrusted_card_extraction>`; instruction-like text flagged; no tool can approve or bypass approval |

## 3. Request lifecycle (one chat turn)

```mermaid
sequenceDiagram
  autonumber
  actor U as User
  participant B as Browser (useChat)
  participant N as Next /api/chat
  participant M as Gemini (AI SDK)
  participant F as FastAPI
  participant D as PostgreSQL

  U->>B: "Schedule a meeting with Ahmed Raza tomorrow at 3 PM and remind me 1h before"
  B->>N: POST /api/chat {conversation id, last message}
  N->>F: GET /auth/me (validate session)
  N->>F: save user message · GET conversation state + relevant preferences
  N->>M: instructions (clock, prefs, open plans) + recent messages + tools
  M->>N: tool call search_contacts("Ahmed Raza")
  N->>F: POST /tools/search_contacts
  M->>N: tool call create_meeting(...)
  N->>F: POST /action-plans/stage → validate attendees, policy, preferences, conflicts
  F->>D: DRAFT plan + PROPOSED step (with resolved preview)
  M->>N: tool call create_reminder(relative_to_step s1, -60)
  N->>F: stage (depends on s1)
  M-->>B: streamed text ("proposed and waiting for your approval")
  N->>F: POST /action-plans/finalize
  F->>D: plan → PENDING_APPROVAL (calendar change) — payload hash computed
  N-->>B: data-plan part (real stored plan) + usage
  U->>B: clicks Approve (plan v1, hash h1)
  B->>F: POST /action-plans/{id}/approve {version, payload_hash} + Idempotency-Key (via proxy)
  F->>D: execute steps in order, each in a savepoint with an idempotency record
  F-->>B: plan SUCCEEDED / PARTIALLY_FAILED with per-step status
```

## 4. Approval engine

```mermaid
stateDiagram-v2
  [*] --> DRAFT: first staged step in a turn
  DRAFT --> PENDING_APPROVAL: finalize (contains create/update_meeting)
  DRAFT --> EXECUTING: finalize (no calendar change: auto-approved)
  PENDING_APPROVAL --> PENDING_APPROVAL: revise step (version+1, new hash; old approvals invalid)
  PENDING_APPROVAL --> EXECUTING: approve(version, payload_hash) by the user
  PENDING_APPROVAL --> REJECTED: reject
  PENDING_APPROVAL --> CANCELLED: cancel
  EXECUTING --> SUCCEEDED
  EXECUTING --> PARTIALLY_FAILED: some step failed, others succeeded
  EXECUTING --> FAILED
  PARTIALLY_FAILED --> EXECUTING: retry (only FAILED/BLOCKED steps)
  FAILED --> EXECUTING: retry
```

- `payload_hash = sha256(canonical JSON of plan id, version, steps)`. Approve requires the exact
  current version and hash; anything else is `409 STALE_APPROVAL`.
- The approve endpoint is idempotent per `Idempotency-Key`; a replay returns the stored response.
- Each step has a deterministic idempotency key and runs inside a savepoint; created rows carry the
  key under a unique constraint, so a retry can never create a duplicate.
- A failed step blocks its dependents (`BLOCKED`); retry re-runs only `FAILED`/`BLOCKED` steps.
  Injected *transient* failures are retried automatically (3 attempts, backoff 0.2 s / 0.5 s).

## 5. Memory and context

- **Long-term memory** = structured preferences (`scheduling.internal_meeting.earliest_start`, …) with
  validation, latest-wins history and contradiction checks. They are *enforced* by the calendar service,
  not just shown to the model. Only categories relevant to the message are put into the prompt.
- **Conversation context** = last 12 messages in compact form + the current open plans (ids, versions,
  steps, statuses) + attached card extractions. Corrections operate on the stored plan
  (`revise_planned_action`), so "make it 2 PM" changes one field and keeps the rest.
- **Company policy** rules are extracted deterministically from the *active* policy document version
  and enforced in scheduling; policy cannot be overridden by a preference flag.

## 6. Retrieval

Chunks (≈600 chars) are stored per document version with status/effective date. Embeddings are stored
in an untyped `vector` column tagged with `(provider, model, dimensions)`; partial HNSW indexes exist for
256/768/1536 dims. Search always filters by owner **and** embedding space, so spaces are never mixed and
another user's private document can never be a candidate. Superseded versions are excluded unless
requested. Results carry citations `[file vX §n]` and instruction-like-text flags.

## 7. Providers

`frontend/src/lib/ai/providers/manager.ts` resolves the provider per request:
admin selection (stored in the DB) → configured keys → labeled mock. Optional fallback is off by default
and only triggers on availability errors (rate limit, quota, timeout, 5xx, network) **before any output was
streamed**, so a tool call is never executed twice by two providers. Every call is instrumented (latency,
tokens, errors) into `provider_usage_events`. Details: [ai-provider-guide.md](ai-provider-guide.md).

## 8. Why a Next.js BFF + FastAPI split

The Vercel AI SDK (the orchestration layer the brief lists) is TypeScript; business rules, authorization
and data integrity are easier to make provable in one place with SQL constraints and pytest. Keeping
FastAPI as the only component that touches the database means the model path and the UI path go through
exactly the same authorization and validation code. See [research_report.md](research_report.md) for the
alternatives considered.
