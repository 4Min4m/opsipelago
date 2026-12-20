# Design QA (step 136)

The app compared with the "Expedition" design (`design/screens/`) at the design's six widths (320, 375, 768, 1024,
1280, 1440 px), in dark and light, with reduced motion.

## How it is checked

- **`npm run design:qa`** (`scripts/design-qa.ts`, list in `scripts/lib/designQa.ts`) screenshots every designed
  screen of the app next to the matching frame of its design file, for all 6 widths × 2 themes. Run it against a
  production build served by `npx vite preview --port 4173`. Open `.cache/design-qa/index.html` (not committed) to
  compare them side by side. The design files' Google Fonts request is answered with our self-hosted fonts, so
  both sides use the same type. Pass screen ids (`npm run design:qa -- map boss`) to redo only those screens.
- **`e2e/design-qa.e2e.ts`** runs on every e2e run. It covers the 8 designed screens and 13 screens the design
  leaves open, at every width in both themes. The page must never scroll sideways, and no heading, paragraph, list
  item, link, button, label, input or tab may stick out past the screen edge. That includes text wider than its
  own box, such as a long word in a display font. Content inside a box that scrolls on purpose, such as a terminal
  or a table, is allowed. The same file checks a real level-up moment with reduced motion: no animation or
  transition longer than 200 ms, nothing that repeats, and Escape closes it.
- Colour pairs are checked separately by `npm run contrast` (`contrast-report.md`).

| App screen | Path | Design file |
|---|---|---|
| Landing | `/` | 01-landing |
| Archipelago map | `/map` | 02-archipelago-map |
| Mission | `/lessons/linux-basics/1` | 03-mission |
| Boss intro | `/bosses/crashloop` (prerequisites marked done) | 04-boss-fight |
| Exam simulator notice | `/exam-sims/cka-sim` | 05-exam-simulator |
| Public achievement page | `/achievements/first-mission` | 06-achievement-cards-and-share-sheet |
| Profile, new visitor | `/profile` | 08-progress-safety |
| 404 | `/no-such-page` | 10-states-empty-loading-offline-error-404 |

Screens the design covers but this pass does not screenshot have their own e2e tests:
- **Moments (07):** `moments.e2e.ts` and the reduced-motion test above.
- **Boss HUD, win and lose (04):** `boss.e2e.ts`.
- **Exam in progress and results (05):** `examsim.e2e.ts`.
- **Share sheet and cards (06):** `components.e2e.ts` and `journeys.e2e.ts`. The card sizes are checked pixel for
  pixel.
- **Backup panel and move link (08):** `backup.e2e.ts`.
- **Loading, offline and error states (10):** `states.e2e.ts`.

## Fixed in this step

| # | Where | What was wrong | Fix |
|---|---|---|---|
| 1 | Landing, honesty strip, 768 px | The one-line strip squeezed its text into a 72 px column, and the page scrolled sideways (840 px). The design file has the same rule from 768 px. | The strip goes on one line from 1024 px. |
| 2 | `/paths/<roadmap>`, 320–375 px | Two path cards side by side could not fit "administrator", and the page scrolled sideways. | Columns `minmax(0, 1fr)`. One column below 375 px. |
| 3 | `/lessons`, 320 px; Start here reading cards | The 300 px grid minimum is wider than a 320 px screen. | `minmax(min(300px, 100%), 1fr)`. The same for the 220 px path grid. |
| 4 | Practice exam notice (`/exams/<id>`), 320 px | "ADMINISTRATOR" at title-l was wider than the screen. | One type step down (title-m) below 375 px. |
| 5 | Locked lesson, lesson / exam / project not found | Plain pre-design screens with an emoji, a small button and the old words "Back to the skill tree". | The design's empty state (dashed island, title, one button). The words are now "Back to the map". |
| 6 | Boss intro title | Mixed case, where the design uses the uppercase display style. | Uppercase. The accessible name is unchanged. |
| 7 | App header logo | "⚙ DevQuest" text (the old name), where every design screen has the logo mark and the wordmark. | Logo mark plus the uppercase wordmark (`src/ui/LogoMark.tsx`, now shared with the landing). Below 420 px only the mark shows, and screen readers still get the name. |
| 8 | App header, 768–1279 px | The full header (roadmap, places, XP bar, theme) needs about 1200 px. It wrapped onto two or three rows. | The compact header (logo, stats, Menu) is used up to 1279 px. The design shows no places row at 768 or 1024 px. |
| 9 | Footer on phones | Under app pages the footer is pinned below the page's own scroll area, which took about 100 px of a 760 px screen. | Below 768 px it is shown only on reading pages (content pages, `/lessons`). Elsewhere the Menu holds the same links under "About this site". |

