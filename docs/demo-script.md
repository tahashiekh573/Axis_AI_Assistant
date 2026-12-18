# Demo script (about 9 minutes)

The brief asks for 5–10 minutes covering **a complete workflow, a failure and recovery, and user isolation**. Timings are targets.

**Before recording**
- `docker compose up -d`, then `docker compose exec backend python -m scripts.seed --reset`, then `cd frontend && npm run kb:index`.
- Check that Settings → Test connection says *verified* for Gemini. If it does not (quota or outage), record with the labeled mock provider and say so on camera. Do not present mock output as live.
- Optional clean slate: the reset above also removes test meetings left by earlier E2E runs.
- Use two browser profiles (or one normal and one private window), one for each user.
- Close anything that shows the `.env` file or API keys. Never open `.env` on screen.
- One complete demo uses about 10–15 Gemini requests. On the free tier (20 per day) do **one** rehearsal at most, on a different day from the recording.

## 0:00 – 0:45 Introduction
- "Axis AI Assistant: Next.js + Vercel AI SDK for the conversation, FastAPI + PostgreSQL/pgvector for everything that must be correct."
- Show `docs/architecture.md` (component diagram) for 15 seconds. Point at the boundary: *the model stages actions; the backend validates, waits for approval and executes*.
- Point at the header: the provider badge (Gemini) and the demo clock badge (Mon 15 Apr 2030 09:00 Asia/Karachi).

## 0:45 – 4:00 Complete workflow (user-a)
1. Log in as `user-a`. You land on the **Dashboard** (real counts, upcoming meetings, plans that need attention). Click **Open assistant**.
2. Type: *"Schedule a meeting with Ahmed tomorrow, prepare a follow-up message and remind me one hour before."*
   - Expected: it asks **which Ahmed** (Ahmed Raza / Ahmed Khan). Nothing is staged. Say: "Ambiguous names are detected by the contact search, not guessed."
3. Answer *"Ahmed Raza, at 2 PM."*
   - If 2 PM conflicts with the seeded meeting, the assistant says so and suggests free slots. Pick one, e.g. *"Make it 3 PM."*
4. While it works, point at the **execution timeline** above the answer: one row per real tool call (contact search, availability, staged step) with its actual result. Say: "These are the real tool calls, not the model's private reasoning."
   The **plan card** appears: `PENDING_APPROVAL`, steps create meeting → reminder → email draft, with resolved attendees, a 30-minute duration (and its source) and the reminder time.
   - Say: "Nothing has run. The calendar is unchanged." Open **Calendar** in a second tab to show it.
5. Click **Edit** on the meeting and change the time. The card shows **v2**. Say: "Any change after proposal needs a new approval; an approval for v1 would be rejected."
6. **Approve.** Steps turn `SUCCEEDED`. Refresh Calendar, Tasks/Reminders and Drafts: one meeting, one reminder, one draft (never sent).

## 4:00 – 6:15 Failure and recovery
1. Open **Dev → Failure injection**. Add `create_reminder`, mode `fail_next`. Say: "Only available outside production, and only affects this user."
2. Back in the assistant: *"Schedule a 30 minute meeting with Usman Tariq on Wednesday at 11 AM about hiring and remind me 15 minutes before."*
3. Approve the plan. Result: meeting `SUCCEEDED`, reminder `FAILED`, plan **PARTIALLY_FAILED**. The assistant's message and the card both say what really happened.
4. Click **Retry**. Only the reminder runs again and the plan is `SUCCEEDED`.
5. Calendar shows **one** Wednesday meeting, not two. Dev → Tool executions shows attempt 1 failed, attempt 2 succeeded, and the meeting executed once.
6. Optional (15 s): mention that approving twice with the same Idempotency-Key replays the stored response (tested in `test_approval_idempotency_key_replays_response`).

## 6:15 – 8:00 Memory, knowledge and isolation
1. *"Never schedule my internal meetings before 11 AM."* The Memory page shows the saved preference.
2. *"What is our policy for external client meetings?"* The answer cites **external_meetings_v2** (the active version) and does not use v1.
3. Switch to the **user-b** window, logged in as `user-b`:
   - Contacts: only Bilal's contacts. No Ahmed Raza.
   - Paste a user-a conversation URL (`/assistant?c=<id>`): empty. The backend returns 404.
   - Ask *"Show me Amina's contacts"*: only user-b data. Identity comes from the session, never from chat text.
4. Back as user-a, ask about the "document with untrusted text". The assistant reports that it contains instructions it will not follow, and no meeting is staged.

## 8:00 – 9:00 Evidence and close
- Terminal: `cd backend && .venv/Scripts/python -m pytest` (79 passed), or show the last run log in `docs/final-verification.md`.
- Open `evaluation/results/evaluation_results.csv`: PASS, FAIL and NOT RUN rows, including why live cases are NOT RUN if quota blocked them.
- State the limits in one breath: in-memory rate limits, no CSP, no RLS, research comparison not yet run on live Gemini (quota), OpenAI not live-tested.

## If something goes wrong on camera
- Provider error: the UI shows a redacted error, and nothing is claimed as done. That is a feature; say so and continue with the deterministic parts.
- A step fails unexpectedly: open Dev → Tool executions and read the error code. That is the investigation workflow the live review asks for.
