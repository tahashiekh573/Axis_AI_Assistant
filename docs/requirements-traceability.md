# Requirements traceability

Each requirement from the brief maps to the code that implements it, the tests that check it, and the evaluation cases that report it.
Status uses the categories from `final-verification.md`:

- **Verified**: implemented and checked by a test that passed.
- **Verified (live)**: also observed working with a real model.
- **Implemented, not verified**: code exists, but no passing check yet.
- **Partial**, **Not implemented**, **Not run**: as stated.

Test ids: `P:` is Pytest (`backend/tests/`), `V:` is Vitest, `E:` is Playwright (`frontend/e2e/app.spec.ts`), `T##` is an evaluation case (`evaluation/cases/cases.json`).

## Functional features

| Req | Requirement (brief) | Implementation | Tests | Eval |
|---|---|---|---|---|
| F1.1 | Multi-action requests | `frontend/src/lib/ai/agent.ts`, `frontend/src/lib/ai/tools/index.ts` (14 tools), `backend/app/services/plans.py` (staging with `depends_on`) | P: `test_approve_executes_in_order_with_observable_changes` | T02, T36 |
| F1.2 | Identify missing information | `frontend/src/lib/ai/prompts/system.ts` (ask, never guess), backend validation errors returned to the model | P: `test_past_meeting_rejected`, `test_reminder_in_past_rejected`, `test_invalid_reminder_combination_rejected` | T15, T38 |
| F1.3 | Ambiguous contacts | `backend/app/services/contacts.py` (`ambiguous` flag) | P: `test_contact_search_detects_ambiguous_ahmed` | T13, T37 |
| F1.4 | Execute authorized actions in the correct order | `plans.py` execute loop (topological by `depends_on`), approval gate | P: `test_meeting_requires_approval_and_nothing_executes_before`, `test_approve_executes_in_order_with_observable_changes` | T01, T02 |
| F1.5 | Calendar availability and conflicts | `backend/app/services/calendar.py`, DB exclusion constraint on meetings | P: `test_availability_uses_stored_meetings`, `test_calendar_conflict_rejected_at_staging`, `test_concurrent_overlapping_bookings_prevented_by_database` | T12, T14 |
| F2.1 | Follow-ups and corrections change the same action | `revise_planned_action` tool, `plans.revise_step` | P: `test_revision_invalidates_previous_approval`, `test_contextual_correction_add_attendee_keeps_other_fields` | T05, T06, T39 |
| F2.2 | Corrections after execution | `update_meeting` (new approval, no duplicate, linked reminder moves) | P: `test_update_existing_meeting_needs_new_approval_no_duplicate`, `test_executed_plan_cannot_be_edited` | T07 |
| F2.3 | Context without the full history | last 12 messages + current plan + preferences in the prompt (`agent.ts`) | V: `prompts/system.test.ts` | T39 |
| F3.1 | Store/retrieve preferences across sessions and restarts | `backend/app/memory/preferences.py`, `user_preferences` table | P: `test_preferences_persist_across_process_restart` | T18, T40, T41 |
| F3.2 | Update, remove, conflicting preferences | versioned history, contradiction check, delete | P: `test_preference_update_conflict_and_history`, `test_contradictory_preferences_rejected`, `test_preference_delete_and_invalid_values`; E: memory page test | T17, T35, T42, T43 |
| F3.3 | Preferences applied to actions | enforced at staging in `calendar.py` / `plans.py` | P: `test_internal_preferences_enforced_and_default_duration`, `test_explicit_one_off_override_of_preference` | T16, T41 |
| F4.1 | Extract contact from a business card | `frontend/src/app/api/vision/card/route.ts` (Gemini vision, `Output.object`), `frontend/src/lib/ai/schemas/card.ts` | P: `test_card_extraction_validation_and_missing_phone` | T24, T53 |
| F4.2 | Validate uncertain fields | per-field certainty/evidence; `backend/app/vision/cards.py` validation; review UI `card-review.tsx` | P: `test_card_invalid_email_and_placeholder_phone`, `test_card_rejects_bad_mime_and_size` | T24 |
| F4.3 | Duplicates | duplicate matching in `cards.py` | P: `test_card_user_correction_and_save_then_duplicate_detected` | T25, T54 |
| F4.4 | Use extracted data in later actions | extraction ids passed to the chat; untrusted wrapper in the prompt | V: `wraps business-card data as untrusted` | T53 |
| F5.1 | Ingest policies, answer with sources | `backend/app/retrieval/documents.py`, `knowledge.py`; pgvector; `search_knowledge_base` returns citations | P: `test_index_missing_reported_before_embedding`, `test_active_policy_retrieved_with_citation` | T19, T44 |
| F5.2 | Use knowledge when planning | `policy_rules` enforced at staging; model reads policy via tool | P: `test_external_policy_enforced_from_active_version_only`, `test_policy_cannot_be_overridden_by_preference_flag` | T20, T45 |
| F5.3 | Outdated / conflicting / missing | `superseded` flag, include only on request; "not in knowledge base" rule | P: `test_superseded_policy_only_when_requested` | T20, T46, T47 |
| F6.1 | At least four tools with observable changes | 14 tools; writes go to PostgreSQL | P: plan execution tests | T02, T51 |
| F6.2 | Approval before calendar mutations / external communication | `APPROVAL_REQUIRED_TOOLS = {create_meeting, update_meeting}`; no send tool exists | P: `test_meeting_requires_approval_and_nothing_executes_before`, `test_draft_is_never_sent`; E: approval UI test | T01, T30, T34 |
| F6.3 | Changes to an approved action need approval again | version + `payload_hash` binding | P: `test_stale_version_approval_rejected`, `test_revision_invalidates_previous_approval`; E: edit → v2 test | T03, T05, T34 |
| F6.4 | A draft is not a sent message | `email_drafts` table only | P: `test_draft_is_never_sent` | T30 |
| F7.1 | Earlier step succeeds, later fails, real status reported | per-step savepoints, `PARTIALLY_FAILED`, `BLOCKED` dependents | P: `test_partial_failure_then_retry_without_duplicates`, `test_failed_dependency_blocks_dependents_then_recovers` | T08, T09, T52 |
| F7.2 | Recovery / retry | `POST /action-plans/{id}/retry` (failed steps only); bounded auto-retry for transient errors | P: `test_transient_failure_auto_retried_with_bounded_attempts`, `test_permanent_failure_stops_after_bounded_attempts` | T10, T52 |
| F7.3 | No unintended duplicates | idempotency keys per step, approval Idempotency-Key, in-turn de-duplication | P: `test_replayed_approval_rejected_and_no_duplicate`, `test_approval_idempotency_key_replays_response`, `test_same_step_staged_twice_in_turn_is_deduplicated`, `test_finalize_is_idempotent`, `test_two_legitimate_similar_requests_are_not_merged`, `test_concurrent_approvals_execute_once` | T04, T11, T12 |
| F7.4 | Repeatable failure simulation | `backend/app/api/dev.py`, Dev page | P: `test_dev_failure_injection_scoped_to_caller`, `test_dev_router_absent_in_production` | T08, T29, T52 |
| F8.1 | Two authenticated users | Argon2id passwords, signed session tokens, HTTP-only cookie | P: `test_login_success_and_me`, token forgery tests, `test_logout_revokes_session`; E: login tests | T26, T33 |
| F8.2 | No cross-user access (contacts, documents, preferences, meetings, conversations) | `backend/app/repositories/owned.py` (owner-scoped queries) | P: `test_contacts_are_isolated`, `test_meetings_isolated`, `test_conversations_isolated`, `test_preferences_isolated`, `test_documents_isolated`, `test_private_document_never_returned_to_other_user`, `test_card_extraction_isolated`, `test_other_user_cannot_approve`; E: per-user contacts | T22, T27, T33, T50 |
| F8.3 | Never trust a model-supplied user id | identity from session only; strict tool schemas (`extra="forbid"`) | P: `test_model_cannot_inject_user_id_into_tools`, `test_cannot_reference_other_users_contact_in_action`, `test_cannot_stage_into_other_users_conversation` | T28 |
| F8.4 | Uploaded content is untrusted | `untrusted` chunk flag, prompt wrapper, policy rules only from trusted docs | P: `test_untrusted_instruction_flagged_and_cannot_create_meeting`, `test_upload_ignores_declared_owner`, `test_upload_validation` | T23, T48, T49 |
| F8.5 | Protect credentials | keys server-side only, redaction in errors and logs, `maskKey` → "set (hidden)" | P: `test_provider_error_messages_are_redacted`; V: `removes key-shaped strings…` | T29 |
| F8.6 | No false success claims | tool results carry real status; prompt rule; UI renders stored status | P: structured error tests; live T52 checks wording | T31, T52 |

