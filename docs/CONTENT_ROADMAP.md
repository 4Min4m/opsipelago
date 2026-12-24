# Content roadmap — after launch

Written at step 105 (2026-12-14). The pre-launch brief puts **new lessons out of scope until launch**
(`docs/prelaunch/BRIEF.md`, "Out of scope"), so everything here starts after step 141. Numbers below are from
`docs/CATALOG.md`; proposals are ordered by **value ÷ effort**, where effort is mostly "how much new simulator
does it need". Each item notes what it reuses. Pick by number; I recommend the order given.

## Where content stands

124 lessons in one library across 10 roadmaps (DevOps 79, SRE 33, Platform 44, Cloud 29, Linux 22, DevSecOps 34, Database Reliability 40, OpenShift 32, ML 22,
Junior 25); 427 hands-on missions, 105 boss fights, 134 knowledge checks; 11 capstones; 11 practice exams; 7 exam simulators (CKA/CKAD/CKS/LFCS/Terraform/EX280
style and Cloud operations, AWS-style); 14 web UIs (Prometheus, Alertmanager, Grafana incl. Explore and Alerting, AWS Console, Argo CD, Headlamp, Vault, GitHub-like
forge, GitLab, Jenkins, MLflow, pgAdmin, Kafka UI, OpenShift web console). Interview Mode offers authored practice interviews (27, steps 164–165, 173, 214 and 224) next to a replay of 3 missions you already solved.

