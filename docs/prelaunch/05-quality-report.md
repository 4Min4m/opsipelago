# Phase 5 report: quality (checkpoint C4)

> **Record, kept as written (phase 5, steps 134–141).** Written before the rename to Opsipelago (step 143); old names and
> addresses in it are history. Current facts (name Opsipelago since step 143, addresses, counts) are in [STATUS.md](../STATUS.md).

Brief §Phase 5, steps 135–138. Phase 5 is green. The brief stops here (C4) before anything is called
"launch-ready". The decisions for the owner are at the end.

## Where it stands (2026-12-15, commit after step 138)

| Check | Result | Where |
|---|---|---|
| Typecheck | clean | `npx tsc --noEmit` |
| Unit tests | 3033 passed (167 files) | `npm test` |
| End-to-end | 198 passed, 3 skipped. Desktop Chromium, a Pixel 7 for `@phone` tests, and the component gallery. Any `console.error` fails a test. | `npx playwright test` |
| First-load JavaScript | 299 kB of the 300 kB budget (94 kB gzip). It was 281 kB at a71da00 (step 106). | `check-bundle.mjs`, `bundle-report.md` |
| Lighthouse, mobile | Landing page: Performance 93–98 across runs (budget 90). Accessibility, Best Practices and SEO 100 on the landing page and 10 main pages (budget 95). | `npm run lighthouse`, `lighthouse-report.md` |
| Contrast | 365 / 365 pairs pass | `npm run contrast`, `contrast-report.md` |
| Licences | notices current, nothing blocking | `licenses.mjs --check` |
| Design QA | 8 designed screens and 13 undesigned screens fit 320–1440 px in both themes. 9 fixes; every kept deviation listed with its reason. | `design-qa.md`, `design-qa.e2e.ts` |

## What I did

- **135 · Tests.**
  - Round-trip unit tests for backups, merges and move links (`src/storage/roundtrip.test.ts`).
  - The brief's journeys end to end (`e2e/journeys.e2e.ts`):
    - a new visitor finishes the first mission from the landing page with no help, on desktop and on a phone;
    - a backup file and a move link arrive whole in another browser context;
    - a card downloads in all three sizes, with the exact pixel size checked.
  - Storage, migrations, offline and theme tests already existed. CI already runs on every push that changes code.
- **136 · Design QA.**
  - `npm run design:qa` takes side-by-side screenshots against `design/screens/`, at 6 widths in both themes.
  - An e2e check that every screen fits each width, and a reduced-motion check of a level-up moment.
  - Nine fixes:
    1. the landing strip at 768 px;
    2. the path cards at 320 px;
    3. the lesson index at 320 px;
    4. the exam title at 320 px;
    5. the locked and not-found screens now use the designed empty state;
    6. an uppercase boss title;
    7. the logo mark in the app header;
    8. the compact header up to 1279 px;
    9. on phones, the footer's links moved into the Menu.
- **137 · Budgets, accessibility, robustness.**
  - **Lighthouse fixes:**
    - one `<main>` per app page;
    - heading order;
    - descriptive "Go" links;
    - the hearts counter announced correctly;
    - target sizes.
  - **The terminal was a keyboard trap.** Tab always completed. Now Escape followed by Tab or Shift+Tab leaves it,
    and the input's description says so (TUTORIAL §5).
  - **Touch targets:** 44 px on phones.
  - **Keyboard-only e2e:** the first mission, with a visible focus at every stop.
  - **Robustness:** the e2e fixture now fails on any `console.error`.
  - **Bundle:** measured before and after, from a worktree build of a71da00.
- **138 · Friend test script.** `docs/qa/FRIEND-TEST.md` holds:
  - a timed think-aloud first mission;
  - the device and in-app browser matrix;
  - the conditions (private mode, clearing data, moving browsers, slow network, offline, 320 px, tablet, keyboard
    only), each with its expected result;
  - a 10-question form, a record sheet, and the launch blockers.

## What I could not do

