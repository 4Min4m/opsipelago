# Launch readiness

The brief's checklist (BRIEF §Phase 6, item 3), each line with its evidence. **Done** means the evidence is in the
repository and checked by tests or a report. **Owner** means only the owner can do it, because it needs the live
site, a GitHub or host setting, a decision, or real people. Launch when every line is ticked.

**This file is the launch-readiness checklist** (job C in `CLAUDE.md`). Status on 2026-12-24, after step 225 (steps up to
213 merged by 2026-12-23). Since step 141: the product is renamed Opsipelago
(step 143), the address is decided (`opsipelago.pages.dev`, mirror `opsipelago.netlify.app`, step 144), the repository
is public and reports open GitHub issues (step 145). The current facts are in [STATUS.md](STATUS.md).

**Overall:** the code side of every line is done. **Done by the owner on 2026-12-18:** the merge, the repository
rename, `last-mit-release`, the Netlify rename, `MIRROR_URL`, the GitHub settings and one live report. Later the same day: the Cloudflare Pages project, the ruleset *Active* on the default branch, and both sites pass the
monitor; a real outage (before the Pages project existed) opened issue #31, so the alert path works; the deliberate failure on 2026-12-20 (issue #35) showed the automatic close as well. **Done on
2026-12-19:** steps 151–154 merged, the repository topics fixed, the drift check green on `main` (its issue #33 closed
by itself). **Done on 2026-12-20:** the link preview checked in LinkedIn's Post Inspector (3; its two notes fixed in step 160) and the
owner's own devices tested in place of the friend test (10). **Not launch-ready yet:** the BCP drill (5) and the design-QA review (8).

| # | Brief's line | Status | Evidence / what is left |
|---|---|---|---|
| 1 | Phase 1 audit: no open items (or each one accepted by me in writing) | **Done** | [01-legal-report.md](prelaunch/01-legal-report.md) "C2 answers": every recommendation accepted on 2026-12-14; [accuracy-review.md](prelaunch/accuracy-review.md) (C2, accepted); [similarity-report.md](prelaunch/similarity-report.md): 0 passages over the threshold. One action left from that phase: create the `last-mit-release` tag (launch day, step 3). |
| 2 | Legal pages live and linked | **Done in the build; live = Owner** | About, Privacy, Terms, Sources, License: `src/content/pages/`, linked from the footer and the Menu, prerendered (`e2e/pages.e2e.ts`, `e2e/prerender.e2e.ts`). "Live" once the site is deployed from `main`. Read the About page once: it says "all content was reviewed by the author" in your name. |
| 3 | Landing page, meta tags, OG images and sitemap live; link preview checked with LinkedIn Post Inspector | **Done** | ✅ **Post Inspector (2026-12-20):** the owner checked the home page, a path page and an achievement page; every preview showed. Its notes, fixed in step 160: no author (now `<meta name="author">` from `AUTHOR.name`), an achievement description under 100 characters (every prerendered description is now ≥ 100, titles say "learn DevOps and more": `src/ui/metaLength.test.ts`); "no publication date" is accepted (the pages are not articles). Landing `src/ui/landing/` (`e2e/landing.e2e.ts`); head tags `src/ui/meta.ts`; 47 prerendered pages + `sitemap.xml` + `robots.txt` (`scripts/prerender.tsx`, `e2e/prerender.e2e.ts`); share images `public/og/` (`og.test.ts`). The address is in `.env` and the images are rendered for it (step 144). LinkedIn caches a preview for about a week: after this change is live, paste a page into linkedin.com/post-inspector again to refresh it. |
| 4 | Cloudflare Pages live; Netlify mirror redirect enabled | **Owner** | Steps in [ops/cloudflare-pages-setup.md](ops/cloudflare-pages-setup.md): Cloudflare project `opsipelago`, Netlify site renamed to `opsipelago`. The mirror's 301 to `opsipelago.pages.dev` is in `netlify.toml`, above the SPA rule, commented out (brief §2.3: enable it at launch; turn it off if the primary is down, [ops/RUNBOOK.md](ops/RUNBOOK.md)). Both answer under the new names and pass the monitor (2026-12-18); the 301 is the launch-day step. |
| 5 | Monitoring tested with a deliberate failure; one runbook drill done | **Half done: the drill = Owner** | ✅ **Deliberate failure (2026-12-20):** `MIRROR_URL` pointed at a missing site opened [issue #35](https://github.com/4Min4m/opsipelago/issues/35) at 14:14 UTC; with the address restored, the next run commented "Recovered" and closed it by itself at 14:17 (checked through the API in step 159). Monitor workflow and the external uptime monitor: [ops/monitoring.md](ops/monitoring.md). Deliberate failure, no code change: set the repository variable `MIRROR_URL` to an address that does not exist (for example `https://opsipelago-no-such-site.pages.dev`), run *Actions → Monitor*: an `outage` issue opens. Restore the variable and run it again: the issue is commented and closed. Drill: [ops/BCP.md](ops/BCP.md) scenarios 2 + 3 (restore the latest release to a new static site); write it in the drill log at the end of BCP.md. |
| 6 | Export, import and transfer tested | **Done** | `src/storage/roundtrip.test.ts`, `src/storage/*.test.ts`, `src/game/backupFile.test.ts` (backup files and move links); in a browser: `e2e/backup.e2e.ts`, `e2e/journeys.e2e.ts` (a backup file and a move link arrive whole in another browser context), `e2e/storage.e2e.ts`. On real devices: the friend test's Part 3 (line 10). |
| 7 | Achievement cards tiers 2–4 working | **Done** | `e2e/achievements.e2e.ts` (tier 2 toast after the tenth hands-on mission, tier 3 stage and project cards, tier 4 path results step); cards in three sizes: `e2e/journeys.e2e.ts`; public achievement pages: `e2e/achievement-pages.e2e.ts`. |
| 8 | Design implemented; `design-gaps.md` and `design-qa.md` reviewed by me | **Implemented; review = Owner** | Steps 118–133 in [prelaunch/PLAN.md](prelaunch/PLAN.md); [design-qa.md](prelaunch/design-qa.md) (screens at 320–1440 px, both themes; `e2e/design-qa.e2e.ts`; side-by-side screenshots: `npm run design:qa`); [design-gaps.md](prelaunch/design-gaps.md). Two behaviour changes to accept: the compact header up to 1279 px, and the footer's links in the Menu on phones ([05-quality-report.md](prelaunch/05-quality-report.md), decision 1). |
| 9 | Contrast and Lighthouse budgets met | **Done** | [contrast-report.md](prelaunch/contrast-report.md): 435/435 WCAG pairs pass; [lighthouse-report.md](prelaunch/lighthouse-report.md): Performance 93–98 on the landing page (budget 90), Accessibility, Best Practices and SEO 100 on 11 pages (budget 95), measured on the production build locally. Against the live site: *Actions → Live checks → Run workflow*, `lighthouse` ([ops/monitoring.md](ops/monitoring.md) §4, step 158). The first live run (2026-12-20) scored the landing page 89 once, every other score 100; since step 160 the landing page's performance is the median of 3 runs. |
| 10 | Friend test with 5 people done; blocking issues fixed | **Done (adapted by the owner)** | ✅ **2026-12-20:** with few testers available, the owner tested on their own devices and found nothing blocking; engines are covered by CI (below). Real visitors' reports after launch take the place of the five people. Script and record sheet: [qa/FRIEND-TEST.md](qa/FRIEND-TEST.md). Engines covered by CI since step 158: the journeys (`journeys.e2e.ts`) also run on WebKit (Safari's engine, desktop and an iPhone) and Firefox; real devices and real people are still this line. Send the blocking issues back; each is fixed in a new session. |

