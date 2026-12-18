# UI/UX improvement report (V4)

The goal: a professional, enterprise look (navy/slate/indigo/cyan, light and dark) with purposeful motion, without fake data, fake progress or decorative controls.
Every control listed here calls a real API or changes real UI state. Each one is covered by `frontend/e2e/ui.spec.ts` or `app.spec.ts`.

## Design system
- `frontend/src/app/globals.css`: oklch tokens. Light uses slate with an indigo primary; dark uses navy. Adds `success`, `warning` and `info` colours, a brand gradient and soft shadows, plus Tailwind v4 `@utility` classes `bg-brand`, `text-brand`, `shadow-soft` and `surface`.
- Theme switching fades colours (`html.theme-transition`) without animating layout.
- Motion (`frontend/src/components/app/motion.tsx`): framer-motion with `MotionConfig reducedMotion="user"`. Only transform and opacity are animated. There is a global `prefers-reduced-motion` CSS block, and a Playwright test checks that content is fully opaque under reduced motion.

## Screens
| Screen | Change | Real data source |
|---|---|---|
| Login | Split brand panel with a slow drifting gradient; password show/hide (`aria-pressed`); inline validation; animated error with `role="alert"`; loading state | `POST /api/auth/login` |
| App shell | Collapsible sidebar (remembered in localStorage), active-item indicator, mobile navigation sheet, provider status pill, demo-clock pill, theme toggle, user card | `/api/auth/me` |
| Dashboard (new) | Stat cards, upcoming meetings, AI configuration, "Needs your attention" (plans pending approval or failed), recent conversations | meetings, tasks, reminders, drafts, action plans, conversations, preferences, documents |
| Assistant | Conversation sidebar with New conversation; empty state with example requests (fill the input only); Markdown answers (safe renderer, no HTML injection) with Copy; execution timeline; status line from the real request state; "Send the last message again" after a provider error; animated card review | `/api/chat` stream, `/conversations` |
| Execution timeline (new) | One row per real tool call: preparing, running, completed or failed, with a summary taken from the actual tool output (matches, free slots, citations, staged step). No invented steps and no private model reasoning | AI SDK tool parts |
| Action plan card | Numbered action cards: status icon, "approval required" flag, dependencies ("after step N"), attempts, errors, per-step Retry, Edit (creates a new version that needs approval again), Approve and Reject | `/action-plans/*` |
| Contacts | Search, type filter, A–Z / Z–A sort, result count, responsive table | `/contacts` |
| Calendar | Upcoming/All toggle, icons, free-slot finder | `/meetings`, `/calendar/availability` |
| Tasks & Reminders | Search, status filter, due-date sort, counts | `/tasks`, `/reminders` |
| Drafts | Search, newest first, inline edit | `/drafts` |
| Conversations | Search, confirmation dialog for delete, responsive table | `/conversations` |
| Knowledge, Memory, Settings, Dev | Page icons, responsive tables; Memory delete now asks for confirmation; Dev stays visible only for the admin in non-production | existing APIs |

## Accessibility
- Every icon-only button has an accessible name (for example "Copy response", "Retry step 2", "Collapse sidebar").
- Loading skeletons use `role="status"`; errors use `role="alert"`; the chat log is `aria-live="polite"`.
- Focus-visible rings on custom controls. Login works with the keyboard alone (tested).
- No horizontal overflow at 390 px width (tested).

## What was deliberately not added
No charts, activity feeds, success-rate metrics or progress bars: there is no real data behind them, and V4 forbids fake analytics and fake progress.

## Evidence
`evaluation/screenshots/`: 25 screenshots (login; every page in light and dark; empty assistant; mobile calendar), produced by `npx playwright test e2e/ui.spec.ts`.
