# Pre-launch brief (2026-12-14)

> **Record, kept as written.** The owner's brief for the pre-launch program (steps 106–141, finished at
> Checkpoint 13). It was written when the project was called DevQuest at `devopsquest.netlify.app`; the name, the
> address and every quoted text it asks for now use `src/config/site.ts` (Opsipelago). Its rules and budgets still
> apply and are cited by [LAUNCH-READINESS.md](../LAUNCH-READINESS.md). Current facts (name Opsipelago since step 143, addresses, counts) are in [STATUS.md](../STATUS.md).

## DevQuest: pre-launch work (complete brief for Claude Code)

You are working on **DevQuest**, my free, browser-only, gamified DevOps learning platform with a simulated terminal sandbox.

- Live site: https://devopsquest.netlify.app
- Built by me, Amin Amini, with AI assistance.

Your job is to get it ready for a public launch:

- a legal and content audit
- free and resilient hosting
- the new visual design ("Expedition", from Claude Design)
- a set of launch features
- quality checks
- a launch-readiness checklist

**You plan the work yourself and carry it out phase by phase.**

---

## 1. How to work

1. **Explore first and write a plan.** Do Phase 0. Then write `docs/prelaunch/PLAN.md` with:
   - every task from this brief, in order
   - dependencies between tasks
   - rough size (S/M/L)
   - risks
   - the checkpoints listed below
   Then **stop and wait for my "go"**.
2. **Work autonomously between checkpoints.** One focused commit per task, with a clear message. Keep `PLAN.md` updated: tick done items, and add tasks you discover.
3. **Checkpoints where you must stop and wait for me:**
   - **C1:** after Phase 0 and the plan.
   - **C2:** after the Phase 1 audit reports, if any item needs my decision (flagged assets, look-alike consoles, similarity hits you could not rewrite safely, accuracy doubts).
   - **C3:** after the contrast report in Phase 3, if any token value needs to change.
   - **C4:** when all of Phase 5 is green, before anything is called "launch-ready".
   - **Any time** you want to delete or substantially rewrite lesson content, change the stored progress format in a way that could lose data, add a dependency larger than 50 kB gzipped, or add any third-party service.
4. **At every checkpoint:**
   - write the phase report to `docs/prelaunch/<phase>-report.md` in English: what you did, what you could not do, what needs my decision
   - give me a **short summary in Persian** in the chat
5. **Never invent facts or numbers.** Counts (lessons, missions, boss fights, and so on) are computed from the content at build time. If you're unsure about something technical, list it for review instead of guessing.
6. **Keep the product name, tagline, site URL and author links in one config module** (e.g. `src/config/site.ts`) and use it everywhere. The name may change, because another project called "DevOpsQuest" exists. `SITE_URL` comes from config and environment.

## 2. Fixed decisions (don't revisit)

- **No accounts or sign-up in this release.** Progress stays in the browser. Prepare the storage layer so an optional account could be added later; don't build it.
- **Free.** Nothing in the app or the repository asks for money.
- **Licensing:**
  - Code: **FSL-1.1-MIT** (Functional Source License, which converts to MIT after two years).
  - Content: **CC BY-NC-SA 4.0**.
  - Describe the project as "source-available", never "open source".
- **Hosting:**
  - **Cloudflare Pages** is the primary host.
  - **Netlify** stays as a mirror, and will later redirect to the primary.
  - The final address is not decided: `devquest.pages.dev` and `devopsquest.pages.dev` are taken.
- **Honesty everywhere:**
  - Everything simulated is labelled "Simulated".
  - No official logos or marks: AWS, Kubernetes, CNCF, Linux Foundation, Grafana, HashiCorp, Docker, Argo, Istio, CKA/CKAD/CKS badges, Duolingo.
  - Exams are "exam-style practice", never "real" or "official".
- **Privacy:** no new tracking, cookies or third-party requests beyond GoatCounter. That includes fonts: they are self-hosted.

## 3. Design inputs

The design files are in the repository under `design/`:

- **`design/handoff/`:**
  - `tokens.css` (**the single source of truth for design values**) and `tokens.json`
  - `components.md`
  - logo SVGs: mark, mark-light, mark-mono, lockup
  - `og-template.html`
