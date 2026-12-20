# Phase 0 — Discovery (read-only)

> **Record, kept as written (2026-12-14, before step 106).** Written before the rename to Opsipelago (step 143); old names and
> addresses in it are history. Current facts (name Opsipelago since step 143, addresses, counts) are in [STATUS.md](../STATUS.md).

Written 2026-12-14 at commit `a71da00` (after step 104), for the pre-launch brief in
[`BRIEF.md`](BRIEF.md). Every number here was read from the code, the build or `docs/CATALOG.md`
(generated). The plan built on this is [`PLAN.md`](PLAN.md).

## 1. Framework, build and routing

- **Vite 6 + React 18 + TypeScript (strict)**. Entry `index.html` → `src/main.tsx` → `src/ui/App.tsx`.
  `vite.config.ts` fills `%APP_NAME%`/`%APP_TAGLINE%` in `index.html` from `src/brand.ts` and provides the
  compile-time content index `virtual:lesson-index`.
- **Routing: a hash router** (`src/ui/router.ts`, ~40 lines). Routes: `#/` (skill tree), `#/start`,
  `#/profile`, `#/about`, `#/author`, `#/sandbox[/preset]`, `#/interview`, `#/projects[/id]`, `#/exams[/id]`,
  `#/exam-sim/<id>`, `#/review/<missionId>`, `#/lesson/<lessonId>/<n>` (n is 1-based).
  **Impact:** the brief's stable human-readable URLs, prerendered pages, canonical URLs, sitemap and per-page OG
  tags all need **path routing** (`/lessons/linux-basics/2`) with an SPA fallback on the host. Old `#/…` links
  (already shared, bookmarked, and in GoatCounter paths) must keep working: a tiny redirect from `#/x` to `/x` on
  load. This is the biggest architectural change in the brief.
- **Code splitting:** the shell loads `core` only; simulator packs (`git`, `docker`, `kube`, `cloud`, `ops`,
  `ml`, `platform`, `storage`) and each web-UI renderer are lazy chunks; one lesson's YAML is loaded on demand.

## 2. Deploy

