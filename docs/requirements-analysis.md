# Requirements analysis

Source: `AI_Engineering_Assessment/01_Assessment_Brief.pdf` (candidate copy, 5 pages), `START_HERE.txt` and `sample_data/`.
This file records how each requirement was read and which design decision followed from it. `requirements-traceability.md` maps each one to code, tests and evaluation cases.

## The central requirement

> "The assistant must distinguish what the user asks for from what the system has actually executed."

This sentence drives the architecture. The model never writes to the calendar, tasks or contacts directly. Each write tool *stages* a step in a per-turn action plan. Execution is done by deterministic backend code: immediately for low-risk steps, or only after an explicit, version-bound approval for calendar mutations. Every step has a stored status (`PROPOSED`, `SUCCEEDED`, `FAILED`, `BLOCKED`, …). The UI shows what is stored, not what the model said.

## Scope interpretation

| Brief says | Interpretation |
|---|---|
| Core = F1, F2, F3, F6, F7, F8; "at least four tools, persistent state and isolated users" | Built all core features first and tested them deterministically (no model needed). 14 tools. |
| Advanced = F4, F5, "attempt both if time allows" | Both implemented: business-card extraction (Gemini vision with structured output) and pgvector RAG with citations, versions and untrusted-text flags. |
| "A minimal UI, CLI or API is acceptable"; "visual polish is secondary" | Next.js UI with 11 pages, kept plain (shadcn/ui). Effort went into the approval engine, isolation and tests. |
| "Use synthetic data and local or simulated services" | Calendar, contacts, tasks, reminders and drafts are tables in PostgreSQL. There is no email sending and no Google/Microsoft integration. |
| "Do not hardcode the example conversations or evaluation answers" | No example sentences appear in prompts or code paths. Tests and evaluation cases define expected outcomes independently. The system prompt describes rules, not scripted replies. |
| "Document any model/API costs" | Token usage is recorded per turn (`data-usage` stream part, `provider_usage_events` table). Cost is computed from published per-token prices and labelled as an estimate. |

## Feature-by-feature reading

**F1 Request understanding.** Multi-action requests must be decomposed and run in the right order, missing details must be asked for, and only *authorized* actions run. Decisions: steps carry `depends_on` references. A reminder "one hour before the meeting" is stored relative to the meeting step and resolved at execution. Ambiguous names (`seed_data.json` has two Ahmeds) come back from `search_contacts` with `ambiguous: true`, and the prompt requires a clarifying question. Missing dates are never guessed.

**F2 Contextual conversation.** Follow-ups ("Make it 2 PM", "move it to Tuesday and add Usman") must change the same pending action, not create a second one. Decision: `revise_planned_action` edits a staged step in place. The plan version increments and earlier approvals become invalid. Recent turns (12 messages) plus the current plan state are sent to the model, not the whole history.

**F3 Persistent memory.** Preferences must survive sessions and restarts, support update, removal and conflict resolution, and not rely on resending the whole conversation. Decision: typed, structured preferences in PostgreSQL (`earliest_internal_meeting_time`, `default_internal_meeting_minutes`, …), versioned with history. Contradictory values are rejected. They are loaded into the prompt *and* enforced by the backend at staging time, so a model that ignores the prompt still cannot book a 09:00 internal meeting.

**F4 Image-to-action.** Extract, validate uncertain fields, detect duplicates, then use the data. Decision: a structured-output schema with per-field `certainty` and `evidence`, server-side validation (email syntax, placeholder phones), a review screen for corrections, duplicate matching against the user's own contacts, and extracted text wrapped as untrusted data when passed to the model. The sample card intentionally has no phone, so `phone` must stay `null`.

**F5 Knowledge.** Answer with sources, use the knowledge when planning, and handle missing, outdated and conflicting policies. Decision: pgvector chunks carry `document_version`, `superseded` and `untrusted` flags. Superseded versions are excluded unless explicitly requested. Citations come from the tool output, not model memory. The external-meeting policy (v2) is also enforced in code when a meeting is staged as external.

**F6 Tools and approval.** At least four tools with observable data changes. Approval is needed before calendar mutations or external communication, and an approved action that changes needs approval again. Decision: `create_meeting` and `update_meeting` need approval. `draft_email` stores a draft only (there is no send capability, so no external communication can happen). Approval is bound to `{version, payload_hash}`, and any revision bumps the version.

**F7 Failure handling.** Earlier step succeeds, later step fails, actual status is reported, retry is possible, no duplicates, and failures can be simulated repeatably. Decision: each step runs in its own savepoint with an idempotency key. A failure marks dependents `BLOCKED` and the plan `PARTIALLY_FAILED`. Retry re-runs only failed and blocked steps. `/dev/failure-injections` (not mounted in production) injects `fail_next` or `fail_always` per tool, per user.

**F8 Security and isolation.** Two users. No cross-user access to contacts, documents, preferences, meetings or conversations. The user id is never taken from the model. Authorization is enforced in the app or storage layer. Uploads are untrusted. Credentials are protected. Success is never claimed on failure. Decision: the user id comes only from the server-side session. Every query goes through owner-scoped repositories. Tool schemas forbid extra fields such as `user_id`. Cross-user ids return 404 and are audited. Keys stay server-side.

## Research and evaluation requirements

- **Research (§06):** compare at least two approaches on one real problem with the same inputs and measured results. Chosen problem: *tool routing and orchestration for multi-turn action planning*. Approach A uses the Vercel AI SDK (TypeScript, as used by the app). Approach B uses a LangGraph state graph (Python). Both run 13 shared scenarios against the same backend, prompt, tool schemas and model (Gemini). See `research_report.md`.
- **Evaluation (§07/§08):** at least 20 cases. Built 55: 35 deterministic (mapped to named tests) and 20 live (19 Gemini, 1 OpenAI). Every example from §08 is covered. Cases that cannot run are `NOT RUN`.
- **AI-assisted development (§09):** `ai-tool-usage.md` lists concrete suggestions that were corrected, with evidence.

## Constraints added by the candidate's development prompt

- API keys only in `D:\Axis_AI_Assistant\.env` (git-ignored). They never appear in `NEXT_PUBLIC_*` variables, responses, logs or docs.
- Gemini is the default development provider. OpenAI is supported. No automatic fallback to a paid provider (off by default; when enabled, only on availability errors and only before any output).
- No GitHub remote, no push, no cloud provisioning. AWS is documented as a proposal only.
- No chargeable OpenAI calls without the candidate's approval.

## Assumptions

| Assumption | Why |
|---|---|
| "Tomorrow", "Monday", etc. resolve against `reference_now` from `seed_data.json` (2030-04-15 09:00, Asia/Karachi). | START_HERE allows this for reproducible date tests. Shown in the UI as a "demo clock" badge. |
| A meeting is "external" if any attendee is a contact of type `external` in `seed_data.json`. Otherwise it is "internal". External meetings follow the active external-meeting policy. | The seed data labels each contact internal or external, and the policies distinguish external client meetings. |
| A follow-up "message" is an email draft. | The tool list in F6 offers "Draft an email". |
| Approval is per plan, not per step. | One decision per user request keeps the UX simple. Non-protected steps in a plan that needs approval also wait. |
