"""Initial schema.

Revision ID: 0001_initial
Revises:
Create Date: 2026-12-17

Design notes
------------
* Every private table carries ``owner_id``. Child rows reference parents through
  composite foreign keys ``(parent_id, owner_id)`` so the database itself rejects
  a row that links one user's record to another user's record.
* ``meetings`` has an exclusion constraint that makes overlapping scheduled
  meetings for the same owner impossible, even under concurrent writes.
* Write tools store a per-step ``idempotency_key`` with a unique constraint, so a
  retried or re-run step can never create a second record.
* ``document_chunks.embedding`` is an untyped ``vector`` column; every row records
  its embedding provider/model/dimensions, and queries always filter on that
  "embedding space". Partial HNSW expression indexes exist per dimension.
"""

from alembic import op

revision = "0001_initial"
down_revision = None
branch_labels = None
depends_on = None

UPGRADE_SQL = r"""
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE users (
    id              text PRIMARY KEY,
    username        text NOT NULL UNIQUE,
    display_name    text NOT NULL,
    role            text NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
    password_hash   text NOT NULL,
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE user_sessions (
    id              uuid PRIMARY KEY,
    user_id         text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at      timestamptz NOT NULL DEFAULT now(),
    expires_at      timestamptz NOT NULL,
    revoked_at      timestamptz,
    user_agent      text,
    ip_address      text
);
CREATE INDEX ix_user_sessions_user ON user_sessions(user_id);

CREATE TABLE contacts (
    id                text PRIMARY KEY,
    owner_id          text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name              text NOT NULL CHECK (length(trim(name)) > 0),
    name_normalized   text NOT NULL,
    email             text,
    email_normalized  text,
    phone             text,
    company           text,
    title             text,
    website           text,
    contact_type      text NOT NULL DEFAULT 'external' CHECK (contact_type IN ('internal', 'external')),
    source            text NOT NULL DEFAULT 'manual',
    idempotency_key   text,
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, owner_id),
    UNIQUE (owner_id, idempotency_key)
);
CREATE UNIQUE INDEX ux_contacts_owner_email ON contacts(owner_id, email_normalized) WHERE email_normalized IS NOT NULL;
CREATE INDEX ix_contacts_owner_name ON contacts(owner_id, name_normalized);

CREATE TABLE conversations (
    id          uuid PRIMARY KEY,
    owner_id    text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title       text NOT NULL DEFAULT 'New conversation',
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, owner_id)
);
CREATE INDEX ix_conversations_owner ON conversations(owner_id, updated_at DESC);

CREATE TABLE messages (
    id               text PRIMARY KEY,
    conversation_id  uuid NOT NULL,
    owner_id         text NOT NULL,
    role             text NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
    content_text     text NOT NULL DEFAULT '',
    parts            jsonb NOT NULL DEFAULT '[]'::jsonb,
    provider         text,
    model            text,
    usage            jsonb,
    created_at       timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (conversation_id, owner_id) REFERENCES conversations(id, owner_id) ON DELETE CASCADE
);
CREATE INDEX ix_messages_conversation ON messages(conversation_id, created_at);

CREATE TABLE user_preferences (
    id               uuid PRIMARY KEY,
    owner_id         text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    category         text NOT NULL,
    key              text NOT NULL CHECK (key ~ '^[a-z0-9_]+(\.[a-z0-9_]+)*$'),
    value            jsonb NOT NULL,
    scope            text NOT NULL DEFAULT 'permanent' CHECK (scope IN ('permanent')),
    source_message   text,
    active           boolean NOT NULL DEFAULT true,
    superseded_by    uuid REFERENCES user_preferences(id),
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now()
);
-- At most one *active* value per key per user: this is how conflicts are resolved.
CREATE UNIQUE INDEX ux_preferences_active_key ON user_preferences(owner_id, key) WHERE active;

CREATE TABLE meetings (
    id               text PRIMARY KEY,
    owner_id         text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title            text NOT NULL,
    start_at         timestamptz NOT NULL,
    end_at           timestamptz NOT NULL,
    meeting_type     text NOT NULL DEFAULT 'internal' CHECK (meeting_type IN ('internal', 'external')),
    description      text,
    status           text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'cancelled')),
    source           text NOT NULL DEFAULT 'assistant',
    idempotency_key  text,
    version          integer NOT NULL DEFAULT 1,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now(),
    CHECK (end_at > start_at),
    UNIQUE (id, owner_id),
    UNIQUE (owner_id, idempotency_key),
    CONSTRAINT ex_meetings_no_overlap EXCLUDE USING gist (
        owner_id WITH =, tstzrange(start_at, end_at, '[)') WITH &&
    ) WHERE (status = 'scheduled')
);
CREATE INDEX ix_meetings_owner_start ON meetings(owner_id, start_at);

CREATE TABLE meeting_attendees (
    meeting_id  text NOT NULL,
    contact_id  text NOT NULL,
    owner_id    text NOT NULL,
    PRIMARY KEY (meeting_id, contact_id),
    FOREIGN KEY (meeting_id, owner_id) REFERENCES meetings(id, owner_id) ON DELETE CASCADE,
    FOREIGN KEY (contact_id, owner_id) REFERENCES contacts(id, owner_id) ON DELETE CASCADE
);

CREATE TABLE tasks (
    id               text PRIMARY KEY,
    owner_id         text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title            text NOT NULL,
    notes            text,
    due_at           timestamptz,
    status           text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
    idempotency_key  text,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now(),
    UNIQUE (owner_id, idempotency_key)
);
CREATE INDEX ix_tasks_owner ON tasks(owner_id, created_at DESC);

CREATE TABLE reminders (
    id               text PRIMARY KEY,
    owner_id         text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title            text NOT NULL,
    remind_at        timestamptz NOT NULL,
    meeting_id       text,
    contact_id       text,
    status           text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'done', 'cancelled')),
    idempotency_key  text,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now(),
    UNIQUE (owner_id, idempotency_key),
    FOREIGN KEY (meeting_id, owner_id) REFERENCES meetings(id, owner_id) ON DELETE CASCADE,
    FOREIGN KEY (contact_id, owner_id) REFERENCES contacts(id, owner_id) ON DELETE SET NULL (contact_id)
);
CREATE INDEX ix_reminders_owner ON reminders(owner_id, remind_at);

CREATE TABLE email_drafts (
    id               text PRIMARY KEY,
    owner_id         text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    to_contact_id    text,
    to_email         text,
    subject          text NOT NULL,
    body             text NOT NULL,
    related_meeting_id text,
    -- 'draft' is the only status: this system never sends email.
    status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft')),
    idempotency_key  text,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now(),
    UNIQUE (owner_id, idempotency_key),
    FOREIGN KEY (to_contact_id, owner_id) REFERENCES contacts(id, owner_id) ON DELETE SET NULL (to_contact_id),
    FOREIGN KEY (related_meeting_id, owner_id) REFERENCES meetings(id, owner_id) ON DELETE SET NULL (related_meeting_id)
);
CREATE INDEX ix_drafts_owner ON email_drafts(owner_id, created_at DESC);

CREATE TABLE documents (
    id               uuid PRIMARY KEY,
    owner_id         text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title            text NOT NULL,
    filename         text NOT NULL,
    version          text NOT NULL DEFAULT '1.0',
    status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'superseded')),
    effective_date   date,
    content          text NOT NULL,
    content_hash     text NOT NULL,
    metadata         jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, owner_id),
    UNIQUE (owner_id, filename, version)
);

CREATE TABLE document_chunks (
    id                    uuid PRIMARY KEY,
    document_id           uuid NOT NULL,
    owner_id              text NOT NULL,
    document_version      text NOT NULL,
    chunk_index           integer NOT NULL,
    content               text NOT NULL,
    embedding_provider    text,
    embedding_model       text,
    embedding_dimensions  integer,
    embedding             vector,
    created_at            timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (document_id, owner_id) REFERENCES documents(id, owner_id) ON DELETE CASCADE,
    CHECK ((embedding IS NULL) = (embedding_dimensions IS NULL)),
    CHECK (embedding IS NULL OR vector_dims(embedding) = embedding_dimensions)
);
-- Text-only chunk rows have no embedding; each embedding space gets its own rows.
CREATE UNIQUE INDEX ux_chunks_text ON document_chunks(document_id, chunk_index) WHERE embedding IS NULL;
CREATE UNIQUE INDEX ux_chunks_space ON document_chunks(document_id, chunk_index, embedding_provider, embedding_model, embedding_dimensions)
    WHERE embedding IS NOT NULL;
CREATE INDEX ix_chunks_owner_space ON document_chunks(owner_id, embedding_provider, embedding_model, embedding_dimensions);
CREATE INDEX ix_chunks_hnsw_256 ON document_chunks USING hnsw ((embedding::vector(256)) vector_cosine_ops) WHERE embedding_dimensions = 256;
CREATE INDEX ix_chunks_hnsw_768 ON document_chunks USING hnsw ((embedding::vector(768)) vector_cosine_ops) WHERE embedding_dimensions = 768;
CREATE INDEX ix_chunks_hnsw_1536 ON document_chunks USING hnsw ((embedding::vector(1536)) vector_cosine_ops) WHERE embedding_dimensions = 1536;

CREATE TABLE policy_rules (
    id              uuid PRIMARY KEY,
    document_id     uuid NOT NULL,
    owner_id        text NOT NULL,
    applies_to      text NOT NULL CHECK (applies_to IN ('external_meeting', 'internal_meeting')),
    rule_type       text NOT NULL CHECK (rule_type IN ('default_duration_minutes', 'start_window', 'weekdays_only')),
    value           jsonb NOT NULL,
    source_excerpt  text NOT NULL,
    created_at      timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (document_id, owner_id) REFERENCES documents(id, owner_id) ON DELETE CASCADE
);
CREATE INDEX ix_policy_rules_owner ON policy_rules(owner_id, applies_to);

CREATE TABLE card_extractions (
    id               uuid PRIMARY KEY,
    owner_id         text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    image_sha256     text NOT NULL,
    image_mime       text NOT NULL,
    image_bytes      integer NOT NULL,
    provider         text NOT NULL,
    model            text NOT NULL,
    fields           jsonb NOT NULL,
    validation       jsonb NOT NULL,
    duplicates       jsonb NOT NULL DEFAULT '[]'::jsonb,
    status           text NOT NULL DEFAULT 'needs_review' CHECK (status IN ('needs_review', 'reviewed', 'saved')),
    saved_contact_id text,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, owner_id)
);

CREATE TABLE action_plans (
    id               uuid PRIMARY KEY,
    owner_id         text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id  uuid,
    turn_id          text,
    title            text NOT NULL DEFAULT 'Proposed actions',
    status           text NOT NULL CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'EXECUTING', 'SUCCEEDED',
                        'PARTIALLY_FAILED', 'FAILED', 'CANCELLED', 'REJECTED', 'SUPERSEDED')),
    version          integer NOT NULL DEFAULT 1,
    payload_hash     text NOT NULL DEFAULT '',
    requires_approval boolean NOT NULL DEFAULT false,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, owner_id),
    UNIQUE (owner_id, conversation_id, turn_id),
    FOREIGN KEY (conversation_id, owner_id) REFERENCES conversations(id, owner_id) ON DELETE SET NULL (conversation_id)
);
CREATE INDEX ix_plans_owner_conv ON action_plans(owner_id, conversation_id, created_at DESC);

CREATE TABLE action_steps (
    id                uuid PRIMARY KEY,
    plan_id           uuid NOT NULL,
    owner_id          text NOT NULL,
    ref               text NOT NULL,
    position          integer NOT NULL,
    tool              text NOT NULL CHECK (tool IN ('create_contact', 'create_meeting', 'update_meeting',
                         'create_task', 'create_reminder', 'draft_email')),
    args              jsonb NOT NULL,
    depends_on        text[] NOT NULL DEFAULT '{}',
    requires_approval boolean NOT NULL,
    status            text NOT NULL CHECK (status IN ('PROPOSED', 'PENDING_APPROVAL', 'READY', 'EXECUTING', 'SUCCEEDED',
                         'FAILED', 'BLOCKED', 'CANCELLED', 'SKIPPED')),
    idempotency_key   text NOT NULL,
    result            jsonb,
    error_code        text,
    error_message     text,
    retryable         boolean,
    attempts          integer NOT NULL DEFAULT 0,
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now(),
    UNIQUE (plan_id, ref),
    UNIQUE (owner_id, idempotency_key),
    FOREIGN KEY (plan_id, owner_id) REFERENCES action_plans(id, owner_id) ON DELETE CASCADE
);

CREATE TABLE action_approvals (
    id             uuid PRIMARY KEY,
    plan_id        uuid NOT NULL,
    owner_id       text NOT NULL,
    plan_version   integer NOT NULL,
    payload_hash   text NOT NULL,
    decision       text NOT NULL CHECK (decision IN ('approved', 'rejected')),
    decided_at     timestamptz NOT NULL DEFAULT now(),
    session_id     uuid,
    UNIQUE (plan_id, plan_version),
    FOREIGN KEY (plan_id, owner_id) REFERENCES action_plans(id, owner_id) ON DELETE CASCADE
);

CREATE TABLE tool_executions (
    id            uuid PRIMARY KEY,
    owner_id      text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    tool          text NOT NULL,
    step_id       uuid REFERENCES action_steps(id) ON DELETE SET NULL,
    attempt       integer NOT NULL DEFAULT 1,
    args          jsonb NOT NULL,
    status        text NOT NULL CHECK (status IN ('succeeded', 'failed', 'deduplicated')),
    result        jsonb,
    error_code    text,
    error_message text,
    latency_ms    integer,
    started_at    timestamptz NOT NULL DEFAULT now(),
    finished_at   timestamptz
);
CREATE INDEX ix_tool_exec_owner ON tool_executions(owner_id, started_at DESC);

CREATE TABLE idempotency_records (
    owner_id       text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key            text NOT NULL,
    request_hash   text NOT NULL,
    response       jsonb,
    status_code    integer,
    created_at     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (owner_id, key)
);

CREATE TABLE failure_injections (
    id          uuid PRIMARY KEY,
    owner_id    text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    tool        text NOT NULL,
    mode        text NOT NULL CHECK (mode IN ('fail_next', 'fail_always', 'transient')),
    remaining   integer NOT NULL DEFAULT 1,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_failure_injections_owner ON failure_injections(owner_id, tool);

CREATE TABLE audit_logs (
    id             bigserial PRIMARY KEY,
    owner_id       text REFERENCES users(id) ON DELETE SET NULL,
    actor          text NOT NULL,
    action         text NOT NULL,
    resource_type  text,
    resource_id    text,
    outcome        text NOT NULL CHECK (outcome IN ('success', 'failure', 'denied')),
    details        jsonb NOT NULL DEFAULT '{}'::jsonb,
    ip_address     text,
    created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_audit_owner ON audit_logs(owner_id, created_at DESC);

CREATE TABLE app_settings (
    key         text PRIMARY KEY,
    value       jsonb NOT NULL,
    updated_by  text REFERENCES users(id) ON DELETE SET NULL,
    updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE provider_usage_events (
    id             bigserial PRIMARY KEY,
    provider       text NOT NULL,
    model          text NOT NULL,
    kind           text NOT NULL CHECK (kind IN ('chat', 'vision', 'embedding', 'connection_test', 'experiment')),
    ok             boolean NOT NULL,
    error_code     text,
    error_message  text,
    input_tokens   integer,
    output_tokens  integer,
    latency_ms     integer,
    fallback_from  text,
    user_id        text REFERENCES users(id) ON DELETE SET NULL,
    created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_usage_provider ON provider_usage_events(provider, created_at DESC);

CREATE TABLE provider_connection_checks (
    id          bigserial PRIMARY KEY,
    provider    text NOT NULL,
    status      text NOT NULL CHECK (status IN ('verified', 'failed', 'rate_limited', 'quota_unavailable', 'invalid_key')),
    chat_model  text,
    embedding_model text,
    detail      text,
    latency_ms  integer,
    checked_by  text REFERENCES users(id) ON DELETE SET NULL,
    checked_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_conn_checks_provider ON provider_connection_checks(provider, checked_at DESC);
"""

DOWNGRADE_SQL = r"""
DROP TABLE IF EXISTS provider_connection_checks, provider_usage_events, app_settings, audit_logs,
    failure_injections, idempotency_records, tool_executions, action_approvals, action_steps, action_plans,
    card_extractions, policy_rules, document_chunks, documents, email_drafts, reminders, tasks,
    meeting_attendees, meetings, user_preferences, messages, conversations, contacts, user_sessions, users CASCADE;
"""


def upgrade() -> None:
    op.execute(UPGRADE_SQL)


def downgrade() -> None:
    op.execute(DOWNGRADE_SQL)