## Launch day, in order

1. ✅ (2026-12-18) **Merge** `claude/practical-ritchie-bom7vx` into `main`: on GitHub, *Pull requests → New pull request*, base `main`,
   compare `claude/practical-ritchie-bom7vx`, *Create* and *Merge*. CI must be green.
2. ✅ (2026-12-18) **Rename the repository** `4Min4m/DevQuest` → `4Min4m/opsipelago`, right after the merge (the links already point
   there; until the rename they 404). In the web UI only: *Settings → General → Repository name*; no `git` command is
   needed when you have no clone. Order and what it breaks: [ops/repository-settings.md](ops/repository-settings.md) §0.
3. ✅ (2026-12-18) **Create the tag** `last-mit-release` on commit `2fca69b` (step 112, the last commit under MIT; step 113). It
   exists only in a session's working copy, so make it in the web UI:
   1. Open `https://github.com/4Min4m/opsipelago/tree/2fca69bf20855592f481bcd98ffb47792c3e8968`; in the branch menu
      type `mit-release-point` and choose *Create branch mit-release-point from 2fca69b*.
   2. *Releases → Draft a new release → Choose a tag*: type `last-mit-release`, *Create new tag on publish*; *Target*:
      `mit-release-point`; title "Last MIT release"; *Publish release*. (No workflow runs: only `v*` tags build.)
   3. *Branches*: delete `mit-release-point` (the tag and the release stay).
4. **Hosts:** ✅ Netlify renamed, ✅ Cloudflare Pages live (2026-12-18). Create the Cloudflare **Pages** project `opsipelago` (not a Worker:
   see step 0 of the setup) ([ops/cloudflare-pages-setup.md](ops/cloudflare-pages-setup.md)) and run the checks after a
   deploy. Once the primary answers, uncomment the 301 in `netlify.toml` (lines 22–25).