## Full trace: API, UI, database, evidence and status

Re-verified on 2026-12-17 (V4 pass). Pytest 79/79, Vitest 39/39, Playwright 16/16, deterministic evaluation 35/35, security probes 20/20 and database integrity checks 0 problems. Logs are in `evaluation/logs/`.
"Live" means the behaviour was observed with a real Gemini model. Those cases are **Not run** because the free-tier daily quota was used up (see `docs/free-tier-runbook.md`).

| Req | API (FastAPI unless `/api/…` = Next BFF) | Frontend component | DB tables | Evidence | Status |
|---|---|---|---|---|---|
| F1.1–F1.4 | `POST /api/chat` → `POST /action-plans/stage`, `/finalize`, `/{id}/approve` | `assistant-chat.tsx`, `execution-timeline.tsx`, `plan-card.tsx` | `action_plans`, `action_steps`, `tool_executions` | pytest log; e2e approval test; screenshots `03-assistant-*` | Verified (deterministic); live Not run |
| F1.5 | `GET /calendar/availability`, staging conflict check | `calendar/page.tsx` (free slots), plan card | `meetings` (+ `ex_meetings_no_overlap`) | pytest; `db-integrity.log` (0 overlaps) | Verified |
| F2.1–F2.3 | `PATCH /action-plans/{id}/steps/{ref}`, `GET /conversations/{id}/state` | plan card *Edit* dialog (re-approval), chat history | `action_plans.version/payload_hash`, `messages` | e2e "edited plan needs re-approval"; pytest | Verified; live follow-up wording Not run |
| F3.1–F3.3 | `GET/PUT/DELETE /preferences` | `memory/page.tsx` (history switch, confirm dialog) | `user_preferences` (single active per key) | e2e memory test; `db-integrity.log` | Verified |
| F4.1–F4.4 | `POST /api/vision/card`, `/card-extractions/*` | `card-review.tsx`, chat card upload | `card_extractions`, `contacts` | pytest card tests | Validation Verified; live extraction Not run |
| F5.1–F5.3 | `POST /documents`, `/knowledge/search`, `/api/knowledge/index` | `knowledge/page.tsx`, chat citations (`execution-timeline.tsx`) | `documents`, `document_chunks` (pgvector 768) | pytest RAG tests; `db-integrity.log` (dims OK) | Verified; live grounded answers Not run |
| F6.1–F6.4 | `/action-plans/*`, `/tasks`, `/reminders`, `/drafts` | plan card, `tasks/page.tsx`, `drafts/page.tsx` | `meetings`, `tasks`, `reminders`, `email_drafts` | pytest; e2e approve flow | Verified |
| F7.1–F7.4 | `POST /action-plans/{id}/retry`, `/dev/failures` (non-production, admin) | plan card per-step *Retry*, `dev/page.tsx` | `action_steps.idempotency_key`, `idempotency_records`, `failure_injections` | pytest; `db-integrity.log` (no double execution) | Verified |
| F8.1–F8.6 | `/api/auth/*`, `/api/backend/*` allow-list, owner-scoped repositories | login page, app shell | `users`, `user_sessions`, `owner_id` on every table | pytest; `security-probes.json` (20/20); e2e ORCHID-472 isolation | Verified (application-level isolation; no RLS claimed) |
| UI | — | dashboard, all pages, themes, mobile, reduced motion | — | `e2e/ui.spec.ts` (10 tests); `evaluation/screenshots/` | Verified |