- **`design/screens/`:**
  1. `01-landing`
  2. `02-archipelago-map`
  3. `03-mission`
  4. `04-boss-fight`
  5. `05-exam-simulator`
  6. `06-achievement-cards-and-share-sheet`
  7. `07-moments`
  8. `08-progress-safety`
  9. `09-optional-account-invite`
  10. `10-states-empty-loading-offline-error-404`
  11. `11-handoff-overview`
- **`design/README.md`:** read it fully. It explains how the screens are viewed (an inline script stamps each screen into 12 frames: 6 widths × dark/light, using container queries) and lists what was **not** designed.

**About the design files:**

- `{SITE_HOST}` is a placeholder. Always replace it with the host from `SITE_URL`. Also search everything for any leftover "devquest.app"; we do not own that domain.
- The design files load fonts from Google Fonts. **In the app, self-host Archivo and Red Hat Mono** instead (both SIL OFL).
- The 768, 1024 and 1440px layouts were derived, not separately reviewed. Implement them, but mention any layout that feels wrong.
- `tokens.css` switches to light automatically when the system prefers it. In the app, a theme the user chose explicitly (stored locally) must override the system preference.

**Key rules from the design** (exact values are in `tokens.css` and `components.md`):

- **Fonts:** Archivo (variable width/weight; display and titles at width 125%, weight 800, uppercase) and Red Hat Mono (terminal, labels, captions).
- **Themes:** dark is the default; light is also supported. The terminal background is the same dark colour in both themes.
- **Breakpoints:**

  | Name | Width | What changes |
  | --- | --- | --- |
  | xs | 320 | Minimum supported width |
  | sm | 480 | Below this, the CTA row stacks |
  | md | 768 | Below this, the map is an island list; at md and above, the archipelago |
  | lg | 1024 | Below this, the mission screen uses tabs; at lg and above, columns |
  | xl | 1280 | At xl and above, the console is docked; between lg and xl it is a drawer |
  | 2xl | 1440 | Content max width is 1280 |

  Use media queries or container queries, whichever fits the codebase.
- **Motion tokens and reduced motion:** with reduced motion, every long animation becomes a 200ms opacity fade. No transforms, no count-ups, no type-on effects. **Nothing ever loops.**
- **Focus:** a 3px outline in the info/focus colour, with 3px offset, on every interactive element.
- **Touch targets:** at least 44×44px on mobile.
- **Mandatory SIMULATED badge** on every console, and "(simulated X)" in every console title.

**What was not designed, and how to handle it:** use the existing tokens and components to build simple, consistent versions. Mark each one in `docs/prelaunch/design-gaps.md` for a later design review. Don't stop for these.

- **Content pages** (About & disclaimers, Privacy, Terms, License, Sources) and the "Report a mistake" form.
- **Simulated consoles beyond the Cluster console and one Metrics panel** (Cloud console, Prometheus-like explorer, dashboards, GitOps view). Restyle the existing ones with tokens. Each one must look **original**, not like AWS, Grafana, Prometheus or Argo CD.
- **Other screens:** knowledge checks, projects, the exam catalogue, the exam "review all tasks" screen, path and lesson detail pages, the boss walkthrough, the mobile menu, and the settings page.
- **Final artwork** (boss illustrations, badge patches): keep neutral, tasteful placeholders that follow the style note ("hand-inked, max 3 flat colours, no characters resembling known brands"). Don't generate imitations of known characters or brands.
- **Favicon/app-icon PNGs and per-page OG images:** generate them from the provided SVGs and template.

---

## Phase 0: Discovery (read-only) → `docs/prelaunch/00-discovery.md`

Cover:

- framework, build tool and routing
- the deploy config
- where content lives, and its format
- how progress is stored: keys, schema, versions
- the GoatCounter integration and the events that exist today
- the service worker or offline mechanism, if any
- bundle size per route and the largest dependencies
- tests and CI
- every hard-coded name, URL or external link
- every third-party asset: fonts, icons, images, sounds
- how the current UI maps onto the new design's screens and components, and where the biggest refactors will be

Then write `PLAN.md`. **→ Checkpoint C1.**

## Phase 1: Legal and content audit

### 1.1 Third-party inventory
- Check every dependency, font, icon, image, sound and copied snippet, with its license. Produce `THIRD_PARTY_NOTICES.md`.
- Flag anything that is:
  - copyleft (AGPL, GPL, SSPL)
  - unlicensed
  - of unknown origin
  - taken from a vendor's product (e.g. Grafana UI code or CSS, AWS icons)