- **Netlify only** (`netlify.toml`): `npm run fetch:python && npm run build`, publish `dist/`, Node 22.
  `ignore` skips builds when only docs/tests/CI changed. Headers: `/assets/*` immutable 1 year, `/pyodide/*` 1 week,
  `X-Content-Type-Options`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`.
  **No CSP, no `Permissions-Policy`, no `no-cache` for HTML, no `_redirects`** (none needed with hash routing).
- **No Cloudflare Pages config**, no release workflow, no mirror, no monitoring workflow.
- `public/` does not exist in git: `npm run fetch:python` creates `public/pyodide/` (~30 MB, git-ignored).
  Cloudflare Pages has a **25 MiB per-file limit** and 20 000 files per deploy: check the largest Pyodide
  file before moving hosts (risk R3 in the plan).

## 3. Content

- `src/content/<roadmap>/*.yaml` (folders `devops`, `sre`, `platform`, `cloud`, `ml-engineer`), plus
  `capstones/`, `exams/` (exam simulators), `guide/start.yaml`; practice exams are defined in
  `src/game/exams.ts` and draw tasks from lessons. Markdown pages: `src/content/about.md`, `author.md`.
  Format: CLAUDE.md "Content format"; schema `src/content/schema.ts`.
- **Counts (from `docs/CATALOG.md`, generated):** 5 roadmaps on one library of **94 lessons** (DevOps 70, SRE 29,
  Platform 37, Cloud 26, ML 14); 234 guided + 45 free missions, **74 boss fights**, **100 knowledge checks**;
  5 capstones (28 stages); 6 practice exams; 3 exam simulators (49 tasks); 236 terminal commands.
  The landing page's numbers row must be computed from the same source at build time (the catalog code in
  `scripts/lib/catalog.ts` already computes them).

## 4. Progress storage

| Key / store | What | Owner |
|---|---|---|
| `localStorage['devops-quest-progress']` | Zustand `persist`, `version: 4`, `{ state: { active, shared, backup } }`. `shared` = the one progress profile (XP, missions `{bestXp, completions, firstCompletedAt, noHints, onPar, assisted?}`, streak, badges, exams, capstones, interviews, struggles…); `backup` = `{exportedAt, remindedAt, lastExport, importHintDismissed}` | `src/game/store.ts`, `saves.ts`, `progress.ts`, `backup.ts` |
| `localStorage['devquest-no-count']` | `'1'` = analytics opt-out | `src/counter.ts` |
| `localStorage['devquest.guide.path.<roadmap>']` | chosen "Start here" path | `src/ui/guide/StartHere.tsx` |
| IndexedDB (capstone saves) | a capstone's whole machine (`sim/snapshot.ts`) | `src/game/capstoneStore.ts` |

- **Versions:** v1/v2 (single profile) and v3 (per-roadmap profiles, merged by `merge.ts`) are read by
  `readSave`; tests exist (`progress.test.ts`, `backup.test.ts`, merge tests).
- **Export/import exists** (Profile page): JSON `{ app: 'devops-quest', version: 4, active, shared }`;
  **no checksum, no export date in the file, no import summary/confirm, no merge option** (import replaces).
- **Memory fallback exists:** when `localStorage` throws, a `Map` is used and `persistent: false` shows a warning
  banner (`BackupBanner.tsx`).
- **Backup reminder exists:** every 10 completed missions (`BACKUP_EVERY = 10`), plus an "import?" hint on a
  fresh browser. There is **no first-visit notice** yet.
- ⚠ **Data-loss risk found:** `merge` in `store.ts` turns a save it cannot read into a fresh start, and the next
  write overwrites the unreadable save. The new storage layer must keep the raw value (e.g. under
  `…-corrupt-<date>`) and tell the user before anything is overwritten.
- There is **no theme setting** (the app is dark-only) and no notes or display-name storage yet.

## 5. Analytics (GoatCounter)

- `src/counter.ts`: production only, honours Do Not Track **and** Global Privacy Control, opt-out on the About page.
  Loads `https://gc.zgo.at/count.js` with `data-goatcounter=https://devquest.goatcounter.com/count`
  (both in `src/brand.ts`). Page views = the hash route reduced to `/lesson/<id>`, `/exams/<id>`, etc.
- **Events today: two** — `first-mission` and `mission-completed` (`src/ui/lesson/LessonView.tsx`), sent as
  `count({ path, title, event: true })`.
- The brief's 17 events and campaign tagging are new work. GoatCounter's own docs must be checked (as the brief
  asks) for event syntax, campaign parameters (`utm_*`/`ref`) and whether it sets cookies; that page could not be
  fetched from this environment (network allow-list) — do it in the implementation session.
- ⚠ **Licence note:** GoatCounter (incl. `count.js`) is EUPL-1.2. Loading it from `gc.zgo.at` (as now) is fine;
  **do not self-host/bundle `count.js`** without the owner's decision (alternative: our own ~20-line sender to the
  documented `/count` endpoint, which removes the third-party script entirely — recommended, decision D5).

## 6. Service worker / offline

- **None.** No service worker, no manifest, no offline mode. The app works offline only while the tab stays open
  (everything is client-side). Phase 2.4 is therefore "add one, carefully" (or not at all): see decision D6.

## 7. Bundle (production build at `a71da00`, gzip)

- **First load: 281 kB of a 300 kB budget** (`scripts/check-bundle.mjs`, in CI).
- Largest lazy chunks: `kube` 267 kB, `cloud` 200 kB, `initialState` 123 kB, `ops` 92 kB, `TerminalPane` 92 kB
  (xterm), `docker` 36 kB, `git` 34 kB, `platform` 34 kB, `ml` 25 kB, `storage` 24 kB; web-UI renderers 10–66 kB each.
- CSS: one global `src/ui/styles.css` (4000 lines, 87 kB raw, 14 kB gzip) + 4 per-app CSS files (Headlamp, Vault,
  Forge, Grafana Alerting). Grafana, AWS Console and Argo CD styles live inside `styles.css` (lines ~2700–4000).
- Runtime dependencies: `react`, `react-dom`, `zustand`, `@xterm/xterm` + `addon-fit`, `marked`, `yaml`,
  `pyodide` (loaded from `public/pyodide`, never from a CDN). All MIT/BSD/MPL-2.0 (Pyodide) — to be listed with
  exact licences in `THIRD_PARTY_NOTICES.md` (Phase 1.1).
- The 300 kB budget leaves ~19 kB for the redesign shell, fonts are separate files (not JS). The landing page must
  not pull the simulator core eagerly: its mini-sandbox should load `core` lazily after first paint.

## 8. Tests and CI

- **Vitest: 2229 passing** (16 skipped: Pyodide notebooks when `public/pyodide` is missing). Every simulator,
  every lesson's reference solution, capstones, exam simulators, catalog freshness, learn outputs.
- **Playwright: 32 tests** (desktop Chromium + Pixel 7 for `@phone` tests) against the production build:
  every web UI, a first mission, the boss of every web-UI lesson. The fixture fails any test whose page requests
  another host (keep this — it enforces the privacy rule).
- `.github/workflows/ci.yml`: typecheck, unit tests, build, bundle budget; a second job runs e2e. Skips doc-only
  changes. No scheduled jobs, no release job.

## 9. Hard-coded names, URLs and links

All in **`src/brand.ts`** already: `APP_NAME`, `APP_TAGLINE`, `REPO_URL` (+ `REPO_PUBLIC = false`), `REPORT_EMAIL`,
`AUTHOR` (name + LinkedIn), `EXAM_DISCLAIMER`, `COUNTER_URL`, `COUNTER_SCRIPT`. `index.html` title/description come
from it. **No `netlify.app` and no `devquest.app` anywhere** in `src/`, `index.html` or the design package.
Missing for the brief: `SITE_URL` (from env), author website, GitHub profile link, "Suggest a lesson" link.
Recommendation: rename `src/brand.ts` → `src/config/site.ts` (re-export from the old path so nothing breaks).
Lesson "Further reading" links (`reading[]`) point at official documentation — that is fine (links, not copies).
The `theme-color` meta is the old GitHub-like `#0d1117`; the favicon is an inline ⚙️ emoji SVG.

## 10. Third-party assets

- **Fonts:** none loaded (system font stack). The design needs Archivo + Red Hat Mono (SIL OFL), self-hosted.
- **Icons:** Unicode emoji only (⚙ 📈 🛤️ ☁️ 🧠 🔥 🔦 🔔 …) in roadmaps, branches, bookmarks and badges; no icon
  font, no SVG icon set. Emoji render with the OS font (no third-party asset), but some (e.g. 🔥 next to
  "Prometheus") read like vendor logos — replace with the design's own marks during the redesign.
- **Images / sounds:** none in the app. The `design/` package (added in this step) is self-contained HTML/SVG; its
  screens and `og-template.html` load Google Fonts — reference files only, never served by the app.
- **Copied snippets:** none known. The simulators reproduce *tool output formats and error texts* on purpose
  (fidelity rule); those are short functional strings, but the similarity check (Phase 1.3) should cover lesson
  prose and the Learn sections, not simulator output.

## 11. Legal / honesty findings (input for Phase 1)

| Finding | Where | Action |
|---|---|---|
| Code licence is **MIT** (`LICENSE`); content CC BY-NC-SA 4.0 (`LICENSE-CONTENT.md`); `package.json` has **no `license` field** | root | Phase 1.7 switch to FSL-1.1-MIT after tagging `last-mit-release` |
| Free: nothing in the app or the repository asks for money | root | keep it so (a test, step 114) |
| Simulated **AWS Console** uses AWS's own colours (`#232f3e` squid ink, `#ff9900`), AWS-like layout and service names | `styles.css` ~3581–3790, `src/ui/browser/apps/aws/` | Phase 1.2: restyle with tokens, original look, report for review |
| Simulated **Grafana** uses Grafana's dark palette (`#111217`, `#181b1f`) and Grafana-like layout/nav | `styles.css` ~2702–3580, `apps/grafana/` | same |
| **Argo CD** tiles/tree, **Prometheus** UI, **Headlamp**, **Vault** UIs follow their products' layouts and names | `apps/*` | same; Forge already has a neutral look (step 99) |
| Bookmarks and page titles say "Prometheus", "Grafana", "AWS Console", "Argo CD"… with no "(simulated X)" title, no SIMULATED badge, no "Not affiliated with …" footer | `Browser.tsx`, renderers | Phase 1.2 |
| The whole current UI uses GitHub's Primer dark palette (`#010409`, `#0d1117`, `#58a6ff`…) | `styles.css` `:root` | replaced by the Expedition tokens (Phase 3) |
| Exam texts already say "unofficial practice … modelled on"; still found: badge **"Certified (sort of)"** (`src/game/badges.ts`), exam-sim intros name "Certified Kubernetes Administrator" etc. (nominative, acceptable with the notice), `ExamList.tsx` "like the real exam" phrasing | content + UI | Phase 1.4: rename badge, add the brief's exact notice at every exam start |
| "Report a problem" email includes **the learner's last commands** | `src/game/report.ts` | brief 4.15 wants ID, step, version and no personal data: keep commands out of the GitHub issue by default (opt-in checkbox), decision D7 |
| `REPO_PUBLIC = false`: About hides source/licence links and reports go by email | `brand.ts` | a public launch with GitHub issues needs the repository public (owner's decision D1) |

## 12. Current UI → design screens

| Design screen | Current UI | Gap / refactor size |
|---|---|---|
| 01 Landing | none (the app opens on the skill tree `#/`) | **New** route `/` (tree moves to `/map`); live mini-sandbox on the real `core` engine with an isolated `SimState` and a small kube seed — L |
| 02 Archipelago map | `src/ui/tree/` skill tree: tracks → branches → lessons, roadmap selector in the header | **Rewrite** as islands (one per roadmap) + Base Camp; island list < 768; SVG map ≥ 768 with keyboard waypoints, popover, side panel — L. Needs decision D2 (what Base Camp is) |
| 03 Mission | `src/ui/lesson/LessonView.tsx`: 3-column workspace (lesson list 220 / mission 320–420 / terminal), tabs on small screens, 🌐 Browser + views above the terminal | **Restyle + re-layout**: Lesson / Terminal / Console; tabs < 1024, drawer 1024–1279, docked ≥ 1280; objectives list from checks; hint/success/error/stuck states (walkthrough exists) — L |
| 04 Boss fight | boss = a mission with `type: boss` in the same view; hearts exist (3 per lesson) | **New** intro / HUD / win / lose around the existing session — M |
| 05 Exam simulator | `src/ui/exam/ExamSimView.tsx` (+ practice exams `ExamView.tsx`) with timer and task list | **Restyle** + start notice, flag-for-review, results — M |
| 06 Achievement cards + share sheet | badges exist (`src/game/badges.ts`), no cards, no sharing | **New**: tiers, SVG→PNG canvas renderer, 3 sizes, share sheet, static achievement pages — L |
| 07 Moments | XP/level shown in the header; no moments | **New**: level-up, streak, badge modals, reduced motion — M |
| 08 Progress safety | Profile export/import + `BackupBanner` | **Extend**: first-visit notice, checksum, summary + merge/replace, transfer link — M |
| 09 Account invite | — | **Do not build** (fixed decision) |
| 10 States | `loading-screen` text in `App.tsx`; no error boundary, no 404 (unknown routes fall back to the tree) | **New**: error boundary with "Report this", offline, empty, 404 — S–M |
| 11 Handoff overview | — | reference for `/dev/components` |
| Not designed | Profile, Start here, Sandbox, Interview, Projects, Practice exams, quizzes, Learn sections, notebooks, About/Author, 7 web UIs | restyle with tokens; record each in `design-gaps.md` |

**Biggest refactors, in order:** (1) path routing + prerendering, (2) `styles.css` → tokens and component CSS
(4000 lines, every screen), (3) the archipelago map, (4) the mission layout, (5) restyling 7 web UIs into an
original "simulated console" language, (6) achievement cards.

## 13. Not reachable from this environment

The documentation repositories for the similarity check (`kubernetes/website`, `docker/docs`,
`prometheus/docs`, `argoproj/argo-cd`, `ansible/ansible-documentation`, Terraform/Helm docs) are on GitHub
and should be reachable with `git clone --depth 1` (github.com is allow-listed); GoatCounter's documentation
site and Google Fonts are not. Fonts can be fetched from the font projects' GitHub releases
(Archivo: Omnibus-Type/Archivo; Red Hat Mono: RedHatOfficial/RedHatFont) — verify licence files when doing it.
