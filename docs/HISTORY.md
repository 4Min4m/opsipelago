# Opsipelago (formerly DevQuest): how it was built

## Changes (newest first)

What a learner or visitor could notice, in plain words, newest first. `[post]` marks a change worth announcing.
Add an entry with every such change (CLAUDE.md, "Change history, status and documentation"); the step-by-step
developer history follows under "Status".

- **2026-12-24** · [post] **New career path: AI Engineer**, with an island of its own next to ML Isle. Seven lessons on building with language
  models (requests, tools, security, search by meaning, evaluation, cost, serving on Kubernetes), the project *The support assistant*, three interviews, and
  the Linux, database, Kubernetes and monitoring lessons below them. *Start here* has three routes: from zero, for people who can
  program, and for people who run platforms. The model's replies are scripted: nothing to pay, no key needed.
- **2026-12-24** · **The seven AI lessons moved from the ML Engineer path to the new one.** ML Engineer now has 15 lessons and ends its LLM part with the basics;
  your progress stays. Base Camp has three more lessons (images and Dockerfile, Ingress and network policies, RBAC and Helm), and so has the Junior path.
- **2026-12-24** · [post] **A project: the support assistant.** A colleague's weekend prototype becomes a service, in six stages on one machine: a key and a
  closed port, search instead of every text at once, a database account that sees one customer's orders, an evaluation that every
  change has to pass, a trace of each answer with an alert, and then a product review that gives the assistant orders. The model's
  replies are scripted, everything around it does its real work. On the ML Engineer path for now.
- **2026-12-24** · [post] **Three practice interviews for AI engineers.** An assistant that sends far too much text, a chat that goes silent in long conversations,
  and a new model that never starts because there is only one graphics card.
- **2026-12-24** · **Small gaps closed in the practice terminal.** `psql` knows variables (`-v name=value`, `\set`, `:'name'`), `jq` has `--slurpfile` and
  `--rawfile`, and jobs on your own GitHub Actions runner reach the servers your machine reaches.
- **2026-12-24** · [post] **An assistant that is fooled, and does no harm.** The new lesson on the security of an LLM application: a product review
  that orders the assistant to send customers' addresses away, a database account that may do too much, a key in the web page, and account
  numbers in the log. In the boss the customer list is already for sale. The model's replies are scripted; the database rights, nginx
  and your own code do the real work. On the ML Engineer path for now.
- **2026-12-24** · **Permissions in the practice database work through groups.** `GRANT role TO role` used to say yes and do nothing; now a member has
  its group's rights. New in `psql`: `\dp` and `\drg`.
- **2026-12-24** · **nginx passes on the headers you set.** `proxy_set_header` was accepted and ignored. Also new: `openssl rand`,
  `docker run --env-file`, `set -a` and `date -Is`.
- **2026-12-24** · [post] **Run a language model on Kubernetes, without owning a graphics card.** In the new lesson a model needs a GPU, doesn't fit into
  its memory, is killed while it is still loading, and gets more copies as soon as the queue grows. The boss is a Monday morning on
  which the autoscaler sees nothing wrong. The GPUs are simulated and the replies scripted; memory, loading time and queue are
  calculated from the model's real sizes. On the ML Engineer path for now.
- **2026-12-24** · **The practice cluster knows GPUs, KEDA and pod discovery.** Pods can ask for `nvidia.com/gpu`, KEDA scales on a Prometheus
  query, and Prometheus finds pods by itself (`kubernetes_sd_configs` with `relabel_configs`).
- **2026-12-24** · **Two corrections in Kubernetes.** A rolling update that can't start its new pod no longer stops old pods that aren't
  ready, and a DaemonSet's pod leaves a node that lost the label it was chosen by.
- **2026-12-24** · [post] **What does one answer cost? A lesson on tracing and cost.** Record the trace of an answer yourself, find an agent that asks the
  same thing fourteen times, show the euros per team on a dashboard, and set an alert that comes before the invoice. The boss is the most expensive
  night of the year, with an alert that never fired. The replies are scripted and the prices invented; the spans you send are really
  stored and searched. On the ML Engineer path for now.
- **2026-12-24** · **The tracing lab takes your own spans.** Programs can send them to the OpenTelemetry Collector on port 4318 (OTLP as JSON) and
  find them in Tempo and Grafana.
- **2026-12-24** · [post] **Two more lessons on building with a language model: search and evaluation.** *Search by meaning*: put a help page into
  PostgreSQL as vectors, answer with the source, find out why texts cut in the wrong place give wrong answers, and repair an assistant
  that quotes last year's prices. *Evaluating an LLM application*: a test set where the prompt with the best score is the wrong choice,
  how often a search finds the right text, and a pipeline that stops a bad prompt. The boss is an evaluation that was always green. The
  model's replies are scripted and say so; the scores are computed for real. Both are on the ML Engineer path for now.
- **2026-12-24** · **GitHub Actions can run on your own machine.** A repository with a self-hosted runner reaches the servers on it, and
  `shell: bash` makes a step notice a failure in the middle of a pipe, as on GitHub.
- **2026-12-24** · **The shell expands commands and quotes inside `${name:-$(command)}`** and `"${file%"$ext"}"`; `git merge -q` is quiet;
  PostgreSQL knows `left()` and `right()`.
- **2026-12-24** · [post] **Two lessons on building with a language model.** *Calling a model from a program*: a chat that forgets, what a
  conversation costs, an answer that arrives word by word, a gateway that says "slow down", and a night job that would not
  stop asking. *Structured output and tools*: valid JSON with a wrong order number, a model that looks things up in the database, an
  agent in fifteen lines, and a boss about refunds that nobody approved, prompt injection included. As before, the model's replies are
  scripted and say so; the code around them is yours. Both are on the ML Engineer path for now.
- **2026-12-24** · **Boss fights can be fought in a notebook**, with the intro, the hearts and the win card of the others, and every
  notebook mission now shows its objectives while you work.
- **2026-12-24** · **nginx limits requests and keeps its logs.** `limit_req`, `error_page` with a named location, `Retry-After`, and real lines
  in `access.log` and `error.log`.
- **2026-12-24** · **`curl --retry`** waits as long as the server says, doubles its pause otherwise, and leaves a wrong request alone;
  `-D` saves the headers. A slow answer now takes its time on the machine's clock.

- **2026-12-24** · [post] **Search by meaning, in the PostgreSQL you practise on.** `pgvector` is here: a `vector` column, distances
  between texts, and an HNSW index you can watch in `EXPLAIN`, including the surprise that a filter runs after the index and
  leaves you with fewer rows than you asked for. A new sandbox machine, *Search by meaning*, finds a runbook note that shares no
  words with your question. The vectors are computed by a small method over word lists; no AI model runs.
- **2026-12-24** · [post] **Python notebooks can now talk to servers.** In the new mission *From the model into the database* you read
  tickets from PostgreSQL, ask the model server for the reason, and write it back, with `requests` and `psycopg`. Everything stays
  in the page: the notebook only reaches the simulated servers.
- **2026-12-24** · **PostgreSQL knows `RETURNING`**, `repeat()`, and `CREATE EXTENSION` with the checks of a real server.
- **2026-12-24** · [post] **LLM applications, hands-on.** The last machine learning lesson without missions now has a model server to
  work with: count what a question costs, answer from the team's own handbook, get JSON a program can read, and choose the
  right temperature. Then a boss: tickets that quietly go missing. The server is a simulated vLLM and **its replies are scripted**:
  we wrote them, no model runs in your browser and no AI service is called. Every answer says so. If you had finished the lesson, your
  knowledge check still counts (it has one more question); the lesson now opens after *Serving models*.
- **2026-12-24** · **New sandbox machine: an LLM server.** Ask it, count tokens, watch its metrics, and write your own replies in a file.
- **2026-12-24** · **Small gaps closed**: `jq` without a filter prints its input, `curl -N` works, and `docker run --gpus` says that
  this machine has no GPU, as Docker would.
- **2026-12-24** · [post] **Three machine learning lessons are now hands-on.** *How machine learning works*: a baseline to beat, a
  perfect score that is too good to be true, and overfitting drawn as two curves. *Neural networks*: one neuron in NumPy, a
  learning rate that blows up, a network that stops in time. *Serving models*: a model in a container, a new version for one
  request in ten, a rollback on what its metrics show, and a boss. If you had finished one of them, your knowledge check still
  counts; the lesson now has new missions, and it opens after the lesson before it.
- **2026-12-24** · **nginx reaches containers.** A site that proxies to a container's published port gets its answer instead of a
  502, as on a real machine; `/etc/nginx/conf.d/` exists after the installation.
- **2026-12-24** · **Machine learning tools closer to the real ones**: the model server counts the requests it refuses, a training
  script leaves out the columns it drops, and `plt.show()` in a notebook no longer prints a warning.
- **2026-12-24** · [post] **New exam simulator: OpenShift administrator**, in the style of EX280. Three hours, 17 weighted tasks and
  one cluster that nobody has set up yet: log-ins, permissions, quotas, templates, routes with certificates, network policies,
  an operator, and a cluster update that somebody left half blocked. With `oc` or in the web console.
- **2026-12-24** · **OpenShift knows quotas across projects, Templates and a template for new projects**: `oc create
  clusterresourcequota`, `oc process`, `oc new-app --template`, and what every requested project starts with.
- **2026-12-24** · **`kubectl patch` replaces the members of a role binding**, as a real cluster does; it used to add to them.
- **2026-12-23** · [post] **New career path: OpenShift Engineer**, with an island of its own. Linux, containers and the Kubernetes
  below OpenShift, then five lessons on OpenShift itself, in the terminal and in the web console. With its own *Start here* (for
  people who know Kubernetes, for beginners, and for those training for EX280 or EX288).
- **2026-12-23** · [post] **New project: The shop moves in.** Six stages on one OpenShift cluster: a home for a team, a build from
  Git, production from the tested image, a careful second version, a vendor's program with special wishes, and a cluster upgrade
  while the shop is open.
- **2026-12-23** · [post] **New practice exam: OpenShift administration and apps**, and three practice interviews: nobody can log
  in, a node pool that says *Degraded*, and a release that never arrives.
- **2026-12-23** · **The map has room for nine islands**, and on a tablet the open islands no longer spill over their edges. The
  Platform Engineer path keeps the first two OpenShift lessons; the other three moved to the new path (your progress stays).
- **2026-12-23** · [post] **Run an OpenShift cluster, not just apps on it**: upgrade the cluster and watch operators and nodes
  follow one by one, install operators from a catalogue, change a file on every node with one object, and see what blocks each
  of them. In the terminal with `oc`, and in the web console: Software Catalog, Installed Operators, Cluster Settings.
- **2026-12-23** · [post] **New lesson: OpenShift users, operators, nodes and upgrades** (Platform Engineer path). A colleague who
  left but can still log in, an operator that notices a changed file, and a boss: the upgrade is "done", and the workers
  never started.
- **2026-12-23** · **`kubectl patch node`** works, for example to close a node for new pods.
- **2026-12-23** · [post] **Builds and pipelines on OpenShift**: give the simulated cluster a Git address and it builds the
  image, deploys it and publishes it. Promote images between projects by tag, and run Tekton pipelines with `tkn`: your own
  scripts really run, and a red test really stops the release. All of it also in the web console, with the pipeline as a graph.
- **2026-12-23** · [post] **New lesson: OpenShift builds, image streams and pipelines** (Platform Engineer path). A build that
  stopped, a test that failed and changed nothing, and a boss: every build is green, and visitors still see last month's page.
- **2026-12-23** · **The shell understands `$'…'`** (with `\n`, `\t` and friends), and `sed` can append several lines at once.
- **2026-12-23** · [post] **The OpenShift web console, in the Browser**: log in, see your applications as rings that turn green
  or red, deploy an image with a form, split traffic between two versions, change variables, read logs, give a colleague
  access, and copy a login for the terminal. Cluster administrators also get nodes, operators and settings.
- **2026-12-23** · [post] **New lesson: OpenShift, the web console** (Platform Engineer path), played in the browser. The boss: a
  summer sale that shows full prices, last year's page and an error, all at once.
- **2026-12-23** · **Closer to the real tools**: saving a changed route or other custom object now also removes what you took
  out; a fixed Deployment no longer reports the old "exceeded its progress deadline"; `set env` knows `--prefix` and `--keys`.
- **2026-12-23** · [post] **Two OpenShift lessons** (Platform Engineer path). *Projects, apps and routes*: put an app online,
  add HTTPS, send one visitor in ten to a new version, and find out why "Application is not available". *Why won't my
  container start here?*: images that expect root, pods that never appear, and the smallest exception that works. Each ends
  in a boss: an address nobody gave back, and the Friday everybody became root.
- **2026-12-23** · [post] **OpenShift in the sandbox**: a simulated OpenShift 4.22 cluster with the `oc` command. Create projects
  and apps, publish them with routes (HTTPS and traffic splitting included), find out why a container that runs as root
  doesn't start there, manage users, groups and rights, and look inside a node. Lessons, the web console and an exam follow.
- **2026-12-23** · **`oc`, `htpasswd` and `chroot`** are new commands; on a plain Kubernetes cluster `oc` works like `kubectl`.
- **2026-12-23** · **Ask the community**: a link next to *Report a mistake* opens the project's GitHub Discussions.
- **2026-12-23** · **Fresh preview pictures**: when a share image changes, its address changes too, so LinkedIn and others
  stop showing the old one.
- **2026-12-23** · [post] **New practice exam: Databases** (Database Reliability path): five hands-on tasks on PostgreSQL,
  replication, migrations, Redis and Kafka, and ten questions, in 45 minutes.
- **2026-12-23** · **Exam links open for everyone**: a link to a practice exam works whatever path you have selected; it
  used to say "Exam not found".
- **2026-12-23** · **Fairer exam scores**: in practice exams and practice interviews, a requirement that was already met
  before you started now counts only when you finish the rest of the task. Until now, some tasks gave points for doing
  nothing.
- **2026-12-23** · [post] **New project: Breach week** (DevSecOps path): a contractor's laptop is stolen, and you have five
  days. Find what runs in the cluster that shouldn't, replace what it took, find the token in the Git history, let only
  signed images run, write the alert that was missing, and report it. Falco, Vault, GitHub, gitleaks, cosign and Kyverno
  in one story.
- **2026-12-23** · **Closer to Kubernetes**: a container now has its ServiceAccount token where a real one has it
  (`/var/run/secrets/kubernetes.io/serviceaccount`), unless the pod turns it off. `grep -m` works too.
- **2026-12-23** · [post] **New lesson: functions, schedules and messages in the AWS Console** (Cloud path): write and test
  a function, find out why last night's job did nothing, schedule one for every morning, tell a team by email, and tidy
  the logs. The boss: a daily email about refunds that quietly stopped.
- **2026-12-23** · [post] **Lambda, EventBridge, SNS and CloudWatch Logs in the AWS Console**: edit, deploy and test a
  function in the browser, build a schedule and see its next ten runs, publish messages, and search the logs.
- **2026-12-23** · **Links in AWS emails work**: the confirmation and unsubscribe links of SNS emails open in the simulated
  browser and with `curl`.
- **2026-12-23** · [post] **Domains, certificates and encryption keys in the AWS Console**: create a hosted zone and its
  records, point a domain at it, get an HTTPS certificate with its DNS records created for you, and make and use
  encryption keys, all with buttons and forms. The AWS sandbox comes with a practice domain.
- **2026-12-23** · **Quiet S3 copies**: `aws s3 cp`, `mv`, `sync` and `rm` accept `--quiet` and `--only-show-errors`.
- **2026-12-23** · [post] **Load balancers, Auto Scaling and databases in the AWS Console**: create and change load
  balancers, target groups, launch templates, Auto Scaling groups and RDS databases with buttons and forms, in the same
  practice account the terminal uses.
- **2026-12-23** · **Closer to AWS**: listing databases, load balancers and Auto Scaling groups now needs the matching IAM
  permission, and an RDS change left for the maintenance window is applied when Sunday 05:00 UTC comes.
- **2026-12-23** · [post] **Try it on a real system**: every path page, and the screen after you finish a stage, now names
  independent places to repeat the work on real machines (Killercoda, iximiuz Labs, SadServers, the tools' own tutorials),
  with what each one costs or needs.
- **2026-12-23** · **Official documentation in every lesson**: four lessons that only linked books or blogs now link the
  official documentation as well.
- **2026-12-23** · [post] **What's simulated**: a new page lists every command, web console and service the app simulates,
  what behaves differently from the real thing, and what is missing. The footer, About, `help` and the terminal's "not
  simulated" messages lead to it.
- **2026-12-23** · **A boss win is yours alone**: finishing a boss with the walkthrough completes the mission, but no longer
  counts as beating it. Fight it again without the walkthrough for the flag and the share card.
- **2026-12-23** · **Clean addresses**: the campaign tags of a link leave the address bar once the page is open.
- **2026-12-23** · [post] **All nine career paths on the home page**: the headline is now "Your ops expedition starts
  here.", and DevOps, ML Engineer, SRE, Platform, Cloud, Linux, DevSecOps, Databases and Junior sit right below it.
- **2026-12-23** · **A smaller first download**: 277 kB of JavaScript instead of 294.
- **2026-12-23** · [post] **Honest edges**: type a real command the simulator doesn't have (`docker scout`, `wget`,
  `aws ecs`) and it says so and names what to use instead, never a made-up error. A typo still gets the real tool's
  error, with a "did you mean" below it.
- **2026-12-23** · **Current GitHub Actions versions**: the CI lessons use `actions/checkout@v6` and its contemporaries,
  and the simulated runner accepts them.
- **2026-12-23** · **"DevOps and more"**: the tagline, home page and share images say what the app covers now; links that
  showed the browser's default blue use the app's colour.
- **2026-12-23** · **Node.js 22 in the CI/CD lessons**: the GitHub Actions, GitLab CI and Jenkins lessons, their
  interview and the sandboxes use Node.js 22 (20 is no longer supported by the Node.js project), and `npm --version`
  matches the Node.js release. Several worked examples now quote their variables, as a careful script would.
- **2026-12-23** · [post] **A domain, HTTPS and encryption**: a new lesson on the Cloud Engineer path. Give the shop its
  own domain, put a valid certificate on the load balancer and redirect HTTP, encrypt a bucket and a database with your
  own keys, and let a server without internet access download from S3 for free. The boss: someone "cleaned up DNS" last
  night, and the padlock is gone.
- **2026-12-23** · **Domains, certificates and encryption keys in the simulated AWS account**, for the lesson above. Create a
  Route 53 hosted zone and point a registered domain at it; until the nameservers match, the name does not resolve,
  as in real life. Request a certificate from ACM, prove the domain with a DNS record, and serve HTTPS from a load
  balancer with an HTTP redirect; `curl` and `openssl s_client` really check the certificate. Make your own KMS key for a
  bucket or an RDS database (through an encrypted copy of a snapshot), and reach S3 from a private subnet through a
  gateway endpoint. All of it works from the `aws` CLI and Terraform, and zones and keys are on the bill. Also fixed:
  `dig NS example.com` (type before the name), `dig SOA`, and `command < /dev/null`.
- **2026-12-23** · [post] **GitLab in the browser**: a new lesson, *Pipelines in the browser (GitLab)*, and the
  Pipelines Console (simulated GitLab) it is played in. Follow a red merge request to the line in the job's log, turn
  on "Pipelines must succeed" and let auto-merge do the waiting, press play on the right production job, find out why a
  protected variable is missing on a release branch, and roll production back from the Environments page. The boss is a
  Friday hotfix whose pipeline never finishes. Every button is a call to GitLab's REST API, so `glab mr`, `glab api` and
  `curl` (all new or extended) see the same project. On the DevOps and Platform paths; *GitLab pipelines* in the Sandbox.
