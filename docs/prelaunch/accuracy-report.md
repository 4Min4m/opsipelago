# Technical accuracy report (generated)

Written by `npm run accuracy` (`scripts/accuracy-report.ts`); do not edit by hand. The judged doubts are in
[accuracy-review.md](accuracy-review.md).

## ShellCheck

754 scripts (4336 lines): every reference solution, capstone stage, exam-simulator task and Learn example, one script each. Ignored as meaningless for snippets: SC2148, SC2164, SC2034, SC1091, SC2154.

| Level | Findings |
|---|---|
| error | 0 |
| warning | 67 |
| info | 248 |
| style | 0 |

### warning

**SC2046** (62×): Quote this to prevent word splitting.

- cl-elb / alb-unhealthy: `curl -s http://$(aws elbv2 describe-load-balancers --names shop --query 'LoadBalancers[0].DNSName' --output text)`
- cl-elb / alb-path-routing: `aws elbv2 register-targets --target-group-arn $API --targets Id=$(aws ec2 describe-instances --filters Name=tag:Name,Values=api --query 'Res`
- cl-elb / alb-path-routing: `L=$(aws elbv2 describe-listeners --load-balancer-arn $(aws elbv2 describe-load-balancers --names shop --query 'LoadBalancers[0].LoadBalancer`
- cl-elb / asg-create: `curl -s http://$(aws elbv2 describe-load-balancers --names shop --query 'LoadBalancers[0].DNSName' --output text)`
- cl-elb / asg-refresh: `aws ec2 create-launch-template-version --launch-template-name web --source-version 1 --launch-template-data '{"UserData":"'$(base64 -w0 web-`
- cl-elb / asg-refresh: `curl -s http://$(aws elbv2 describe-load-balancers --names shop --query 'LoadBalancers[0].DNSName' --output text)`
- cl-elb / boss-asg-flapping: `curl -s http://$(aws elbv2 describe-load-balancers --names shop --query 'LoadBalancers[0].DNSName' --output text)`
- cl-rds / rds-cant-connect: `aws ec2 authorize-security-group-ingress --group-name db --protocol tcp --port 5432 --source-group $(aws ec2 describe-security-groups --grou`
- cl-rds / rds-restore: `aws rds restore-db-instance-from-db-snapshot --db-instance-identifier staging-restored --db-snapshot-identifier before-release-42 --vpc-secu`
- cl-monitoring / mon-cpu-alarm: `aws sns confirm-subscription --topic-arn $TOPIC --token $(grep -o 'Token=[0-9a-f]*' /var/mail/student | cut -d= -f2) --query SubscriptionArn`
- cl-monitoring / mon-silent-alarm: `aws sns confirm-subscription --topic-arn arn:aws:sns:us-east-1:123456789012:ops --token $(grep -o 'Token=[0-9a-f]*' /var/mail/student | cut `
- cl-console / console-bill: `aws ec2 terminate-instances --instance-ids $(aws ec2 describe-instances --filters Name=tag:Name,Values=load-test --query 'Reservations[].Ins`
- cl-console / console-bill: `aws ec2 delete-volume --volume-id $(aws ec2 describe-volumes --filters Name=status,Values=available --query 'Volumes[0].VolumeId' --output t`
- cl-console / console-bill: `aws ec2 release-address --allocation-id $(aws ec2 describe-addresses --query 'Addresses[?AssociationId==null].AllocationId' --output text)`
- cl-console / boss-console-oncall: `aws ec2 terminate-instances --region eu-west-1 --instance-ids $(aws ec2 describe-instances --region eu-west-1 --filters Name=tag:Name,Values`
- cl-domain / domain-name: `aws route53domains update-domain-nameservers --domain-name brightmugs.example --nameservers $(for ns in $NS; do echo "Name=$ns"; done) --que`
- cl-domain / domain-encrypt-db: `aws rds restore-db-instance-from-db-snapshot --db-instance-identifier crm-encrypted --db-snapshot-identifier crm-locked --vpc-security-group`
- cl-domain / boss-domain-padlock: `aws route53domains update-domain-nameservers --domain-name brightmugs.example --nameservers $(for ns in $NS; do echo "Name=$ns"; done) --que`
- cl-domain / learn example: `aws route53domains update-domain-nameservers --domain-name brightmugs.example --nameservers $(for ns in $NS; do echo "Name=$ns"; done) --que`
- cl-serverless / boss-svl-silent-refunds: `aws sns confirm-subscription --topic-arn arn:aws:sns:us-east-1:123456789012:finance --token $(grep -o 'Token=[0-9a-f]*' /var/mail/student | `
- secrets-vault / vault-policy: `vault token capabilities $(cat ~/shop/app-token) secret/data/billing/db`
- secrets-vault / vault-approle: `vault write auth/approle/login role_id=$(cat ~/ci/role-id) secret_id=$(cat ~/ci/secret-id)`
- secrets-vault / vault-approle: `vault write auth/approle/login role_id=$(cat ~/ci/role-id) secret_id=$(cat ~/ci/secret-id)`
- secrets-vault / boss-vault: `vault operator unseal $(awk 'NR==1 {print $4}' ~/vault-keys.txt)`
- secrets-vault / boss-vault: `vault operator unseal $(awk 'NR==2 {print $4}' ~/vault-keys.txt)`
- secrets-vault / boss-vault: `vault operator unseal $(awk 'NR==3 {print $4}' ~/vault-keys.txt)`
- secrets-vault / boss-vault: `vault login $(awk '/Root Token/ {print $4}' ~/vault-keys.txt)`
- finops / finops-waste: `aws ec2 release-address --allocation-id $(aws ec2 describe-addresses --query 'Addresses[0].AllocationId' --output text)`
- finops / finops-budget: `aws ec2 create-tags --resources $(aws ec2 describe-instances --filters Name=tag:Name,Values=tooling --query 'Reservations[0].Instances[0].In`
- finops / finops-budget: `aws budgets create-budget --account-id $(aws sts get-caller-identity --query Account --output text) --budget file://budget.json`
- finops / finops-budget: `aws budgets describe-budgets --account-id $(aws sts get-caller-identity --query Account --output text) --query 'Budgets[0].CalculatedSpend'`
- finops / boss-finops: `aws ec2 terminate-instances --instance-ids $(aws ec2 describe-instances --filters Name=tag:env,Values=loadtest --query 'Reservations[].Insta`
- prometheus-ui / promui-graph: `promtool query range --start=$(( $(date +%s) - 21600 )) --end=$(date +%s) --step=15m http://localhost:9090 'histogram_quantile(0.99, sum by `
- vault-ui / vui-init: `for i in 1 2 3; do vault operator unseal $(awk "/Unseal Key $i:/ {print \$NF}" ~/vault-keys.txt) > /dev/null; done`
- vault-ui / boss-vui-sealed: `for i in 1 2 3; do vault operator unseal $(awk "/Unseal Key $i:/ {print \$NF}" ~/vault-keys.txt) > /dev/null; done`
- github-ui / boss-ghui-friday: `gh run rerun $(gh run list -b alex/gift-cards -L 1 --json databaseId -q ".[0].databaseId") --failed`
- grafana-alerting / boss-ga-quiet: `curl -s -u admin:admin -X DELETE localhost:3000/api/alertmanager/grafana/api/v2/silence/$(curl -s -u admin:admin localhost:3000/api/alertman`
- k8s-debugging / dbg-copy: `kubectl debug $(kubectl get pod -l app=worker -o name) -it --copy-to=worker-debug --container=worker -- sh`
- k8s-debugging / boss-pod-wont-talk: `kubectl debug -it $(kubectl get pod -l app=checkout -o name | head -n 1) --image=busybox:1.37 --target=checkout`
- alertmanager-ui / am-silence-too-much: `amtool silence expire $(amtool silence query -q severity=critical)`
- gitlab-ui / glui-rollback: `glab api -X POST projects/:id/jobs/$(glab api projects/:id/deployments | jq '[.[] | select(.environment.name == "production")] | sort_by(.ii`
- ocp-admin / ocpa-next-minor: `oc patch installplan $(oc get installplan -n openshift-file-integrity -o jsonpath='{.items[?(@.spec.approved==false)].metadata.name}') -n op`
- landing-zone / drift: `aws ec2 replace-route --route-table-id $(aws ec2 describe-route-tables --filters Name=tag:Name,Values=landing-private --query 'RouteTables[0`
- landing-zone / drift: `aws ec2 replace-route --route-table-id $(aws ec2 describe-route-tables --filters Name=tag:Name,Values=landing-private --query 'RouteTables[0`
- three-tier / app: `aws elbv2 wait target-in-service --target-group-arn $(aws elbv2 describe-target-groups --names shop --query 'TargetGroups[0].TargetGroupArn'`
- three-tier / app: `curl -s $(terraform output -raw url)/db.txt`
- three-tier / alarms: `aws sns confirm-subscription --topic-arn arn:aws:sns:us-east-1:123456789012:shop-ops --token $(grep -o 'Token=[0-9a-f]*' /var/mail/student |`
- three-tier / gameday: `aws elbv2 modify-target-group --target-group-arn $(aws elbv2 describe-target-groups --names shop --query 'TargetGroups[0].TargetGroupArn' --`
- three-tier / gameday: `aws elbv2 describe-target-health --target-group-arn $(aws elbv2 describe-target-groups --names shop --query 'TargetGroups[0].TargetGroupArn'`
- three-tier / gameday: `curl -s $(terraform output -raw url)/db.txt`
- cloud-ops-sim / store-unhealthy: `aws elbv2 register-targets --target-group-arn $TG --targets $(aws ec2 describe-instances --filters Name=tag:Name,Values=store-1,store-2 --qu`
- cloud-ops-sim / store-unhealthy: `aws ec2 authorize-security-group-ingress --group-id $(aws ec2 describe-security-groups --group-names store-web --query 'SecurityGroups[0].Gr`
- cloud-ops-sim / store-unhealthy: `aws ec2 authorize-security-group-ingress --group-id $(aws ec2 describe-security-groups --group-names store-web --query 'SecurityGroups[0].Gr`
- cloud-ops-sim / store-unhealthy: `curl -s http://$(aws elbv2 describe-load-balancers --names store --query 'LoadBalancers[0].DNSName' --output text)`
- cloud-ops-sim / orders-db: `aws ec2 authorize-security-group-ingress --group-id $DBSG --protocol tcp --port 5432 --source-group $(aws ec2 describe-security-groups --gro`
- cloud-ops-sim / reports-restore: `PGPASSWORD=$(cat db-password) psql -q -h $(aws rds describe-db-instances --db-instance-identifier reports --query 'DBInstances[0].Endpoint.A`
- cloud-ops-sim / reports-restore: `PGPASSWORD=$(cat db-password) psql -q -h $(aws rds describe-db-instances --db-instance-identifier reports --query 'DBInstances[0].Endpoint.A`
- cloud-ops-sim / reports-restore: `aws rds restore-db-instance-from-db-snapshot --db-instance-identifier reports-restored --db-snapshot-identifier reports-before-cleanup --vpc`
- cloud-ops-sim / reports-restore: `PGPASSWORD=$(cat ~/db-password) psql -h $(aws rds describe-db-instances --db-instance-identifier reports-restored --query 'DBInstances[0].En`
- cloud-ops-sim / checkout-alarm: `aws sns confirm-subscription --topic-arn $TOPIC --token $(grep -o 'Token=[0-9a-f]*' /var/mail/student | tail -n 1 | cut -d= -f2) --query Sub`
- terraform-sim / batch-drift: `aws ec2 create-tags --resources $(aws ec2 describe-instances --filters Name=tag:Name,Values=batch-1 --query 'Reservations[0].Instances[0].In`
- terraform-sim / ledger-lifecycle: `aws ec2 create-tags --resources $(aws ec2 describe-instances --filters Name=tag:Name,Values=ledger-worker --query 'Reservations[0].Instances`