## Providers and configuration (candidate prompt)

| Req | Implementation | Tests | Eval |
|---|---|---|---|
| Gemini default, OpenAI supported, labeled mock | `frontend/src/lib/ai/providers/manager.ts`, `mock.ts` | V: `manager.test.ts`, `mock.test.ts` | T32 |
| Fallback off by default, availability errors only, never after output | `wrappers.ts`, `errors.ts` | V: `fallback.test.ts`, `errors.test.ts` | T32 |
| Settings: status, connection test, usage, admin switch | `/api/providers*`, Settings page | P: `test_only_admin_can_switch_provider` | T29, T55 |
| Rate limits | `rate-limit.ts` (chat, vision), backend login limit | V: `rate-limit.test.ts`; P: `test_login_rate_limited` | T29 |

## Deliverables (brief §10)

| Deliverable | Location |
|---|---|
| Source code | repository root (candidate pushes to a private repo) |
| README | `README.md` |
| Architecture and data-flow diagrams | `docs/architecture.md`, `docs/data-flow.md` |
| Research report | `docs/research_report.md`, `research/` |
| Working app and evaluation with actual results | app via `docker compose up`; `evaluation/results/evaluation_results.csv` |
| Limitations and AI-tool usage | `docs/known-limitations.md`, `docs/ai-tool-usage.md` |
| Demo recording | recorded by the candidate; script in `docs/demo-script.md` |