- Propose a replacement for each flagged item.

### 1.2 Trademark and trade-dress scan
- Remove all vendor and certification logos.
- Review each simulated console. Anything that looks close to the real product goes into the report for my review.
- Every console gets the SIMULATED badge, a "(simulated X)" title, and the footer line "Simulation for learning. Not affiliated with [owner]."

### 1.3 Similarity check against official documentation
All lesson text was written with AI assistance, so check that none of it reproduces official documentation verbatim.

1. Fetch the public documentation sources you can reach, for example:
   - `kubernetes/website` (content/en)
   - `docker/docs`
   - `prometheus/docs`
   - `argoproj/argo-cd` (docs)
   - `ansible/ansible-documentation`
   - the Terraform and Helm docs repos
   Note any you couldn't reach.
2. Write a re-runnable `scripts/similarity-check` that:
   - normalizes text (lowercase, strip markdown and code)
   - uses word 8-gram shingles
   - flags any passage sharing **12 or more consecutive words** with a source, or **more than 15% shingle overlap** with one source page
   - ignores commands, flags, YAML keys and other unavoidable technical tokens
3. Write the results to `docs/prelaunch/similarity-report.md`.
4. Rewrite flagged prose in original wording, keeping the meaning. Content genuinely adapted from a CC BY source (the Kubernetes docs are CC BY 4.0) stays only with attribution on a Sources page.
5. Add the script to CI as a non-blocking report.

### 1.4 Exam content
- Every practice exam and simulator task must be original, based only on public curricula and topic lists.
- Remove wording like "real exam questions", "official", "certified" or "guaranteed pass".
- Show this notice at the start of every exam:

  > "Exam-style practice written for DevQuest. These are not real exam questions, and DevQuest is not affiliated with the certification owner."

### 1.5 Technical accuracy
- Validate YAML. Run shellcheck where possible.
- Check that commands in lessons match what the simulator accepts.
- Add a "Versions this content follows" note.
- **Don't silently fix anything you're unsure about.** List it in `docs/prelaunch/accuracy-review.md`.

### 1.6 Legal pages (About & disclaimers, Privacy, Terms, Sources)
Link all of them from the footer.

- **About & disclaimers.** Use this text as the base:

  > DevQuest is an independent, unofficial learning project. All environments, including Linux, Kubernetes, AWS, Terraform, Prometheus and Grafana, are simulations that run in your browser; no real cloud resources are created and nothing is billed. Practice exams are exam-style exercises written for DevQuest and contain no real exam questions. DevQuest was built by Amin Amini with AI assistance (Claude Code); all content was reviewed by the author, but mistakes are possible, so please report them. DevQuest is not affiliated with, endorsed by or sponsored by Amazon Web Services, the Cloud Native Computing Foundation, the Linux Foundation, Grafana Labs, HashiCorp or any other company or project mentioned. All product names and trademarks belong to their owners and are used only to identify what is being simulated.

  Add a trademark attribution list, including "Amazon Web Services, AWS and related marks are trademarks of Amazon.com, Inc. or its affiliates.", plus similar lines for the other names used.
- **Privacy:**
  - No accounts; progress stays in the browser.
  - GoatCounter. **Check GoatCounter's own documentation for what it collects and whether it uses cookies, and state only what is true.**
  - The list of custom events we send.
  - Self-hosted fonts.
  - How to clear local data.
  - A contact link.
- **Terms:** educational use, provided "as is", no warranty.

### 1.7 License switch
1. Tag the current HEAD as `last-mit-release`.
2. Replace `LICENSE` with the official FSL-1.1-MIT text (licensor: Amin Amini, 2026).
3. Add `LICENSE-CONTENT` (CC BY-NC-SA 4.0), stating which folders count as content.
4. Update `package.json`, the README and the footer.
5. Add a README note: "Versions up to `last-mit-release` were published under MIT."

### 1.8 Keep it free
Check that nothing in the app or the repository asks for money.

**→ Checkpoint C2**, if anything needs my decision.

## Phase 2: Hosting, monitoring and business continuity (free tier only)

### 2.1 One source for the site URL
`SITE_URL` drives canonical tags, Open Graph tags, the sitemap, share links, achievement pages and every `{SITE_HOST}`. No hard-coded `netlify.app` URLs.