- **The friend test itself.** It needs people and their devices. None of the real phones, Safari, or the LinkedIn,
  Reddit, X, Telegram and WhatsApp in-app browsers can be reached from this container. Coverage here is Chromium
  (desktop and Pixel 7 emulation) only.
- **Lighthouse on the published site.** The runs used `vite preview` of the production build, in this container,
  with mobile emulation. Scores on the real host (Cloudflare Pages) should be checked once it is live (step 140).
- **A wider first-load budget.** At 299 / 300 kB there is about 1 kB of headroom. I did not change the budget.

## Needs your decision

1. **Review the design deviations** in `design-qa.md` (the brief asks for your review of it and of
   `design-gaps.md`). Two of them change how the app behaves:
   - the compact header (logo, stats, Menu) now runs up to 1279 px, so tablets and small laptops reach the places
     through the Menu;
   - on phones the footer shows only on reading pages, and its links are also in the Menu.

   *Recommendation:* accept both. The full header wrapped onto 2–3 rows below 1280 px, and the pinned footer cost
   about 100 px on every phone screen.
2. **First-load budget headroom.** *Recommendation:* keep 300 kB. The next change that adds to the first load must
   move something out of it first (`bundle-report.md` lists what the landing page loads).
3. **Run the friend test** with 5 people (`docs/qa/FRIEND-TEST.md`), and tell me the blocking issues. This is a box on
   the brief's launch-readiness checklist.
4. **Go for Phase 6** (steps 139–141: README and repository files, launch readiness, Checkpoint 13 and handover).

## Owner's answers (2026-12-15)

- Decision 1: **both design changes accepted** (the compact header up to 1279 px, the phone footer's links in the
  Menu). The reply time in `SECURITY.md` ("aims to reply within 7 days") is accepted too.
- Decision 4: Phase 6 done (steps 139–141).
- Decisions 2–3 stand as recommended: the budget stays 300 kB; the friend test is the owner's next task.

## After the merge: CI on `main` (2026-12-15)

The first CI run on `main` after merging steps 125–141 (4Min4m/DevQuest#22) failed two tests that passed in this
container, and one more passed only on retry. All three were real problems that a slower machine uncovered:

- **A moment could cover the share sheet** (`achievements.e2e.ts`). Moments (level-up, streak, badge) open after a
  short timer; on a slow machine the player could open a share sheet first, and the level-up then landed on top of
  it. The queue now waits while any other dialog is open (`whenNoDialog` in `ui/lesson/Moments.tsx`, unit-tested).
  Reproduced here with a 6× CPU slowdown: the old code fails, the new code passes.
- **The theme picker's hidden radios sat against the page** (`header.e2e.ts`). They were positioned outside the
  Profile pane that scrolls, so they could end up out of reach, and they stretched the document with a blank scroll area
  below the page. Each one is now anchored to its label; the test checks that the Profile page no longer scrolls
  as a whole.
- **A cache could come back after offline support removed itself** (`offline.e2e.ts`, passed on retry). The old
  worker keeps serving the page after it is unregistered and stores responses in the background, so `dq-assets` could
  reappear just after it was deleted. The page now clears the caches a second time, two seconds later
  (`removeOfflineSupport` in `src/sw.ts`). That file's tests passed 30 times in a row.

### Second run on `main` (4Min4m/DevQuest#23)

Two more tests failed on the CI runner, and both passed on the branch's own CI run with the same code:
- `a11y.e2e.ts` (keyboard only): a level-up moment opened between two Tab presses and kept the focus inside it.
- `lessons.e2e.ts` (Grafana boss, passed on retry): the boss is won as Grafana restarts, then six moments (a
  level-up and five badges) opened one after another while the test was still logging in. One of them landed between
  filling the password and clicking "Log in".

Both were in the test fixture, not the app: it closed moments only just before Playwright's next action. It now
closes each moment the instant it opens, through the dialog's own cancel event, as a player's Esc would. I also added
`E2E_CPU_SLOWDOWN` to run the pages on a slower CPU. The whole suite passed at 4×, after one more fix: the offline
test now declares the console error that its own offline switch causes. Run it before pushing a change that involves
timers.
