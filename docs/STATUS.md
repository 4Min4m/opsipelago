# Opsipelago: status snapshot

**This file is the current status snapshot** (job B in `CLAUDE.md`, "Change history, status and documentation").
It is kept true at the end of every session that changes a product fact; its numbers are generated
(`npm run readme`, checked by `scripts/lib/readme.test.ts`). Called `docs/ROADMAP.md` until step 150, when its
assessment after step 96 (open gaps, larger options) moved to [CONTENT_ROADMAP.md](CONTENT_ROADMAP.md) §7. Where else
to look: the change log is
[HISTORY.md](HISTORY.md) ("Changes (newest first)"), the launch checklist [LAUNCH-READINESS.md](LAUNCH-READINESS.md),
the content plans after launch [CONTENT_ROADMAP.md](CONTENT_ROADMAP.md), how the code is organised `CLAUDE.md`.

## Status snapshot (2026-12-24, after step 225)

| | |
|---|---|
| Name | **Opsipelago** (DevQuest until step 143, 2026-12-16) |
| What it is | A free, fully client-side, gamified app for practising DevOps and platform work in simulated tools. No accounts, no backend, no runtime AI calls. Free. |
| Code licence | FSL-1.1-MIT (source-available; versions up to the tag `last-mit-release` were MIT) |
| Content licence | CC BY-NC-SA 4.0 (`src/content/`) |
| Repository | Public, `github.com/4Min4m/opsipelago` (renamed from `4Min4m/DevQuest` on 2026-12-18; the old address forwards). Settings checklist done, the `main` ruleset active on the default branch ([ops/repository-settings.md](ops/repository-settings.md) §2). Report flow tested live (issue #30, closed). |
| Primary host | Cloudflare Pages, `opsipelago.pages.dev`: live since 2026-12-18; the monitor passed on it and on the mirror (2026-12-18 21:11 UTC). |
| Mirror | Netlify, `opsipelago.netlify.app`, same commit; its 301 to the primary is written in `netlify.toml`, commented out until launch. Renamed and answering (2026-12-18); `MIRROR_URL` set, the monitor green. |
| GitHub Pages | Off (no workflow since step 45; the API reports no Pages site). Emergency option only. |
| Counter | GoatCounter `devquest.goatcounter.com` (name kept on purpose), production only, honours Do Not Track and the opt-out. |
| Reports | "Report a mistake" opens a pre-filled GitHub issue form in the public repository (email as the fallback). |
| App version | `0.1.0` in `package.json`; no `v*` release yet. |
| Tags | `last-mit-release` on GitHub (with a release); no `v*` release tags. |
| `main` | This snapshot describes `main` as of step 225 (written on the branch, true once it is merged; what is merged is on GitHub's pull requests). Last merge before it: steps up to 213 in [4Min4m/opsipelago#46](https://github.com/4Min4m/opsipelago/pull/46) (2026-12-23). The monitor's outage path is proven both ways (issue #35 opened and closed itself). The commit each host serves: the drift check. |
| Tests | Vitest: 220 test files; Playwright: 44 spec files (desktop, Pixel 7, component gallery; since step 158 the journeys also on WebKit desktop, an iPhone and Firefox), run in CI. Lighthouse on the live site and the link check: *Actions → Live checks* (by hand). Test counts: the CI log. Both file counts are checked (`scripts/lib/docs.test.ts`). |
| First load | 287 kB of 300 kB (91 kB gzip; checked by `scripts/check-bundle.mjs`, which fails when this row is more than 1 kB off) |
| Launch | Not launched. Code side done; the owner's steps are in [LAUNCH-READINESS.md](LAUNCH-READINESS.md). |

<!-- generated:try -->
**Try it: [opsipelago.pages.dev](https://opsipelago.pages.dev)**, free, no account. Source: [github.com/4Min4m/opsipelago](https://github.com/4Min4m/opsipelago).
<!-- /generated:try -->

**What it holds:**

<!-- generated:numbers -->
| | |
|---|---|
| Career paths | 11 |
| Lessons (one shared library) | 124 |
| Hands-on missions | 427 |
| Boss fights (a broken system, no hints) | 105 |
| Knowledge checks | 134 |
| Capstone projects | 11 |
| Practice exams | 11 |
| Exam simulators | 7 |
| Simulated commands | 259 |
| Simulated web consoles | 14 |
<!-- /generated:numbers -->

**Career paths** (one shared library; a lesson can be on several paths):

<!-- generated:paths -->
- **DevOps Engineer**: 79 lessons
- **Site Reliability Engineer**: 33 lessons
- **Platform Engineer**: 44 lessons
- **Cloud Engineer**: 29 lessons
- **Linux System Administrator**: 22 lessons
- **DevSecOps Engineer**: 34 lessons
- **Database Reliability Engineer**: 40 lessons
- **OpenShift Engineer**: 32 lessons
- **ML Engineer**: 15 lessons
- **AI Engineer**: 47 lessons
- **Junior / Career changer**: 28 lessons
<!-- /generated:paths -->

**Consoles:**

<!-- generated:consoles -->
- In the Browser: Metrics Console (simulated Prometheus), Alert Routing Console (simulated Alertmanager), Dashboards Console (simulated Grafana), Cloud Console (simulated AWS Management Console), GitOps Console (simulated Argo CD), Cluster Explorer Console (simulated Headlamp), Container Platform Console (simulated OpenShift), Secrets Console (simulated Vault), Code Hosting Console (simulated GitHub), Pipelines Console (simulated GitLab), Automation Server Console (simulated Jenkins), Database Console (simulated pgAdmin 4), Event Streaming Console (simulated Kafka UI), Experiment Tracking Console (simulated MLflow).
- Beside the terminal: Containers Console (simulated Docker), Cluster Console (simulated Kubernetes), Cloud Network Console (simulated AWS), Chart Console (simulated Prometheus queries).
<!-- /generated:consoles -->

Everything it contains and simulates, command by command: [CATALOG.md](CATALOG.md) (generated). The newest
checkpoint (known gaps, must-haves, direction): [CHECKPOINT.md](CHECKPOINT.md).