### 2.2 Cloudflare Pages
- Add the build config, a `_headers` file and a `_redirects` file:
  - SPA fallback if needed
  - immutable long cache for hashed assets
  - `no-cache` for HTML
  - security headers: a CSP compatible with GoatCounter and self-hosted fonts, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`
- Write `docs/ops/cloudflare-pages-setup.md` with the manual dashboard steps. The project name is TBD.

### 2.3 Netlify as mirror
- Keep the same headers in `netlify.toml`.
- Add a **disabled-by-default** 301 redirect to `SITE_URL`. I'll enable it when the primary goes live.

### 2.4 Service worker
If there is one, check that:
- its caches are versioned
- it shows a "New version available" prompt
- it can never trap users on an old build after a host move

### 2.5 Monitoring
- Add a GitHub Actions workflow that runs every 30 minutes and on demand. It runs a Playwright check that:
  1. loads the site
  2. opens the first mission
  3. runs one command in the simulated terminal
  4. asserts the expected output
- On failure it opens or updates a GitHub issue labelled `outage`.
- Write `docs/ops/monitoring.md`, including how I set up a free external uptime monitor and status page by hand.

### 2.6 Backups
- Add a release workflow: on a git tag, build the site and attach the build as a `.zip` to a GitHub Release.
- Add an optional mirror push to Codeberg or GitLab using a repository secret, and document how I add the secret.

### 2.7 Runbook and BCP
Write `docs/ops/RUNBOOK.md` and `docs/ops/BCP.md`:

- Targets: RTO 1 hour; RPO = the last tagged release.
- Scenarios:
  - Netlify paused (including free-plan credit pauses)
  - Cloudflare Pages down
  - bad deploy, and how to roll back
  - moving to a custom domain later
  - analytics down
  - a content error reported publicly
- For each scenario: detection, steps, verification, and a user-message template.
- A quarterly drill log.

## Phase 3: Design system foundations

### 3.1 Tokens
- Bring `design/handoff/tokens.css` into the app as the single source of design values.
- Replace or alias old hard-coded colours, sizes and fonts.
- Report anything that has no matching token.

### 3.2 Themes
- Dark by default.
- `data-theme="light"`.
- The system preference applies on first visit.
- A theme toggle whose choice is stored through the storage layer (Phase 4.1) and overrides the system preference.

### 3.3 Fonts
- Self-host Archivo and Red Hat Mono: Latin subset, `font-display: swap`, and preload the two most-used files.
- Add both fonts to `THIRD_PARTY_NOTICES.md` with the OFL text.
- No Google Fonts requests anywhere in the app.

### 3.4 Contrast check
- Write a script that checks WCAG 2.1 AA contrast for every text/background token pair used in components, in both themes.
- Include: text on primary, the simulated badge, muted text, and the terminal line colours.
- Output `docs/prelaunch/contrast-report.md`.
- **Never change token values silently.** Propose fixes. **→ Checkpoint C3** if needed.

### 3.5 Motion
Build motion utilities from the duration and easing tokens, plus one global reduced-motion rule as specified.

### 3.6 Brand assets
- Use the logo SVGs as provided.
- The wordmark text comes from the config name, so a rename only changes the config.
- Generate the icon set:
  - favicon at 16 (the **mono** mark) and 32
  - 180 apple-touch icon
  - 192 and 512 manifest icons
  - a maskable icon
- Set the manifest colours from the dark tokens.

### 3.7 Components
- Implement every component in `components.md` with all its states.
- Add an internal preview page (e.g. `/dev/components`) showing every component in every state, in both themes. Exclude it from production builds and from the sitemap.

## Phase 4: Screens and launch features

Build every screen directly in the new design system, at every breakpoint, and compare it with the matching file in `design/screens/`.

### 4.1 Storage layer (do this first)
- Route **all** reads and writes of progress, settings, theme, notes and achievements through one module.
- Give it a versioned schema, migrations from the current format with no data loss, and corruption handling.
- Its interface must allow optional remote sync later. **Don't implement sync.**
- Write unit tests for the migrations.
- If local storage is unavailable (private mode, some in-app browsers), warn the user and keep working in memory.

### 4.2 Progress safety (`08-progress-safety`)
- **First-visit notice:** "Your progress is saved in this browser. Export it to keep a backup."
- **Export:** a JSON file with schema version, date and checksum.
- **Import:** validate the file, show a summary, and confirm before overwriting.
- **Reminder:** after every 10 completed missions, a gentle reminder to export.
- **"Move my progress to a new address".** Local storage is tied to the address, so a domain change would otherwise wipe everyone's progress.
  - The old address builds a link to the new one, carrying the compressed progress in the **URL fragment (`#…`)**. Never use the query string, and never send it to a server.
  - The new address shows a summary, imports after confirmation, then clears the fragment.
  - If the data is too large for a URL, fall back to file export and import.

