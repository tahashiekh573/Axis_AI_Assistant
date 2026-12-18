# API reference

Two layers:

1. **Next.js routes** (`frontend/src/app/api`) — what the browser calls. Session = HTTP-only cookie
   `axis_session`; mutating routes require a same-origin `Origin` header.
2. **FastAPI** (`backend/app/api`) — business API. `Authorization: Bearer <session token>`; a few
   service endpoints use `X-Internal-Token`. Interactive docs at http://localhost:8000/docs when
   `APP_ENV` is not `production`.

Errors always have the shape `{"error": {"code", "message", "retryable", "details"}}`.

## Next.js routes

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/auth/login` | Validate credentials with FastAPI; set the HTTP-only cookie |
| POST | `/api/auth/logout` | Revoke the session and clear the cookie |
| GET | `/api/auth/me` | Current user, demo clock, active provider and embedding space |
| POST | `/api/chat` | One assistant turn (AI SDK UI message stream: text, tool parts, `data-provider`, `data-usage`, `data-notice`, `data-plan`) |
| POST | `/api/vision/card` | Business-card extraction (multipart `file`) |
| POST | `/api/knowledge/index` | Embed the user's pending chunks |
| POST | `/api/knowledge/search` | Direct retrieval for the Knowledge Base page |
| GET | `/api/providers` | Provider configuration (no secrets), status, usage, errors |
| POST | `/api/providers/test` | Live connection test (one tiny chat + one embedding call) |
| PUT | `/api/providers/active` | Admin: select chat provider |
| ANY | `/api/backend/{path}` | Allow-listed proxy to FastAPI (no `/internal/*`, `/tools/*` or staging endpoints) |
| GET | `/api/health` | Liveness + backend reachability |

## FastAPI endpoints

Generated from the application's OpenAPI schema.

| Area | Method | Path | Summary |
|---|---|---|---|
| AI providers | GET | `/providers/settings` | Get Provider Settings |
| AI providers | GET | `/providers/status` | Usage totals, recent errors and latest connection check per provider |
| AI providers | PUT | `/providers/settings` | (admin) Select the active chat provider |
| action plans | GET | `/action-plans` | List your action plans |
| action plans | GET | `/action-plans/{plan_id}` | Get Plan |
| action plans | PATCH | `/action-plans/{plan_id}/steps/{step_ref}` | (user) Edit a step; requires re-approval |
| action plans | POST | `/action-plans/finalize` | (assistant) Close the turn: request approval or execute safe actions |
| action plans | POST | `/action-plans/stage` | (assistant) Stage a write action into this turn's plan |
| action plans | POST | `/action-plans/{plan_id}/approve` | (user) Approve this exact version and execute |
| action plans | POST | `/action-plans/{plan_id}/cancel` | Cancel a draft or pending plan |
| action plans | POST | `/action-plans/{plan_id}/reject` | (user) Reject a pending plan |
| action plans | POST | `/action-plans/{plan_id}/retry` | (user) Retry failed/blocked steps only |
| action plans | POST | `/action-plans/{plan_id}/revise` | (assistant) Change a step; creates a new version needing approval |
| assistant tools | POST | `/tools/{tool_name}` | Run a read-only or memory tool for the authenticated user |
| auth | GET | `/auth/me` | Current user and application clock |
| auth | POST | `/auth/login` | Sign in with a synthetic demo account |
| auth | POST | `/auth/logout` | Revoke the current session |
| conversations | DELETE | `/conversations/{conversation_id}` | Delete Conversation |
| conversations | GET | `/conversations` | List your conversations |
| conversations | GET | `/conversations/{conversation_id}` | A conversation with its messages |
| conversations | GET | `/conversations/{conversation_id}/state` | Structured state used to build the model context |
| conversations | POST | `/conversations` | Create a conversation (idempotent on id) |
| conversations | POST | `/conversations/{conversation_id}/messages` | Persist a chat message (upsert by id) |
| development only | DELETE | `/dev/failure-injections` | Clear Injections |
| development only | GET | `/dev/failure-injections` | List Injections |
| development only | POST | `/dev/failure-injections` | Create Injection |
| health | GET | `/health` | Health |
| image extraction | GET | `/card-extractions` | List Extractions |
| image extraction | GET | `/card-extractions/{extraction_id}` | Get Extraction |
| image extraction | PATCH | `/card-extractions/{extraction_id}` | User review: correct extracted fields |
| image extraction | POST | `/card-extractions` | Store a model extraction after server-side validation |
| image extraction | POST | `/card-extractions/{extraction_id}/save-contact` | User action: save the reviewed card as a contact |
| knowledge | GET | `/documents` | Your documents |
| knowledge | GET | `/documents/{document_id}` | Get Document |
| knowledge | GET | `/knowledge/index-status` | How many of your chunks are embedded in a space |
| knowledge | GET | `/knowledge/pending-chunks` | Your chunks still missing an embedding in a space |
| knowledge | POST | `/documents` | Upload a .txt/.md document (owned by you) |
| knowledge | POST | `/knowledge/embeddings` | Store embeddings for your own chunks |
| knowledge | POST | `/knowledge/search` | Vector search over your own documents |
| memory | DELETE | `/preferences/{preference_id}` | Remove a preference |
| memory | GET | `/preferences` | Active preferences (optionally with history) |
| memory | PUT | `/preferences` | Create or update a preference (latest value wins) |
| resources | GET | `/audit-logs` | Your own audit trail |
| resources | GET | `/calendar/availability` | Free/busy for one day from stored meetings |
| resources | GET | `/contacts` | List or search your contacts |
| resources | GET | `/contacts-duplicates` | Check for duplicate contacts |
| resources | GET | `/contacts/{contact_id}` | Get Contact |
| resources | GET | `/drafts` | List email drafts (drafts are never sent) |
| resources | GET | `/meetings` | List your meetings |
| resources | GET | `/meetings/{meeting_id}` | Get Meeting |
| resources | GET | `/reminders` | List Reminders |
| resources | GET | `/tasks` | List Tasks |
| resources | GET | `/tool-executions` | Your tool execution log |
| resources | PATCH | `/drafts/{draft_id}` | Edit a draft |
| resources | POST | `/contacts` | Create a contact directly (user action) |