- **2026-12-23** · [post] **A Kafka console in the browser**: Kafka UI, simulated, in the 🌐 Browser. See the brokers
  and which partitions lost a replica, create topics and add partitions, read and produce messages, and watch each
  consumer group's lag per partition while time passes. The simulated Kafka now has applications: a shop that keeps
  writing orders and consumer services on other servers that fall behind, share partitions and get stuck, so the lag you
  see has a cause you can find. A new lesson on the Database Reliability and DevOps paths, *Kafka in the browser*, ends
  with the boss "the order that stopped the warehouse". Also a `kafka` sandbox preset, and
  `kafka-consumer-groups.sh` learned `--members` and `--state` and refuses to move the offsets of a running group.
- **2026-12-23** · [post] **RAID, disk encryption and NFS**: a new lesson on the Linux System Administrator path. Build a
  mirror with `mdadm`, replace a dead disk while the files stay online, encrypt a disk with LUKS and unlock it at
  boot with a key file, share a directory over NFS and find the one space in `/etc/exports` that opens it to the
  world. In the boss, a NAS lost its encrypted volume at a reboot. Rebuilds take time, read-only shares refuse
  writes, root on a client is `nobody` on the server, and `/etc/fstab` checks follow the whole chain a boot does. The LFCS
  exam simulator has a 19th task, an NFS share, and six other tasks weigh one point less.
- **2026-12-23** · [post] **Redis, simulated**: a new lesson, *Caching with Redis*, on the DevOps and Database
  Reliability paths. Give cached pages a lifetime, find out why a full cache throws away the shop's feature flags, keep
  shopping carts over a reboot, and in the boss fight stop a cache that has eaten the server's memory twice. It runs on
  a new simulated Redis 7 server: `redis-cli`, expiry, memory limits and eviction policies, snapshots and the
  append-only file, replicas, and a kernel that kills Redis when memory runs out. `sudo apt install redis-server` gives
  you one on any lab server.
- **2026-12-23** · [post] **New project: The slow database**: one bad day on a PostgreSQL primary and its standby, in
  five stages. Catch the query that keeps the server busy and prove it with its plan, build the index while orders keep
  coming in, untangle a migration stuck in the lock queue, find out why the standby says "streaming" but shows last
  night's data, and write the postmortem. On the Database Reliability and SRE paths.
- **2026-12-23** · **PostgreSQL's log says more**: with `log_statement = ddl` (or `mod`, `all`) the simulated server logs
  the statements it runs, and a standby logs when its replay is paused.
- **2026-12-23** · [post] **Git on the Junior path**: the Junior / Career changer path now teaches Git in Month 1, right
  after the shell (basics, branching, remotes), and its Start here explains how a pushed branch becomes a pull request
  your team reviews. 25 lessons now.
- **2026-12-23** · [post] **A path for juniors and career changers**: "Junior / Career changer" walks your first 90 days.
  It starts with a new lesson, *Your first job on an ops team*: how a change gets from a ticket to production, writing
  tickets and asking questions people can answer, on-call etiquette, working near production and blameless postmortems,
  in five short quizzes. Then come the lessons every path shares, in a gentler order: one Linux server first, then
  containers, Kubernetes and AWS, then monitoring, security and incidents. On the map, Base Camp is its island. The new
  lesson is also the first step on every other infrastructure path.
- **2026-12-23** · [post] **Terraform exam simulator**: a two-hour sitting of 12 hands-on Terraform tasks against
  the simulated AWS account, each in its own working directory: production values in a tfvars file, a configuration
  that fails CI, a broken S3 backend and a state migration, a stale lock left by a crashed pipeline, buckets moved into
  modules without being recreated, importing what someone made by hand, drift from the console, a forced replacement,
  a staging workspace, one bucket per team with `for_each`, lifecycle guardrails and data sources. On the DevOps, Cloud
  and Platform paths. The simulated Terraform also learned workspaces, `moved` and `import` blocks, `-refresh-only` and
  `-target`.
- **2026-12-23** · [post] **Cloud operations exam simulator**: the Cloud Engineer path gets its own two-hour
  simulator, 12 AWS-style tasks in one shared account: least-privilege IAM, a console user with a read-only role, a
  private subnet's way out, security groups as tiers, a load balancer answering 504, Auto Scaling on CPU, a
  production-ready RDS database and a snapshot restore, an alarm that pages, a nightly Lambda schedule, the month's
  waste and a public bucket. Work in the terminal or in the AWS Console in the 🌐 Browser; scored at the end with every
  reference solution. *Exams → Simulators* on the Cloud path, and in its "Start here".

- **2026-12-23** · [post] **Let's Encrypt with certbot**: a new lesson after "HTTPS & TLS (nginx)" on the DevOps and
  Linux System Administrator paths. `certbot` now runs against a simulated Let's Encrypt that checks your server
  the way the real one does, from the internet: public DNS, port 80 through your firewall, the file in the webroot.
  Get a certificate with the webroot plugin (after a dry run), let `certbot --nginx` set up HTTPS and the redirect,
  find out why a renewed certificate still expired, and in the boss bring back a shop whose certificate expired on a
  Sunday. Renewals run from `certbot.timer`, failures land in the journal, and the rate limits are there if you
  debug against production. `openssl s_client` now shows the certificate a server sends for the name you ask for.

- **2026-12-22** · [post] **Alertmanager, for real, with its web UI** (the Alert Routing Console, simulated, in the
  🌐 Browser): routing trees, grouping, inhibition, silences and notifications to email and webhooks now behave like
  Alertmanager's, `amtool` checks configs and tests routes, and the web UI lists alerts by receiver, makes silences
  with a preview of what they will mute, and shows the running config. A new lesson on the DevOps and Site
  Reliability paths, *Alertmanager: routing, inhibition and silences*: a pager of its own for the database team, one
  node down without a dozen pages, a maintenance silence, a silence that muted every critical alert, and the boss
  "the night the DBAs slept".
- **2026-12-22** · [post] **Observability practice exam**, on the Site Reliability and DevOps paths: 45 minutes, five
  hands-on tasks (PromQL, LogQL, alerting and recording rules, burn-rate alerts, TraceQL, the OpenTelemetry
  Collector) and ten multiple-choice questions. Practice exams can now mix questions with tasks: the questions have
  no machine, and the report scores both by area.
- **2026-12-22** · [post] **A week on call**, the Site Reliability path's own project: five days carrying the pager
  on one platform. Monday, an alert that pages ten times a night for nothing gets a pending period; Tuesday, a slow
  product page is traced to one service in Tempo and fixed in Git; Wednesday, a bad release is rolled back with
  `git revert` through Argo CD; Thursday, the error budget burns and nothing pages, so you write the multi-window
  burn-rate alert in Grafana; Friday, the postmortem. Also fixed on the way: Grafana's replayed alert history and
  Prometheus instant queries for a past moment now see that moment (they saw "now"), alert emails carry the time they
  were sent, and a rollout that happens while you `sleep` shows in the graphs from when it happened.
- **2026-12-22** · [post] **A database console**: pgAdmin 4, simulated, in the 🌐 Browser. Install it on a server
  with `setup-web.sh`, sign in, register a PostgreSQL server, browse its tables and roles, run queries in the Query
  Tool and read `EXPLAIN` as a plan tree, create a read-only login through the Grant Wizard, and cancel or terminate
  sessions from the Dashboard. A new lesson on the Database Reliability path, *pgAdmin in the browser*, ends with the
  boss "the query that locks checkout": a colleague's Query Tool with auto-commit off held a lock through lunch.
  Also new: `ROLLBACK` in the simulated PostgreSQL now really undoes the transaction (and so does terminating a
  session), and a `pgadmin` sandbox preset.
- **2026-12-22** · [post] **A Database Reliability Engineer path**: an eighth island, Database Isle, for keeping
  databases up. It borrows the Linux server, PostgreSQL, Kafka, RDS, Kubernetes storage, observability and on-call
  lessons, and adds two of its own. *Replication and failover*: build a standby that streams, find the slot that is
  filling the primary's disk, promote the standby when the primary dies and point the app at it, then the boss: a
  replica that quietly stopped streaming after a password rotation and a re-IP. *Migrations without downtime*: a
  one-line migration that froze checkout behind a forgotten transaction, an index built without blocking writes,
  renaming a column across two deploys, a 100 000-row backfill in batches under `statement_timeout`, and the boss: a
  unique index that half-failed on Friday. The path has its own "Start here" and three practice interviews.
- **2026-12-22** · [post] **A deeper PostgreSQL**: the simulated database now joins tables, groups with `GROUP BY`
  and `HAVING`, and explains its plans with `EXPLAIN` (sequential, index and bitmap scans, hash joins, nested
  loops), so you can watch a query change plan after `CREATE INDEX CONCURRENTLY`. You can see who holds a lock in
  `pg_stat_activity` and `pg_locks`, watch a statement wait behind a migration, and end the blocker with
  `pg_terminate_backend`. Two servers can replicate: `pg_basebackup` makes a standby, `pg_stat_replication` shows
  its lag, a replication slot keeps WAL while it is down, and `pg_ctl promote` turns it into the new primary.
- **2026-12-22** · [post] **An MLOps project**: the ML Engineer roadmap has its first project, "Train, ship and watch a
  model": track two experiments in MLflow, promote the better one, serve it in a container, make Prometheus scrape
  the model server and page when its inputs drift after a price change, then retrain on the new data and promote
  again until the alert resolves. Prometheus in the simulator now really scrapes any target you add that the lab
  did not script, such as a model server or an exporter you started.
- **2026-12-22** · [post] **Hands-on machine learning**: six ML Engineer lessons that were reading and a quiz now
  have notebook missions in real Python: NumPy (broadcasting, masks, a linear model by hand), pandas (cleaning,
  joins, date features), statistics (mean vs median, an A/B test, why a "95 % accurate" fraud check is mostly wrong),
  scikit-learn models (baselines, overfitting trees, a random forest), evaluation (precision and recall, cross-
  validation, picking a threshold) and feature engineering (encoding, leak-free imputing, one pipeline for mixed
  columns). 18 new missions; these lessons now open after "Python and data, a first taste".
- **2026-12-22** · [post] **MLflow in the browser**: the ninth simulated console, Experiment Tracking (simulated
  MLflow), opens from the 🌐 Browser wherever a tracking server runs. Sort and filter an experiment's runs, open a
  run's parameters, metrics and artifacts, compare runs side by side, register a model and move its `@champion` alias,
  tag a version as approved. A new ML Engineer lesson is played there, ending with the boss "the champion nobody
  validated", and the Sandbox has an MLflow preset.
- **2026-12-22** · [post] **A Linux administrator exam simulator** (LFCS-style practice): two hours, 18 tasks on a
  workstation and four servers, from finding risky permissions and writing a backup script to sudo rules, a systemd
  timer, nginx, iptables, BIND, a partition mounted by UUID, LVM and swap, scored by domain at the end. It is on the
  Linux System Administrator path, and the DevOps and Cloud paths list it too. The terminal now runs **systemd
  timers** (`OnCalendar=`, `Persistent=`, `systemctl list-timers`, `systemd-analyze calendar`), oneshot services that
  run your script, `find -perm` and `passwd -S`.
- **2026-12-22** · [post] **Seven new practice interviews**, 21 in all, and every path now has at least three: write
  the postmortem timeline (with a decoy deploy and two time zones), a noisy neighbour on a shared cluster, the AWS
  bill that tripled, the server that is slow every day, green on my laptop but red on Jenkins, p99 doubled overnight
  (follow the trace), and lock down a namespace with Pod Security. The terminal also learned `git check-ignore`,
  `git status --ignored`, and `kubectl label --dry-run=server`, which warns which running pods a stricter Pod
  Security level would refuse.
- **2026-12-22** · [post] New lesson: **Debugging pods and nodes**, on the DevOps, SRE and Platform Engineer paths.
  `kubectl debug`, `kubectl cp`, `kubectl explain` and `kubectl diff` now work in the terminal. Read the config of a
  distroless pod that has no shell, look inside a pod that crashes too fast to exec into, fix a node that can't reach
  the team's registry, and check what an apply will change before you run it. Its boss is "the pod that won't talk".
  The CKA and CKAD exam simulators each have a new task that needs it.
- **2026-12-21** · [post] New lesson on the SRE path: **Distributed tracing with Tempo**. Find the span that makes
  checkout slow in Grafana's trace view, write a TraceQL query for failing fraud checks, fix an OpenTelemetry
  Collector that silently drops every trace, and jump from a log line to its trace. Its boss is "the slowdown nobody
  can see": checkout got slower after a release, but at 1 % sampling no trace shows why. The Sandbox's observability
  preset now has traces too (*Start with* → Observability, then 🌐 Browser → Grafana → Explore → Tempo).
- **2026-12-21** · [post] New lesson: **CI with Jenkins**, on the DevOps and Platform Engineer paths. Write a first
  Jenkinsfile and watch the multibranch project pick it up, unstick a build waiting for an agent that doesn't exist,
  move a token out of the Jenkinsfile into Jenkins credentials, deploy only from `main` and clean the workspace after
  every build. Its boss is "the pipeline that only fails on Jenkins": the developer swears it works on their machine,
  and four small differences between a laptop and a Jenkins agent say otherwise.
- **2026-12-20** · [post] Jenkins now has a **web console** in the 🌐 Browser, the eighth: the *Automation Server
  Console (simulated Jenkins)*. Sign in, start a build with parameters and watch it run, read each stage's result in
  the stage view and jump from a red cell to that stage's log, browse branches and pull requests of a multibranch
  project, take an agent offline, change its labels, and add or update credentials without ever seeing a secret
  again. Everything you do there is the same Jenkins the CLI and curl talk to. Try it in the Sandbox: *Start with* →
  Jenkins pipelines, then 🌐 Browser → Jenkins.
- **2026-12-20** · A **Jenkins** to practise with, in the Sandbox (*Start with* → Jenkins pipelines): a controller
  with an agent, a multibranch pipeline that builds every branch and pull request of the shop repository, and a
  parameterised deploy job. Run builds and read their consoles with the Jenkins CLI (`java -jar jenkins-cli.jar`) or
  the REST API, check a Jenkinsfile with the linter, and push a branch to watch Jenkins pick it up and report back on
  the pull request. Declarative pipelines run for real: agents chosen by label, stages with `when` and `post`,
  credentials masked in the log, parameters, parallel stages, Docker agents. A browser console and a lesson follow.
- **2026-12-20** · [post] A seventh career path: **DevSecOps Engineer**, a new island on the map (DevSecOps Isle).
  Scanning, secrets management, workload and runtime security and policy as code, on top of the shell, Git,
  containers and Kubernetes, with a new lesson of its own: **Security in CI**. Make the secret scan a check no pull
  request can skip, clean a leaked key out of a pull request's history, sign every release in the pipeline, and make
  the cluster refuse images nobody signed. Its boss is "breach week": an unsigned hotfix running in production, a
  signature policy that let it through, and a missing check. Lessons you finished on other paths count here too. On
  the map, eight lessons four paths now share (the first Kubernetes lessons, AWS fundamentals, observability and
  security) moved to Base Camp.
- **2026-12-20** · [post] New lesson: **Policy as code with Kyverno**, on the DevOps and Platform Engineer paths. Write
  a policy in Audit mode and read the policy reports to see who would fail, fix them and switch to Enforce, add
  default resource requests by mutation, give one namespace an exception without opening a hole, and a boss: a
  release whose rollout never starts although kubectl said nothing was wrong. The `kyverno` command line tool checks
  files in a pipeline before they reach the cluster.

- **2026-12-20** · [post] **14 practice interviews** in Interview Mode, two or three for each role: junior DevOps
  (website down, red build, disk full at 2 a.m.), Kubernetes (crash-looping release, pods stuck in Pending, a Service
  with no endpoints), SRE (errors after a deploy, the alert that never fired), platform (a team that can't deploy,
  drift in production), cloud (a private server without internet, a public S3 bucket) and DevSecOps (a cloud key
  pushed to GitHub, an unsigned image in production). Each one has a twist an interviewer would look for. The page
  groups them by role.
- **2026-12-20** · Installing a package in the terminal shows its download size as a whole number of kB (it could
  show a long decimal).
- **2026-12-20** · [post] **Practice interviews** in Interview Mode. An interviewer's opening line, a broken machine to
  fix (a website down after a config change; a Kubernetes release that crash-loops), then follow-up questions about
  what you did, and a debrief: your score, what a strong answer covers, and what was really wrong. Open to everyone,
  no lessons needed first.
- **2026-12-20** · [post] A sixth career path: **Linux System Administrator**, a new island on the map. The shell,
  services, users and scheduled jobs, disks and LVM, web servers and HTTPS, routing, firewalls and DNS, then Ansible,
  with a server-building project and an LFCS-style practice exam. Lessons you finished on other paths count here too.
  On the map, three lessons four paths now share (networking, performance, Bash scripting) moved to Base Camp.
- **2026-12-20** · [post] Two new practice exams: **Site reliability engineering** and **Platform engineering**, on
  the SRE and Platform Engineer paths. Six hands-on tasks in 45 minutes, drawn from that path's own lessons, with a
  score per area and the lesson to revisit.
- **2026-12-20** · Links to Opsipelago shared on LinkedIn and elsewhere show a fuller preview: every page's title says
  "learn DevOps and more", every description is a full sentence or two, and the author is named.
- **2026-12-20** · In Safari and Firefox, leaving a page while it is still loading no longer logs an error or flashes
  the "Opsipelago was updated" screen.
- **2026-12-19** · The first page downloads a little less: the lesson list it carries is packed more tightly (17 kB
  smaller before compression).
- **2026-12-18** · [post] The README shows the app at work: the first mission as a GIF, a command changing the
  cluster view, an Argo CD sync, the cloud console and a boss fight.
- **2026-12-18** · The footer, the home page and the About page now link the author's website.
- **2026-12-16** · The logo in the header now takes you to the home page from anywhere (it used to open the map), and
  the home page offers "Continue where you left off" once you have played.
- **2026-12-16** · "Report a mistake" and "Suggest a lesson" now open a pre-filled issue in the public GitHub
  repository; email is still offered.
- **2026-12-16** · [post] Renamed from DevQuest to Opsipelago. Progress saved in your browser moves to the new name
  by itself, nothing to do.

## Status (step by step, steps 1–105)

The step-by-step history of DevQuest, one entry per step. It was the "Status" section of the README until step 139,
when the README became the public front page; the text below is unchanged. The checkpoints (what exists, gaps,
must-haves, direction at the end of each body of work) are in [CHECKPOINT.md](CHECKPOINT.md); the pre-launch
program (steps 106–141) is in [prelaunch/PLAN.md](prelaunch/PLAN.md).

- **Step 1 done:** project scaffold, virtual filesystem, shell parser/executor and the core
  Linux commands, all unit-tested, wired to an xterm.js terminal page.
- **Step 2 done:** mission engine, declarative validators, lesson pane and 8 Linux missions
  (Linux Basics, Files & Permissions, Processes, Text Processing).
- **Step 3 done:** XP and levels, daily streak, 3 hearts per lesson, unlocking, skill tree
  and profile screens, progress saved in localStorage with JSON export/import.