Known thin spots (from Checkpoints 7–12): ~~the ML roadmap's theory-only lessons~~ (✅ steps 176, 216, 217), placeholder theory in
DevOps lessons 50–53 (needs the owner's notes), ~~no SRE capstone~~ (✅ steps 181 and 190), ~~no exam simulator for the Linux, Cloud or Terraform
paths~~ (✅ steps 174, 185, 186), AWS only (no Azure/GCP),
Learn prose never reviewed. Small PostgreSQL gaps found in step 219: `ORDER BY` inside an aggregate is refused with a plain syntax error
(it should say it is not simulated), and `||` drops the trailing zeros of a `numeric`. Found in step 220: a simulated GitLab job lacks the `pipefail` of a real one.

## 1. New roadmaps (each is mostly a `roadmaps.ts` entry that borrows lessons)

| # | Roadmap | Reuses | New content needed | Effort |
|---|---|---|---|---|
| 1.1 | ✅ **DevSecOps / Security Engineer** (step 167, the roadmap `devsecops`) | workload security, runtime & supply chain (trivy, cosign, SBOM), Falco, Vault + `vault-ui`, gitleaks, ufw/sshd, IAM least privilege, network policies, RBAC | 2 own lessons: *policy as code* (✅ step 166, `policy-as-code`, Kyverno) and *security in CI* (✅ step 167, `security-in-ci`: secret scanning as a required check, signing in the pipeline, `verifyImages` at admission; the "breach week" boss) | M — best reuse of all |
| 1.2 | ✅ **Linux System Administrator** (LFCS-style; step 163, the roadmap; its exam simulator step 174) | every Linux, networking, storage/LVM, systemd, cron, users, nginx, DNS, firewall lesson + the build-a-server capstone + LFCS practice exam | ✅ an LFCS-style **exam simulator** (3.2, step 174) | S |
| 1.3 | ✅ **Database Reliability Engineer** (step 179, the roadmap `dbre`, island Database Isle; its capstone `slow-database` step 190, also on SRE) | PostgreSQL, Kafka, RDS, backups, storage, observability, on-call | 2 lessons: *Postgres replication & failover* (a replica on a second machine), *migrations without downtime*; a capstone "the slow database" | M |
| 1.4 | ✅ **Junior / career changer** ("first 90 days"; step 187: roadmap `junior`, Base Camp's lessons in a gentler order + `first-job`, also on every infrastructure path; no island of its own, Base Camp is its island) | Base Camp lessons in a gentler order + theory lessons | 1 orientation lesson (how teams ship software, tickets, on-call etiquette), quiz-heavy | S |
| 1.5 | **ML Engineer, part 2 (MLOps)** ✅ (step 176: notebook missions for NumPy, pandas, statistics, scikit-learn models, evaluation and feature engineering; step 177: the MLOps capstone `mlops`, with a real Prometheus scrape of the model server) | existing 4 hands-on ML lessons, MLflow, DVC, docker, kube, monitoring | notebook missions for the 10 theory lessons; an MLOps capstone (train → register → serve → drift alarm) | L |

## 2. New lessons on existing roadmaps

| # | Lesson | Roadmap(s) | Simulator work | Effort |
|---|---|---|---|---|
| 2.1 | ✅ **Distributed tracing** (OpenTelemetry spans, a trace view, latency by span; step 171, lesson `sre-tracing`: Tempo, TraceQL, the OpenTelemetry Collector) | SRE, DevOps observability | new `obs/traces.ts` model next to metrics/logs + a Tempo/Jaeger-like page in the browser | M |
| 2.2 | ✅ **`kubectl debug` / `explain` / ephemeral containers** (step 172, lesson `k8s-debugging`; also `kubectl diff` and `kubectl cp`, a task in the CKA and CKAD simulators) | DevOps, SRE, CKA/CKAD | small: kube core already has pods/exec | S |
| 2.3 | ✅ **Policy as code** (Kyverno; step 166, lesson `policy-as-code`) | Platform, DevSecOps | `sim/kyverno/` on the VAP admission hook; Gatekeeper not simulated | M |
| 2.4 | ✅ **certbot for nginx** (step 184: webroot, nginx installer, renewals with the timer and deploy hooks, rate limits; lesson `letsencrypt`) | DevOps Linux/web | reuse cert-manager's ACME + nginx TLS | S |
| 2.5 | ✅ **Redis** (cache, persistence, eviction; step 191, lesson `redis`; not simulated: streams, pub/sub, transactions, Sentinel, Cluster) | DevOps, DBRE | `sim/redis/`, a small server like `pg/` | M |
| 2.6 | ✅ **NFS, RAID (mdadm), LUKS** (step 192: lesson `storage-advanced`, LFCS simulator task 19) | Linux SysAdmin | extend `storage/` | M |
| 2.7 | **Rewrite placeholder theory** of lessons 50–53 from the owner's notes | DevOps | none | S |
| 2.8 | **Azure or GCP basics** (one cloud, the same "mock account" pattern as AWS) | Cloud | large: a second cloud API + Terraform provider | L — only if users ask |

## 3. Exams (always "exam-style practice", neutral titles, the brief's notice)

| # | Exam | Notes | Effort |
|---|---|---|---|
| 3.1 | ✅ **SRE practice exam** and **Platform practice exam** (step 162) | drawn from those roadmaps' branches, web-UI lessons left out (the exams test the command line) | S |
| 3.2 | ✅ **Linux admin exam simulator** (LFCS-style, step 174: 18 tasks on a workstation and four servers, 19 since step 192; systemd timers added to the simulator) | engine exists (`examSim.ts`; tasks may name a `host`) | M |
| 3.3 | ✅ **Terraform exam simulator** (step 186, `terraform-sim`: 12 tasks on tfvars, validate/fmt, a broken backend and state migration, a stale lock, modules with `moved`, import, drift, `-replace`, workspaces, `for_each`, lifecycle, data sources; the simulator gained workspaces, `moved`/`import` blocks, `-refresh-only` and `-target`) | engine exists | M |
| 3.4 | ~~**Observability practice exam** (PromQL, LogQL, alerting; Prometheus-Certified-Associate-style multiple choice + hands-on)~~ ✅ step 182 (`observability`: 5 hands-on tasks + 10 multiple-choice questions, on SRE and DevOps) | quiz engine + checks exist | S |
| 3.5 | ✅ **Cloud ops simulator** (step 185, `cloud-ops-sim`: 12 AWS-style tasks on IAM, VPC, ALB/ASG, RDS, alarms and Lambda, cost and S3, in the CLI or the AWS Console) | engine exists | M |
| 3.6 | ✅ **Database practice exam** (PostgreSQL, replication, migrations, Redis, Kafka; step 206, `databases`: 5 hands-on tasks + 10 multiple-choice questions, on Database Reliability) | as 3.4 | S |

## 4. New web UIs (each with its own lesson, kept apart from "as code")

| # | UI | Simulator it sits on | Effort |
|---|---|---|---|
| 4.1 | ✅ **MLflow UI** (step 175: experiments, runs table, compare runs, artifacts, model registry with aliases and tags; lesson `mlflow-ui`) | `ml/server.ts` REST API already exists | M |
| 4.2 | ✅ **Alertmanager UI** (step 183: alerts by receiver, silences with Preview Alerts, status and config, on a real routing, inhibition and notification engine; lesson `alertmanager-ui`) | `amtool` + Prometheus alerting exist | S |
| 4.3 | ✅ **Trace explorer** (step 171: Grafana Explore for Tempo, search table and trace waterfall) | with 2.1 | M |
| 4.4 | **Kafka UI** (topics, partitions, consumer lag). ✅ **Done (step 193):** "Event Streaming Console (simulated Kafka UI)", lesson `dbre-streaming` on the DBRE and DevOps paths | `kafka/` exists | M |
| 4.5 | ✅ **GitLab-like pipelines view** (step 194: merge requests with their pipeline, the stage graph, job logs, manual jobs, environments with rollback, CI/CD settings, on the REST API `glab` uses; lesson `gitlab-ui`) | `ci/` GitLab CI exists; the forge renderer can be reused | M |
| 4.6 | **Database console** (query, explain, roles). ✅ **Done (step 180):** a simulated pgAdmin 4 in server mode ("Database Console (simulated pgAdmin 4)"), lesson `pgadmin-ui` on the DBRE path | `pg/` exists | M |
| 4.7 | **Jenkins** (owner's request, step 157): an automation-server console (jobs, build history, console output, the Blue-Ocean-like stage view, credentials, agents) on a new `ci/jenkins/` simulator that runs declarative `Jenkinsfile` pipelines on the existing runner machines, with a lesson "the pipeline that only fails on Jenkins" (agent labels, credentials binding, `when`, `post`). Still common in enterprise job ads, and nothing in the app covers it today. Labelled "Automation Server Console (simulated Jenkins)", no logo or butler mascot. ✅ **Done: simulator (step 168), console (step 169), lesson `jenkins-pipelines` (step 170)** | `ci/` runners, forge, registry | L |

All of them use the original "simulated console" language from the redesign, the SIMULATED badge and the
"Not affiliated with …" footer (brief §1.2).

## 5. Interview scenarios (authored, not random)

✅ **Done in steps 164 (engine + 2), 165 (12 more) and 173 (7 more: 21, at least three per role and per path).** Each is a broken starting state + an interviewer's opening
line + follow-up questions (one answer each) + a rubric and a debrief at the end, in `src/content/<roadmap>/interviews/`;
Interview Mode lists the active path's scenarios by role above the random replay. All written (✅); new ideas are
S each, whenever wanted:

- **Junior DevOps:** ✅ "the website is down" (nginx + systemd), ✅ "the build is red" (CI secret), ✅ "disk full at 2 a.m.", ✅ "the server is slow" (load, I/O wait, cron; also Linux, step 173)
- **SRE:** ✅ "errors after a deploy" (metrics + logs + rollback), ✅ "the alert that never fired", ✅ "write the postmortem timeline", ✅ "p99 doubled overnight" (traces; step 173)
- **Platform:** ✅ "a team can't deploy" (quota + LimitRange), ✅ "drift in production" (Argo CD), ✅ "noisy neighbour", ✅ "green on my laptop, red on Jenkins" (step 173)
- **Cloud:** ✅ "the bill tripled" (FinOps; step 173), ✅ "the private server can't reach the internet" (NAT route), ✅ "the public S3 bucket"
- **Kubernetes:** ✅ "CrashLoopBackOff" (as "the release that crash-loops"), ✅ "pods stuck in Pending" (cordon + taint), ✅ "the Service with no endpoints"
- **Security:** ✅ "a cloud key pushed to GitHub", ✅ "an unsigned image in production", ✅ "lock down the namespace" (Pod Security; step 173)

Effort: M for the engine and the first 6, then S per scenario. This is the most job-relevant feature after launch.

## 6. Maintenance passes (from the pre-launch accuracy review, C2)

- ✅ step 196 (22). **Node.js 20 → 22 or 24** in the CI lessons (`28-ci-github-actions`, `29-pipeline-design-gitlab`, `69-github-ui`):
  Node 20 reached end of life in April 2026. The offline image catalog and the expected outputs change with it.
- ✅ step 196. **Quote `$(...)` and `$VAR`** in Learn examples when those lessons are next edited (ShellCheck SC2046/SC2086;
  `docs/prelaunch/accuracy-report.md` lists them).
- ~~**`kubectl debug`** is the most useful command a cheatsheet mentions that is not simulated~~ ✅ step 172.

## 7. Open gaps and larger options (the old `docs/ROADMAP.md`, assessment after step 96)

Moved here from `docs/ROADMAP.md` in step 150 (that file is now `docs/STATUS.md`, the status snapshot). Written after
step 96 and kept as written, with what has changed since marked inline; sections 1–6 above take precedence where
they overlap.

### 7.1 Is the content enough? (assessment after step 42)

**For practising and now also for learning DevOps / platform work, the DevOps roadmap is complete.**
Every chapter of your vault, the LFCS/CKA/CKAD/CKS curricula and the everyday tools of a DevOps job have
missions, a boss fight, a knowledge check and — new — a Learn section that teaches the topic without
the notes; the "Start here" paths give a newcomer an order to follow.

What is thinner, in order of impact:

1. ~~**The ML Engineer roadmap** has 4 hands-on lessons; the 10 theory lessons need notebook missions.~~ ✅ 11 of 15 are hands-on since step 176 (ML concepts, neural networks, model serving and LLM basics stay theory).
2. **Placeholder theory** in lessons 50–53 (the Learn sections now cover the gap for learners, but the
   theory should come from your notes).
3. ~~**No cloud capstone**~~ ✅ the landing zone (step 64) and the three-tier app (step 74). Still no
   ~~"incident week" capstone for SRE~~ (✅ step 181, `incident-week`); ~~no practice exam drawn from the SRE or Platform lessons~~ (✅ step 162).
4. **Breadth gaps a job may still ask for** (each one lesson or less): observability depth (traces;
   ✅ dashboards: Grafana, step 79), Azure/GCP (only AWS is simulated), ~~Redis~~ (✅ step 191)/MongoDB, ~~`kubectl debug`/`explain`~~ (✅ step 172), ~~RAID/LUKS/NFS~~ (✅ step 192),
   ~~Kyverno~~ (✅ step 166; Gatekeeper not simulated), certbot for nginx.
5. **Learn prose is untested.** The examples are replayed by the tests; the explanations are not.

### 7.2 Open gaps (good first tasks, each small)

- **Commands:** `watch`, `rsync`, ~~`zip`~~ (✅ `zip`/`unzip`), `yq`, `python3 -c`, `kubectl explain/debug/diff/cp`, `select`
  and `>(cmd)` in the shell; `read` cannot prompt. Errors inside scripts say `bash:` instead of
  `./script.sh: line N:`. PostgreSQL: ~~single-table `SELECT` only~~ (✅ step 178: joins, GROUP BY/HAVING, aliases,
  EXPLAIN, indexes, locks, streaming replication); not simulated: subqueries and CTEs, window functions, views,
  logical replication, synchronous standbys.
  Not simulated: `docker history`, `column`, `kubectl run --overrides`,
  `kubectl get managed`/`crd`, `kubectl api-resources --api-group`; the `alpine` image has no `wget`.
  (The Learn examples work around all of these; fixing them lets the examples show the usual command.)
- **Kubernetes:** VPA, Kustomize components/remote bases, CRD authoring, Gatekeeper (✅ Kyverno, step 166; ✅ `verifyImages` with public keys, step 167; not its generate/CEL rules or attestations), keyless
  cosign, quota scopes, event aggregation ("x9 over 4m").
- **Chaos/mesh:** NetworkChaos bandwidth/duplicate/corrupt, IOChaos/TimeChaos/HTTPChaos, Istio native
  sidecars.
- **Storage:** ~~RAID (mdadm), LUKS, NFS~~ (✅ step 192), filesystem quotas, LVM snapshots, shrinking.
- **AWS:** ~~Route 53, ACM + HTTPS listeners, KMS, S3 gateway endpoints~~ (✅ step 195a; not simulated: Route 53 health checks,
  weighted/latency routing and private zones, imported or email-validated certificates, `kms encrypt`/grants, interface
  endpoints), Organizations/SCPs, NLBs, ECS/EKS,
  DynamoDB, SQS (✅ RDS, Lambda, ALB + Auto Scaling, CloudWatch in steps 68–73); RDS is PostgreSQL only; the
  Lambda Python subset has no class definitions (except exceptions), `with` or sets; a bucket policy's Deny binds IAM callers (step 195a), its Allow doesn't grant them anything; IAM conditions only
  know `aws:RequestedRegion`, `aws:username`, `aws:PrincipalTag/*`, `aws:SourceVpc`/`SourceVpce`, `kms:ViaService` and `kms:GrantIsForAWSResource`.
- **Web UIs (steps 77–95):** ✅ AWS Console pages for load balancers, Auto Scaling and RDS (step 202), Route 53, ACM and KMS (step 203), Lambda, EventBridge, SNS and Logs (step 204) (other services say
  "not simulated"), alarm creation in the console; Argo CD Settings (repositories, clusters, projects),
  ApplicationSets; Grafana alerting, users and teams; Prometheus TSDB status; Headlamp metrics charts, maps and
  plugins; Vault PKI/Transit/OIDC/namespaces in the UI; Explore live tail, "Add to dashboard", level filter from the
  volume legend, and the details/dedup view on dashboard Logs panels. The e2e suite covers each UI, not each
  web-UI lesson (✅ since step 104 the first mission and the boss of every web-UI lesson are played in e2e). YAML errors
  show the JavaScript parser's text, not Go's. ✅ The forge UI (pull requests, Actions runs) was built in steps 97–100,
  Grafana alerting in steps 101–103.
- **LogQL:** `unpack`, `label_replace`, `vector()`, `absent_over_time`, `offset`. (✅ Fixed since: a numeric label
  filter on a non-number keeps the line with `__error__="LabelFilterErr"`, and `logcli` metric queries print Loki's JSON.)
- **TLS:** certbot/ACME for nginx on servers, DNS-01, GRPCRoute/TLSRoute.

### 7.3 Larger options (for more users and more roadmaps)

- **Azure and GCP** next to AWS (one API module per cloud used by its CLI and by Terraform), **Pulumi**.
- ✅ **A sandbox with presets** (step 83: Linux + Docker, Prometheus + Grafana, AWS, Kubernetes + Argo CD; more
  presets such as "a broken cluster" are one entry each in `src/game/sandboxPresets.ts`).
- **A mistake journal** (every failed check and its fix, feeding recall challenges).
- **A lesson editor in the app** (YAML with live validation and "play the reference solution").
- ✅ **Accessibility pass** (step 137). **Translations; optional sync** (GitHub Gist or a cloud-drive file, no server).
- **More roadmaps** (each = a folder in `src/content/<roadmap>/` + an entry in `src/game/roadmaps.ts`):
  SRE (reuses the most), Cloud/Platform engineer, DevSecOps, Data engineer, ML Engineer (from your
  notes).

### 7.4 Recommended next job

> **Superseded.** The recommendation now is the launch ([LAUNCH-READINESS.md](LAUNCH-READINESS.md)), then the
> content plans in [CONTENT_ROADMAP.md](CONTENT_ROADMAP.md). The forge UI and Grafana alerting below are done
> (steps 97–103). The optional cloud save through Supabase conflicts with the brief's decision "no accounts" and is
> off the table. The text below is the assessment after step 96, kept as history.

Steps 44–96 are done: launch-ready, DevQuest name (Opsipelago since step 143) and counter, the shared library, four role roadmaps on
top of DevOps (SRE, Platform, Cloud, ML), Cloud part 2, the catalog, six web interfaces (Prometheus, Grafana with
Loki in Explore, the AWS Console, Argo CD, Headlamp, Vault), a lesson played in each of them, sandbox presets and an
e2e suite in CI.
**Recommended next: launch** — merge, check Netlify, CI and the counter, run `npm run check:links`, play one
"Start here" path per role and the first mission of each web-UI lesson, then post on LinkedIn: "one app, five
career paths — the terminal and the console side by side".

**Next body of work, recommended: finish the web UIs and make them teach more** (apart from the "as code"
lessons): a **forge UI** for pull requests, reviews and Actions runs (the CI/CD lessons), **Grafana alerting** on
Prometheus and Loki queries with contact points that mail `/var/mail`, and one e2e test per web-UI lesson (its first
mission and its boss) so the playthroughs stop being manual.

**Then let the counter decide.** If people come back on other devices: **optional cloud save**
(never required to play): sign in with GitHub or Google through Supabase, one `progress` row per learner
holding the existing save, the Supabase client loaded only on demand, export and account deletion copied
from WatchClock — the full shape is in `docs/CHECKPOINT.md`, Checkpoint 8 §4. Otherwise: **SRE and Platform depth** — an "incident week" capstone and
a practice exam drawn from their lessons. Cloud part 3 (Route 53 + HTTPS with ACM, KMS, VPC endpoints; ✅ step 195) after
that.

### 7.5 Risks and constraints to keep in mind

- **Bundle size:** keep the first load under the 300 kB budget (`npm run check:bundle` runs in CI). New
  simulators go into a pack, never into the core.
- **Fidelity vs scope:** every simulated tool is a subset. Unsupported things must say "not
  simulated" rather than behave wrongly — the main rule for learner trust.
- **Content correctness:** missions and Learn examples are tested end to end; theory and Learn prose
  aren't. Your notes are the source of truth.
- **Pyodide:** about 30 MB on first use of an ML lesson; self-hosted and cached, but heavy on mobile
  data.
- **No backend** is a feature (free, private, offline). Any sync or community feature should keep
  that property.

## Parked (2026-12-22)

Since 2026-12-23, steps 188–197 in `prelaunch/PLAN.md` plan 1.3's capstone (✅ step 190), 2.5 (✅ step 191), 2.6 (✅ step 192), 2.7, 4.4 (✅ step 193), 4.5 (✅ step 194), "Cloud part 3"
and the §6 maintenance pass; the rest below stays parked.

Not planned in `prelaunch/PLAN.md` steps 172–187; each comes back when learners ask for it (GoatCounter page views,
"Lesson request" issues) or the owner picks it:

- **Needs the owner first:** 2.7 the placeholder theory of lessons 50–53 (from the owner's notes); a review of the
  Learn prose (the examples are tested, the explanations are not).
- **Lessons:** ~~2.5 Redis~~ (✅ step 191), ~~2.6 NFS / RAID / LUKS~~ (✅ step 192), ~~Cloud part 3 (Route 53, ACM + HTTPS listeners, KMS, VPC endpoints)~~ (✅ step 195, lesson `cl-domain`),
  MongoDB, Pulumi.
- **Web UIs:** ~~the AWS Console pages for Lambda, EventBridge, SNS
  and Logs~~ (✅ step 204), creating alarms there; Argo CD settings and ApplicationSets; Grafana users and teams.
- **Large:** 2.8 Azure or GCP (a second cloud API + Terraform provider), a Data Engineer roadmap.
- **Features (§7.3):** a mistake journal, a lesson editor in the app, translations, optional sync without a server.
- **Maintenance (§6; ✅ step 196):** Node.js 20 → 22/24 in the CI lessons and quoting in Learn examples, at the next edit of those
  lessons.

## Recommended order after launch

Since 2026-12-20 this order starts before launch, while the date is open: steps 162–171 in
[prelaunch/PLAN.md](prelaunch/PLAN.md) ("Before launch, while the date is open") did items 1–5 below; since
2026-12-22 the next round is planned there as steps 172–187 ("Content plan, steps 172–187"), in this order: 2.2
`kubectl debug`, the last interview scenarios + six new ones, 3.2 LFCS simulator, 4.1 MLflow UI, 1.5 ML part 2
(notebook missions, MLOps capstone), PostgreSQL depth → 1.3 DBRE roadmap → 4.6 database console, the SRE "incident
week" capstone, 3.4, 4.2, 2.4, 3.5, 3.3, 1.4. The list below is the order of 2026-12-20, kept.


1. **3.1 + 1.2** (cheap, fills obvious gaps), 2. **interview scenarios** (§5), 3. **1.1 DevSecOps** with 2.3,
4. **4.7 Jenkins** (it fills the biggest CI gap a job asks about), 5. **2.1 + 4.3 tracing** (done, step 171), 6. **4.1 MLflow UI + 1.5**, then the rest by learner demand (GoatCounter page views and
"Lesson request" issues will tell).

## 8. Backlog from the launch-planning list (2026-12-23)

Steps 198–207 in [prelaunch/PLAN.md](prelaunch/PLAN.md) hold what is built before launch. The rest:

| Item | Phase | Size | Depends on |
|---|---|---|---|
| B.3 Missions by pull request: a documented mission format, a contributor guide, a validation command, a review checklist (accuracy, honesty wording, similarity) | After launch | M | — |
| ✅ C.1 Optional profiles: the design document, [prelaunch/profiles-design.md](prelaunch/profiles-design.md) | Written, step 207; waits for the owner's review | M | — |
| C.2 Profiles, phase 1: sign-in and sync, export and delete | After launch, once the design is approved | L | C.1; changes the "no backend" promise |
| C.3 Profiles, phases 2–4: public profile page ("recorded by Opsipelago", never a certification), community, aggregate owner metrics | After launch | L | C.2, B.3 |
| ✅ D.1 Persian: assessment of strings, right-to-left layout and fonts (§9) | Done, step 201 | S | — |
| D.2 Persian: i18n framework, RTL layout, UI, lesson text, honesty and legal texts; language switch stored locally | After launch | L | D.1 |
| E.1 Every lesson shows the tool version it follows and when it was last reviewed | After launch, ongoing | M | — |
| E.2 A review list per tool release, fed by "Report a mistake" issues; similarity check on every changed lesson | Ongoing | S | E.1 |
| ✅ ML: concepts, neural networks, serving and LLM basics made hands-on (steps 216–217) | After launch (AI sprint, §10) | M–L | — |
| AI Engineer path: a scripted model API, retrieval on PostgreSQL, evaluations, tracing in Tempo, cost, prompt injection | After launch (AI sprint, §10) | L | — |
| Forward Deployed Engineer path: mostly borrowed lessons + the capstone "First week at the customer" | After launch (AI sprint, §10) | M | AI Engineer path |
| Cloud exam tasks and an interview on domains, certificates and keys | After launch | S–M | step 203 |
| A person's review of the Learn text | When content stops growing | M | — |

## 9. Persian: what it would take (assessment, step 201, 2026-12-23)

**Recommendation:** go in two stages after launch. First the interface, the landing page and one path (Junior, 25 lessons),
then more lessons if people use it. The code is a contained piece of work; the lesson text is most of it, and it needs a
Persian-speaking engineer to review it.

**How much text** (counted by script; code blocks, commands and outputs left out):

| Text | Words | Note |
|---|---|---|
| Lessons | about 154,000, plus 10,000 of check messages | in YAML, separate from the code |
| Projects, exam simulators, guides, interviews | about 40,000 | in YAML |
| Interface and game texts | about 8,500 in 1,700 strings | written inside about 120 source files; about 300 are built from parts (counts, names) |
| Legal and information pages | about 4,200 | Markdown; the legal ones need extra care |
| Simulated consoles and tool output | 11,000 | **stay English**, like the real tools |

**What has to be built**

1. **Strings:** move the 1,700 interface strings into a dictionary per language, loaded on demand so that the first download
   barely grows. Plurals and numbers through the browser's own `Intl` (no library needed). The biggest code task.
2. **Lesson text:** a second file per lesson holding only the translated text, matched by mission id. A missing translation
   shows the English text. A test reports translations older than their English source, or they will go stale unnoticed.
3. **Right to left:** `dir="rtl"` on the page. The app's own styles have 82 left/right rules to turn into start/end ones
   (the consoles' 165 stay: they are English and keep `dir="ltr"`). Terminal, editor, code, addresses and commands inside
   sentences stay left to right. Arrows and the skill tree's direction flip; the sea map does not.
4. **Font:** Archivo and Red Hat Mono have no Persian letters. Vazirmatn (SIL Open Font License, variable) fits; self-hosted,
   as a subset, loaded only for Persian pages.
5. **Addresses:** `/fa/...` for prerendered pages with their own titles, `hreflang` and share images. This touches routing
   and the build, so not before launch. The chosen language is one more setting in the browser's storage.

**Order and size:** strings and right to left (M), the lesson format with its staleness test (S), the first path with
review (M), prerendered `/fa` pages (S–M), the remaining lessons (L).

**For the owner to decide:** who reviews the Persian text; whether technical terms stay English (recommended: yes, with
a Persian explanation at first use); whether the legal pages are translated, or stay English with a Persian summary.

## 10. The AI sprint after launch (outline, step 207, 2026-12-23)

**Goal:** the ML path fully hands-on, then two new careers: **AI Engineer** and **Forward Deployed Engineer** (FDE).
Three blocks, each useful on its own, so the sprint can stop after any of them.

**Honesty first.** No model runs in the browser and no AI service is called. Replies of the simulated model are
written by us, and every screen says "scripted replies". What learners practise is the engineering around a model:
requests, limits, cost, retrieval, evaluation, tracing, security. Retrieval, scores and metrics are really computed.

### Block 1: the ML path without theory-only lessons (M)

| Lesson (branch) | Missions | Built with |
|---|---|---|
| ✅ `ml-concepts` (step 216) How machine learning works | a baseline to beat; a leak that makes the score too good; overfitting seen in two curves | notebooks, scikit-learn |
| ✅ `neural-networks` (step 216) | one neuron by hand in NumPy; a learning rate too high; a small network that stops early | NumPy, scikit-learn's `MLPClassifier`. PyTorch is not in the browser Python, and the lesson says so |
| ✅ `model-serving` (step 216) | a model in a container; a new version for 10 % of the traffic; a rollback on its metrics | the model server and Docker behind nginx weights (Kubernetes was planned; the ML path teaches none), plus a boss |
| ✅ `llm-basics` (step 217) | counting tokens and answering from a handbook; a reply that is valid JSON; low and high temperature; from the model into the database in a notebook (step 218) | the scripted vLLM server (block 2, item 1), plus a boss |

### Block 2: AI Engineer (L)

**Three things to build first**

1. ✅ **A scripted model server** (M, step 217, `src/sim/llm/`): simulates **vLLM**, an open-source server with the widely used
   OpenAI-compatible API, and its Prometheus metrics. It fits this app better than imitating a paid service: it is started,
   scraped, scaled and broken like any other server here. Token counts, limits, latency and errors follow rules; replies
   come from the mission's script. A question outside the script says it is not scripted.
2. ✅ **A bridge from the notebooks** to the simulated network (S–M, step 218), so real Python code can call that server and PostgreSQL
   (`requests` is the real library, `psycopg` a small copy).
3. ✅ **`pgvector` in the PostgreSQL simulator** (M, step 218): the `vector` type, distance operators, an HNSW index in `EXPLAIN`.
   Embeddings are real numbers from a small classical method, labelled as such.

**Lessons** (each 3–5 missions, a knowledge check, a boss)

| # | Lesson | Practises |
|---|---|---|
| 1 | ✅ Calling a model (`ai-model-calls`, step 219) | messages, tokens, streaming, timeouts, retries on 429, cost per request |
| 2 | ✅ Structured output and tools (`ai-tools`, step 219) | JSON schemas, validation, a tool loop with a stop, a refused tool |
| 3 | ✅ Search by meaning (`ai-search`, step 220) | chunks, embeddings, pgvector, wrong answers caused by wrong chunks |
| 4 | ✅ Evaluation (`ai-evaluation`, step 220) | a test set, scoring, a prompt change that lowers the score stopped in CI |
| 5 | ✅ Tracing and cost (`ai-observability`, step 221) | one answer followed through Tempo, cost per team in Grafana, an alert on it |
| 6 | ✅ Serving a model on Kubernetes (`ai-serving`, step 222) | vLLM in a pod, GPU requests, memory of the card, slow starts, scaling on the queue |
| 7 | ✅ Security of an LLM application (`ai-security`, step 223) | prompt injection from a review, a database role with few rights, a leaked key, personal data in logs |

**Borrowed:** `ml-python-basics`, shell, Git, Docker, the first Kubernetes lessons, `database-ops`, `ci-github-actions`,
`observability`, `sre-tracing`, `security`, `secrets-vault`, and `llm-basics` and `model-serving` from block 1. **Extras:** the capstone *The support
assistant* (from a prototype to a traced, evaluated service that survives an injection), three practice interviews,
its "Start here".

### Block 3: Forward Deployed Engineer (M)

An FDE makes a product work at a customer's site: part engineer, part consultant. Mostly borrowed lessons (Linux,
networking, Docker, Kubernetes, PostgreSQL, AWS, Terraform, tracing, AI Engineer 1–4) and two new ones:

- **Working at the customer** (theory + knowledge checks, like `first-job`): finding the real problem, scoping,
  saying no, access rules, handing over.
- **Somebody else's systems:** a poorly documented API explored with `curl` and `jq`, a dirty export loaded into PostgreSQL, a proxy
  and a private certificate in the way, plus a boss.

**Capstone *First week at the customer*:** a locked-down server, their data, a small assistant on top, a demo that breaks,
the handover note. Three practice interviews.

### Order, size and limits (AI sprint; it follows the OpenShift plan, steps 209–215 in `docs/prelaunch/PLAN.md`)

| Order | Work | Size | Depends on |
|---|---|---|---|
| 1 | ✅ Block 1 without `llm-basics` (step 216) | M | — |
| 2 | ✅ Scripted model server; `llm-basics` hands-on (step 217) | M | — |
| 3 | ✅ Notebook bridge, `pgvector` (step 218) | M | 2 |
| 4 | ✅ AI Engineer lessons 1–4 (steps 219 and 220) | L | 3 |
| 5 | AI Engineer lessons 5–7, capstone, interviews; the path opens (steps 221–225, approved before the launch; ✅ lessons 5 to 7, capstone and interviews, steps 221 to 224) | L | 4 |
| 6 | FDE | M | 5 |

- **Map:** the eight places around Base Camp are taken, so two more islands need a new layout and two colours.
- **First load:** 284 of 300 kB; measured after each path, reported above 2 kB.
- **Weight:** the notebooks' Python is about 30 MB on first use. AI lessons use it only where real Python is the point.
- **Facts that age fast:** tool versions are pinned as in every lesson; no model names or prices of real services.

**For the owner to decide before it starts:** (1) ✅ vLLM is the simulated server (decided 2026-12-24);
(2) ✅ AI Engineer first, before the launch (steps 220–225, decided 2026-12-24); whether FDE follows is open; (3) whether FDE goes before
Persian. Recommended: whichever the launch's visitors ask for, AI if there is no clear answer.