## Deviations kept, and why

| Screen | Difference from the design | Why |
|---|---|---|
| All | Numbers (missions, bosses, lessons, checks), lesson names, island progress and player stats differ. | The app shows real catalogue numbers (`landing/facts.ts`) and the visitor's real progress. The design's numbers are placeholders ("never invent numbers"). |
| Landing | The mini-sandbox console starts as "not started" with empty slots, not "2/2 ready". | The sandbox engine loads on first intent to keep the first load under budget (step 123). Nothing runs until the visitor types or taps. |
| Landing | A few words differ ("Pick a path" for "Pick an island", "3 A.M. Page" for "The 3 a.m. Pager", career paths for islands in the numbers row). | The landing copy names what exists: the boss card is a real SRE boss, and the step texts describe the real first lessons (step 123). |
| Map | The side panel holds the daily mission, recall challenges and Interview Mode. The design has "Summits in sight". | These are existing app features. "Summits in sight" (named bosses with no progress behind them) would need content the design invented. |
| Map | No lesson popover is open in the screenshots. | The popover opens on a waypoint (`map.e2e.ts`). The design frame shows it open. |
| Mission | Theory comes first and is open on a lesson's first mission. The design leads with the mission title and objectives. | Learn-first is the course's teaching order (steps 35–40). The objectives follow the theory, and on later missions the theory starts closed. Reordering is a content decision, not a design fix. |
| Mission | No console column for missions without a console (Linux basics). The design's example is a Kubernetes mission. | Consoles appear only where the mission's simulator has one (`TerminalPane` `consoleTarget`), as the Lesson | Terminal | Console layout of step 125 does for Kubernetes, cloud and web-UI missions. |
| Mission | The top bar is a breadcrumb with a mission count, not the design's progress dots. | Missions per lesson vary from 1 to 7. The count says the same thing. |
| Boss | The art is the flag placeholder, coloured by the boss's island (DevOps orange here, SRE pink in the design). | Final boss artwork is listed as not designed (design README). The island colour is the rule. |
| Exam simulator | The notice names the exam it is modelled on and the trademark owner, and the intro is longer. | The legal review (`01-legal-report.md`) requires the trademark line. The intro comes from content. |
| Achievement page | The design file shows the share sheet and the cards, not the public achievement page. | `/achievements/<id>` came after the design (step 133a) and reuses its parts. The cards themselves are checked in `components.e2e.ts` and `journeys.e2e.ts`. |
| Profile | A new visitor sees the empty state ("Nothing logged yet") first, then the stats, and the backup panel further down the page; the design file shows the backup panel on its own. | Design 10's empty state is for a profile with no progress; the Profile also holds stats, badges and settings, so Backup & restore is one section of it (step 129a). |
| 09 Optional account invite | Not built. | Fixed decision: no accounts. |
| Light theme | Same structure as dark. Colours come from the tokens. | `tokens.css` is the design's file unchanged (`design.test.ts`). The pairs pass `npm run contrast`. |

Values the design does not give (spacing inside undesigned screens, the Menu sheet) stay listed in
`design-gaps.md`.