- **Step 4 done:** simulated Docker engine — images, containers, ports, logs, exec (including
  interactive `exec -it` shells), volumes, bind mounts, networks with container DNS, inspect —
  plus a free-play Sandbox page.
- **Step 5 done:** `docker build` (Dockerfile interpreter) and `docker compose`, a `nano` editor,
  Docker validators, and 8 Docker missions + 3 boss fights (CrashLoop, port conflict, broken nginx config).
- **Step 6 done:** 16 badges, daily mission, spaced-review recall challenges, timed Interview Mode,
  CI and GitHub Pages deployment.
- **Step 7 done:** knowledge checks (quiz missions) and the **Theory & interviews** track, built from
  the knowledge vault: Foundations, Networking, Storage & Databases, System Design, SRE (22 checks).
- **Step 8 done:** the rest of Linux plus network tools. `sudo`, simulated **systemd** (unit files,
  `systemctl`, `journalctl`, restart loops, `daemon-reload`), a simulated **network** (DNS zone,
  `/etc/hosts`, remote hosts: `dig`, `nslookup`, `host`, `ping`, `traceroute`, `ss`, `netstat`, `ip`,
  `curl -v / -w`), **performance** tools (`top`, `free`, `uptime`, `vmstat`, `pgrep`, `lsof`,
  `ulimit`, `/proc`), real disk accounting (`df -i`, ENOSPC for full disks and exhausted inodes),
  and `sed` / `tee`. Three new Linux lessons (Services, Network troubleshooting, Performance &
  disks) with 7 missions, 3 knowledge checks and 4 boss fights: a crash-looping API,
  "it's always DNS", disk full at 2 AM, and inode exhaustion.
- **Step 9 done:** a **Git simulator** with real object ids (blobs, trees and commits hash exactly
  like Git), index, `.gitignore`, reflog, three-way merges with conflict markers, rebase,
  cherry-pick, revert, stash, tags and offline remotes (clone, fetch, pull, push with rejections,
  `--force-with-lease`, protected branches). Three lessons — Git fundamentals, Branching & merging,
  Remotes & teamwork — with 13 missions, 3 knowledge checks and 3 boss fights (lost work after a
  `reset --hard`, a release-day merge, a Friday hotfix with a rejected push).
- **Step 10 done:** a **Kubernetes cluster simulator** (3-node kind-style cluster, time-stepped
  controllers: Deployments/ReplicaSets with real rolling updates and rollbacks, DaemonSets, Jobs, a
  scheduler with requests and taints, kubelets with image pulls, CrashLoopBackOff back-off, OOMKilled,
  liveness/readiness/startup probes, ConfigMap/Secret env and volumes, Services with endpoints,
  cluster DNS, NodePorts and port-forward) and `kubectl` (get/describe/logs/exec/run/create/apply/
  delete/edit/expose/scale/set/rollout/label/top/port-forward/config, `-o yaml|json|name|jsonpath|
  custom-columns`, strict manifest validation). Three lessons — Pods & Deployments, Services &
  configuration, Probes & troubleshooting — with 13 missions, 3 knowledge checks and 3 boss fights.
- **Step 11 done:** Kubernetes part 2. **Storage:** a default `standard` StorageClass (local-path,
  WaitForFirstConsumer) that provisions PVs pinned to a node, data that outlives pods, `pvc-protection`,
  StatefulSets (ordered pods, per-pod claims, headless Services) and CronJobs. **Scheduling:**
  `taint`/`cordon`/`uncordon`/`drain` with kubectl's real refusals, tolerations, node and pod
  (anti-)affinity, an HPA driven by simulated load (`<unknown>` without requests, 5-minute scale-down
  stabilization). **Traffic:** ingress-nginx on port 80 (host/path routing, nginx 404/503/504 pages,
  `curl -H "Host: …"` or `/etc/hosts`) and enforced NetworkPolicies (blocked traffic times out, egress
  isolation breaks DNS). **RBAC:** Roles/ClusterRoles/bindings, `kubectl auth can-i`/`whoami`, `--as`
  impersonation and exact Forbidden errors. **Helm:** a Go-template engine with the Sprig functions
  charts use, `helm create/lint/template/install/upgrade/rollback/uninstall/list/history/get/status`,
  `--set`/`-f`/`--reuse-values`/`--wait`/`--atomic`, releases stored as Secrets, Helm's ownership
  checks, and an offline `bitnami` repo. Four lessons — Storage & stateful apps, Scheduling &
  autoscaling, Ingress & network policies, RBAC & Helm — with 12 missions, 4 knowledge checks and 4
  boss fights (a Pending database, Black Friday autoscaling, a dark storefront, a Forbidden pipeline).
- **Step 12 done:** CI/CD and GitOps. Pushing to a hosted remote starts **pipelines** that run on fresh,
  simulated runner machines: **GitHub Actions** (triggers with branch/path filters, `needs`/`if`,
  matrices, env/secrets/vars, step outputs, artifacts, caches, `workflow_dispatch`, invalid-workflow
  annotations, and the common marketplace actions) with `gh run list/view/watch/rerun`,
  `gh workflow run` and `gh secret`; **GitLab CI** (stages, needs, rules/only/except, manual jobs,
  artifacts, caches, protected/masked/file variables, runner tags) with `glab ci
  status/trace/trigger/retry/run/lint` and `glab variable`. A simulated `npm` (jest/eslint/vite output
  driven by each mission), `docker tag/login/push` to a registry the cluster pulls from (a tag CI never
  pushed fails with `ImagePullBackOff`). **Deployment strategies:** `kubectl patch`, `kubectl set
  selector`, Recreate/rolling knobs, blue/green, ingress-nginx canaries (weight, header, cookie).
  **Argo CD:** installed into the cluster with Application CRDs; a controller that polls Git, renders
  YAML or Helm charts, shows sync and health status, and auto-syncs with prune and self-heal; the
  `argocd app` CLI (create/set/sync/wait/diff/history/rollback/delete). Four lessons — GitHub Actions,
  pipeline design with GitLab CI, deployment strategies, GitOps with Argo CD — with 12 missions, 4
  knowledge checks and 4 boss fights (a silent pipeline, release day, a canary gone wrong, a drifted
  GitOps app).
- **Step 13 done:** Cloud and infrastructure as code. **Servers:** other simulated Linux machines on the
  network, reachable with `ssh` (keys, `-i` with real permission checks, known_hosts) and curl, with
  `apt`/`apt-get` installing packages from an Ubuntu catalog (nginx, apache2, redis, postgresql...)
  whose services start under systemd. **Ansible:** `ansible`, `ansible-playbook`, `ansible-inventory`
  with INI/YAML inventories, host patterns, `ansible.cfg`, group_vars/host_vars, a Jinja2 subset,
  the core modules (apt, copy, template, file, lineinfile, service, user, command, shell, debug,
  assert, set_fact, stat), loops, `when`, `register`, handlers, roles, blocks, tags, `--check --diff`
  and the real PLAY/TASK/RECAP output. **Mock AWS** behind one API: the `aws` CLI (credentials,
  profiles, regions, IAM allow-lists, `--query` JMESPath, json/text/table) for STS, IAM, S3 (website
  endpoints, public-access block, bucket policies, versioning) and EC2 (VPCs, subnets, internet
  gateways, route tables, security groups, key pairs, EBS, EIPs, instances that boot real simulated
  machines from user data and are reachable only when routes and security groups allow it).
  **Terraform:** an HCL2 parser and evaluator (~60 functions, unknown values), `init` (lock file,
  local modules, backends), `fmt`, `validate`, `plan` in the real diff format with drift detection,
  `apply`/`destroy` in dependency order, variables/tfvars/validation, outputs, count/for_each,
  dynamic blocks, lifecycle, data sources, `state list/show/mv/rm`, `import`, `taint`, local and S3
  backends with locks and `force-unlock`; providers aws, random, local, null. Four lessons — AWS
  fundamentals, Terraform basics, Terraform patterns & state, Ansible — with 16 missions, 4
  knowledge checks and 4 boss fights (an unreachable API, production drift, a stuck state, a
  failing deploy).

