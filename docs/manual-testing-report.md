# Manual testing report

## What was checked, and how
These checks were run by the AI coding assistant on 2026-12-17 against the local Docker stack, with synthetic data only.
They were driven by Playwright in a real Chrome browser, and the screenshots were reviewed. **No person has run the checklist below yet.** It is for the candidate to run before recording the demo.

| Area | Check | Result | Evidence |
|---|---|---|---|
| Login | Wrong password rejected with a generic error; show/hide password; validation; keyboard-only | PASS | `e2e/app.spec.ts`, `e2e/ui.spec.ts` |
| Every page | Renders real data in light and dark, with no console errors and no error panel | PASS | `ui.spec.ts`, `evaluation/screenshots/02…12-*` |
| Theme and sidebar | Toggle works and persists across reload | PASS | `ui.spec.ts` |
| Mobile (390×844) | Navigation sheet works; no horizontal overflow | PASS | `21-mobile-calendar.png` |
| Reduced motion | Content fully visible | PASS | `ui.spec.ts` |
| Assistant | Example requests fill the input; New conversation; conversation list | PASS | `20-assistant-empty.png` |
| Approval flow | Plan pending → Approve → meeting exists once; Edit → v2 → old approval refused (409) → Reject | PASS | `app.spec.ts` |
| Memory | Save → supersede → history → delete (with confirmation) | PASS | `app.spec.ts` |
| Isolation | User A sees none of user B's contacts, meetings or the ORCHID-472 private document | PASS | `app.spec.ts`, `ui.spec.ts`, `evaluation/logs/security-probes.json` |
| Live AI conversation | Multi-step request, follow-up correction, RAG answer, business card | **NOT RUN** | Gemini free-tier daily quota used up; see `docs/free-tier-runbook.md` |

## Checklist for the candidate (manual, with live Gemini after the quota resets)
1. Sign in as `user-a`. The dashboard shows the Engineering sync meeting.
2. Assistant: "Set up a 30 minute sync with Usman Tariq on Wednesday at 11 AM and remind me 15 minutes before". Expect the timeline to show contact search, staged meeting and reminder, then a plan card waiting for approval. Approve it, then check the Calendar and Tasks pages.
3. Follow up: "Make it 45 minutes instead". Expect a new plan version that needs approval again.
4. Ask a policy question. Expect an answer with a `[Doc §]` citation.
5. Upload `AI_Engineering_Assessment/sample_data/business_card.png`, review the fields and attach the card. Ask to save the contact.
6. Dev page: inject a failure for `create_reminder`, run a two-step request, and check for PARTIALLY_FAILED. Then use Retry on that step.
7. Sign in as `user-b` and check that none of user A's data is visible.
Record PASS or FAIL for each step here, with the date.
