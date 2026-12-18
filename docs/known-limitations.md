# Known limitations and unresolved issues

Grouped by severity for a reviewer. Each item says what the limit is, why it exists, and what would fix it.

## Blocking or incomplete at submission time

| Item | Detail | Next step |
|---|---|---|
| Live model evidence is thin | The Gemini key is on the free tier: **20 `generate_content` requests per day per model**. That quota ran out on 2026-12-17 after the smoke tests and two failed experiment attempts (Gemini also returned 503 "high demand" for a period). See `research/results/attempts/README.md`. | Budget is $0, so no billing. Run the resumable commands once a day after the quota reset (about 6–8 days in total; `docs/free-tier-runbook.md`). Live cases T36–T54 stay `NOT RUN` until they have actually run. |
| Research experiment not completed | Both approaches are implemented and share the dataset, prompt, tool schemas, backend and model. No full comparison run has finished. Only failed smoke attempts are recorded. | Same resumable daily runs. `score.py` compares only scenarios both approaches finished and marks a partial comparison. |
| OpenAI not exercised | OpenAI calls are chargeable and the budget is $0. The code path is unit-tested with mocks only. | T55 stays NOT RUN. |

## Security

| Limit | Why | Fix |
|---|---|---|
| No Content-Security-Policy header | Next.js inline scripts need nonces. Other headers are set (nosniff, `X-Frame-Options: DENY`, Referrer-Policy). | Add a nonce-based CSP in `proxy.ts`. |
| In-memory rate limits (chat 20/min, vision 10/min, login) | Single-process demo. Limits reset on restart and are not shared between instances. | Redis or a DB-backed counter, or API Gateway / WAF on AWS. |
| No PostgreSQL row-level security | Isolation is enforced in the application layer (owner-scoped repositories, tested). RLS was not implemented, so it is not claimed. | Add RLS policies keyed on a per-request `app.user_id` setting as defence in depth. |
| Demo passwords are documented in the README and set in `.env.example` | Synthetic users for the assessment. Since V4 there is no code default: seeding refuses when they are unset. | Real identity provider (Cognito/OIDC) in any real deployment. |
| A message id that exists for another user returns an error, which tells the caller that the id exists | Message ids are UUIDs chosen by the client, so guessing one is impractical. | Server-generated ids. |
| Prompt injection is reduced, not eliminated | Untrusted content is flagged and wrapped, and the backend enforces policies and approvals regardless of what the model says. The model can still be talked into *proposing* odd actions. Protected actions need the user's approval. | Classifier-based screening of retrieved text. More adversarial evaluation cases. |
| Google/Microsoft sign-in not exercised end to end | The flow is implemented and tested up to the provider redirect (state, nonce, PKCE and claim checks are unit-tested). A real sign-in needs the candidate's own client id and secret. The ID token is checked through TLS back-channel validation (OIDC Core §3.1.3.7), not a JWKS signature check. | Run it once with real credentials; add JWKS verification if tokens ever arrive by another channel. |
| Real personal data with Google/Microsoft sign-in | A real account brings a real name and e-mail into the local database, unlike the synthetic seed data. | Use test accounts for the assessment demo. |
| Registration rate limit is per client address | Behind the BFF every request comes from the Next.js server, so the 5 sign-ups per minute limit is effectively global. | Forward the client IP from a trusted proxy. |
| Free-tier Gemini terms | Google may use free-tier prompts to improve its products. Only synthetic assessment data is sent. | Paid tier or Vertex AI for any real data. |

## Functional

| Limit | Detail |
|---|---|
| Frozen demo clock | All relative dates resolve against 2030-04-15 09:00 Asia/Karachi (the brief allows this). The real clock is not used. |
| Single timezone per user | No travel or per-meeting timezones. |
| No recurring meetings and no meeting deletion tool | Not required by the brief. Only update and cancel of a plan exist. |
| Approval is per plan | Within a plan you cannot approve one step and reject another. Edit or remove the step, then approve the plan. |
| Drafts are never sent | By design: no email integration. |
| Business-card extraction covers one card per image, Latin script | Tested on the provided fixture and on synthetic validation cases only. Extraction accuracy is not measured on a larger set. |
| Duplicate detection is exact/normalised matching on email, phone and name | No fuzzy matching on transliterated names. |
| Knowledge retrieval is vector-only | No hybrid BM25 + vector search and no reranker. Fine for 4 short policy files; not evaluated at scale. |
| Embedding spaces are per provider (768 Gemini, 1536 OpenAI) | Switching the embedding provider needs re-indexing. The app reports `INDEX_MISSING` instead of mixing spaces. |
| Conversation context is the last 12 messages | Older turns are not summarised. Durable facts live in preferences and plans, not in the chat history. |

## Engineering

| Limit | Detail |
|---|---|
| Live evaluation is one run per case | Model behaviour varies from run to run. A real benchmark needs repeated trials and confidence intervals. |
| No load testing | Concurrency is tested only for approval races and calendar overlaps. |
| AWS deployment is a written proposal | `infrastructure/aws/README.md`. Nothing is provisioned, as instructed. |
| No CI pipeline | No Git remote was created (instructed). Test commands are in `docs/testing.md`. |
| Demo database contains earlier test data | E2E and evaluation runs leave meetings ("E2E review …" in 2031), plans and conversations. Not deleted without authorisation. Reset: `python -m scripts.seed --reset`. |
| No automated WCAG audit | The UI is checked through roles, labels, keyboard use, reduced motion and mobile layout in Playwright, not by axe. |
| Execution timeline shows tool calls only | By design: it renders real tool-call states and outputs. Model reasoning is not shown. Backend step execution appears in the plan card, not in the timeline. |
| `frontend/AGENTS.md` is generated by `next dev` | It is created by the Next.js CLI, not hand-written. |