### 4.3 Deep links
- Give every path, lesson, mission, boss, project, exam and achievement type a stable, human-readable URL.
- Add a 404 page following `10-states`.

### 4.4 Landing page (`01-landing`)
Sections, in this order:

1. **Hero** with a **live mini-sandbox**: a short guided demo on the real simulator engine in an isolated state, never touching the user's progress. The design's demo commands are `help`, `kubectl get pods`, `kubectl scale deploy web --replicas=4` and `kubectl delete pod <name>`.
2. Three calls to action.
3. A numbers row, computed from content.
4. A "Your first 30 minutes" card.
5. A "How it works" section.
6. Four feature sections.
7. An honesty strip: "Free · Simulated · Unofficial · Built with AI assistance".
8. A footer with About & disclaimers, Privacy, Terms, Sources, GitHub, LinkedIn, the author's website, Report a mistake, and License. Author links come from config.

### 4.5 Archipelago map (`02-archipelago-map`)
- Islands are generated from the paths data, with island colours from tokens.
- Below md: an accessible island list.
- At md and above: an SVG archipelago with keyboard navigation between waypoints, labels, the lesson popover and the side panel.
- Waypoint states: locked, available, in progress, done.

### 4.6 Mission screen (`03-mission`)
- Lesson, terminal and console.
- Below lg: tabs. From lg to xl: a console drawer. At xl and above: the console docked.
- States: hint, success, error, stuck.
- Restyle the consoles with tokens (see design gaps).

### 4.7 Boss fight (`04-boss-fight`)
Intro, heads-up display (hearts, objectives, optional timer, simulated metrics), win and lose screens.

### 4.8 Exam simulator (`05-exam-simulator`)
- The practice notice from 1.4.
- Countdown timer, task list, flag-for-review, and results.

### 4.9 Achievement cards and sharing (`06-achievement-cards-and-share-sheet`)
**Tiers:**

| Tier | Trigger | Behaviour |
| --- | --- | --- |
| 1 | Lesson complete | Toast only |
| 2 | Missions 10/50/100; streaks 7/30/100 days; badges | Card created, sharing optional |
| 3 | Boss defeated; path stage complete; project complete | Card plus a share suggestion |
| 4 | Exam simulator passed (score and time); full career path complete | Hero card |

**Card content:**
- an optional display name, stored only locally
- the achievement, date and stats
- the mark and the site host
- this exact line: "Practice achievement on DevQuest. Not an official certification."
- **no vendor or certification logos**

**Rendering:**
- Client-side rendering (SVG to PNG via canvas).
- Sizes: 1200×627, 1080×1080, 1080×1920.
- Cards use a fixed palette (no theme variants), as designed.

**Share sheet:**
- Preview, name field, format switch, Download PNG, and Copy post text (honest wording).
- The Web Share API with files where supported.
- Links for LinkedIn (share-offsite), X, Bluesky, Reddit, Mastodon (ask for the instance), Telegram and WhatsApp.
- The shared URL points to a static page for that achievement type, with its own OG image.
- **Never** use LinkedIn's "Add license/certification" flow.

### 4.10 Moments (`07-moments`)
- Level-up, streak milestone and badge unlock, as designed.
- Reduced-motion versions.
- No looping.
- Sound off (none is specified).

### 4.11 States (`10-states`)
Empty, loading, offline, error (a global error boundary with "Report this") and 404.

### 4.12 Optional account invitation (`09`)
**Don't build it.** Keep the design for later.

### 4.13 SEO, link previews and prerendering
- Prerender to static HTML:
  - the landing page
  - the legal pages
  - path overview pages
  - the lesson index
  - one page per achievement type
