# AI provider guide

## Where the keys go

Only in the git-ignored file **`.env` at the repository root** (`D:\Axis_AI_Assistant\.env` on the
development machine):

```
GOOGLE_GENERATIVE_AI_API_KEY=...   # Gemini
OPENAI_API_KEY=...                 # OpenAI
```

Restart the app after changing them. Keys are read only by server code (`frontend/src/lib/server/env.ts`,
the research/evaluation scripts) and are never sent to the browser, logged, stored in the DB or returned
by an API. In Docker they reach the containers through `env_file: .env`; `.dockerignore` keeps the file
out of the images.

## Models (verified 2026-12-17 against the official model pages and the SDK model-id lists)

| Purpose | Gemini (default) | OpenAI |
|---|---|---|
| Chat + tool calling | `gemini-3.8-flash` (thinking level `low`) | `gpt-6-luna` |
| Vision (business cards) | `gemini-3.8-flash` | `gpt-6.1-terra` |
| Embeddings | `gemini-embedding-001`, 768 dims (`outputDimensionality`, task types) | `text-embedding-3-small`, 1536 dims |

All model ids are configurable in `.env`. List prices at the time of writing (USD per 1M tokens):
gemini-3.8-flash $0.75 in / $3.75 out (free tier available, not billed); gpt-6-luna $0.10 / $0.50;
gpt-6.1-terra $1 / $5; text-embedding-3-small $0.02. Free-tier rate limits for Gemini are shown in the
AI Studio dashboard and were not published on the page consulted.

## Which provider is used

| Keys configured | Chat/vision provider |
|---|---|
| Gemini only | Gemini |
| OpenAI only | OpenAI |
| Both | The provider selected by an admin in **Settings** (default from `AI_PROVIDER`) |
| Neither | **Mock** — clearly labeled in the header and chat; it explains that no AI is configured and performs no actions |

The embedding provider is configured separately (`EMBEDDING_PROVIDER`) and does not change when the
chat provider is switched. Each vector is stored with `(provider, model, dimensions)`; search only
compares vectors from the active space. After changing `EMBEDDING_PROVIDER`, run `npm run kb:index`.

## Fallback (disabled by default)

`AI_FALLBACK_ENABLED=true` + `AI_FALLBACK_PROVIDER=openai|gemini` is the explicit permission to send a
request to the other provider (which may be billed). Fallback happens only when:

- the error is a rate limit, exhausted quota, timeout, network error or 5xx, **and**
- it happens before the primary model produced any output (so no tool call is ever issued twice).

It never happens for invalid keys, permission errors, bad requests (schema/validation), safety refusals
or business-rule violations. Each fallback is recorded in `provider_usage_events.fallback_from` and shown
under the answer.

## Connection status (Settings)

| Status | Meaning |
|---|---|
| Not configured | No key in `.env` |
| Configured, not tested | Key present; no test run yet |
| Verified | Last test: chat **and** embedding calls succeeded (timestamped) |
| Failed / Rate limited / Quota unavailable / Invalid key | Last test result as returned by the provider |

**Test connection** makes one very small chat request and one embedding request; the dialog says so
before running because it may count against quota or incur a tiny charge.

## Observed status in this environment

| Provider | Status | Evidence |
|---|---|---|
| Gemini | Verified 2026-12-17 08:06 UTC (chat + 768-d embedding, 2.5 s). Later the same day the API returned `503 UNAVAILABLE` ("model is currently experiencing high demand") and timeouts for a period | Settings → Gemini → last test; `provider_connection_checks` table; `research/results/attempts/` |
| OpenAI | Key configured; **no request made** (chargeable; awaiting the candidate's approval) | — |

## Mock mode

`AI_PROVIDER=mock` (or no keys) uses a notice model that states that no AI provider is configured.
Tests use a separate scripted mock (`createScriptedMockModel`) and a deterministic hash embedding
(`hash-bow-v1`, 256 dims) that is identical in TypeScript and Python (`mock.test.ts`). Mock output is
never presented as real AI output.
