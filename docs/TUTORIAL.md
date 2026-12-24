# Opsipelago — how to use it

Opsipelago is a free practice ground for DevOps and platform engineering. Everything runs in your
browser: the terminal, the Linux machines, Docker, a Kubernetes cluster, Git hosting with CI, a mock
AWS account, Terraform, Ansible, Prometheus — all simulated. Nothing you type touches a real system,
nothing costs money, and you can't break anything that a **Reset machine** won't fix.

- [1. Start it](#1-start-it)
- [2. The screens](#2-the-screens)
- [3. Playing a mission](#3-playing-a-mission)
- [4. XP, hearts, streaks and badges](#4-xp-hearts-streaks-and-badges)
- [5. Using the terminal](#5-using-the-terminal)
- [6. What you can practise](#6-what-you-can-practise)
- [7. Your progress and data](#7-your-progress-and-data)
- [8. A suggested learning path](#8-a-suggested-learning-path)
- [9. Tips when you're stuck](#9-tips-when-youre-stuck)
- [10. Writing your own lessons](#10-writing-your-own-lessons)
- [11. Known limits](#11-known-limits)

## 1. Start it

**Hosted:** Cloudflare Pages (primary) and Netlify (mirror, settings in `netlify.toml`) build `main` on every push; see `docs/ops/cloudflare-pages-setup.md`. Open the site and play.
Any static host works too (Cloudflare Pages, S3…): upload `dist/`.

**Locally** (Node 20+):

```bash
npm install
npm run dev          # http://localhost:5173
```

Other scripts: `npm test` (the simulator and every lesson's reference solution are tested),
`npm run build` (static site in `dist/`), `npm run preview` (serve the build),
`npm run sim -- 'ls -la' 'docker ps'` (drive the simulator from your own terminal).

Notebook missions (the ML Engineer roadmap) run real Python. Run `npm run fetch:python` once: it
downloads the Pyodide release (about 390 MB, cached in `.cache/`) and copies the 56 MB that the site
needs into `public/pyodide/`. Without it the terminal lessons still work and the notebook tests are
skipped.

## 2. The screens

The header has its tabs and your level, XP bar and streak 🔥.

| Screen | What it's for |
|---|---|
| **Start here** | How a lesson works, a **learning path** for your goal (first DevOps job, LFCS, CKA, CKAD, CKS, cloud) with your progress on each step, and what to read before each track. |
| **Skill tree** (home) | Today's panel (daily mission, recall challenges, Interview Mode), then every branch grouped by track. Click a lesson to open it. |
| **Interview** | Practice interviews for your path: a broken machine and the interviewer's opening line, then follow-up questions, a score, what a strong answer covers and a debrief. Open to everyone. Below them, a timed replay: 3 random missions you've already solved, 10 minutes, no hints; it opens once you have solved three hands-on missions. |
| **Sandbox** | A throwaway machine with no task — experiment freely. *Start with* picks a preset: plain Linux + Docker, Prometheus + Grafana (with Loki, Tempo traces, Alertmanager and a firing alert), an AWS account (CLI, Terraform and the AWS Console), Kubernetes + Argo CD or + Headlamp, an OpenShift cluster (`oc`, projects, routes, security context constraints, builds, pipelines and cluster upgrades), HashiCorp Vault, GitHub pull requests, GitLab pipelines (merge requests, environments, `glab`), Jenkins pipelines (the Jenkins CLI, REST API and web console), an MLflow tracking server (runs and a registered model, with its web UI), an LLM server (a simulated vLLM with scripted replies you can edit), search by meaning (PostgreSQL with pgvector and an embedding model), a PostgreSQL server with pgAdmin (the Database Console), or a Kafka cluster with live traffic and Kafka UI (the Event Streaming Console). The web UIs open in the 🌐 Browser view. |
| **Profile** | Level, totals, badges, **Settings** (theme, the name on share cards, the visitor counter), Backup & restore (download / import / move to a new address) and reset. |
| **Every lesson** (footer) | Every lesson of every path, by stage, with what each holds; a link opens it. |
| **About** (footer) | What the app is, how it was made, disclaimers, privacy and license. |

**Tracks and branches.** *Theory & interviews* (Foundations, Networking, Storage & Databases, System
Design, SRE) is open from the start — knowledge checks built from the notes. The hands-on tracks unlock
lesson by lesson: Linux → Containers → Git → Kubernetes → Delivery (CI/CD, GitOps) → Cloud & IaC (AWS,
Terraform, Ansible) → Observability & Security (metrics, alerts, DevSecOps, incident response).
A locked lesson tells you which lesson to finish first.

**Inside a lesson** the left pane shows the lesson list, the theory (short, read it once) and the
current mission; the right pane is your terminal on that mission's machine. Every hands-on lesson also has **📖 Learn the topic**: the idea explained from scratch, a worked example
with the real terminal output, a cheat-sheet and common mistakes.

## 3. Playing a mission

1. **Read the prompt.** The bold sentence is the goal; the rest is context.
2. **Work in the terminal** exactly as you would on a real box. There is no "right command" to type —
   the mission checks the *result* (a file exists with the right content, a container runs with the
   right port, a pod is healthy, an alert stops firing, a bucket is public...).
3. **Objectives** under the task list what the mission checks. Each one ticks off as soon as it holds
   (the terminal prints *✓ Objective 1 of 3 complete*); watching them costs nothing.
   **The mission completes by itself** once all of them hold: *✓ Mission complete!* in the terminal, and
   a success card with your XP takes the place of the extra keys (Enter goes to the next mission).
4. **Check** asks "what's still missing?" and lists each unmet goal. A failed check costs a heart, so
   use it when you think you're done, not as a probe.
5. **Hint** opens the hint panel (*Hint 1 of 3*): each next hint is more concrete and costs a little XP.
   A broken rule (deleting what you were told to keep) or a failed check also leaves a short coach note
   under the terminal; the tool's own error text stays as it is.
6. **I'm stuck** (or three failed commands in a row, or six minutes without a command) opens the stuck
   panel under the terminal: **Walk me through it**, **Reset the lab**, or **Skip for now** (back to the
   map, nothing lost). **🧭 Stuck? Show walkthrough** also appears by itself when you have used every hint (guided
   missions), or after two failed checks or twice the par in commands (free missions and bosses). It
   shows the reference solution step by step and why it works. Type the steps yourself and read their output — the mission
   still counts, but without the bonus XP, and it comes back as a recall challenge later.
7. **Reset lab** restores the starting state (your mission progress — hints, hearts — stays).
8. Under the theory, **📚 Further reading** links to free official documentation for the topic. When you finish a stage of
   your path, **Try it on a real system** names independent places to repeat it on real machines (also on the path's page).
9. **Report a mistake** (under the mission) shows what the report will hold (lesson, step, checks still failing,
   app version), lets you tick **Include my last commands** (off by default), then opens a pre-filled email (a
   GitHub issue form once the repository is public); edit it before sending. Use it when something that should
   work is rejected. **Suggest a lesson** at the bottom of the page asks for a topic you'd like to practise.
10. After success, the **explanation** tells you why it worked and what professionals do in practice.
   **Next mission** moves on; **Replay** starts it again.

**Mission types**

| Type | Hints | What to expect |
|---|---|---|
| Guided | yes (then the walkthrough) | One concept at a time, with progressive hints. |
| Free | no (walkthrough when stuck) | Same kind of task, you're on your own. |
| Boss fight | no (walkthrough when stuck) | A broken, realistic system ("payments is down", "the canary is burning the budget"). Diagnose first, then fix. |
| Knowledge check | — | Multiple-choice questions; you can skip, but skipped counts as unsolved. |

**Boss fights** open with an intro: the boss, its island, your hearts, how many objectives and the XP. Tick
**Play with a timer** if you want a stopwatch (it only counts your time; nothing runs out). During the fight a bar
under the mission bar shows the boss, your hearts, the objectives done and the stopwatch. Win, and a card with
your time, hearts left, hints and XP replaces the extra keys; **Share this win** makes an image card (nothing is
uploaded): download it as a PNG, copy the post text, or open LinkedIn, X, Bluesky, Reddit, Mastodon (asks for your
server once and remembers it in this browser), Telegram or WhatsApp with the text filled in; **More…** uses your
device's own share menu when it has one. Every card and post says it is a practice achievement, not a
certification. The shared link opens a public page for that kind of achievement (`/achievements/boss`, a badge's own
page...) that says how it is earned; it shows nothing about you. Run out of hearts, and the card lists what cost each one, with **Try again** (hearts refilled) and
**Read the walkthrough**. Finishing with the walkthrough completes the mission for its base XP, but it is not a win: no
flag and no share card until you beat the boss without it.

**Guards.** Some missions also list things you must *not* break ("keep the receipts bucket", "don't
lock yourself out of SSH"). Breaking a guard is a destructive mistake: it costs a heart and blocks
success until you reset.

## 4. XP, hearts, streaks and badges

- **XP** for each mission, plus bonuses for **no hints** and for finishing **within par** (the number
  of commands an experienced engineer needs). A mission solved with the walkthrough earns its base XP
  only; solve it again on your own later to collect the bonuses. Levels come from total XP.
- **Hearts:** 3 per lesson. Failed checks and broken guards cost one. At zero the mission stops; retry
  and your hearts refill — it's a nudge to slow down and reread, not a punishment.
- **Streak:** complete at least one mission a day.
- **Daily mission:** one mission picked for today, with bonus XP.
- **Recall challenges:** missions you solved days ago come back without hints or theory (spaced
  repetition). Solving them keeps knowledge from fading.
- **Interview Mode:** practice interviews (fix a broken machine, answer the interviewer's follow-ups, read the
  debrief; the fix counts 70%, the answers 30%, 70% passes), and a replay of 3 random solved missions against a
  10-minute clock.
- **Badges:** first mission, Linux graduate, CrashLoop fixer, Infrastructure coder, Hardened, Pager hero,
  Boss slayer, Hint-free, streak badges and more — see Profile.
- **Moments:** reaching a new level, a streak milestone (3, 7, 14, 30… days) or a new badge shows a short
  card after the mission, one at a time. Press any key or tap to skip it; it also closes itself after a few
  seconds. Streak cards (7, 30 and 100 days) and badge cards have **Share**. Missing a day just starts a new
  streak: your XP and progress stay.
- **Shareable milestones:** finishing a lesson shows a small note; your 10th, 50th and 100th hands-on mission show a
  note with **Share** (it waits until you close it). Finishing every lesson of a stage of your path (a track, like
  Linux) adds **Share the “Linux” stage** to the win screen; finishing a project adds **Share this project**; finishing
  a whole path ends the results with a card you can share or skip (**Not now**). Nothing is ever posted for you.

## 5. Using the terminal

It's a bash-like shell with real-looking output and real exit codes.

| Keys | Action |
|---|---|
| ↑ / ↓ | command history |
| Tab | complete commands and paths |
| Esc, then Tab (or Shift+Tab) | leave the terminal with the keyboard, to the rest of the page |
| Ctrl+C | cancel the line · Ctrl+L clear screen · Ctrl+U / Ctrl+K cut to start / end · Ctrl+W delete word |
| `nano FILE` | an editor in the browser (Ctrl+O save, Ctrl+X exit) |
| `help` | list every simulated command; most commands accept `--help` |

**Shell features:** pipes `|`, redirects `> >> < 2> 2>&1 &>`, `&& || ;`, quotes, `$VAR` and `$?`,
`export`, globs `* ? [..]`, `sudo` (you're in the sudo group), `cd -`, `history`.

**Simulated time.** Each command advances the clock a little; `sleep 5m` jumps five minutes (useful to
let a rollout finish, a metric window refresh or an alert resolve).

**Other machines.** `ssh ubuntu@web1` opens a shell on a server (the prompt changes; `exit` returns).
Kubernetes pods: `kubectl exec -it POD -- sh`. Containers: `docker exec -it NAME sh`.

## 6. What you can practise

| Area | Tools in the simulator |
|---|---|
| Linux | files, permissions, users and sudo, processes, text processing (grep, sed, awk, sort, uniq, wc, find, xargs, jq…), bash scripting, cron and logrotate, systemd (`systemctl`, `journalctl`, unit files), networking (`ss`, `ip`, `dig`, `ping`, `curl`), routing between networks (`ip addr/route`, `sysctl`, `netplan`), nginx (reverse proxy, load balancing, HTTPS/TLS with SNI and redirects, `limit_req` rate limits, access and error logs), certbot against a simulated Let's Encrypt (webroot and nginx plugins, renewals, deploy hooks), iptables/ufw, BIND DNS servers, disks (`parted`, `fdisk`, `mkfs`, `mount`, `/etc/fstab`, LVM, swap) and performance (`df`, `du`, `lsof`, `top`, `free`), `apt`, PostgreSQL (`psql`, `pg_dump`/`pg_restore`, pg_hba.conf) |
| Containers | `docker` run/ps/logs/exec/build/volumes/networks/ports, Dockerfiles, `docker compose` |
| Git | the full local workflow, branches, merges and conflicts, rebase, stash, remotes with push/pull/PRs |
| Kubernetes | a 3-node cluster: Deployments, Services, ConfigMaps/Secrets, probes, storage, StatefulSets, Jobs, HPA, Ingress, NetworkPolicies, RBAC, Helm, PodDisruptionBudgets and `kubectl drain`, Chaos Mesh experiments, an Istio service mesh (`istioctl`, VirtualServices, DestinationRules, mTLS), TLS at the Ingress and cert-manager with a simulated Let's Encrypt (`cmctl`, `kubectl wait`), the Gateway API (Envoy Gateway: Gateways, HTTPRoutes, ReferenceGrants), Kustomize (`kubectl apply -k`), ResourceQuota/LimitRange; kubeadm clusters with nodes you `ssh` to (kubelet, static pods, etcd backup/restore, `kubeadm upgrade`, `crictl`); security: Pod Security Admission, audit logs, encryption at rest, AppArmor, ValidatingAdmissionPolicy, Kyverno policies (validate, mutate, Audit/Enforce, policy reports, the `kyverno` CLI), RuntimeClass/gVisor, Falco; GPU nodes (`nvidia.com/gpu` with NVIDIA's device plugin), KEDA (`ScaledObject` with the Prometheus trigger) |
| Delivery | GitHub Actions and GitLab CI pipelines (`gh`, `glab`), a container registry, deployment strategies, Argo CD |
| Cloud & IaC | a mock AWS account (`aws` CLI: IAM users, policies and roles with real policy evaluation and `sts assume-role`, S3, EC2/VPC with NAT gateways, load balancers and Auto Scaling, RDS for PostgreSQL, CloudWatch metrics/alarms/logs, SNS, Lambda (Python handlers), EventBridge schedules, Cost Explorer, Budgets, tagging) that bills every resource, Terraform (init/plan/apply, modules, remote state), Ansible (inventories, playbooks, roles), Packer golden images, Crossplane (providers, XRDs, Compositions, claims — an internal developer platform) |
| Observability | Prometheus/PromQL (`promtool`), alert and recording rules, Alertmanager (`amtool`), Loki logs (`logcli`); 31 days of metric history for 30-day SLO windows |
| Security | `trivy` (images, IaC, secrets, SBOMs), `gitleaks`, `syft` SBOMs, `cosign` signatures and attestations, `openssl` and TLS, `ufw`, `sshd`, key rotation, HashiCorp Vault (KV, policies, AppRole, seal/unseal) |
| Data & streaming | PostgreSQL operations (joins and grouping, `EXPLAIN` and indexes, locks and `pg_stat_activity`, streaming replication with `pg_basebackup` and promotion, search by meaning with `pgvector`), Redis (`redis-cli`, expiry, `maxmemory` and eviction policies, RDB and AOF persistence, replicas), Kafka (topics, partitions, consumer groups and lag, brokers; Kafka UI in the browser) |
| Site Reliability Engineer (roadmap) | the operations lessons of the DevOps roadmap (shared, with shared progress) plus SLOs and error budgets (SLI queries, recording rules, multi-window burn-rate alerts, budget left), on call (triage, rollback, postmortem), distributed tracing, and a project of its own, *A week on call*: five days on one platform (a noisy Grafana alert to tune, a slow page found in Tempo traces, a bad release rolled back with `git revert` through Argo CD, the multi-window burn-rate page that was missing, the postmortem) |
| Platform Engineer (roadmap) | the Kubernetes, delivery and infrastructure lessons of the DevOps roadmap (shared, with shared progress), its capstones and exams; multi-tenancy (namespaces, quotas, group RBAC, network fences), golden paths (Kustomize) and guardrails (ValidatingAdmissionPolicy, Kyverno) |
| Cloud Engineer (roadmap) | the Linux, AWS and infrastructure-as-code lessons of the DevOps roadmap (shared progress), plus eight lessons of its own (IAM least privilege, VPC design, load balancing and Auto Scaling, RDS, domains and encryption, CloudWatch alarms and Lambda, and two played in the AWS Console) and two Terraform projects: a landing zone (state, network, IAM, budget, drift) and a three-tier shop (RDS, ALB + Auto Scaling, alarms, nightly snapshots, a game day); the Cloud operations exam simulator (12 AWS-style tasks in one account, in the CLI or the AWS Console) |
| Linux System Administrator (roadmap) | the Linux lessons of the DevOps roadmap in a sysadmin's order (shared progress): the shell, services, performance and scripts, users and cron, disks and LVM, web servers and HTTPS, routing, firewalls and DNS, Ansible; the build-a-server project and the LFCS-style practice exam |
| DevSecOps Engineer (roadmap) | the security lessons of the DevOps library with the Linux, Git, container and Kubernetes lessons they build on (shared progress): scanning, Vault, workload and runtime security, policy as code, CI and IAM; plus security in CI (a gitleaks check required on `main`, a leaked key cleaned out of a pull request, cosign signing in the Release workflow, Kyverno `verifyImages` at admission); the ship-the-shop project and one of its own, *Breach week*: five days after a stolen laptop (a rogue workload found with Falco, stolen keys replaced in Vault and the cluster, a token in the Git history, signed images only, an own Falco rule, the report); the CKS-style practice exam and simulator |
| Database Reliability Engineer (roadmap) | the Linux server, PostgreSQL, Redis, Kafka, RDS, containers, observability and on-call lessons of the shared library (shared progress), plus two lessons of its own: replication and failover (a standby with `pg_basebackup` and a slot, a slot that fills the disk, promoting the standby when the primary dies, a standby that stopped streaming) and migrations without downtime (the lock queue, `CREATE INDEX CONCURRENTLY`, expand and contract, a backfill in batches under `statement_timeout`, an INVALID unique index), and pgAdmin in the browser (install it with `setup-web.sh`, the Query Tool's plan tree, a read-only role through the Grant Wizard, cancel or terminate on the Dashboard, a Query Tool that held a lock through lunch), and Kafka in the browser (a topic with settings, a stopped broker, a group falling behind, too few partitions, a record no consumer can read); its own project, The slow database (a missing index, a lock queue, a stale standby and the postmortem, on one primary and its standby); the build-a-server and three-tier projects, the LFCS and AWS practice exams, the LFCS simulator |
| OpenShift Engineer (roadmap) | the Linux, Git, container and Kubernetes lessons below OpenShift (shared progress), plus five of its own: projects, apps and routes; security context constraints; the web console, played in the browser; builds, image streams and Tekton pipelines; users, operators, node configuration and cluster upgrades. A project, *The shop moves in*: from an empty cluster to a shop in production, and then an upgrade under the open shop. A practice exam in the style of EX280 and EX288, an EX280-style exam simulator, and three practice interviews |
| ML Engineer (roadmap) | Python notebooks (Pyodide), training scripts, MLflow tracking and registry, DVC, model serving and drift monitoring, requests to an LLM server (scripted replies) |
| AI Engineer (roadmap) | seven lessons of its own on building with language models: calling a model (tokens, streaming, limits, retries), structured output and tools, security (hidden orders, few rights, keys, personal data), search by meaning with pgvector, evaluation as a gate in CI, tracing and cost, models on Kubernetes with GPUs; plus the Python, Linux, database, Kubernetes, CI and monitoring lessons they stand on (shared progress). A project, *The support assistant*, and three practice interviews. The model's replies are scripted; no AI service is called |
| Junior / Career changer (roadmap) | your first 90 days: one orientation lesson of its own (how a team ships software, tickets, asking for help, on-call etiquette and blameless postmortems, in five quizzes), then the lessons every infrastructure path shares (Base Camp on the map) in a gentle order: theory first, one Linux server and Git, containers, Kubernetes and AWS, then observability, security and incidents; the build-a-server project and the LFCS practice exam. It has no island of its own: Base Camp is its island |

The full list — every command, AWS service, Terraform resource, Kubernetes kind and package — is in
[CATALOG.md](CATALOG.md). The output is modelled on the real tools (messages, tables, exit codes), so what you learn transfers.
Credentials and keys in missions are fake.

## 7. Your progress and data

Progress lives in your browser's localStorage — no account, no server. It is **one profile for every
roadmap**: XP, level and streak are shared, and a lesson finished in one roadmap counts in every roadmap
that includes it. After your first command a note says so, once. On **Profile → Backup & restore**:

- **Download backup** saves `opsipelago-progress-<date>.json`: your progress, notes, the format version, the date
  and a checksum. It never leaves your device unless you move it.
- **Import** (choose a file or drop it on the card) first shows what the file holds next to what this browser
  holds. **Keep the higher of each** (the default) adds what the backup has and keeps whatever is better here;
  importing the same file twice changes nothing. **Replace everything** asks a second time. A file edited or
  damaged after it was made is refused by its checksum; files from older versions (no checksum, or one profile
  per roadmap) still import.
- **Move my progress to a new address** shows only when this copy runs somewhere other than the main address:
  *Pack my progress* puts it into a link (compressed, after the `#`, so no server sees it) and *Open new
  address* imports it there with the same preview. When the link would be too long, download the file instead.
- **Reset** (below it) starts over in every roadmap.

Clearing site data for the page also erases progress, so download a backup now and then; a reminder comes every
10 missions.

Settings stay in this browser too and are never part of an import. They are all under **Profile → Settings**: the
**theme** (System follows your device; your choice is remembered), the name drawn on the achievement cards you share,
and the visitor-counter switch (also on the Privacy page). On a wide screen the theme button at the end of the header
switches System → Dark → Light; on a phone the header keeps your streak and level and a **Menu** button, which opens
the places, the roadmap picker and the theme. If saved progress ever cannot be read, the app starts fresh but
keeps an untouched copy and offers it as a download; nothing is overwritten first. In a private window (or
when the browser blocks storage) the app works in memory and warns you to export before you leave.

**Offline and when something breaks.** Every lab runs in your browser, so going offline changes little: a strip under
the header says **Offline · all labs still work**; only sharing and links to outside pages wait. A page you never
opened on this device isn't stored yet, and says so (reconnect once). If a page itself fails, it shows **This page hit
a snag** with **Reload the page** and **Report this** (with a short reference such as `app-1a2b3c`); the rest of the
app keeps working. If the simulator itself fails on a command (a bug in Opsipelago, not in your command), the terminal
says so and **Restart the lab** gives the mission a fresh machine; **Report a mistake** includes the reference.

## 8. A suggested learning path

The **Start here** tab has these paths step by step, with your progress and a button to the next step.

1. Linux Basics → Files & Permissions → Processes → Text Processing (the foundation for everything).
2. Docker Basics → Images & Dockerfile → Volumes & Networks → Compose → Troubleshooting.
3. Services (systemd), Network Troubleshooting, Addresses/Routes & Forwarding, Performance & Disks,
   Disks/LVM & Swap, then Bash scripting, users, cron and the server topics (web servers, HTTPS,
   firewalls, DNS).
4. Git (fundamentals, branching, remotes).
5. Kubernetes: Pods & Deployments → Services & Config → Probes & Debugging → Storage → Scheduling →
   Quotas & Limits → Ingress & Network Policies → RBAC & Helm → Kustomize → Workload Security →
   Runtime & Supply Chain → Policy as Code (Kyverno) → Cluster Maintenance (plus service mesh, cert-manager, Gateway API).
6. CI/CD, deployment strategies and GitOps.
7. AWS → Terraform basics → Terraform patterns → Ansible → Packer → Crossplane → FinOps.
8. Observability → Security → Incident Response, then Vault, PostgreSQL, Redis, Kafka and chaos engineering.

**For an exam:** Databases → the Database Reliability path's PostgreSQL, Redis and Kafka lessons, then the Databases practice exam. LFCS → the Linux track, the LFCS practice exam, then the LFCS **exam simulator**. CKA/CKAD/CKS →
the Kubernetes track, the practice exams, then the **exam simulators** (*Exams → Simulators*), which run in exam
conditions. AWS operations → the Cloud Engineer path's AWS lessons, the AWS practice exam, then the **Cloud operations
simulator** (IAM, VPC, load balancing and Auto Scaling, RDS, alarms and Lambda, cost and S3 in one account).
Terraform → the Terraform and AWS lessons, the Terraform practice exam, then the **Terraform simulator** (backends and
locks, modules, import, drift, `-replace`, workspaces) on the DevOps, Cloud and Platform paths.
On the SRE and Platform Engineer paths, *Exams* also has a practice exam drawn from that path's own lessons. The
SRE and DevOps paths also have an **Observability** practice exam: PromQL, LogQL and TraceQL tasks, alerting and
recording rules, plus multiple-choice questions.

OpenShift (EX280, EX288) → the OpenShift Engineer path (*Start here → Training for EX280 or EX288*), its project, then
the OpenShift practice exam and the **OpenShift administrator simulator** (17 tasks in three hours).

Do the theory knowledge checks alongside (they're short), take the daily mission, and run an Interview
Mode session once a week. Aim for "no hints, within par" on the second pass.

## 9. Tips when you're stuck

- **Read the error message** — it's the real tool's message and usually says exactly what's wrong.
- Use **Check** to see which goal is still unmet (cheap compared to guessing).
- Investigate before fixing, as on call: `systemctl status`, `journalctl -u`, `docker logs`,
  `kubectl describe` / `logs`, `terraform plan`, `amtool alert`.
- A command "isn't simulated"? The simulator says so explicitly — use the tool the lesson teaches.
- Took a wrong turn? **Reset lab** and start clean.
- Really stuck? Press **I'm stuck** for the **walkthrough** (it also appears after the last hint, or after two failed checks) —
  in terminal missions, notebook missions (the reference cells) and capstone stages alike.
  Don't just copy it: type each step, read its output, then **Replay** the mission later without it.

## 10. Writing your own lessons

Lessons are YAML files in `src/content/<roadmap>/` (`devops`, `sre`, `ai-engineer`, …) (no code changes needed for most content):

```yaml
id: my-lesson
title: My lesson
branch: linux-basics          # a branch from src/game/progress.ts
prerequisites: [processes]    # hands-on lessons: one earlier lesson
reading:                      # "Further reading": free official docs (https), shown under the theory
  - title: GNU Coreutils manual
    url: https://www.gnu.org/software/coreutils/manual/coreutils.html
theory: |
  Short markdown...
missions:
  - id: unique-id
    title: Do the thing
    type: guided              # guided | free | boss | quiz
    prompt: |
      Context... **The goal in bold.**
    initialState:             # files, setup commands, machines, aws, kube manifests, metrics...
      files:
        /home/student/notes.txt: "hello\n"
      setup:
        - mkdir -p /home/student/out
    hints:
      - { text: "First nudge", cost: 5 }
    validator:
      checks:
        - { type: fileContains, path: /home/student/out/result.txt, text: hello }
      guards: []
    xp: 40
    par: 3
    solution:                 # the reference solution; tests run it against the validator
      - cp notes.txt out/result.txt
    explain: |
      Why it works...
```

`src/game/types.ts` documents every `initialState` field and every check type (files, processes,
containers, Kubernetes objects, Git, CI runs, AWS resources, Terraform state, Prometheus alerts,
certificates, firewall reachability…). `npm test` verifies that each mission starts unsolved, that its
reference solution solves it within par, and that the solution prints no errors.

### Learn sections

A lesson can have a `learn:` block (between `theory:` and `missions:`): `concept` (markdown),
`example` (`intro`, `initialState` or `from: <mission id>`, hidden `setup` lines, `steps` of `cmd` +
`output` + optional `note`), `cheatsheet` (`cmd`, `does`) and `mistakes` (`mistake`, `fix`). Write the
steps with `output: ''`, then let the simulator fill in the real output:

```bash
npm run learn:output -- --write linux-basics
```

`learn.test.ts` replays every example with the lesson's packs and fails when the output changes.

### Drafting lessons from your notes

`npm run draft:lesson -- notes/my-note.md --roadmap ml-engineer --branch numpy --id ml-numpy --prereq
ml-python-basics` asks Claude to turn the note into a lesson, then plays the draft in the simulator
and sends any problems back for a fix (up to `--rounds 3`). It needs an Anthropic API key
(`ANTHROPIC_API_KEY`, or `ant auth login`) and costs a few cents per lesson; nothing in the app ever
calls an API. Read and edit `drafts/<id>.yaml`, move it into `src/content/<roadmap>/`, add the branch (a roadmap that borrows lessons lists them by id in its branches' `lessons:`)
to the expected list in `content.test.ts` and run `npm test`.

### Capstone projects

**Projects** in the header opens longer scenarios. A project runs on one machine through all its stages:
what you build in one stage is what the next stage uses. Finish a stage (it completes by itself, or press
**Check** to see what is missing), read the short debrief, then go to the next stage. Hints are free. The
machine is saved in this browser after every command, so you can close the tab and continue later;
stuck on a stage after two failed checks (or every hint), **Show walkthrough** gives its steps for half the stage's XP;
**Restart the project** (it asks first) deletes the saved machine. Saved machines are not part of "Export progress".

### Practice exams

**Exams** in the header lists timed exams modelled on LFCS, CKA, CKAD, CKS, Terraform Associate and AWS, and on hands-on interviews for SRE, platform, observability and database
work. Each
sitting draws different tasks from that exam's domains. Every task has its own machine; switch between
tasks with the numbered buttons (your work is kept, the terminal screen is not), flag the ones you want
to revisit, and press **Finish** (it asks first and tells you how many tasks you never opened) when done or
let the clock run out; the clock turns ember with 10 minutes left. Leaving the page ends the sitting. There
are no hints and no "mission complete" messages. The report shows your score in each area against the pass
mark, links to the lessons worth repeating under **Practise next**, and every task with the requirements it
met. A requirement that was already met when the task started counts only once the rest of the task is done. Some exams (Observability, Databases) add **multiple-choice questions** after the tasks: dashed numbered buttons, no
machine, and a question with several right answers counts only when you choose all of them and no other. Each exam card keeps your last 20 scores as a small trend line (the dashed line is the
pass mark) with the change since the previous attempt.

### Exam simulators

At the top of **Exams**, the **exam simulators** come closest to the real thing: CKA (19 tasks, three
clusters, including a cluster upgrade), CKAD (18 tasks, clusters `dev` and `prod`) and CKS (14 tasks,
clusters `cks1` and `cks2`), and on the Linux, DevOps and Cloud paths LFCS (19 tasks on a workstation and the
servers `web1`, `app1`, `ns1` and `mon1`: a task that says *on `web1`* starts with `ssh web1`, or press *copy ssh*),
and on the DevOps, Cloud and Platform paths Terraform (12 tasks, each in its own working directory under `~/exam/`,
checked by running `terraform plan` there: finish with a clean plan), and on the OpenShift path OpenShift administration
(17 tasks in three hours on one cluster that nobody has set up yet, with `oc` or the web console; each task names its project).
Each Kubernetes simulator is one two-hour sitting on a single workstation with several
**clusters** in your kubeconfig (`kubectl config get-contexts`) and new tasks that are not lesson missions. Each task shows its **weight** and the
**context** it is about: switch to it first (`kubectl config use-context cluster2`, or press *copy
use-context*), because work in the wrong cluster does not count. The clusters' nodes are machines you can
`ssh` to (`ssh cluster1-node1`; `sudo` works there): the kubelet is a systemd service, the control plane runs
as static pods from `/etc/kubernetes/manifests`, and the control-plane node has `etcdctl`, `crictl` and
`kubeadm`. Write answers to `~/answers/` when a task asks for it. A **Notes** pad and **flags** help you plan: flagged tasks show ⚑ in the task list (a sidebar on wide screens,
the *Tasks* button on narrow ones). The clock counts only while you work: **Pause** stops it, and so does closing
the tab. It turns ember with 10 minutes left. Before the timer starts you confirm that this is practice, not the
real exam.
Requirements you meet earn their share of a task's weight; the report lists every task with what was
asked, the **reference solution** and why it works. The results show your score in each area and which one to
practise next; a passed sitting can be shared as a card that says it is practice, not a certification. The sitting is saved in your browser after each
command, so a reload continues it (until the time is up).

### Views above the terminal

When there is something to look at, a row of **Views** tabs appears above the terminal (in a mission, in the
Console pane): **Containers** (Docker), **Cluster** (Kubernetes) and **Cloud Network** (AWS) draw what exists
right now (boxes are outlined and marked ● healthy, ▲ starting, ✕ failing, ○ stopped; hover for details), and
**Chart** plots a PromQL query in missions that have Prometheus. Each is labelled as a simulated console. The
views are read-only and refresh after each command.

When a web app runs on the machine, a 🌐 **Browser** view appears too: an address bar, back/forward/reload and
a bookmark for each running web app. Pages travel over the simulated network, so a stopped service shows
*This site can’t be reached* and a fix shows on the next reload. The first web UI is 🔥 **Prometheus**
(`http://localhost:9090`): run PromQL as a table or a graph, and see Alerts, Target health, Rule health,
Configuration and Runtime information, just as the real UI shows them (the DevOps lesson *The Prometheus web UI* is
played there; like the real one, the UI only reads, so fixes go in the rule files and a reload). 🔔 **Alertmanager**
(`http://localhost:9093/`, wherever Prometheus runs) lists the alerts it holds, grouped by receiver, with a filter
box (`{alertname="NodeDown"}`), a receiver menu and the *Silenced* and *Inhibited* boxes; *Silence* on an alert opens
**New Silence** with its labels filled in, and **Preview Alerts** shows what the matchers would mute before you
create it. The Silences page has Active, Pending and Expired tabs with Edit, Recreate and Expire; Status shows the
running config. Routes and inhibit rules live in `/etc/alertmanager/alertmanager.yml` (check it with `amtool
check-config`, then `sudo systemctl reload alertmanager`). The lesson *Alertmanager: routing, inhibition and
silences* is played in the terminal and this UI. 📊 **Grafana**
(`sudo apt-get install grafana`, then `sudo systemctl start grafana-server`, `http://localhost:3000`, admin/admin)
has the login (with the "Update your password" step), data sources with *Save & test*, dashboards with a time
picker, variables, time series, stat, gauge, bar gauge, table, logs and text panels, a panel editor, dashboard
settings (variables, JSON model) and Explore for PromQL and LogQL. A provisioned data source or dashboard is
read-only in the UI, as in Grafana; `curl -u admin:PASSWORD localhost:3000/api/...` reaches the same API. The lesson *Dashboards with Grafana* is played in this UI: its checks read Grafana's
database and run your panels' queries, so whatever you build in the browser (or post to the API) counts.
☁️ **AWS Console** (any mission with AWS) signs you in as an IAM user: the lab user's account ID, user name and
password are on the sign-in page (*Fill in*) until you change the password. EC2 (with the launch wizard, load balancers,
launch templates and Auto Scaling groups), RDS, S3, IAM, VPC, Route 53, Certificate Manager, KMS, Lambda, EventBridge schedules, SNS, CloudWatch alarms and logs, and Billing work; other services say they are not simulated. Each click is the same API call
the `aws` CLI makes, with the same permissions and costs, so the terminal sees what the console did and the
other way round. Downloads (key pairs, credentials, S3 objects) land in `~/Downloads`: `chmod 400 ~/Downloads/key.pem`
before `ssh -i`. The Cloud Engineer lessons *The AWS Management Console* and *Functions, schedules and messages in the AWS Console* are played here: each mission gives you a
console password, and the terminal is there if you prefer it.
🐙 **Argo CD** (missions with Argo CD) is reached as on a real cluster: run
`kubectl port-forward svc/argocd-server -n argocd 8080:443` and the bookmark appears. Sign in as `admin`; the password
is in the secret (`kubectl -n argocd get secret argocd-initial-admin-secret -o jsonpath='{.data.password}' | base64 -d`).
The DevOps lesson *Argo CD in the browser* is played here. Create, sync, diff, roll back and delete applications, open any resource for its manifest, events and logs. While a sync
is running the page watches it and simulated time passes; *Pause* stops that. The `argocd` CLI sees the same apps.
⛓️ **GitLab** (`https://gitlab.com/`, missions with a GitLab project) shows merge requests with their pipeline and the
merge button (*Merge*, *Set to auto-merge*), pipelines as a graph of stages with ▶ on manual jobs and ↻ on finished
ones, job logs, Environments with *Rollback*, and Settings: CI/CD variables and runners, protected branches, merge
checks. `glab mr`, `glab ci`, `glab variable` and `glab api` work on the same project. The DevOps lesson *Pipelines in
the browser (GitLab)* is played here. Any other address shows what the server
sends (an nginx page, JSON, text).

### MLOps missions

The MLflow and DVC lessons use the terminal. `python3 train.py` runs the project's training script (the
simulator follows the script's steps and fits a small model to the CSV, so changing `params.yaml`
really changes the score). `export MLFLOW_TRACKING_URI=http://mlflow.internal:5000` sends runs to the
team's tracking server; `curl` talks to its REST API (`/api/2.0/mlflow/...`). `mlflow models
build-docker` turns a registered model into an image you can `docker run`; send it predictions with
`curl -H 'Content-Type: application/json' -d @request.json localhost:5001/invocations`. `dvc` versions
data and pipelines next to Git. `mlflow server` and `mlflow models serve` run in the foreground, which
this terminal cannot do: the missions provide the server, and serving goes through Docker.

The tracking server's own web UI opens in the 🌐 Browser (bookmark 🧪 **MLflow**, `http://mlflow.internal:5000/`):
the runs table of each experiment (sort by any metric or parameter column, a search box in MLflow's filter syntax,
Table or Chart, Active or Deleted runs), a run's parameters, metrics, tags and artifacts (*Register model* on a logged
model's folder), *Compare* for two or more ticked runs, and the Model Registry with versions, aliases (`@champion`),
tags and descriptions. Its address after `#` is the page, as in the real app, and every button is a REST call the
terminal can repeat. The ML lesson *MLflow in the browser* is played there.

The LLM lessons (*LLM application basics*, *Calling a model from a program*, *Structured output and tools*, *Search by meaning*, *Evaluating an LLM application*, *Tracing and cost of an LLM application*, *Serving a model on Kubernetes*, *Security of an LLM application*) run a simulated **vLLM** server in Docker (`vllm/vllm-openai-cpu`, port 8000; in the Kubernetes one as pods on simulated GPUs)
with its OpenAI-compatible API: `/v1/chat/completions` (also `stream`, `n`, `seed`, `stop`, `response_format` with a JSON
schema), `/v1/models`, `/tokenize`, `/health` and `/metrics`. **No neural network runs and no AI service is called.** The
model folder holds `replies.yaml`: which words a question must have, the possible replies and how likely each is.
Temperature, `top_p` and the seed choose among them; a question outside the script gets a reply that says so, and
every answer carries `"system_fingerprint": "opsipelago-scripted-replies"`. A server started with
`--enable-auto-tool-choice --tool-call-parser hermes` also asks for tools; which one, and with which arguments, is part of the script.
Streamed answers arrive word by word on the machine's clock. Streamed tool calls, images and GPUs are not simulated.
The sandbox preset *LLM server* lets you write your own replies.

A model folder with `words.yaml` instead (lists of words that mean about the same) is an **embedding model**: the server then answers
`/v1/embeddings`. The vectors are computed by a small classical method, not by a neural network: each word has a direction, words
of one list share another, and a text is the sum. The sandbox preset *Search by meaning* stores such vectors in PostgreSQL with
**pgvector** 0.6: `sudo apt-get install postgresql-16-pgvector` on the server, `CREATE EXTENSION vector` as a superuser, columns of
type `vector(64)`, the operators `<->`, `<#>` and `<=>`, and `CREATE INDEX … USING hnsw (embedding vector_cosine_ops)`. An index
scan returns the `hnsw.ef_search` (40) nearest rows and filters them afterwards, so a rare `WHERE` can give fewer rows than
`LIMIT`. A real index can also miss a near row now and then; this one never does. `ivfflat` is not simulated.

### pgAdmin (Database Console)

`sudo apt-get install pgadmin4-web` and `sudo PGADMIN_SETUP_EMAIL=… PGADMIN_SETUP_PASSWORD=…
/usr/pgadmin4/bin/setup-web.sh --yes` install pgAdmin 4 in server mode behind Apache; the 🌐 Browser's 🗄️ **pgAdmin 4**
bookmark opens `http://localhost/pgadmin4`. Sign in with that pgAdmin account (not a PostgreSQL role), register a
server, and every click is a real libpq connection from the workstation: `pg_hba.conf`, passwords and privileges
apply, and the sessions show in `pg_stat_activity` as `pgAdmin 4 - DB:<db>` and `pgAdmin 4 - CONN:<n>`. The Object
Explorer shows databases, tables (Properties, SQL, Statistics) and roles; a server's Dashboard lists sessions with
*Cancel* and *Terminate* and the locks they hold. The Query Tool runs scripts (Data Output, Messages, Query History),
draws `EXPLAIN` and `EXPLAIN ANALYZE` as a plan tree, and has *Auto commit?* and *Auto rollback on error?*: with auto
commit off the transaction stays open, locks included, until *Commit* or *Rollback*. *Object → Create → Login/Group
Role…* and *Tools → Grant Wizard* show the SQL they will run. *File → Preferences* sets the defaults for new Query
Tools. The DBRE lesson *pgAdmin in the browser* is played there; the sandbox preset `pgadmin` has it ready.

### OpenShift web console (Container Platform Console)

Sandbox → *OpenShift*, then 🌐 Browser → 🧩 **OpenShift**. Choose `htpasswd_provider` and log in as `developer` /
`developer`, or `admin` / `redhatocp` for the cluster pages. **Topology** shows each workload as a ring (green runs, red
fails); click it for pods, Services and routes. **＋ → Container images** deploys an image. Every button calls the cluster's
API as you, so the console and `oc` always agree. *Your name → Copy login command* logs the terminal in. **＋ → Import
from Git** builds an app from a repository of the simulated GitHub (*Validate* finds the language), **Builds** has the build
configurations, builds and image streams, and **Pipelines** draws each Tekton run as a graph with the log of every task
(*Actions → Start*, *Rerun*). In the terminal the same is `oc new-app`, `oc start-build`, `oc tag` and `tkn`. Pipeline steps
run your scripts in the simulated shell, and `npm test` gives the results the lesson or sandbox has prepared.

As `admin` you also run the cluster. **Ecosystem → Software Catalog** installs operators, and **Installed Operators** shows
their state and an *Approve* button when an update waits. **Administration → Cluster Settings** has the update channel, *Select
a version* and the progress of a running upgrade; under *Configuration → OAuth* you add a password file. **Compute** lists
nodes, machine configs and pools. An upgrade takes about an hour of simulated time: the page moves a minute at each look,
or use `sleep 600` and `oc adm upgrade status`. The catalogue has three operators. Search and the monitoring pages say that they
are not simulated.

### Kafka UI (Event Streaming Console)

The lab's `kafka-ui.service` reads `/etc/kafka-ui/config.yml` (each cluster's name and `bootstrapServers`) when it
starts; the 🌐 Browser's 📨 **Kafka UI** bookmark opens `http://localhost:8080`. It is one more Kafka client: the pages
show what `kafka-topics.sh` and `kafka-consumer-groups.sh` show, and it cannot start a stopped broker or consumer.
*Brokers* counts under-replicated partitions (URP) and out-of-sync replicas. *Topics* creates topics, edits their
settings, adds partitions (Edit settings → Danger Zone), and under *Messages* browses records by offset, time,
partition or text; *Produce Message* writes one. *Consumers* shows a group's members and lag per partition; *Reset
offset* works only while the group is EMPTY, so stop its application first. *Refresh rate* lets simulated time pass
while you watch. Producers and consumer services run on the lab's machines (`journalctl -u <service>`,
`/etc/<service>/consumer.properties`), so stopping one makes the lag grow. The lesson *Kafka in the browser* is played
there; the sandbox preset `kafka` has it ready.

### Notebook missions

Some lessons (the ML Engineer roadmap: Python basics, NumPy, pandas, statistics, how machine learning works,
scikit-learn models, evaluation, feature engineering and neural networks) use a **notebook** instead of a terminal: real Python runs in your browser. Type code in a cell and press **Shift+Enter** (run and go to the next cell) or **Ctrl+Enter** (run
and stay); Tab indents. Variables live on between cells, the value of a cell's last line is shown, pandas
tables are drawn as tables and matplotlib figures as images. The first notebook takes a few seconds to
start Python; packages (numpy, pandas, scikit-learn, matplotlib) load the first time a cell imports them.
The mission checks your variables after every run.

A notebook mission can have servers behind it. There `requests` (the real library) and `urllib` reach the simulated servers and nothing
else, `psycopg` (a small copy of psycopg 3: connections, cursors, `%s` parameters, transactions, `dict_row`, its error classes) reaches
PostgreSQL, and `time.sleep` and `time.time` follow the simulated clock. `datetime.now()` still shows your computer's time.

In YAML, a notebook mission has a `notebook` block (`packages`, `files` written before it starts, hidden
`setup` code, starter `cells`), `pyCheck` checks (`expr` is a Python
expression evaluated in the learner's namespace, e.g. `"round(average, 2) == 42.5"`) and its
`solution` is a list of cells. With an `initialState` it also has a machine, and any other check may look at it.

### On a phone

Below 1000 px the lesson screen shows one pane at a time: use the **Lessons / Task / Terminal** tabs. Under
the terminal there is a row of keys that phone keyboards lack: Tab (completion), Ctrl (applies to the
next key, so Ctrl then `c` cancels), Esc, the arrows (history and cursor), `|`, `~`, `/` and `-`.

## 11. Known limits

- The shell is a subset of bash. It has command substitution, arithmetic, `${var}` forms, brace
  expansion, here-documents, `if`/`case`/loops, `[[ ]]`, functions and scripts (`bash deploy.sh`,
  `./deploy.sh`, `source`, `set -euo pipefail`, `bash -x`). Commands may continue over several lines: the
  terminal shows a `> ` prompt until the command is complete (Ctrl+C cancels). Arrays (`a=(x y)`,
  `declare -A`), `getopts`, `<(cmd)` and background jobs (`cmd &`, `wait`, `jobs`) work; a background
  job runs at once but off the clock, so `wait` takes as long as the longest job. `read` cannot wait for
  typed input (pipe or redirect it), `select` and `>(cmd)` aren't simulated, and a loop is stopped after
  10 000 iterations.
- Tools implement the commonly used subset of their commands and flags; anything else says it isn't
  simulated rather than failing silently.
- Remote resources are offline: Docker images come from a built-in catalog, Terraform modules must be
  local, Helm charts come from a built-in repo.