- **Step 14 done:** Observability, security and incident response. **Metrics** are models computed on
  demand (counters integrate rates, histograms follow a latency distribution) and can depend on the
  live system, so a rollback or a config fix shows up in the graphs. A **PromQL** engine (selectors,
  range vectors, rate/increase/*_over_time, histogram_quantile, aggregations, vector matching), Prometheus
  as a service with alerting and recording rules (`for:`, templated annotations, reload), its HTTP API,
  `promtool` (check rules/config, query instant/range), Alertmanager with `amtool` (alerts, silences),
  and Loki with a LogQL subset via `logcli`. **Security:** simulated X.509 with `openssl`
  (genrsa/req/x509 signing with SANs/verify/s_client/checkend), a trust store, HTTPS services and
  certificate verification in curl; `trivy` image/fs/config scanning against an offline CVE and
  misconfiguration database; `gitleaks` over the full git history; `ufw` firewalls enforced on the
  network; `sshd -t/-T` with sshd applying its config on reload; AWS access-key rotation. Three lessons —
  Metrics, logs and alerts; DevSecOps essentials; Incident response — with 11 missions, 3 knowledge
  checks and 4 boss fights (a latency regression, an audit of privileged pods, payments down after a
  DNS clean-up, a canary burning the error budget), plus 3 new badges and the [tutorial](TUTORIAL.md).

- **Shell, part 1 (second roadmap, step 1):** command substitution (`$(...)`, backticks, nested), arithmetic
  expansion (`$(( ))` with C-like operators, variables, assignment and bash's error messages),
  here-documents (`<<`, `<<-`, quoted delimiters), here-strings (`<<<`), multi-line input and the `> `
  continuation prompt in the terminal.

- **Shell, part 2 (second roadmap, step 2):** `if`/`elif`/`else`, `case`, `for` (lists, globs, `{1..5}`,
  C-style), `while`/`until` with `break`/`continue`, `[[ ]]` (patterns, `=~`, file and number tests),
  `(( ))`, functions (`local`, `return`, `"$@"`, `shift`), `read` (also `while read` over files and
  pipes), `${var%...}`-style parameter expansion, brace expansion, groups and subshells, and scripts:
  `bash file`, `./file` with a shebang, `bash -c`, `source`, `set -e/-u/-x/-o pipefail`, `trap ... EXIT`,
  `eval`, `type`, `command -v`, `which`.

- **Text tools (second roadmap, step 3):** `awk` (an interpreter for the common language: patterns, ranges,
  `BEGIN`/`END`, fields and `NF`/`NR`/`FS`/`OFS`, associative arrays, `if`/`for`/`while`, `printf`,
  string functions, `-F`, `-v`, `-f`), `xargs` (`-n`, `-I`, `-L`, `-d`, `-0`, `-t`), `cut`, `tr`, `seq`,
  `basename` and `dirname`. Lesson solutions that wrote multi-line files with `printf` now use
  here-documents.

- **Roadmaps (second roadmap, step 4):** a layer above tracks — *DevOps Engineer* and *ML Engineer*
  (curriculum laid out, lessons to come) — with a selector in the header, content in
  `src/content/<roadmap>/`, and XP, streak, hearts and badges kept per roadmap. Saves moved to format
  version 3; older saves and export files load as the DevOps profile.

- **Fast first load (second roadmap, step 5, part 1):** the app shell (skill tree, profile, progress) is a
  202 kB chunk (64 kB gzipped) instead of 2.4 MB. It reads a light lesson index generated at build time
  (`scripts/lesson-index.ts`); the terminal, the simulators and each lesson's YAML load when a lesson, the
  Sandbox or Interview Mode is opened. CI fails if the first-load chunk passes 300 kB
  (`npm run check:bundle`).

- **Simulator packs (second roadmap, step 5, part 2):** the simulators are split into a core (shell, Linux,
  systemd, networking, servers) and five packs loaded on demand — `git`, `docker`, `kube` (kubectl, Helm,
  Argo CD, CI), `cloud` (AWS, Terraform, Ansible) and `ops` (Prometheus, Loki, security tools). A lesson
  loads only the packs its missions need (a Linux lesson downloads about half of what it did; theory
  quizzes and Linux need no pack at all), the Sandbox loads all of them, and typing a command of a pack
  that is not loaded (`kubectl` in a Linux lesson) loads it first. Every mission is tested with only its
  lesson's packs.

- **Mobile (second roadmap, step 6):** a row of extra keys under the terminal on touch devices and small
  screens (Tab, a one-shot Ctrl, Esc, arrows, `|`, `~`, `/`, `-`) that keeps the on-screen keyboard open,
  and a tabbed lesson screen below 1000 px (Lessons / Task / Terminal, one pane at a time; the reward
  brings you back to the task).

- **Views (second roadmap, step 7):** a read-only panel above the terminal, shown when the machine has
  something to draw: a **PromQL chart** (query box with suggestions, 15m/1h/6h, crosshair, legend, table)
  and **topology diagrams** for Docker (ports → containers → networks and volumes), Kubernetes (per
  namespace: ingresses → services → pods ← workloads, with health marks) and AWS (per VPC: internet →
  gateway → subnets → instances, plus buckets). They are recomputed from the simulated state after every
  command, in lessons, Interview Mode and the Sandbox.

- **Recommendations (second roadmap, step 8):** every finished attempt records its hints, failed checks
  and lost hearts per mission (locally, in the save). The skill tree shows a **Practise again** card with
  the missions that gave the most trouble, the Profile lists the weakest branches, recall challenges for
  those missions come first, and a shaky recall repeats its interval instead of lengthening it. Clean
  recalls take a mission off the list.

- **Practice exams (second roadmap, step 9):** an **Exams** page with four timed, scored exams modelled on
  LFCS, CKA/CKAD, Terraform Associate and AWS: tasks are drawn from the missions of the exam's domains
  (spread over them, different every sitting), each on its own machine that keeps your work while you
  move between tasks; no hints or feedback; partial credit per requirement; a report with per-task and
  per-domain scores and links to the lessons of the weak domains. Best scores are saved; XP is paid for
  improving them.

- **Capstone projects (second roadmap, step 10):** a **Projects** page with multi-stage scenarios on one
  machine that keeps its state. The first one, *Ship the shop*, has six stages: build the image → publish
  it from CI → Terraform a bucket → deploy with Argo CD → add an alert → roll back a bad release until
  the alert resolves. The machine is saved in IndexedDB after every command (snapshots keep shared
  references such as mounted volumes), so a project survives a reload; each stage pays XP once.
  Projects are YAML in `src/content/<roadmap>/capstones/`, and their reference solutions are tested
  stage by stage, including save and restore.

- **Linux, deeper (second roadmap, step 11):** account management (`useradd`, `usermod -aG`, `userdel`,
  `groupadd`, `gpasswd`, `getent`, `su`), **sudoers** (`/etc/sudoers.d`, group rules, run-as, NOPASSWD,
  exact commands, `sudo -l`, `visudo -c` — a broken file breaks sudo, as in real life), **cron** (crontab,
  `/etc/cron.d`, a daemon that catches up on due jobs as simulated time passes, minimal job PATH,
  syslog lines), `date` and **logrotate**. Pipelines now run each command in a subshell, like bash.
  Three new lessons — Bash scripting, Users groups & sudo, Scheduled jobs & log rotation — with 9
  missions, 3 knowledge checks and 3 boss fights (a health check that always says OK, nobody can sudo,
  the report that stopped arriving).

- **Networking servers (second roadmap, step 11, part 2):** on managed servers, **nginx** as a reverse
  proxy and load balancer (upstreams with weights, backups and failover, 502/504, Host routing,
  redirects, `nginx -t` and a reload that refuses broken files), **iptables** (INPUT chain, policies,
  DROP that times out vs REJECT that refuses, `-I/-D/-L --line-numbers`, save/restore) enforced on
  every connection, and a **BIND DNS server** (zone files, `named-checkconf`, `named-checkzone`,
  `rndc reload`, `dig @server` with authoritative answers, UDP/53 through firewalls). Three new lessons —
  Reverse proxies & load balancing, Firewalls with iptables, Running a DNS server — with 9 missions, 3
  knowledge checks and 3 boss fights (502 Bad Gateway, the site and metrics down after "hardening",
  nobody can find anything).

- **Real Python in the browser (second roadmap, step 12):** **Pyodide** (CPython compiled to
  WebAssembly) with numpy, pandas, scikit-learn and matplotlib, **self-hosted** from `public/pyodide/`
  (no CDN, no runtime network calls) and loaded only when a notebook mission opens. A new mission kind,
  **notebook**: Jupyter-like cells (`In [n]`, Shift+Enter, the last expression's value, pandas tables,
  matplotlib figures, trimmed tracebacks) checked by `pyCheck` expressions evaluated in the learner's
  namespace. The **ML Engineer** roadmap has a sample lesson (*Python for data*) until the owner's notes
  arrive. `npm run fetch:python` extracts the 19 needed packages (56 MB) from the Pyodide release
  tarball at build time; CI caches it and runs every notebook solution in Node (`REQUIRE_PYODIDE=1`).

- **MLOps simulators (second roadmap, step 14):** a new `ml` pack. `python3 train.py` runs typical
  scikit-learn training scripts: it reads what the script does (CSV, `params.yaml`, estimator, outputs,
  MLflow calls) and really fits a small classifier to the data, so hyperparameters move the score and
  bad data fails like Python (`ValueError: Input X contains NaN`). **MLflow**: a local `./mlruns` file
  store or a team tracking server, runs/params/metrics/artifacts, the model registry with aliases and its
  REST API, the `mlflow` CLI, `mlflow models build-docker` and a container that serves
  `POST /invocations`. **DVC**: init, add, remotes, push/pull/fetch/checkout, status, `stage add`,
  `repro` with `dvc.lock`, metrics/params diff, dag. Two sample lessons (MLflow and the registry, DVC)
  with 6 missions, 2 knowledge checks and 2 boss fights (the bad model is live, the new data broke
  training), as placeholders until the owner's notes.

- **Model monitoring (second roadmap, step 14, part 3):** model servers export Prometheus-style
  `/metrics` from the traffic they really scored (requests, predictions per class, each feature's
  serving mean next to its training mean, a drift z-score); `python3 drift.py ref.csv cur.csv` runs a
  real two-sample KS test per feature, writes a JSON report and exits 1 on drift. A sample lesson
  *Monitoring models and data drift* (find the drifting feature, a drift report, a nightly cron check,
  and a boss: retrain on recent data, promote, redeploy, prove the drift is gone). The Docker builder's
  cache now covers the contents of copied directories.

- **Secrets management with Vault (second roadmap, step 16, part 1):** a new `platform` pack with a
  HashiCorp **Vault** simulator: one HTTP API used by both the `vault` CLI and `curl -H "X-Vault-Token"`.
  KV v1/v2 (versions, delete/undelete/destroy, metadata, `-field`, `-format=json`), ACL policies (globs,
  `+` segments, most-specific rule, deny), tokens with TTLs that expire in simulated time, AppRole and
  userpass logins, `vault login` and `~/.vault-token`, secrets/auth engines, and Shamir init/unseal/seal
  with `vault status` exit codes. A new lesson *Secrets management with HashiCorp Vault* (3 missions, a
  knowledge check, and a boss: a sealed Vault plus a policy written for the CLI path instead of the
  KV v2 API path).

- **PostgreSQL operations (second roadmap, step 16, part 2):** `apt install postgresql` now gives a
  real-feeling cluster: a SQL subset (DDL, DML, aggregates, roles, GRANT/REVOKE, CONNECT, the PG15+
  `public` schema rule) with psql's table output and PostgreSQL's error texts; `psql` (`-c`, `-f`,
  here-documents, `-tA`, `-v ON_ERROR_STOP=1`, `\l \dt \du \d \c \conninfo`, PG* variables, URIs,
  `~/.pgpass` with its 0600 rule); peer/scram authentication through `pg_hba.conf` (reload) and
  `listen_addresses` (restart only), with libpq's connection errors; `pg_dump` plain and `-Fc` (with
  `-t`), `pg_restore` (`-l`, `-c`, `-C`), `createdb`/`dropdb`/`createuser`, `pg_lsclusters`. Packages can
  now create system accounts (`postgres`). A new lesson *Running PostgreSQL* (3 missions, a knowledge
  check, and a boss: restore one dropped table from last night's dump without losing today's rows).

- **Event streaming with Kafka (second roadmap, step 16, part 3):** a KRaft Kafka cluster whose brokers
  are systemd services on machines (`/opt/kafka`, `server.properties`, `meta.properties`):
  `kafka-topics.sh` (create/list/describe/alter/delete, under-replicated and unavailable partitions),
  `kafka-console-producer.sh` (keys hashed with Kafka's murmur2, `acks=all` and `min.insync.replicas`),
  `kafka-console-consumer.sh` (groups, offsets, print properties), `kafka-consumer-groups.sh` (lag,
  reset with dry-run/execute) and `kafka-configs.sh` (retention applied to the logs). Leaders and ISRs
  follow which brokers are running; a broker whose node.id doesn't match its data refuses to start. A new
  lesson *Event streaming with Apache Kafka* (3 missions, a knowledge check, and a boss: payments rejected
  with NotEnoughReplicas).

- **Cloud costs / FinOps (second roadmap, step 16, part 4):** the mock AWS account now bills: real
  us-east-1 on-demand prices for instances, EBS, public IPv4 and S3, hourly from when each resource
  started, with a ledger that keeps the usage of stopped or deleted resources. `aws ce
  get-cost-and-usage` (by service, usage type or tag; filters; daily/monthly) and `get-cost-forecast`,
  `aws budgets` (create/describe/delete with actual and forecasted spend), `aws
  resourcegroupstaggingapi get-resources`, and rightsizing with `aws ec2 modify-instance-attribute`
  (stopped instances only). Missions can start with backdated instances, volumes and Elastic IPs. A new
  lesson *Cloud costs (FinOps)* (4 missions, a knowledge check, and a boss: a forgotten load-test
  environment tripled the bill).

- **HTTPS with nginx (step 16, last part):** nginx serves TLS per server block: `listen 443 ssl`,
  `ssl_certificate` / `ssl_certificate_key` (also inherited from `http`), loaded at start and reload with
  nginx's errors (missing certificate, unreadable file, `key values mismatch`), certificate chosen by
  SNI, `400 The plain HTTP request was sent to HTTPS port`; curl verifies it like any TLS service.
  `curl -L` now follows redirects (up to 50; `-I`/`-i` show each hop). `httpResponds` can check
  response headers. A new lesson *HTTPS with nginx* (3 missions, a knowledge check, and a boss).

- **Internal developer platform with Crossplane (step 16, part 8):** Crossplane on the simulated
  cluster, provisioning into the mock AWS account. Providers and Functions (pulled, installed, healthy;
  dependencies; unknown packages fail to unpack), ProviderConfig + credentials Secret, managed
  resources `Bucket` and `BucketVersioning` (references and selectors, tags, drift repair, deletion
  policies, upjet-style errors), XRDs that define a composite and a namespaced claim kind with schema
  validation (enum, required, defaults, strict fields), Compositions (function-patch-and-transform
  pipelines or `mode: Resources`; From/ToCompositeFieldPath, CombineFromComposite, PatchSets, string /
  map / convert transforms), claim → XR → composed resources, cascading deletes, and
  `crossplane beta trace`. The kube core gained extension points (`kube/extensions.ts`: extra kinds
  with printers and validation, kinds from objects, extra controllers); `kubectl apply` keeps fields
  controllers added; `aws s3api get-bucket-tagging`. New check `crossplaneReady`, `crossplane` initial
  state. A new lesson *An internal developer platform with Crossplane* (3 missions, a knowledge check,
  and a boss), placeholder theory until the owner's notes.

- **Service mesh (step 16, part 7):** an Istio-style mesh on the simulated cluster. `istioctl install -y
  --set profile=demo|default|minimal`, `version`, `proxy-status`, and `analyze` (IST0101 bad host/subset,
  IST0102 namespace not injected, IST0103 pod missing its proxy, IST0173 subset selects no pods; exit
  79 on errors). Namespaces labelled `istio-injection=enabled` get an `istio-proxy` sidecar in new pods.
  The client's sidecar routes by VirtualService (header/URI matches in order, weights, subsets from
  DestinationRules, default and custom retries, abort/delay faults, timeouts) with Envoy's answers
  (`no healthy upstream`, `fault filter abort`, `upstream request timeout`); the validation webhook
  rejects weights that don't add up to 100. PeerAuthentication STRICT resets plaintext clients. New
  checks `meshSplit` and `meshSidecars`, `istio` initial state, `kubectl rollout restart` with several
  resources. A new lesson *Service mesh with Istio* (4 missions, a knowledge check, and a boss), placeholder
  theory until the owner's notes.

- **Chaos engineering (step 16, part 6):** PodDisruptionBudgets (`kubectl create pdb`, `get`/`describe`
  with live status) and `kubectl drain` going through the eviction API: evictions a budget forbids are
  retried every 5s with kubectl's error until `--timeout` (`--disable-eviction` bypasses it). Chaos Mesh
  (`chaosMesh: true`) with `PodChaos` experiments: `pod-kill` and `pod-failure`, modes
  one/all/fixed/fixed-percent, `duration`, recovery on time-up or delete, status records and events. A
  failed pod refuses connections, so readiness probes take it out of the Service — or, without one, a
  share of requests fail. New check `kubeAvailability`. A new lesson *Chaos engineering* (3 missions, a
  knowledge check, and a GameDay boss), placeholder theory until the owner's notes.

- **Golden images with Packer (second roadmap, step 16, part 5):** `packer init | validate | fmt | build`
  for HCL2 templates (variables, `-var`/`-var-file`/`PKR_VAR_*`, locals with `timestamp()`,
  `regex_replace()`, `formatdate()`, `source "amazon-ebs"` with `source_ami_filter`, `shell` and `file`
  provisioners, the `manifest` post-processor). A build launches a temporary instance in the mock AWS
  account, provisions it over "SSH" (as the SSH user: `sudo` and `apt-get update` matter), snapshots it
  into an AMI and terminates it, with Packer's log; duplicate AMI names fail. Instances launched from a
  custom AMI boot from its snapshot with its services running; `describe-images --owners self` and
  `deregister-image`. A new lesson *Golden images with Packer* (3 missions, a knowledge check, and a boss:
  the release pipeline fails on a fixed AMI name and the rollback image must survive).

- **Content pipeline (second roadmap, step 15):** `npm run draft:lesson -- note.md --roadmap devops
  --branch <id> --id <lesson-id> [--prereq <id>]` drafts a lesson from vault notes with Claude **at
  authoring time only** (needs `ANTHROPIC_API_KEY` or `ant auth login`; the app itself never calls an
  API). The draft is checked like a published lesson — schema, unique ids, and every reference solution
  played in the simulator (`src/content/verify.ts`) — and the problems go back to Claude for up to
  three rounds. The result lands in `drafts/<id>.yaml` for review before it moves into `src/content/`.

- **Fidelity pass (second roadmap, step 17):** the gaps found while building step 16. nginx is
  `Type=forking` with `ExecStartPre=nginx -t` like Ubuntu's unit, and `systemctl start/restart` of a
  forking/notify/oneshot unit waits for the job: a failed start prints `Job for nginx.service failed…`
  and exits 1. curl to a name that resolves to this machine where nothing listens is `(7) Failed to
  connect`. PostgreSQL's `listen_addresses` decides which sockets exist (`ss`, `lsof`, other machines,
  port checks); new `pg_isready` and `nc -z[v]`. Crossplane providers poll for drift once a minute
  (spec changes and errors are handled at once), and background controllers catch up after `sleep` in
  the middle of a command line. Istio injects run-to-completion pods too, which then stay `NotReady`
  (1/2) as with real classic sidecars. Chaos Mesh: PodChaos `container-kill` (`containerNames`),
  **NetworkChaos** `delay` (curl timings and `-m` timeouts, probe timeouts), `loss` and `partition`
  (with `target` and `direction`), and **StressChaos** `cpu`/`memory` stressors (`kubectl top`, and so
  the HPA, capped by the container's limits).

- **Shell and backups (second roadmap, step 18):** bash **arrays** — `a=(x "y z")`, `a+=()`, `a[i]=v`,
  `${a[i]}`, `"${a[@]}"` (one word per element), `${#a[@]}`, `${!a[@]}`, slices and per-element
  operators, `a[i]` in arithmetic, `unset 'a[1]'`, `declare -a/-A/-p`, `local` arrays, associative
  arrays with quoted keys, `read -a`, `mapfile`/`readarray`; `x+=more`; `${!ref}` indirection.
  **`getopts`** (bundles, `-ofile`, silent mode, bash's errors with `$0`, `OPTIND` reset per script).
  **Process substitution** `<(cmd)` (a file in /dev/fd, so `while read …; done < <(cmd)` keeps its
  variables). **Background jobs**: `cmd &` runs at once in a subshell but off the clock, so
  `sleep 5 & sleep 3 & wait` takes 5 seconds; `[1] PID`, `$!`, `jobs [-l|-p]`, `wait [pid|%n|-n]` with
  the job's status, `fg`, and bash's `[1]+  Done` notices. The app reminds you to **export your
  progress** every 10 missions, offers an import on a fresh browser, and warns when the browser can't
  keep data; the header's tabs scroll sideways on phones.

- **Capstone: Stand up a server (second roadmap, step 19):** a second project, for the Linux track. A
  fresh VM `web1` becomes the server for the docs site in six stages on one network: a `deploy`
  account with exactly one sudo right; SSH hardening and a ufw firewall without locking yourself out;
  nginx with its own server block (files piped through ssh — there is no `scp`); HTTPS with a key born
  on web1 and a certificate signed by the internal CA on the workstation, plus a 301 redirect; a
  backup script run nightly by root's cron; and a 2 AM incident where a key rotation broke nginx
  (`Job for nginx.service failed`, `nginx -t` says `key values mismatch`). Fix: HTTPS to a managed
  server is verified against the client's trust store, not the server's.

- **Capstone: Run a Kubernetes platform (second roadmap, step 20):** a third project, for the
  Kubernetes track, on one cluster: a `payments` namespace with the built-in `edit` role bound for one
  developer; the team's Deployment made production-ready (readiness probe, requests and limits); an
  Ingress plus a default-deny NetworkPolicy that only lets ingress-nginx in; an HPA (3–10) and a
  PodDisruptionBudget under launch load; a StatefulSet whose `volumeClaimTemplates` keep the ledger's
  data across a deleted pod; and a stuck 1.5 release (readiness failing on a pending migration) rolled
  back with `kubectl rollout undo` while customers keep being served. The offline catalog gained
  `busybox:1.37`.

- **Certificates with cert-manager (second roadmap, step 21):** TLS at the ingress controller —
  `spec.tls` with `kubernetes.io/tls` Secrets picked by SNI, the controller's fake certificate as the
  fallback, the 308 redirect, `kubectl create secret tls` (key pair checked), `create ingress
  --rule=…,tls=secret`, curl `--resolve`. **cert-manager**: Issuers and ClusterIssuers (selfSigned, CA,
  ACME), Certificates → CertificateRequests → Orders → Challenges with kubectl printers and webhook
  validation, the ingress-shim annotation, renewal (default at two thirds of the lifetime, or
  `renewBefore`), re-issue on a deleted Secret or changed names, and `cmctl status | renew | check api`.
  A simulated **Let's Encrypt** (production trusted through ISRG Root X1, staging not) validates HTTP-01
  through a real solver pod, Service and Ingress, with cert-manager's self-check messages for missing
  DNS, a wrong address, a 504 from a NetworkPolicy or a wrong body; wildcards need DNS-01. Also new:
  `kubectl wait --for=condition|delete|jsonpath`, `base64`, escaped dots in kubectl JSONPath. A new lesson
  *Certificates with cert-manager* (3 missions, a knowledge check, and a boss: a launch-day certificate
  held back by a missing DNS record and a default-deny policy), placeholder theory until the owner's notes.

- **Gateway API (second roadmap, step 22):** the successor of Ingress, with Envoy Gateway as the
  implementation (`gatewayApi` initial state, GatewayClass `eg`). Gateways get an address
  (172.18.255.200 and up), an Envoy proxy Deployment and a LoadBalancer Service, and report
  `Accepted`/`Programmed` plus per-listener `attachedRoutes` and certificate problems. HTTPRoutes match
  hostnames, paths (Exact, PathPrefix, RegularExpression), methods, headers and query parameters, split
  traffic by weight, and use RequestRedirect, URLRewrite and ResponseHeaderModifier filters; their status
  says `NotAllowedByListeners`, `NoMatchingListenerHostname`, `BackendNotFound` or `RefNotPermitted`.
  Cross-namespace routes need the listener's `allowedRoutes`, backends and certificates in other
  namespaces need a ReferenceGrant; Envoy answers 404 / 500 / 503 like the real one, and NetworkPolicies
  apply to the proxy. New check `gatewayHttp` (status, body, headers, traffic share). A new lesson
  *Gateway API* (3 missions, a knowledge check, and a boss: a half-finished Ingress-to-Gateway migration
  blocked by three missing permissions), placeholder theory until the owner's notes.

- **More exams (second roadmap, step 23):** two new practice exams — *Kubernetes application
  developer* (CKAD-style: workloads, configuration, probes, Services, Ingress and network policies,
  deployment strategies, Gateway API) and *Kubernetes security specialist* (CKS-style: network
  policies, RBAC, cert-manager, mTLS, Vault, image and secret scanning) — next to the CKA-style
  administrator exam. Every exam keeps the last 20 attempts: a trend line with the pass mark on its card
  and the change since the previous attempt in the report.

- **Everyday commands (second roadmap, step 24):** a sweep of the commands people type without
  thinking. `sed` rewritten as a real GNU sed engine (pattern and hold space, `a`/`i`/`c`/`r`/`w`, `N`/`D`/`P`,
  labels and branches, ranges like `0,/re/` and `first~step`, `-n -i -E -s`). Symbolic links in the
  filesystem (`ln -s`, `readlink`, `realpath`, `ls -l` arrows, `test -L`, `find -type l`; nginx's
  `sites-enabled/default` is now a link), plus `stat`, `diff` (normal and `-u`), `tar`, `gzip`/`gunzip`/`zcat`
  and `file`. Then `md5sum`/`sha1sum`/`sha256sum` (real digests, `-c`), a `jq` with a real filter language
  (paths, `select`, `map`, `|=`, `del`, `@csv`, `--arg`, `-r -c -s -n -e`), `alias`/`unalias`, `nohup`,
  `uname`, `lscpu`, `lsblk`, `mount`, `dpkg -l/-s`, `paste`, `bc`, `less`/`more`/`man`, `ssh-keygen` and `scp`
  to and from managed machines.

- **CKA exam simulator (second roadmap, step 25):** a sitting modelled on the real exam rather than on
  the lessons. One workstation with **three kubeadm clusters** in the kubeconfig (`kubectl config
  use-context`, `--context`, `-n` before the subcommand) whose **nodes are machines** you can ssh to: the
  kubelet is a systemd service (stop or break it and the node goes NotReady, its pods are evicted after
  their 300 s toleration), the control plane runs as **static pods** (edit a manifest and the kubelet
  replaces the pod; a broken scheduler stops scheduling, a broken controller-manager stops the controllers,
  a broken API server makes kubectl refuse), and the control-plane node has **etcdctl** (TLS client
  certificates required; snapshot save, status and restore that really rolls the cluster back), **crictl**
  and **kubeadm** (join command, certificate expiry). 17 new tasks, 120 minutes, weighted scoring with
  partial credit (checks that already hold at the start only count once the task is done), a notes pad,
  flags, the sitting saved in IndexedDB so a reload continues it, and a report with every task's
  reference solution and explanation.

- **CKAD and CKS simulators, kubeadm upgrade (second roadmap, step 26):** three exam simulators now.
  The CKA one gains the classic **cluster upgrade** (versioned packages from a simulated pkgs.k8s.io,
  `apt-mark hold`, `kubeadm upgrade plan/apply/node`, kubelets that report their new version once
  restarted). **CKAD** (17 tasks, clusters `dev` and `prod`): sidecars and real **init containers** with a
  shared `emptyDir`, Jobs, CronJobs, configuration, probes, rolling updates, a canary, Helm, network
  policies, Ingress, Pod Security, ServiceAccounts, resources, `docker build`/`docker save`, a deprecated
  API. **CKS** (14 tasks, clusters `cks1` and `cks2`) on new security features: **Pod Security
  Admission** (baseline/restricted with the real messages), **API server audit logs** (policy rules, JSON
  events; files must be mounted into the static pod), **encryption at rest** (`etcdctl get` shows
  `k8s:enc:aescbc:v1:`, `kubectl replace` re-encrypts), **AppArmor** profiles on nodes, runAsNonRoot checks,
  `trivy` remote scans, Dockerfile hardening, CIS fixes on the kubelet and API server, and audit-log
  forensics with `jq`.

- **Two Kubernetes lessons (second roadmap, step 27):** *Workload security* (branch `k8s-security`, after
  RBAC & Helm): Pod Security levels, a Deployment the restricted level accepts, runAsNonRoot, an AppArmor
  profile on a node, Secrets encrypted at rest, a knowledge check and a boss (a security review: audit
  logs, a restricted namespace, a key moved into a Secret). *Cluster maintenance* (branch
  `cluster-maintenance`, after troubleshooting) on a kubeadm cluster whose nodes you ssh to: drain a
  node, a NotReady node, a static pod, etcd backup, etcd restore, a control-plane upgrade, a knowledge
  check and a boss (a broken scheduler and kubelet, then a backup). Their theory is written for DevOps
  Quest, not taken from the vault notes.

- **Linux networking (second roadmap, step 28):** routed networks in the simulator — every host has
  links, addresses and a routing table, packets follow the longest matching route hop by hop, routers
  need `net.ipv4.ip_forward=1` and replies need a way back. `ip addr/link/route` can now change things
  (with iproute2's errors), `sysctl` reads and writes `/proc/sys` (`-w`, `-p`, `--system`), and
  `netplan apply/get` makes `/etc/netplan/*.yaml` the running configuration. A new lesson *Addresses,
  Routes & Forwarding* (after Network Troubleshooting): bring up an interface, a static route, turn a
  server into a router, make a route survive a reboot, a knowledge check, and the boss "the branch office".

- **Kustomize (second roadmap, step 29):** `kubectl kustomize`, `kubectl apply -k`, `kubectl delete -k`
  and a standalone `kustomize` (`build`, `create`, `edit set image|namespace|nameprefix|replicas`, `edit add
  resource`). Bases and overlays, namespace, namePrefix/nameSuffix, labels and commonLabels (selectors
  too), commonAnnotations, images, replicas, strategic-merge and JSON 6902 patches (also the legacy
  fields), ConfigMap/Secret generators with content-hash names and merge/replace, and references renamed
  across the build. A new lesson *Kustomize* (after RBAC & Helm): a base, a production overlay, a config
  change that rolls out, a patch for one environment, a knowledge check, and the boss "two environments,
  one base".

- **Disks, LVM & swap (second roadmap, step 30):** a new `storage` pack with disks, GPT/MBR partition
  tables, filesystems that keep their own files (mounting swaps them into the tree, `umount` brings the
  old directory back), LVM with 4 MiB extents and swap. `parted`, `fdisk -l` and `fdisk` with answers on
  stdin, `wipefs`, `mkfs.ext4/xfs`, `blkid`, `mount`/`umount`/`findmnt` with `/etc/fstab`, `mount -a` and
  `findmnt --verify`, `pvcreate`/`vgcreate`/`vgextend`/`lvcreate`/`lvextend -r` and the reports,
  `resize2fs`, `e2fsck`, `xfs_growfs`, `mkswap`/`swapon`, `fallocate`; `lsblk`, `df` and `free` follow
  along. A new lesson *Disks, LVM & Swap* (after Performance & Disks): a new disk, surviving the reboot,
  a volume group over two disks, growing a full volume, a swap file, a knowledge check, and the boss "the
  server that would not boot".

- **Runtime & supply-chain security (second roadmap, step 31):** RuntimeClass with gVisor (`runsc` handler
  on the nodes' containerd, `dmesg` in a sandboxed pod), ValidatingAdmissionPolicy with a CEL engine
  (bindings with Deny/Warn/Audit, namespace selectors, variables, messages; also for pods that
  controllers create), Falco on cluster nodes (rules files with lists/macros/overrides, alerts in the
  journal and `file_output`, container ids that lead to pods via `crictl`), and the supply chain:
  `syft` SBOMs (CycloneDX, SPDX), `trivy sbom`, `cosign` key pairs, signatures and attestations by digest.
  A new lesson *Runtime & supply-chain security* (after Workload security): a pod in gVisor, guardrails
  for prod, finding a pod with Falco, Falco in your own format, signing a release, a knowledge check and
  the boss "lock down the shop".

- **Quotas & limits (second roadmap, step 32):** LimitRange (default requests/limits as a mutating admission
  step with the limit-ranger annotation; min/max/ratio per Container, Pod and PVC) and ResourceQuota (object
  counts, `count/<resource>.<group>`, CPU/memory requests and limits, storage; "must specify" and
  "exceeded quota" in Kubernetes' wording; FailedCreate on ReplicaSets; `kubectl create quota`, get and
  describe). A new lesson *Quotas & limits* (after Scheduling & Autoscaling): sensible defaults, a budget
  for the namespace, a rollout stuck on a full quota, a small sandbox, a knowledge check and the boss "the
  analytics namespace".

- **Walkthrough (second roadmap, step 33):** "🧭 Stuck? Show walkthrough" appears on guided missions after the
  last hint and on free missions and bosses after two failed checks or twice the par. It shows the reference
  solution step by step with the explanation; the mission still counts (base XP, no bonuses), is marked
  assisted, and weighs as a struggle in the recommendations. The docs (`docs/`) were updated for a fresh
  start in a new chat.

- **Start here (step 34):** a `#/start` page per roadmap (header tab, and a banner on the skill tree for new
  players): how a lesson works, **learning paths** per goal (first DevOps job, LFCS, CKA, CKAD, CKS, cloud and
  IaC) that show your progress on each step and open the next one, and what to read before each track (the
  ideas first, your notes' chapters, free official docs). Written in `src/content/<roadmap>/guide/start.yaml`,
  loaded on demand; `guide.test.ts` checks every path refers to real lessons, projects and exams in an order
  that unlocks.

- **Learn sections, Linux track (step 35):** every Linux lesson (17) gets "📖 Learn the topic" next to its
  theory: the idea from scratch, a worked example whose output is the simulator's (replayed by
  `learn.test.ts`; `npm run learn:output -- --write <lesson>` fills it in), a cheat-sheet and common mistakes.
  Fidelity fixes found on the way: `set -x` traces assignments, `[[ ]]` and `(( ))` and quotes words like
  bash; `mkfs -q` is quiet; `top -b` has no "single snapshot" note.

- **Learn sections, containers and Git (step 36):** the 5 container lessons and 3 Git lessons get theirs
  (containers vs images, Dockerfile layers and caching, volumes vs bind mounts and DNS on user networks,
  Compose projects, exit codes; snapshots and the staging area, merge/rebase/conflicts, remotes and
  rejected pushes). Fidelity fixes: `git push -q` is silent; a Python app's `b"...\n"` reply keeps its
  escapes; `docker history` says it is not simulated.

- **Learn sections, Kubernetes part 1 (step 37):** workloads, Services and configuration, troubleshooting,
  storage, scheduling, quotas, Ingress/NetworkPolicies and RBAC/Helm (8 lessons): the declarative model
  and the Deployment → ReplicaSet → Pod chain, endpoints and ports, reading pod status and events, PVCs and
  StatefulSets, filters/taints/requests, LimitRange + ResourceQuota at admission, ingress classes and
  default-deny, Roles vs bindings and Helm revisions. Fidelity fixes: `kubectl run --rm` prints
  `pod "x" deleted` (v1.31 wording); FailedScheduling lists the preemption reasons in the scheduler's order.

- **Learn sections, Kubernetes part 2 (step 38):** Kustomize, workload security, runtime & supply chain,
  cluster maintenance, service mesh, cert-manager and Gateway API — the whole Kubernetes track now has
  them. Fidelity fix: `kubectl exec` runs as the container's effective user (`runAsUser`, else the image's
  user such as bitnami's 1001), so `id` prints `uid=1001 gid=0(root)` and `whoami` cannot find a name.

- **Learn sections, delivery and cloud (step 39):** GitHub Actions, GitLab pipeline design, deployment
  strategies, Argo CD, AWS, Terraform basics and patterns, Ansible, FinOps, Packer and Crossplane (11
  lessons). Fidelity fixes: the Deployment controller keeps copying `kubernetes.io/change-cause` onto the
  newest ReplicaSet (annotating after `set image` labels the new revision); a Terraform `set(string)`
  variable is a set for `for_each` even when its default is written as a list.

- **Learn sections, operations (step 40):** observability, security, incident response, Vault, Kafka and
  chaos engineering. **Every hands-on DevOps lesson (57) now has a Learn section**; `learn.test.ts` requires
  it and replays all 57 examples.

- **Walkthrough everywhere (step 41):** notebook missions (the reference cells, base XP only, `assisted` like
  terminal missions) and capstone stages (after two failed checks or every hint; the stage pays half its
  XP; failed checks and the walkthrough are kept in the saved project) get "Stuck? Show walkthrough". One
  rule for all three in `src/game/walkthrough.ts`; the panel is `src/ui/lesson/Walkthrough.tsx`.

- **ML Engineer theory (step 43):** ten lessons with knowledge checks for the empty ML branches — NumPy,
  pandas, statistics, ML concepts, scikit-learn models, evaluation & tuning, feature engineering, neural
  networks, model serving and LLM application basics — written from general knowledge (marked in
  `sources:` to be replaced by the owner's notes), plus "Start here" reading for the new tracks.

- **Handover (step 42):** `docs/AFTER_MERGE.md` (to-do list for merging `claude/zen-keller-7xq3yy`),
  `docs/ROADMAP.md` (state after step 42, open gaps, recommended next job: the ML Engineer roadmap from
  the owner's notes, else a cloud capstone) and `docs/NEXT_SESSION_PROMPT.md` (steps from 43).

- **Further reading (step 44):** the app no longer refers to the author's private notes. Every lesson
  has a `reading:` list (free official documentation, required by `content.test.ts`) shown as
  "📚 Further reading" under the theory; `sources:` stays as authoring metadata and is never shown. Quiz
  prompts, placeholder banners and the "Start here" reading no longer say "your notes".

- **Launch pages (step 45):** "⚑ Report a problem" under every mission (and in a new footer and the About
  page) opens a pre-filled GitHub issue with the lesson, mission, the learner's last ten commands and the
  failing checks (`src/game/report.ts`; nothing is sent by the app). An **About** page (`#/about`, text in
  `src/content/about.md`): simulation, AI-assisted authoring, unofficial exams and trademarks, privacy,
  license. MIT license for code, CC BY-NC-SA 4.0 for content. The app name lives in `src/brand.ts`
  (also fills the page title). Netlify is the only host (`netlify.toml`); the GitHub Pages workflow is gone.

- **ML guide and checkpoint (step 46):** the ML "Start here" page has three paths through all 14 ML
  lessons (first model, MLOps, LLM apps); `docs/ROADMAP.md`, `docs/AFTER_MERGE.md` (handover for this
  branch) and `docs/CHECKPOINT.md` (Checkpoint 2: launch-ready) are updated.

- **Skills library + shared progress (step 47):** lessons form one library; a roadmap branch can list
  lessons from any folder by id (`lessons:` in `src/game/roadmaps.ts`), so a new role reuses lessons instead
  of copying them (`src/game/library.ts`, checked by `roadmapProblems` for every roadmap). Progress is one
  profile shared by every roadmap — save format v4 (`{ active, shared }`); v3's per-roadmap profiles are
  merged on load and on import (`src/game/merge.ts`: XP adds up, the better or later record wins). The daily
  mission follows the active role (one bonus a day); Reset clears everything; Import replaces.

- **SRE roadmap (step 48):** a third roadmap, *Site Reliability Engineer*, mostly borrowed from the
  DevOps library (24 lessons: Linux operations, Kubernetes up to scheduling and quotas, observability,
  security, incident response, chaos — progress shared) plus its own lesson in `src/content/sre/`:
  **SLOs and error budgets in Prometheus** (SLI query, fixing recording rules, a multi-window fast-burn
  alert, the 30-day error budget left, a knowledge check and a boss fight about which alerts should page),
  with a Learn section and an SRE "Start here" path. Metric models now keep 31 days of history (long
  ranges are sampled coarsely); the catalog check works per roadmap in course order, borrowed lessons included.

- **On call (step 49):** the SRE roadmap's second lesson, *On call — from page to postmortem*
  (`src/content/sre/02-oncall.yaml`): split a paging error ratio by path, find the deploy that lines up
  with it (`rollout history`, logs), roll back and watch the alert clear, fill in a blameless postmortem
  (checked for impact numbers, root cause and action items), a knowledge check, and a 3 a.m. boss where a
  failed hotfix means `rollout undo --to-revision=1`. Checkpoint 3 and the handover docs close this body of
  work (steps 44–49).

- **Capstones and exams in the library (step 50):** a roadmap lists capstones, practice exams and exam
  simulators from other folders by id (`capstones`, `exams`, `examSims` in `src/game/roadmaps.ts`), checked by
  `roadmapExtrasProblems`. A borrowed exam draws its tasks and names its domains from its home roadmap. The SRE
  roadmap now has the Linux-server and Kubernetes-platform capstones, the LFCS and CKA practice exams and the
  CKA simulator, on its "Start here" path too.

- **Platform Engineer roadmap (step 51):** a fourth roadmap built entirely from the library so far — 31
  borrowed lessons (Linux and containers, the Kubernetes track up to RBAC, Kustomize, quotas and workload
  security, CI/CD and Argo CD, AWS and Terraform, observability, security, Vault, Crossplane), the
  Kubernetes-platform and ship-the-shop capstones, the CKA and Terraform practice exams and the CKA simulator,
  with a "Start here" path through all of it. Two branches (*Multi-Tenancy*, *Golden Paths & Guardrails*) wait
  for its own lessons. The skill tree's "New here?" box no longer names the DevOps paths in every roadmap.

- **Multi-tenancy (step 52):** the Platform roadmap's first lesson of its own, *Multi-tenancy — onboard a
  team onto a shared cluster* (`src/content/platform/01-tenancy.yaml`): a labelled namespace with Pod Security,
  a ResourceQuota with LimitRange defaults, the team's **group** bound to `edit` (checked with `kubeCanI`, which
  now takes `groups`), a default-deny plus allow NetworkPolicy across namespaces, a knowledge check, and a
  noisy-neighbour boss (quota + scale the other team down until payments schedules).

- **Golden paths and guardrails (step 53):** the Platform roadmap's second lesson
  (`src/content/platform/02-golden-paths.yaml`): ship a team's service as a small Kustomize overlay on the
  platform's golden-path base, ValidatingAdmissionPolicies that require a `team` label and the company registry
  in every namespace with a `team` label, a new guardrail rolled out with `Warn` first, a knowledge check, and a
  boss where an `initContainers` check without `has()` blocks every deploy.

- **Checkpoint 4 (step 54):** handover for steps 50–54 — `docs/CHECKPOINT.md` (Platform live),
  `docs/ROADMAP.md`, `docs/AFTER_MERGE.md` and `docs/NEXT_SESSION_PROMPT.md` (steps from 55).

- **Launch polish, part 1 (step 55):** a scripted playtest in a real browser: every page of all four
  roadmaps (desktop and phone) and every lesson with its Learn and Further reading panels open — no errors and
  nothing overflowing — plus a first-timer's flow (Start here → first mission → failed check → hint → solve →
  next mission). Fixes from it: the DevOps, SRE and Platform paths now open in the terminal (their opening
  theory quizzes come after the four Linux lessons), and the lesson sidebar scrolls to the current mission.
  `npm run check:links` checks every Further reading and guide link (authoring time, needs internet).

- **Renamed to DevQuest (step 56):** the app is now *DevQuest* (like the repository): `APP_NAME` in
  `src/brand.ts` (title, header, About page), the docs, licenses and simulated texts. Internal ids stay
  (`devops-quest` storage key, file marker and IndexedDB name), so existing progress and export files load
  unchanged; new export files are named `devquest-progress-<date>.json`.

- **Visitor counter (step 57):** anonymous usage counting with GoatCounter (`src/counter.ts`, URL in
  `src/brand.ts`): page views by route (lesson ids, no mission numbers) and two events, `first-mission` and
  `mission-completed`. No cookies, no personal data; production builds only; off with Do Not Track / Global
  Privacy Control and with the opt-out on the About page. The About page's privacy section says exactly this.

- **Reports by email, author page (step 58):** while the repository is private (`REPO_PUBLIC = false` in
  `src/brand.ts`), "Report a problem" opens a pre-filled email to `REPORT_EMAIL` (plain-text body, under 1800
  characters) and the About page hides its source/license links; set `REPO_PUBLIC` to `true` to go back to GitHub
  issues. An "About the author" page (`#/author`, text in `src/content/author.md`, name and LinkedIn in
  `AUTHOR`) appears in the footer and on the About page once `AUTHOR.name` is filled in.

- **IAM in depth (step 59):** the mock AWS account now evaluates IAM policies like AWS (`src/sim/aws/iam.ts`):
  explicit deny beats allow beats implicit deny; Action/NotAction, Resource ARNs (S3 calls pass bucket and object
  ARNs), StringEquals/Like conditions (`aws:RequestedRegion`, `aws:username`). New commands (`iamcli.ts`): customer
  managed policies (create/get/list/delete, versions), user and role attachments and inline policies, roles with
  trust policies, `sts assume-role` (temporary ASIA credentials with session token and expiry, `AWS_SESSION_TOKEN`),
  role profiles in `~/.aws/config` (`role_arn` + `source_profile`), `iam simulate-principal-policy`,
  `create-user`/`delete-user`. Errors match IAM (AccessDenied/UnauthorizedOperation with "explicit deny",
  MalformedPolicyDocument, DeleteConflict, NoSuchEntity, ExpiredToken). Missions: the `awsCan` check and starting
  state `aws.policies`, `userPolicies`, `userInline`, `roles`. Users' old `allow` patterns behave as before.

- **VPCs in depth (step 60):** NAT gateways (`create/describe/delete-nat-gateway`, pending for a minute, billed
  $0.045/h plus the Elastic IP; routes with `--nat-gateway-id`, blackhole when deleted), `ec2 delete-route` and
  `replace-route`. Network paths (`src/sim/aws/vpc.ts`): an instance reaches the internet through its public IP +
  internet gateway or through a NAT gateway that itself sits in a public subnet, and only if a security group allows
  the egress; instances reach each other by private IP when the target's security group allows the source (CIDR or
  source group). apt on an instance with no way out times out like the real mirror (`Err: ... connection timed
  out`, `E: Unable to fetch some archives`), also in user-data. `ssh -J user@bastion user@private-ip` jumps through a
  bastion. Terraform-launched instances boot after the apply (cloud-init starts after Terraform has created their
  routes). Missions: the `awsReach` check (instance ↔ internet ↔ instance). The AWS boss "the API nobody can reach"
  now builds its broken network after the instance booted (same ids, same solution).

- **Cloud Engineer roadmap (step 61):** a fifth roadmap from the library — 20 borrowed lessons (Linux and
  networking, Docker basics, AWS fundamentals, FinOps, Terraform basics and patterns, Packer, Ansible, theory), the
  build-a-server capstone, the AWS, Terraform and LFCS practice exams, and a "Start here" path through all of it.
  Two branches (*IAM & Least Privilege*, *VPC Design*) wait for its own lessons (steps 62–63).

- **IAM least privilege (step 62):** the Cloud roadmap's first own lesson (`src/content/cloud/01-iam.yaml`):
  a managed policy scoped to one bucket for a CI user (S3 object vs bucket ARNs), a role instead of access keys
  (trust policy, `sts assume-role`, upload as `assumed-role/...`), an explicit Deny guardrail over
  AdministratorAccess, a role profile in `~/.aws/config`, a knowledge check, and the boss "the app that could do
  anything" (cut an admin role down to three actions without the running app losing access — a guard catches
  detaching before attaching). Learn section with `simulate-principal-policy`. The library-wide catalog check now
  only requires prerequisites to exist (each roadmap's course order is still checked), roadmap badges count
  wherever their lessons are part of the active course, and the lesson header shows the branch title.

- **VPC design (step 63):** the Cloud roadmap's second lesson (`src/content/cloud/02-vpc.yaml`): public and private
  subnets by route table (the main table must stay private), one door in (SSH to a private server only from the
  bastion's security group, `ssh -J`), a NAT gateway so a private server can install packages while staying
  unreachable, security groups as tiers (the database accepts 5432 only from the `web` group), a knowledge check,
  and the boss "the server that can't patch" (a NAT gateway in the private subnet plus egress hardened to 443 only:
  move the NAT, delete the useless one, allow port 80, install `fail2ban`). Simulator: `aws ec2 wait
  nat-gateway-available` (the clock jumps in 15 s polls; NotFound/deleted fail like the real waiter) and a
  `natGateway` kind for the `awsResource` check.

- **Landing-zone capstone (step 64):** the Cloud roadmap's own project (`src/content/cloud/capstones/landing-zone.yaml`),
  five stages on one mock AWS account, all in Terraform: remote state (versioned S3 bucket, `s3` backend, default
  tags), the network (VPC, two public and two private subnets across AZs, internet gateway, NAT gateway with an
  Elastic IP, route tables), IAM roles instead of keys (`deployer` with a scoped customer managed policy, `auditor`
  with ReadOnlyAccess, assumed with `sts`), guardrails (a monthly AWS Budget with an 80% alert, the run rate, no
  pending changes) and drift (someone pointed the private route table at the internet gateway: find it with
  `terraform plan`, fix it with `apply`). Simulator: new Terraform resources `aws_nat_gateway` (waits until
  available), `aws_iam_role`, `aws_iam_policy`, `aws_iam_role_policy_attachment`, `aws_budgets_budget`
  (`src/sim/terraform/awsextra.ts`), `nat_gateway_id` in `aws_route` and route blocks, shared provider helpers in
  `kit.ts`; `terraform init` records the backend's settings in `.terraform/terraform.tfstate` as Terraform does.

- **Cloud handover (step 65):** Checkpoint 6 in `docs/CHECKPOINT.md` (Cloud Engineer: what exists, gaps, must-haves,
  direction), `docs/ROADMAP.md` (state after step 65, AWS gaps, recommended next: launch, then Cloud part 2 — load
  balancer, RDS, Lambda, CloudWatch), `docs/AFTER_MERGE.md` (steps 44–65, Cloud items to try and check, stale
  decisions closed) and `docs/NEXT_SESSION_PROMPT.md` (steps from 66).
- **Author page and quieter deploys (step 66):** the "About the author" page is live (`AUTHOR` in `src/brand.ts`,
  text in `src/content/author.md`). Netlify skips the build when only docs, notes, tests or CI files changed
  (`ignore` in `netlify.toml`), and CI skips documentation-only pushes and pull requests (`paths-ignore`).
- **CI no longer fails with every test green (step 67):** `Timeout calling "onTaskUpdate"` came from
  `content.test.ts` running ~60 s of synchronous tests without letting its worker read Vitest's replies;
  `src/testSetup.ts` yields one event-loop turn after each test.
- **Load balancers and Auto Scaling (step 68):** `aws elbv2` (application load balancers that provision for 2 min,
  target groups with real health checks through security groups and the instances' own web servers, listeners,
  path/host rules, fixed responses, draining, an internal scheme, `wait`; 502/503/504 from `awselb/2.0`; billed
  hourly), `aws ec2 *-launch-template*`, and `aws autoscaling` (AZ-balanced groups, EC2 and ELB health replacement,
  target tracking on a modelled CPU demand, instance refresh with min healthy % and warm-up, scaling activities).
  Terraform has the same resources (`aws_lb*`, `aws_launch_template`, `aws_autoscaling_*`). Checks: `awsLbHttp` and the
  `awsResource` kinds `loadBalancer`, `targetGroup`, `target`, `listener`, `launchTemplate`, `autoScalingGroup`.
  The AWS view has a Load balancing diagram.
- **Lesson: Load balancing and Auto Scaling (step 69):** the Cloud roadmap's `cl-elb` lesson (after VPC design): an ALB
  in front of two servers, debugging unhealthy targets (`Target.Timeout`, then `[404]`), path rules and a fixed 403,
  an Auto Scaling group with ELB health checks, target tracking on CPU, an instance refresh to v2, a quiz, and the
  "flapping fleet" boss (a wrong health-check path churns a one-server group). Missions seed CPU load with
  `initialState.aws.demand`. The Auto Scaling controller now replays a long `sleep` in 15-second steps, so
  replacements and scaling happen at the times they would have.
- **Amazon RDS for PostgreSQL (step 70):** each DB instance is a hidden managed machine running the PostgreSQL
  simulator, so `psql` to its endpoint (`<id>.c8xk2p4hq9vz.<region>.rds.amazonaws.com`) is a real connection: security
  groups by CIDR or source group, public only with an internet gateway, split-horizon DNS inside the VPC, port 5432 only.
  `aws rds` covers DB subnet groups (two AZs), `create/describe/modify/reboot/stop/start/delete-db-instance` (status
  timeline: creating → backing-up → available in 5 minutes; changes now with `--apply-immediately` or pending; Multi-AZ
  standby and `--force-failover`; deletion protection; final snapshot or `--skip-final-snapshot`), manual and automated
  snapshots that keep the data, `restore-db-instance-from-db-snapshot`, and `aws rds wait`. The master user can create
  databases and roles but is not a superuser (`rdsadmin` is). Billed by class (×2 Multi-AZ, nothing while stopped) and
  storage. Terraform: `aws_db_subnet_group`, `aws_db_instance` (waits for available; destroy needs
  `skip_final_snapshot`). Checks: `awsResource` kinds `dbInstance`, `dbSubnetGroup`, `dbSnapshot`, plus the existing
  `pgQuery`/`pgConnect` with the endpoint as host. The AWS view has a Databases section.
- **Lesson: Managed databases with RDS (step 71):** the Cloud roadmap's `cl-rds` lesson (after load balancing): a
  private PostgreSQL instance reached from the app tier through a source-group rule, debugging an app that can't
  connect (`Connection timed out`, then `database "shop" does not exist`), restoring a snapshot after a bad
  migration, making a database production-ready (Multi-AZ, 7-day backups, deletion protection, applied now), a
  forced failover, a quiz, and the "database on the internet" boss. `pgConnect`'s `from` may name an EC2
  instance by its Name tag; apt knows `postgresql-client`.
- **CloudWatch, SNS, Lambda and EventBridge (step 72):** CloudWatch metrics sampled every simulated minute
  (`AWS/EC2` CPU from the instances' load, `AWS/ApplicationELB`, `AWS/RDS`, plus custom `put-metric-data`),
  `get-metric-statistics`/`get-metric-data`, and metric alarms (statistic, period, "M out of N" datapoints, the four
  `treat-missing-data` modes, CloudWatch's state reasons and history, `set-alarm-state`, alarm/OK/insufficient actions).
  SNS topics with email subscriptions (pending until confirmed with the token mailed to `/var/mail/<user>`, alarm
  notifications in AWS's email format) and Lambda subscriptions. CloudWatch Logs: groups, retention, streams,
  `put/get/filter-log-events`, `aws logs tail`. Lambda runs real Python handlers through a small Python interpreter
  (`src/sim/aws/py/`: functions, classes, exceptions with tracebacks, comprehensions, f-strings, `json`/`os`/`time`/
  `logging`/`datetime`, and `boto3` clients that call the mock account under the function's role): Pending → Active,
  the role must trust `lambda.amazonaws.com`, logs need `logs:*` (`AWSLambdaBasicExecutionRole`), resource policies via
  `add-permission` for SNS and EventBridge, `invoke` with AWS CLI v2's `--cli-binary-format` rule, `--log-type Tail`,
  `FunctionError`, timeouts, and Invocations/Errors/Duration metrics. EventBridge scheduled rules (`rate(...)`,
  `cron(...)`) fire Lambda and SNS targets as time passes. New `zip`/`unzip` commands; `date -d` understands relative
  times ("-1 hour", "10 minutes ago"). Terraform: `aws_sns_topic`, `aws_sns_topic_subscription`,
  `aws_cloudwatch_metric_alarm`, `aws_cloudwatch_log_group`, `aws_lambda_function`, `aws_lambda_permission`,
  `aws_cloudwatch_event_rule`, `aws_cloudwatch_event_target` and the `archive_file` data source (hashicorp/archive).
  Checks: `awsResource` kinds `alarm`, `snsTopic`, `snsSubscription`, `lambdaFunction`, `logGroup`, `eventRule`. The AWS
  view has a Monitoring section. Known gap: Lambda globals are not kept between warm invocations.
- **Lesson: Alarms and automation with CloudWatch and Lambda (step 73):** the Cloud roadmap's `cl-monitoring`
  lesson (after IAM): a CPU alarm that emails a confirmed SNS subscriber, the page nobody got (an alarm publishing
  to a deleted topic and an unconfirmed subscriber; `set-alarm-state` to prove the fix), a Lambda function that
  stops the dev servers under a least-privilege role, an EventBridge weekday schedule (with `add-permission`),
  debugging a function by its logs (missing environment variable, then a timeout), a quiz, and the "weekend
  bill" boss (disabled rule, missing permission, role without `ec2:StopInstances`, plus an `Errors` alarm).
  `aws cloudwatch wait alarm-exists` now polls with the `describe-alarms` filters (`--state-value`);
  `aws s3 cp s3://bucket/key -` streams to stdout; `awsCan` treats a principal that doesn't exist as allowed nothing.
- **Capstone: Ship a three-tier app on AWS (step 74):** the Cloud roadmap's second capstone, all in Terraform on
  a network that is already applied: security groups as tiers and a private Multi-AZ PostgreSQL database; an ALB
  in front of an Auto Scaling group in the private subnets whose user data installs packages through the NAT
  gateway and checks the database with `psql` (`/db.txt` says `db ok` through the load balancer); an SNS topic
  with a confirmed email subscriber and alarms on `UnHealthyHostCount` and RDS CPU; a Lambda function that takes
  nightly snapshots on an EventBridge schedule (zipped by `archive_file`); and a game day where a hand-changed
  health check path fires the alarm and `terraform plan` finds the drift. Fixed: `aws_lb_listener` kept a
  `tags_all` diff under `default_tags`.
- **Checkpoint 7 and handover (step 75):** the Cloud "Start here" intro and reading list cover the five Cloud
  lessons and both projects (load balancing, Auto Scaling, RDS, CloudWatch and Lambda guides added); Checkpoint 7
  in `docs/CHECKPOINT.md`; `docs/ROADMAP.md`, `docs/AFTER_MERGE.md` (merge `claude/adoring-cray-kwebc6`) and
  `docs/NEXT_SESSION_PROMPT.md` (steps from 76) updated; tutorial tables list the new AWS services.
- **Catalog of capabilities (step 76):** `docs/CATALOG.md` lists everything the app contains and simulates —
  roadmaps with every lesson and its missions, projects, practice exams and exam simulators, all 233 commands
  with what they do (core and per pack), AWS CLI services, Terraform resources and data sources per provider,
  Kubernetes kinds, apt packages, the visual views, and the check types and `initialState` fields per pack. It is
  generated from the code (`npm run catalog`, `scripts/lib/catalog.ts`) and `src/catalog.test.ts` fails when it
  is stale. The README's out-of-date command list is replaced by a pointer, the README gains a table of the docs
  and what each is for, and ROADMAP §1 shrinks to a short summary that links to the catalog and the checkpoint.
- **In-app browser and the Prometheus web UI (step 77):** a 🌐 Browser view next to the terminal (address bar,
  history, bookmarks of running web apps) loads pages through the simulated HTTP stack, so DNS, firewalls and
  stopped services break pages the way they do in a real browser (Chrome-style error pages). Web apps answer it
  with page models that lazy-loaded renderers draw; the first is Prometheus 3: query table and graph, Alerts
  (pending/firing), Target health (scrape errors), Rule health, Configuration and Runtime & build information
  (failed reloads). curl still gets the HTML and the API. The catalog lists the web interfaces.
- **Grafana web UI (step 78):** `apt-get install grafana` (Grafana 11.3, not started on install) and
  `grafana-server` with `grafana.ini` (port, first-start admin password, anonymous access), data source and
  dashboard provisioning (read-only in the UI; two defaults stop the start; dashboard files re-read live),
  login with sessions, the REST API (also for curl with `-u`), and a web UI in the 🌐 Browser: Home, Dashboards,
  dashboard view (time picker, query/custom variables, time series/stat/gauge/bar gauge/table/logs/text
  panels, grid layout that stacks on phones), panel editor with live preview, save with version conflicts,
  settings (variables, JSON model), data sources with Save & test, Explore (PromQL and LogQL). Grafana queries
  Prometheus (new `/api/v1/query_range`, label values) and Loki (new query/query_range/labels API) over the
  simulated network, so a wrong URL or a stopped service shows Go's error on the panel.
- **Grafana lesson (step 79):** *Dashboards with Grafana* (DevOps, operations track, after Observability; also in
  the SRE roadmap's Observability branch and both "Start here" paths). Played in the Grafana web UI: install and
  change the admin password, connect Prometheus with Save & test, build a RED dashboard (request rate per service
  in req/s, 5xx percentage stat), turn a hard-coded service into a `$service` variable, a free mission where the
  dashboard is blank (a compose-only data source URL and a panel pointing at a deleted data source), a quiz and a
  boss locked out of Grafana (`grafana cli admin reset-admin-password`, a provisioned data source on the wrong
  port). New checks `grafanaPassword`, `grafanaDatasource` (runs Save & test) and `grafanaDashboard` (panel types,
  units, variables used in every query, panel data compared with a reference PromQL query, every panel healthy);
  `initialState.grafana` seeds the package, files, users, data sources and dashboards.
  `grafana cli admin reset-admin-password`; curl gains `-u` and `-b`.
- **AWS Console (step 80):** a web console for the mock AWS account in the 🌐 Browser (`console.aws.amazon.com`,
  bookmark ☁️ AWS Console in every mission with AWS). Sign in as an IAM user (account ID, user name, password; the
  lab user's password is shown on the sign-in page until changed; "reset required" leads to Change password),
  sessions that expire, regions, Services menu with recently visited, switch role (display name and color) and
  back. Every action is the same API call the CLI makes (`invoke` in `aws/cli.ts`), so IAM denies a read-only user
  in the console exactly as in the terminal and everything is billed. EC2: dashboard, instances (start/stop/reboot/
  terminate, connect instructions), the launch wizard (AMI, type, new key pair downloaded to `~/Downloads`,
  network, a `launch-wizard-N` security group, user data), security groups with an inbound/outbound rule editor,
  key pairs, volumes, Elastic IPs, load balancers and target health. S3: create bucket (Block Public Access,
  versioning), folders, upload from the workstation, download, delete, empty, properties (versioning, tags, static
  website hosting), permissions (Block Public Access, bucket policy). IAM: users with console access and access
  keys (secret shown once, .csv download), permissions, roles with trust policies, policies with a JSON editor.
  VPC: VPCs, subnets, route tables, internet and NAT gateways. CloudWatch alarms with a metric graph and history;
  Billing: month-to-date by service, forecast, 6-month trend, budgets. New IAM login-profile commands
  (`create/get/update/delete-login-profile`, `change-password`), `s3api get-bucket-location`,
  `put/delete-bucket-website`, `list-objects --delimiter`; `initialState.aws.console`.
- **Argo CD UI (step 81):** argocd-server answers its REST API and web UI the real way:
  `kubectl port-forward svc/argocd-server -n argocd 8080:443`, then the 🐙 Argo CD bookmark (`https://localhost:8080`;
  plain HTTP is redirected, curl needs `-k` for the self-signed certificate). Login as `admin` with the password from
  `argocd-initial-admin-secret`, password change (stored in `argocd-secret`), sign out. Applications list (tiles/list,
  search, sync and health filters), + NEW APP (form or YAML), app detail with status boxes, conditions and the
  resource tree (Deployment → ReplicaSet → Pods, Service → Endpoints) or list, panels for details (sync policy:
  automated, prune, self heal), sync (revision, prune, dry run), app diff, history and rollback, last operation and
  delete (cascade or not); a resource panel with summary, live manifest, diff, events, logs, restart and delete. While
  something is progressing the page watches it, letting simulated time pass, with a Pause. Create, sync, rollback and
  delete share `argocd/service.ts` with the CLI, so errors match (`rpc error: code = ...` in the CLI, the same message
  in the UI); `curl -H "Authorization: Bearer TOKEN"` reaches the API.
- **Handover (step 82, Checkpoint 9):** `docs/CHECKPOINT.md` records the web-interfaces work (steps 76–81), its gaps
  and the direction (lessons played in the web UIs already built, then more web UIs); `docs/ROADMAP.md`,
  `docs/AFTER_MERGE.md` (a web-UI tour to try after the merge) and `docs/NEXT_SESSION_PROMPT.md` are updated.
- **Sandbox presets (step 83):** the Sandbox's *Start with* picker opens a ready-made machine: plain Linux + Docker,
  Prometheus + Grafana (Alertmanager and Loki watching a small shop with an alert firing, Grafana with both data
  sources), an AWS account (CLI, Terraform, the AWS Console) or Kubernetes + Argo CD (a Git repository of manifests to
  deploy). Each is a starting state built like a mission's (`src/game/sandboxPresets.ts`, tested), with tips in the
  banner; the web UIs open in the 🌐 Browser view. Links: `#/sandbox/observability`, `/aws`, `/argocd`.
- **Lesson "The AWS Management Console" (step 84, Cloud roadmap):** the first lesson played in a web UI of the
  🌐 Browser, kept apart from the "as code" lessons: a first sign-in with a forced password change, the launch wizard
  (key pair downloaded, SSH only from your address, a web server), the database anyone could reach (security group
  rules by source group), a static website on S3, finding what costs money, a quiz, and a boss on call with a
  read-only user (switch role, the miner in another Region, Block Public Access). Every click is the CLI's own API
  call, so the reference solutions are `aws` commands. New: the `awsResource` kind `user` (console password,
  `passwordReset`), `initialState.aws.instances[].region` (other Regions get their default VPC) and `aws.buckets`;
  seeded resources are made as the account, so a read-only learner can start with them.
- **Lesson "Argo CD in the browser" (step 85, DevOps and Platform roadmaps):** played in the Argo CD web UI: first
  login and a new admin password, + NEW APP and sync, a hand-made change found with DIFF and stopped with self-heal,
  a rollback from HISTORY AND ROLLBACK, pruning a resource deleted from Git, a quiz, and a boss at 3 a.m. (disable
  auto-sync, roll back, leave the other app alone). New: `argocd account update-password` (the UI's *Update
  password*, same rules and errors) and the check `argoPassword` (`is` / `not`).
- **Lesson "The Prometheus web UI" (step 86, DevOps and SRE roadmaps):** the UI only reads, so the missions are
  investigations: the DOWN target on *Target health*, a latency spike that only the 6-hour graph shows, an alert
  missing because its reload failed (*Runtime & build information*, *Rule health*), a top-3 query built in the
  expression browser, a quiz, and a boss: the alert that never paged because it matched `status="500"` while
  payments failed with 503. Findings go in incident notes, fixes in the rule files + a reload. New:
  `/api/v1/targets` and `/api/v1/status/runtimeinfo` (`obs/targets.ts` is shared by the API and the page).
- **Terminal fix (after step 86):** output that does not end with a newline (a password from `base64 -d`) was
  overwritten by the next prompt; the terminal now ends the line first (`endsMidLine`, tested).
- **Handover (step 87, Checkpoint 10):** `docs/CHECKPOINT.md` records the web-UI lessons (steps 83–86), their gaps
  and the direction (launch, then more web UIs with a lesson each, starting with Headlamp); `docs/ROADMAP.md`,
  `docs/AFTER_MERGE.md` and `docs/NEXT_SESSION_PROMPT.md` are updated.
- **Headlamp simulator (step 88, plan for steps 88–96: more web UIs, each with a lesson):** Headlamp, the
  Kubernetes SIG UI web UI, as a chart in the offline Helm repo (`helm repo add headlamp
  https://kubernetes-sigs.github.io/headlamp/`; ServiceAccount bound to `cluster-admin`, Deployment on port 4466,
  Service on 80, upstream's NOTES). `kubectl create token SA [--duration]` issues bound ServiceAccount tokens
  (expire, die with their account) and `kubectl --token` uses one. The Headlamp pod (`src/sim/headlamp/`) answers
  `/clusters/main/...` as a Kubernetes API proxy with the token's identity (reads check RBAC; writes run kubectl's
  own scale/patch/replace/create/delete code, so permissions and errors match; `Status` objects;
  SelfSubjectAccessReview) and the UI's page models at `/c/main/...` (overview, list pages per kind with the
  namespace filter, detail pages with containers, related pods, events, YAML and which buttons the token may use).
  Fixes found on the way: `kubectl port-forward svc/...` resolves a named `targetPort` through the pod's ports, and
  `kubectl delete --all`/`-l` authorizes `delete` on each object (it only checked `list`).
- **Headlamp UI (step 89):** the 🔦 Headlamp renderer in the 🌐 Browser (`src/ui/browser/apps/headlamp/`, its own lazy
  chunk with its own stylesheet): token sign-in, the namespace filter (pick, or type one when the token may not list
  namespaces), cluster overview (pods, deployments, nodes, warning events), list pages for 27 kinds in Headlamp's
  sidebar sections, detail pages (metadata, fields, containers with their last state, conditions, data with masked
  secret values, RBAC rules, related pods, events) and the actions the token may use: Logs (container, lines, *Show
  previous*), Scale, Restart (the `restartedAt` patch), Edit (YAML, PUT) and Delete. While pods are on their way the
  page watches them (2 s of simulated time per poll, with Pause). New sandbox preset **Kubernetes + Headlamp**
  (`#/sandbox/headlamp`): a shop namespace with a crash-looping worker and Headlamp installed. Played in a real
  browser on a desktop and a phone (sign in, find the crashing pod, read its logs, scale to 3); first load unchanged
  (277 kB).
- **Headlamp lesson (step 90):** lesson 66 `headlamp-ui`, *Kubernetes in the browser (Headlamp)* (new branch `k8s-ui`
  on the Kubernetes track, after RBAC & Helm; also on the Platform roadmap's access branch and its "Start here"):
  install Headlamp with Helm and sign in with a ServiceAccount token, find why a worker crash-loops (last state, logs
  with *Show previous*) and fix it with Edit, Scale and Restart before a sale, a read-only `view` login for support
  in one namespace, a quiz, and the Friday boss (an image that was never pushed, Headlamp's own account moved off
  cluster-admin through the chart (delete the binding first: `roleRef` is immutable), an `edit` login for on call).
  New check `kubeToken` (a token from `kubectl create token` is still valid). Played in a real browser on a desktop
  and a phone.
- **End-to-end tests (step 91):** a Playwright suite in the repo (`e2e/`, `playwright.config.ts`, `npm run e2e`) that
  plays every web UI in Chromium against the production build: Prometheus (query, graph, the firing alert, targets),
  Grafana (wrong password, first login with a new password, data sources, Explore), the AWS Console (lab sign-in, a CLI
  bucket in S3, a bucket created in the console seen by the CLI), Argo CD (wrong password, sync a new app until
  Healthy, drift → REFRESH → DIFF → SYNCHRONIZE), Headlamp (bad token, crash-loop logs, Scale; a `view` token without
  Delete and without other namespaces) and a first mission; five of them also run on a phone. Every test fails if the page asks for a host
  other than its own (the counter is opted out). CI runs it as its own job (report uploaded on failure), skips
  changes to docs, notes, drafts, Markdown outside `src/`, licences and hosting config, and cancels a run when a newer
  push arrives; Netlify skips its build for e2e-only changes. Found on the way: Argo CD's Applications page didn't
  update while an app was rolling out (it now watches, like the app page).
- **Vault UI (step 92):** Vault's web UI at `http://<server>:8200/ui/` in the 🌐 Browser, for every Vault server
  (bookmark per server). Its pages come from the same `/v1` API as the CLI and curl, called as the signed-in token,
  so policies decide what shows: initialize (key shares, threshold, keys + root token), unseal with key portions
  (progress, Reset), sign in with a token, a username or an AppRole; dashboard, secrets engines (enable/disable KV v1/v2),
  KV v2 list → secret (masked values, JSON view, create a new version, version history, delete/undelete/destroy,
  permanently delete), KV v1, ACL policies (view, edit, create, delete), auth methods (enable userpass/AppRole, users and
  roles), Seal Vault and Log out. A reader sees "permission denied" on paths outside their policy and no write buttons.
  Sealing from the terminal sends the open UI to the unseal page. New sandbox preset `vault` (KV secrets with two
  versions, a `shop-read` policy, user `ana`). e2e on a desktop and a phone (token sign-in, new version seen by the CLI;
  userpass reader; seal → unseal in the UI). Also: userpass `LIST users`.
- **Vault UI lesson (step 93):** lesson 67 `vault-ui` "Vault in the browser" (branch `secrets-ui`, after `secrets-vault`;
  also on the Platform roadmap's secrets branch and its "Start here"): initialize a new server (5 shares, threshold 3)
  and unseal it in the UI, rotate a password as a new KV version, undelete a deleted version and destroy a leaked one,
  a metadata-only `support` policy with a userpass login, a quiz, and the 3 a.m. boss (sealed after a reboot, keys in a
  break-glass file, an app policy written for a CLI path, a contractor's admin login). Checks: `vaultSecret` gained
  `version` + `deleted`/`destroyed`, `vaultStatus` gained `shares`/`threshold`, new `vaultUser`. Played in a real browser
  on a desktop and a phone, which found three bugs: the browser re-followed old redirects on every refresh (the keys
  vanished right after Initialize; a page reached by redirects now stays at its final URL, as in a real browser), the
  Secrets list hid mounts the token only had deep rules in, and LIST was checked without Vault's trailing slash
  (`secret/metadata/shop/*` could not list `shop/`).
- **Loki in Grafana Explore (step 94):** a LogQL engine of its own (`src/sim/obs/logql.ts`): line filters with `or` and
  `(?i)`, `json`/`logfmt`/`pattern`/`regexp` parsers, label filters (`and`/`or`, durations and bytes, `__error__`),
  `line_format`/`label_format`, `keep`/`drop`, `decolorize`, `detected_level`, range aggregations with `unwrap`
  (`duration()`/`bytes()`, quantiles), `sum/avg/max/min/count/topk/bottomk` by/without, arithmetic and comparisons
  (`bool`), pipeline errors for metric queries, left-open windows as in Loki. Loki's label endpoints are scoped by time and
  `query`; query_range has the 11,000-points limit. Grafana: the label browser's resource API, a logs volume by level over
  the whole range, the 1000-line limit. Explore UI: label browser (names → values → selector), stacked volume bars,
  Time / Unique labels / Wrap / Prettify JSON / Dedup / order options, common labels, row details with detected fields
  and "Filter for value" / "Filter out value". e2e on a desktop and a phone.
- **Loki Explore lesson (step 95):** lesson 68 `loki-explore` "Logs in Grafana Explore" (branch `logs-explore`, after
  `grafana-dashboards`; also on the SRE roadmap's Observability branch and its "Start here"): which app is failing (logs
  volume, `detected_level`), only the lines that matter (Filter for value), errors per app as a metric query, the slow
  endpoint (a p99 from `unwrap duration(took)`), the first error after a deploy (free), a quiz, and the boss (a data
  source pointing at a host that doesn't exist, plain-text panic lines among JSON, a Logs panel for the next on-call).
  New check `logqlMatches`: a saved LogQL query returns the same lines, or the same series and values, as the reference.
  Played in a real browser on a desktop and a phone, which found that after one "Filter for value" the next one put a
  parsed field into the stream selector: Loki now answers Grafana with the `categorize-labels` encoding (indexed,
  parsed and structured-metadata labels apart, as Loki 3 does) and the row details group labels that way. It also
  found a wrong claim in the boss draft: `| json | level="error"` does not fail on unparsable lines (the filter drops
  them), only `|= "error" | json` does; the theory and explains now say so.
- **Handover (step 96, Checkpoint 11):** `docs/CHECKPOINT.md` records steps 88–95 (Headlamp, the e2e suite, the Vault
  UI, Loki in Explore, a lesson for each UI), their gaps and the direction (launch; then a forge UI, Grafana alerting
  and one e2e test per web-UI lesson); `docs/ROADMAP.md`, `docs/AFTER_MERGE.md` and `docs/NEXT_SESSION_PROMPT.md`
  are updated.
- **Pull requests (step 97):** the simulated GitHub has pull requests (`src/sim/ci/pulls.ts`): opening one starts the
  workflows `on: pull_request` (activity `types`, base-branch and path filters; `GITHUB_REF=refs/pull/N/merge`,
  `GITHUB_HEAD_REF`/`GITHUB_BASE_REF`, `github.event.pull_request`) on its head commit, and every push to the branch
  starts them again. Reviews (approve, request changes, comment; not on your own pull request), branch protection
  (changes through pull requests, approving reviews, required checks by job name, up to date with the base, stale
  approvals dismissed, admins included or not) enforced on `git push` (GH006, a pre-receive hook) and on merging.
  Merging happens on the remote: a merge commit (`Merge pull request #N from owner/branch`), a squash (`Title (#N)` and
  the commit list) or a rebase; conflicts refuse the merge; the merge is a push to the base branch (its workflows run).
  `gh pr` create (`--fill`, drafts, reviewers, labels), list, status, view (`--json`/`--jq`), checks (exit 8 pending,
  1 failing, `--watch`, `--required`), diff, review, comment, merge (`--admin`, `--auto`, `-d` cleans up both
  branches), close, reopen, ready, checkout, edit, with gh's own texts and exit codes. `git push` of a new branch prints
  GitHub's "Create a pull request" hint. Starting states: `gitHosted[].branches`, `pullRequests` (back-dated so their
  checks have run), `branchProtection`; checks `pullRequest` and `branchProtection`.
- **GitHub on the web, page models (step 98):** `https://github.com` answers the browser with page models and curl
  with an HTML shell (`src/sim/ci/web/`): the dashboard (your repositories, review requests), code (files at any
  branch, tag or commit, README, "had recent pushes"), a file, commits with their check status, one commit's diff,
  branches (ahead/behind, pull requests, protected), pull requests (list, compare to open one, then conversation with
  the merge box: checks with required ones marked, review decision, the rule's reasons, admin bypass, merge/squash
  defaults; commits, checks with step logs, files changed), Actions (workflows with manual-run inputs, runs, a run
  with annotations, a job with its logs as far as the clock has got) and settings (branch rules with the check names
  seen this week, secret names, variables). `https://api.github.com` is the REST API the pages' buttons call, and curl
  too (with any `Authorization: token`): pull requests (open, edit, close/reopen, ready), reviews, comments, merge
  (sha guard, 405 with the rule's reasons), deleting a branch, branch protection (GET/PUT/DELETE, GitHub's body),
  re-runs, manual runs, secrets and variables, all through the same code as `gh`. `/pull/new/<branch>` (the link
  `git push` prints) opens the compare page. The renderer comes in step 99.
- **GitHub in the 🌐 Browser (step 99):** the 🔀 GitHub bookmark draws those pages (`src/ui/browser/apps/forge/`, a
  lazy chunk, in a neutral style of its own called "Forge": no product logos). Every button calls `api.github.com` with
  the session's token: open a pull request from the "had recent pushes" banner or the compare page (draft or ready),
  review (comment, approve, request changes; authors can only comment), comment, edit the title, merge with a method
  and commit message (bypass the rules as admin), delete the head branch, close/reopen, ready for review, re-run all or
  failed jobs, run a workflow with its inputs, edit branch rules, add/update/delete secrets and variables. Pages with
  running checks watch them (2 s of simulated time per poll, with Pause). READMEs, pull request bodies and comments
  are shown as plain text. Sandbox preset `github` (`#/sandbox/github`): the acme/shop repository with CI on pull
  requests, a protected `main` (1 approval + the `test` check) and alex-dev's pull request whose test fails.
  `e2e/forge.e2e.ts`: review on desktop and phone, push → open → watch → merge, settings. Pull request runs are
  triggered by the pull request's author (`GITHUB_ACTOR`) when opened or reopened.
- **Lesson "CI/CD in the browser (GitHub)" (step 100):** `github-ui` (lesson 69, Delivery track after GitHub
  Actions; also on the Platform roadmap's CI/CD branch), played on GitHub's pages in the 🌐 Browser: review a
  teammate's red pull request (read the job's log, request changes), open a pull request from the "had recent
  pushes" banner and watch its checks, squash-merge and delete the branch, protect `main` (approval, stale
  approvals dismissed, the `test` check), a quiz, and the boss "the release that can't merge" (a rotated registry
  token: add the secret and re-run the failed jobs; a rule still requiring the renamed `build` job; approve,
  squash). Check `branchProtection` gains `notRequiredChecks`. `gh run list/view --json/--jq` (gh's field names),
  `gh auth token`, and `gh pr checks --watch` prints its "Refreshing…" line on stdout as gh does.
  `learn:output --write` now finds the example's own `steps:` (not one inside a seeded workflow file).
- **Grafana alerting simulator (step 101):** Grafana-managed alerting in `src/sim/grafana/alerting/`. Alert rules in
  evaluation groups (queries to Prometheus/Loki as of each evaluation, then Reduce / Math / Threshold expressions with
  an optional recovery threshold; a time series used as the condition fails as Grafana does), instance states Normal →
  Pending → Alerting (pending period), NoData and Error per the rule's settings (`DatasourceNoData` /
  `DatasourceError` alerts), missing series resolved after two evaluations, annotations from templates (`$labels`,
  `$values`, `$value`, humanize, printf...), state history. The scheduler runs between commands and before each
  request while grafana-server runs. The built-in Alertmanager routes through the notification policy tree (matchers,
  continue, inherited group_by / group_wait / group_interval / repeat_interval) or a rule's simplified routing, with
  silences and mute timings. Contact points: email through grafana.ini `[smtp]` into `/var/mail/<user>` (without it,
  Grafana's "SMTP not configured" error), webhook / Slack / Discord / Teams / Google Chat over the simulated network,
  Grafana's default title, message and webhook payload, failures logged and shown in the contact point status. HTTP:
  provisioning API (rules, rule groups, contact points, policies, mute timings; provenance, `X-Disable-Provenance`),
  `/api/prometheus/grafana/...` rules and alerts, `/api/alertmanager/grafana/...` alerts, groups, silences, receiver
  status and "Test", `/api/v1/rules/history`. Provisioning files in `provisioning/alerting/` (a bad one stops the
  start). `webhook-receiver` service for labs (logs each request to `/var/log/webhook-receiver/requests.log`).
  Seeds `initialState.grafana.alerting` (+ `history` = already evaluating) and `webhookReceiver`; checks
  `grafanaAlertRule`, `grafanaContactPoint`, `grafanaNotification`, `grafanaSilence`, `grafanaRoute`.
- **Grafana alerting UI (step 102):** Alerting in the 🌐 Browser's Grafana (`src/ui/browser/apps/grafana/alerting/`,
  page models in `src/sim/grafana/alerting/pages.ts`): alert rule list (folders, groups, search, counts), rule view
  (state, instances, state history, where notifications go, pause/resume, delete, "Silence notifications"), the rule
  form (queries, Reduce / Math / Threshold, Preview through `POST /api/v1/eval`, new folder or evaluation group,
  pending period, no data / error states, contact point or notification policy, annotations), contact points (last
  delivery attempt and error, Test), the notification policy tree and mute timings, silences (affected instances,
  expire, recreate) and active notification groups. Every button calls the same HTTP API as curl, as the UI
  (`X-Disable-Provenance`), so provisioned objects stay read-only. Rule pages watch live (15 s of simulated time
  every 1.5 s, Pause). The `observability` sandbox preset runs the `webhook-receiver`; `e2e/grafana-alerting.e2e.ts`
  makes a webhook contact point, a rule that fires and a silence, on desktop and a Pixel 7.
- **Lesson "Alerting in Grafana" (step 103):** `grafana-alerting` (DevOps lesson 70, branch 🔔 `grafana-alerting`, also
  on the SRE roadmap's Observability branch and in its "Start here"), played in Grafana's Alerting pages: a first rule
  (new folder and evaluation group, threshold, pending period, Pending → Firing), the page nobody got (`[smtp]`, an
  email contact point, the default policy), each team its own pager (a webhook contact point and a child policy on
  `team=payments`), a maintenance silence for one service only, a quiz, and the boss "the alert that never fired" (a
  paused rule, a contact point on the wrong port, a week-long silence on `severity=page`). The Alertmanager now
  rebuilds its aggregation groups when the notification setup changes or Grafana restarts (alerts already firing go
  to their new receivers after the group wait; what was sent is not repeated), and a failed delivery is tried again
  at the next flush instead of counting as sent.
- **Every web-UI lesson in Chromium (step 104):** `e2e/lessons.e2e.ts` plays the boss of each web-UI lesson the way a
  learner would, in the 🌐 Browser with the terminal only where the lesson asks for it: `prometheus-ui`,
  `grafana-dashboards`, `loki-explore`, `argocd-ui`, `headlamp-ui`, `vault-ui`, `github-ui` and `cl-console`
  (`grafana-alerting`'s boss is in `e2e/grafana-alerting.e2e.ts`). The `openMission` helper marks a lesson's
  prerequisite chain done, then reloads before it opens the mission, so a lesson on another roadmap opens too. LogQL:
  a numeric label filter parses the label the way its literal is written (a number, a duration or bytes) and, when
  the label is not one, keeps the line with `__error__="LabelFilterErr"` and `__error_details__` (Go's
  `strconv.ParseFloat` / `time: invalid duration` text), as Loki does. `logcli query` and `logcli instant-query`
  print a metric query's result as Loki's JSON (a matrix over `--since` at `--step`, or a vector); the default step
  is Loki's `floor(range / 250)` s, and more than 11 000 points per series is refused with Loki's own error.
- **Checkpoint 12 and the pre-launch plan (step 105):** the owner's pre-launch brief (`docs/prelaunch/BRIEF.md`) and
  the "Expedition" design handoff (`design/`: tokens, components, 11 screens, logos, OG template) are in the
  repository. `docs/prelaunch/00-discovery.md` maps the app onto them (routing, storage keys and versions, analytics,
  bundle, assets, names and links, legal findings such as vendor colours in two consoles and a save that a corrupt
  value would overwrite) and `docs/prelaunch/PLAN.md` turns the brief into steps 106–141 with ten open decisions.
  `docs/CONTENT_ROADMAP.md` lists content for after launch (roadmaps, lessons, exams, web UIs, authored interview
  scenarios). Checkpoint 12 in `docs/CHECKPOINT.md`; the next session starts from `docs/NEXT_SESSION_PROMPT.md`.

### Roadmap (from the knowledge vault)

| Step | Chapters | What gets built |
|---|---|---|
| ~~8~~ | 03 Linux (rest), 02 Networking tools | ✅ done (see above) |
| ~~9~~ | 01 Version Control | ✅ done (see above) |
| ~~10~~ | 05 Kubernetes (1) | ✅ done (see above) |
| ~~11~~ | 05 Kubernetes (2) | ✅ done (see above) |
| ~~12~~ | 06 CI/CD, GitOps | ✅ done (see above) |
| ~~13~~ | 07 Cloud, 08 IaC | ✅ done (see above) |
| ~~14~~ | 09 Observability, 10 Security, 13 SRE | ✅ done (see above) — all steps complete |


## Branch notes (formerly `docs/AFTER_MERGE.md`, steps 44–149)

`docs/AFTER_MERGE.md` was the owner's to-do list after each merge, with a paragraph per branch. It was merged into
this file and `docs/LAUNCH-READINESS.md` in step 150 (2026-12-16): the branch paragraphs and the decisions already
taken are kept here as written; what was still open moved to LAUNCH-READINESS ("Also open").

This branch holds steps 142–149 on top of `main` (steps 125–141 were merged in [4Min4m/DevQuest#22](https://github.com/4Min4m/DevQuest/pull/22); steps 106–124 in
[4Min4m/DevQuest#21](https://github.com/4Min4m/DevQuest/pull/21); steps 44–105 came from earlier branches). It lists
everything **you** have to do or decide; you don't need to have read the chat. **The launch itself is a separate
list: [LAUNCH-READINESS.md](LAUNCH-READINESS.md)** (the brief's checklist with its evidence and the launch-day order).

**Newest on this branch (steps 142–149): renamed to Opsipelago, public-repository cleanup.** Steps 125–141 were merged
in [4Min4m/DevQuest#22](https://github.com/4Min4m/DevQuest/pull/22), with two CI fixes after them ([4Min4m/DevQuest#23](https://github.com/4Min4m/DevQuest/pull/23), [4Min4m/DevQuest#24](https://github.com/4Min4m/DevQuest/pull/24)).
- The brand link opens the landing page, which has a "Continue where you left off" button (142).
- The product is **Opsipelago** everywhere; saved progress, projects and exam sittings move to the new storage names on
  the first visit; old backup files still import (143). Links point to `github.com/4Min4m/opsipelago`.
- Hosts: `opsipelago.pages.dev` (primary), `opsipelago.netlify.app` (mirror, 301 ready but off); GitHub Pages off (144).
- Public repository: actions pinned to commits, read-only workflow tokens, reports open GitHub issues, a full settings
  checklist (145). Documentation map, status snapshot, launch-plan review, the doc-keeping rule, Checkpoint 14 (146–149).
- **Your manual steps, in order:** [LAUNCH-READINESS.md](LAUNCH-READINESS.md) "Launch day, in order" (merge, rename
  the repository, push `last-mit-release`, the Netlify rename and the Cloudflare project, the GitHub settings, ...).

**Earlier on this branch (steps 125–141): the pre-launch program, finished.**
- **Screens** (125–133): the mission screen, boss fights, level-up and streak moments, every console restyled on the
  design tokens (light theme too), exam simulator and practice exams, progress safety (backup file, import preview,
  move link), Report a mistake, achievement cards and the share sheet, error/offline/loading states, the header
  menu and Settings, the lesson index, public achievement pages, prerendered pages with their own share images.
- **Launch features** (134): GoatCounter events from our own sender (`docs/ops/analytics.md`).
- **Quality** (135–138): journey tests, design QA at 320–1440 px, Lighthouse and accessibility (keyboard-only first
  mission, the terminal no longer traps Tab), the friend test script. Report: `docs/prelaunch/05-quality-report.md`
  (checkpoint C4, four decisions).
- **Repository** (139–141): a new README (its numbers generated by `npm run readme`), `CONTRIBUTING.md`,
  `CODE_OF_CONDUCT.md`, `SECURITY.md`, the social preview, `docs/ops/repository-settings.md`, the step history
  moved to `docs/HISTORY.md`, `docs/LAUNCH-READINESS.md`, Checkpoint 13.

**Your decisions from this branch** (each is small; the recommendation is in the file):
- C4 report decisions 1–2: accept the design deviations (compact header up to 1279 px, phone footer in the Menu);
  keep the 300 kB first-load budget (now 299 kB).
- `SECURITY.md` promises "the author aims to reply within 7 days"; the Code of Conduct and `SECURITY.md` use the
  report email as the contact.
- ~~D3: the final name and address~~ ✅ decided: Opsipelago at `opsipelago.pages.dev` (steps 143–144).

**Earlier branch (steps 97–105):** a GitHub-like forge, Grafana alerting, every web-UI lesson in e2e, and the
pre-launch plan.**
- **Forge** (steps 97–100): pull requests, reviews, branch protection and Actions runs on the simulated remote, at
  https://github.com in the 🌐 Browser (neutral look). Lesson *Pull requests in the browser* (also Platform).
- **Grafana alerting** (steps 101–103): alert rules, contact points (email via `[smtp]`, webhooks), notification
  policies, silences. Lesson *Alerting in Grafana* (also SRE).
- **e2e** (step 104): the boss of every web-UI lesson is played in Chromium on each CI run (32 tests).
- **Pre-launch** (step 105): your brief is in `docs/prelaunch/BRIEF.md`, the design in `design/`, the plan in
  `docs/prelaunch/PLAN.md`. **Your to-do:** answer decisions **D1–D10** in PLAN.md (the next-session prompt has
  the recommendations pre-filled), then start a new chat with `docs/NEXT_SESSION_PROMPT.md`.

**Steps 88–96: three more web UIs, each with a lesson, and browser tests in CI.**
- **Headlamp** (the Kubernetes SIG web UI): installed with Helm, sign in with a ServiceAccount token from
  `kubectl create token`; overview, every common kind, logs, scale, restart, edit, delete, all limited by the
  token's RBAC. Lesson *Kubernetes in the browser* (Kubernetes track, after RBAC & Helm; also Platform).
- **Vault UI** at `http://<server>:8200/ui/`: initialize and unseal, sign in with a token, a username or an AppRole,
  KV secrets with versions, policies, auth methods, seal. Lesson *Vault in the browser* (after *Secrets with
  Vault*; also Platform).
- **Loki in Grafana Explore**: a LogQL engine, a label browser, a logs volume by level, the 1000-line limit, display
  options (dedup, oldest first, prettify JSON) and line details with *Filter for value*. Lesson *Logs in Grafana
  Explore* (after *Dashboards with Grafana*; also SRE).
- **e2e tests:** a Playwright suite (`e2e/`) plays every web UI in Chromium, also on a phone, as its own CI job.
  Changes to docs only no longer run CI.

**Steps 83–87 (already merged): lessons played in the web UIs.** The Sandbox has a *Start with* picker
(Linux + Docker, Prometheus + Grafana, an AWS account, Kubernetes + Argo CD). Three new lessons are played in the
🌐 Browser: *The AWS Management Console* (Cloud), *Argo CD in the browser* (DevOps and Platform) and *The Prometheus
web UI* (DevOps and SRE). Also a terminal fix: output without a final newline (like a password from
`base64 -d`) no longer disappears behind the prompt.

**Steps 76–82: web interfaces.** A 🌐 **Browser** view next to the terminal opens web
UIs running on the simulated machines, through the same network as curl (a stopped service or a firewall breaks
the page as it would for real). Four apps: **Prometheus** (query, graph, alerts, targets), **Grafana** (installed
with apt; dashboards, panel editor, variables, data sources, Explore) with a new lesson *Dashboards with Grafana*
played in the UI, the **AWS Console** (sign in as an IAM user; EC2 with the launch wizard, S3, IAM, VPC,
CloudWatch alarms, Billing — every click is the CLI's API call, same permissions and costs) and **Argo CD**
(`kubectl port-forward`, log in with the initial secret, create/sync/diff/roll back apps, the resource tree).
Also `docs/CATALOG.md`: everything the app contains and simulates, generated from the code.

**Steps 67–75.** CI no longer fails with every test green ("Timeout calling
onTaskUpdate"). **Cloud part 2**: the mock AWS account gained application load balancers and Auto Scaling,
RDS for PostgreSQL, CloudWatch metrics/alarms/logs, SNS email, Lambda (Python handlers) and EventBridge
schedules — in the `aws` CLI and in Terraform — and the Cloud roadmap gained three lessons (*Load balancing
and Auto Scaling*, *Managed databases with RDS*, *Alarms and automation*) and a second project, **Ship a
three-tier app on AWS**. The Cloud roadmap now has 25 lessons (20 shared + 5 of its own).

**What the earlier branch added (steps 44–66), for reference.**
**What the branch adds, in one paragraph.** The app is **launch-ready**: it no longer refers to your
private notes (every lesson has public **📚 Further reading** links to free official docs instead);
there is a **⚑ Report a problem** link under every mission that opens a pre-filled GitHub issue
(mission, last commands, failing checks — nothing is sent by the app); an **About** page with the
disclaimers (simulated tools, AI-assisted content, unofficial exams, trademarks, privacy); a
**license** (MIT for code, CC BY-NC-SA 4.0 for content); **Netlify** as the only host; and the ML
"Start here" page now has three paths through all 14 ML lessons. Lessons now form **one shared
library** with **one progress profile** for every roadmap, and a third roadmap is live: **Site
Reliability Engineer** (24 lessons shared with DevOps, plus *SLOs and error budgets* and *On call —
from page to postmortem*). Capstones and exams are shared between roadmaps too, and a fourth roadmap is
live: **Platform Engineer** (31 shared lessons plus *Multi-tenancy* and *Golden paths and guardrails*).
The app is now called **DevQuest**, counts visits anonymously with GoatCounter, sends problem reports to
your email while the repository is private, and has a fifth roadmap: **Cloud Engineer** (20 shared lessons
plus *IAM least privilege*, *VPC design* and a Terraform **landing-zone** project), on a mock AWS account
whose IAM and VPC networking now decide like AWS.

### Decisions recorded in that file

- [x] **Analytics:** decided — GoatCounter (step 57), anonymous, honours Do Not Track, opt-out on the About
      page. It is the only runtime network call.
- [x] **Name:** decided — **DevQuest** (step 56), like the repository. `APP_NAME` in `src/brand.ts`.
- [x] **Licenses:** MIT (code) and CC BY-NC-SA 4.0 (content, so nobody can sell your lessons). The
      copyright line in `LICENSE` uses your GitHub handle `4Min4m`; put your real name there if you
      prefer. *Superseded by step 113 (2026-12-14): code FSL-1.1-MIT, licensor Amin Amini; content unchanged.*
- [ ] **The ML paths** in `src/content/ml-engineer/guide/start.yaml` are my proposal.
- [ ] **The Cloud roadmap** (`CLOUD` in `src/game/roadmaps.ts`): which DevOps lessons it borrows and in what
      order, and its "Start here" path (`src/content/cloud/guide/start.yaml`) are my proposal.
- [ ] Older open decisions from the previous branch still apply: half XP for capstone stages solved
      with the walkthrough (`assistedStageXp` in `src/game/walkthrough.ts`) and the order of the DevOps
      learning paths (`src/content/devops/guide/start.yaml`).

###  Your existing progress (step 47 changes the save format)

- [ ] **Export your progress before opening the new version** (Profile → Export) — just in case.
- Progress is now **one profile for every roadmap** (save format v4). On first load, your DevOps and ML
  profiles are **merged**: XP adds up, every finished mission is kept, the better streak and earliest
  badges win. Nothing to do; older export files (v1–v3) still import and are merged the same way.
- **Import now replaces** the progress in the browser (before, it only replaced the roadmaps in the file),
  and **Reset clears every roadmap**.

## The README's developer notes (as they were at step 138)

Kept for the record. Current versions: the architecture in [CLAUDE.md](../CLAUDE.md), the game rules and lesson
format in [TUTORIAL.md](TUTORIAL.md) (§4 and §10), everything simulated in [CATALOG.md](CATALOG.md).

### Layout

```
src/sim/state.ts            SimState: the whole simulated machine as serializable data
src/sim/vfs/                in-memory filesystem (modes, owners, mtimes, errno-style errors)
src/sim/shell/              lexer/parser → AST, expansion ($VAR, ~, globs), executor
                            (pipes, > >> < 2> 2>&1 &>, && || ;), tab completion
src/sim/commands/linux/     one module per command group, each with tests
src/sim/docker/             Docker engine: catalog (offline registry), programs (what runs in
                            containers: nginx, postgres, redis, python/node apps...), engine,
                            build.ts (Dockerfile), compose.ts (Compose v2),
                            cli/ (docker run, ps, exec, logs, build, compose, volume, network...)
src/sim/net.ts              simulated HTTP for curl (containers, services, remote hosts register as providers)
src/sim/netsim/             DNS zone, /etc/hosts resolution, remote hosts; dig, ping, ss, ip...
src/sim/systemd/            unit-file parser, service manager (failure modes), systemctl, journalctl
src/sim/disk.ts             disk usage per mount (bytes + inodes) and the ENOSPC guard
src/sim/git/                Git: objects (SHA-1), diff/merge3, repo plumbing, ops, cli/ (porcelain)
src/sim/kube/               Kubernetes: object store, controllers (time-stepped reconcile), extra.ts
                            (storage, StatefulSets, CronJobs, HPA), images, manifest admission,
                            printers, net (DNS / NodePort / port-forward / ingress-nginx), netpol,
                            rbac, cli/
src/sim/helm/               Helm: Go-template parser + executor, Sprig functions, charts and values,
                            releases (Secrets), offline repo, the helm CLI
src/sim/forge/              GitHub/GitLab around the hosted remotes: settings, CI runs, registry
src/sim/ci/                 pipeline engines (github.ts, gitlab.ts), runner machines, marketplace
                            actions, expressions, gh / glab / npm commands
src/sim/argocd/             the argocd CLI, service.ts (shared writes), web.ts (argocd-server API + web UI;
                            the controller lives in src/sim/kube/argocd.ts)
src/sim/machines/           managed servers (state.machines), apt package catalog, ssh
src/sim/ansible/            inventory, Jinja2 subset, modules, playbook runner, CLI
src/sim/aws/                mock AWS account: api.ts (one API for CLI + Terraform), shapes, jmes
                            (--query), cli.ts (aws), S3 endpoints and EC2 reachability
src/sim/terraform/          hcl.ts (parser), eval.ts + functions.ts, config.ts (modules, diagnostics),
                            engine.ts (plan), apply.ts, render.ts (plan output), providers.ts,
                            state.ts (tfstate, backends, locks), fmt.ts, cli.ts
src/sim/obs/                metrics.ts (series models), promql.ts, prometheus.ts (rules, alerts, HTTP API,
                            promtool, amtool), logs.ts (LogQL, logcli), install.ts (the monitoring stack)
src/sim/security/           tls.ts (certificates, openssl, curl verification), trivy.ts + vulndb.ts,
                            gitleaks.ts, hardening.ts (ufw, sshd)
src/game/                   mission engine: initial-state builder, validators, MissionSession;
                            progress.ts (XP, levels, streak, hearts, unlocking, skill tree),
                            store.ts (Zustand store persisted to localStorage)
src/content/<roadmap>/*.yaml  lesson content (theory, missions, hints, checks, reference solutions)
docs/TUTORIAL.md            how to use the app and write lessons
docs/CATALOG.md             everything the app contains and simulates (generated)
docs/ROADMAP.md             state of the project, gaps and next steps
docs/AFTER_MERGE.md         the owner's to-do list after merging
src/ui/terminal/            line editor (history, Ctrl keys, Tab) + xterm.js pane
src/ui/lesson/              lesson list + mission pane
src/ui/tree/, src/ui/profile/  skill tree and profile (export / import / reset) screens
scripts/sim-cli.ts          run the simulator in a real terminal
```

### Game rules

- **XP** per mission = base XP − hint costs (never below 25 % of base) + 20 % for no hints
  + 20 % for finishing within `par` commands. Replays only award the improvement over your best.
- **Levels** need 100, 300, 600, 1000… total XP.
- **Hearts:** each lesson has 3. A failed Check or a broken guard costs one; at zero the mission
  fails and you retry with full hearts. Completing a lesson refills them.
- **Streak:** complete at least one mission per calendar day.
- **Unlocking:** a lesson opens when its prerequisites are complete; missions open in order.
- **Recall challenges (spaced review):** finished missions come back after 1, 3, 7, 14, 30, 60 days.
  No hints, separate practice hearts; a clean recall is worth 30 % of the mission XP. Failing resets the interval.
- **Daily mission:** picked when the day starts (most overdue review, else your next new mission);
  finishing it pays +25 XP.
- **Interview Mode:** 3 random missions you've completed, 10 minutes, no hints. 15 XP per solve,
  +30 for solving all in time.
- **Badges:** 16, from *First steps* and *CrashLoop fixer* to *Boss slayer*, *Flawless* (a lesson
  without losing a heart) and *Hired!* (pass an interview). See them on the Profile page.

### Knowledge checks

Theory chapters use `type: quiz` missions answered in the lesson pane instead of the terminal.
Wrong answers cost a heart and the question comes back at the end; the mission passes when every
question is answered correctly. Question kinds:

```yaml
- kind: single      # options + answer (index)
- kind: multi       # options + answers (indices)
- kind: number      # answer, optional tolerance and unit ("1,000" and "43.2 min" are accepted)
- kind: order       # items listed in the correct order; the UI shuffles them
- kind: text        # accept: exact strings (case-insensitive) or /regex/
```

Lessons list `reading:` (free official documentation, `{title, url}`), shown as "Further reading" in the
lesson pane. `sources:` (the notes a lesson was drafted from) is authoring metadata and never shown. Content QA checks that every correct answer grades as correct and a wrong one doesn't.

### Writing missions

Lessons are YAML files in `src/content/<roadmap>/` (`devops`, `ml-engineer`), validated at load time (`src/content/schema.ts`).
A mission declares how its machine differs from the default one, the checks that define
success, and optional **guards** (things that must stay true — breaking one is a
"destructive mistake" and blocks success until Reset):

```yaml
- id: lock-down-secrets
  type: free            # guided | free (no hints) | boss
  prompt: Make ~/secrets.env private and move it into ~/config/
  initialState:
    files:
      /home/student/secrets.env: { content: "DB_PASSWORD=hunter2\n", mode: "666" }
  hints: []
  validator:
    checks:
      - { type: fileMode, path: /home/student/config/secrets.env, mode: "600" }
    guards:
      - { type: fileExists, path: /home/student/config/secrets.env, message: Don't delete the secret }
  xp: 30
  par: 2
  solution: [chmod 600 secrets.env, mv secrets.env config/]
```

Check types: `fileExists`, `fileMissing`, `fileContains` (text / regex / equals), `fileMode`,
`fileOwner`, `cwd`, `varEquals`, `processRunning`, `processAbsent`, `commandUsed`,
`outputContains`, `anyOf`, `not`, and for Docker: `containerRunning`, `containerAbsent`,
`containerPort`, `containerEnv`, `containerMount`, `containerNetwork`, `containerInspect`,
`containerFile`, `imageExists`, `imageInspect`, `volumeExists`, `networkExists`, `httpResponds`,
for the host: `serviceActive`, `serviceEnabled`, `diskUsageBelow`, `inodeUsageBelow`,
and for Git: `gitRepo`, `gitBranch`, `gitHead`, `gitClean`, `gitCommit` (message `pattern`),
`gitFile` (content at a ref), `gitHistory` (count, linear, merges), `gitTracked`, `gitStash`,
`gitRemote` (remote branch commits / files / tags), and for Kubernetes: `kubeResource` (any field
by dotted path), `kubePods` (ready / status / no crash loop), `kubeRollout`, `kubeEndpoints`, `kubeHttp`.

Host scenarios can also set `binaries` (what a program does when systemd runs it: port, required
env vars/files, DB connection, open-file needs), `dns` records, `remotes` (hosts on the network),
`perf` (load, memory, CPU), `disks` (sizes and inode counts), `bulkFiles` (thousands of small files)
a file `size` (an 18 GB log without 18 GB of content), and `gitHosted` (empty hosted remotes that
`setup` can clone and push to; `protected` branches refuse direct pushes once setup is done).
`kubeImages` defines container images (ports, HTTP routes, required env, logs, crash exit codes,
memory use, warm-up time) and `kubeManifests` pre-applies YAML to the cluster; the cluster then runs
for `setupAge` seconds before the learner arrives.
A solution line ending in `|| true` marks a step that is expected to fail (like a merge that stops
on a conflict).

`initialState.setup` runs real shell commands (e.g. `docker run ...`) to build the starting
machine, so boss fights can start from a genuinely broken system. The content QA test (`src/content/content.test.ts`) proves every
mission starts unsolved and is solved by its `solution` without errors or broken guards.
