# Security

Scope: a local assessment prototype with synthetic data. The controls below are implemented and tested
unless marked otherwise. Tests: `backend/tests/test_auth_security.py`, `test_consistency.py`,
`test_rag_cards.py`, `test_plans_execution.py`, `frontend/e2e/app.spec.ts`.

## Threat model (summary)

| Threat | Control | Evidence |
|---|---|---|
| User A reads/changes user B's data | Every query filtered by the session's `owner_id`; composite FKs `(id, owner_id)`; missing and foreign resources both return 404; attempts audited | T27, T33, live smoke (user-b → 404 on all of user-a's resources) |
| Model or chat text claims another identity | Tools have no identity fields; Pydantic `extra="forbid"`; identity only from the verified session | `test_model_cannot_inject_user_id_into_tools`, eval T50 |
| Model executes without consent | Writes only stage; calendar changes need the user's approval of the exact `version` + `payload_hash`; no tool can approve | T01–T04, E2E T34 |
| Stale or replayed approvals | Version/hash check (409 `STALE_APPROVAL`); approvals recorded once per version; `Idempotency-Key` replay returns the stored response | T03, T04 |
| Prompt injection via documents or images | Excerpts and card fields wrapped as untrusted data; instruction-like text flagged and shown in the UI; approval gate still applies | T23, eval T48 |
| Private document leakage via RAG | Vector search filtered by owner in SQL (the other user's chunks are never candidates) | T22, eval T49, research S11 |
| Forged / expired / revoked tokens | HS256 pinned (no `alg=none`), `iss`/`aud` checked, `sid` must match a live server-side session; logout revokes | T26 |
| Credential theft from the browser | Session token only in an HTTP-only, `SameSite=Lax` cookie (`Secure` in production); browser JS never sees it | `frontend/src/lib/server/session.ts` |
| CSRF | Same-origin `Origin` check on every mutating Next.js route + SameSite cookie | smoke: cross-origin login → `CSRF_REJECTED` |
| Password attacks / enumeration | Argon2id; login rate limit of 10/min per (client address, username) — behind the BFF the client address is the Next.js server, so in practice per username; identical response and timing for unknown user vs wrong password | T29 |
| API key exposure | Keys only in the root `.env` (git-ignored, excluded from Docker build context); read only in server modules; never in `NEXT_PUBLIC_*`, responses or logs; provider error text redacted; Settings shows only "set (hidden)" | `providers/errors.test.ts`, image scan (no `.env` in either image) |
| Cost abuse | Per-user limits: chat 20/min (`CHAT_RATE_LIMIT_PER_MINUTE`), vision 10/min, tools 240/min; bounded agent steps (10) and retries (2) | `rate-limit.test.ts` |
| Malicious uploads | Images: MIME allow-list + magic-byte match, ≤ 5 MB, stored only as hash. Documents: `.txt/.md`, UTF-8, ≤ 200 KB, `Owner:` line in uploads ignored | T23, T24, smoke (fake PNG rejected) |
| Failure injection abused in production | Dev router not mounted when `APP_ENV=production` (404); injections scoped to the caller | `test_dev_router_absent_in_production` |
| Inconsistent state reported as success | DB commit happens **before** the response is sent (`Depends(get_db, scope="function")`); per-step savepoints; UI shows stored status | `test_database_session_commits_before_the_response_is_sent` |

## Local verification (V4, 2026-12-17)

`evaluation/scripts/security_probes.py` ran against the local synthetic stack: **21/21 PASS** (rerun after registration was added) (`evaluation/logs/security-probes.json`). It covers: login and cookie flags (HttpOnly, SameSite); missing and forged tokens (401); cross-origin login and Origin-less proxy POST (403); a non-allow-listed proxy path (404); three SQL-injection payloads in contact search (0 matches, table intact); IDOR read of user B's document and conversation and IDOR write into user B's conversation (404); a user A document list without ORCHID-472; meeting isolation; an ignored spoofed `X-User-Id` header; dev failure injection refused for a non-admin; and no key material in `/api/providers`.
XSS: the chat Markdown renderer creates React elements only and allows only `http(s)` links (`markdown.test.ts`). All other text is rendered through React escaping, and no `dangerouslySetInnerHTML` is used for user or model content.
Database integrity (`evaluation/scripts/db_integrity.sql`, read-only): no cross-owner attendees, steps, messages or chunks; no overlapping meetings; no step executed successfully twice; embedding dimensions consistent.
Secret scan: no `.env` values or key-shaped strings outside `.env`, apart from synthetic test fixtures. The demo passwords no longer have code defaults.

## Registration and Google / Microsoft sign-in

- `POST /auth/register`: strict schema (`extra="forbid"`, so no role can be sent), username pattern, reserved names, a password-strength check, unique username (409), Argon2id hash, 5 sign-ups per minute, and the `ALLOW_REGISTRATION` switch. New accounts are members with isolated data. Tests: `backend/tests/test_registration.py`.
- OpenID Connect (`frontend/src/lib/server/oauth.ts`):
  - authorization code + PKCE (S256), with `state` and `nonce` in a 10-minute HTTP-only cookie used once;
  - scopes `openid email profile` only;
  - code exchanged over the TLS back channel with the client secret;
  - ID-token checks: `iss` (and the Microsoft tenant), `aud`, `exp`, `iat`, `nonce`;
  - errors are logged by code only.
- `POST /auth/oauth` requires the internal service token. Accounts are keyed by `(provider, subject)` and never by e-mail, which prevents account takeover through another provider. OAuth-only accounts cannot sign in with a password.
- Dev failure-injection controls are admin-only (BUG-016).

## Headers

FastAPI: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`,
`Cache-Control: no-store`. Next.js: `X-Content-Type-Options`, `X-Frame-Options: DENY`,
`Referrer-Policy: same-origin`, `poweredByHeader: false`. CORS on FastAPI is restricted to
`FRONTEND_ORIGIN`.

## Not implemented / limitations

- No Content-Security-Policy header yet (Next.js inline scripts need a nonce setup).
- Rate limits are in-memory per process (fine for one instance; needs Redis or similar when scaled).
- PostgreSQL row-level security is **not** used; isolation is enforced in FastAPI and by constraints.
- Demo passwords come from `.env`; there is no registration, password reset or MFA.
- Message ids are client-generated (AI SDK) and globally unique in the DB; reuse is rejected (409),
  which tells a caller that the id exists — acceptable for random 16+ character ids.

See [known-limitations.md](known-limitations.md).
