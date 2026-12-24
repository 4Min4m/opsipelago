# Opsipelago (formerly DevQuest, before that DevOps Quest) — checkpoints

The journey of building this app, one checkpoint per body of work: what exists, what is known to be
missing, what must be done before going public, and where it is heading. Newest checkpoint first.
Change history and step-by-step history: `docs/HISTORY.md` (the README's "Status" until step 139). Current status: `docs/STATUS.md` (`docs/ROADMAP.md` §1 until step 150). Owner's to-do list:
`docs/LAUNCH-READINESS.md` (`docs/AFTER_MERGE.md` until step 150).

**How to update:** when the owner says "update checkpoint" (or a body of work is merged), add a new
dated section at the top with the same four headings, and mark items of older checkpoints as done
instead of deleting them.

## Checkpoint 21 — 2026-12-24, after step 225 (branch `claude/charming-franklin-qtu2jp`, steps 216–225)

The ML path without theory-only lessons, and the AI Engineer path, which the owner moved to before the launch. Steps in
`docs/prelaunch/PLAN.md`; what a learner sees in `docs/HISTORY.md`.

### 1. What exists

- **Content:** 124 lessons in one library across 11 paths; 427 hands-on missions, 105 boss fights, 134 knowledge checks;
  11 capstones; 11 practice exams; 7 exam simulators; 27 practice interviews; 14 web UIs.
- **New since Checkpoint 20:** hands-on ML lessons in place of the four theory-only ones (216–217); a scripted model server that behaves
  like vLLM (217); notebooks that reach the simulated network and database, and pgvector (218); seven AI lessons (219–223); GPUs, vLLM in
  pods and KEDA on the cluster (222); the project *The support assistant* and three interviews (224); the AI Engineer path with its
  island (225).
- **Checked together:** typecheck, unit tests, build, first-load budget, contrast, the full e2e suite, the similarity check.

### 2. Known gaps

- The model's replies are scripted, and every place that shows them says so. A question outside the script gets no answer.
- Not simulated, and said so: OTLP as protobuf, `nvidia-smi`, sharing one graphics card, models on several cards, KEDA triggers other than
  Prometheus, PostgreSQL views, row-level security and column privileges.
- The AI Engineer path is long (47 lessons) because PostgreSQL and CI stand on many others; its short route has 11.
- The path has no practice exam of its own (it borrows Observability).
- Unchanged from Checkpoint 20: placeholder theory in lessons 50–53, prose never reviewed by a person, no lesson on quotas
  across projects.

### 3. Must-haves before going public

As in Checkpoint 20: the BCP drill, the design-QA review, the launch-day step, `v1.0.0`.

### 4. Direction

1. **Next:** merge this branch and run *Live checks* with "links"; from the freeze (2027-01-07) to the launch (2027-01-12) only fixes and
   the media recapture.
2. **After it:** Persian or profiles by demand, and the Forward Deployed Engineer path; each with a whole plan first.

## Checkpoint 20 — 2026-12-24, after step 215 (branch `claude/charming-franklin-qtu2jp`, steps 209–215)

OpenShift, asked for by the owner: a simulated cluster, its web console, five lessons, and a career path around them. Steps in
`docs/prelaunch/PLAN.md`; what a learner sees in `docs/HISTORY.md`.

### 1. What exists

- **Content:** 117 lessons in one library across 10 paths; 390 hands-on missions, 96 boss fights, 127 knowledge checks;
  10 capstones; 11 practice exams; 7 exam simulators; 24 practice interviews; 14 web UIs.
- **New since Checkpoint 19:** an OpenShift 4.22 cluster with `oc`: projects, log-ins, security context constraints and routes
  (209); lessons on them (210); the web console (211); builds, image streams and Tekton pipelines (212); operators, node
  configuration and cluster upgrades (213); the OpenShift Engineer path with its island, project, practice exam and three
  interviews (214); quotas across projects, Templates, a template for new projects, and the exam simulator (215).
- **Checked together:** typecheck, unit tests, build, first-load budget, contrast, the full e2e suite, the similarity check.

### 2. Known gaps

- OpenShift: no OpenShift GitOps, no monitoring stack of its own, one identity provider type (HTPasswd), an operator catalogue
  of three. Everything else says that it is not simulated.
- No lesson trains quotas across projects and the template for new projects; only the simulator's review explains them.
- The new Red Hat documentation links could not be opened from a cloud session: the owner opens them once by hand.
- Unchanged from Checkpoint 19: the slow start of two projects, placeholder theory in lessons 50–53, prose never reviewed by a
  person, four theory-only ML lessons. ✅ The ML lessons are hands-on since steps 216–217.

### 3. Must-haves before going public

As in Checkpoint 19: the BCP drill, the design-QA review, the launch-day step, `v1.0.0`.

### 4. Direction

1. **Next:** merge this branch; from the freeze (2027-01-07) to the launch (2027-01-12) only fixes and the media recapture.
2. **After it:** the AI Engineer path (`CONTENT_ROADMAP.md` §10), then Persian or profiles by demand, then the Forward Deployed
   Engineer path.

## Checkpoint 19 — 2026-12-23, after step 207 (branch `claude/charming-franklin-qtu2jp`, steps 198–207)

The growth plan before launch, finished two weeks before the feature freeze (2027-01-07). Steps in `docs/prelaunch/PLAN.md`
("Growth plan"); what a learner sees in `docs/HISTORY.md`.

### 1. What exists

- **Content:** 112 lessons in one library across 9 paths; 368 hands-on missions, 91 boss fights, 122 knowledge checks;
  9 capstones; 10 practice exams; 6 exam simulators; 21 practice interviews; 13 web UIs.
- **New since Checkpoint 18:** a first load of 279 kB (294 before) and a new headline with every path (198–199); the "What's
  simulated" page (200); "Try it on a real system" (201); AWS Console pages for load balancers, Auto Scaling, RDS, Route
  53, ACM, KMS, Lambda, EventBridge, SNS and CloudWatch Logs (202–204) and the lesson `cl-serverless` on them; the
  DevSecOps project *Breach week* (205); the Databases practice exam and fairer practice-exam scores (206).
- **Checked together:** typecheck, unit tests, build, first-load budget, contrast, the full e2e suite, the similarity check.

### 2. Known gaps

- Closed from Checkpoint 18: first-load room, current GitHub Actions versions, link colours, console pages for the new AWS
  services, a guard for the hand-written totals.
- Two projects (*A week on call*, *Breach week*) need several seconds to build their machine, more on a slow phone.
- No exam task on domains, certificates and keys; creating alarms in the AWS Console is not simulated.
- `npm run check:links` has not been run for the links added in steps 200–204; *Actions → Live checks* does it.
- Unchanged: placeholder theory in lessons 50–53 (step 197, waiting for the owner's notes), prose never reviewed by a
  person, four theory-only ML lessons, the owner's launch steps in `LAUNCH-READINESS.md`.

### 3. Must-haves before going public

As in Checkpoint 18: the BCP drill, the design-QA review, the launch-day step, `v1.0.0`. Also the new social preview image
and the About text on GitHub, and Discussions switched on (`COMMUNITY_OPEN` follows). ✅ All three on 2026-12-23 (step 208).

### 4. Direction

1. **Next:** merge this branch; then, from the freeze to the launch (2027-01-12), only fixes and the media recapture. The
   two papers are written (207): `prelaunch/profiles-design.md`, waiting for the owner's review, and the outline of the AI
   sprint in `CONTENT_ROADMAP.md` §10.
2. **After launch:** the AI sprint, then the open rows of `docs/CONTENT_ROADMAP.md`, ordered by what learners ask for.

## Checkpoint 18 — 2026-12-23, after step 196 (branch `claude/charming-franklin-qtu2jp`, steps 195–196)

The last two buildable steps of the plan 188–197. Step 197 (the theory of lessons 50–53) is skipped by the owner for now:
it waits for the notes. Steps in `docs/prelaunch/PLAN.md`; what a learner sees in `docs/HISTORY.md`.

### 1. What exists

- **Content:** 111 lessons in one library across 9 paths; 362 hands-on missions, 90 boss fights, 121 knowledge checks;
  8 capstones; 9 practice exams; 6 exam simulators; 21 practice interviews; 13 web UIs.
- **New since Checkpoint 17:** Route 53, ACM, HTTPS load balancers, KMS and S3 endpoints in the mock AWS account, in the
  CLI and Terraform (195a), and the Cloud lesson *A domain, HTTPS and encryption* on them (195b); Node.js 22 in the
  CI/CD lessons and quoting in the Learn examples (196).
- **Checked together:** typecheck, unit tests (197 files, every reference solution), build, first-load budget, contrast,
  the e2e suite (238 passed, 5 skipped: four are phone-only tests on desktop projects, one needs Pyodide), the
  similarity check (nothing flagged), and a browser pass at phone and desktop width in both themes. CI, which has
  Pyodide, WebKit and Firefox, passed on step 196.
- **First load 294 of 300 kB** (97 kB gzip).

### 2. Known gaps

- 6 kB of first-load room; the next path or a large group of lessons should look at it first.
- The GitHub Actions simulator knows the action versions of early 2025 (`actions/checkout` up to v4): a learner who writes
  a newer major version gets "unable to find version", which is not true of the real action.
- Links without their own style (*← The Archipelago* on a path's map, links in the About page) show the browser's
  default blue, not a design colour.
- The new AWS services have no pages in the simulated AWS Console, no exam task and no place in a capstone.
- Lesson totals in `CLAUDE.md` and `docs/CONTENT_ROADMAP.md` still have no guard (recounted by hand in step 195).
- `npm run check:links` was not run for the new lesson's links; *Actions → Live checks* does it.
- The similarity check has no source for AWS's or GitLab's docs.
- Unchanged: placeholder theory in lessons 50–53, Learn prose never reviewed by a person, four theory-only ML lessons,
  the owner's launch steps in `LAUNCH-READINESS.md`.

### 3. Must-haves before going public

As in Checkpoint 14, less the friend test (adapted by the owner on 2026-12-20): the BCP drill, the design-QA review, the
launch-day step, `v1.0.0`.

### 4. Direction

1. **Next:** merge this branch and launch; nothing in the content blocks it.
2. After that, the open rows of `docs/CONTENT_ROADMAP.md`, ordered by what learners ask for. Proposals for the next steps
   were given to the owner in the chat; they enter `PLAN.md` when approved.

## Checkpoint 17 — 2026-12-23, after step 194 (branch `claude/adoring-maxwell-lubncp`, steps 190–194 merged)

Five steps built in parallel, each on its own branch from the same `main` (4Min4m/opsipelago#41), then merged here one
at a time in step order. Steps in `docs/prelaunch/PLAN.md` (188–194); what a learner sees in `docs/HISTORY.md`.

### 1. What exists

- **Content:** 110 lessons in one library across 9 paths; 357 hands-on missions, 89 boss fights, 120 knowledge checks;
  8 capstones; 9 practice exams; 6 exam simulators (LFCS now 19 tasks); 21 practice interviews; 13 web UIs.
- **New since Checkpoint 16:** first-load headroom (188), Git on the Junior path (189), *The slow database* capstone
  (190), Redis and its lesson (191), RAID, LUKS and NFS with a Linux lesson and an LFCS task (192), Kafka UI and *Kafka
  in the browser* (193), GitLab in the browser, `glab mr`/`glab api` and *Pipelines in the browser (GitLab)* (194).
- **Checked together, after the merge:** typecheck, unit tests (194 files, 3772 tests, every reference solution), build,
  first-load budget, licence and contrast checks, e2e (239 passed, 4 skipped), the similarity check (17 of 17 sources,
  nothing flagged), and a browser pass over the five features at phone and desktop width in both themes.
- **First load 293 of 300 kB** (97 kB gzip): the four new lessons cost 2 kB.

### 2. Known gaps

- 7 kB of first-load room: enough for steps 195–197, but the next path or a large group of lessons should look at it
  first (candidate: mission titles in the lesson index).
- Lesson counts are written by hand in several tests and in `CLAUDE.md`, so parallel branches that each add a lesson
  merge without a conflict and leave the total wrong. The tests catch their own copies; `CLAUDE.md` and
  `docs/CONTENT_ROADMAP.md` have no guard, so recount them after merging branches.
- Open content rows in `docs/CONTENT_ROADMAP.md`: AWS part 3 (✅ step 195), the maintenance pass (✅ step 196), the placeholder
  theory of lessons 50–53 (197, needs the owner's notes), a second cloud, MongoDB.
- `npm run check:links` needs the open internet and was not run for the new lessons' links; *Actions → Live checks* does it.
- The similarity check has no source for GitLab's docs (they are not on GitHub).
- Unchanged: the owner's launch steps in `LAUNCH-READINESS.md`; the friend test has not come back.

### 3. Must-haves before going public

As in Checkpoint 14: the owner's steps up to the friend test, its blocking fixes, `v1.0.0`.

### 4. Direction

1. **Next:** ✅ merge this branch, ✅ steps 195–196, 197 skipped for now (friend-test fixes come first when the results arrive).
2. Then the launch-day step in `PLAN.md`, the launch, and the open rows of `docs/CONTENT_ROADMAP.md`.

## Checkpoint 16 — 2026-12-23, after step 187 (branch `claude/hopeful-bardeen-m0f199`, the content plan 157–187)

The content round planned on 2026-12-20 and 2026-12-22, done while the launch date is open. Steps in
`docs/prelaunch/PLAN.md` (157–187); what a learner sees in `docs/HISTORY.md`.

### 1. What exists

- **Merged:** steps up to 166 are on `main` (4Min4m/opsipelago#38). Steps 167–187 are on this branch, every step
  committed with its documents (the docs guard passes), the unit tests (189 files, 3613 tests), the build, the
  first-load budget, the licence and contrast checks and the e2e suite (226 passed, 4 skipped) green at step 187.
- **Content:** 106 lessons in one library across 9 paths (new since Checkpoint 15: Linux System Administrator,
  DevSecOps Engineer, Database Reliability Engineer, Junior / Career changer); 339 hands-on missions, 85 boss fights,
  116 knowledge checks; 7 capstones; 9 practice exams (+ SRE, Platform, Observability with multiple-choice questions);
  6 exam simulators (+ LFCS, Cloud operations, Terraform); 21 authored practice interviews; 11 web UIs (+ Jenkins,
  MLflow, pgAdmin, Alertmanager since Checkpoint 15).
- **Simulators grown for them:** Jenkins, Kyverno, traces (Tempo, TraceQL, the OpenTelemetry Collector), `kubectl
  debug`/`cp`/`diff`/`explain`, systemd timers, PostgreSQL depth (joins, EXPLAIN, locks, replication, real ROLLBACK),
  pgAdmin, Alertmanager, certbot against a simulated Let's Encrypt, live Prometheus scrapes, Terraform workspaces,
  `moved`/`import` blocks, `-refresh-only` and `-target`.
- **First load 298 of 300 kB** (97 kB gzip): summaries and the interview list moved off it (steps 164, 185) and the
  lesson index shrank (step 187) to make room.

### 2. Known gaps

- ✅ (step 188: 9 kB of room, 291 kB) The first-load headroom is about 2 kB: the next path or a large group of lessons needs something moved off the
  first load first (candidates: track and roadmap descriptions in `roadmaps.ts`, mission titles in the lesson index).
- ✅ (step 189) The Junior path follows Base Camp, which has no Git lesson (Git is on two paths only); its guide sends learners to a
  path after the first 90 days.
- Open content rows in `docs/CONTENT_ROADMAP.md`: ✅ Redis (191), ✅ NFS/RAID/LUKS (192), the placeholder theory of
  lessons 50–53, a second cloud, ✅ a Kafka UI (193), ✅ a GitLab-like pipelines view (194).
- (✅ the similarity check ran in the merge of steps 190–194: nothing flagged) `npm run similarity` and `npm run check:links` need the internet and were not run in the cloud session for the new
  lesson text and links; the links reuse addresses already checked elsewhere in the content.
- Unchanged: the owner's launch steps in `LAUNCH-READINESS.md`; the friend test has not come back.

### 3. Must-haves before going public

As in Checkpoint 14: the owner's steps up to the friend test, its blocking fixes, `v1.0.0`.

### 4. Direction

1. ✅ **Next:** merge this branch (steps 167–187); then the friend-test results when they come back.
2. Then the launch-day step in `PLAN.md`, the launch, and the open rows of `docs/CONTENT_ROADMAP.md`.

## Checkpoint 15 — 2026-12-19, after step 156 (branch `claude/hopeful-bardeen-m0f199`, status sync, headroom, docs guard)

A short body of work while the friend test is out. Steps in `docs/prelaunch/PLAN.md` (155–156).

### 1. What exists

- **Merged and green:** steps up to 154 are on `main` (4Min4m/opsipelago#32); CI, the drift check and the monitor pass
  on it. Content unchanged (`docs/STATUS.md`).
- **First load 283 of 300 kB** (was 300): the lesson catalog ships as compact rows (step 156). 17 kB of room for the
  friend-test fixes; gzip changed only 94 → 93 kB.
- **The docs guard:** STATUS, LAUNCH-READINESS and the next-session prompt must follow the newest step of PLAN.md, the
  prompt must point at the newest checkpoint, no "not merged" text in the status documents, STATUS's test-file counts
  and first-load row checked. Runs with the unit tests, in CI, and on documentation-only pushes (`docs.yml`).

### 2. Known gaps

- The guard checks that the status documents moved with each step, not that every sentence in them is true; facts
  outside the repository stay the drift check's job, and prose is still a person's (and the session's) job: the
  CLAUDE.md rule asks for a grep of changed values before each commit.
- `docs.yml` runs for the first time on this branch's push; watch it once in Actions.
- Unchanged: the owner's launch steps in `LAUNCH-READINESS.md`; the friend test has not come back.

### 3. Must-haves before going public

As in Checkpoint 14: the owner's steps up to the friend test, its blocking fixes, `v1.0.0`.

### 4. Direction

1. ✅ (merged 2026-12-19, 4Min4m/opsipelago#34) **Next:** merge this branch; then the friend-test results in a new session (`docs/NEXT_SESSION_PROMPT.md`; removed in step 157, the prompt now comes in the chat).
2. ✅ (content part done before launch, steps 162–187; Checkpoint 16) Then launch, then `docs/CONTENT_ROADMAP.md` "Recommended order after launch" (SRE + Platform practice exams and
   the Linux admin roadmap first, then authored interview scenarios).

## Checkpoint 14 — 2026-12-16, after step 149 (branch `claude/practical-ritchie-bom7vx`, rename and public repository)

The owner renamed the product **DevQuest → Opsipelago** and made the repository public. Steps 142–149
(`docs/prelaunch/PLAN.md`, "Phase 7") did the code and documentation side; the owner's steps are in
`docs/LAUNCH-READINESS.md`. Not merged yet.

### What this session did

| Step | What |
|---|---|
| 142 | The brand link goes to the landing page ("Opsipelago home"); the landing page has "Continue where you left off" (`resumePoint` in `game/progress.ts`); e2e from 17 places and the phone menu |
| 143 | Renamed everywhere (app, simulated world, scripts, workflows, docs, design hand-off); saved progress, corrupt copies, the opt-out and the IndexedDB database move to the new names on the first visit (`RENAMED_STORAGE`, unit + e2e tests); old backup files still import; the service worker already drops other versions' caches; repository links `4Min4m/opsipelago`, `REPO_PUBLIC = true`; what keeps the old name and why: PLAN step 143 |
| 144 | `.env` = `https://opsipelago.pages.dev`; Netlify mirror `opsipelago.netlify.app` with the 301 above the SPA rule (commented out, tested); runbook "the primary is down"; GitHub Pages confirmed off, nothing removed |
| 145 | Secrets scan of the full history (gitleaks: 89 hits, all lab fakes; nothing real), privacy scan (nothing private beyond what is public on purpose), actions pinned to commits, read-only workflow tokens, report flow tested end to end against GitHub issue forms, the owner's GitHub settings checklist |
| 146 | Documentation inventory; `docs/ROADMAP.md` §1 is the status snapshot with generated numbers; stale current-state text fixed |
| 147 | `docs/prelaunch/06-launch-plan-review.md`: the external launch plan against the repository |
| 148 | The documentation rule and map in `CLAUDE.md` |
| 149 | This checkpoint, `docs/NEXT_SESSION_PROMPT.md` |

### 1. What exists

- **Product facts:** see `docs/STATUS.md` (was `docs/ROADMAP.md` §1) (name, addresses, licences, numbers, consoles). Content unchanged:
  94 lessons, 279 hands-on missions, 74 boss fights, 100 knowledge checks, 5 capstones, 6 practice exams, 3 exam
  simulators, 237 commands, 7 web consoles.
- **Engineering:** 3050 unit tests (168 files) pass; 206 Playwright tests in 35 files (desktop, Pixel 7, component
  gallery). First load 299.8 of 300 kB (`NotFound` became a lazy chunk in step 143 to stay under).
- **Documentation jobs:** change history `docs/HISTORY.md` "Changes (newest first)"; status `docs/STATUS.md`;
  launch readiness `docs/LAUNCH-READINESS.md`; plan vs reality `docs/prelaunch/06-launch-plan-review.md` (removed in step 154: the owner keeps it, with the campaign, outside the repository).

### 2. Known gaps

- ✅ (most done 2026-12-18/19: merge, rename, tag, both hosts, GitHub settings, `MIRROR_URL`, monitor green; still open: the 301, the drill, Post Inspector, Lighthouse live, friend test, `v1.0.0`, see `LAUNCH-READINESS.md`) **Owner's manual steps, in order:** merge → rename the repository to `4Min4m/opsipelago` and
  nothing else for a web-UI-only setup (repository-settings §0) → push `last-mit-release` → rename the Netlify site to `opsipelago` (leave `VITE_SITE_URL`
  unset) and create the Cloudflare Pages project `opsipelago` → the GitHub settings checklist
  (`docs/ops/repository-settings.md` §2: security features, Actions permissions, `main` ruleset, labels `content` and
  `lesson-request`, topics, social preview) → `MIRROR_URL` and the monitoring test → enable the 301 → Post Inspector,
  Lighthouse live → friend test → `v1.0.0`.
- ✅ (renamed 2026-12-18) **Between the merge and the repository rename** the app's GitHub links 404.
- ✅ **Documentation merges done in step 150** (approved by the owner; PLAN step 150): `AFTER_MERGE.md` into
  `LAUNCH-READINESS.md` + `HISTORY.md`; `ROADMAP.md` §2–6 into `CONTENT_ROADMAP.md`, then `ROADMAP.md` → `STATUS.md`.
- **Launch-plan decisions** (`06-launch-plan-review.md` §8, now kept by the owner): the 12 January date, the
  simulated sign-in pages, how screenshots and GIFs are made, channel tags.
- ✅ (step 152, `npm run media`: hero GIF, README screenshots, GIFs; recordings and an architecture diagram still open) **Marketing assets missing:** hero GIF, README screenshots, the screenshot set, GIFs, recordings, an architecture
  diagram.
- ✅ (step 155: both hosts answer and serve `main`, CI green on `a332c43`) **Unknown from here:** whether the hosts exist under the new names; the repository's security settings (the token
  cannot read them); CI on the latest commits of this branch (runs for 744ad4d–03be303 were cancelled by newer
  pushes; see the next session's first check).
- ✅ (step 156: 17 kB) First-load headroom is 0.2 kB; content gaps unchanged (`docs/CONTENT_ROADMAP.md`).

### 3. Must-haves before going public

The repository is already public. Before announcing: the manual steps above up to the friend test, and the facts in
every post taken from `docs/STATUS.md` (not the launch plan's older numbers).

### 4. Direction

1. **Next: the owner's steps** (above). Then a session only for what the friend test or live checks find.
2. **Then** the launch campaign, with the decisions in `06-launch-plan-review.md` §8 (kept by the owner since step 154) taken first.
3. After launch: `docs/CONTENT_ROADMAP.md`, as Checkpoint 13 §4 says.

## Checkpoint 13 — 2026-12-15, after step 141 (branch `claude/practical-ritchie-bom7vx`, the pre-launch program)

Checkpoint 12 recommended the pre-launch program, steps 106–141 of `docs/prelaunch/PLAN.md`, built from the owner's
brief and the "Expedition" design. **All 36 steps are done** (106–124 merged in 4Min4m/DevQuest#21, 125–141 on this
branch). What is left needs the owner: the live site, GitHub settings, decisions and five real people, listed in
`docs/LAUNCH-READINESS.md`. No lesson was added or rewritten, as the brief asked.

### The journey so far

| Phase | Steps | What it built |
|---|---|---|
| Foundations → pre-launch plan | 1–105 | See Checkpoints 1–12 |
| Phase 0 · config | 106 | One config module (`src/config/site.ts`): name, tagline, `SITE_URL` from the environment, repository, report email, author, hosts, counter |
| Phase 1 · legal and content audit | 107–113 | Third-party inventory and notices, trademark scan (console labels, no logos), similarity check against official docs (0 findings), exam content made "exam-style practice", accuracy report (ShellCheck, cheatsheets, versions), legal pages, the switch to FSL-1.1-MIT (code) + CC BY-NC-SA 4.0 (content). Report `01-legal-report.md` (C2) |
| Phase 2 · hosting and operations | 114–117 | Free, no payment links (a test), Cloudflare Pages primary + Netlify mirror with one headers file and a strict CSP, a hand-written service worker, monitoring, release backups, runbook and BCP |
| Phase 3 · design system | 118–122 | Tokens, self-hosted fonts, dark/light themes, contrast report, motion, icons, the storage layer (schema v5, migrations, corrupt-data rescue), path routing, the component library |
| Phase 4 · launch features | 123–134 | Landing page with a live mini-sandbox, the archipelago map, mission screen and states, boss fights, moments, every console restyled, exam simulator and practice exams, progress safety (backup file, import, move link), Report a mistake, achievement cards and the share sheet, error/offline/loading states, header menu and Settings, lesson index and public achievement pages, prerendering + sitemap + share images, analytics events from our own GoatCounter sender |
| Phase 5 · quality | 135–138 | Journey tests, design QA at 320–1440 px in both themes, Lighthouse and accessibility (one `<main>`, 44 px targets, the terminal no longer traps the keyboard), bundle report, the friend test script. Report `05-quality-report.md` (C4) |
| Phase 6 · repository and readiness | 139–141 | README as the public front page (generated numbers), CONTRIBUTING / CODE_OF_CONDUCT / SECURITY, social preview, launch-day GitHub settings, `docs/HISTORY.md`, `docs/LAUNCH-READINESS.md`, this checkpoint |

### 1. What exists

- **Content (unchanged since step 105):** five roadmaps on one library of **94 lessons**; 279 hands-on missions,
  **74 boss fights**, **100 knowledge checks**, 5 capstones, 6 practice exams, 3 exam simulators, 237 simulated
  commands, 7 web consoles in the Browser. Numbers in the README and on the landing page are computed from the content.
- **The product:** the Expedition design throughout, in dark and light, from 320 px; a landing page, the map, 41
  prerendered pages with their own share images, offline support, progress that can be backed up, imported and moved
  to another device, shareable practice achievements that never call themselves certifications.
- **Honesty and legal:** every console labelled "simulated", no vendor logos, About/Privacy/Terms/Sources/License
  pages, source-available licences, third-party notices, the visit counter as the only outside request.
- **Engineering:** 3037 unit tests (168 files), 198 Playwright tests (+3 skipped) on desktop, a Pixel 7 and the
  component gallery, under the production CSP, failing on any `console.error` or request to another host. First load
  299 of 300 kB (94 kB gzip). Lighthouse on the production build: Performance 93–98, the other three categories 100.
  Contrast 365/365.
- **Operations:** monitor workflow with outage issues, release zips as backups, runbook, BCP with a drill log,
  hosting and repository setup guides in `docs/ops/`.

### 2. Known gaps

- **Not live yet.** ✅ Merged ([4Min4m/DevQuest#22](https://github.com/4Min4m/DevQuest/pull/22)); ✅ the final address is decided (step 144). Still open: the deploy; Cloudflare Pages, the uptime monitor, the
  deliberate monitoring failure and the first drill, the LinkedIn preview check and Lighthouse on the live site all
  need the owner (`docs/LAUNCH-READINESS.md` lines 2–5, 9).
- **No real people or devices yet:** the friend test (5 people, iOS Safari, in-app browsers) has a script but has
  not been run. Browser coverage so far is Chromium only.
- ✅ **The repository is public** and `REPO_PUBLIC = true` (step 143). Still open: the `last-mit-release` tag is created but not
  pushed (the session's git proxy allows only the branch).
- **First-load headroom is 1 kB.** The next feature on the first load has to move something else out.
- **Waiting for the owner's review:** `design-qa.md` and `design-gaps.md` (two behaviour changes: the compact header up
  to 1279 px, the phone footer in the Menu), the README and the repository files, the reply time promised in
  `SECURITY.md`.
- **The hero GIF** is a placeholder comment in the README (the social preview stands in).
- Content gaps are unchanged (`docs/CONTENT_ROADMAP.md`: placeholder theory in lessons 50–53, ML hands-on depth,
  tracing, SRE/Platform exams, authored interview scenarios).

### 3. Must-haves before going public

`docs/LAUNCH-READINESS.md`, in its launch-day order: merge; push the tag; final address in `.env` and
`npm run og`; Cloudflare Pages and the Netlify mirror; monitoring with a deliberate failure and one drill; checks on
the live site; the friend test and its blocking fixes; the repository public with its settings
(`docs/ops/repository-settings.md`) and `REPO_PUBLIC = true`; tag `v1.0.0`.

### 4. Direction

1. **Next: launch**, the owner's list above. A new session only if the friend test or the live checks find
   something to fix: start it with `docs/NEXT_SESSION_PROMPT.md` and the list of issues.
2. **After launch:** watch the counter's events (`docs/ops/analytics.md`) and the reports for a few weeks before
   adding anything; then `docs/CONTENT_ROADMAP.md`: an SRE/Platform practice exam and a Linux admin roadmap first,
   then authored interview scenarios, a DevSecOps roadmap, tracing.
3. Accounts, sync and sound stay out, and it stays free (fixed decisions); the storage layer keeps its sync-ready
   interface.

---

## Checkpoint 12 — 2026-12-14, after step 105 (branch `claude/clever-heisenberg-v8y8bo`, forge + alerting, pre-launch plan)

Checkpoint 11 recommended finishing the web UIs: a forge UI, Grafana alerting, and the lesson playthroughs in the e2e
suite. Steps 97–104 did all three. Step 105 brought in the owner's **pre-launch brief** and the **"Expedition"
redesign** and turned them into a plan; nothing of the redesign is built yet.

### The journey so far

| Phase | Steps | What it built |
|---|---|---|
| Foundations → more web UIs | 1–96 | See Checkpoints 1–11 |
| Forge | 97–100 | Pull requests on the simulated remote (`pull_request` runs, reviews, branch protection enforced on push and merge, merge/squash/rebase, `gh pr`); https://github.com page models + api.github.com REST; the neutral "Forge" renderer; lesson *Pull requests in the browser* (`github-ui`) |
| Grafana alerting | 101–103 | Grafana-managed alert rules (Reduce/Math/Threshold, pending, no-data/error states), Alertmanager (policy tree, groups that regroup on change, silences, mute timings), email via `[smtp]` and webhooks, provisioning with provenance; the Alerting pages; lesson *Alerting in Grafana* (`grafana-alerting`) |
| Lessons in e2e + LogQL | 104 | `e2e/lessons.e2e.ts` plays the boss of every web-UI lesson; `openMission` works across roadmaps; `LabelFilterErr`; logcli metric output as Loki JSON |
| Pre-launch plan | 105 | `design/` (the Expedition handoff), `docs/prelaunch/` (brief, discovery, plan), `docs/CONTENT_ROADMAP.md`, this checkpoint, the next-session prompt |

### 1. What exists

- **Content:** five roadmaps on one library of **94 lessons** (DevOps 70, SRE 29, Platform 37, Cloud 26, ML 14);
  234 guided + 45 free missions, **74 boss fights**, **100 knowledge checks**; 5 capstones (28 stages), 6 practice
  exams, 3 exam simulators (49 tasks); 236 terminal commands. **Nine lessons are played in a web UI.**
- **Web UIs:** eight apps in the 🌐 Browser (Prometheus, Grafana with Explore/Loki and Alerting, AWS Console, Argo CD,
  Headlamp, Vault, a GitHub-like forge), each a page model on the simulator and a lazy renderer.
- **Engineering:** 2229 unit tests, 32 Playwright tests (desktop + Pixel 7) in CI; first load 281 of 300 kB.
- **Design and plan:** the Expedition design handoff in `design/` (tokens, components, 11 screens, logos, OG template);
  `docs/prelaunch/BRIEF.md` (the owner's brief, verbatim), `00-discovery.md` (how the app maps onto it, risks
  found), `PLAN.md` (steps 106–141, ten open decisions D1–D10).

### 2. Known gaps

- ✅ *Done in steps 106–141 (Checkpoint 13).* **The pre-launch brief is not implemented yet** (all of `docs/prelaunch/PLAN.md`): config module and `SITE_URL`,
  legal/content audit, similarity check, FSL licence switch, Cloudflare Pages, monitoring/backups/runbook, the whole
  redesign (tokens, fonts, themes, landing, map, mission, boss, exam, cards, moments, states), path routing and
  prerendering, analytics events, progress safety, design QA, Lighthouse.
- ✅ *Done: storage layer (120), consoles restyled (127), "simulated" labels (108), badge renamed (110), opt-in commands (129b), service worker (116), theme setting (132a), first-visit notice (129a); `REPO_PUBLIC` waits for launch.* **Found in discovery:** a save that can't be read is replaced by a fresh start and then overwritten (fix in the
  storage layer, step 120); the AWS Console and Grafana renderers use their vendors' own colours and layouts;
  web-UI titles carry no "simulated" label; badge "Certified (sort of)"; "Report a problem" mails the last
  commands; no service worker, no theme setting, no first-visit notice; the repository is still private
  (`REPO_PUBLIC = false`).
- Content gaps are listed in `docs/CONTENT_ROADMAP.md` (ML hands-on depth, placeholder theory 50–53, traces,
  SRE/Platform exams, authored interview scenarios).

### 3. Must-haves before going public

Replaced by the brief's own checklist: `docs/LAUNCH-READINESS.md` (step 140) — Phase 1 audit closed, legal pages,
landing + meta + OG + sitemap, Cloudflare Pages live with the Netlify mirror redirect, monitoring tested, export/
import/transfer tested, achievement cards, design reviewed, contrast and Lighthouse budgets, a five-person friend
test. Checkpoint 7 §3's owner to-dos (merge, CI, counter, `npm run check:links`) still apply.

### 4. Direction

1. ✅ *Done (Checkpoint 13).* **Recommended next body of work: the pre-launch program**, steps 106–141 in `docs/prelaunch/PLAN.md`, **in a new
   chat** started with `docs/NEXT_SESSION_PROMPT.md`. Answer decisions D1–D10 first (most have a recommendation).
2. **No new lessons until launch** (the brief). After launch, `docs/CONTENT_ROADMAP.md`: an SRE/Platform practice
   exam and a Linux admin roadmap first, then authored interview scenarios, a DevSecOps roadmap, tracing.
3. Accounts stay out of this release (fixed decision); the storage layer keeps a sync-ready interface.

---

## Checkpoint 11 — 2026-12-07, after step 96 (branch `claude/clever-heisenberg-v8y8bo`, more web UIs)

Checkpoint 10 recommended more web UIs on simulators that already exist, each with its own lesson and kept apart from
"as code", plus an e2e suite in CI. Steps 88–95 built three of the four it named (Headlamp, Vault, log search over
Loki) with a lesson each, and moved the browser checks into the repository. The forge UI is still to come; accounts
stay parked.

### The journey so far

| Phase | Steps | What it built |
|---|---|---|
| Foundations → web-UI lessons | 1–87 | See Checkpoints 1–10 |
| Headlamp | 88–90 | Headlamp from the Helm chart, ServiceAccount tokens (`kubectl create token`, `--token`), its API proxy with the token's RBAC; the 🔦 UI (overview, 27 kinds, details, logs, scale, restart, edit, delete; watching pods); sandbox preset; lesson *Kubernetes in the browser* (check `kubeToken`) |
| e2e suite | 91 | Playwright in the repository (`e2e/`), every web UI in Chromium against the production build, five tests also on a phone; its own CI job; docs-only changes skip CI |
| Vault UI | 92–93 | `http://<server>:8200/ui/`: initialize, unseal, token/userpass/AppRole sign-in, KV v1/v2 with versions, policies, auth methods, seal; pages built as the signed-in token so the ACL decides; lesson *Vault in the browser* (checks `vaultUser`, `vaultSecret` versions, `vaultStatus` shares) |
| Loki in Explore | 94–95 | A LogQL engine of its own (parsers, label filters, `__error__`, `detected_level`, `unwrap`, vector aggregations, binary ops); Explore with a label browser, logs volume by level, the line limit, display options, row details with Filter for/out value; Loki's `categorize-labels` answer; lesson *Logs in Grafana Explore* (check `logqlMatches`) |
| Handover | 96 | This checkpoint, ROADMAP, AFTER_MERGE, NEXT_SESSION_PROMPT |

### 1. What exists

- **Content:** five roadmaps on one library of **92 lessons** (DevOps 68, SRE 28, Platform 36, Cloud 26, ML 14);
  271 guided/free missions, 72 boss fights, 98 knowledge checks; 5 capstones, 6 practice exams, 3 exam simulators.
  **Seven lessons are played in a web UI** (Grafana, AWS Console, Argo CD, Prometheus, Headlamp, Vault, Grafana
  Explore with Loki); their reference solutions are the CLI or HTTP calls the UI makes, so the tests replay them.
- **Web UIs:** seven apps in the 🌐 Browser (Prometheus, Grafana, AWS Console, Argo CD, Headlamp, Vault, and Loki
  through Grafana Explore), each a page-model module on the simulator and a lazy renderer. A page reached through
  redirects keeps its final URL, so a refresh no longer replays old redirects. Sandbox presets now include
  Kubernetes + Headlamp and Vault.
- **Engineering:** about 2152 unit tests and 17 Playwright tests (desktop + Pixel 7) that run in CI; first load
  279 of 300 kB. Every new lesson was played in a real browser on a desktop and a phone, which found real bugs each
  time (redirect replay, Vault's LIST trailing slash, a parsed field put in the stream selector, a wrong boss claim).

### 2. Known gaps

- **Owner's launch to-dos are still open** (Checkpoint 7 §3): merge, Netlify/CI, GoatCounter, `npm run check:links`.
- ~~**No forge UI** yet (pull requests and Actions runs for the CI lessons).~~ ✅ steps 97–100 (Checkpoint 12).
- **Web UIs are subsets:** Headlamp has no metrics charts, maps or plugins; Vault's UI has KV, policies,
  userpass/AppRole and seal/unseal only (no PKI, Transit, OIDC or namespaces); Explore has no live tail, no
  "Add to dashboard" and no level filter from the volume legend, and dashboard Logs panels still show the plain list
  (no details or dedup). Checkpoint 10 §2 still applies to the AWS Console, Argo CD, Grafana and Prometheus.
- **LogQL subset:** no `unpack`, `label_replace`, `vector()`, `absent_over_time`, `offset`; ~~a numeric label filter on
  a value that isn't a number drops the line (Loki keeps it with `__error__="LabelFilterErr"`); `logcli` prints
  metric results as `{labels} => value`, not Loki's JSON.~~ ✅ both fixed in step 104.
- ✅ *(step 104: `e2e/lessons.e2e.ts` plays every web-UI lesson's boss)* ~~**Lesson playthroughs are still scripts in the session scratchpad.**~~ The e2e suite covers each UI and one
  mission, not each web-UI lesson's missions.
- Everything in Checkpoint 7 §2 (AWS services not simulated, no prose review, PostgreSQL subset) still applies.

### 3. Must-haves before going public

Unchanged: Checkpoint 7 §3, Checkpoint 9 §3 and Checkpoint 10 §3. Add: play the first mission of *Kubernetes in the
browser*, *Vault in the browser* and *Logs in Grafana Explore* on the deployed site, on a desktop and a phone, and
open the Headlamp and Vault sandbox presets once. Run `npm run check:links` again: the three lessons added 13
Further reading links.

### 4. Direction

1. **Launch** (Checkpoint 7 §4): merge, check Netlify and both CI jobs, the counter, the links. LinkedIn
   screenshot: Explore's logs volume next to the terminal, or Headlamp with a crash-looping pod.
2. ✅ *(steps 97–104)* **Recommended next body of work: finish the web UIs and make them teach more.** A **forge UI** (pull requests,
   reviews, Actions runs and logs for the CI/CD lessons; the last UI Checkpoint 10 named), **Grafana alerting** (alert
   rules on Prometheus and Loki queries, contact points that mail `/var/mail`), and the lesson playthroughs moved
   into the e2e suite (one test per web-UI lesson, the first mission and the boss).
3. Then the earlier options: SRE/Platform depth (an "incident week" capstone across Prometheus, Loki, Headlamp and
   Argo CD; a practice exam from their lessons), Cloud part 3 (Route 53 + ACM, KMS, VPC endpoints), optional cloud
   save (Checkpoint 8 §4) when the counter asks for it.

---

## Checkpoint 10 — 2026-12-07, after step 87 (branch `claude/adoring-cray-kwebc6`, web-UI lessons)

Checkpoint 9 recommended lessons played in the web UIs already built, kept apart from the "as code" lessons. Steps
83–86 did that: a sandbox with ready-made machines and three lessons played in the 🌐 Browser, one per web UI that
had none. Accounts stay parked.

### The journey so far

| Phase | Steps | What it built |
|---|---|---|
| Foundations → web interfaces | 1–82 | See Checkpoints 1–9 |
| Sandbox presets | 83 | *Start with* picker in the Sandbox: Linux + Docker, Prometheus + Grafana, an AWS account, Kubernetes + Argo CD (`#/sandbox/<preset>`) |
| AWS Console lesson | 84 | *The AWS Management Console* (Cloud): first sign-in and password change, launch wizard, security group by source group, S3 website, the bill, quiz, read-only on-call boss (switch role, another Region, Block Public Access) |
| Argo CD UI lesson | 85 | *Argo CD in the browser* (DevOps + Platform GitOps branch): first login + new password, + NEW APP, drift + self-heal, rollback, prune, quiz, 3 a.m. boss |
| Prometheus UI lesson | 86 | *The Prometheus web UI* (DevOps + SRE Observability branch): DOWN target, a past spike on the 6 h graph, a failed reload, a top-k query, quiz, never-paged boss |
| Terminal fix | — | Output without a trailing newline (`base64 -d` of a secret) was hidden by the next prompt; now it ends the line first |
| Handover | 87 | This checkpoint, ROADMAP, AFTER_MERGE, NEXT_SESSION_PROMPT |

### 1. What exists

- **Content:** five roadmaps on one library of **89 lessons** (DevOps 65, SRE 27, Platform 34, Cloud 26, ML 14);
  258 guided/free missions, 69 boss fights, 95 knowledge checks; 5 capstones, 6 practice exams, 3 exam simulators.
  **Four lessons are played in a web UI** (Grafana, AWS Console, Argo CD, Prometheus); their reference solutions
  are the CLI or curl calls the UI makes, and each `explain` names that call, so the tests replay them.
- **Simulator, new since Checkpoint 9:** `argocd account update-password` (the UI's *Update password*); Prometheus
  `/api/v1/targets` and `/api/v1/status/runtimeinfo` (shared `obs/targets.ts` with the Target health page);
  seeded AWS resources are made as the account (a read-only learner can start with them) and other Regions get
  their default VPC (`addDefaultVpc`); checks `awsResource` kind `user` and `argoPassword`; sandbox presets in
  `src/game/sandboxPresets.ts`. Totals: 236 terminal commands, 57 Kubernetes kinds, 52 Terraform resource types, 20
  apt packages (`docs/CATALOG.md`).
- **Engineering:** about 2083 tests; first load 277 of 300 kB. Each new lesson was played in a real browser on a
  desktop and a phone.

### 2. Known gaps

- **Owner's launch to-dos are still open** (Checkpoint 7 §3): merge, Netlify/CI, GoatCounter, `npm run check:links`.
- **Web UIs are subsets** (Checkpoint 9 §2 still applies): no AWS Console pages for RDS, Lambda, ELB/ASG, SNS or
  Logs; no Argo CD Settings or ApplicationSets; no Grafana alerting; no Prometheus TSDB status.
- **Error texts from the YAML parser** are the JavaScript library's ("Implicit keys need to be on a single line"),
  not Go's ("could not find expected ':'"), e.g. in a failed Prometheus reload.
- **The "protected" repository** in the Argo CD boss is part of the story only; nothing enforces it.
- ✅ *Partly done in step 91 (Checkpoint 11): an e2e suite in CI covers every web UI; lesson playthroughs are still manual.* **Browser verification is still manual** (Playwright scripts in the session scratchpad, not in the repository).
- Everything in Checkpoint 7 §2 (AWS services not simulated, no prose review, PostgreSQL subset) still applies.

### 3. Must-haves before going public

Unchanged: Checkpoint 7 §3 and Checkpoint 9 §3. Add: play the first mission of each new lesson once on the deployed
site (*The AWS Management Console*, *Argo CD in the browser*, *The Prometheus web UI*), on a desktop and on a phone,
and open one sandbox preset.

### 4. Direction

1. **Launch** (Checkpoint 7 §4). Screenshot for LinkedIn: a web-UI lesson with the terminal and the console side by
   side.
2. ✅ *Mostly done in steps 88–95 (Checkpoint 11): Headlamp, the Vault UI and Loki in Explore, each with a lesson; the forge UI is still open.* **Recommended next body of work: more web UIs on simulators that already exist**, each with its own lesson,
   kept apart from "as code": **Headlamp / Kubernetes Dashboard** first (reads the cluster that already exists;
   the CKA learners' most-used UI), then the **Vault UI**, a **forge UI** (pull requests and Actions runs for the CI
   lessons) and **log search over Loki**. Each is a page-model module, one lazy renderer and one lesson.
3. ✅ *Done in step 91 (Checkpoint 11).* **An e2e suite in CI** for the web UIs (the Playwright checks from steps 77–86, moved into the repository), so
   layout regressions are caught without a manual pass.
4. Then the earlier options: SRE/Platform depth (an "incident week" capstone, a practice exam from their lessons),
   Cloud part 3 (Route 53 + ACM, KMS, VPC endpoints), optional cloud save (Checkpoint 8 §4) when the counter asks
   for it.

---

## Checkpoint 9 — 2026-12-06, after step 82 (branch `claude/adoring-cray-kwebc6`, web interfaces)

The owner asked for **real web interfaces** next to the "as code" lessons, kept apart from them ("Grafana or Zabbix
were examples, any tool that is more effective"); accounts stay parked. Steps 76–81 built a browser on the
simulated network and four web UIs that read and write the same simulated state as the command line.

### The journey so far

| Phase | Steps | What it built |
|---|---|---|
| Foundations → Cloud part 2, accounts review | 1–75 | See Checkpoints 1–8 |
| Catalog | 76 | `docs/CATALOG.md`, generated from the code (`npm run catalog`); a test fails when it is stale |
| In-app browser + Prometheus | 77 | 🌐 Browser view (address bar, history, bookmarks of running apps) over the same HTTP stack as curl; Chrome-style error pages; page models drawn by lazy renderers; Prometheus 3 UI (query table/graph, alerts, targets, rules, config, status) |
| Grafana | 78–79 | Grafana 11 as an apt package (`grafana.ini`, provisioning, sessions, REST API, queries to Prometheus and Loki over the network) and its UI (dashboards, panel editor, variables, data sources, Explore); lesson *Dashboards with Grafana* played in the UI, with checks that read Grafana's database |
| AWS Console | 80 | `console.aws.amazon.com`: IAM-user sign-in with login profiles, sessions, regions, switch role; EC2 (launch wizard), S3, IAM, VPC, CloudWatch alarms, Billing. Every click is the CLI's own API call (same IAM decisions, errors and billing) |
| Argo CD | 81 | argocd-server reached by `kubectl port-forward` (TLS); login with the initial secret; applications, resource tree, sync/diff/history/rollback/delete, resource panel; live watching while something progresses; one service module shared with the `argocd` CLI |
| Handover | 82 | This checkpoint, ROADMAP, AFTER_MERGE, NEXT_SESSION_PROMPT |

### 1. What exists

- **Content:** five roadmaps on one library of **86 lessons** (DevOps 63, SRE 26, Platform 33, Cloud 25, ML 14);
  244 guided/free missions, 66 boss fights, 92 knowledge checks; 5 capstones (28 stages), 6 practice exams, 3 exam
  simulators (49 tasks). New since Checkpoint 8: *Dashboards with Grafana* (DevOps operations track, also in SRE).
- **Web interfaces (new):** the 🌐 Browser view in every mission with a terminal; web apps register bookmarks only
  while they really run. Four apps: **Prometheus**, **Grafana**, **AWS Console**, **Argo CD**. Each answers curl
  with HTML/JSON and the browser with a page model; saving goes through the app's own HTTP API (cookies in
  `state.browser`), advances the clock and re-checks the mission, so a mission can be solved in the UI, the
  terminal or both. Breaking the network, the service or the credentials breaks the page the way it would for real.
- **Simulator:** 236 terminal commands, 57 Kubernetes kinds, 52 Terraform resource types, 20 apt packages
  (`docs/CATALOG.md` has everything).
- **Engineering:** about 2030 tests (every reference solution, Learn example, capstone stage and exam task; each
  web app's API and pages); first load 275 of 300 kB — every web UI is its own lazy chunk.

### 2. Known gaps

- **Owner's launch to-dos are still open** (Checkpoint 7 §3): merge, Netlify/CI, GoatCounter, `npm run check:links`.
- **Web UIs are subsets:** the AWS Console covers EC2, S3, IAM, VPC, CloudWatch alarms and Billing (other services
  say "not simulated"; no alarm creation, no RDS/Lambda/ELB pages beyond target health); Argo CD has no Settings
  pages (repositories, clusters, projects), no ApplicationSets, no SSO; Grafana has no alerting, users/teams or
  plugins; Prometheus has no TSDB status page.
- ✅ *Done in steps 84–86 (Checkpoint 10).* **Only one lesson is built around a web UI** (Grafana). The AWS Console and Argo CD can solve existing missions
  but no lesson teaches them yet.
- ✅ *Done for the UIs in step 91 (Checkpoint 11).* **Browser verification is manual** (Playwright scripts in the session scratchpad, not in the repository).
- Everything in Checkpoint 7 §2 (AWS services not simulated, no prose review, PostgreSQL subset) still applies.

### 3. Must-haves before going public

Unchanged: Checkpoint 7 §3 (merge, check Netlify/CI and GoatCounter, `npm run check:links`, play the Cloud path).
Add: open each web UI once on the deployed site (Grafana lesson; the AWS Console in *AWS fundamentals*; Argo CD in
*GitOps with Argo CD*) on a desktop and on a phone.

### 4. Direction

1. **Launch** (as Checkpoint 7 §4) — the web UIs make a good LinkedIn screenshot: "the terminal and the console,
   side by side, on a simulated cloud".
2. ✅ *Done in steps 83–86 (Checkpoint 10).* **Recommended next body of work: lessons played in the web UIs already built**, kept apart from the "as code"
   lessons like *Dashboards with Grafana*: an AWS Console lesson (launch and secure a server, find the open
   security group, read the bill), an Argo CD UI lesson (create, sync, spot drift in the diff, roll back), a
   Prometheus UI lesson (explore metrics, read alerts and target errors). Small steps: content plus a few checks
   that read the state the UI changed; no new simulator.
3. **More web UIs, in order of value:** Kubernetes Dashboard / Headlamp (reads the cluster that already exists),
   Vault UI, a GitHub-like forge UI (pull requests and Actions runs for the CI lessons), Kibana-style log search over
   Loki. Each is one renderer plus a page-model module on an existing simulator.
4. Then the earlier options: optional cloud save (Checkpoint 8 §4), SRE/Platform depth, Cloud part 3.

---

## Checkpoint 8 — 2026-12-05, after step 75 (branch `claude/adoring-cray-kwebc6`, accounts groundwork)

No code changed since Checkpoint 7. The owner added the **WatchClock** repository (`4Min4m/watchclock`, a TV/movie
tracker with sign-in and GDPR handling already in production) to this session, so the accounts question can be
decided from what was really built there. This checkpoint records that review.

### The journey so far

| Phase | Steps | What it built |
|---|---|---|
| Foundations → Cloud part 2 | 1–75 | See Checkpoints 1–7 |
| Accounts groundwork | — | Review of WatchClock's sign-in, data export, account deletion, consent and privacy policy (below); no code |

### 1. What exists

- **DevQuest:** everything in Checkpoint 7 (five roadmaps, 85 lessons, 5 capstones, about 1980 tests, first load
  274 of 300 kB). Progress is **one JSON document** per learner already (save format v4, `{ active, shared }`) with
  export/import and a merge for older saves (`src/game/merge.ts`); capstone machines live separately in IndexedDB.
- **What WatchClock already has, ready to copy** (Supabase + Vercel):

  | Piece | Where in WatchClock | Reuse for DevQuest |
  |---|---|---|
  | Sign-in: email + password (confirmation on), Google OAuth, password reset, Turnstile CAPTCHA when a site key is set, the "already registered" check (empty `identities`) | `src/lib/auth.tsx`, `src/routes/login.tsx`, `auth.callback.tsx`, `auth.reset-password.tsx` | The OAuth part as is; see §4 for skipping passwords |
  | Row-level security, `(select auth.uid())` in policies, explicit grants, `revoke … from public, anon` | `supabase/sql/2026-11-30_*.sql`, `supabase/tests/05_security.sql` | One table, one policy |
  | **Right of access / portability:** `export_my_data()` returns everything as one JSON value; Settings → "Download my data" | `supabase/sql/2026-12-01_export_my_data.sql`, `src/routes/_app/settings.tsx` | DevQuest's Profile → Export already is this |
  | **Right to erasure:** `delete-account` edge function takes the user from the JWT (never from the body), deletes with the service role, rows cascade from `auth.users` | `supabase/functions/delete-account/index.ts` | Copy almost verbatim |
  | Opt-in analytics consent (banner, stored choice, nothing sent before "Allow") | `src/lib/consent.ts`, `AnalyticsConsentBanner.tsx` | Not needed: GoatCounter is anonymous and cookieless |
  | Privacy policy (controller, what is collected, legal basis per purpose, processors, EU/US processing, backups, rights, contact) and Terms (Dutch law), sign-up line "16+, terms, policy" | `src/routes/privacy.tsx`, `terms.tsx` | The structure and wording, rewritten for DevQuest |
  | Lessons learned | `docs/audit-2026-11-30.md` | Supabase's built-in email sender is rate-limited (audit H5: needs custom SMTP and a domain); free-plan database size (H8) |

### 2. Known gaps

- Everything in Checkpoint 7 §2 still applies (launch to-dos, AWS services not simulated, no prose review).
- **Accounts would break three of DevQuest's own rules**: "no backend", "no runtime network calls beyond the
  counter" and "no recurring cost" (Supabase's free plan is free but pauses a project after a week without
  activity, and has size limits). Relaxing them is the owner's decision; the About page ("no account, no server")
  and the privacy section would change with it.
- Capstone machines (IndexedDB) are not part of the progress export, so they wouldn't sync either.

### 3. Must-haves before going public

Unchanged from Checkpoint 7 §3: merge, check Netlify/CI and GoatCounter, `npm run check:links`, play the Cloud path.
Accounts are **not** a launch must-have.

### 4. Direction

1. **Launch first** (Checkpoint 7 §4); let the counter show whether people return on other devices.
2. **If accounts, recommended shape — "optional cloud save", not accounts in the app's core:**
   - **Sign in with GitHub or Google only** (Supabase OAuth): no passwords, no confirmation or reset emails, so no
     SMTP or domain (WatchClock's H5) and no CAPTCHA. GitHub suits the audience.
   - **One table** `progress (user_id uuid primary key references auth.users on delete cascade, data jsonb,
     version int, updated_at timestamptz)` with an RLS policy `user_id = (select auth.uid())`; the document is the
     existing v4 save. Conflicts between devices go through the existing `merge.ts` (XP adds up, better records win).
   - **The Supabase client loads only when someone opens "Cloud save"**, in its own chunk: no network call and no
     bundle cost for everyone else; the first-load budget stays as it is.
   - **GDPR from WatchClock:** export = the existing Profile → Export; delete = the `delete-account` function
     (cascade removes the row); a privacy policy and a sign-up line built from WatchClock's; the About page updated.
   - Netlify stays the host; the only new runtime calls are to the Supabase project, and only for signed-in users.
3. Otherwise **SRE and Platform depth** (an "incident week" capstone, a practice exam from their lessons).

---

## Checkpoint 7 — 2026-12-05, after step 75 (branch `claude/adoring-cray-kwebc6`, Cloud part 2)

### The journey so far

| Phase | Steps | What it built |
|---|---|---|
| Foundations → Cloud Engineer | 1–65 | See Checkpoints 1–6 |
| Author page, CI fix | 66–67 | "About the author" from the owner's résumé; docs-only changes skip Netlify and CI; tests yield to the event loop (CI's "Timeout calling onTaskUpdate" with every test green) |
| Load balancers and Auto Scaling | 68–69 | ALBs (target groups, health from real probes, listeners and path rules), launch templates, Auto Scaling groups (ELB health, target tracking on simulated demand, instance refresh) in the CLI and Terraform; lesson *Load balancing and Auto Scaling* |
| Managed databases | 70–71 | RDS for PostgreSQL on the PostgreSQL simulator (hidden managed machines, endpoints, subnet groups, security groups, snapshots, Multi-AZ failover, billing); lesson *Managed databases with RDS* |
| Monitoring and automation | 72–73 | CloudWatch metrics sampled every simulated minute, alarms (M of N, missing data, actions), SNS email confirmed by token, CloudWatch Logs, Lambda running Python handlers (a Python subset with `boto3` over the mock account), EventBridge schedules; lesson *Alarms and automation* |
| Three-tier capstone | 74 | *Ship a three-tier app on AWS*: five Terraform stages on the landing zone's shape — tiers + RDS, ALB + ASG in private subnets, alarms that page, a nightly snapshot Lambda, a game day |
| Handover | 75 | Cloud "Start here" text and reading list, this checkpoint, ROADMAP, AFTER_MERGE, NEXT_SESSION_PROMPT |

### 1. What exists

- **Five roadmaps on one library of 85 lessons:** DevOps Engineer (62), Site Reliability Engineer (26: 24 shared +
  2 own), Platform Engineer (33: 31 + 2), **Cloud Engineer (25: 20 + 5)**, ML Engineer (14). One progress profile.
- **Content totals:** 239 guided/free missions, 65 boss fights, 91 knowledge checks; **5 capstones** (Linux server,
  Kubernetes platform, ship the shop, landing zone, **three-tier app on AWS**), 6 practice exams, 3 exam simulators;
  a "Start here" path per roadmap that covers everything the role shows.
- **The Cloud roadmap now stands on its own:** identity (IAM), network (VPC, NAT), application tier (ALB, Auto
  Scaling), data (RDS), operations (CloudWatch, SNS, Lambda, EventBridge), cost (FinOps), all as code (Terraform,
  Packer, Ansible), and two projects that chain them.
- **Mock AWS account:** one API module per service used by both the `aws` CLI and Terraform; every resource bills
  hourly; background time (health checks, scaling, alarms, schedules) advances with the simulated clock, so `sleep`
  shows what happens overnight. A small **Python interpreter** (`src/sim/aws/py/`) runs Lambda handlers.
- **Engineering:** about 1980 tests (every reference solution, Learn example and capstone stage); first load 274 of
  300 kB. The AWS pack stays lazily loaded.

### 2. Known gaps

- The **owner's launch to-dos are still open** (Checkpoint 5 §3): merge, Netlify/CI, GoatCounter check,
  `npm run check:links` (about 200 distinct links: 192 in lessons, 52 in guides).
- **AWS still not simulated:** Route 53, ACM/HTTPS listeners, KMS, Organizations/SCPs, VPC endpoints, NLBs, ECS/EKS,
  DynamoDB, SQS, Step Functions; IAM resource policies don't take part in IAM decisions (Lambda resource policies are
  checked when SNS, EventBridge or an alarm invoke a function); the Lambda Python subset has no class definitions (except exceptions), no `with`, no sets and no third-party packages.
- **RDS** is PostgreSQL only; the SQL engine is single-table `SELECT` (no JOIN, GROUP BY).
- **Cloud lessons have no prose review** (examples and solutions are replayed by tests; explanations are not).
  Prices quoted are us-east-1 list prices as I know them.
- No accounts (progress lives in the browser, export/import). Still undecided. → *WatchClock reviewed and a
  recommended shape written down in Checkpoint 8; the decision is still the owner's.*

### 3. Must-haves before going public

1. Everything in Checkpoint 5 §3 (merge, check Netlify/CI and GoatCounter, run `npm run check:links`).
2. Play the Cloud "Start here" path once from *AWS fundamentals* on — at least one boss of each new lesson and
   stages 2 and 5 of the three-tier project — and report what felt wrong.

### 4. Direction

1. **Launch** — five career paths, free and private; post on LinkedIn.
2. Watch the counter for a few weeks (which roles people pick, how many finish a first mission, who comes back).
3. Then, recommended: **optional accounts with cloud sync** if the counter shows returning visitors (keep it optional;
   reuse the owner's WatchClock sign-up and GDPR approach), otherwise **SRE and Platform depth** (an "incident week"
   capstone and a practice exam drawn from their lessons). Cloud part 3 (Route 53 + HTTPS, KMS, VPC endpoints) after
   that.

---

## Checkpoint 6 — 2026-12-02, after step 65 (branch `claude/determined-hopper-k9q2ld`, Cloud Engineer)

### The journey so far

| Phase | Steps | What it built |
|---|---|---|
| Foundations → launch polish | 1–57 | See Checkpoints 1–5 |
| Reports and author | 58 | "Report a problem" by email while the repository is private (`REPO_PUBLIC`), an author page (hidden until `AUTHOR.name` is set) |
| Cloud depth in the simulator | 59–60 | IAM policy evaluation (explicit Deny > Allow > implicit deny, managed/inline policies, roles with trust policies, `sts assume-role`, role profiles, `simulate-principal-policy`); VPC paths (NAT gateways, egress through IGW or NAT, private paths by security group, `ssh -J`, apt timing out without a way out) |
| Cloud Engineer roadmap | 61–64 | A fifth roadmap: 20 borrowed lessons + *IAM least privilege* + *VPC design* + the Terraform **landing-zone** capstone (state, network, IAM roles, budget, drift); new Terraform resources (NAT gateway, IAM role/policy/attachment, budgets) |
| Handover | 65 | This checkpoint, ROADMAP, AFTER_MERGE, NEXT_SESSION_PROMPT |

### 1. What exists

- **Five roadmaps on one library of 82 lessons:** DevOps Engineer (62), Site Reliability Engineer (26: 24 shared +
  2 own), Platform Engineer (33: 31 + 2), **Cloud Engineer (22: 20 + 2)**, ML Engineer (14). One progress profile.
- **Content totals:** 223 guided/free missions, 62 boss fights, 88 knowledge checks; **4 capstones** (Linux server,
  Kubernetes platform, ship the shop, landing zone), 6 practice exams, 3 exam simulators; a "Start here" path per
  roadmap that covers everything the role shows.
- **Mock AWS account:** IAM that decides like AWS (checked by the `awsCan` check), VPC networking that decides
  reachability like AWS (`awsReach`), NAT gateways billed by the hour, `aws ec2 wait nat-gateway-available`, and
  Terraform for all of it.
- **Engineering:** about 1850 tests (every reference solution, Learn example and capstone stage); first load 270 of
  300 kB. Terraform provider helpers split into `kit.ts`; extra AWS resources in `awsextra.ts`.

### 2. Known gaps

- The **owner's launch to-dos are still open** (Checkpoint 5 §3): merge, Netlify/CI, GoatCounter check,
  `npm run check:links` (now 275 lesson links + 62 guide links).
- **Author page:** waiting for the owner's name, short intro and LinkedIn URL. ✅ *Written from the résumé, step 66.*
- **Cloud roadmap depth:** still mostly borrowed. Not simulated: RDS, Lambda, load balancers (ALB/NLB), Route 53,
  CloudWatch, KMS, Organizations/SCPs, VPC endpoints, IAM resource policies (bucket policies don't take part in
  IAM decisions), condition keys beyond region/username/principal tags. ✅ *RDS, Lambda, ALB + Auto Scaling and
  CloudWatch done in steps 68–73, with a lesson each (Checkpoint 7); the rest is still open.*
- **Cloud lessons have no Learn-prose review** (examples are replayed by tests; explanations are not).
- No accounts (progress lives in the browser, export/import).

### 3. Must-haves before going public

1. Everything in Checkpoint 5 §3 (merge, check Netlify/CI and GoatCounter, run `npm run check:links`).
2. Fill in the author page, or leave it hidden. ✅ *Done in step 66.*
3. Play the Cloud "Start here" path once (at least *IAM least privilege*, *VPC design* and stage 2 of the landing
   zone) and report what felt wrong.

### 4. Direction

1. **Launch** — five career paths, free and private; post on LinkedIn.
2. Watch the counter for a few weeks (which roles people pick, how many finish a first mission).
3. Then, recommended: **Cloud part 2** (an application tier: load balancer + Auto Scaling, RDS on the PostgreSQL
   simulator, Lambda, CloudWatch alarms — one simulator step and one lesson each, then a "three-tier app"
   capstone). Alternative: **optional accounts with cloud sync**, if the counter shows people coming back on
   other devices. ✅ *Owner chose Cloud part 2 (steps 68–74, Checkpoint 7).*

---

## Checkpoint 5 — 2026-12-01, after step 57 (branch `claude/determined-hopper-k9q2ld`, launch polish)

### The journey so far

| Phase | Steps | What it built |
|---|---|---|
| Foundations → Platform | 1–54 | See Checkpoints 1–4 |
| Launch polish | 55–57 | Scripted playtest of every page and lesson (desktop + phone) with fixes (paths open in the terminal, sidebar follows the current mission), `npm run check:links`; renamed to **DevQuest**; anonymous GoatCounter visitor counter |

### 1. What exists

Everything in Checkpoint 4, under the name **DevQuest**, plus a way to know it's used: GoatCounter counts
anonymous page views by route and two events (`first-mission`, `mission-completed`) — no cookies, no personal
data, honours Do Not Track, opt-out on the About page (which the owner reviewed and approved). About 1800 tests;
first load 266 of 300 kB.

### 2. Known gaps

- Further reading links still unverified (`npm run check:links` needs the owner's machine).
- No accounts: progress lives in the browser (export/import). The owner has built account sign-up with
  GDPR handling before (project "WatchClock") and may add optional accounts later.
- Role depth (capstones and exams of their own for SRE/Platform), Cloud and AI roadmaps — as in Checkpoint 4.
  ✅ *Cloud Engineer roadmap done in steps 61–64 (Checkpoint 6).*

### 3. Must-haves before going public

1. Merge, check Netlify and CI, export progress first (save format v4). The repository is private (GitHub
   Pages is off): "Report a problem" and the About page's source/license links need a public target first.
2. Check the GoatCounter dashboard shows your own first visit.
3. Run `npm run check:links` once and fix what it reports.

### 4. Direction

1. **Post on LinkedIn** — DevQuest, four career paths, free and private.
2. Watch the counter for a few weeks: which roadmaps and lessons people open, how many finish a first mission.
3. Then decide between **optional accounts with cloud sync** (keeps progress across devices; never required to
   play) and the **Cloud Engineer** roadmap — let the numbers choose. ✅ *Owner chose Cloud Engineer (steps 59–64,
   Checkpoint 6).*

---

## Checkpoint 4 — 2026-12-01, after step 54 (branch `claude/determined-hopper-k9q2ld`, Platform live)

### The journey so far

| Phase | Steps | Branch | What it built |
|---|---|---|---|
| Foundations → ML theory | 1–43 | earlier branches | See Checkpoint 1 |
| Launch-ready | 44–46 | `claude/determined-hopper-k9q2ld` | See Checkpoint 2 |
| Skills library + SRE | 47–49 | `claude/determined-hopper-k9q2ld` | See Checkpoint 3 |
| Library extras | 50 | `claude/determined-hopper-k9q2ld` | Capstones, practice exams and exam simulators borrowed by id (`Roadmap.capstones/exams/examSims`); a borrowed exam draws tasks from its home roadmap |
| Platform roadmap | 51–53 | `claude/determined-hopper-k9q2ld` | *Platform Engineer*: 31 borrowed lessons + multi-tenancy (namespace, quota, group RBAC, network fence, noisy neighbour) + golden paths and guardrails (Kustomize overlay, ValidatingAdmissionPolicy, Warn-first rollout, buggy-guardrail boss); 2 borrowed capstones, CKA/Terraform exams, CKA simulator |

### 1. What exists

- **Four roadmaps on one library:** DevOps Engineer (62 lessons), Site Reliability Engineer (26: 24
  shared + 2 own), Platform Engineer (33: 31 shared + 2 own), ML Engineer (14). Capstones and exams are
  shared the same way. One progress profile: a lesson finished anywhere counts everywhere.
- **Content totals:** 215 guided/free missions, 60 boss fights, 76 knowledge checks; 3 capstones, 6
  practice exams, 3 exam simulators; a "Start here" guide per roadmap whose path covers everything the
  role shows (tested for SRE and Platform); Learn sections on every hands-on DevOps, SRE and Platform lesson.
- **Launch pieces:** Further reading, Report a problem, About page and disclaimers, licenses, Netlify,
  brand in `src/brand.ts`.
- **Engineering:** about 1800 tests; first load 265 of 300 kB. Small simulator additions this phase:
  `kubeCanI` takes `groups`; 31 days of metric history (step 48).

### 2. Known gaps

- **Not decided:** the app's name (four roles under "DevOps Quest"); analytics (none).
- **Unreviewed by the owner:** the About page, the 4 new SRE/Platform lessons, reading links (never
  fetched), Learn prose in general.
- **Role depth:** no capstone of their own for SRE ("incident week") or Platform ("onboard three teams");
  no practice exam drawn from the SRE or Platform lessons; Backstage-style developer portals, Kyverno and
  Gatekeeper aren't simulated (guardrails use ValidatingAdmissionPolicy).
- **Simulator note:** `kubeAdmission` checks run admission hooks (quota, VAP) but not Pod Security, which
  is enforced on the apply path; missions check Pod Security by applying.
- **Content (unchanged):** ML notebook missions for the 10 theory lessons; placeholder theory in DevOps
  lessons 50–53.
- **Progress safety:** browser-only (export/import).

### 3. Must-haves before going public

1. **Merge, deploy on Netlify, turn GitHub Pages off**, export progress before opening the new version
   (save format v4), playtest one roadmap's "Start here" path on a phone.
2. **Owner's review** of the About page and one track per role.
3. **Copyright check** of content derived from paid courses, if any.
4. **Name decision** before the LinkedIn post — four roles now live under "DevOps Quest".

### 4. Direction

1. ✅ Launch-ready (44–46). 2. ✅ Library + shared progress (47, 50). 3. ✅ SRE (48–49). 4. ✅ Platform (51–53).
5. ✅ *Done in steps 55–57.* **Next (recommended): launch polish** — the name (one constant), fixes from your playtest and from
   "Report a problem", then the LinkedIn post: "one app, four career paths".
6. **Then: Cloud Engineer** — needs new simulator depth (VPC design, RDS, Lambda, IAM policies in more
   detail) on the existing mock AWS account; about half borrowed. **AI Engineer** after the ML notebook
   missions.
7. Later: a capstone per role (SRE incident week, Platform onboard-three-teams) and role practice exams
   drawn from their own lessons.

---

## Checkpoint 3 — 2026-12-01, after step 49 (branch `claude/determined-hopper-k9q2ld`, SRE live)

### The journey so far

| Phase | Steps | Branch | What it built |
|---|---|---|---|
| Foundations → ML theory | 1–43 | earlier branches | See Checkpoint 1 |
| Launch-ready | 44–46 | `claude/determined-hopper-k9q2ld` | See Checkpoint 2 |
| Skills library | 47 | `claude/determined-hopper-k9q2ld` | Lessons form one shared library (a branch can list lessons from any folder); one progress profile for every roadmap (save format v4; v3 profiles merged); daily mission per role |
| SRE roadmap | 48–49 | `claude/determined-hopper-k9q2ld` | *Site Reliability Engineer*: 24 borrowed lessons + SLOs and error budgets (Prometheus recording rules, burn-rate alerts, 30-day budget) + on call (triage, rollback, blameless postmortem); SRE "Start here"; 31 days of metric history |

### 1. What exists

- **Three roadmaps on one library:** DevOps Engineer (62 lessons), Site Reliability Engineer (26
  lessons: 24 shared with DevOps, 2 of its own), ML Engineer (14 lessons). A lesson finished in one
  roadmap counts in every roadmap that shows it; XP, level and streak are shared.
- **Content totals:** 207 guided/free missions, 58 boss fights, 74 knowledge checks; 3 capstones, 6
  practice exams, 3 exam simulators; a "Start here" guide per roadmap; Learn sections on every hands-on
  DevOps and SRE lesson.
- **Launch pieces** from Checkpoint 2: Further reading, Report a problem, About page and disclaimers,
  licenses, Netlify, brand in `src/brand.ts`.
- **Engineering:** about 1770 tests (every mission solution, every Learn example, every roadmap's
  references via `roadmapProblems`, save migrations v1–v4); first load 261 of 300 kB.

### 2. Known gaps

- **Not decided:** the app's name (now clearly too narrow: three roles); analytics (none).
- **Unverified:** reading links (never fetched); the About page and the SRE lessons are unreviewed by the
  owner; Learn prose in general is untested.
- **SRE depth:** no SRE capstone (an "incident week"), no capacity-planning or toil-automation hands-on
  lesson, no practice exam for the role; ~~the SRE roadmap has no capstones or exams of its own (those
  still belong to one folder)~~ ✅ borrowed since step 50.
- **Content (unchanged):** ML notebook missions for the 10 theory lessons; placeholder theory in DevOps
  lessons 50–53.
- **Progress safety:** still browser-only (export/import); Import now replaces the progress.

### 3. Must-haves before going public

1. **Merge, deploy on Netlify, turn GitHub Pages off**, export your progress before opening the new
   version (the save format changed), then a playtest of the DevOps and SRE "Start here" paths on a phone.
2. **Owner's review** of the About page and one track (it says explanations aren't all reviewed).
3. **Copyright check** of content derived from paid courses, if any.
4. **Name decision** before the LinkedIn post: three roles now live under "DevOps Quest".

### 4. Direction

1. ✅ Launch-ready (44–46). 2. ✅ Skills library + shared progress (47). 3. ✅ SRE roadmap (48–49).
4. ✅ *Done in steps 50–53.* **Next: Platform Engineer** — the same recipe (≈70% borrowed: Kubernetes, GitOps, Terraform,
   Crossplane, Vault, security) plus golden paths, multi-tenancy and policy as code. Then **Cloud
   Engineer**, then **AI Engineer** after the ML notebook missions. Capstones and exams should become
   library items too (a roadmap lists them like lessons), so SRE can reuse the Kubernetes capstone.
5. **Post on LinkedIn** now that DevOps and SRE are live: "one app, many career paths".

---

## Checkpoint 2 — 2026-11-30, after step 46 (branch `claude/determined-hopper-k9q2ld`, launch-ready)

### The journey so far

| Phase | Steps | Branch | What it built |
|---|---|---|---|
| Foundations → ML theory | 1–43 | earlier branches | See Checkpoint 1 below |
| Launch-ready | 44–46 | `claude/determined-hopper-k9q2ld` | Public "Further reading" instead of the author's notes, "Report a problem" (pre-filled GitHub issue), About page with disclaimers, MIT + CC BY-NC-SA licenses, app name in one constant, Netlify as the only host, ML "Start here" with three paths through all 14 lessons |

### 1. What exists

Everything in Checkpoint 1, plus what a public launch needs:

- **No private references:** every lesson (76) has 1–3 free official documentation links shown as
  "📚 Further reading"; `sources:` is authoring metadata only. A content test rejects "your notes" in
  learner-facing text and requires reading links on every lesson.
- **Feedback without a backend:** "⚑ Report a problem" under every mission, in the footer and on the
  About page opens a GitHub issue pre-filled with the lesson, mission, last ten commands and failing
  checks.
- **About & disclaimers** (`#/about`, `src/content/about.md`): simulated tools, AI-assisted authoring,
  unofficial exams and trademarks, privacy (no tracking, progress in the browser), license. Exam pages
  carry a one-line disclaimer.
- **Licenses:** MIT for code (`LICENSE`), CC BY-NC-SA 4.0 for `src/content/` (`LICENSE-CONTENT.md`).
- **Hosting:** Netlify only (`netlify.toml`: build with Pyodide, cache and security headers).
- **Brand in one place:** `src/brand.ts` (name, tagline, repo URL; fills the page title).
- **ML guide:** three paths — first model, MLOps, LLM apps.
- About 1740 tests; first load 255 of 300 kB.

### 2. Known gaps

- **Not decided:** the app's name (still "DevOps Quest"); whether analytics are ever wanted.
- **Unverified:** the 76 lessons' reading links were written from memory (never fetched); the About text
  speaks for the owner and needs the owner's read.
- **Content:** ML notebook missions for the 10 theory lessons; placeholder theory in lessons 50–53; no
  cloud or "incident week" capstone; Learn prose unreviewed.
- ~~**Architecture:** a lesson still belongs to one roadmap folder; a second role would copy lessons.~~ ✅ shared library, step 47
- Simulator gaps as in `docs/ROADMAP.md` §3.

### 3. Must-haves before going public

1. **Owner's review:** read the About page; skim one track's theory and Learn prose (the About page
   says explanations aren't all reviewed — keep that true or update it).
2. **Copyright check:** content derived from paid courses, if any, rewritten before posting.
3. **Name check** before building a brand on it (GitHub, domain, LinkedIn).
4. **Merge, deploy on Netlify, turn GitHub Pages off**, then a 15-minute playtest on a phone.

### 4. Direction

Unchanged from Checkpoint 1, with phase 1 done: ✅ **2. skills library + role paths refactor** (step 47),
✅ **3. SRE roadmap** as the first new role (steps 48–49) (then Platform, then Cloud), **4. AI Engineer**
after the ML notebook missions. Post on LinkedIn once DevOps (and ideally SRE) is live.

---

## Checkpoint 1 — 2026-11-30, after step 43 (branches merged into `main`)

### The journey so far

| Phase | Steps | Branch | What it built |
|---|---|---|---|
| Foundations | 1–8 | early branches | Scaffold, virtual filesystem, bash-subset shell, Linux commands, mission engine and validators, XP/levels/hearts/streaks, Docker engine + Dockerfile + Compose, badges, daily mission, spaced review, Interview Mode, knowledge checks, systemd, network and performance tools |
| Breadth | 9–16 | early branches | Git, Kubernetes, CI/CD (GitHub Actions, GitLab), GitOps (Argo CD), AWS mock account, Terraform, Ansible, observability, security, incident response, packs loaded on demand, ML roadmap samples (Pyodide, MLflow, DVC) |
| Depth | 17–33 | `claude/great-fermi-yeldnt` | Shell gaps (arrays, jobs, GNU sed, jq), capstones, cert-manager, Gateway API, CKA/CKAD/CKS practice exams and exam simulators on kubeadm clusters, routed networks, Kustomize, disks/LVM, runtime & supply-chain security, quotas, lessons 56–62, walkthrough for stuck learners |
| Learning support | 34–42 | `claude/zen-keller-7xq3yy` | "Start here" page with six learning paths, a Learn section (concept, worked example with real simulator output, cheat-sheet, mistakes) on all 57 hands-on lessons, about 15 simulator fidelity fixes, walkthrough for notebooks and capstones, handover docs |
| ML theory | 43 | `claude/zen-keller-7xq3yy` | Ten ML Engineer theory lessons with knowledge checks (NumPy → LLM basics), written from general knowledge |

### 1. What exists

A free, fully client-side learning app (no backend, no accounts, no runtime cost): practise in a
simulated terminal with Duolingo-style progression.

- **Simulators (about 40 tools, TypeScript):** Linux (bash subset, systemd, users/sudo, cron, nginx,
  iptables, BIND, routing, disks/LVM), Docker + Compose, Git (real SHA-1 objects), GitHub Actions /
  GitLab CI, Argo CD, Kubernetes (several clusters, kubeadm nodes over ssh, security, Istio,
  cert-manager, Gateway API), a mock AWS account with billing, Terraform, Ansible, Packer, Crossplane,
  Prometheus/Alertmanager/Loki, trivy, Vault, PostgreSQL, Kafka, Python notebooks (Pyodide), MLflow, DVC.
- **Content:** DevOps roadmap — 62 lessons, 199 hands-on missions, 56 boss fights, 72 knowledge
  checks. ML Engineer roadmap — 14 lessons (4 hands-on samples, 10 theory + quiz). 3 capstones, 6
  practice exams, 3 exam simulators (CKA, CKAD, CKS style).
- **Learning support:** "Start here" paths per goal, Learn sections on every hands-on DevOps lesson,
  hints, walkthroughs everywhere.
- **Game layer:** XP, levels, hearts, streaks, badges, daily mission, spaced review, recommendations,
  Interview Mode, exam history.
- **Engineering:** about 1750 tests (every mission's reference solution and every Learn example are
  played), CI with a first-load budget (252 of 300 kB), all content in YAML, an authoring script that
  drafts lessons from notes.

### 2. Known gaps

- **Content:** ML hands-on notebook missions for the 10 new ML lessons; ~~the ML "Start here" guide
  still lists only the 4 sample lessons~~ ✅ step 46; placeholder theory in lessons 50–53; ML content not from the
  owner's notes; no cloud capstone and no "incident week" capstone; Learn prose is untested and
  unreviewed.
- **Simulator gaps** (`docs/ROADMAP.md` §3): script errors without line numbers, PostgreSQL without
  JOIN/GROUP BY, `dig` SOA, `docker history`, `column`, `wget` in alpine, some kubectl commands.
- **Owner's open items:** the three decisions in `docs/AFTER_MERGE.md` (half XP for capstone
  walkthroughs, the learning-path order, ~~the "In your notes" chapter names~~ ✅ removed in step 44);
  ~~stale "4 sample ML lessons" text in `docs/ROADMAP.md` and `docs/AFTER_MERGE.md`~~ ✅ step 46;
  ~~deployed to both GitHub Pages and Netlify (pick one)~~ ✅ Netlify, step 45; confirm the last CI run on `main` (with Pyodide) is green; export your own
  progress now and then.

### 3. Must-haves before going public (never discussed before)

1. ✅ *Done in step 44.* **De-personalise the app.** "📓 From your notes", "In your notes: 03-Linux" and `sources:` pointing
   into a private vault mean nothing to other users. Replace them with "Further reading" (public, free
   official docs). Biggest blocker for a LinkedIn launch.
2. ✅ *License and disclaimers done in step 45 (the paid-course question is still open).* **Legal:** there is **no LICENSE file** — choose one (code and content may differ, e.g. MIT for
   code, CC BY-NC for content). CKA/CKAD/CKS/LFCS are Linux Foundation trademarks: keep "modelled on,
   unofficial" and add a disclaimer. If any vault notes came from paid courses, content derived from
   them is a copyright risk once public.
3. ✅ *Done in step 45.* **Feedback channel:** a "Report a problem" button that opens a pre-filled GitHub issue (mission id,
   last commands) — no backend needed.
4. ✅ *Decided in step 45: none for now.* **Usage measurement:** today there is no way to know if anyone uses it. A privacy-friendly counter
   (GoatCounter, Plausible) conflicts with "no runtime network calls" — the owner's decision.
5. **Progress loss:** progress lives only in the browser. The backup reminder helps; sync (GitHub Gist
   login or a small backend) is needed before anything is paid.
6. **Name:** "DevOps Quest" is too narrow for SRE / Platform / AI roadmaps and may be taken — check
   before building a brand on it.
7. ✅ *Disclosed on the About page (step 45); the personal review is still open.* **Honesty:** much content was written with AI help. Disclose it, and review at least one track
   personally; content correctness becomes the owner's reputation.

### 4. Direction (owner's vision and the recommendation)

**Vision:** more roadmaps reusing the common lessons — SRE, Cloud Engineer, Platform Engineer, AI
Engineer, Forward Deployed Engineer — with a learning path that stands on its own (not "check your
notes"), introduced on LinkedIn, possibly earning money.

**Architecture change first:** today a lesson belongs to exactly one roadmap folder and ids are unique
across roadmaps, so an SRE roadmap would have to copy lessons. Move to a **skills library + role
paths**: lessons become modules owned by no roadmap; a role is an ordered path through shared modules
plus its own modules (like the "Start here" paths); progress is per module, so Linux done for DevOps
counts for SRE.

| Role | Reuse | New content |
|---|---|---|
| SRE | ~70% | SLOs/error budgets, capacity planning, toil automation, postmortems, on-call simulation |
| Platform Engineer | ~70% | internal developer portal, golden paths, multi-tenancy, policy as code |
| Cloud Engineer | ~50% | more AWS (VPC design, RDS, Lambda), well-architected reviews; Azure/GCP later |
| AI Engineer | ML basics + MLOps | LLM apps, RAG, evals, agents — a deterministic mock model, or optional "bring your own API key" |
| Forward Deployed Engineer | scattered | customer-environment debugging, APIs/integrations, SQL, scripting, demos — least defined, last |

**Value:** Opsipelago is free. Its value is reputation and opportunities from a strong LinkedIn portfolio piece.

**Recommended order:**
1. ✅ *Done in steps 44–46.* **Launch-ready (2–3 steps):** de-personalise (Further reading), Report-a-problem link, disclaimers
   and an About page, license, ML guide updated with the new lessons, pick one host, decide on analytics.
2. **Refactor to skills library + role paths (1–2 steps).**
3. **SRE roadmap** (cheapest, best "one app, many career paths" story), then **Platform**, then **Cloud**.
4. **AI Engineer** after the ML hands-on notebook missions.

Post on LinkedIn after phase 1 with DevOps (and ideally SRE) live — don't wait for every roadmap.
