# Opsipelago

**Learn DevOps and more by doing, in a simulated terminal.**

Opsipelago is a free practice ground in your browser. Every lesson ends in a terminal or a web console where you fix,
build and ship things on simulated Linux machines, Kubernetes clusters and AWS accounts, and the game keeps score:
XP, levels, streaks, hearts, badges and boss fights. There is no account, no install and no cost, and nothing you do
touches a real system.

<!-- generated:try -->
**Try it: [opsipelago.pages.dev](https://opsipelago.pages.dev)**, free, no account. Source: [github.com/4Min4m/opsipelago](https://github.com/4Min4m/opsipelago).
<!-- /generated:try -->

![The first mission: four commands in the simulated terminal, the objectives tick and the mission is complete](docs/media/hero.gif)

## What you can do

- **Play missions** in a terminal that behaves like the real tools: bash with pipes and scripts, `systemctl`,
  `docker`, `git`, `kubectl`, `helm`, `terraform`, `aws`, `ansible`, `promtool` and more. Each command answers with
  the real tool's output and errors.
- **Use web consoles** in a built-in browser: metrics, dashboards, a cloud console, GitOps, a cluster explorer,
  secrets, code hosting and an automation server, all simulated and wired to the same machines as the terminal.
- **Fight bosses**: a broken system, a pager going off and no hints.
- **Follow a path** for a role, take **capstone projects** that build one system stage by stage, sit **exam-style
  practice** with a clock, and keep your skills fresh with **spaced recall** and a **daily mission**.
- **Share an achievement** as a card ("Practice achievement on Opsipelago. Not an official certification.").
- **Keep your progress** in your own browser, back it up to a file, or move it to another device with a link.
  It works offline once loaded.

### What it looks like

| | |
|---|---|
| ![A deployment appears and scales in the Cluster view as the kubectl commands run](docs/media/cluster.gif) | ![Argo CD in the built-in browser: an app is synced until it is Healthy](docs/media/argocd-sync.gif) |
| A command changes the console | GitOps: sync until Healthy |
| ![The simulated AWS console lists the buckets the terminal just made](docs/media/aws-console.png) | ![A boss fight: CrashLoop at 3 AM, three hearts and the objectives bar](docs/media/boss.png) |
| The cloud console next to the terminal | A boss fight |

The images are recorded from the real app by `npm run media` (`media/media.media.ts`); more in [docs/media](docs/media).

### In numbers

Counted from the content when the README is generated (`npm run readme`), never typed by hand.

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

Paths share one library of lessons, so a lesson can belong to more than one path:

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

Every console is labelled as a simulation:

<!-- generated:consoles -->
- In the Browser: Metrics Console (simulated Prometheus), Alert Routing Console (simulated Alertmanager), Dashboards Console (simulated Grafana), Cloud Console (simulated AWS Management Console), GitOps Console (simulated Argo CD), Cluster Explorer Console (simulated Headlamp), Container Platform Console (simulated OpenShift), Secrets Console (simulated Vault), Code Hosting Console (simulated GitHub), Pipelines Console (simulated GitLab), Automation Server Console (simulated Jenkins), Database Console (simulated pgAdmin 4), Event Streaming Console (simulated Kafka UI), Experiment Tracking Console (simulated MLflow).
- Beside the terminal: Containers Console (simulated Docker), Cluster Console (simulated Kubernetes), Cloud Network Console (simulated AWS), Chart Console (simulated Prometheus queries).
<!-- /generated:consoles -->

The full list of commands, AWS services, Terraform resources, Kubernetes kinds and packages is in
[docs/CATALOG.md](docs/CATALOG.md). How to play is in the [tutorial](docs/TUTORIAL.md).

## How the simulator works

There is one simulated world per mission: plain data in your browser. The terminal and every console read and change
that same world, so a pod you scale with `kubectl` shows up in the cluster view, and a password you change in a web
console is the one `curl` needs. When you run a command, the mission's checks look at the world, not at what you
typed, so any correct way of solving it counts.

```mermaid
flowchart LR
  T["Terminal<br/>(bash subset)"] -- commands --> W
  B["Browser<br/>(simulated web consoles)"] -- HTTP requests --> W
  W[("One simulated world<br/>machines · files · services · containers<br/>cluster · cloud account · repositories · metrics")]
  W -- output --> T
  W -- page data --> B
  W -- read by --> V["Views beside the terminal<br/>(containers, cluster, network, charts)"]
  W -- inspected by --> C["Mission checks<br/>(objectives, hearts, XP)"]
```

- **The world** (`src/sim/`) is serializable data: files, processes, services, containers, a Kubernetes cluster
  that reconciles over simulated time, an AWS account with billing, Git repositories with real SHA-1 objects, and
  metrics and logs. A mission can start from any state, including a broken one.
- **The terminal** parses a bash subset (pipes, redirects, expansions, here-documents, loops, functions) and runs
  each command against the world. Time moves one second per command; `sleep` jumps ahead.
- **The browser** sends requests through the same simulated network as `curl`. Each web console answers with page
  data that the app draws in its own neutral style.
- **Checks** are declarative (`a pod is Ready`, `the file has mode 600`, `the service is active`). Every lesson's
  reference solution is played by the test suite, so every mission is known to be solvable.

Nothing runs on a server: no backend, no AI calls, no real cloud. The only request the app makes is an anonymous
visit counter, which you can turn off (see the Privacy page).

## Honesty

<!-- generated:honesty -->
> Opsipelago is an independent, unofficial learning project. All environments, including Linux, Kubernetes, AWS, Terraform, Prometheus and Grafana, are simulations that run in your browser; no real cloud resources are created and nothing is billed. Practice exams are exam-style exercises written for Opsipelago and contain no real exam questions. Opsipelago was built by Amin Amini with AI assistance (Claude Code); all content was reviewed by the author, but mistakes are possible, so please report them. Opsipelago is not affiliated with, endorsed by or sponsored by Amazon Web Services, the Cloud Native Computing Foundation, the Linux Foundation, Grafana Labs, HashiCorp or any other company or project mentioned. All product names and trademarks belong to their owners and are used only to identify what is being simulated.
<!-- /generated:honesty -->

The simulators are subsets of the real tools: a command or flag that is not simulated says so. Check the official
documentation, linked from every lesson under **Further reading**, before relying on a detail at work.

### How AI was used

Opsipelago's code and lessons were written with AI assistance (Claude Code) at authoring time, and reviewed by the
author. The app itself makes no AI calls. What keeps the content honest is the test suite: every reference
solution and every worked example is played against the simulator, outputs in the lessons are the simulator's own,
and a similarity check compares the lesson text with the official documentation so that none of it is copied.

## Run it locally

Node 22 (the version CI uses):

```bash
npm install
```

```bash
npm run dev
```

Then open http://localhost:5173. `npm test` runs the unit tests, `npm run e2e` builds the site and plays it in a
browser. The architecture and the rules the tests enforce are in [CLAUDE.md](CLAUDE.md).

## Contributing

Mistakes in a lesson, bugs and lesson ideas are welcome: use **Report a mistake** or **Suggest a lesson** in the
app, which fills in the details for you. Code and content contributions: read [CONTRIBUTING.md](CONTRIBUTING.md)
first. Please follow the [Code of Conduct](CODE_OF_CONDUCT.md), and report security issues as described in
[SECURITY.md](SECURITY.md).

## License

Opsipelago is **source-available**. The code (everything outside `src/content/`) is under the
[Functional Source License, Version 1.1, MIT Future License](LICENSE) (FSL-1.1-MIT): you may use, copy, modify and
share it for any purpose except a competing commercial product or service, and each version becomes MIT-licensed
two years after it is published. The learning content in `src/content/` is under CC BY-NC-SA 4.0
([`LICENSE-CONTENT.md`](LICENSE-CONTENT.md)). Third-party parts keep their own licences
([`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)).

Versions up to `last-mit-release` were published under MIT.

## More

| Doc | What it holds |
|---|---|
| [docs/TUTORIAL.md](docs/TUTORIAL.md) | how to use the app, the game rules, how to write lessons |
| [docs/CATALOG.md](docs/CATALOG.md) | everything the app contains and simulates, generated from the code |
| [CLAUDE.md](CLAUDE.md) | architecture, content format, rules enforced by tests |
| [docs/HISTORY.md](docs/HISTORY.md) | what changed, newest first, and how Opsipelago was built, step by step |
| [docs/STATUS.md](docs/STATUS.md) | the current status snapshot: name, addresses, licence, numbers |
| [docs/LAUNCH-READINESS.md](docs/LAUNCH-READINESS.md) | the launch checklist and what is left |
| [docs/CHECKPOINT.md](docs/CHECKPOINT.md) | one checkpoint per body of work: what exists, gaps, direction |
| [docs/ops/](docs/ops/) | hosting, monitoring, runbook, business continuity, analytics |
