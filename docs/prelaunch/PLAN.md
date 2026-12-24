# Pre-launch plan (steps 106–141)

The brief is [`BRIEF.md`](BRIEF.md) (kept verbatim); the facts behind this plan are in
[`00-discovery.md`](00-discovery.md). The design package is in [`/design`](../../design/README.md).
Written at step 105 (2026-12-14). **Keep this file current:** tick a step when it is committed, add tasks you
discover under the phase they belong to, and never delete a line (strike it through and say why).

**Owner's amendments to the brief (2026-12-14):** chat summaries in English are fine (no Persian needed);
this plan replaces the "stop after the plan" of C1 — starting the next session with
`docs/NEXT_SESSION_PROMPT.md` is the "go". Checkpoints **C2, C3, C4** and the "any time" stops of §1.3 of the brief
still apply. The repository's working rules (CLAUDE.md) still apply: one numbered step at a time, tests +
typecheck after each, commit + push, no pull requests, summarize and wait for "start step N".

Sizes: **S** ≤ half a session, **M** about one session, **L** more than one session (split it when you start it).

## Open decisions (owner) — answer before the step that needs them

| # | Decision | Recommendation | Needed by |
|---|---|---|---|
| D1 | Make the GitHub repository public at launch? (FSL is "source-available": the code is meant to be readable; "Report a mistake" opens GitHub issues) | Yes, at launch (step 139); until then reports keep the mail fallback | 129 |
| D2 | What is **Base Camp**? The design has Base Camp (shared lessons) + one island per career path | Base Camp = the lessons every roadmap borrows (theory, Linux basics, Git, Docker basics, networking); islands = the 5 roadmaps; a lesson on Base Camp is not repeated on the islands | 123 |
| D3 | Final product name and host (`devquest.pages.dev` / `devopsquest.pages.dev` are taken) | Keep everything behind `SITE_URL`/`APP_NAME` config; pick before step 139 | 139 |
| D4 | Move from hash URLs (`#/lesson/x/2`) to path URLs (`/lessons/x/2`)? Needed for prerendering, canonical URLs, sitemap, per-page OG | Yes; old `#/` links redirect on load | 121 |
| D5 | GoatCounter: keep loading `count.js` from `gc.zgo.at`, or send hits with our own ~20-line `fetch`/`sendBeacon` to the documented `/count` endpoint (no third-party script, no EUPL code) | Own sender (after checking GoatCounter's API docs) | 134 |
| D6 | Add a service worker for offline use? (none exists; the brief tests "offline mode") | Yes, small and hand-written: versioned caches, network-first HTML, "New version available" prompt, a kill switch (`/sw-off`) and self-unregister if the origin changes | 113 |
| D7 | "Report a mistake": include the learner's last commands? (today's email does) | Not by default; an opt-in checkbox "include my last commands" | 129 |
| D8 | Exam titles name certifications ("CKA simulator"). The design says "Exam simulator · Cluster Admin" | Follow the design: neutral titles ("Cluster Admin practice"); the start notice names what it is modelled on with the trademark line | 110 |
| D9 | Mirror for backups: Codeberg or GitLab | Codeberg | 115 |
| D10 | Light theme for the simulated web consoles | Yes (tokens give it for free), terminal stays dark | 127 |

## Phase 1 — Legal and content audit

- [x] **106 · Config module + site URL** (S). *Done: `src/config/site.ts`; the default address lives in the committed `.env` (`VITE_SITE_URL`), since `src/` may not name a host; author website left empty (none known).* `src/config/site.ts` (name, tagline, `SITE_URL` from
  `import.meta.env.VITE_SITE_URL` with a default, author name/LinkedIn/website/GitHub, repo, report email,
  counter); `src/brand.ts` re-exports it. Nothing else hard-codes a URL. Test: a grep test that fails on
  `netlify.app`, `devquest.app` or `{SITE_HOST}` in `src/`.