- A unique `<title>` and meta description per route.
- Open Graph and Twitter tags, plus canonical URLs.
- OG images (1200×630) generated at build from `og-template.html`, with a per-page kicker and headline (at most 2 lines), and the island accent on path pages.
- `robots.txt`, `sitemap.xml` and a `<noscript>` fallback.

### 4.14 Analytics events (GoatCounter)
- Events, with no personal data and no free text:
  - `first-visit-notice-dismissed`
  - `path-selected:<path>`
  - `mission-started:first`
  - `mission-completed` (plus a milestone flag)
  - `boss-won`
  - `exam-started:<exam>`, `exam-finished:<exam>`
  - `card-created:<tier>`, `card-shared:<platform>`
  - `progress-exported`, `progress-imported`, `progress-transferred`
  - `mistake-reported`
  - `theme-changed`
- **Check GoatCounter's docs for the correct event and campaign syntax.**
- Support campaign tagging on inbound links.
- Write `docs/ops/analytics.md`.

### 4.15 Feedback
- **"Report a mistake"** on every lesson and mission opens a prefilled GitHub issue (with a mail fallback) containing the lesson/mission ID, the step and the app version. No personal data.
- Issue templates: Content mistake, Bug, Lesson request.
- "Suggest a lesson" in the footer.

## Phase 5: Quality

### 5.1 Tests
- Unit tests for storage, migrations, export/import and the transfer link.
- Playwright end-to-end tests:
  - a new visitor completes the first mission without reading any docs
  - export/import round trip
  - transfer-link round trip
  - card generation in all sizes
  - offline mode
  - the theme toggle
- Run in CI on every push.

### 5.2 Design QA
- Screenshot tests for every implemented screen at 320, 375, 768, 1024, 1280 and 1440, in dark and light, plus reduced-motion variants of the moments.
- Compare them with `design/screens/`.
- Write `docs/prelaunch/design-qa.md`: every visible deviation and why.

### 5.3 Budgets
- Lighthouse on the landing page (mobile): Performance ≥ 90, Accessibility ≥ 95, SEO ≥ 95, Best Practices ≥ 95.
- Lazy-load heavy simulators per route.
- Report bundle sizes before and after.

### 5.4 Accessibility
- Keyboard-only use, including the terminal and the map.
- Visible focus.
- An ARIA live region for terminal output where sensible.
- Reduced motion.
- 44px touch targets.

### 5.5 Robustness
Zero console errors on the main flows.

### 5.6 Friend test script
Write `docs/qa/FRIEND-TEST.md` in English:
- a device and browser matrix: iOS Safari, Android Chrome, Firefox, desktop Safari, and the in-app browsers of LinkedIn, Reddit, X, Telegram and WhatsApp
- conditions: private mode, clearing data mid-way, slow network, offline, 320px width, tablet, keyboard only
- a timed think-aloud first-mission task
- a short feedback form

## Phase 6: Repository and launch readiness

1. **README:**
   - pitch
   - hero GIF placeholder
   - "Try it" link from config
   - features with computed counts
   - a "How the simulator works" section with one diagram: one simulated world shared by the terminal and the consoles
   - the honesty block
   - the AI-assistance statement
   - license (FSL-1.1-MIT and CC BY-NC-SA; "source-available")
   - contributing
2. **Repository files:**
   - `CONTRIBUTING.md`: contributions are licensed under the project licenses
   - `CODE_OF_CONDUCT.md`
   - `SECURITY.md`
   - suggested GitHub topics (I'll add them by hand)
   - a 1280×640 social preview image made from the OG template
3. **`docs/LAUNCH-READINESS.md`:**
   - [ ] Phase 1 audit: no open items (or each one accepted by me in writing)
   - [ ] Legal pages live and linked
   - [ ] Landing page, meta tags, OG images and sitemap live; link preview checked with LinkedIn Post Inspector
   - [ ] Cloudflare Pages live; Netlify mirror redirect enabled
   - [ ] Monitoring tested with a deliberate failure; one runbook drill done
   - [ ] Export, import and transfer tested
   - [ ] Achievement cards tiers 2–4 working
   - [ ] Design implemented; `design-gaps.md` and `design-qa.md` reviewed by me
   - [ ] Contrast and Lighthouse budgets met
   - [ ] Friend test with 5 people done; blocking issues fixed

**→ Checkpoint C4.**

## Out of scope
- Accounts and sync
- New lessons
- New design directions
- Sound
- Localisation
