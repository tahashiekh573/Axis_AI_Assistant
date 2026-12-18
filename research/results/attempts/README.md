# Failed / partial experiment attempts

Kept for transparency; not used in the comparison.

| File | When (UTC) | What happened |
|---|---|---|
| vercel-ai-sdk-2026-12-17T08-35-51-081Z.json | 2026-12-17 08:35 | Smoke run of S01. Gemini returned 503 UNAVAILABLE ("model is currently experiencing high demand"); the AI SDK retried and hit the 90 s total timeout. |
| langgraph-2026-12-17T08-39-03.json | 2026-12-17 08:39 | Smoke run of S01 a few minutes later. Same 503 UNAVAILABLE from Gemini after LangChain's retries (181 s). |

## Provider status checks after the attempts (Settings → Test connection, synthetic prompt)

| When (UTC) | Result |
|---|---|
| 2026-12-17 08:40 | timeout |
| 2026-12-17 08:46 | 503 UNAVAILABLE |
| 2026-12-17 08:50 | timeout |
| 2026-12-17 08:51 | 503 UNAVAILABLE |
| 2026-12-17 08:56 | 429 QUOTA_EXHAUSTED |

A single direct request at about 08:57 UTC returned the quota details:
`429 RESOURCE_EXHAUSTED`, metric `generate_content_free_tier_requests`, quota id `GenerateRequestsPerDayPerProjectPerModel-FreeTier`, limit **20 requests per day per model**, retry delay 83013 s (about 23 h).

The development key is on the Gemini free tier. Every model call counts against this limit: the connection tests, the live smoke tests on 2026-12-17 (which used 2 + 6 calls), the two failed smoke attempts above, and the retries the SDKs make on 503. A full research run needs about 13 scenarios × 2 approaches × 2–6 calls each, which is far more than 20. So the experiment cannot be completed on this tier in one day.

## Resume-path checks (2026-12-17 14:04 UTC)

`vercel-ai-sdk-2026-12-17T14-04-12-434Z.json` and `langgraph-2026-12-17T14-04-26.json`: S01 only, run on purpose
while the daily quota was exhausted, to check that both runners stop on `QUOTA_EXHAUSTED`, save nothing for the
interrupted scenario and print the resume instruction. Both did. 0/13 scenarios, so they are not results.