5. **GitHub settings**: the checklist in [ops/repository-settings.md](ops/repository-settings.md) §2 (security
   features, Actions permissions, a ruleset for `main`, labels, topics, social preview, Discussions, one live report).
   ✅ (2026-12-23) The new wording of step 198: social preview uploaded, description pasted. Left: refresh the home page in
   LinkedIn Post Inspector once step 208 is merged (the share image has a new address, so the old picture goes).
6. **Monitoring**: the uptime monitor and `MIRROR_URL`, ✅ the deliberate failure (issue #35), one drill (line 5). Optional:
   the Codeberg mirror (`CODEBERG_TOKEN`, `CODEBERG_REPO`).
7. **Checks on the live site**: LinkedIn Post Inspector (line 3), Lighthouse against it (*Actions → Live checks*, line 9), and
   the GoatCounter dashboard shows your own visit ([ops/analytics.md](ops/analytics.md)).
8. **Friend test** with 5 people (line 10), then fix what blocks.
9. **First release**, in the web UI: edit `package.json` on `main` (pencil), set `"version": "1.0.0"` (the app shows it
   as `APP_VERSION`), *Commit changes*. Then *Releases → Draft a new release*, tag `v1.0.0` (*Create new tag on
   publish*), target `main`, *Publish release*. `release.yml` attaches the zipped build to that release (the backup
   the BCP restores from); if no *Release* run appears under *Actions* within a minute, run it by hand: *Actions →
   Release → Run workflow*, tag `v1.0.0`.

## Also open (moved from `AFTER_MERGE.md`, step 150)

The rest of the old after-merge list that still applies. The branch notes and the decisions already taken are in
[HISTORY.md](HISTORY.md) "Branch notes".

### After the first deploy

- [x] ✅ (2026-12-19) **After merging steps 151–153 — topics and the drift check:** on the repository page, the ⚙ next to "About" →
      Topics: add `kubernetes`, `platform-engineering` and `ci-cd`; remove `paltform-engineering` and `cicd` (typos
      the drift check found). Then *Actions → Drift → Run workflow*: it should pass once both hosts have built the
      merge (each now serves `/version.json`). From then on it runs weekly and after every push to `main`, and opens
      a `drift` issue when something is out of step ([ops/monitoring.md](ops/monitoring.md) §3).
- [ ] **Netlify:** the site's *Deploys* page shows the build of `main` used `netlify.toml` (build command
      `npm run fetch:python && npm run build`, publish `dist`); the file overrides the Netlify UI. To stop previews
      for pull requests: *Site configuration → Build & deploy → Branches and deploy contexts* → Deploy Previews
      *None*, Branch deploys *Deploy only the production branch* (also lowers credit use, [ops/BCP.md](ops/BCP.md)).
- [x] ✅ (2026-12-19, green on a332c43) **CI on `main`** (Actions tab): two jobs. *test*: typecheck, the unit tests (with Pyodide), build and the
      first-load budget. *e2e*: the Playwright suite (desktop, a Pixel 7, the component gallery); on a failure its
      report is an artifact. A push that only changes docs runs neither.
- [ ] **Actions → Monitor** once by hand; the Codeberg mirror if wanted (`RUNBOOK.md` "Codeberg mirror").
- [ ] **GoatCounter:** open https://devquest.goatcounter.com; your own visit appears within a minute. Start a mission
      and look for the `mission-started` event ([ops/analytics.md](ops/analytics.md)). Settings → *Ignore IPs*, or
      Profile → Settings → switch the counter off in your own browser.

### Try it on the deployed site (desktop and phone)

- [ ] A lesson's **Further reading** links; a mission's **Report a mistake** (tick *Include my last commands*): it
      opens a filled GitHub issue form; don't submit it unless it is the one live test (repository-settings §2).
- [ ] **About & disclaimers** once: it speaks in your name (`src/content/pages/about.md`, `author.md`).
- [ ] Each path's **Start here** (DevOps, SRE, Platform, Cloud, ML, AI) and one boss per path; lessons finished in one
      path are ticked in the others.
- [ ] The first mission of each web-UI lesson (AWS Console, Argo CD, Prometheus, Grafana, Headlamp, Vault, Loki
      Explore, GitHub, Grafana alerting) and the **Sandbox** presets.
- [ ] **Projects**: *Build a landing zone* and *Ship a three-tier app on AWS* (stage 5 is a game day).
- [ ] **Export your progress** (Profile → Backup & restore) before testing on the live site.

### Open decisions (each a one-line change if you disagree)