**SC1083** (2×): This { is literal. Check expression (missing ;/\n?) or quote it.

- git-basics / boss-lost-work: `git branch rescue HEAD@{2}`
- git-basics / boss-lost-work: `git branch rescue HEAD@{2}`

**SC1010** (1×): Use semicolon or linefeed before 'done' (or quote to make it literal).

- k8s-storage / cronjob: `kubectl create cronjob backup --image=busybox --schedule="*/5 * * * *" -- echo backup done`

**SC2155** (1×): Declare and assign separately to avoid masking return values.

- vault-ui / boss-vui-sealed: `export VAULT_TOKEN=$(awk '/Initial Root Token/ {print $NF}' ~/vault-keys.txt)`

**SC2038** (1×): Use 'find .. -print0 | xargs -0 ..' or 'find .. -exec .. +' to allow non-alphanumeric filenames.

- lfcs-sim / find-perms: `find /srv/shared -type f -perm -o+w | xargs sudo chmod o-w`

### info

**SC2086** (168×): Double quote to prevent globbing and word splitting.

- cl-vpc / vpc-public-private: `aws ec2 create-route --route-table-id $PUB_RT --destination-cidr-block 0.0.0.0/0 --gateway-id igw-05e5fd8729f283bf4`
- cl-vpc / vpc-public-private: `aws ec2 associate-route-table --route-table-id $PUB_RT --subnet-id subnet-0b52e5b899e262bea`
- cl-vpc / vpc-public-private: `aws ec2 associate-route-table --route-table-id $PRIV_RT --subnet-id subnet-009c71aefb242dc95`
- … and 165 more

**SC2317** (59×): Command appears to be unreachable. Check usage (or ignore if invoked indirectly).

- dbre-replication / dbre-standby: `ssh ubuntu@db2`
- dbre-replication / dbre-standby: `sudo systemctl stop postgresql`
- dbre-replication / dbre-standby: `sudo rm -rf /var/lib/postgresql/16/main`
- … and 56 more

**SC2016** (15×): Expressions don't expand in single quotes, use double quotes for that.

- cl-elb / asg-create: `aws autoscaling create-auto-scaling-group --auto-scaling-group-name web --launch-template LaunchTemplateName=web,Version='$Latest' --min-siz`
- pipeline-design-gitlab / gl-rules: `sed -i 's/^  environment: staging/  environment: staging\n  rules:\n    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH/' .gitlab-ci.yml`
- pipeline-design-gitlab / boss-release-day: `sed -i 's/web=$CI_REGISTRY_IMAGE:$CI_COMMIT_SHA /web=$CI_REGISTRY_IMAGE:$CI_COMMIT_SHORT_SHA /' .gitlab-ci.yml`
- … and 12 more

**SC2013** (2×): To read lines rather than words, pipe/redirect to a 'while read' loop.

- cl-serverless / svl-release-news: `for t in $(grep -o 'Token=[0-9a-f]*' /var/mail/student | cut -d= -f2); do aws sns confirm-subscription --topic-arn $TOPIC --token $t --query`
- mlflow-ui / mlflow-ui-cleanup: `for id in $(cat /tmp/typos); do curl -s -X POST $MLFLOW_TRACKING_URI/api/2.0/mlflow/runs/delete -d "{\"run_id\":\"$id\"}"; done`

**SC2009** (2×): Consider using pgrep instead of grepping ps output.

- processes / stubborn-worker: `ps aux | grep stuck`
- processes / learn example: `ps aux | grep cron`

**SC2103** (1×): Use a ( subshell ) to avoid having to cd back.

- linux-basics / learn example: `cd ..; pwd`

**SC2029** (1×): Note that, unescaped, this expands on the client side.

- support-assistant / rights: `pw=$(openssl rand -hex 16); ssh ubuntu@db1 "sudo -u postgres psql shop -c \"CREATE ROLE assistant LOGIN PASSWORD '$pw'\" -c 'GRANT SELECT ON`

## Cheatsheets

653 entries are shell commands, 193 are snippets (YAML, HCL, PromQL, LogQL, Dockerfile lines, UI paths). Each shell command ran on a fresh workstation with every pack loaded.

### Answered with a `opsipelago:` note (9)

- processes: `top` — opsipelago: top shows a single snapshot here (like top -bn1); press q is not needed
- images-dockerfile: `docker history IMAGE` — opsipelago: 'docker history' is a real command, but it is not simulated. Try: docker inspect IMAGE (the per-layer build records are not kept)
- troubleshooting: `docker stats --no-stream` — opsipelago: 'docker stats' is a real command, but it is not simulated. Try: docker ps
- performance: `top (keys P and M sort by CPU and memory)` — opsipelago: top shows a single snapshot here (like top -bn1); press q is not needed
- git-basics: `git add -p` — opsipelago: interactive staging (git add -p) is not simulated; stage whole files with git add <file>
- aws-fundamentals: `aws configure` — opsipelago: `aws configure` asks four questions; answer them with `aws configure set <name> <value>` (aws_access_key_id, aws_secret_access_key, region, output), or pipe the answers in.
- users-sudo: `sudo passwd alice` — opsipelago: passwords are not simulated (accounts here log in with SSH keys or sudo). passwd supports -l USER, -u USER and -S [USER].
- secrets-vault: `vault operator unseal` — opsipelago: `vault operator unseal` cannot prompt for the key here; pass it as an argument: vault operator unseal <key>
- storage-advanced: `sudo mount -t nfs nfs1:/srv/projects /mnt/projects` — opsipelago: mounting file systems is not simulated (mount with no arguments lists them)

### Starting with a word the simulator does not know (46)

Either a real command that is not simulated or a fragment (a flag, a subcommand) that leans on the entry above it.

- files-permissions: `go-w`
- files-permissions: `a+r`
- volumes-networks: `-v pgdata:/var/lib/postgresql/data`
- volumes-networks: `-v ./site:/usr/share/nginx/html:ro`
- volumes-networks: `inspect`
- systemd: `stop`
- systemd: `restart NAME`
- performance: `iostat / vmstat 1`
- k8s-workloads: `--show-labels`
- k8s-workloads: `undo deployment/web`
- k8s-services-config: `NAME.NAMESPACE.svc.cluster.local`
- k8s-storage: `pv`
- k8s-storage: `pvc`
- k8s-scheduling: `drain --ignore-daemonsets`
- k8s-scheduling: `uncordon NODE`
- k8s-ingress-netpol: `Exact`
- k8s-ingress-netpol: `describe netpol NAME`
- ci-github-actions: `actions/upload-artifact / download-artifact`
- deployment-strategies: `undo (--to-revision=N)`
- deployment-strategies: `resume deployment/x`
- aws-fundamentals: `list-attached-user-policies --user-name X`
- aws-fundamentals: `--region eu-west-1`
- terraform-basics: `state show ADDR`
- terraform-patterns: `state rm`
- ansible: `-b -m apt -a "name=htop"`
- ansible: `group_vars/web.yml`
- ansible: `ansible-galaxy init roles/web`
- incident-response: `expire ID`
- secrets-vault: `write auth/approle/role/NAME token_policies=…`
- kafka: `--config min.insync.replicas=2`
- finops: `--group-by Type=DIMENSION,Key=SERVICE`
- platform-crossplane: `providerconfig`
- platform-crossplane: `spec.forProvider`
- platform-crossplane: `claimNames`
- cert-manager: `dnsNames`
- cert-manager: `secretName`
- cert-manager: `issuerRef`
- gateway-api: `gatewayClassName`
- gateway-api: `parentRefs`
- gateway-api: `hostnames`
- cluster-maintenance: `uncordon NODE`
- cluster-maintenance: `upgrade apply v1.x.y`
- k8s-runtime-security: `'team' in object.metadata.labels`
- k8s-quotas: `defaultRequest / default / min / max`
- grafana-alerting: `-H 'X-Disable-Provenance: true'`
- sre-slos: `a > 14.4 * 0.001 and b > 14.4 * 0.001`

## Versions this content follows

What the simulated tools print, on a fresh workstation:

| Tool | Command | Prints |
|---|---|---|
| Workstation (Ubuntu-like, own name) | `grep ^NAME /etc/os-release` | NAME="Opsipelago Linux" |
| Kubernetes and kubectl | `kubectl version` | Client Version: v1.31.2 |
| Kustomize | `kustomize version` | v5.4.2 |
| Helm | `helm version --short` | v3.16.2+g13654a5 |
| Docker Engine | `docker --version` | Docker version 27.3.1, build ce12230 |
| Git | `git --version` | git version 2.43.0 |
| Bash | `bash --version` | GNU bash, version 5.2.21(1)-release (x86_64-pc-linux-gnu) |
| OpenSSL | `openssl version` | OpenSSL 3.0.13 30 Jan 2024 (Library: OpenSSL 3.0.13 30 Jan 2024) |
| jq | `jq --version` | jq-1.7.1 |
| Python | `python3 --version` | Python 3.12.7 |
| Node.js / npm | `node --version; npm --version` | v22.11.0<br>10.9.0 |
| AWS CLI | `aws --version` | aws-cli/2.22.2 Python/3.12.6 Linux/6.8.0-1015-aws exe/x86_64.ubuntu.24 |
| Terraform | `terraform version` | Terraform v1.9.8 |
| Packer | `packer version` | Packer v1.11.2 |
| Ansible | `ansible --version` | ansible [core 2.17.5] |
| Argo CD CLI | `argocd version --client` | argocd: v2.13.1+af54ef8 |
| Vault | `vault version` | Vault v1.18.1 (6e2fe2ab4d7b5bc3e4e0b1f3a67c7d3d1c95e8a0), built 2024-10-29T14:21:31Z |
| Istio (istioctl) | `istioctl version --remote=false` | 1.24.1 |
| cert-manager (cmctl) | `cmctl version --client` | Client Version: util.Version{GitVersion:"v1.16.2", GitCommit:"", GitTreeState:"", GoVersion:"go1.23.2", Compiler:"gc", Platform:"linux/amd64"} |
| Crossplane CLI | `crossplane --version` | Client Version: v1.18.0 |
| Prometheus (promtool) | `promtool --version` | promtool, version 3.0.1 (branch: HEAD, revision: f2b2c5b0a4b6e7e2) |
| Alertmanager (amtool) | `amtool --version` | amtool, version 0.27.0 (branch: HEAD, revision: 0aa3c2aad14cff039931923ab16b26b7481783b5) |
| Loki (logcli) | `logcli --version` | logcli, version 3.3.0 (branch: HEAD, revision: e2ecb8f1) |
| PostgreSQL (psql) | `psql --version` | psql (PostgreSQL) 16.4 (Ubuntu 16.4-0ubuntu0.24.04.1) |
| Kafka | `kafka-topics.sh --version` | 3.6.2 (Commit:a7f8f8b6b3e8ad4b) |
| Redis | `redis-cli --version` | redis-cli 7.0.15 |
| Trivy | `trivy --version` | Version: 0.56.2 |
| Syft | `syft version` | Version:       1.14.0 |
| Gitleaks | `gitleaks version` | 8.21.2 |
| GitHub CLI | `gh --version` | gh version 2.62.0 (2024-11-14) |
| GitLab CLI | `glab --version` | glab 1.48.0 (2024-10-17) |
| MLflow | `mlflow --version` | mlflow, version 2.17.2 |
| DVC | `dvc --version` | 3.56.0 |

Versions no command prints there, read from the simulator code:

| Tool | Version | Source |
|---|---|---|
| Terraform AWS provider | 5.72.1 | `src/sim/terraform/providers.ts` |
| Grafana | 11.3.0 | `src/sim/grafana/types.ts` |
| Falco | 0.39.2 | `src/sim/falco/defaults.ts` |
| nginx (Ubuntu package) | 1.24.0 | `src/sim/web/nginx.ts` |
| Ubuntu (servers reached by ssh) | 24.04.1 LTS | `src/sim/machines/ssh.ts` |
| containerd (cluster nodes) | 1.7.18 | `src/sim/kube/cluster.ts` |
| OpenShift Container Platform (`oc` and the cluster) | 4.22.3 | `src/sim/openshift/types.ts` |
| Kubernetes inside OpenShift | v1.35.2 | `src/sim/openshift/types.ts` |
| etcd | 3.5.15 | `src/sim/kube/nodes/tools.ts` |
| ingress-nginx controller | v1.11.3 | `src/sim/kube/cluster.ts` |
| Gateway API (Envoy Gateway) | v1.2.1 | `src/sim/gateway/kinds.ts` |
| Envoy proxy | v1.32.1 | `src/sim/gateway/kinds.ts` |
| Headlamp | 0.36.0 | `src/sim/headlamp/chart.ts` |
| Chaos Mesh | v2.7.0 | `src/sim/kube/chaos.ts` |
| cosign | v2.4.1 | `src/sim/security/cosign.ts` |
| pgAdmin 4 (server mode) | 8.14 | `src/sim/pgadmin/types.ts` |
| Kafbat UI (Kafka UI) | 1.4.2 | `src/sim/kafka/ui/service.ts` |
| vLLM (scripted replies) | 0.35.0 | `src/sim/llm/api.ts` |
| KEDA | 2.20.2 | `src/sim/keda/index.ts` |
| NVIDIA device plugin (simulated GPUs) | v0.20.2 | `src/sim/kube/gpu.ts` |
| pgvector | 0.6.0 | `src/sim/pg/extensions.ts` |
| psycopg (in notebooks; a small part) | 3.2.3 | `src/py/psycopg.ts` |
| Amazon RDS for PostgreSQL engines | 17.2, 16.6, 16.4, 16.3, 15.10 | `src/sim/aws/rds.ts` |
| boto3 (in Lambda functions) | 1.34.145 | `src/sim/aws/lambdart.ts` |
