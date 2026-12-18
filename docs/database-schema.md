# Database schema

PostgreSQL 17 with `vector` (pgvector) and `btree_gist`. Migrations: `backend/alembic/versions/`
(`0001_initial` raw SQL, `0002_step_preview`). Every user-owned table has `owner_id`; child rows reference
parents through **composite foreign keys `(id, owner_id)`**, so a row can never point at another user's
data even if application code had a bug. Row-level security is **not** used (authorization is enforced in
FastAPI and by these constraints).

```mermaid
erDiagram
  users ||--o{ user_sessions : has
  users ||--o{ contacts : owns
  users ||--o{ conversations : owns
  conversations ||--o{ messages : contains
  users ||--o{ user_preferences : owns
  users ||--o{ meetings : owns
  meetings ||--o{ meeting_attendees : has
  contacts ||--o{ meeting_attendees : attends
  users ||--o{ tasks : owns
  users ||--o{ reminders : owns
  users ||--o{ email_drafts : owns
  users ||--o{ documents : owns
  documents ||--o{ document_chunks : split_into
  documents ||--o{ policy_rules : yields
  conversations ||--o{ action_plans : produces
  action_plans ||--o{ action_steps : contains
  action_plans ||--o{ action_approvals : approved_by
  action_steps ||--o{ tool_executions : logged_in
  users ||--o{ card_extractions : owns
```

| Table | Purpose | Notable constraints |
|---|---|---|
| users | demo identities (Argon2id hashes) | unique username |
| user_sessions | server-side sessions; JWT `sid` must match a non-revoked, unexpired row | |
| contacts | contacts (`internal`/`external`) | unique `(owner_id, idempotency_key)` |
| conversations, messages | chat history (UI parts stored as JSONB) | messages FK `(conversation_id, owner_id)` |
| user_preferences | structured memory; latest active value per key, history kept | partial unique index on active key per owner |
| meetings, meeting_attendees | calendar | `EXCLUDE USING gist` — no overlapping scheduled meetings per owner |
| tasks, reminders, email_drafts | action results | unique idempotency keys; drafts status can only be `draft` |
| documents, document_chunks | knowledge base | `vector_dims(embedding) = embedding_dimensions`; HNSW partial indexes for 256/768/1536 |
| policy_rules | rules extracted from policy documents | |
| action_plans, action_steps | approval engine | unique `(owner, conversation, turn)`; step `idempotency_key` unique; `preview` JSONB |
| action_approvals | who approved which version/hash | unique `(plan_id, plan_version)` |
| tool_executions | every attempt incl. failures | |
| idempotency_records | stored responses for Idempotency-Key replays | PK `(owner_id, key)` |
| failure_injections | dev-only failure simulation | |
| audit_logs | security-relevant events | |
| app_settings | admin-selected provider | |
| provider_usage_events, provider_connection_checks | real usage, errors, connection tests | |

Reset: `python -m scripts.seed --reset` truncates all application tables and reseeds from
`AI_Engineering_Assessment/sample_data/` (the original files are only read).