- [ ] **The ML paths** in `src/content/ml-engineer/guide/start.yaml` are my proposal.
- [ ] **The AI Engineer path** (`AI_ENGINEER` in `src/game/roadmaps.ts`, `src/content/ai-engineer/guide/start.yaml`): its borrowed lessons and three routes.
- [ ] **The Cloud roadmap** (`CLOUD` in `src/game/roadmaps.ts`) and its "Start here" path
      (`src/content/cloud/guide/start.yaml`) are my proposal.
- [ ] Half XP for capstone stages solved with the walkthrough (`assistedStageXp` in `src/game/walkthrough.ts`) and
      the order of the DevOps learning paths (`src/content/devops/guide/start.yaml`).

### Check once (written without your review)

| What | Where | Note |
|---|---|---|
| Further reading links (about 200 distinct: 192 in lessons, 52 in the guides) | the `reading:` blocks | Written from memory. **Run *Actions → Live checks → Run workflow*, `links`** (step 158; `npm run check:links` where the network reaches the docs sites) (a default Claude cloud session blocks most of them): it lists every link that doesn't answer, with the file it's in. |
| "Try it on a real system" places (13) | `src/config/practice.json` | Addresses confirmed by web search, not opened. The same *Live checks* run (`links`) opens them; read once what each says it costs (`needs`). |
| Reworded quiz prompts | lessons 10–14, 18, 20 | "What do your notes say…" became neutral questions; the answers didn't change. |
| About page | `src/content/pages/about.md` | The honesty and trademark statements. |
| SRE roadmap | `src/game/roadmaps.ts` (`SRE`), `src/content/sre/` | Which DevOps lessons it borrows and in what order; the theory and boss fights of the SLO and on-call lessons; the SRE "Start here" path. |
| Platform roadmap | `src/game/roadmaps.ts` (`PLATFORM`), `src/content/platform/` | The borrowed lessons and their order; the tenancy and golden-path lessons (their bosses especially). |
| Cloud lessons and project | `src/content/cloud/` | *IAM least privilege*, *VPC design* and the landing-zone capstone: theory, explanations and boss stories. Prices quoted (NAT gateway ~$33/month) are us-east-1 list prices as I know them. |
| IAM and VPC behaviour | `src/sim/aws/iam.ts`, `vpc.ts` | Evaluation order and reachability follow AWS's documented rules; resource policies (bucket policies) are not part of IAM decisions yet. |
| Cloud part 2 lessons and project | `src/content/cloud/03-elb-asg.yaml`, `04-rds.yaml`, `05-monitoring.yaml`, `capstones/three-tier.yaml` | Theory, explanations and boss stories (written by me, replayed by tests). Timings follow AWS's documented behaviour roughly (an ALB provisions in about 2 minutes, an RDS instance in 5, alarms evaluate at period boundaries). |
| Lambda's Python | `src/sim/aws/py/` | A subset: functions, dicts, lists, exceptions, `json`/`os`/`time`/`logging`/`datetime`, `boto3` clients for the simulated services. Anything else says "not simulated". |
| Metric history | `src/sim/obs/metrics.ts` | Models now keep 31 days (for 30-day SLO windows); long ranges are sampled coarsely. All existing missions still pass. |

| Web UIs | `src/sim/browser`, `src/sim/obs/web.ts`, `src/sim/grafana/`, `src/sim/aws/console/`, `src/sim/argocd/web.ts`; renderers in `src/ui/browser/apps/` | Their look follows each product loosely (no logos or copied assets; names are used to say what is simulated). Things that aren't simulated say so on the page. |
| *Dashboards with Grafana* | `src/content/devops/63-grafana.yaml` | Theory, explanations and boss story (written by me, replayed by tests). |
| Headlamp, Vault and Explore lessons | `src/content/devops/66-headlamp-ui.yaml`, `67-vault-ui.yaml`, `68-loki-explore.yaml` | Theory, explanations and boss stories (written by me, replayed by tests, played in a browser). In the Vault boss the unseal keys sit in a break-glass file on the machine, a lab shortcut: check the text doesn't read as advice to do that for real. |
| *Breach week* project | `src/content/devsecops/capstones/breach-week.yaml` | The story, the explanations and the advice after an incident (written by me, replayed by tests, started in a browser). |
| LogQL behaviour | `src/sim/obs/logql.ts` | Follows Loki 3's documented rules (left-open range windows, `__error__` on parser failures, a pipeline error only when such a line reaches a metric aggregation). The gaps are listed in `docs/CONTENT_ROADMAP.md`. |

### Before posting

- [ ] **Content you own:** if any vault notes came from paid courses, content derived from them is a copyright
      risk once public. Skim the theory of a track you took a course on.
- [ ] **Review one track personally** (the Linux track is the most visited). The About page says all content was
      reviewed by the author; make that true or change the sentence.