- [x] **107 · Third-party inventory** (M). *Done: `npm run licenses` (bundle via Vite's module graph, wheels via METADATA), `--check` in CI; upstream texts for Pyodide/CPython/Emscripten/OpenBLAS in `scripts/licenses/`; nothing copyleft shipped; 2 findings in the report (GoatCounter = D5; Bitnami chart text: keep with attribution?).* `THIRD_PARTY_NOTICES.md` from `npm ls --prod` + licence files (react,
  react-dom, scheduler, zustand, @xterm/*, marked, yaml, pyodide + the Pyodide packages in
  `scripts/pyodide-packages.json`), fonts (added in 118), emoji usage. Flag copyleft/unknown/vendor-derived;
  a script `scripts/licenses.mjs` so it can be re-run. Report → `docs/prelaunch/01-legal-report.md`.
- [x] **108 · Trademark and trade-dress scan** (M). *Done: `src/config/consoles.ts` + `SimulatedLabel.tsx` label all 7 web apps and 4 views; logo-like emoji, the `aws` wordmark and Argo CD's slogan replaced; consoles' look reported as F108-1…6 for step 127; terminal badge moves to 125.* List every vendor name, colour and layout taken from a
  product (discovery §11: AWS Console colours, Grafana palette, Argo CD/Prometheus/Headlamp/Vault layouts,
  emoji that read as logos). Add to **every** console now (before the restyle): the SIMULATED badge, the title
  "<Name> Console (simulated <thing>)" and the footer "Simulation for learning. Not affiliated with <owner>."
  (owner names in config). Report items for review. Depends: 106.
- [x] **109 · Similarity check** (L). *Split at start into 109a (script, report, CI) and 109b (rewrites). 109a done: `npm run similarity` over 11 docs repositories (5.4 M words), positive control caught, weekly non-blocking workflow; **0 flagged** (longest shared run 8 words), so ~~109b rewrites~~ was not needed and no CC BY attribution is required.* `scripts/similarity-check.mjs`: shallow-clone the docs repos to a cache
  dir (not committed), normalize (lowercase, strip Markdown/code/YAML/flags), word 8-gram shingles, flag ≥ 12
  consecutive shared words or > 15 % shingle overlap with one page; ignore technical tokens. Report →
  `docs/prelaunch/similarity-report.md`. Non-blocking CI job (`workflow_dispatch` + weekly). Rewrite flagged
  prose (lesson text only; ask first if a rewrite is substantial — brief §1.3 stop). CC BY material stays only
  with attribution on the Sources page.
- [x] **110 · Exam content** (S). *Done: `EXAM_NOTICE` + `examTrademark` in `src/config/site.ts`, `ExamNotice` on both start screens, badge "Exam-ready (practice)" (id kept, so saves still hold it), `src/game/examWording.test.ts`; titles were already neutral, one guide line renamed.* Wording sweep (`official`, `real exam`, `certified`, `guaranteed`; badge
  "Certified (sort of)" → e.g. "Exam-ready (practice)"), the brief's exact notice at the start of every practice
  exam and simulator, neutral titles (D8). Tests: a content test that fails on the banned phrases in exam text.
- [x] **111 · Technical accuracy** (M). *Done: `npm run accuracy` → `accuracy-report.md` (ShellCheck, cheatsheets, versions table), `scripts/lib/cheatsheet.test.ts` + reviewed `scripts/cheatsheet-allow.json`, doubts A–F in `accuracy-review.md`, nothing fixed silently.* YAML validation (already strict via schema), shellcheck on solution
  lines/learn commands where it can run (as a report: the shell is a bash subset), a test that every learn/
  cheatsheet command is accepted by the simulator (mostly exists: `learn.test.ts`), a "Versions this content
  follows" table (tool versions the simulators model: kubectl, Terraform aws provider 5.72.1, Grafana 11, Loki 3,
  Vault 1.18, …, read from the code). `docs/prelaunch/accuracy-review.md` lists doubts; never fix silently.
- [x] **111b · Accuracy fixes accepted at C2** (S). *Done: `--version` of aws, jq, bash, psql, promtool, amtool,
  logcli, kafka-topics.sh and `helm version --short` print what the real tools print; `umask` builtin (the mask
  reaches new files, directories, `cp` and `chmod +x`); `pkill` (-f, -x, -e, -u, -SIGNAL); `ansible-galaxy` says
  "not simulated"; the iostat and ansible-galaxy cheatsheet lines say they are not simulated.*
- [x] **112 · Legal pages** (M). *Done: `src/content/pages/` (about with the brief's text, trademark list and the author section; privacy; terms; sources with the generated versions table; license), route `#/<page>` (`#/author` → About), footer links, `src/ui/pages/` (placeholders filled from `config/site.ts`, `config/storage.ts`, `counter.ts` `EVENTS`), `third-party-notices.txt` shipped with the build, tests `src/ui/pages/pages.test.ts` + `e2e/pages.e2e.ts`. **Keep the pages true:** 113 updates `license.md` (FSL); 115 sets `HOSTING_PROVIDER`; 118 rewrites the Privacy page's "Fonts" paragraph (self-hosted fonts); 134 rewrites the counter section (own sender, no script from GoatCounter's host, the 17 events from `EVENTS`).* About & disclaimers (the brief's base text + trademark list), Privacy (only what
  is true: no accounts, local storage keys of discovery §4, GoatCounter per its own docs, the event list of
  step 134, self-hosted fonts, how to clear data, contact), Terms, Sources, License page. Markdown in
  `src/content/pages/`, linked from the footer; the current About/Author pages fold into them.
- [x] **113 · License switch** (S). *Done: tag `last-mit-release` on 2fca69b (created; the session's git proxy refused to push a tag, so **the owner pushes it**: `git push origin last-mit-release`); `LICENSE` = the FSL project's `FSL-1.1-MIT.template.md` (commit 85f3fc7) with year and licensor filled in, nothing else changed; `LICENSE-CONTENT.md`: content = `src/content/` only (design files and docs go with the code); package.json, README, footer, License page; `src/license.test.ts`.* Also `src/content/pages/license.md`. `git tag last-mit-release` on the commit before the switch and push the tag;
  `LICENSE` = official FSL-1.1-MIT text (fetch it from the FSL project, do not retype), licensor Amin Amini, 2026;
  `LICENSE-CONTENT` (CC BY-NC-SA 4.0, folders: `src/content/`, `design/` artwork?, docs prose — confirm with owner);
  `package.json` `"license": "SEE LICENSE IN LICENSE"`; README + footer say "source-available"; README note
  "Versions up to `last-mit-release` were published under MIT." Grep: no "open source" claims.
- [x] **114 · Free check** (S). Nothing asked for money (discovery §11); add a test that keeps it so.
  Done: `src/free.test.ts` scans everything that ships or shows on the repository for payment
  buttons, payment links and ad code, and fails on a `FUNDING.yml` or a package.json `funding` field; the About
  page's trademark disclaimer is the one allowed match. Nothing was found.
- **C2 answered (2026-12-14): all recommendations accepted.** Bitnami chart text kept with attribution (F107-2);
  vendor-like console looks accepted until the step 127 restyle (F108-1…6); versions table goes on the Sources page
  (112); Node.js 20 → 22/24 in the CI lessons at the next content pass (parked, `docs/CONTENT_ROADMAP.md`);
  `--version` fixes, `umask`, `pkill` and cheatsheet marks in 111b; quoting `$(...)` in Learn examples at the next
  edit of those lessons.
- **→ C2** if 107–111 leave anything for the owner (flagged assets, look-alike consoles, unsafe rewrites,
  accuracy doubts). Write `docs/prelaunch/01-legal-report.md`.

## Phase 2 — Hosting, monitoring, continuity

- [x] **115 · Cloudflare Pages + Netlify mirror** (M). Also `HOSTING_PROVIDER` in `src/config/site.ts` (Privacy page). `public/_headers` (immutable `/assets/*`, `no-cache` HTML,
  CSP allowing self + the GoatCounter endpoint only, `X-Content-Type-Options`, `Referrer-Policy`,
  `Permissions-Policy`), `public/_redirects` (SPA fallback once routing is path-based), same headers in
  `netlify.toml` + a commented-out 301 to `SITE_URL`. Check the Pyodide files against Cloudflare's per-file
  limit (R3). `docs/ops/cloudflare-pages-setup.md`. Depends: 106.
  Done: one source, `scripts/lib/headers.ts` → `dist/_headers` (both hosts read it; `netlify.toml` has no headers
  left) + `dist/404.html`; `vite preview` sends the same security headers and the e2e fixture fails on any CSP
  violation (`e2e/hosting.e2e.ts` also runs Python under the policy). CSP: `'self'`, `'wasm-unsafe-eval'` (Pyodide),
  `style-src 'unsafe-inline'` (xterm.js), the GoatCounter script and endpoint (step 134 drops the script host).
  `HOSTING_PROVIDER` comes from the host's build (`CF_PAGES`/`NETLIFY`), default Cloudflare Pages. R3 clear: largest
  Python file 13 MiB, 26 files (tested). No `_redirects` yet: hash routing; step 121 adds the SPA fallback, switches
  `base` to `/` and adds its HTML paths to `HTML_PATHS`. `.nvmrc` = 22. Owner: create the Pages project
  (`docs/ops/cloudflare-pages-setup.md`, AFTER_MERGE).
- [x] **116 · Service worker** (M, D6). Versioned caches, update prompt, never traps users on an old build after a
  host move, kill switch. e2e: offline reload works; a new build shows the prompt.
  Done: `scripts/lib/sw.ts` (worker, written as `dist/sw.js` with the build's shell and asset lists) + `src/sw.ts`
  (page side) + `src/ui/UpdatePrompt.tsx`. Caches `dq-shell-<build>` / `dq-assets` (pruned) / `dq-pyodide-<v>`;
  on a first visit the page hands the worker the files it already loaded. Pages network-first (any host answer
  wins, cache after 4 s or a network error). Host-move guard: `sw.js` redirected, 404/410 or answered with HTML →
  unregister + clear. Kill switches: `/sw-off` (worker answers; `sw-off.html` without one) and `OFFLINE_SUPPORT`
  (self-destroying worker). Privacy lists the cache. e2e `offline.e2e.ts` (5 tests); other e2e block workers.
- [x] **117 · Monitoring, backups, runbook** (M). `monitor.yml` (every 30 min + manual): Playwright smoke against
  `SITE_URL` (load, open the first mission, run one command, assert output), opens/updates an `outage` issue on
  failure; `release.yml` (on tag: build, zip, GitHub Release); optional mirror push with a secret (D9);
  `docs/ops/monitoring.md`, `RUNBOOK.md`, `BCP.md` (RTO 1 h, RPO last tag, the 6 scenarios, user-message
  templates, quarterly drill log).
  Done: `monitor/site.mon.ts` + `playwright.monitor.config.ts` (`npm run monitor`, address from `.env` or
  `MONITOR_URL`; service workers blocked, counter opted out, one retry); `monitor.yml` (:07/:37, primary + `vars.MIRROR_URL`,
  one `outage` issue opened/commented, closed on recovery); `release.yml` (tag `v*` or manual: unit tests, build with
  Python, `devquest-<tag>.zip` + `.sha256` on a Release); `mirror.yml` (Codeberg, skipped without the secret);
  `docs/ops/monitoring.md` (UptimeRobot + status page by hand), `RUNBOOK.md`, `BCP.md` (6 scenarios with detection,
  steps, verification, message; drill log). Workflows pass actionlint. Owner to-dos in AFTER_MERGE.

## Phase 3 — Design system foundations

- [x] **118 · Tokens, fonts, themes** (M). Also the Privacy page's "Fonts" paragraph. Import `design/handoff/tokens.css` as `src/ui/design/tokens.css`
  (verbatim, plus one line: `[data-theme="dark"]` must beat `prefers-color-scheme`); alias old variables
  (`--bg`, `--panel`, `--accent`…) to tokens so nothing breaks; self-host Archivo (variable wdth/wght) and Red
  Hat Mono (Latin subset, `font-display: swap`, preload 2 files) from their upstream releases with the OFL text
  in `THIRD_PARTY_NOTICES.md`; theme: system preference on first visit, stored choice wins (storage layer, 120).
  Report tokens with no match in `docs/prelaunch/design-gaps.md`.
  Done: `src/ui/design/tokens.css` = the handoff file byte for byte (tested); the extra line was **not needed** (the
  system rule only matches `:root:not([data-theme])`, tested in Chromium). Old variables aliased; the app shell's
  GitHub colours → tokens (`color-mix` for tints); consoles untouched (127). Fonts from the upstream repositories,
  subset by `scripts/subset-fonts.sh` (Archivo 89 kB, Red Hat Mono 20 kB), preloaded by `vite.config.ts`, OFL in the
  notices; terminal colours/font from tokens (`src/ui/design/theme.ts`), 15 px (14 px on phones). Privacy's fonts
  paragraph updated. System preference works now; the toggle and stored choice come with the storage layer (120).
  Gaps: `docs/prelaunch/design-gaps.md`.
- [x] **119 · Contrast script + motion + brand assets** (M). `scripts/contrast.mjs` (WCAG 2.1 AA for every
  text/background pair used, both themes, incl. text on primary, SIMULATED badge, muted text, terminal lines) →
  `docs/prelaunch/contrast-report.md` (**C3** if a token must change: propose, never change silently); motion
  utilities from duration/easing tokens + the global reduced-motion rule (200 ms opacity, nothing loops); icons
  from the SVGs (favicon 16 = mono mark, 32, 180, 192, 512, maskable) generated at build with the browser already
  in the toolchain (Playwright) — no new dependency; `manifest.webmanifest` colours from dark tokens.
  Done. `scripts/lib/contrast.ts` + `npm run contrast` (TypeScript via vite-node,
  like the other scripts) → `contrast-report.md`, kept current by `contrast.test.ts`: **112/120 pass; 8 fail →
  C3**, proposal in `docs/prelaunch/contrast-c3.md` (input border, dark fog border, terminal header in the light
  theme). **C3 decided: all three applied** (new `--dq-border-input` for text fields, dark `--dq-fog-border` `#756652`,
  terminal header/badge tokens with the dark values in both themes); 124/124 pairs pass. Motion: `src/ui/design/motion.css` (utilities from the tokens + the global
  reduced-motion rule; the xterm cursor stops blinking). Icons: `npm run icons` renders `public/icons/*.png` with
  Playwright; they are **committed**, not built, because host builds have no browser. `scripts/icons-hash.txt` +
  `icons.test.ts` catch stale PNGs. The build writes `favicon.svg` (mono mark, primary of each scheme) and
  `manifest.webmanifest` (name from the config, dark-token colours); both are in the service worker's shell.
- [x] **120 · Storage layer** (M, brief 4.1 "do this first" for Phase 4). `src/storage/`: one module for progress,
  settings (theme, display name, analytics opt-out, guide paths), notes, achievements; versioned schema (v5) with
  migrations from v1–v4 and **no data loss**; corrupt data kept under a backup key and reported (fixes the risk in
  discovery §4); memory fallback with a warning; an interface (`load/save/subscribe/export/import`) that a remote
  sync could implement later (not built). Unit tests for every migration. Stop and ask if any change could lose data.
  Done: `src/storage/` (`backend.ts` localStorage or memory, `schema.ts` v5 document `{version: 5, state: {active,
  shared, backup, settings, notes}}` in the same envelope and key as before, `migrate.ts` v1–v4 → v5, `index.ts`
  `AppStorage` = `load/save/subscribe/export/import` + the local implementation). Achievements = the profile's
  badges. The store (`src/game/store.ts`) no longer uses Zustand's persist: it loads through the layer, saves every
  change (unchanged writes skipped) and takes in other tabs' saves. Settings: theme (header toggle, applied before
  the first render), display name (stored, UI later), counter opt-out, "Start here" paths; the old keys
  `devquest-no-count` and `devquest.guide.path.*` move into the document and are removed (the opt-out key is still
  honoured if set before start). Unreadable or newer-version data is copied to `devops-quest-progress-unreadable-
  <time>` **before** anything is written (if the copy fails, nothing is written) and a banner offers the copy as a
  download. Export: still format 4 (+ `exportedAt`, `notes`) so older builds import it; import keeps this
  browser's settings and adds notes. Tests: `src/storage/storage.test.ts` (every migration, corruption, memory,
  notes, settings, export/import), `e2e/storage.e2e.ts`. The flaky offline e2e test now waits for the worker's
  first-visit copy before going offline.
- [x] **121 · Path routing + deep links** (M, D4). `/`, `/map`, `/paths/<roadmap>`, `/lessons/<id>`,
  `/lessons/<id>/<n>`, `/bosses/<missionId>`, `/projects/<id>`, `/exams/<id>`, `/exam-sims/<id>`,
  `/achievements/<type>`, legal pages, `/sandbox/<preset>`; `#/…` redirects; 404 page. e2e helpers updated.
  *Done:* `src/ui/router.ts` (pushState, `ROUTE_EVENT`, same-origin link interception, `upgradeLegacyUrl`), `NotFound.tsx`
  (screen 10), boss links resolve to their lesson, `/achievements/<badge>` highlights it; `base: '/'`, no `404.html`
  (Cloudflare SPA mode), Netlify rewrite; counter counts paths (two segments); `e2e/routing.e2e.ts`.
- [x] **122 · Components + `/dev/components`** (L). Every component of `components.md` with all states (button,
  card, tabs, terminal frame, console panel, map node + island, toast, modal/sheet, achievement card, share
  sheet, HUD), both themes, excluded from production and the sitemap.
  *Split:* **122a** button, card, tabs, toast, modal/sheet + the gallery; **122b** terminal frame, console panel,
  HUD; **122c** map node + island, achievement card, share sheet.
  - [x] *122a:* `src/ui/components/` (`Button` variants/sizes/tones, disabled = `aria-disabled`, loading with a
    locked width; `Card` static/interactive/selected/locked; `Tabs` with roving focus, arrows/Home/End, update dot;
    `toasts.ts` queue (6 s, pause on hover/focus, action toasts stay) + `ToastRegion`; `Modal` on `<dialog>`, Tab
    trap, Esc/scrim, focus return, bottom sheet under 768 px, `moment` alertdialog skipped by any key, 4 s).
    `/dev/components` (`src/ui/dev/`, behind `import.meta.env.DEV`; `check:bundle` fails if it ships; production
    answers 404). `e2e/components.e2e.ts` runs on the dev server (Playwright projects `components`, `components-phone`).
  - [x] *122b:* `Terminal.tsx` (`TerminalFrame` + SIMULATED badge, `TerminalLog` live region with line kinds and the
    80 ms boot type-on (instant under 300 ms or reduced motion), `CoachNote`, `TerminalInput` with the block caret and
    running state, `TerminalSuccess`, `TerminalCrashed`, `KeyBar` Tab ↑ Ctrl-C - | /); `Console.tsx` (`ConsolePanel`
    titled from `config/consoles.ts`, `ResourceCard`, `PodTile`/`PodGrid`, `ReplicaControl`, `EventList` newest three);
    `Hud.tsx` (island fill, hearts with the loss animation, objective bar, timer). Contrast pairs for the console chips
    and the success panel added (139/139). The live terminal stays xterm.js; screens adopt these in 123–133.
  - [x] *122c:* `Map.tsx` (`WaypointTrail`: one tab stop, arrows, a popover dialog with Esc back to the waypoint,
    "Opens after …" on a locked one, opens above near the bottom; `Island` in fog/available/exploring/summit with the
    fog lift); `achievementCard.ts` (pure `layoutCard` for 1200×627, 1080×1080, 1080×1920; tiers 2/3/4 in token colours;
    the disclaimer always on the card at ≥ 17 px; long titles and stats shrink, never overflow; story text kept out of
    the top and bottom 250 px; `paintCard` → PNG at 1×); `ShareSheet.tsx` (format switch, name kept in the browser and
    never uploaded, Download PNG, post text + Copy, LinkedIn/X as plain text links from `SHARE_TARGETS`, Copy link,
    "More…" only with `navigator.share`). `ACHIEVEMENT_DISCLAIMER` and `SHARE_TARGETS` live in `config/site.ts`.
    Nothing is wired into screens yet (bundle unchanged, 292 kB).

## Phase 4 — Screens and launch features

- [x] **123 · Landing page** (L). Sections in the brief's order; live mini-sandbox on the real `core` engine in an
  isolated state (lazy, after first paint; never touches progress); numbers computed at build; footer links from
  config; honesty strip.
  *Split:* **123a** the page at `/` (every section but the live sandbox); **123b** the live mini-sandbox.
  - [x] *123a:* `src/ui/landing/` (`Landing.tsx`, `landing.css`, tokens only; `LogoMark`). `/` is the landing page for
    everyone, `/map` the skill map; a returning visitor (any mission done) gets "Continue your expedition" first.
    Numbers, "Your first 30 minutes" and the featured boss come from the build-time catalog (`facts.ts`;
    `facts.test.ts` checks them against the full content and the DevOps guide's first path). The design's timeline
    (a Docker mission and "The Full Disk" boss in the first 30 minutes) did not match the content, so the timeline is
    the first three lessons of "Your first DevOps job" with their real missions; the labs card shows real simulator
    output; the web-console card lists the consoles by their `config/consoles.ts` labels (no invented costs). The
    backup banner shows only its warnings there. Skill map, profile, project and exam lists are now lazy: first-load
    294 kB, and `/` loads no simulator code (`e2e/landing.e2e.ts`). Contrast pairs for the page added (163/163).
  - [x] *123b:* `MiniSandbox.tsx` (a small chunk fetched with the page; a static frame until then) +
    `miniEngine.ts`: the real core + kube pack on a state of its own (deployment `web`, 2 replicas), loaded on the first
    sign of intent (pointer over it, focus, a tap): about 600 kB gzipped, the same chunks a Kubernetes lesson uses,
    cached by the service worker. Real kubectl output; suggestion chips (get pods, scale to 4, delete the first
    pod, help); `help` prints the demo's short tour (the simulator's own lists every command); `clear`; at most 8
    replicas. While pods start or stop the page steps the simulated clock once every 600 ms so the console catches
    up. The Cluster console panel (title from `config/consoles.ts`) shows the pods, `n/n ready` and the newest three
    events that tell the story (scale, create, stop, warnings). It never reads or writes progress, storage or the
    counter (`miniEngine.test.ts`, `e2e/landing.e2e.ts`). First-load 295 kB.
- [x] **124 · Archipelago map** (L, D2). Islands from roadmap data, colours from tokens; island list < 768; SVG
  archipelago ≥ 768 with keyboard waypoints, popover, side panel; locked/available/in-progress/done.
  Split in two:
  - [x] *124a:* the map model `src/game/archipelago.ts` (tested): Base Camp = the lessons at least 4 of the 5 career
    paths show (9 today, in DevOps tree order); one island per roadmap with the rest of its lessons in tree order;
    the hands-on lessons are the trail (theory stays open any time and counts on the island); waypoint states from
    the existing unlock rules; island state fog / available / exploring / summit, and the lesson that clears its fog;
    "you are here" (Base Camp, then the active path), "summits in sight" (real boss fights of open lessons).
    `/map` = `src/ui/map/Archipelago.tsx` (lazy): an island list at every width for now (Base Camp and the active
    path expanded with a five-waypoint window, popover with missions/bosses and Start/Continue/Replay, "You are
    here"), legend, and the side panel (expedition log with the fog it clears, My path chips that switch the role,
    summits in sight, then the existing Today panel); `/map/<roadmap>` = that path's full skill tree (becomes the
    active role). Header link renamed "Map". `Island` gained `shape="card"`; `FlagMarker` moved to `Flag.tsx` and the
    landing imports components by file, so the map components stay out of the first-load chunk (296 kB).
    `e2e/map.e2e.ts`.
  - [x] *124b:* from 768 px `/map` draws the archipelago (`SeaMap.tsx`): the sea at 880:600 (`--dq-map-sea` dots),
    islands placed in % with their organic outlines (`layout.ts`, tested: inside the sea, no overlaps), SVG trails
    from Base Camp's centre to each island (dotted fog border until the island opens, then solid in its colour; they
    fill outward in 500 ms when the fog lifts), a waypoint window per island (Base Camp six in three columns, 36 px
    targets), one tab stop per island and arrow keys inside it, popovers that open upwards on the lower islands, a
    300 ms flag hop; reduced motion swaps instantly. Below 768 px the island list stays (`useWide`). Side panel 320 px
    from 1280, two columns below the map from 768 to 1279. The waypoint window now centres on the lesson to play
    next (an open lesson can follow locked ones on a branching path). Locked waypoints on an island draw their dashed
    ring in `text-muted`: the fog border is under 3:1 on the dark island fills (no token changed); 193/193 pairs.
- [x] **125 · Mission screen** (L). Lesson / Terminal / Console; tabs < 1024, drawer 1024–1279, docked ≥ 1280;
  objectives, hint/success/error/stuck states; mobile key bar; terminal `role="log"` live region.
  Split in two:
  - [x] *125a:* the layout (`src/ui/lesson/mission.css`, `MissionBar.tsx`): a mission bar (← Map, island · lesson,
    mission i of n, XP); Lesson 340 | Terminal | Console 380 from 1280 px (while the 🌐 Browser is open the console
    takes two thirds, so web UIs keep their desktop layout at 1400 px); 1024–1279 Lesson | Terminal with the console
    as a drawer behind a 44 px tab; under 1024 Lesson / Terminal / Console tabs (`Tabs`; the terminal first, except
    on a lesson's first mission, where the theory comes first; the Console tab appears once the machine has a view
    or a web UI). The views and the browser moved out of the terminal into the Console pane (`TerminalPane`
    `consoleTarget` portal, `ViewsPanel` `docked`: a view is always open); other screens keep them above the
    terminal. The terminal sits in the Expedition frame ("Terminal · host", SIMULATED badge) with the key bar
    restyled inside it (all eleven keys kept, Ctrl included); a visually hidden `role="log"` live region reads each
    command and its last 20 output lines (`logText`, tested). The lesson list moved to "All lessons on this path"
    at the foot of the lesson panel (the map replaces it).
  - [x] *125b:* objectives, the hint panel, success in place of the input row, error coach notes, the stuck panel
    (`src/ui/lesson/MissionStates.tsx`, rule `src/game/stuck.ts`). Objectives = the mission's own checks and their
    messages, evaluated after every command at no cost (`MissionSession.objectives`, event `objective` → "✓ Objective
    i of n complete" in the terminal); the tick scales 0.6 → 1 in 200 ms. The hint panel "Hint i of n" shows the
    latest hint with its real XP cost (the design's "free" does not match the game: hints cost XP), pips, earlier
    hints folded, "Next hint (−n XP)"; slides down 200 ms. Success replaces the key row (`TerminalPane` `finished`):
    XP counts up over 600 ms, the next button has the focus (Enter = next), "Details" opens the lesson panel below
    1024 px. Coach notes under the terminal (`notes`, polite live region) for a broken guard ("Careful.") and a
    failed Check ("Not yet." + the first unmet objective); command errors keep the tool's text unchanged and cost
    nothing, as before (no coach text is invented for them). The stuck panel opens on "I'm stuck", three failed
    commands in a row or six idle minutes: Walk me through it (the walkthrough rule gains `asked`), Reset the lab,
    Skip for now (to the map), Keep trying; recall challenges get no walkthrough. Hearts unchanged. The mission
    meta lost "Mission i/n" and the XP badge (in the mission bar). Reduced motion: no tick scale, no slide, no
    count-up. 199/199 contrast pairs.
- [x] **126 · Boss fight + moments** (M). Boss intro, HUD (hearts, objectives, optional timer, simulated metrics),
  win/lose; level-up, streak and badge moments with reduced-motion versions, no loops, no sound.
  Split in two (two design screens, 04 and 07):
  - [x] *126a:* the boss fight (`src/ui/lesson/Boss.tsx`, `src/game/boss.ts`). Intro before the machine starts
    (island colours and the expedition flag as the landmark: no invented art; kicker "<Island> · summit boss", the
    boss name from the mission title, the prompt's first paragraph, hearts, objectives, XP; art rises 400 ms, the
    title stamps 1.06 → 1; any key or tap finishes the animation, Esc skips, "Not now" goes to the map; recall
    challenges and retries skip it). HUD under the mission bar (`Hud`: boss, hearts with the loss animation, an
    Objectives bar instead of the design's sample metric (a generic mission has no such series), an optional
    stopwatch: `elapsed`, it only counts, nothing runs out). Win replaces the key row: "Summit reached · <Island>",
    the flag drops with one overshoot (500 ms), time/hearts/hints, XP counts up, Next, **Share this win** (the
    step-122 share sheet, tier 3 card `bossCard`, name kept in settings, link `/bosses/<id>`). Lose: what was done,
    "What cost a heart" (broken guards' messages, Checks with objectives open), Try again (hearts refilled), Read
    the walkthrough (the new attempt opens with it), Back to the map; the lesson panel's out-of-hearts box is not
    repeated. Design copy that does not match the game was left out ("Hearts drop only on harmful actions": a
    failed Check costs one too; "you keep the XP from completed objectives": there is none). Cards under the
    terminal scroll inside themselves on short screens. 225/225 contrast pairs.
  - [x] *126b:* level-up, streak and badge moments (design 07). `src/game/moments.ts` decides which moments a
    finished mission or recall earns, in order level → streak → badges: a streak moment only on the day it reaches
    a milestone (`STREAK_MILESTONES` = 3, 7, 14, 30, 60, 100, 180, 365: my choice, the design names none) and it
    replaces its own streak badge. `src/ui/lesson/Moments.tsx`: one `Modal kind="moment"` at a time from a queue
    kept outside the mission screen (300 ms gap, so moments earned before "Next mission" still play there); any
    key or tap skips, 4 s auto-dismiss, nothing loops, no sound; the Modal now lets a moment's own buttons work
    (`skipsMoment`: Tab, modifiers, Enter/Space on a button are not skips) and takes `art`. Level: XP bar fill,
    medallion spring 0.6 → 1.04 → 1, contour rings, number slides up, "Keep going". Streak: one dot per day (a
    week at most) popping in 60 ms apart, today's in ember with the halo, the count rises 16 px, the design's
    reassurance line, "Nice" / "Share" (tier 2 card). Badge: the badge's icon on a patch that drops in and settles
    at −6°, the stitch line, "Badge unlocked", "See my badges" (`/achievements/<id>`, instead of the design's
    "Add to my log": there is no log) / "Share" (tier 4 card). Full-screen under 768 px, a 440 px card from 768;
    reduced motion = the final frame faded in over 200 ms. Invented design copy left out ("New this level: …",
    "A week of practice."). Boss intros don't show moments (they play once the fight starts). The e2e fixture
    skips moments before any action (`keepMoments` turns that off; `e2e/moments.e2e.ts`). 237/237 contrast pairs.
- [x] **127 · Simulated consoles restyle** (L, split per app). Original "console panel" language from
  `components.md` §5 for Cluster/Metrics, then AWS-like, Grafana-like, Argo-like, Prometheus-like, Headlamp-like,
  Vault-like and Forge; nothing that looks like the vendor product; each recorded in `design-gaps.md`. e2e tests
  keep passing (they use roles and labels, not colours).
  Split in four:
  - [x] *127a:* the console frame, the views and the browser. The views bar is the console `Tabs` (sm, info when
    selected), labelled with the console names from `config/consoles.ts` (Cluster, Containers, Cloud Network,
    Chart, Browser) instead of the product names; tab panels; with nothing open the first tab keeps the tab stop.
    Panel = `--dq-c-console-bg`, radius 2xl, title mono 600 12 px muted; styles moved out of `styles.css` into
    `ui/views/console.css` (views, topology, chart) and `ui/browser/browser.css` (browser frame, shared web-page
    head/tabs/cards/tables, Metrics). Topology boxes in the pod-tile language (healthy = success outline, starting
    = warning, failing = danger, stopped = dashed; the marks stay, so status is never colour alone). Chart series
    = the four island colours that are not status colours (cloud, devops, ml, sre), dashed from the fifth series.
    Browser: our own frame (round address bar, bookmarks as chips, the page in a card); the Metrics page (simulated
    Prometheus) gets a head of its own ("Metrics", section tabs in info) instead of the product's name and icon.
    Everything follows the app theme (D10); a page written in the simulator stays a white page. 255/255 contrast.
    Note for 127c/d: Vault and Headlamp switch to their narrow layout under a 700 px container (Forge 760 px); the
    docked browser at 1440 px gives them about 706 px, so the browser frame keeps an 8 px padding.
  - [x] *127b:* Cloud (AWS-like) and Dashboards (Grafana-like). Their rules moved out of `styles.css` into
    `apps/aws/aws.css` and `apps/grafana/grafana.css` (loaded with the lazy renderer, so off the first load);
    each app's palette variables now point at tokens, the vendor fonts, orange/blue product colours, pill
    buttons and the remaining literal colours are gone (tints by `color-mix`). Primary actions are ember in
    both; links and the selected state are sea (`info`). Explore's log level colours come from tokens. The
    brand marks in the page heads say "Console" / "Cloud Console" / "Dashboards" without emoji; the page text
    keeps the real product's wording, under the SIMULATED label. 25 contrast pairs added (280/280).
  - [x] *127c:* GitOps (Argo-like) and Cluster Explorer (Headlamp-like). The Argo CD rules moved out of
    `styles.css` into `apps/argocd/argocd.css` (loaded with its renderer); `headlamp.css` already was. Both were
    light-only UIs with a dark side menu: now they follow the theme, the side menu on `--dq-c-console-bg`, cards
    on `surface` with a 1 px ring instead of drop shadows, primary actions ember, links and the selected state
    sea, status tints by `color-mix`, log panes on the console background. Page heads say "GitOps" / "Cluster
    Explorer" without emoji; the sign-in pages keep the product's wording under the SIMULATED label. Contrast
    293/293. Seen on a phone: small white corners at the top of the docked browser frame while a web page is
    scrolled; they were there before this step (Chromium paints the rounded scroller's corners), parked for 127d.
    Fixed on the way: Esc on a moment shown over another dialog (a level-up over the boss win's share sheet) also
    cancelled that dialog; the moment now spends the key (`preventDefault`), with a gallery check (`components.e2e.ts`)
    and `skipMoments` in `e2e/fixtures.ts` so the boss test waits for the queue before sharing (it was flaky).
  - [x] *127d:* Secrets (Vault-like) and Code Hosting (Forge). `vault.css` and `forge.css` were light-only
    (`color-scheme: light`, a black top bar): now both follow the theme, top bar and side menu on
    `--dq-c-console-bg`, cards on `surface`, primary actions ember (Forge's green merge button too), links and
    the selected item sea, badges, banners, diff lines and log lines tinted from the status tokens, "Merged" in
    `island-ml` (no purple token). Page heads say "Secrets" (no emoji) and "Forge". Contrast 305/305. The white
    pixels at the docked browser's rounded corners (127c note): about a dozen anti-aliased pixels, only in a
    Chromium screenshot of a scrolled pane, not from any console colour (`clip-path` on the pane changes nothing);
    left as is.
- [x] **128 · Exam simulator + practice exams + projects + quizzes** (M). Notice, countdown, task list,
  flag-for-review, results; the undesigned screens restyled with tokens (design gaps). Split in two.
  - [x] *128a:* the exam simulator, design 05. **A, before you start:** the exam-style notice (warning border and
    tint, `role="note"` kept), facts (tasks, hours, pass mark, 0 hints), three promises, the exam's own intro, and
    "I understand this is practice." gating *Start the timer*; a saved sitting offers *Resume (… left)* or *Start
    over*. **B, the sitting:** a sticky top bar (name, "practice, not real exam questions", *Time left* hh:mm:ss in
    sand, ember from 10 minutes with one polite announcement, *Pause*, *Finish* with a confirm dialog naming the
    flagged tasks); task list as a 260 px sidebar from 1024 px, a *Tasks n/N* sheet below; Prev / Flag / Next in
    a bottom bar on narrow screens. **C, results:** "Practice passed" / "Not passed yet", the score counting up
    (600 ms, none with reduced motion), pass mark, time used, tasks correct, a bar per area (under the pass mark in
    sand), "Practise next" = the weakest area under the pass mark, *Share result* (tier-4 card) when passed,
    *Review all N tasks*, and "Practice result on {name}. Not an official certification."
    **The clock can pause:** the design says the timer pauses when the tab closes, which the old wall-clock timer
    did not do. `ExamSimSession` now counts only the time it ran (`pause`/`resume`, `usedMs` in the snapshot,
    a light clock record saved every 5 s, on hide and on leaving; `savedUsedMs` takes the newer of the two). The
    change is additive: older saves load and count the wall clock until their next save. Not built from the
    design, for lack of data: the "✓ done" marks in the task list (correctness is not known during the sitting;
    the list shows flags) and the "N boss fights on <island> cover it" line in the results. Notice title and the
    Flagged button use `--dq-text` on the sand tint (sand text there is 4.0:1 in light). Contrast 323/323.
  - [x] *128b:* practice exams, projects and knowledge checks, restyled with tokens after design 05 (they have no
    design of their own). **Exams list:** eyebrow + display title, the disclaimer, "Exam simulators" and "Practice
    exams" as `Card`s (sand edge for simulators) with a mono facts line, the record and its trend line.
    **Practice exam:** the intro reuses the simulator's notice, facts and promises (no consent box: the simulator
    is the exam-conditions sitting); the sitting has a sticky name + *Time left* bar (sand, ember from 10 minutes,
    one announcement), task chips (current and flagged in sand; a flagged chip reads "1 flagged"), Prev / Flag /
    Next, and *Finish* asks in a `Modal` with the tasks never opened and the flagged ones. **Report:** the
    simulator's results look (count-up score, pass mark, time, tasks correct, area bars, honest line), *Practise
    next* with a lesson per weak area, every task with its requirements. **Projects:** list cards with a shared
    `StageList` (done ticked in green, current in sand, `aria-current="step"`), the project pane with eyebrow
    "Project · stage n of N", the scenario, `Button`s, and *Restart the project* confirmed in a `Modal`. Fixed on
    the way: a finished project said "The shop is built by a pipeline…" whatever the project was; it now names
    the project. **Knowledge checks:** own `quiz.css`, "Knowledge check" eyebrow, options with
    `border-input` edges (3:1), tinted states, `Button`s; the card no longer stretches to the pane's height.
    Emoji left the headings (🎓 🧪 🚢 📋 💔 ✔). Contrast 345/345.
- [x] **129 · Progress safety + feedback** (M, D1, D7), split in two:
  - [x] **129a · Progress safety** (design 08). **First-visit notice** "Your progress is saved in this browser"
    after the first command (not on arrival, as design 08 asks; the terminal fires `dq:command`; the notice is
    in the app shell, not loaded on demand, so it works offline: `offline.e2e.ts` caught a lazy chunk), bottom-left on desktop, a bottom sheet on phones, rises 16 px over 200 ms (fade only
    with reduced motion), *Got it* / *How backups work* (→ `/profile#backup`), remembered as `backup.noticeSeen`.
    The arrival "import a backup?" banner is gone (it contradicted "after the first command"); the 10-mission
    export reminder stays. **Export**: `devquest-progress-<date>.json` with `app`, `version` 4, `schema` 5,
    `exportedAt` and a `checksum` (FNV-1a 32 over the file without it, last field; `src/game/backupFile.ts`).
    **Import** (`src/storage/importFile.ts`, loaded by the import dialog only): validation as before + the
    checksum (an edited file is refused; files without one still import), a **preview** (missions, badges, XP:
    backup vs this browser) before anything changes, **Keep the higher of each** by default (`keepHigher` in
    `src/game/keepHigher.ts`: idempotent, unlike `mergeProgress`, which adds two roadmaps' profiles up), **Replace
    everything** after a second confirm. The store lost `importJson`/`previewImport` for `stored()` +
    `applyImport()`; `importJson(store, json, mode)` lives in `importFile.ts` (kept the first-load budget: 299 kB).
    **Move my progress to a new address** (`src/game/moveLink.ts`): shown when the host is not `SITE_HOST`; *Pack my
    progress* → `${SITE_URL}/profile#move=1d.<deflate-raw, base64url>` (`1j.` without CompressionStream), over
    32 000 characters → download the file instead; the receiver removes the fragment and opens the same preview.
    Not written: design 08's "the old address stays readable for 6 months" (no such commitment exists).
    Profile: *Backup & restore* (`src/ui/backup/`) replaces "Your data"; Reset keeps its confirm. e2e
    `backup.e2e.ts` (notice, export/import/merge/replace, checksum, move link). Contrast 359/359.
  - [x] **129b · Feedback.** **Report a mistake** (was "Report a problem", same places: under every mission, the
    footers, the 404 page as "Report a broken link", content pages) opens a dialog first (`src/ui/report/`, loaded on
    demand): where, lesson, step ("mission 2 of 6 (id)"), checks still failing, app version, and **Include my last
    commands** (off, D7; shows them when ticked). Then **Write the email** while the repository is private (D1), or
    **Open a GitHub issue** + *Email instead* once `REPO_PUBLIC`: the issue form `content-mistake.yml` (in a
    lesson) or `bug.yml`, fields filled from the URL by id (`src/game/report.ts`; `report.test.ts` checks every
    id against the forms). **App version** `0.1.0+<commit>` (`APP_VERSION`, set by `vite.config.ts` from the
    host's commit variable or git). **Issue forms** `.github/ISSUE_TEMPLATE/`: Content mistake, Bug, Lesson
    request (career path dropdown = the roadmaps, tested). **Suggest a lesson** in both footers (email with the
    form's questions until public). Offline, before the dialog was ever loaded, the link opens a plain report
    (where + version). The landing's "Export my progress" goes to `/profile#backup`. Labels to create at launch:
    AFTER_MERGE.md. Contrast 365/365.
- [x] **130 · Achievement cards + share sheet** (L). Tiers 1–4 per the brief's table; SVG → canvas → PNG at
  1200×627, 1080×1080, 1080×1920 after `document.fonts.ready`; fixed palette; the exact honesty line; share sheet
  (preview, name stored locally, format, Download PNG, Copy post text, Web Share with files, text links for
  LinkedIn share-offsite, X, Bluesky, Reddit, Mastodon (ask instance), Telegram, WhatsApp); never LinkedIn's
  "Add license/certification". Split in two:
  - [x] **130a · Share sheet.** Every platform of the brief: LinkedIn share-offsite (URL only), X, Bluesky,
    Reddit, Mastodon, Telegram, WhatsApp, Copy link, and **More…** where the browser has Web Share (shares the
    PNG file with the post text when `canShare({files})`, else text + link). **Mastodon** asks for the server
    once ("mastodon.social", `@me@server` and `https://` forms accepted, `mastodonServer()` in `config/site.ts`),
    keeps it in settings (`mastodonServer`, stored document v5, no migration: a missing value reads as empty;
    Privacy page updated) with "Change server". **Post text** per kind, honest and with the disclaimer + host
    (`postText` in `achievementCard.ts`): boss ("I beat “X”, a boss fight in a simulated terminal, in m:ss"),
    exam simulator ("a timed exam-style practice in a simulated cluster, with N% in …"), streak, badge.
    `ui/share/AchievementShare.tsx` wraps the sheet with the display name and server from settings (boss win,
    moments, exam simulator report). **Tiers fixed to the brief:** badges are tier 2 (were 4); streak cards
    only at 7, 30 and 100 days (other streak moments have no Share).
  - [x] **130b · Triggers.** `game/achievements.ts` (pure) says what a finished mission earned, from the progress
    before and after it: **tier 1** a lesson complete (toast "Lesson complete"); **tier 2** the 10th, 50th and 100th
    *hands-on* mission (knowledge checks don't count; a toast with **Share** that stays until dismissed and never
    opens the sheet by itself); **tier 3** a **stage of a path** = every lesson of one **track** of the active path
    (our reading of the brief's "path stage", e.g. Linux on the DevOps island), offered as a secondary button
    "Share the “Linux” stage" on the win screen (mission success card, boss win, or the reward panel for knowledge
    checks and notebooks), and a **project** finished ("Share this project" on Project complete); **tier 4** a whole
    path (every lesson of the active path; replaces the stage it finishes): the last step of the results, a dialog
    with **Not now** and **Share** of equal weight (Not now focused), no auto-dismiss. Only the active path counts
    (lessons are shared, so finishing a lesson may also finish a stage of another path: not celebrated there).
    Cards and posts in `ui/share/achievementCards.ts` (counts from the catalog; tier 3 in the island's colours).
    The toast region and a share host (`ui/share/Celebrations.tsx`, asked through `shareRequests.ts`) are a lazy
    chunk mounted by the shell, so toasts work on any page and the first load stays at 299.5 kB of 300. Unit tests
    + `e2e/achievements.e2e.ts` (each tier, desktop and phone).
- [x] **131 · States** (S). Empty, loading, offline, global error boundary with "Report this", 404. Done
  (`src/ui/states/`, `states.css`, in the shell): **error boundary** around every page and the landing (resets when
  the route changes): "This page hit a snag", Reload / **Report this** (the report carries `ref: app-xxxxxx · the error`,
  new `error` field in both issue forms and the email); a lazy part that cannot download says what it is instead
  (offline: "This page isn't saved for offline use yet"; online: "DevQuest was updated", reload). A lesson that fails to
  download is now an error, not "Lesson not found". **Lab crashed**: an exception from the simulator on a command is
  caught by `TerminalPane` (red line in the terminal + `TerminalCrashed` in place of the key row; "Restart the lab" =
  the mission's Reset in lessons, "Keep going" elsewhere; report with `ref: sim-xxxxxx`, the error and, if ticked, the
  commands). Copy changed from the design's "restarts from your last finished objective", which is not what restart
  does. **Offline banner** under the header (`navigator.onLine`; detail hidden below 768 px). **Loading**: nothing for
  300 ms, then a terminal boot log with only true lines (terminal ready → loading the lesson → starting the
  simulators; project, exam sitting) or one quiet line; the design's progress bar is left out (no real fraction).
  **Empty**: a new Profile, "Nothing logged yet" → the first open mission (a guided mission of a few commands on every
  path, checked). **404** restyled: dashed ring, "Back to Base Camp" (`/map`). Shell kept under budget by loading the
  pack loader with the sandbox (−6 kB; with the states, 298 kB of 300). e2e `states.e2e.ts` (a broken lesson is served by rewriting its
  chunk: a numeric `cwd` breaks the page, a numeric env value breaks `echo $FOO`).
- [x] **132 · Remaining screens** (M). Start here, Profile/settings (theme picker, display name, backups,
  analytics opt-out), Sandbox, Interview, Learn sections, notebooks, mobile menu — tokens + design gaps.
  Split: **132a** header + phone menu + Profile settings; **132b** Start here, Sandbox, Interview, Learn sections, notebooks.
  - [x] **132a** done. Below 768 px the header is one row (logo, streak, level, XP, **Menu**); the menu is a `Modal`
    bottom sheet with the seven places, the roadmap picker and a theme radio group (`ui/HeaderMenu.tsx`, its own chunk
    fetched when the page is idle; offline before that, a plain row of places). From 768 px the header is unchanged
    (places, roadmap, theme button). **Profile → Settings** (`ui/profile/Settings.tsx`): theme picker
    (`ui/ThemePicker.tsx`), the name on share cards (the share sheet's `displayName`), the visitor counter
    (`CounterOptOut`, shared with the Privacy page); Backup & restore follows. Shell 299 kB of 300. e2e `header.e2e.ts`.
  - [x] **132b** done. Each screen's CSS moved out of `styles.css` into its own file on tokens: Start here
    (`guide/guide.css`, `sh-*`: path picker as cards, a panel with progress and the next step as a `Button`, steps as
    a trail, reading cards; it no longer borrows the practice-exam grid, which had broken its layout), Interview
    (`interview/interview.css`: eyebrow, display title, facts, rules card, a note when fewer than three missions are
    solved, the result as score figures, the sitting's clock as a `timer`), Sandbox (`sandbox/sandbox.css`), Learn
    (`lesson/learn.css`: worked example on the terminal tokens) and notebooks (`notebook/notebook.css`: code cells
    like the terminal, `Button`s, keyboard hint); Python's start-up uses the boot log, a failure the error card.
    e2e `screens.e2e.ts`.
- [x] **133 · SEO + prerendering** (L). Build-time prerender (Vite SSR build + `react-dom/server`, no new
  dependency) of landing, legal pages, path overviews, lesson index, one page per achievement type; unique
  title/description, OG + Twitter tags, canonical from `SITE_URL`; OG images 1200×630 rendered from
  `og-template.html` with Playwright at build (kicker, ≤ 2-line headline, island accent); `robots.txt`,
  `sitemap.xml`, `<noscript>`.
  Split: **133a** the pages to prerender that did not exist (lesson index, achievement pages) + share links to them;
  **133b** the prerender, per-route head tags, robots.txt, sitemap.xml, `<noscript>`; **133c** OG images.
  - [x] **133a** done. `/lessons` (`ui/lessons/LessonIndex.tsx`): every lesson by path and stage, from the catalog,
    linked from both footers. `/achievements/<id>` (`ui/achievement/AchievementView.tsx`, model
    `game/achievementPages.ts`): one page per badge and per shared moment kind (missions, streak, boss, stage, path,
    project, exam-sim), with the cards' honest line and an invitation; the earner sees the date and a link to
    `/profile/<badge>` (the profile's badge highlight moved there). Every share link (`achievementUrl`) now opens
    its type's page. The landing page became its own chunk (`ui/landing/load.ts`, fetched before the first render on
    `/`, in the service worker's start-up set): shell 300 → 281 kB. e2e `achievement-pages.e2e.ts`.
  - [x] **133b** done. `npm run build` = `vite build` + `npm run prerender` (`scripts/prerender.tsx`, vite-node, no new
    dependency): 41 pages (landing, 5 content pages, `/lessons`, 5 path guides, 29 achievement pages; list in
    `ui/prerenderRoutes.ts`) as `dist/<path>.html`, which vite preview, Cloudflare Pages and Netlify serve for `/<path>`.
    Each has its own title, description, canonical URL, Open Graph and Twitter tags (`ui/meta.ts`; the app applies the
    same head on every navigation). `robots.txt` + `sitemap.xml`; a `<noscript>` note. index.html is also the hosts'
    answer for app paths (`/map`, a lesson): its head script (allowed by hash in the CSP) hides the landing copy there
    until the app draws. A prerendered page's chunk (and guide) is fetched before the first render (`preloadRoute`),
    so the copy is replaced by the same page with no loading line; each page's styles and chunks are linked from
    its HTML (from the build manifest), so it reads right without JavaScript. Bundle: `check:bundle` now counts the
    landing's chunks too (index.html preloads them; `/` waited for them since 133a, when the real first load was
    already ~301 kB): 298 kB of 300 after taking the head texts (`ui/meta.ts`, loaded after the first render), the
    exam records (`game/examRecord.ts`) and the exam count (`game/examCount.ts`, checked by `exams.test.ts`) out of
    the first load. Little room is left for step 134. e2e `prerender.e2e.ts`. Not done: a stored theme that differs from the system's shows the system theme until the
    script runs (the page used to be blank until then).
  - [x] **133c** done. `npm run og` (`scripts/og.ts`, model `scripts/lib/og.ts`) renders one 1200×630 PNG per
    prerendered page (41, `public/og/`, ~2.8 MB, committed: host builds have no browser) from the OG template's dark
    layout with the tokens and the self-hosted fonts: logo, kicker (≤ 28), headline (≤ 2 lines: set below 76 px, to
    52 px at least, when the words need it), "Free · Simulated · Unofficial" + the site host, the emblem in the
    primary colour or, on path pages, the island colour. `scripts/og-hash.txt` + `og.test.ts` fail when a page title,
    the tokens, the fonts or the address changed since (rerun `npm run og`). Every prerendered page has `og:image`
    (+ size, alt) and `twitter:card` `summary_large_image`; other paths use the landing image. `/og/*` cached a day.
- [x] **134 · Analytics events** (S, D5). Also the Privacy page's counter section (events come from `EVENTS` in `counter.ts`). The brief's 17 events, no personal data or free text, campaign tagging
  on inbound links per GoatCounter's docs; `docs/ops/analytics.md`; Privacy page lists them.
  *Done.* `src/counter.ts` is our own sender to GoatCounter's documented `/count` endpoint (`sendBeacon`, `fetch`
  fallback): no third-party script, the CSP's `script-src` lists no other host. Sent: the page (kind + lesson) and
  title; on a visit's first page the referring site (origin only) and the campaign tags of the address (nothing else
  from it); GoatCounter's bot flag; no screen size. The opt-out applies at once. 14 events with a `:id` part where
  the brief has one (`src/counterEvents.ts`, fetched only when counting is on, so the first load stays 298.9 kB):
  notice dismissed, path selected, first mission started, mission completed (first / milestone), boss won, exam
  started/finished, card created (tier) / shared (target), progress exported/imported/transferred, mistake
  reported, theme changed. The Privacy page lists them from the same table. `docs/ops/analytics.md` (parameters,
  events, campaign tagging, adding an event); RUNBOOK "Analytics down". e2e `counter.e2e.ts` (hits answered by
  Playwright).

## Phase 5 — Quality

- [x] **135 · Tests** (M). Unit: storage, migrations, export/import, transfer link. e2e: a new visitor finishes the
  first mission with no docs, export/import round trip, transfer link round trip, cards in all sizes, offline,
  theme toggle. CI on every push.
  *Done.* Most of it existed (storage/migrations `storage.test.ts`, export/import/merge/move link
  `backupFile.test.ts`, `backup.e2e.ts`, `offline.e2e.ts`, theme in `storage.e2e.ts`/`header.e2e.ts`, CI on every
  push that changes code). Added: `src/storage/roundtrip.test.ts` (export → a fresh browser → restart, export →
  import → export, merge twice, move link pack → hash → unpack → import, a learner with every mission done still
  fits in a link, damaged file/link changes nothing) and `e2e/journeys.e2e.ts`: a new visitor from the landing page
  finishes the first mission using only the prompt and the shell (desktop + phone); a backup file and a move link
  made from progress played here arrive whole in **another browser** (its own storage, compared after a reload);
  a card downloads in all three sizes with its exact pixels.
- [x] **136 · Design QA** (M). Screenshot tests at 320/375/768/1024/1280/1440 × dark/light (+ reduced-motion
  moments), compared with `design/screens/`; `docs/prelaunch/design-qa.md` lists every deviation and why.
  *Done.* `npm run design:qa` screenshots the 8 designed screens next to their design frames at the 6 widths × 2
  themes (`.cache/design-qa/index.html`, for a person); `e2e/design-qa.e2e.ts` checks those and 13 undesigned
  screens fit every width in both themes (no sideways scroll, no text past the edge) and that a level-up moment
  with reduced motion has no motion over 200 ms. `docs/prelaunch/design-qa.md`: method, 9 fixes (landing strip at
  768, path cards and lesson index at 320, exam title at 320, locked/not-found screens as the empty state with
  "Back to the map", uppercase boss title, the logo mark in the app header, the compact header up to 1279 px, the
  footer's links in the Menu on phones) and every kept deviation with its reason.
- [x] **137 · Budgets + accessibility + robustness** (M). Lighthouse mobile on the landing (Perf ≥ 90, A11y ≥ 95,
  SEO ≥ 95, BP ≥ 95; run with the pre-installed Chromium); bundle before/after; keyboard-only (terminal, map),
  focus, 44 px targets; zero console errors on the main flows (an e2e fixture that fails on `console.error`).
  *Done.* `npm run lighthouse` (`scripts/lighthouse.ts`, Lighthouse 13 through npx with the pre-installed Chromium, not
  a dependency; counter host blocked) audits the landing page (every category) and 10 main pages (accessibility,
  best practices, SEO) and fails under budget: landing performance 93–98 across runs, accessibility, best practices
  and SEO 100 on every page
  (`lighthouse-report.md`). Fixes from it: one `<main>` landmark for every app page (inner panes and the simulated web
  apps' own `main`s became plain containers), heading order (console title `h2`, a hidden "Islands" `h2` on the map),
  "Go" links say where, the hearts are `role="img"`, link targets ≥ 24 px. Bundle before/after (`node
  scripts/bundle-report.mjs`, `bundle-report.md`, measured on a worktree of a71da00): first load 281 → 299 kB raw
  (85 → 94 kB gzip), within the 300 kB budget; the discovery note's chunk sizes were gzip, the first-load figure raw.
  Accessibility: the terminal was a keyboard trap (Tab always completes): Escape, then Tab or Shift+Tab, now leaves
  it, and its input's description says so (TUTORIAL §5). `e2e/a11y.e2e.ts` = the trap test, keyboard only from the
  landing page through the first mission with visible focus at every Tab stop, and 44 px targets on a phone on 8 main pages (a phone rule in
  `styles.css` for buttons, inputs, selects, tabs, summaries, list links; the simulated web apps keep their
  density). Robustness: the e2e fixture now fails on any `console.error`; tests that cause one on purpose (offline,
  a broken lesson) declare it with `allowConsoleErrors`.
- [x] **138 · Friend test script** (S). `docs/qa/FRIEND-TEST.md` per brief 5.6.
  *Done.* `docs/qa/FRIEND-TEST.md`. **Setup:** consent, no names, a fresh browser. **Part 1:** a word-for-word
  think-aloud brief and a timed first mission, with the moments to time. **Part 2:** the device and browser matrix
  (iOS Safari, Android Chrome, Firefox, desktop Safari, and the LinkedIn, Reddit, X, Telegram and WhatsApp in-app
  browsers, plus a reference row), with a short run for each. **Part 3:** the conditions (private mode, clearing data
  mid-way with backup and restore, moving to another browser, slow network, offline, 320 px, tablet, keyboard
  only), each with the result the app is built to give. **Part 4:** a 10-question anonymous feedback form. Also a
  record sheet per tester and the launch blockers. Every label it names is the app's own.
- [x] **→ C4** when Phase 5 is green: report `docs/prelaunch/05-quality-report.md`, waiting for the owner.

## Phase 6 — Repository and launch readiness

- [x] **139 · README + repository files** (M). Pitch, hero GIF placeholder, "Try it" from config, features with
  computed counts, "How the simulator works" diagram (one world shared by terminal and consoles), honesty block,
  AI-assistance statement, licences ("source-available"), contributing; `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`,
  `SECURITY.md`, suggested topics, 1280×640 social preview from the OG template.
  Done: the README is the public front page. Its "Try it" link, numbers, paths, consoles and honesty block (the
  About page's first paragraph) are generated blocks (`npm run readme`, `scripts/lib/readme.ts`;
  `readme.test.ts` fails when one is stale). The diagram is a Mermaid flowchart that GitHub draws. The hero GIF is a
  comment with its spec, and the social preview stands in until it is recorded. The step-by-step history (old
  "Status") and the old developer notes moved unchanged to `docs/HISTORY.md`. Repository files:
  - `CONTRIBUTING.md`: contributions under the project licences, the checks, the honesty rules.
  - `CODE_OF_CONDUCT.md`: Contributor Covenant 2.1, fetched, with the report address as the contact; listed in
    the third-party notices.
  - `SECURITY.md`: a static site, what is in scope, private reporting.
  - `.github/social-preview.png`: 1280×640, made by `npm run og` from the share-image template.
  - Topics and the other GitHub settings: `docs/ops/repository-settings.md`.

  `REPO_PUBLIC` stays `false` until the repository is actually public, so the issue links never 404; the switch is
  item 1 of that file.
- [x] **140 · `docs/LAUNCH-READINESS.md`** (S). The brief's checklist, each line linked to its evidence.
  Done: the 10 lines with a status (4 done, 3 done in the build with a live check left, 3 the owner's) and the
  evidence, plus the launch-day order in 9 steps. It describes a deliberate monitoring failure that needs no code
  change (`MIRROR_URL` pointed at an address that does not exist).
- [x] **141 · Checkpoint 13 + handover** (S). Done: Checkpoint 13 at the top of `docs/CHECKPOINT.md` (Checkpoint 12
  items marked done); `docs/AFTER_MERGE.md` for this branch; `docs/NEXT_SESSION_PROMPT.md` for a fix-up session after
  the friend test; the stray `actionlint_py-*.tar.gz` (committed by mistake in step 117) removed.

## Phase 7 — Rename to Opsipelago and public-repository cleanup (steps 142–149)

The owner's request of 16 December 2026: the product is renamed **DevQuest → Opsipelago** and the repository is
public. One commit per step; the owner is asked before merging, renaming or deleting a documentation file, before
removing a deploy workflow and for every step only they can do (repository rename, dashboards).

- [x] **142 · Brand link goes home.** The header's brand link goes to `/` (the landing page) on every page and in the
  menu, named "Opsipelago home"; `/` never redirects a returning visitor (a "Continue where you left off" button
  instead); e2e from every main place.
  Done: `/` already always drew the landing (no redirect); the header's logo was a button to the Map. It is now a link
  to `/` named "<name> home" (`HOME_LABEL` in `Header.tsx`), and the phone menu starts with the same link. The landing's
  returning-visitor button is "Continue where you left off": the lesson of the mission finished most recently, at its
  first unfinished mission (`resumePoint` in `game/progress.ts`), or the map when that lesson is done. e2e
  `header.e2e.ts`: 17 places on desktop and phone, and the menu link.
- [x] **143 · Rename.** Name in `src/config/site.ts` and everywhere user-facing (titles, meta, manifest, wordmark,
  OG/social images, card line, pages, honesty strip, issue templates, README, CONTRIBUTING, SECURITY,
  `package.json`, CLAUDE.md); stored-data names moved by a storage migration (tested), old caches cleaned by the
  service worker; repository URL prepared for `opsipelago` (confirmed with the owner); a search for every old
  spelling with a reason for each one left; the owner's rename order.
  Done: `APP_NAME = 'Opsipelago'`; every user-facing text, the simulator's notes (`opsipelago: … not simulated`) and
  its world (hostname, kind cluster `kind-opsipelago`, node and bucket names; Learn outputs regenerated), the design
  handoff (tokens header, logo labels, the lockup's wordmark widened to 294 px), share images and the social preview
  re-rendered, README/CONTRIBUTING/SECURITY/LICENSE-CONTENT/CLAUDE.md/TUTORIAL/ops docs, `package.json`. Stored data:
  `opsipelago-progress`, `opsipelago-progress-unreadable-*`, IndexedDB `opsipelago`, opt-out `opsipelago-no-count`;
  the old names (`RENAMED_STORAGE`) move on the first start (unit tests + e2e `storage.e2e.ts`); backup files with
  `app: "devops-quest"` still import. Cache names (`dq-…`) never held the old name; the worker already deletes caches
  of other versions. `REPO_URL` = `https://github.com/4Min4m/opsipelago` (confirmed), `REPO_PUBLIC = true` (reports
  open issues; e2e `report.e2e.ts`). The 404 page became a lazy chunk to keep the first load within 300 kB (299.8).
  The owner's rename order: `docs/ops/repository-settings.md` §0.

  Left on purpose (search for devquest / DevQuest / DEVQUEST / dev-quest / devopsquest / devops-quest):
  - history: `docs/HISTORY.md` (step entries and the "formerly" title), `docs/CHECKPOINT.md`, the dated reports and
    plans in `docs/prelaunch/` (BRIEF, PLAN, 00-discovery, 01-legal, 05-quality, accuracy-review, design-qa,
    similarity-report) and the merged pull-request names in them;
  - `design/screens/*.html`: the designer's mock-ups as delivered (noted in `design/README.md`);
  - `src/config/storage.ts`: `RENAMED_STORAGE` and `LEGACY_STORAGE`, the old names the migration reads;
  - `src/config/site.ts`: `COUNTER_URL` (`devquest.goatcounter.com`), the owner's choice: not shown to visitors;
  - `src/game/progress.ts`: `isSaveApp` accepts `devops-quest` in old backup files;
  - the simulator's file-format markers, read back from saved machines: `archive.ts` (tar, gzip), `zip.ts`,
    `docker/cli/images.ts`, `ml/trainer.ts` (+ `ml.test.ts`);
  - tests that feed old names on purpose: `storage.test.ts`, `engagement.test.ts`, `roadmaps.test.ts`,
    `backupFile.test.ts`, `e2e/storage.e2e.ts`;
  - `.env` and `README.md` (the address `devopsquest.netlify.app`): step 144; `docs/ROADMAP.md`,
    `docs/NEXT_SESSION_PROMPT.md`, `docs/AFTER_MERGE.md`, `docs/LAUNCH-READINESS.md`: steps 146 and 149.
- [x] **144 · Hosting.** Cloudflare Pages `opsipelago.pages.dev` (primary), Netlify `opsipelago.netlify.app`
  (mirror, same commit, the 301 switched on at launch and off when the primary is down) in `netlify.toml`, the
  setup docs and the runbook; GitHub Pages checked (live or not) and described as an emergency option only; a
  canonical tag to `SITE_URL` on every host's copy.
  Done: `.env` = `https://opsipelago.pages.dev` (share images, the social preview and the README regenerated);
  `netlify.toml` names the mirror and holds the 301 to `https://opsipelago.pages.dev/:splat`, commented until launch
  and moved **above** the app rewrite (below it, Netlify would never have used it: the rewrite matches every path
  first); `headers.test.ts` checks its target and position. `cloudflare-pages-setup.md`: the table of both hosts,
  the project name `opsipelago`, the Netlify rename, `VITE_SITE_URL` left unset on both hosts, `MIRROR_URL`, and
  GitHub Pages. GitHub Pages: no workflow since step 45 and the API reports no Pages site, so nothing was live and
  nothing needed removing; written down as an emergency restore target only. `RUNBOOK.md`: "Primary and mirror"
  with the outage flow; `BCP.md` scenario 2 and `monitoring.md` follow it. All 41 prerendered pages carry a canonical
  link to the primary on every host (the same build), and the app sets it on every navigation.
- [x] **145 · Public-repository hygiene.** gitleaks over the full history; a search of files and history for
  private details; "Report a mistake" and the issue templates checked end to end; community files; workflow
  permissions, fork safety and pinned actions; the owner's checklist of GitHub settings.
  Done (16 December 2026):
  - **Secrets:** gitleaks (built from source, 236 commits, every branch) reports 89 hits, all lab values: Grafana's
    default `admin:admin` and lesson passwords in `curl -u`, fake tokens of the wrong length (`ghp_` + 32 hex, a
    `glcbt-` job token, a `ghs_` token), the keyboard-row key `AKIAQWERTYUIOPASDFGH` in a test, simulated private-key
    templates (`…SimulatedKeyMaterial`), base64 of `0123456789abcdef…` in a Kubernetes lesson. No `.env.local`, key or
    credential file was ever committed; `.env` only ever held the site address. Nothing to revoke.
  - **Private details:** no phone numbers, home address, residence, immigration, tax or company registration
    details, no "BBAP", no chat transcripts, and the account email is in no file or commit. Public on purpose: the
    report address (`REPORT_EMAIL`), the author's name and LinkedIn (`AUTHOR`), the About page's "based in the
    Netherlands" and career summary (`src/content/pages/author.md`). Worth knowing: `notes/` holds four technical
    Linux study notes from the owner's vault (uploaded 3 November 2026), published with the code; every commit by
    the assistant carries a `Claude-Session:` link to a claude.ai session, which only the owner can open.
  - **Reports:** `REPO_PUBLIC = true` (step 143): the dialog opens the issue form with the template, lesson, step,
    failing checks, app version and (only when ticked) the commands; "Email instead" keeps the mail fallback. The
    three forms parse, use only valid field types, have unique ids and the fields the app fills (`report.test.ts`);
    they are on `main`. The labels `content` and `lesson-request` don't exist on GitHub yet (owner). e2e
    `report.e2e.ts` plays the flow up to the links; filing a real issue needs the owner's account.
  - **Community files:** README, `LICENSE` (FSL-1.1-MIT), `LICENSE-CONTENT.md` (CC BY-NC-SA 4.0), CONTRIBUTING,
    CODE_OF_CONDUCT, SECURITY present; "source-available" (`license.test.ts`); nothing asks for money
    (`free.test.ts`).
  - **Actions:** every action pinned to the commit its `v4` tag points at today (checkout 4.4.0, setup-node 4.4.0,
    cache 4.3.0, upload-artifact 4.6.2); `ci.yml` and `similarity.yml` now have `permissions: contents: read`
    (`monitor.yml` adds `issues: write`, `release.yml` `contents: write`, tag pushes only); CI uses `pull_request`,
    never `pull_request_target`, and no workflow a fork can start reads a secret; actionlint passes.
  - **Owner's checklist:** `docs/ops/repository-settings.md` §2.
- [x] **146 · Documentation audit.** Inventory of every documentation file (purpose, last update, how it is updated,
  overlaps); stale current-state text fixed; the four jobs (change history, status snapshot, launch readiness, plan
  vs reality) mapped onto existing files and filled in.
  - **Inventory** (last meaningful update = last commit that changed the file; "gen" = written by a script and checked
    by a test, "hand" = written by hand, "rule" = a rule in `CLAUDE.md` says when):

    | File | Purpose | Last update | How updated | Overlaps |
    |---|---|---|---|---|
    | `README.md` | front page | 2026-12-16 | hand + gen blocks (`npm run readme`) | ROADMAP §1 numbers (same generator) |
    | `CLAUDE.md` | architecture, rules, doc map | 2026-12-16 | hand, every step | TUTORIAL §10 (content format, on purpose) |
    | `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md` | community files | 2026-12-16 / 12-15 / 12-16 | hand | none |
    | `LICENSE-CONTENT.md`, `THIRD_PARTY_NOTICES.md` | licences | 2026-12-16 | hand / gen (`npm run licenses`) | `src/content/pages/license.md` (test keeps them consistent) |
    | `design/README.md`, `design/handoff/*.md` | the design hand-off | 2026-12-16 | hand (designer's, kept) | none |
    | `docs/HISTORY.md` | **job A** change log + step-by-step history 1–105 | 2026-12-16 | hand, rule (step 148) | CHECKPOINT (summaries per body of work), AFTER_MERGE (per-branch narrative) |
    | `docs/ROADMAP.md` | **job B** status snapshot §1; assessment after step 96 §2–6 | 2026-12-16 | §1 hand + gen blocks; §2–6 history | CHECKPOINT gaps, CONTENT_ROADMAP |
    | `docs/LAUNCH-READINESS.md` | **job C** launch checklist + launch-day order | 2026-12-16 | hand, rule | AFTER_MERGE §1 (merge and deploy) |
    | `docs/CHECKPOINT.md` | one checkpoint per body of work | 2026-12-15 (14 in step 149) | hand, "update checkpoint" | ROADMAP §3, CONTENT_ROADMAP |
    | `docs/AFTER_MERGE.md` | owner's to-do after each merge, per-branch narrative | 2026-12-16 | hand, per branch | LAUNCH-READINESS, HISTORY |
    | `docs/NEXT_SESSION_PROMPT.md` | prompt to start the next session | 2026-12-15 (step 149) | hand, at handover | CHECKPOINT "direction" |
    | `docs/CONTENT_ROADMAP.md` | content plans after launch | 2026-12-14 | hand | ROADMAP §3–4 |
    | `docs/CATALOG.md` | everything simulated | 2026-12-16 | gen (`npm run catalog`) | none |
    | `docs/TUTORIAL.md` | user guide + lesson format | 2026-12-16 | hand | CLAUDE.md content format |
    | `docs/ops/*.md` (6) | hosting, monitoring, runbook, BCP, analytics, repository settings | 2026-12-16 | hand | RUNBOOK ↔ BCP (on purpose: what to do vs targets) |
    | `docs/prelaunch/BRIEF.md`, `00-discovery.md` | the pre-launch brief and discovery | 2026-12-14 | frozen (history) | none |
    | `docs/prelaunch/PLAN.md` | pre-launch plan + steps 142–149, **job D** index | 2026-12-16 | hand, ticked per step | HISTORY (step notes) |
    | `docs/prelaunch/01-legal-report.md`, `05-quality-report.md`, `accuracy-review.md`, `contrast-c3.md` | checkpoint reports with the owner's answers | 2026-12-14…15 | frozen | none |
    | `docs/prelaunch/accuracy-report.md`, `bundle-report.md`, `contrast-report.md`, `lighthouse-report.md`, `similarity-report.md` | measured reports | 2026-12-14…16 | gen (`npm run accuracy` / `bundle-report` / `contrast` / `lighthouse` / `similarity`) | none |
    | `docs/prelaunch/design-gaps.md`, `design-qa.md` | design gaps and QA findings | 2026-12-15 | hand | none |
    | `docs/qa/FRIEND-TEST.md` | friend-test script and record sheet | 2026-12-16 | hand | none |

  - **Stale current-state text fixed:** ROADMAP (title, §1 rewritten as the status snapshot, done items marked in §3–5,
    the Supabase cloud save marked as conflicting with "no accounts"), LAUNCH-READINESS (date, address decided,
    repository public, the rename and GitHub settings in the launch-day order), AFTER_MERGE (this branch, D3 decided),
    NEXT_SESSION_PROMPT (name, card line), README "More" table (status and launch files).
  - **The four jobs:**

    | Job | File | Reuse / extend / new | Why |
    |---|---|---|---|
    | A change history | `docs/HISTORY.md` "Changes (newest first)" | extend | already the history; a dated plain-language list on top, `[post]` tags |
    | B status snapshot | `docs/ROADMAP.md` §1 | extend | it was "where the project stands"; numbers now generated (`fillStatus`, `readme.test.ts`) |
    | C launch readiness | `docs/LAUNCH-READINESS.md` | reuse | already the checklist with evidence |
    | D plan vs reality | `docs/prelaunch/06-launch-plan-review.md` | new | nothing fits: a one-off report on an external document, in the numbered pre-launch report series |

  - **Proposed merges (waiting for the owner's approval, nothing merged):**
    1. `docs/AFTER_MERGE.md` into `docs/LAUNCH-READINESS.md` and `docs/HISTORY.md`: its to-do lists duplicate the
       launch-day order, its per-branch narrative duplicates the change log. Recommended.
    2. `docs/ROADMAP.md` §2–6 (assessment after step 96) into `docs/CONTENT_ROADMAP.md` (open gaps, larger options),
       then rename `docs/ROADMAP.md` to `docs/STATUS.md` so its name says its job. Recommended.
    3. Keep `docs/NEXT_SESSION_PROMPT.md` separate from `CHECKPOINT.md` (a prompt to paste, not a record).
- [x] **147 · Plan-vs-reality report** on the owner's external launch plan (read only, never committed): every item
  done / not done / changed / obsolete, marketing assets with paths, risks, pending owner decisions.
  - **Done:** `06-launch-plan-review.md` (removed from the repository in step 154; the owner keeps it). Product and repository facts only; the plan's
    personal, career and tax parts are left out. Main findings: the plan's name, counts (86/244/66), "MIT" and
    Netlify-only hosting are out of date; the hero GIF,
    screenshots, GIFs and recordings do not exist yet; five owner decisions listed.
- [x] **148 · Permanent documentation rule in CLAUDE.md.** The section "Change history, status and documentation" at
  the end of `CLAUDE.md`, with the real files (A `docs/HISTORY.md`, B `docs/ROADMAP.md` §1, C `docs/LAUNCH-READINESS.md`)
  and the documentation map.
- [x] **149 · Handoff.** Checkpoint 14 in `docs/CHECKPOINT.md`, `docs/NEXT_SESSION_PROMPT.md`.
- [x] **150 · Documentation merges (approved 2026-12-16) and web-UI-only owner steps.**
  - `docs/AFTER_MERGE.md` removed: its branch paragraphs and settled decisions are in `docs/HISTORY.md` "Branch notes",
    its still-open items in `docs/LAUNCH-READINESS.md` "Also open" (stale paths and the email report flow corrected).
  - `docs/ROADMAP.md` renamed `docs/STATUS.md` (the status snapshot only; `fillStatus`, `readme.test.ts`, `npm run
    readme`); its assessment after step 96 is `docs/CONTENT_ROADMAP.md` §7. References updated in `CLAUDE.md`, the
    README, CATALOG (`scripts/lib/catalog.ts`), CHECKPOINT, LAUNCH-READINESS, NEXT_SESSION_PROMPT, BCP and the
    launch-plan review; older history entries keep the old names.
  - The owner works in the GitHub web UI only (no machine, no Codespace): `git remote set-url` is not needed
    (repository-settings §0); `last-mit-release` and `v1.0.0` are made through *Releases* (LAUNCH-READINESS steps 3
    and 9, RUNBOOK "Release").
- [x] **151 · After the owner's first steps (2026-12-18).** Checked through the API: repository renamed, `last-mit-release`
  on GitHub, topics, description, website, Wiki off, labels, the report flow (issue #30). Found: the `main` ruleset is
  *Disabled* and targets all branches; Cloudflare's dashboard opened the Workers flow (`npx wrangler deploy`), so the
  Pages project does not exist yet; CI on `main` failed once because a notebook test's first scikit-learn import took
  5.8 s on the runner (Vitest's limit is 5 s): Python tests now allow 60 s. The author's website
  (`AUTHOR.website`) is in the footer, the landing page and About; `site.test.ts` ignores that one address when it
  looks for hard-coded hosting addresses. First load 299.94 of 300 kB.
- [x] **153 · Vitest 3 → 5 (security).** Dependabot's alerts (2 critical, 3 moderate) were all in the test runner:
  `vitest` 3.2.7, `@vitest/mocker` and `tinypool` (GHSA-82fw-gwwq-j7x9, GHSA-qxg6-89mg-rqv8, GHSA-5gmw-xhrv-c9v3,
  GHSA-85c8-ppgw-ccpr), never shipped to visitors. Now `vitest` 5.1.2; `vite-node` 3.2.4 is a direct devDependency
  (Vitest 4+ no longer brings it; 3.2.4 runs on the build's Vite 6, unlike vite-node 6 which needs Vite 8).
  `npm audit`: 0 vulnerabilities. No test or config change was needed: 3051 unit tests, 202 e2e, build, prerender,
  `check:bundle`, licences (regenerated), contrast, `readme`, `catalog` all pass.
- [x] **152 · Drift check.** What lives outside the code and no test sees: the repository's About box (description
  = `APP_TAGLINE` + "Free, no account, runs in your browser.", website = `SITE_URL`, the 20 topics of
  `docs/ops/repository-settings.md`), the labels the issue forms use, the commit each live host serves (every build now
  writes `/version.json` with its commit, never cached; a host is behind only when `main` changed a file the build uses,
  by `netlify.toml`'s ignore list), `package.json` against the newest `v*` tag, and STATUS's version, tags and host
  rows. `npm run drift` (`scripts/drift.ts`, `scripts/lib/drift.ts`, tests `drift.test.ts`), workflow `drift.yml`
  (weekly, after each push to `main` with up to 15 minutes for the hosts to build, on demand) keeps one `drift` issue
  open while something is out of step. The social preview stays a manual check (no API reads it). Its first run
  found two topic typos (`paltform-engineering`, `cicd`) and a missing `kubernetes`.
  Same session (owner's request): the documents now say only that Opsipelago is free; the guard test is
  `src/free.test.ts`. **Media:** `npm run media` (`playwright.media.config.ts`, `media/media.media.ts`, reusing the
  e2e helpers) records the README's and the posts' images from the production build into `docs/media/`: 3 GIFs
  (`hero` = the first mission 1280×720 4 MB, `cluster`, `argocd-sync`; cut from Playwright's video with ffmpeg) and
  11 screenshots. The README's placeholder is replaced by the hero GIF and a "What it looks like" table.
- [x] **154 · Launch material out of the repository (2026-12-19, owner's request).** `06-launch-plan-review.md` is
  removed (the owner downloaded it; the campaign is run from a separate chat with its own copy); links to it in
  `CLAUDE.md`, the checkpoint and the next-session prompt now say so. The repository topics could not be
  changed from the session (the GitHub proxy refuses that write): the owner fixes them in the web UI
  (`LAUNCH-READINESS.md`, "After the first deploy").
- [x] **155 · Status documents after the merge of steps 151–154 (2026-12-19).** First check: CI on `main` (`a332c43`,
  the merge of 4Min4m/opsipelago#32) green; the drift check failed twice on the topic typos, then passed once the
  owner fixed them, and closed its issue #33 by itself; the monitor green on both hosts. STATUS, LAUNCH-READINESS (merge,
  topics and CI on `main` ticked), the next-session prompt and Checkpoint 14's open items brought up to date.
- [x] **156 · First-load headroom and the docs guard (2026-12-19, owner's request).**
  - **Headroom:** the build-time lesson catalog (`virtual:lesson-index`, 50 kB of the 300 kB first load) went out as
    objects whose keys repeated 550 times. `scripts/lesson-index.ts` now emits each lesson and mission as an array and
    rebuilds the same objects in the browser (mission types as an index into a list taken from the content).
    First load **300 → 283 kB raw** (gzip 94 → 93 kB: the keys compressed well, so the transfer saving is small; the
    budget is raw, as before, and parsing is smaller too). `catalog.test.ts` already compares the rebuilt catalog with
    the full lessons field by field. `bundle-report.md` regenerated against `a332c43`.
  - **Docs guard** (`scripts/lib/docs.ts`, `docs.test.ts`): the unit tests fail when STATUS's heading,
    LAUNCH-READINESS's status line or the next-session prompt's "numbering from step N" don't follow the newest
    `- [x] **N ·` entry of this file, when the prompt points at an older checkpoint than the newest, when STATUS or
    LAUNCH-READINESS say a branch is "not merged" (true only until the merge), or when STATUS's test-file counts are
    wrong. `scripts/check-bundle.mjs` fails when STATUS's new "First load" row is more than 1 kB off the build. CI runs
    it on code changes; the new `docs.yml` runs it (with the README and "free" tests) on documentation-only pushes,
    which CI skips. STATUS's `main` row no longer names a commit (it went stale at every merge); test counts are file
    counts the guard can check.

- [x] **157 · The next-session prompt leaves the repository (2026-12-20, owner's request).** The repository is public,
  and a prompt with working rules read oddly there. `docs/NEXT_SESSION_PROMPT.md` is removed; the session gives the
  prompt in the chat at the end of each body of work, and the next step number is the newest entry here + 1. The
  docs guard no longer checks it (STATUS and LAUNCH-READINESS still follow the newest step). Same step:
  `CONTENT_ROADMAP.md` §4.7 Jenkins (owner's idea), fourth in the order after launch; LAUNCH-READINESS notes that
  outage issue #31 was closed by hand, so the automatic close is still to be seen.

- [x] **158 · Other browser engines in CI; live checks by a button (2026-12-20).** The friend test may not reach five
  people or an iPhone, so CI now plays the brief's journeys (`journeys.e2e.ts`: the first mission, backup file, move
  link, card sizes) on WebKit (Safari's engine) at desktop size and on an iPhone 14, and on Firefox: Playwright projects
  `webkit`, `iphone`, `firefox`, on only with `E2E_ENGINES=1` (a cloud session has Chromium only), in the new CI job
  `e2e-engines`. The owner works in the web UI only, so the two checks that need the internet now run in Actions:
  `live-checks.yml` (*Run workflow*: Lighthouse against the live site, the report on the run's page and as an artifact;
  `check:links`). `npm run lighthouse` with a non-local `BASE_URL` writes its report to `REPORT` or `.cache/` and says
  which site it measured; the committed `lighthouse-report.md` stays the local build's. Not run here: WebKit and Firefox
  (not installed in the session; the first CI run is their test) and the live checks (the session cannot reach the
  live site or most docs sites); the Lighthouse change was run against a local preview through the live-site path.
  **What the engines found at once:** on WebKit and Firefox, three journeys logged "Importing a module script failed"
  (Firefox: an error object) on `/`. The fixture now explains a console error (the error's stack, read in the page,
  and every failed request): the home page's chunks (MiniSandbox, meta, achievements) were "Load request cancelled"
  when the test moved on, and React logged the rejected `lazy()` import; a Safari visitor leaving a page mid-load could
  see the error screen flash. Fix in the app: `src/ui/chunk.ts`, `chunk()` holds a failed import back for 1 s
  (`LEAVE_GRACE_MS`; a page being left never gets there) and `lazyChunk()` replaces `React.lazy` at all 27 sites
  (`lazyPage` uses `chunk` too); a real failure still reaches the error screen, 1 s later. First load 283 → 284 kB.

- [x] **159 · The owner's Job 1 checked (2026-12-20).** Steps 157–158 merged (4Min4m/opsipelago#36). The deliberate
  monitor failure: `MIRROR_URL` set to a missing site opened issue #35 (github-actions, 14:14 UTC); the run after the
  address was restored used `https://opsipelago.netlify.app` again, commented "Recovered" and closed the issue itself
  (14:17). LAUNCH-READINESS line 5 is half done; the BCP drill is left, best after `v1.0.0` (it restores the release zip).
- [x] **160 · Link previews and calmer live checks (2026-12-20).** From the owner's Jobs 2–5. Post Inspector: every page
  now has `<meta name="author">` (`AUTHOR.name`, through the `%APP_AUTHOR%` placeholder in `index.html`); titles end
  "· Opsipelago: learn DevOps and more" (home: "Opsipelago: learn DevOps and more, by doing"); content and achievement
  descriptions end "Learn DevOps and more on Opsipelago: free, no account, in your browser.", so every prerendered
  description is ≥ 100 characters (`src/ui/metaLength.test.ts`, 41 pages); share images unchanged (they show the page
  name), `og-hash.txt` updated. Live checks: Lighthouse runs the landing page 3 times and judges the median run
  (`medianRun`, `PERF_RUNS`; the report lists every run); `check:links` asks one site at a time with a 30 s wait and
  fails only on 404, 410 or an address that no longer exists (`scripts/lib/links.mjs`); 403, 429 and timeouts are
  listed to open by hand, and a machine where most links fail is told to check its network instead of reporting them
  dead. Jobs 3–5 recorded: LAUNCH-READINESS lines 3 and 10 done (10 adapted by the owner: their own devices + CI engines).
- [x] **161 · No document calls the product by its old name (2026-12-20).** The owner found `BRIEF.md` still
  introducing "DevQuest" at `devopsquest.netlify.app`. The docs guard checked step numbers, counts and branch state,
  not names. Now `oldNameProblems` (`scripts/lib/docs.ts`, run by `docs.test.ts` on every Markdown file in the root and
  `docs/`): a line naming DevQuest must say it is the past (renamed, until/since step, formerly, old, kept), the step
  logs (HISTORY, CHECKPOINT, PLAN) are exempt, and a dated record carries "> **Record, kept as written.**" near its top.
  `BRIEF.md` is kept (LAUNCH-READINESS cites its rules and budgets) with that banner and a new title; so are
  `00-discovery.md`, `01-legal-report.md`, `accuracy-review.md` and `05-quality-report.md`; `design-qa.md`'s finding
  says "the old name". `similarity-report.md` regenerated against today's sources: 3152 passages, 0 overlaps.

## Before launch, while the date is open (steps 162+, planned 2026-12-20)

The owner's decision: keep building from the content roadmap until a launch date is set. Each step leaves `main`
launch-ready (tests, docs guard, budgets), and each change a visitor can see gets a `[post]` entry in
`docs/HISTORY.md`: that list is what the launch campaign (kept outside the repository) takes in when the date is
set. Numbers in posts come from STATUS.md / the README's generated blocks at that moment. Order = value ÷ effort
(`docs/CONTENT_ROADMAP.md`, "Recommended order").

- [x] **162 · SRE and Platform practice exams (2026-12-20).** CONTENT_ROADMAP 3.1. `sre-practice` ("Site
  reliability engineering", 8 domains: services, performance, Kubernetes, observability, SLOs, incidents, on-call,
  chaos) and `platform-practice` ("Platform engineering", 8 domains: capacity, access, CI/CD, GitOps, Terraform,
  Crossplane, tenancy, golden paths); 6 tasks, 45 minutes, 66 % to pass; modelled on hands-on interviews (no
  certification, so no trademark line). `examPool` now reads a borrowing roadmap's branch lessons (any folder) and
  leaves out `WEB_UI_LESSONS`: practice exams test the command line, like the six before, and the web UIs stay in
  the lessons (`exams.test.ts` fails when a pooled mission points at the 🌐 Browser); the report's "open the lesson" link follows the domain's tasks.
  `PRACTICE_EXAM_COUNT` 6 → 8 (landing, README, STATUS, CATALOG). Both "Start here" guides list their exam; flag
  `interviews` = no trademark line (`examWording.test.ts`); e2e `exams.e2e.ts` sits the SRE exam and follows its links.
- [x] **163 · Linux System Administrator roadmap (2026-12-20).** CONTENT_ROADMAP 1.2. `linux` in `roadmaps.ts`: 19
  lessons borrowed from the DevOps folder in 9 branches over 5 tracks (theory; the shell; services, performance and
  scripts, users and cron, disks/LVM; web servers and HTTPS, routing, firewalls, DNS; Ansible), the build-a-server
  capstone and the LFCS-style exam. "Start here" `src/content/linux/guide/start.yaml` (one path through every lesson,
  the project and the exam; reading links taken from the lessons'). The map: Linux Isle at the top centre
  (`layout.ts`), new tokens `--dq-island-linux` (dark #7ea6f0 on #18233a, light #2d5bb5 on #dde6f7; the owner chose a
  new blue over reusing Base Camp's green; 379/379 contrast pairs pass), tone `linux` in the components, the achievement
  card and the share image `public/og/paths-linux.png` (42 prerendered pages). By the D2 rule (shared by 4 paths)
  `networking`, `performance` and `bash-scripting` moved to Base Camp. The lesson-request form lists the path.
  First load 284 → 285 kB.
- [x] **164 · Authored interview scenarios, engine (2026-12-20).** CONTENT_ROADMAP §5. Content
  `src/content/<roadmap>/interviews/*.yaml` (`id, title, role, roadmaps, minutes, xp, summary, opening, prompt,
  initialState, validator, par, solution, followUps[] (≥ 2, each with explain), rubric[] (≥ 3), debrief`; `assertScenario`
  in `schema.ts`). Engine `src/game/interviewScenario.ts`: the hands-on part is a free mission on MissionSession
  (`scenarioMission`), scored like an exam task (`scoreTask`: requirements met, a broken guard halves it) at 70 %, the
  follow-ups (one answer each, `QuestionView` mode `once`) at 30 %, pass 70 %; the clock shows the scenario's minutes
  and marks overtime without stopping; recorded as an interview (`scenario: true` never sets the replay's best time; no
  progress-format change). List: `virtual:interview-index` (`scripts/lesson-index.ts`), loader `src/content/interviews.ts`,
  both only in the Interview page's chunk. UI `ui/interview/ScenarioInterview.tsx` (brief with the opening line →
  hands-on → follow-ups → score, rubric, debrief, one solution); the Interview page lists the active path's scenarios
  above the random replay, open to everyone. First two, in `src/content/devops/interviews/`: `website-down` (Junior
  DevOps; nginx down after a config change and disabled at boot; DevOps, Linux, SRE, Cloud) and `crashloop`
  (Platform/SRE; a 2.0 release needs a renamed ConfigMap key; DevOps, SRE, Platform). Tests
  `content/interviews.test.ts` (catalog, each starts unsolved and its solution passes within par),
  `game/interviewScenario.test.ts`, e2e `interviews.e2e.ts`; CATALOG lists them. First load 285 → 286 kB (+146 bytes
  in the chunk map).
- [x] **165 · Interview scenarios, the rest of the first set (2026-12-20).** CONTENT_ROADMAP §5. Twelve more, 14 in
  all, every role with 2–3: Junior DevOps `build-red` (a secret that didn't move with the repository; `gh run rerun
  --failed`), `disk-full` (nightly dumps with their cleanup commented out; keep the 7 newest); Kubernetes
  administrator `pending-pods` (a cordon and a maintenance taint left over), `no-endpoints` (selector and
  targetPort), `crashloop` moved here from "Platform / SRE"; SRE `errors-after-deploy` (a hotfix that didn't help,
  so `undo --to-revision`), `alert-never-fires` (a selector that matches nothing, `for: 2h`); Platform
  `team-cant-deploy` (a quota without a LimitRange), `drift-in-production` (the drift is last night's fix: put it in
  Git before self-heal); Cloud `private-no-internet` (a NAT gateway without the route to it), `public-bucket` (close
  the exports, keep the website public); DevSecOps `leaked-key` (rotate first, then a shared gitleaks pre-commit
  config), `unsigned-image` (`cosign verify` against the release key, roll back to the signed release, sign
  nothing by hand). Not written: "postmortem timeline", "noisy neighbour" and "the bill tripled" (enough per role
  without them). The Interview page groups the cards by role (`byRole`, `ROLE_ORDER`); `parseScenario` fills the fake
  secrets like `parseLesson`; `interviews.test.ts` requires two scenarios per path and role. Simulator: apt's
  `Get:` lines show whole kB (they printed `3448.5499999999997 kB`). Similarity check: 3439 passages, 0 overlaps.
- [x] **166 · Policy as code (2026-12-20).** CONTENT_ROADMAP 2.3. Kyverno 1.13 on the kube core, `src/sim/kyverno/`
  (kube pack, `initialState.kyverno`): ClusterPolicy/Policy (`cpol`/`pol`, policy validation with "not simulated"
  for generate, verifyImages, foreach, CEL…), `pattern.ts` (validate patterns with the `(key)` `=(key)` `X(key)`
  `^(key)` `<(key)` anchors, wildcards, `!`, `|`, `&`, quantity comparisons; patchStrategicMerge with `+(key)` and
  conditions), `policy.ts` (match/exclude, autogen for pod controllers and CronJobs with the
  `autogen-controllers` annotation, `{{request.object…}}` variables, deny conditions, preconditions, Audit/Enforce
  and overrides), `index.ts` (mutating and validating webhooks on `registerAdmission`, Kyverno's default resource
  filters, `allowExistingViolations`, `emitWarning`, policy status, the background scan writing one
  PolicyReport/ClusterPolicyReport per resource and `PolicyViolation` events), `cli.ts` (`kyverno apply … --resource
  … [--audit-warn]`, `kyverno version`). The kube core's admission verdict gained `reason: 'Webhook'` (kubectl prints
  the webhook's own message; `create deployment` wraps it as kubectl does; FailedCreate events on ReplicaSets).
  Check `kyvernoResult` (a resource's report result for a policy/rule). Lesson 71 `policy-as-code` (DevOps
  Kubernetes track; Platform branch `pe-policy` and its "Start here"): Audit first and read the reports, fix the
  offenders then Enforce, defaults by mutation, a namespace exception, quiz, the-rollout-that-never-starts boss
  (autogen turned off: the Deployment is accepted, its pods are refused). Tests `sim/kyverno/kyverno.test.ts`.
- [x] **167 · DevSecOps roadmap (2026-12-20).** CONTENT_ROADMAP 1.1. Roadmap `devsecops` (DevSecOps Engineer, 33
  lessons: 32 borrowed — the shell, services, Git, containers, the Kubernetes chain to RBAC, observability, security,
  incident response, Vault + `vault-ui`, workload and runtime security, `policy-as-code`, GitHub Actions + `github-ui`,
  AWS fundamentals, `cl-iam` — and its own `security-in-ci` in `src/content/devsecops/`), the ship-the-shop capstone,
  the CKS practice exam and simulator, its own "Start here", the `leaked-key` and `unsigned-image` interviews. Island
  **DevSecOps Isle**, emerald tokens `--dq-island-devsecops` (dark #4fd1a5 on #133029, light #0f6b55 on #d3ece4, the
  owner's choice), middle of the left edge of the sea map; tone `devsecops` in components and the achievement card,
  share image `paths-devsecops.png`, the lesson-request form. Base Camp (lessons four paths share) grew from 12 to 20:
  the first five Kubernetes lessons, AWS fundamentals, observability and security. Lesson `security-in-ci`: a
  gitleaks job made a required check, a pull request that leaks a key (amend and force-push the branch; a fix in a new
  commit stays red), cosign signing in the Release workflow with the key in Actions secrets, a Kyverno `verifyImages`
  policy, quiz, "breach week" boss (an unsigned hotfix in production, a policy whose `imageReferences` matched
  nothing and was in Audit, `secrets` dropped from the branch rule). Simulator: Kyverno `verifyImages` with cosign
  public keys (`kyverno/verify.ts`: registry signatures of the bound host, refusal from the mutating webhook,
  `mutateDigest`, autogen, Audit results in reports, `kyverno apply`), the kubelet pulls `repo:tag@sha256:…`,
  `kubeRollout` accepts a digest-pinned image, `imageSigned` takes `{sha}` + `repo`; gitleaks also scans a detached
  HEAD (how CI checks out a pull request); cosign reads `COSIGN_PASSWORD` from a `VAR=value` prefix. M.
- [x] **168 · Jenkins simulator (2026-12-20).** CONTENT_ROADMAP 4.7. `src/sim/ci/jenkins/` (kube pack, like the other
  CI): `groovy.ts` (a Groovy subset: GStrings, closures, lists/maps and their common methods, `if`/`for`/`try`,
  Groovy's own exception texts), `declarative.ts` (the Declarative Pipeline model and its validator's messages,
  `WorkflowScript: L: … @ line L, column C.` with the caret), `run.ts` (builds on the existing runner machines as user
  `jenkins`: agents by label expression, `docker` agents, workspaces kept between builds (untracked files survive a
  checkout), Checkout SCM, `environment` + `credentials()`, `withCredentials`, masking and the Groovy-interpolation
  warning, `parameters`, `tools`, stages with `when` (incl. `beforeAgent`), nested and `parallel` stages, `options`
  retry/timeout, `post` conditions, ~35 steps, the `[Pipeline]` log as Jenkins prints it; a build without a free
  agent waits in the queue with Jenkins' reason and runs once a node fits), `jobs.ts` (queue, GitHub push trigger
  and `pollSCM`, multibranch indexing of branches and pull requests (`PR-1`), commit statuses
  `continuous-integration/jenkins/branch`/`pr-head` that `gh pr checks`, the PR page and branch protection read),
  `api.ts` + `http.ts` (REST API: `api/json`, `config.xml`, `build`/`buildWithParameters`, crumbs for password
  sessions, API tokens, `consoleText`, `wfapi/describe`, the linter endpoint), `cli.ts` (`java -jar
  jenkins-cli.jar`: build -s/-v/-p, console, jobs, nodes, credentials, `declarative-linter`), `xml.ts`, `seed.ts`
  (`initialState.jenkins`; exports `JENKINS_URL`/`JENKINS_USER_ID`/`JENKINS_API_TOKEN`). Checks `jenkinsBuild`,
  `jenkinsJob`, `jenkinsCredential`, `jenkinsNode`; sandbox preset `jenkins` (`/sandbox/jenkins`). Also: `set -x`
  traces command substitutions with `++` and no longer runs them twice; curl `--data-urlencode name@file`; GNU grep
  BRE anchors after `\|`. Tests `ci/jenkins/jenkins.test.ts`, `groovy.test.ts`. L.
- [x] **169 · Automation Server Console (2026-12-20).** The simulated Jenkins in the 🌐 Browser (bookmark of
  `state.jenkins.url`), labelled "Automation Server Console (simulated Jenkins)" in `config/consoles.ts`, no logo or
  mascot. Server side `ci/jenkins/web.ts` (routes, sign-in with a session cookie `JSESSIONID.…` through
  `j_spring_security_check`, log out, the lab login shown until the admin password changes, crumbs required for a
  session's POSTs, JSON form posts: `createItem`, `configSubmit` for pipelines and multibranch projects, node
  `toggleOffline`/`configSubmit`, credentials create/update (an empty secret keeps the stored one)/delete) and
  `ci/jenkins/pages.ts` (page models: dashboard with Build Queue and Build Executor Status, pipeline job with stage
  view, permalinks and build history, multibranch branches/pull requests and the scan log, build, console output
  with `#stage-<name>` anchors, Build with Parameters, Configure, New Item, Manage Jenkins, nodes, node, credentials,
  credential form); `http.ts` answers the UI's JSON calls and keeps curl/CLI behaviour. A running build is followed
  live (2 s of simulated time per step, Pause/Resume). Renderer `src/ui/browser/apps/jenkins/` (`jenkins.css`, `jk-`
  classes on tokens, side tasks become a drawer below 760 px). Builds now record their node. The About page's
  trademark list names Jenkins (LF Charities, Inc., from the Jenkins project's trademark page). Tests
  `ci/jenkins/web.test.ts`, e2e `jenkins.e2e.ts` (desktop + Pixel 7). M.
- [x] **170 · Jenkins lesson (2026-12-21).** CONTENT_ROADMAP 4.7. Lesson 72 `jenkins-pipelines` ("CI with Jenkins",
  `src/content/devops/72-jenkins.yaml`, prerequisite `ci-github-actions`): DevOps branch `cicd-jenkins` (delivery
  track) and the Platform roadmap's `pe-ci` branch, both "Start here" guides. Theory (controller, agents, labels,
  executors, jobs and multibranch projects, Declarative Pipeline sections, compile-time validation and the linter,
  credentials and masking, a table of "fails only on Jenkins" causes, the CLI and JSON API), a Learn section with
  real outputs, missions: a first Jenkinsfile linted and pushed (the multibranch project finds `main`), a build stuck
  on a label no agent has (guard: don't relabel the agent), a hard-coded token moved into a Secret text credential
  (free), `when { branch 'main' }` + `post { always { cleanWs() } }` with a feature branch that must skip Deploy,
  quiz, and the boss "the pipeline that only fails on Jenkins" (an unconfigured `node-18` tool, an agent left
  offline, a credential ID typo, a deploy script never committed). `/computer/api/json` lists the Built-In Node
  first, like Jenkins. The similarity check now also compares with `jenkins-infra/jenkins.io` (content CC BY-SA
  4.0; no overlap); accuracy report regenerated. M.
- [x] **171 · Distributed tracing (2026-12-21).** CONTENT_ROADMAP 2.1 + 4.3. Model: `obs/traces.ts` (trace specs in
  the observability stack next to series and logs, computed on demand: a span tree with own times and ±15 % jitter,
  phases by time, by a live predicate (`when`, recorded like series phases) or by trace number (`nth`, `only`), trace
  ids that decode back to (spec, n), 14 days kept; a log line can carry `{trace:i}`), `obs/traceql.ts` (TraceQL: spanset
  filters with scoped attributes and intrinsics, `&& || > >> < << ~`, pipelines with `count/avg/min/max/sum` and
  `select`; Tempo's parse errors; metrics functions and `by` say not simulated), `obs/tempo.ts` (Tempo 2.6: `/ready`,
  `/api/echo`, trace by id v1 and v2 in OTLP JSON, `/api/search`, tag names and values), `obs/otelcol.ts`
  (OpenTelemetry Collector contrib 0.114 as the service `otelcol-contrib`: config validation with the collector's own
  errors, `validate`, `components`, export status from receivers, processors (memory_limiter, batch,
  probabilistic_sampler), exporters (TLS, wrong port, own receiver, otlphttp path), "Exporting failed. Dropping data."
  in the journal; ingestion history, so a broken collector leaves a gap). Grafana: a Tempo data source (health,
  provisioning) and Explore for Tempo: TraceQL editor + search builder, the results table with matched spans, trace by
  id as a waterfall with span details (`ExploreTraces.tsx`). Checks `traceqlMatches` (a saved TraceQL query finds the
  reference's traces) and `tracesIngested`. Lesson `sre-tracing` ("Distributed tracing with Tempo",
  `src/content/sre/03-tracing.yaml`, prerequisite `loki-explore`, SRE branch `sre-tracing`, SRE "Start here"): which
  span is slow, a TraceQL query for failing fraud checks, the collector that drops everything (TLS), from a log line
  to its trace, quiz, and the boss "the slowdown nobody can see" (1 % sampling hides a release that resends to
  fraud-check; fix the sampler, find the version in the trace, roll back). The observability sandbox preset has Tempo,
  the collector and traces. The similarity check also compares with `grafana/tempo` and
  `open-telemetry/opentelemetry.io` (no overlap); accuracy report regenerated. L.

### Content plan, steps 172–187 (planned 2026-12-22)

Planned with the owner after step 171: more lessons, roadmaps, web UIs, exams and interview scenarios, ordered by
value ÷ effort (job relevance and the thinnest roadmaps first, then cheap reuse, then new simulators). Sizes: S ≈ one
session, M ≈ one long session, L = split if it grows. **Ask first** marks a step that needs an owner decision before it
starts (the session rules: rewriting lesson content, a design token, a progress-format change). Items not planned
here are parked in `docs/CONTENT_ROADMAP.md`, "Parked".

- [x] **172 · `kubectl debug`, `explain`, `diff`, `cp` (2026-12-22).** CONTENT_ROADMAP 2.2 + §6. Kube core:
  `cli/debug.ts` (ephemeral containers: `--target` shares the target's processes, PID 1 = its process line, its root
  at `/proc/1/root`; a command's output becomes the container's log, `ephemeralContainerStatuses`; `--copy-to` with
  `--container … -- CMD`, `--set-image`, `--share-processes`, `--same-node`, `--replace`, probes and labels dropped
  unless `--keep-*`; `debug node/NAME` = host namespaces, tolerations, the node at `/host`, its processes), `nodefs.ts`
  (a kubeadm node's machine files, or a synthesized kind node kept in `ks.nodeFs`: hosts, kubelet config, CRI logs
  under `/var/log/pods`; `registryHosts` = registries resolved only through a node's `/etc/hosts`, "no such host" pulls),
  `cli/cp.ts` (tar in the container, distroless refused), `cli/diff.ts` (dry-run admit, `diff -u -N` with
  LIVE/MERGED paths, exit 1 on changes), `explain.ts` + `cli/explaincmd.ts` (fields, types, `-required-` and own short
  descriptions for 10 kinds and ~60 types, `--recursive`). Images: `noShell` (distroless), `files`, `process`.
  initialState `kubeRegistries`, `kubeNodeFiles`. Lesson 73 `k8s-debugging` (DevOps Kubernetes track, also SRE and
  Platform; guided: no shell in the box, crashing before you can look (`--copy-to` + `kubectl cp`), know before you
  apply (`explain` + `diff`); free: only on one node; quiz; boss "the pod that won't talk"). CKA simulator task
  `cka-sim-debug` (19 tasks), CKAD `ckad-sim-debug-copy` (18). Tests: `kube/debug.test.ts`.
- [x] **173 · Interview scenarios, round 3** (CONTENT_ROADMAP §5; 2026-12-22). The three still open + one per path
  or tool added since step 165, + a third DevSecOps one (the six planned left DevSecOps at two): **21 scenarios**,
  every role and every path at least three (`interviews.test.ts`). New in `src/content/devops/interviews/`:
  `postmortem-timeline` (SRE: evidence in UTC and CET, a decoy deploy, time to detect and duration of impact),
  `noisy-neighbour` (Platform: an autoscaler with no ceiling starves another namespace; quota + HPA max),
  `bill-tripled` (Cloud: an untagged m5.4xlarge hides from the tag report; stop not terminate, orphaned volumes and
  Elastic IPs, a budget), `server-slow` (Junior DevOps, also Linux: load and I/O wait from overlapping backups, cron
  back to nightly + `flock -n`), `jenkins-only` "Green on my laptop, red on Jenkins" (Platform: a `*.json` ignore rule
  hides the lock file and a fixture), `p99-doubled` (SRE: a trace shows a refused cache call; a cost-saver scaled
  redis to zero through a copied `tier=dev` label), `privileged-pod` (DevSecOps: enforce restricted on prod, move a
  privileged log shipper to its own namespace). Simulator: `git status --ignored`, `git check-ignore [-v -n -q
  --no-index]` (rules keep their file and line); `kubectl label --dry-run=server|client` and the API server's
  warnings when a namespace gets a stricter `enforce` level (existing pods grouped by violations); the HPA applies a
  lowered `maxReplicas` at its next sync (the scale-down window no longer holds it above the maximum). Tests in
  `git.test.ts`, `cks.test.ts`.
- [x] **174 · LFCS-style exam simulator** (CONTENT_ROADMAP 3.2; 2026-12-22). `src/content/linux/exams/lfcs-sim.yaml`,
  "Linux system administrator — exam simulator": 120 minutes, pass at 67 %, **18 tasks** on the workstation (two empty
  disks) and four servers `web1`, `app1`, `ns1`, `mon1` (`ssh NAME` as `student`), five domains: Essential Commands 20
  (`find -perm`, tar archives, a script with exit codes, a log count), Users and Groups 15 (a team with a setgid share,
  command-limited sudo, offboarding), Operations Deployment 22 (a systemd timer, a failing service, `/etc/cron.d`,
  `sysctl.d`), Networking 23 (nginx site + `/api/` proxy, iptables with a source-limited port saved to `rules.v4`, BIND
  A + CNAME, sshd hardening), Storage 20 (a GPT partition mounted by UUID, LVM grown with `lvextend -r`, swap).
  Home roadmap Linux (its "Start here" lists it after DNS); DevOps (its LFCS path, after the practice exam) and Cloud
  (optional, after the LFCS practice exam) borrow it. Engine: an exam task may name a `host` instead of a `context`
  (its setup runs there as root; the task shows "on `web1`" with a copy-ssh button, the report the host, the banner the
  servers when there are no clusters). New check `commandResult` (runs a command line on a copy of the machine as a
  user: exit code, stdout and stderr regexes; nothing is kept). Simulator: **systemd timers** (`[Timer]` with
  `OnCalendar=` (`calendar.ts`: systemd's calendar events, normalized like `systemd-analyze`), `OnBootSec=`/
  `OnStartupSec=`, `OnActiveSec=`, `OnUnitActiveSec=`, `OnUnitInactiveSec=`, `Persistent=`, `Unit=`; a tick starts the
  unit at each elapse, catching up after a `sleep`), oneshot services that run a script (output in the journal,
  `RemainAfterExit=`), `systemctl list-timers [--all]`, `list-units --type=`, timer and oneshot status (`Trigger:`,
  `TriggeredBy:`), `systemd-analyze calendar [--iterations=N]`; `find -perm` (octal or symbolic, exact, `-` and `/`)
  and `-group`; `passwd -S`; cron replays up to a week after a long `sleep` (was two days). The exam wording test
  allows the LFCS's full name. Tests: `systemd/timers.test.ts`, `examSim.test.ts`, `text.test.ts`, `users.test.ts`;
  `examsims.test.ts` plays all 18 solutions and restores a machine exam. Known gaps: `chgrp`, `tar -j`, `chpasswd`,
  `/etc/shadow` are not simulated.
- [x] **175 · MLflow UI** (CONTENT_ROADMAP 4.1; 2026-12-22). The ninth console, "Experiment Tracking Console
  (simulated MLflow)" (`config/consoles.ts` id `mlflow`), served by every tracking server at `http://host:port/`.
  Routing: the real UI is a single-page app routed on the fragment (`/#/experiments/1`), so `browse()` now sends a
  page-model request's `#/…` route in the header `x-opsipelago-route` (`ROUTE_HEADER`); the server answers `/` with a
  page model (`sim/ml/web.ts`: experiment runs table with a metric and a param column each, search filter in MLflow's
  syntax with its error, sort by any column, Active/Deleted, Table/Chart; a run's Overview (details, description,
  params, metrics, tags, registered versions) and Artifacts (tree, preview, none for a pickle, *Register model* on a
  folder with an `MLmodel`); compare runs (params/metrics/tags side by side, *Show diff only*, a bar per run for each
  metric: runs log one value per metric, so no history line; parallel coordinates not simulated); the registry: models
  (search, latest version, aliases, tags), a model (description, tags, versions), a version (aliases with the "also used
  by version N" warning, tags, description, source run)); home = the experiment with the newest run. Buttons call
  `/ajax-api/2.0/mlflow/...` (the same handlers as `/api/...`). REST additions in `server.ts`: `experiments/create`,
  `runs/update`, `runs/set-tag`/`delete-tag`, `runs/delete`/`restore` (+ `run_view_type`), `registered-models/create`,
  `set-tag`/`delete-tag`, `model-versions/create` (source `runs:/…` or the artifact URI; refuses a folder with no
  `MLmodel`), `model-versions/set-tag`/`delete-tag`/`update`, `/get-artifact`; deleted runs leave `mlflow runs list`
  and the checks. Checks: `mlRun` + `tags`, `best` (holds the experiment's highest/lowest metric), `maxRuns`;
  `mlModel` + `description`, `modelTags`, `versionTags`, `fromRunParams`. Renderer `src/ui/browser/apps/mlflow/`
  (`mlflow.css` on tokens, sidebar behind a menu below 760 px). Lesson 15 `mlflow-ui` "MLflow in the browser" (branch
  `experiment-tracking-ui`, ML roadmap, prerequisite `ml-experiment-tracking`, listed in the ML "Start here" MLOps
  path and in `WEB_UI_LESSONS`): tag the best run, delete the typo runs by search, register + `@champion`, why
  tonight's run scored lower (compare), quiz, boss "the champion nobody validated" (register the never-registered best
  run as version 4, move the alias, approve/reject tags). Sandbox preset `mlflow`. Tests: `ml/web.test.ts`, the preset,
  e2e `lessons.e2e.ts` (first mission + boss). The light catalog budget in `catalog.test.ts` is now 60 000 characters.
- [x] **176 · ML Engineer part 2, notebook missions** (CONTENT_ROADMAP 1.5, first half; 2026-12-22; the owner said
  start after the ask). 18 notebook missions with `pyCheck` checks, three per lesson (two guided before the existing
  knowledge check, one free after it); theory text and quizzes unchanged. NumPy: standardise columns by broadcasting,
  boolean masks, a linear model's predictions and MSE by hand. pandas: de-duplicate then fill with the median (the
  order changes the median), a left join with an unmatched customer, weekday features from timestamps. Statistics:
  mean vs median with an outlier, a two-proportion z-test (`math.erfc`, no SciPy import), Bayes' rule for a "95 %"
  fraud screen checked by simulation. scikit-learn models (breast cancer, stratified split): a DummyClassifier
  baseline vs a scaled LogisticRegression Pipeline, a deep vs a depth-4 tree, a random forest and its top feature.
  Evaluation: a confusion matrix by hand, 5-fold cross-validation then one test score, the highest threshold with
  recall ≥ 0.9. Feature engineering: one-hot vs ordinal, a median imputer fitted on the training data only, a
  ColumnTransformer pipeline with missing values and an unseen category. Prerequisites form a tree (fewest new locks):
  NumPy, pandas and scikit-learn models ← `ml-python-basics`; statistics ← NumPy; evaluation and feature engineering ←
  scikit-learn models. The ML "Start here": the LLM path adds `ml-sklearn-models` before evaluation; the intro and
  "how it works" say which lessons have notebooks and that their quizzes open with the lesson. Every expected value
  was computed with the self-hosted Pyodide; `notebooks.test.ts` plays all 18. The light catalog budget is 63 000.
- [x] **177 · MLOps capstone** (CONTENT_ROADMAP 1.5, second half; 2026-12-22): train → track in MLflow → register →
  serve in a container → a drift alert in Prometheus → retrain and promote, on one machine. The capstone `mlops`
  ("Train, ship and watch a model", `src/content/ml-engineer/capstones/mlops.yaml`, the ML roadmap's first project, at
  the end of the ML "Start here" MLOps path): two tracked runs (C 1.0 and 0.1) → the `champion` alias on the better
  one → `mlflow models build-docker` from `@champion`, the container `churn` on 5001 scoring last week → a
  `churn-model` scrape job and a `ModelFeatureDrift` rule (`for: 2m`) that fires after the price change's traffic →
  retrain on the labelled week, champion v3, rebuild, replace, replay: the alert resolves. Simulator: Prometheus
  now **really scrapes** a target no metric model describes (`src/sim/obs/scrape.ts`: over the curl HTTP stack, at
  most once per scrape interval when Prometheus is consulted, each scrape's values holding until the next, kept in
  `state.obs.scrapes`; `up`, the Target health page and `/api/v1/targets` follow it, with Prometheus' own
  connection-refused error; remote names that never answered stay "unknown" as before); `observability.config`
  replaces the default prometheus.yml. Tests: `scrape.test.ts` (exposition parsing, a drift alert pending → firing
  from a real model server, DOWN and resolved when it goes away, range history) and `capstones.test.ts`.
- [x] **178 · PostgreSQL depth** (2026-12-22; simulator only; CONTENT_ROADMAP §7.2). `JOIN`, `GROUP BY`/`HAVING`, aliases,
  `EXPLAIN` with sequential vs index scans, `CREATE INDEX CONCURRENTLY`, `pg_stat_activity`/`pg_locks`, a lock wait
  that blocks, then streaming replication between two machines (`pg_basebackup`, `standby.signal`,
  `primary_conninfo`, replication slots, `pg_stat_replication` lag, `pg_ctl promote`). Existing missions must play
  unchanged. L. **Done:** new modules in `src/sim/pg/`: `expr.ts` (expressions, scopes and PostgreSQL's column errors:
  ambiguous, missing FROM-clause entry, the alias hint, GROUP BY; aggregates, CASE, casts, date/size functions),
  `select.ts` (inner/left/right/full/cross joins, `USING`, `generate_series`, GROUP BY/HAVING, DISTINCT, ORDER BY by
  alias or position, OFFSET/LIMIT; `INSERT ... SELECT`; system views registry), `plan.ts` (`EXPLAIN [ANALYZE]` with
  PostgreSQL's cost model: Seq/Index/Bitmap scans, Hash Join, Nested Loop with an inner index scan, HashAggregate,
  Sort, Limit; scan counters), `indexes.ts` (CREATE [UNIQUE] INDEX [CONCURRENTLY] [IF NOT EXISTS], DROP INDEX, UNIQUE
  constraints, an INVALID index after a failed concurrent build, `pg_indexes`, `pg_stat_user_indexes/tables`, size
  functions, `\d`/`\di`, pg_dump), `locks.ts` (backends, the lock conflict matrix, a queue of waiters, `LOCK TABLE`,
  `lock_timeout`/`statement_timeout`, `pg_stat_activity`, `pg_locks`, `pg_blocking_pids`,
  `pg_terminate_backend`/`pg_cancel_backend`; seeded sessions `postgres[].sessions` that hold or wait for locks and
  run their statement once granted), `txn.ts` (BEGIN/COMMIT/ROLLBACK, aborted transactions), `replication.ts`
  (`pg_basebackup -R -C -S`, `standby.signal`, `primary_conninfo` in postgresql.auto.conf, `replication` lines in
  pg_hba.conf and `REPLICATION` roles, a read-only standby that streams from its primary, slots that keep WAL,
  `pg_stat_replication` with replay lag, `pg_stat_wal_receiver`, `pg_wal_replay_pause/resume`, promotion by
  `pg_ctl promote` (by its full path, not as root), `pg_ctlcluster 16 main promote` or `pg_promote()`, a new
  timeline). The data directory `/var/lib/postgresql/16/main` is real files whose ownership and mode the server
  checks at start; `psql -x`/`\x`; programs outside `$PATH` run by their full path (`CommandDef.path`). Tests:
  `src/sim/pg/depth.test.ts`; every existing PostgreSQL mission, capstone and exam task plays unchanged.
- [x] **179 · Database Reliability Engineer roadmap** (2026-12-22; CONTENT_ROADMAP 1.3). Two own lessons: *replication and
  failover* (a replica, a broken primary, promote, point the app at the new primary) and *migrations without
  downtime* (expand/contract, a migration that locks a table, `CONCURRENTLY`, a backfill in batches), borrowing
  PostgreSQL, Kafka, RDS, storage/LVM, backups, observability, on-call. **Ask first:** its island colour is a new
  design token. M. **Done:** the owner chose **Orchid** (`--dq-island-dbre` `#e48ae0` on `#351a34` dark, `#9c2f97` on
  `#f3dcf2` light; contrast 407/407 pairs pass). Roadmap `dbre` (36 lessons, 34 borrowed: the Linux track to
  firewalls, `storage-lvm`, `database-ops`, `kafka`, AWS fundamentals + `cl-vpc` + `cl-rds`, Docker basics, three
  Kubernetes lessons + `k8s-storage`, observability + `grafana-dashboards`, `sre-slos`, `sre-oncall`, security,
  incident response, five theory lessons; the build-a-server and three-tier capstones, the LFCS and AWS practice
  exams, the LFCS simulator), island **Database Isle** in the middle of the right edge of the sea map, its own
  "Start here" (`src/content/dbre/guide/start.yaml`), three interviews (`disk-full`, `server-slow`,
  `postmortem-timeline`) list it; it made `incident-response` a Base Camp lesson. Lessons in `src/content/dbre/`:
  `dbre-replication` (a standby with `pg_basebackup` and a slot, an abandoned slot holding 1.9 GB of WAL +
  `max_slot_wal_keep_size`, failover when the primary is down: promote, listen/pg_hba on the new primary, the app's
  env file, quiz, boss "the replica nobody watched": a rotated replicator password and a wrong pg_hba address after a
  re-IP, fixed with reloads) and `dbre-migrations` (the lock queue behind a forgotten `idle in transaction`
  report, `CREATE INDEX CONCURRENTLY` with `EXPLAIN` before/after, expand for a rename, a 100k-row backfill under
  `statement_timeout = 1s` in batches, quiz, boss "the constraint that half-failed": an INVALID unique index, a
  two-hour-old psql session blocking `DROP INDEX CONCURRENTLY`, duplicates to resolve by their orders). Simulator:
  writes reach standbys at once (`walHooks` in `pg/txn.ts`); a reload re-reads postgresql.conf and
  postgresql.auto.conf (changed, restart-only and removed settings logged as PostgreSQL does; `pgReloadHooks`), and a
  standby's walreceiver restarts on a changed `primary_conninfo`/`primary_slot_name`, logging each failed retry;
  `statement_timeout` also cancels large `UPDATE`/`DELETE` (0.02 ms per row) and rolls them back; `pg_index`
  (`indisvalid`, `indisunique`, ...), `'index'::regclass` and `'x'::regclass::oid`; `DROP INDEX CONCURRENTLY` waits
  for open transactions on the table; checks connect after a standby has synced; `machines[].downAfterSetup` (a
  machine is prepared by the setup, then down when the mission starts). Path share card: the headline "Database
  Reliability" (`PATH_HEADLINES` in `scripts/lib/og.ts`: the full title takes three lines at any size). SQL
  keywords `SET`/`DROP`/`EXPLAIN`/`UPDATE`/`INSERT`/`DELETE` count as cheatsheet snippets. Tests:
  `src/sim/pg/depth.test.ts` (reload, statement_timeout, invalid indexes, walreceiver retries, `downAfterSetup`);
  every mission is played by `content.test.ts`; the migrations boss was also played in the browser.
- [x] **180 · Database console** (2026-12-22; CONTENT_ROADMAP 4.6), "Database Console (simulated PostgreSQL)": a query editor
  with results, `EXPLAIN` as a plan tree, roles and grants, active sessions with "cancel"/"terminate". Web-UI lesson
  on the DBRE path, its boss "the query that locks checkout". M. **Done:** the console simulates **pgAdmin 4** (8.14,
  server mode), the tool teams run for this, so the label is "Database Console (simulated pgAdmin 4)", footer "Not
  affiliated with the pgAdmin Development Team or the PostgreSQL Community Association." Simulator `src/sim/pgadmin/`:
  apt package `pgadmin4-web` (needs apache2), `/usr/pgadmin4/bin/setup-web.sh` (root; `PGADMIN_SETUP_EMAIL`/
  `PGADMIN_SETUP_PASSWORD` + `--yes`, pgAdmin's own validation messages; creates the config database, enables the
  Apache conf, restarts Apache), then `http://localhost/pgadmin4` through Apache (`appHandlers` may now decline a
  request so Apache still serves its own files). Sign-in with a pgAdmin account, servers registered with saved
  passwords, every action a real libpq connection from the workstation (`pg_hba.conf` and privileges apply;
  `application_name` `pgAdmin 4 - DB:<db>` / `pgAdmin 4 - CONN:<n>`): Object Explorer (databases, tables with
  Properties/SQL/Statistics, roles), the server Dashboard (sessions with Cancel and Terminate through
  `pg_cancel_backend`/`pg_terminate_backend`, locks), the Query Tool (Data Output, Messages in pgAdmin's wording,
  Explain/Explain Analyze as a plan tree, Query History, Auto commit and Auto rollback, Commit/Rollback, closing an
  open transaction asks), Create Login/Group Role and the Grant Wizard with their SQL previews, Preferences (the Query
  Tool defaults). PostgreSQL: **ROLLBACK really undoes** an explicit transaction (`Backend.undo` snapshots in
  `pg/txn.ts`), and so do terminate and disconnect; a failing statement outside a transaction leaves nothing behind;
  `has_table_privilege`, `pg_roles`; `CREATE ROLE` takes `BYPASSRLS`, `CONNECTION LIMIT`, `VALID UNTIL`. Checks
  `pgadminServer`, `pgadminPref`; `initialState.pgadmin` (installs and sets up pgAdmin, servers, preferences);
  sandbox preset `pgadmin`. Lesson `pgadmin-ui` (DBRE branch `dbre-console`, after `dbre-migrations`; a web-UI lesson,
  so not in practice exams): install + register a server, Explain → the missing index, a read-only `reporting` login
  through the Grant Wizard (a guard fails it on any write privilege), cancel (not terminate) a BI tool's runaway report,
  quiz, boss "the query that locks checkout": a colleague's Query Tool with auto-commit off left `ALTER TABLE orders
  ADD COLUMN gift_note` uncommitted through lunch; terminate it (its column goes too), add the column again, set the
  Preferences default back on. Renderer `src/ui/browser/apps/pgadmin/` (tokens only, phone layout with an Object
  Explorer drawer). Tests: `src/sim/pgadmin/web.test.ts`, three new tests in `pg/depth.test.ts`, e2e
  `e2e/pgadmin.e2e.ts` (desktop + phone) and the boss in `lessons.e2e.ts`; screens checked at phone and desktop width
  in both themes.
- [x] **181 · SRE "incident week" capstone** (2026-12-22; CONTENT_ROADMAP §7.1 #3; SRE has no capstone of its own). Five days on
  one platform: a noisy alert to tune, a slow endpoint found in traces, a bad deploy rolled back, an SLO burn-rate
  page, the postmortem. Uses metrics, logs, traces, Grafana Alerting and Argo CD together. L. **Done:** project
  `incident-week`, "A week on call" (`src/content/sre/capstones/incident-week.yaml`, the SRE roadmap's own, in its
  "Start here" after `sre-oncall`). One machine: a kind cluster where Argo CD deploys `shop` (checkout, catalog,
  reviews) from `acme/shop-deploy` with auto-sync, prune and self-heal; Prometheus, Loki, Tempo; Grafana with the
  three data sources, the `oncall` email contact point and two rules evaluated over the previous 6 hours.
  *Monday*: `Checkout latency` paged ten times overnight on 90-second blips; give it a 10-minute pending period
  without pausing it. *Tuesday*: product pages slow (p99 2.6 s); a TraceQL query for the slow `reviews` span
  saved to a file (`traceqlMatches`), and 3 replicas through Git, since self-heal undoes `kubectl scale`.
  *Wednesday*: the release bot ships catalog 2.4.0 through Git; `Catalog errors` pages; the logs show a missing
  column; `git pull` + `git revert` + push, Argo CD syncs, the alert resolves (guards: auto-sync and self-heal stay
  on). *Thursday*: 5 % of checkouts fail (an upstream timing out, named in the logs) and nothing pages; a
  multi-window burn-rate rule (1 h and 5 m burn over 14.4, Math `$A > 14.4 && $B > 14.4`) that fires and mails
  `oncall`. *Friday*: the postmortem of Wednesday (impact %, detection, three times, root cause 2.4.0, two action
  items). Each day starts from a hidden setup (marker files in `/var/lib/lab/` that the models' `fileContains`
  predicates read, a release commit, `sleep`). Simulator fixes found on the way: Prometheus's `/api/v1/query` now
  evaluates at its `time` parameter (Grafana's replayed rule history had evaluated every past minute at
  "now"); model predicates are recorded on every cluster controller step (`observePreds`), so a rollout during a
  `sleep` changes metrics, logs and traces from when it happened, not from the next query; Grafana's emails carry
  the time the Alertmanager sent them; `deploymentScaled` takes `min`. Tests: `capstones.test.ts` plays all five
  days with a save and restore after each; `obs.test.ts` (instant `time`, a rollout during a sleep, `min`),
  `alerting.test.ts` (mail dates); e2e: Monday played in Grafana's rule editor (`grafana-alerting.e2e.ts`). The
  SRE path gains no lesson: Wednesday's hints give the GitOps commands, and the guide points to the DevOps lesson
  *GitOps with Argo CD* (shared progress).
- [x] **182 · Observability practice exam** (2026-12-22; CONTENT_ROADMAP 3.4). PromQL, LogQL, TraceQL, alert rules and
  recording rules, multiple choice + hands-on tasks drawn from the observability lessons; on SRE and DevOps. S.
  **Done:** practice exam `observability` (home SRE, borrowed by DevOps; 45 minutes, pass 66 %, 200 XP): 5 hands-on
  tasks from the domains Observability, SLOs & Error Budgets and Distributed Tracing, then 10 multiple-choice
  questions. Practice exams can now ask questions: `ExamDef.questions` draws `single` and `multi` questions from the
  knowledge checks of the exam's branches (web-UI lessons included: a question needs no machine), spread over the
  domains with the sitting's seed (`quizPool`, `pickQuestions`); a question weighs `QUESTION_WEIGHT` (12) against a
  task's mission XP, and counts only with every right option and no other (`scoreQuestion`). `ExamDef.webMissions`
  lets terminal-playable missions of a web-UI lesson into the pool (`tr-traceql`, `tr-collector`, `tr-logs` from
  the tracing lesson). The sitting shows questions as dashed numbered buttons with radio buttons or checkboxes and no
  machine; the finish dialog counts unanswered questions; the report says "tasks and questions". In both paths'
  "Start here" (SRE after the SLO lesson; DevOps after Grafana dashboards, noting that some tasks come from SRE
  lessons). Tests: `exams.test.ts` (pool, questions per seed and domain, scoring), e2e `exams.e2e.ts` (a sitting with
  questions, desktop and phone).
- [x] **183 · Alertmanager UI** (2026-12-22; CONTENT_ROADMAP 4.2) on the existing Prometheus alerting: alerts grouped by
  receiver, silences (new, expire, matchers preview), status and config. A Prometheus-stack lesson to go with it
  (routing tree, inhibition, a silence that matched too much). S–M.
  **Done:** Alertmanager is a real engine now (`sim/obs/alertmanager/`, it replaced the silence stub in
  `prometheus.ts`): `config.ts` parses `alertmanager.yml` with Alertmanager's own errors (unknown fields, undefined
  receivers, missing SMTP settings, bad durations and URLs), the routing tree (first matching child, `continue`,
  inherited `group_by`/timings) and `amtool`'s tree drawing; `engine.ts` receives what Prometheus sends every 15 s
  (only when the `alerting:` targets Prometheus last loaded point at :9093; `FiredAt` as the start), groups alerts per
  route, flushes after `group_wait`/`group_interval`/`repeat_interval`, mutes silenced and inhibited alerts (`equal`
  labels), and notifies by email (the local MTA; `smtp_require_tls` defaults to true and fails against it) and webhook
  (version-4 payload), failures in the journal (`Notify for alerts failed`); a reload rebuilds the groups and keeps
  the old config when the file is bad, a restart forgets alerts but not silences. `api.ts` = API v2 (alerts with
  filters, groups, silences with their validation, receivers, status, `/-/reload`); `amtool.ts` = `check-config`,
  `config show`, `config routes show/test`, `alert query/add`, `silence add/query/expire`. The web UI
  (`web.ts`, renderer `ui/browser/apps/alertmanager/`, "Alert Routing Console"): Alerts (filter, receiver, Silenced and
  Inhibited, groups, Silence button), Silences (Active/Pending/Expired, Edit/Recreate, Expire), New Silence with
  Preview Alerts, a silence's page with its affected alerts, Status with the running config. Starting state
  `observability.alertmanager` and `webhookReceiver`; checks `amRoute`, `amAlert`, `amSilence`, `amNotified`. Lesson
  74 `alertmanager-ui` (DevOps branch `alertmanager-ui`, SRE Observability branch; a web-UI lesson): a team route
  for the DBAs, an inhibit rule with `equal`, a maintenance silence made in the browser with Preview Alerts, the
  over-broad silence narrowed with Edit, a quiz, and the boss "the night the DBAs slept" (Prometheus sending to the
  wrong port, a route without `continue`, an inhibit rule without `equal`). In both "Start here" guides. Tests:
  `alertmanager.test.ts`, e2e `lessons.e2e.ts` (the two browser missions); the similarity check now also compares with
  Alertmanager's own docs. Also: the "How a lesson works" toggle of the "Start here" pages is 44 px tall on phones
  (it was 28 px; the a11y e2e test caught it).
- [x] **184 · certbot for nginx** (2026-12-23; CONTENT_ROADMAP 2.4): `certbot --nginx`, `certonly --webroot`, `renew
  --dry-run`, the systemd timer, rate limits on the simulated Let's Encrypt; missions added to `https-nginx` or a
  short lesson after it. S.
  **Done:** a short lesson after `https-nginx`, so that lesson's mission numbers stay as they are. The simulated
  Let's Encrypt moved to `sim/security/acmeca.ts` (production and staging CAs, ISRG Root X1, an intermediate), shared
  by cert-manager and certbot. `sim/certbot/` (ops pack; apt packages `certbot`, `python3-certbot`,
  `python3-certbot-nginx`, certbot 2.9.0): `challenge.ts` validates HTTP-01 the way the CA does, from the internet
  (public DNS only, the server's public address from the new `initialState.publicIp` or a machine's, ufw and iptables
  for port 80 from `198.51.100.7`, redirects followed to HTTPS, Boulder's `Type: dns/connection/unauthorized`
  details) and keeps the rate limits (5 failed validations per name per hour, 5 duplicate certificates per week; far
  higher on staging); `lineage.ts` = accounts, `archive/` versions with `live/` symlinks, `renewal/<name>.conf`
  re-read on each renewal; `nginx.ts` = the nginx authenticator (answers the token through a hook in nginx's handler)
  and installer (finds the block by `server_name`, adds the `# managed by Certbot` lines and the redirect block with
  `if ($host = …)`, which nginx's parser now accepts, tests and reloads, restores the files on failure); `cli.ts` =
  `run`/`certonly`/`renew`/`certificates`/`delete`/`install`, webroot/nginx/standalone, `--dry-run`/`--staging`,
  deploy/pre/post hooks and `renewal-hooks/deploy/`, the log in `/var/log/letsencrypt/`. `certbot.timer` (twice a
  day) runs `certbot -q renew` into the journal. `openssl s_client` now picks the certificate by SNI and prints it.
  Checks `certbotCert` (names, days left, staging, renewals that reload nginx) and `tlsServed` (the certificate nginx
  presents matches a file). Lesson 75 `letsencrypt` (DevOps branch `letsencrypt`, Linux roadmap `lx-web`, both
  "Start here" guides): a webroot certificate after a dry run, `certbot --nginx` after fixing `server_name` (then
  `certbot install`), a renewal that never reached nginx (deploy hook), a quiz, and the boss "expired on a Sunday"
  (port 80 closed by ufw, a moved webroot, no reload). Tests: `certbot.test.ts`; the similarity check also compares
  with certbot's and Let's Encrypt's docs.
- [x] **185 · Cloud ops exam simulator** (2026-12-23; CONTENT_ROADMAP 3.5; the Cloud path had no simulator): IAM, VPC and
  routing, ALB + Auto Scaling, RDS, alarms and Lambda, cost, in the CLI and the console. M.
  **Done:** `src/content/cloud/exams/cloud-ops-sim.yaml` ("Cloud operations — exam simulator", modelled on AWS SysOps
  Administrator, 2 h, pass 70 %, 12 weighted tasks in one mock account from the workstation: a `DeployArtifacts` policy
  for a CI user, a console login with a reset plus an `auditor` role, a NAT gateway for a private subnet, a database tier
  by source security group, an ALB with two faults (health path, security group), target tracking on an Auto Scaling
  group, a production RDS instance (private, Multi-AZ, backups, deletion protection), a snapshot restore, an SNS email
  alarm, an EventBridge schedule for a Lambda, legacy volumes and Elastic IPs plus a budget, a public bucket closed with
  Block Public Access). Every task names its resources, so solutions find IDs by name or tag. The sitting's banner says
  the AWS Console is in the 🌐 Browser, and mentions `~/answers/` only when a task uses it. The Cloud roadmap
  shows it first (its own folder), and the Cloud "Start here" puts it after the AWS practice exam. To keep the first-load
  budget, capstone and exam-simulator summaries moved to `virtual:extras-summaries` (`src/content/summaries.ts`): first
  load 300 → 297 kB. Tests: `examsims.test.ts` (solutions in order; a saved sitting of an AWS-only exam keeps the
  account), `examWording.test.ts` (simulators may be modelled on AWS), e2e `examsim.e2e.ts` (the AWS Console signs in
  during a sitting, desktop and phone).
- [x] **186 · Terraform exam simulator** (CONTENT_ROADMAP 3.3): state moves and imports, modules, workspaces,
  `-replace`, drift, a broken backend. On DevOps, Cloud, Platform. M.
  **Done:** the Terraform simulator gained workspaces (`terraform workspace show/list/new/select/delete`, `TF_WORKSPACE`,
  `terraform.workspace`; local states in `terraform.tfstate.d/<ws>/`, S3 under `env:/<ws>/`, `sim/terraform/workspace.ts`),
  `moved` and `import` blocks (applied to a copy of the prior state before planning, "has moved to" / "will be imported"
  in the plan, "N imported" after an apply, `sim/terraform/refactor.ts`), `-refresh-only`, `-target` (with its
  dependencies; outputs kept, Terraform's warnings), `state mv` of whole modules and resources, and `lifecycle`
  arguments no longer read as references; checks `tfState`/`tfNoChanges` take `workspace`. `terraform-sim`
  (`src/content/devops/exams/terraform-sim.yaml`, modelled on Terraform Associate, HashiCorp trademark line): 12 tasks,
  2 h, pass 70 %, each in its own directory under `~/exam/`: tfvars + validation + a splat output, a configuration that
  fails `fmt -check`/`validate`, a backend with a wrong bucket and a local → S3 migration, a stale S3 lock
  (`force-unlock`), two buckets moved into a module with `moved` blocks, an import of a hand-made bucket and security
  group, drift (keep a console tag, recreate a deleted bucket), `-replace`, a `staging` workspace, `for_each` + a `for`
  output, `prevent_destroy` + `ignore_changes`, data sources. Home DevOps, borrowed by Cloud and Platform, in all three
  "Start here" guides; the sitting's terminal greeting names the `~/exam/` directories; e2e in `examsim.e2e.ts`;
  `refactor.test.ts` (simulator) and `examsims.test.ts` (the solutions in order, no task undoing another).
- [x] **187 · Junior / career-changer roadmap** (CONTENT_ROADMAP 1.4): Base Camp lessons in a gentler order + one
  orientation lesson (how a team ships software, tickets, on-call etiquette, asking for help), quiz-heavy.
  **Ask first:** island colour (a design token). S.
  **Done:** the owner chose no new island and no new token: Base Camp is the Junior path's island. Roadmap `junior`
  ("Junior / Career changer", 🌱, `island: false`: no island on the sea, not counted by `baseCampIds`, `ISLAND_NAMES`
  "Base Camp", tone `basecamp`; the map's path chip reads "Junior" and Base Camp's "Open the full trail" opens
  `/map/junior` while it is active) with four tracks (Week 1: Orientation, Month 1: The server, Month 2: Containers &
  cloud, Month 3: On call), 22 lessons: its own `first-job` (`src/content/junior/01-first-job.yaml`, theory-only, 5 quizzes
  with order/multi/text questions: how a change ships, tickets and asking for help, on-call etiquette, working near
  production and blameless postmortems, the first 90 days) + the 21 Base Camp lessons, theory before the hands-on
  lessons that use it and the deeper Kubernetes lessons last; the build-a-server capstone and the LFCS practice exam;
  the disk-full, server-slow and website-down interviews; its "Start here" (`src/content/junior/guide/start.yaml`).
  `first-job` is also on DevOps (branch `first-job`), SRE, Platform, Cloud, Linux, DevSecOps and Database Reliability
  (their concepts branches and guides; on DevOps after the shell lessons, which the landing's "first 30 minutes"
  shows), so it is the first Base Camp lesson. The lesson index groups rows by folder and sends `NN-<id>.yaml` file
  names as NN (−2 kB on the first load: 298 kB). Issue form, share image `paths-junior.png`, e2e in `map.e2e.ts`.

Recommended order: as numbered. 172–174 finish the gaps a job interview asks about first (debugging pods, the
interview scenarios, the LFCS simulator); 175–177 lift the thinnest path (ML); 178–180 add a new role on the
deepest new simulator; 181–187 fill exams and smaller lessons.

### Content plan, steps 188–197 (planned 2026-12-23)

Planned after step 187 (Checkpoint 16) from the open rows of `docs/CONTENT_ROADMAP.md`, in the same order of value ÷
effort. **Friend-test fixes come first** whenever the results arrive: they take the next step number and push the
rest down. Sizes and **Ask first** as above.

- [x] **188 · First-load headroom** (S): the first load is 298 of 300 kB, so the next path or group of lessons would
  break the budget. Move what the first render doesn't need off it: track and roadmap descriptions (only the skill tree,
  the path pages and Start here show them) into a chunk of their own, and mission titles out of the lesson index if
  the shell doesn't draw them. Target: at least 8 kB of room, nothing a learner sees changes; `check:bundle`, the e2e
  suite and `npm run bundle-report` before and after.
  **Done:** 298 → 291 kB (97 → 96 kB gzip), 9 kB of room; nothing a learner sees changed (`docs/CATALOG.md` is
  byte-for-byte the same). `roadmaps.ts` writes its 47 tracks and 180 branches with two helpers, `t(id, title)` and
  `b(id, title, icon, track, lessons?)`, instead of object literals (the repeated keys were ~5 kB of the first load),
  and the track descriptions moved to `src/game/trackTexts.ts`, which only the skill tree (a page loaded on demand)
  and the catalog script import (~2 kB); `library.test.ts` checks that every track has exactly one description and
  that track ids are unique. Mission titles stay in the lesson index: the target was met without touching it.
- [x] **189 · Git on the Junior path** (S): the three Git lessons (`git-basics`, `git-branching`, `git-remotes`) in
  the Junior path's Month 1, after the shell, with a guide note on pull requests (the orientation lesson's loop).
  Checks that Base Camp doesn't change (the Junior path doesn't count) and that the guide still unlocks in order.
  **Done:** a branch `jr-git` (Git, Month 1) right after The Shell holds `git-basics`, `git-branching` and
  `git-remotes`, so the Junior path has 25 lessons. The Junior guide takes them after `text-processing`, with a note on
  `git-basics` and one on `git-remotes` (a pushed branch reviewed as a pull request: the first lesson's loop by hand);
  Month 1's reading adds Pro Git and its track text names Git. `archipelago.test.ts` checks the Junior path is Base
  Camp plus the Git lessons and that none of them became a Base Camp lesson; `guide.test.ts` keeps the order.
- [x] **190 · "The slow database" capstone** (CONTENT_ROADMAP 1.3, still open): a DBRE project on one machine across
  stages: find the slow query with `pg_stat_activity` and `EXPLAIN ANALYZE`, an index built `CONCURRENTLY`, a lock queue
  behind a migration, a standby that fell behind, a postmortem. On DBRE, borrowed by SRE. M.
  **Done:** project `slow-database` (`src/content/dbre/capstones/slow-database.yaml`), in the DBRE "Start here" after
  `pgadmin-ui` and in SRE's after `incident-week`. One day on a primary `db1` and its standby `db2`: *09:00* the
  statement six web connections share, its `EXPLAIN ANALYZE` saved as evidence; *09:40* an index on `customer_id` built
  `CONCURRENTLY` (checked in db1's log) and the new plan; *14:00* a migration and the checkouts queued behind an export
  left idle in transaction, then `idle_in_transaction_session_timeout` and a `lock_timeout` in the migration file;
  *16:00* the standby "streaming" but paused since last night's export, so without the new orders or the index: resume,
  and a `replica-lag` script for monitoring; *17:00* the postmortem. No dead ends: a plain index can be rebuilt, an
  ended migration run by hand, a promoted standby rebuilt (tested). Engine: a capstone stage may carry `postgres` (as
  `initialState.postgres`: SQL and client sessions that appear when the stage starts). Simulator: `log_statement`
  (`ddl`/`mod`/`all`) writes statements to the server log, and `pg_wal_replay_pause()` logs "recovery has paused" with
  its hint. All five stages played in a browser at phone and desktop width, both themes; e2e `pgadmin.e2e.ts` (the lock
  queue, before and after a reload). The similarity check (17 of 17 sources) flags nothing; its report and the accuracy
  report are left for the merge.
- [x] **191 · Redis** (CONTENT_ROADMAP 2.5): a small server in `sim/redis/` like `pg/` (`redis-server` with
  `redis.conf` at start, `redis-cli`: strings, TTLs, lists, hashes, `INFO`, `CONFIG`, RDB/AOF persistence, `maxmemory`
  and eviction policies, a replica); lesson `redis` (cache with TTLs, a full cache evicting the wrong keys, persistence
  after a restart, quiz, the-cache-that-ate-the-RAM boss). On DevOps and DBRE. M.
  **Done:** `src/sim/redis/` = Redis 7.0.15 from Ubuntu's apt (`redis-server` + `redis-tools`), its output copied from
  a real server: `redis.conf` read and checked at start, `redis-cli` (terminal, raw and CSV formats, stdin, `--scan`,
  `--bigkeys`, passwords), about 70 data commands, `INFO`, `CONFIG GET/SET/REWRITE`, RDB save points and the multi-part
  AOF as files in `/var/lib/redis`, every eviction policy, replicas, protected mode, the kernel's out-of-memory killer
  with systemd's restart, and an application's traffic that fills the cache as time passes. Seed `initialState.redis`,
  checks `redisKey`/`redisKeys`/`redisConfig`. Lesson 76 `redis` (branch `redis`, and `dbre-cache` on DBRE): TTLs, a
  full cache evicting the feature flags, carts that survive the reboot (an AOF switched on in the file starts empty),
  quiz, the boss. systemd learned unit aliases (`systemctl restart redis`) and exit hooks (a program that saves when it
  is stopped, not on `kill -9`). Not simulated, and says so: the interactive prompt, pub/sub, `MULTI`, streams,
  scripting, Sentinel, Cluster. First load 291 kB.
- [x] **192 · NFS, RAID and LUKS** (CONTENT_ROADMAP 2.6): extend `sim/storage/` (`mdadm` RAID 1/5 with a failed disk
  and a rebuild, `cryptsetup` LUKS with `/etc/crypttab`, an NFS server and client with `/etc/exports` and fstab); lesson
  on the Linux path (`lx-storage`), one new task in the LFCS simulator. M.
  **Done:** `sim/storage/` gained `raid.ts` + `mdadm.ts` (levels 0, 1, 5, 6, 10; fail, remove, add, spares; a resync or
  rebuild takes simulated time and shows in `/proc/mdstat`; an array is `md127` after the next boot unless its `ARRAY`
  line is in the initramfs), `luks.ts` (`cryptsetup` with key slots and key files, `/etc/crypttab`,
  `cryptdisks_start`/`stop`) and `nfs.ts` (`/etc/exports`, `exportfs`, `showmount`, client mounts that share the
  server's directory). Read-only mounts, read-only exports and root_squash are enforced for every command through a
  mount policy in `Vfs`. `bootReport` follows the boot's order: RAID, LUKS, LVM, fstab. `machines[].storage` gives a
  server its own disks. Checks `raidArray`, `luksDevice`, `nfsExport`. Lesson `storage-advanced`
  (`src/content/linux/01-storage-advanced.yaml`, 6 missions, quiz, the-NAS-after-the-reboot boss) on `lx-storage`
  (now "Disks, RAID & NFS"); LFCS simulator task 19 (`nfs`; six other weights went down by 1). Not simulated:
  Kerberos and `idmapd`, NFSv3 options, LUKS1, `mdadm --grow`, and a hanging hard mount (a mount whose server is gone
  answers `Input/output error`).
- [x] **193 · Kafka UI** (CONTENT_ROADMAP 4.4): a web console on `sim/kafka/` (brokers, topics with partitions and ISR,
  consumer groups and lag, messages), its console label, a web-UI lesson on DBRE (`dbre-streaming`) and DevOps: a
  consumer group falling behind, an under-replicated partition after a broker stops, a topic with too few partitions.
  M.
  **Done:** the "Event Streaming Console (simulated Kafka UI)", modelled on Kafbat UI 1.4 (`sim/kafka/ui/`, renderer
  `ui/browser/apps/kafka-ui/`): clusters, brokers (URP, out-of-sync replicas), topics (create, settings, add
  partitions, clear, remove), messages (browse by offset or time, produce), consumer groups (members, lag per
  partition, reset offsets, delete) and a Refresh rate that lets time pass. For lag to be real, clusters now carry live
  traffic (`sim/kafka/traffic.ts`): producers and consumer services on machines that read their `consumer.properties`,
  share partitions, and stop at a record they cannot parse; the CLI shows active members (`--members`, `--state`) and
  refuses to reset or delete an active group. Lesson `dbre-streaming` *Kafka in the browser* (4 missions, quiz, boss
  "the order that stopped the warehouse") on DBRE and, as its own branch `kafka-ui`, on DevOps; `kafkaGroup`
  `members`/`maxSkipped` and `kafkaTopic` `minPartitions` checks, sandbox preset `kafka`, e2e `kafka-ui.e2e.ts` and the
  boss in `lessons.e2e.ts`. The new prose was not compared with the official docs repositories (`npm run similarity
  -- --fetch`; the weekly workflow does it).
- [x] **194 · GitLab-like pipelines view** (2026-12-23; CONTENT_ROADMAP 4.5): pipelines, jobs and their logs, merge requests with
  their pipeline, retry and manual jobs, on `sim/ci/` GitLab CI, reusing the forge renderer's pieces; a web-UI lesson on
  the CI/CD branch next to `pipeline-design-gitlab`. M.
  **Done:** https://gitlab.com in the 🌐 Browser ("Pipelines Console (simulated GitLab)"). Simulator: merge requests on
  GitLab projects (`sim/ci/mrs.ts`: drafts, approvals, notes, squash, delete source branch, "Pipelines must succeed",
  auto-merge that finishes when the pipeline did and is cancelled by a push), merge request pipelines
  (`$CI_PIPELINE_SOURCE == "merge_request_event"`, `CI_MERGE_REQUEST_*`), protected branches with wildcards (protected
  variables follow them), deployments recorded per environment. `gitlab-web/`: `rest.ts` = the REST API under
  `/api/v4` (curl needs a `PRIVATE-TOKEN`), `pages.ts` + `server.ts` = page models. `glab` learned `mr` (list, view,
  create, merge, approve, revoke, update, note, close, reopen, checkout) and `api` (wording from glab 1.48). UI:
  `ui/browser/apps/gitlab/` shares the forge's code pages (a `Site` says what differs) and its live updates
  (`forge/shell.tsx`): the stage graph with play and retry, job logs, the stuck-job notice, the merge widget,
  Environments with Rollback, CI/CD variables, runners, protected branches, merge checks. Seeds `forge[].protectedBranches`
  and `mergeSettings`, `pullRequests` for GitLab URLs; checks `gitlabProject` (new) and `pullRequest` (GitLab too);
  sandbox preset `gitlab`. Lesson 77 `gitlab-ui` (DevOps branch `cicd-gitlab-ui`, Platform `pe-ci`; a web-UI lesson): a
  red merge request, auto-merge behind the merge check, releasing the right pipeline, a protected variable on a
  release branch, a rollback from Environments, quiz, the-hotfix-that-can't-ship boss. In both "Start here" guides (the
  DevOps one now also takes `pipeline-design-gitlab`). Tests: `gitlab-web.test.ts`, e2e `gitlab.e2e.ts` and two
  missions in `lessons.e2e.ts`. Not simulated, and said so: cancelling or deleting a pipeline, `glab mr rebase`,
  issues, releases, GraphQL. The similarity check doesn't compare with GitLab's docs (they aren't on GitHub).
  **Merge of 190–194** (2026-12-23): the five steps were built on parallel branches and merged one at a time, in step
  order. Generated files were regenerated, not merged; the accuracy report and the similarity check (17 of 17 sources,
  nothing flagged) now cover all five; the hand-written totals were recounted (each branch had written "+1").
- [x] **195 · AWS, part 3** (parked "Cloud part 3"): Route 53 hosted zones and records, ACM certificates on an HTTPS
  ALB listener, KMS keys for S3 and RDS encryption, VPC endpoints for S3; the CLI, Terraform resources and checks; a
  Cloud lesson (a domain for the shop, HTTPS on the load balancer, encryption at rest, quiz, boss). M–L: split into
  simulator + lesson if it grows.
  Split in two. **195a, the simulator** (2026-12-23): `aws/route53.ts`, `acm.ts`, `kms.ts`, `endpoints.ts`, `s3crypt.ts` and
  their CLI `edgecli.ts`; HTTPS listeners, SNI certificates and redirects in `elb.ts`; `copy-db-snapshot` with a key; Terraform
  `awsedge.ts` + HTTPS/redirect on `aws_lb_listener`, bucket encryption, `kms_key_id`; `awsResource` kinds `hostedZone`,
  `dnsRecord`, `certificate`, `kmsKey`, `vpcEndpoint`; seeds `aws.domains/zones/kmsKeys`, `buckets[].encryption`. Left out: health
  checks, weighted/latency routing, private zones, imported certificates, interface endpoints, console pages.
  **195b, the lesson** `cl-domain` (2026-12-23; `src/content/cloud/07-domain.yaml`, Cloud path after `cl-rds`): a zone,
  its delegation and alias records; a DNS-validated certificate, HTTPS and a redirect; a KMS key for a bucket whose old
  objects need copying and whose reader needs `kms:Decrypt`; encrypting an RDS database through a snapshot copy (free);
  S3 from a private subnet through a gateway endpoint; quiz; boss "the padlock that vanished" (a recreated zone, so the
  delegation is stale and the new certificate never validates). Written from general knowledge: the similarity check
  has no AWS source.
- [x] **196 · Maintenance pass** (CONTENT_ROADMAP §6; 2026-12-23): Node.js 20 → 22 in the CI lessons (GitHub Actions,
  GitLab CI, Jenkins and their web-UI lessons), the Jenkins interview, the sandboxes and the simulator's default; npm's
  version follows the Node release (10.9.0 with 22), a GitLab job's `node:NN` image decides what `node --version` prints,
  Jenkins's default tools are `node-22` and `node-24`. The offline image catalog already had `node:22` (`node:20` stays,
  as on Docker Hub). Learn examples: 11 lines quoted; the ShellCheck findings left there are meant (a list that must
  split into words, `ps | grep`, a single-quoted script). Reference solutions keep theirs. The solution tests may take
  20 s (`dbre-backfill` hit Vitest's 5 s on a busy machine). `npm run accuracy` rerun.
- [ ] **197 · Placeholder theory of lessons 50–53** (CONTENT_ROADMAP 2.7). **Ask first:** it rewrites lesson content,
  from the owner's notes; the owner shares them (or says which vault chapters) before the step starts. S.
  **Skipped by the owner on 2026-12-23**; it can be picked up whenever the notes are shared.

Recommended order: as numbered. 188 first, because every later step adds to the first load; 189–190 finish the two
newest paths; 191–195 are new simulators by job relevance; 196–197 whenever convenient (197 waits for the notes).

## Growth plan, steps 198–207 (approved 2026-12-23)

From the owner's launch-planning list (items A–H) and the direction "smaller first download, bugs, then grow". Launch:
Tuesday 2027-01-12; **feature freeze: end of 2027-01-07** (after it only bug fixes, wording and media). Launch-day work
stays parked until then. If time runs short, 206 moves after the launch first, then 205.

- [x] **198 · Bug fixes and honest edges** (2026-12-23; list A.2, F). Real commands and subcommands that are not simulated
  say so and name what to use instead (`sim/shell/similar.ts`; docker, kubectl, git, terraform, gh, glab, aws services);
  a typo keeps the real error and gets a hint below it; `kubectl` and `terraform` suggest the near command as the real
  ones do. GitHub Actions: current major versions (checkout and setup-node v6, login v4, build-push v7…) simulated and
  used by the lessons; a newer one than the simulator knows says so. Links with no style of their own use the primary
  colour. "DevOps and more" in the tagline, landing, README, About, share images. A test guards the totals written by
  hand in `CLAUDE.md` and `CONTENT_ROADMAP.md`. S.
- [x] **199 · Smaller first download** (2026-12-23): 277 kB, from 294. Mission titles and capstone stage titles left the
  first-load catalog: `content/titles.ts` (`virtual:mission-titles`, one list in the catalog's order) loads with the pages
  that show them; the landing gets only the titles it names (`landing/picks.ts` → `virtual:landing-titles`). Headline
  "Your ops expedition starts here." with a chip for every career path below it, linking to its page (owner's request). S.
- [x] **200 · "What's simulated" page** (2026-12-23; list A.1, B.1, B.2, G): `/simulated` says what is simulated, what behaves
  differently and what is missing; its lists are written by `npm run catalog` (`content/pages/simulated-lists.md`). Linked
  from the footer, About, `help` and, once per terminal, the first "not simulated" message. "Ask the community" is built
  and hidden until Discussions are on (`COMMUNITY_OPEN`). Campaign tags: counted once, on the right page; they now leave
  the address bar. The walkthrough is offered on every lost boss fight (all hearts gone); finishing with it used to
  look like a win, now it completes the mission with base XP and no win: no flag, share card, `boss-won` or Boss slayer. S–M.
- [x] **201 · "Try it on a real system"** (2026-12-23; list A.3, A.4, D.1): 13 independent places to practise, on every path page
  and in the box of a finished stage; data in `src/config/practice.json` (per track), read by `npm run check:links` too,
  `practice.test.ts` (every hands-on track covered, no parameters in the addresses). Addresses confirmed by web search only: the
  session's network blocks the sites, so *Actions → Live checks* (`links`) has to open them. `content/reading.test.ts`: every
  lesson links official documentation (four lessons gained a link). Persian assessed: CONTENT_ROADMAP §9. S–M.
- [x] **202 · AWS Console: load balancers, Auto Scaling, RDS** (2026-12-23). `aws/console/appPages.ts` = page models; pages in
  `src/ui/browser/apps/aws/` (`LoadBalancers`, `TargetGroups`, `LaunchTemplates`, `AutoScaling`, `Rds`, `RdsForms`, shared
  `forms.tsx`). Create, edit and delete for all of them, through the CLI's own API calls. Found on the way and fixed:
  `describe-*` in `rds`, `elbv2`, `autoscaling` and launch templates ignored IAM; JSON lists for `--default-actions`,
  `--conditions` and `--tags` crashed the CLI; `alias/aws/rds` was refused before its first use; RDS changes left for the
  maintenance window were never applied. Unit tests `appPages.test.ts`, e2e `aws.e2e.ts`. M.
- [x] **203 · AWS Console: Route 53, certificates, KMS** (2026-12-23). `aws/console/edgePages.ts` = page models; pages
  `Route53.tsx` (hosted zones, records with aliases, name servers of registered domains), `Acm.tsx` (request, "Create
  records in Route 53", delete), `Kms.tsx` (create in five steps with the console's key policy, policy editor, rotation,
  aliases, disable, scheduled deletion), and "Default encryption" on an S3 bucket. The AWS sandbox has a registered
  domain, `brightmugs.example`. Found on the way and fixed: IAM's `Bool` condition and `kms:GrantIsForAWSResource` never
  matched (the console's own key policy uses them); `kms list-resource-tags` ignored permissions; a key past its waiting
  period stayed listed; `aws s3 cp --quiet` was a usage error. Not simulated: private zones, routing policies, DNSSEC,
  email validation, asymmetric keys. Unit tests `edgePages.test.ts`, e2e `aws.e2e.ts`. M.
- [x] **204 · AWS Console: Lambda, EventBridge, SNS, CloudWatch Logs** (2026-12-23), and the lesson `cl-serverless` played in
  them. `aws/console/monPages.ts` = page models; pages `Lambda`, `LambdaFunction` (code editor with Deploy, test events with
  the log output, metrics), `LambdaConfig` (triggers, permissions, environment), `EventBridge` (scheduled rules with their
  next 10 dates), `Sns`, `Logs`, shared `mon.tsx`. `/api/call` packs the editor's `files` into a zip; `aws/schedule.ts` =
  rate/cron (shared with the rule form), `aws/snslinks.ts` = the confirm and unsubscribe links of SNS emails, which now open
  in the browser and with curl. Fixed on the way: ReadOnlyAccess could not search logs (`logs:FilterLogEvents`). Not
  simulated: event patterns, EventBridge Scheduler, FIFO topics, creating alarms in the console. Unit tests
  `monPages.test.ts`, e2e `aws.e2e.ts` and `lessons.e2e.ts`. M–L.
- [x] **205 · DevSecOps capstone "Breach week"** (2026-12-23): `src/content/devsecops/capstones/breach-week.yaml`, six stages
  over one week on one machine: a rogue workload found through Falco's alerts and contained with the evidence kept; the
  stolen payment key replaced in Vault, the Kubernetes Secret and the running pods, unknown Vault accounts removed; the
  registry token in the Git history found with gitleaks, a required `secrets` check through a pull request; the shop moved
  to the pipeline's signed image and a Kyverno policy that refuses unsigned ones; an own Falco rule for ServiceAccount
  tokens, set off on purpose; the report. In the path's "Start here". The boss of `security-in-ci` is now "The hotfix
  nobody signed". Fixed on the way: containers have their ServiceAccount token, namespace and CA under
  `/var/run/secrets/kubernetes.io/serviceaccount` (`mountApiAccess` in `kube/tokens.ts`, written on the first look,
  `automountServiceAccountToken: false` respected), `grep -m`, images already in the registry are pullable from clusters
  seeded with `kubeClusters`. M.
- [x] **206 · Database practice exam** (2026-12-23): `databases` in `src/game/exams.ts`, home DBRE: 5 hands-on tasks, one each
  from PostgreSQL, replication and failover, migrations, Redis and Kafka (a pool of 21), + 10 multiple-choice questions
  from the same lessons' knowledge checks, the Kafka console's included; 45 minutes, 66 %. In the path's "Start here". Not
  on DevOps: two of its five areas are taught only on the DBRE path. Fixed on the way, for every practice exam and
  practice interview: 46 of the 196 tasks gave part of their points to an untouched machine, because a requirement ("keep
  this working") already held; such requirements now count once the rest of the task is done, as in the exam simulators
  (`creditedChecks` in `examScore.ts`, shared by both; `MissionSession.heldAtStart`). `/exams/<id>` opens on any active path. Checkpoint 19. S–M.

- [x] **207 · Two papers before the launch** (2026-12-23; list C): the design for optional profiles (`profiles-design.md`:
  phases, four hosting options with cost at 1k/10k/100k learners, GDPR, migration, seven decisions; nothing is built before the
  owner has reviewed it) and the outline of the AI sprint (`docs/CONTENT_ROADMAP.md` §10). No change to the app. M.

- [x] **208 · After the merge of 198–207** (2026-12-23): share images carry their hash (`/og/home.png?v=…`, `OG_VERSION`),
  because LinkedIn kept the old picture under the old address; "Ask the community" is on (`COMMUNITY_OPEN`: the owner enabled
  Discussions); the link checker asks again with GET before it calls a link dead (Kaggle answers HEAD with 404). The drift
  failure was the About text, changed by the owner after the run: rerun, green, its issue closed. S.

### OpenShift plan (steps 209–215)

Asked for by the owner: OpenShift is in many Dutch job adverts. Based on OpenShift 4.22, the version of Red Hat's EX280 and
EX288. 209–211 before the freeze of 7 January, the rest until the freeze or after launch. Until the path of step 214
exists, the finished lessons show under Platform Engineer.

- [x] **209 · The OpenShift simulator** (2026-12-23): `src/sim/openshift/` on the Kubernetes core, `initialState.openshift`:
  `oc` (kubectl's commands + login, projects, `new-app`, `status`, routes, `set volume/probe/serviceaccount/data/
  route-backends`, `extract`, `rsh`, `debug` for pods and nodes, `adm policy/groups/new-project`), the router (edge,
  passthrough and re-encrypt TLS, weights, `HostAlreadyClaimed`, Ingress → Route), security context constraints with
  their real defaults and refusals, an htpasswd identity provider read from its secret, self-provisioned projects,
  cluster operators; checks `routeHttp`, `podScc`, `openshiftUser`; sandbox preset `openshift`. Not simulated yet, and
  said so: builds, DeploymentConfigs, operators, machine configuration, upgrades. L.
- [x] **210 · Two OpenShift lessons with bosses** (2026-12-23): `ocp-routes` (first app, edge route, a 90/10 split, passthrough,
  a renamed port, quiz, "The address nobody gave back") and `ocp-scc` (root image, fixed user ids, a service account of its
  own, `nonroot-v2` instead of `privileged`, quiz, "The Friday everybody became root"), in `src/content/platform/`, new track
  `pe-openshift` on the Platform path; the Red Hat Developer Sandbox among the real places to practise; the OpenShift docs
  among the similarity sources. Fixed on the way: `oc adm policy add-scc-to-user -z` without `-n` makes a ClusterRoleBinding,
  as the real tool does. `kubeCanI` takes `resourceName`. L.
- [x] **211 · The web console and a lesson played in it** (2026-12-23): `src/sim/openshift/console/` (sign-in through the OAuth
  server, page models, the API as the signed-in user) and `src/ui/browser/apps/openshift/` ("Container Platform Console"):
  Topology, Deploy Image, routes with weights, environment editor, logs, RoleBindings, YAML, cluster operators and settings,
  Copy login command. Lesson `ocp-console` (deploy without a terminal, the red ring, let support look, one visitor in ten,
  quiz, "The sale that wouldn't start"). Fixed on the way: `replace` and saved YAML now remove fields of custom kinds; a new
  template restarts a rollout's progress deadline; `oc version` and the cluster's version need rights; `set env` takes
  `--prefix` and `--keys`. Not simulated, and says so: search, catalogs, builds, monitoring pages, the console's terminal. L.
- [x] **212 · Builds, image streams and Tekton pipelines, and a lesson** (2026-12-23): `src/sim/openshift/build/` (BuildConfigs
  with source-to-image, Dockerfile and custom sources that read the real files of the simulated repository, triggers, webhooks,
  post-commit hooks, image stream tags with history) and `src/sim/openshift/tekton/` (Pipelines, tasks with workspaces,
  results, `when`, `finally`, retries; the steps run in the simulated shell; `tkn`). In the web console: Import from Git,
  Builds, ImageStreams, the pipeline graph with logs, Start and Rerun. Lesson `ocp-builds` (from Git to a page, the build that
  stopped, same bytes in production, red test still online, only main goes live, quiz, "The release that shipped last month's
  code"). New checks `openshiftBuild`, `imageTag`, `pipelineRun`. Fixed on the way: the shell reads `$'…'`, `sed`'s `a`
  text knows `\n`. L.
- [x] **213 · Users and groups; operators, nodes and cluster upgrades, and a lesson** (2026-12-23): `src/sim/openshift/admin/`:
  releases and channels, the Cluster Version Operator (`oc adm upgrade`, `status`, `channel`, conditional updates, what blocks a
  minor version), the Machine Config Operator (rendered configs, pools, one node at a time through cordon, drain, restart;
  budgets that block, pause, drift), OLM (catalogue, Subscription → InstallPlan → ClusterServiceVersion, approvals, operator
  groups) and the File Integrity Operator, which finds files changed on a node. In the web console: Software Catalog,
  Installed Operators with Approve and Uninstall, Cluster Settings with channel, update and progress, node pools, *Mark as
  unschedulable*, OAuth with an HTPasswd provider. Lesson `ocp-admin` (one joins and one leaves, an operator that watches files,
  the right time on every worker, to 4.22 if the cluster lets you, quiz, "The upgrade that stopped"). New checks
  `clusterVersion`, `machineConfigPool`, `operatorInstalled`, `nodeFile`. Fixed on the way: `kubectl patch node` works; a console
  page starts at its top after a click far down in the menu. Not simulated, and says so: `oc adm upgrade recommend`,
  `accept` and `rollback`, other identity providers. L.
- [x] **214 · The OpenShift Engineer path** (2026-12-23): the roadmap `openshift` with 32 lessons (27 borrowed; the five `ocp-*`
  lessons moved to `src/content/openshift/`, Platform keeps the first two). Island OpenShift Isle in olive: the sea map is
  taller (880:720, 880:900 on a tablet) and holds four islands on its right edge; Base Camp's threshold went from four paths to
  five, so Base Camp and the Junior path stayed the same. "Start here" with three routes, the project `moving-in` (six stages), the
  practice exam `openshift-practice` (6 tasks from four terminal lessons, 8 questions from all five), the interviews
  `nobody-logs-in`, `pool-degraded` and `release-never-arrives`. GitOps is not on the path: OpenShift GitOps isn't simulated, and
  the Argo CD lesson needs three CI/CD lessons before it. L.
- [x] **215 · Exam simulator** in the style of EX280 (2026-12-24): `openshift-admin-sim`, "OpenShift administrator — exam
  simulator" (`src/content/openshift/exams/`): 180 minutes, pass at 70 %, 17 weighted tasks on one 4.21 cluster with only
  `kubeadmin`: identity provider, roles, self-provisioning, a template for new projects, a quota across projects, a workload a
  quota blocks, a shared Template, a Kustomize overlay, a Helm chart, a CronJob, an SCC, storage and a probe, an edge route
  with its own certificate, a network policy, a dead address, an operator, an update with a paused node pool. First built in
  the simulator (`src/sim/openshift/selfservice/`): ClusterResourceQuota and AppliedClusterResourceQuota, Templates (`oc process`,
  `oc new-app --template`), `projects.config.openshift.io` with `oc adm create-bootstrap-project-template`, all three in the web
  console's lists. Fixed on the way: a strategic patch replaces the `subjects` of a binding; `oc auth can-i create
  projectrequests`; quotas count routes, builds and image streams. No lesson trains quotas across projects and the project
  template yet. This ends the OpenShift plan (209–215). L.
- [x] **216 · Hands-on ML lessons** (2026-12-24; block 1 of the AI sprint without `llm-basics`): `ml-concepts` (a baseline to
  beat, a leaking column, two curves) and `ml-neural-networks` (one neuron and one gradient step in NumPy, learning rates,
  early stopping) as notebook missions; `ml-model-serving` in the terminal (`churn-model:v1` from the registry, a canary with
  nginx weights 9 and 1, a rollback on the predictions counted per version, the one-checkout-in-ten boss: a training column
  the shop never sends). The canary runs on nginx and Docker, not on Kubernetes as outlined: the ML path teaches no
  Kubernetes. The knowledge checks kept their ids; the lessons now have a prerequisite. In the simulator: nginx proxies to
  ports that no local process holds (containers), `conf.d/`, `model_request_errors_total`, `df.drop(columns=…)` in training
  scripts. Not simulated: scoring in shadow, latency of a model. M.
- [x] **217 · Scripted LLM server, `llm-basics` hands-on** (2026-12-24; row 2 of the AI sprint; vLLM chosen by the owner): `src/sim/llm/`
  simulates vLLM 0.35 as a container with its OpenAI-compatible API, checked against vLLM's source: chat completions
  (streaming, `n`, `seed`, `stop`, JSON schemas), `/tokenize`, `/v1/models`, `/metrics`, context limit, API key, start-up errors.
  Replies come from `replies.yaml` in the model folder and every answer says it is scripted; token counts, temperature, limits and
  metrics are computed. `ml-llm-basics`: a handbook that doesn't fit the context, a reply by schema, two wrong temperatures, the boss
  the-tickets-that-never-arrived (context, `max_tokens` and temperature at once). Its knowledge check kept its id and got a sixth
  question; the lesson now needs `ml-model-serving`. Sandbox preset `llm`. Also: `jq` without a filter, `curl -N`, `docker run --gpus`.
  Not simulated: tool calls, embeddings, queueing of parallel requests, GPUs. M.
- [x] **218 · Notebook bridge, `pgvector`** (2026-12-24; row 3 of the AI sprint): pgvector 0.6.0 (Ubuntu 24.04's version) in the PostgreSQL
  simulator (`src/sim/pg/vector.ts`, `extensions.ts`), checked against its source: the package, `CREATE EXTENSION`, `vector(n)`, three
  distance operators, functions, HNSW indexes with their cost in `EXPLAIN`, and `hnsw.ef_search` applied before `WHERE`. Embeddings
  from the simulated vLLM (`src/sim/llm/embed.ts`: word directions plus lists of words with one meaning; computed, no network).
  The bridge (`src/sim/pyhost.ts`, `src/py/network.ts`): a notebook mission may have an `initialState`; the real `requests` 2.31 and
  `urllib` reach the simulated network, a small `psycopg` 3 (`src/py/psycopg.ts`) reaches PostgreSQL, `time` follows the simulated
  clock, and checks look at the machine too. Fourth mission in `ml-llm-basics` (tickets from PostgreSQL to the model and back),
  sandbox preset `search`. Also `RETURNING` and `repeat()`. The e2e job in CI fetches the Python runtime. Not simulated: ivfflat,
  missed neighbours of a real index, `pgvector` for Python, `COPY` and async in psycopg, `ON CONFLICT`. M.
- [x] **219 · Calling a model; structured output and tools** (2026-12-24; row 4 of the AI sprint, lessons 1 and 2 of 4): `ai-model-calls`
  (branch `model-calls`: history and cost, streaming, 429 and `Retry-After`, quiz, the-night-job-that-could-not-stop boss in bash) and
  `ai-tools` (branch `ai-tools`: checking JSON against the database with one repair, a first tool, the agent loop, quiz,
  the-refund-nobody-approved boss), on the ML Engineer path's LLM track until the AI Engineer path opens. In the simulator: tool calls
  in vLLM (`src/sim/llm/tools.ts`, texts from its source), streamed answers that arrive piece by piece on the notebook's clock, nginx
  `limit_req`, `error_page @name` and log files (`src/sim/web/nginxlimit.ts`), `curl --retry` and `-D`; curl's waiting moves the
  clock. Notebook missions have objectives and boss fights. Not simulated: a streamed tool call, `delay=` in `limit_req`, custom log
  formats. L.

**Steps 220–225, the rest of the AI Engineer path** (approved by the owner on 2026-12-24, which moves it from after to before the launch;
what is not finished and tested by the freeze of 7 January waits until after 12 January): 220 search and evaluation · 221 tracing and
cost · 222 a model on Kubernetes · 223 security · 224 the capstone *The support assistant* and three practice interviews · 225 the path
opens (Start here, borrowed lessons, an island; the owner sees the new map layout first).

- [x] **220 · Search by meaning; evaluation** (2026-12-24; row 4 of the AI sprint, lessons 3 and 4): `ai-search` (an FAQ embedded into
  pgvector, an answer with its source, chunk size, quiz, a boss with three faults in one index) and `ai-evaluation` (a test set with
  critical cases, the hit rate at k, a gate in CI, quiz, the-evaluation-that-was-always-green boss). In the simulator: self-hosted GitHub
  runners, `shell: bash` with `pipefail` and the lack of it without, commands and quotes inside `${x:-…}`, `git merge -q`, `origin/HEAD`
  after a push, `left()`/`right()` and `LIKE` over line breaks in PostgreSQL. Not simulated: `jq --rawfile`, `gh pr update-branch`,
  a model as a judge (theory only). L.
- [x] **221 · Tracing and cost** (2026-12-24; row 5 of the AI sprint, lesson 5): `ai-observability` (branch of the same name: the trace of one
  answer sent by hand from a notebook, an agent loop found with TraceQL, cost per team on a Grafana dashboard with prices as a metric, a
  budget alert, quiz, the-most-expensive-night boss). In the simulator: an OTLP/HTTP receiver in the collector and in Tempo
  (`src/sim/obs/otlpin.ts`), repeated steps with growing tokens in trace models, `printf` in Prometheus annotations. Names follow
  OpenTelemetry's conventions for generative AI, which moved to a repository of their own. Not simulated: OTLP in protobuf, tail
  sampling, the OpenTelemetry library in Python. M.
- [x] **222 · Serving a model on Kubernetes** (2026-12-24; row 5 of the AI sprint, lesson 6): `ai-serving` (a GPU limit and a toleration, a
  context that doesn't fit into the card, a liveness probe that kills a loading model, scaling on the queue, quiz, the
  Monday-nine-o'clock boss). In the simulator: extended resources and NVIDIA's device plugin (`src/sim/kube/gpu.ts`), vLLM in pods with
  calculated memory, loading time and queue (`src/sim/llm/kube.ts`), Prometheus's pod discovery with relabelling
  (`src/sim/obs/discovery.ts`), external metrics in the HPA, KEDA 2.20 (`src/sim/keda/`). Corrected on the way: a rolling update keeps
  unready old pods while a surge can't start, and a DaemonSet leaves a node that lost its label. Not simulated: `nvidia-smi`, sharing a
  card (MIG, time-slicing), several cards per model, KEDA's other triggers. L.
- [x] **223 · Security of an LLM application** (2026-12-24; row 5 of the AI sprint, lesson 7): `ai-security` (an order hidden in a review that sends
  data away by a picture, a database role whose rights come from a group, a key in the web page moved behind nginx with a rate limit,
  placeholders for personal data in prompts and logs, quiz, the-list-that-was-for-sale boss). In the simulator: role membership in PostgreSQL
  (`src/sim/pg/privs.ts`; `GRANT role TO role` did nothing before), `\dp`, `\drg`, cells of several lines in `psql`, refused `DROP ROLE` with
  dependent objects; `proxy_set_header` in nginx (was accepted and ignored); `openssl rand`, `docker run --env-file`, `set -a`, `date -Is`. Not simulated, and said
  so: views, row-level security, column privileges, predefined roles, `ALTER ROLE ... SET`. M.
- [x] **224 · Capstone and interviews for AI engineers** (2026-12-24; row 5 of the AI sprint): the capstone `support-assistant` (six stages: a model
  server with a lock, search in pgvector, a database role for one customer's orders, an evaluation as a required check on a self-hosted runner,
  traces and a prompt-size alert, an injected review) and three interviews for the new role AI engineer (`answers-too-expensive`,
  `chat-goes-silent`, `new-model-stuck`, the last also on Platform). In the simulator: `psql` variables, `jq --slurpfile/--rawfile`, a
  self-hosted runner's jobs reach neighbour machines. Next: 225, the path opens (the sea-map layout is shown to the owner first). M.
- [x] **225 · The AI Engineer path opens** (2026-12-24; row 5 of the AI sprint, its last step): the roadmap `ai-engineer` with 47 lessons (40 borrowed; the
  seven `ai-*` lessons, the capstone `support-assistant` and the three interviews moved to `src/content/ai-engineer/`, ML Engineer keeps `ml-llm-basics`
  and goes from 22 to 15 lessons). Island AI Isle in copper, bottom left of the sea map, whose left edge now holds four islands like
  the right one (layout approved by the owner from a picture). Base Camp's threshold stayed at five paths, so it grew from 22 to 25 lessons, and the
  Junior path, which is Base Camp plus Git, from 25 to 28. "Start here" with three routes; the Observability practice exam is borrowed. M.

**2027-01-07 to 12 (media only):** screenshots, GIFs and vertical recordings (H), after the freeze; `STATUS.md` and
`CATALOG.md` regenerated on 7 January.

**After launch:** the rest of the AI sprint (a Forward Deployed Engineer path that borrows from the AI Engineer path; outline in `docs/CONTENT_ROADMAP.md` §10), and the backlog in
`docs/CONTENT_ROADMAP.md` §8.

Whenever the date is set (any point above): **the launch-day step** (the Netlify 301 to the primary in
`netlify.toml`, `package.json` 1.0.0, LAUNCH-READINESS "Launch day, in order"), then the owner publishes `v1.0.0`,
runs the BCP drill with its zip (line 5) and the campaign.

## Dependencies (short)

106 → everything that shows a URL or name. 120 → 118 (theme storage), 129, 130. 121 → 123–133 (routes),
115 (`_redirects`). 118/119 → 122 → 123–132. 127 depends on 108 (labels) and 122 (console panel). 133 depends on
121 + 123. 135–137 last. 113 is independent (do it early so every later commit is under FSL).

## Risks

| # | Risk | Mitigation |
|---|---|---|
| R1 | Path routing breaks shared links and GoatCounter history | `#/` → path redirect; keep counted paths identical (`/lesson/<id>` mapping) |
| R2 | Restyling 4000 lines of CSS regresses screens | alias old variables first (118), move screen by screen, screenshot tests (136); e2e uses roles, not classes |
| R3 | Cloudflare Pages per-file limit vs Pyodide packages | check sizes in 115; if a file is too big, serve Pyodide from the Netlify mirror or a GitHub Release asset — needs owner OK (third-party host) |
| R4 | First-load budget (281/300 kB) with a landing page and mini-sandbox | landing without `core`; lazy sandbox; fonts as files; re-measure in every step |
| R5 | Similarity check flags unavoidable technical phrases | token filters + a reviewed allow-list in the report, never auto-rewrite |
| R6 | Licence text retyped wrongly | fetch the official FSL-1.1-MIT text; diff it |
| R7 | Progress loss in the storage migration | keep the old key until the new one is written and read back; tests for v1–v4 fixtures |
| R8 | Transfer link too long for some apps | compress (deflate via `CompressionStream`), measure, fall back to the file |
| R9 | One session runs out of context on L steps | split L steps when starting them; this file is the shared memory |
