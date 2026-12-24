/**
 * Sandbox presets: ready-made machines to explore freely, without a mission. Each is a starting state
 * built the same way as a mission's (`initialState`), plus a few lines telling the learner what to try.
 */
import type { InitialStateSpec } from './types';

export interface SandboxPreset {
  id: string;
  title: string;
  icon: string;
  /** One line under the picker. */
  summary: string;
  /** Printed under the terminal banner: what is running and what to try. */
  tips: string[];
  spec: InitialStateSpec;
}

const SHOP_SERIES: NonNullable<InitialStateSpec['observability']>['series'] = [
  { name: 'up', labels: { job: 'apps', instance: 'checkout:8080' }, type: 'gauge', value: 1 },
  { name: 'up', labels: { job: 'apps', instance: 'catalog:8080' }, type: 'gauge', value: 1 },
  { name: 'up', labels: { job: 'apps', instance: 'payments:8080' }, type: 'gauge', value: 1 },
  { name: 'http_requests_total', labels: { service: 'checkout', status: '200' }, type: 'counter', rate: 40 },
  { name: 'http_requests_total', labels: { service: 'checkout', status: '500' }, type: 'counter', rate: 2 },
  { name: 'http_requests_total', labels: { service: 'catalog', status: '200' }, type: 'counter', rate: 120 },
  { name: 'http_requests_total', labels: { service: 'catalog', status: '404' }, type: 'counter', rate: 6 },
  { name: 'http_requests_total', labels: { service: 'payments', status: '200' }, type: 'counter', rate: 18 },
  { name: 'http_requests_total', labels: { service: 'payments', status: '503' }, type: 'counter', rate: 4 },
  { name: 'http_request_duration_seconds', labels: { service: 'checkout' }, type: 'histogram', rate: 42, latency: { p50: 0.12, p99: 0.9 } },
];

const ALERT_RULES = `groups:
  - name: shop
    rules:
      - alert: HighErrorRate
        expr: sum by (service) (rate(http_requests_total{status=~"5.."}[5m])) / sum by (service) (rate(http_requests_total[5m])) > 0.05
        for: 10m
        labels:
          severity: page
        annotations:
          summary: "{{ $labels.service }} answers more than 5% errors"
`;

const SHOP_DEPLOYMENT = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: shop
  labels: { app: shop }
spec:
  replicas: 2
  selector:
    matchLabels: { app: shop }
  template:
    metadata:
      labels: { app: shop }
    spec:
      containers:
      - name: shop
        image: ghcr.io/acme/shop:1.0
        ports:
        - containerPort: 8080
`;

const SHOP_SERVICE = `apiVersion: v1
kind: Service
metadata:
  name: shop
spec:
  selector: { app: shop }
  ports:
  - port: 80
    targetPort: 8080
`;

const SHOP_NS = 'apiVersion: v1\nkind: Namespace\nmetadata:\n  name: shop\n---\n';

const WORKER = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: worker
  namespace: shop
  labels: { app: worker }
spec:
  replicas: 1
  selector:
    matchLabels: { app: worker }
  template:
    metadata:
      labels: { app: worker }
    spec:
      containers:
      - name: worker
        image: ghcr.io/acme/worker:1.4
`;

const GITLAB_CI = `stages: [test, build, staging, production]

unit-tests:
  stage: test
  image: node:22-alpine
  script:
    - npm ci
    - npm test
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
    - if: $CI_COMMIT_BRANCH =~ /^release\\//

build-image:
  stage: build
  image: docker:27
  services: [docker:27-dind]
  script:
    - echo "$CI_REGISTRY_PASSWORD" | docker login $CI_REGISTRY -u $CI_REGISTRY_USER --password-stdin
    - docker build -t $CI_REGISTRY_IMAGE:$(cat VERSION) .
    - docker push $CI_REGISTRY_IMAGE:$(cat VERSION)
  rules:
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
    - if: $CI_COMMIT_BRANCH =~ /^release\\//

deploy_staging:
  stage: staging
  image: bitnami/kubectl:1.31
  script:
    - kubectl set image deployment/web web=$CI_REGISTRY_IMAGE:$(cat VERSION) -n staging
  environment:
    name: staging
    url: https://staging.acme.example
  rules:
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH

deploy_production:
  stage: production
  image: bitnami/kubectl:1.31
  script:
    - kubectl set image deployment/web web=$CI_REGISTRY_IMAGE:$(cat VERSION) -n production
  environment:
    name: production
    url: https://www.acme.example
  rules:
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH || $CI_COMMIT_BRANCH =~ /^release\\//
      when: manual
      allow_failure: true
`;

const GITLAB_MANIFESTS = `apiVersion: v1
kind: Namespace
metadata:
  name: staging
---
apiVersion: v1
kind: Namespace
metadata:
  name: production
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  namespace: staging
  labels: { app: web }
spec:
  replicas: 1
  selector:
    matchLabels: { app: web }
  template:
    metadata:
      labels: { app: web }
    spec:
      containers:
      - name: web
        image: registry.gitlab.com/acme/web:1.4.0
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  namespace: production
  labels: { app: web }
spec:
  replicas: 2
  selector:
    matchLabels: { app: web }
  template:
    metadata:
      labels: { app: web }
    spec:
      containers:
      - name: web
        image: registry.gitlab.com/acme/web:1.4.0
---
apiVersion: v1
kind: Service
metadata:
  name: web
  namespace: production
spec:
  selector: { app: web }
  ports:
  - port: 80
`;

/** What the search preset's table holds. */
const NOTES = `The disk of a server is full: find the largest folders with du and clean old logs.
Free space on the root filesystem by removing unused packages and journal files.
A certificate has expired: renew it with certbot and reload nginx.
HTTPS shows a padlock warning because the chain is missing an intermediate certificate.
A pod is in CrashLoopBackOff: read the logs of the previous container first.
The container was killed for using too much memory: raise its limit or fix the leak.
An image cannot be pulled: check the tag, the registry and the pull secret.
A query is slow: look at its plan and add an index on the column it filters by.
Too many connections to the database: put a pooler in front of it.
Restore a deleted table from last night's backup into a second database.
The replica is behind the primary: look at the replication slot and the network.
Undo the last commit without losing the work in it.
A merge conflict: open the file, keep the right lines, add it and continue.
Roll a bad release back to the version before it and tell the team.
Nobody can log in over SSH after a change to the firewall rules.
A user is locked out: reset the password and check the group.
The name of the site resolves to the old address: wait for the TTL or lower it next time.
Alerts fire at night for a job that is allowed to fail: change the rule, not the pager.
The bill of the cloud account doubled: look for machines nobody stopped.
A cron job did not run because the server was asleep at that time.
`;

export const SANDBOX_PRESETS: SandboxPreset[] = [
  {
    id: 'linux',
    title: 'Linux + Docker',
    icon: '🐧',
    summary: 'A plain workstation. Every tool is there: docker, git, kubectl (a kind cluster), apt, terraform...',
    tips: ['Try: \x1b[1mdocker run -d --name web -p 8080:80 nginx\x1b[0m then \x1b[1mcurl localhost:8080\x1b[0m.'],
    spec: {},
  },
  {
    id: 'observability',
    title: 'Prometheus + Grafana',
    icon: '🔭',
    summary: 'Prometheus, Alertmanager, Loki and Tempo (traces through an OpenTelemetry Collector) watching a small shop (one alert firing), Grafana with all three data sources.',
    tips: [
      'Running: prometheus (:9090), alertmanager (:9093), loki (:3100), tempo (:3200), otelcol-contrib (:4317), grafana-server (:3000), webhook-receiver (:9000, logs to /var/log/webhook-receiver/requests.log).',
      'Open \x1b[1m🌐 Browser\x1b[0m above: 📈 Prometheus, and 📊 Grafana (user \x1b[1madmin\x1b[0m, password \x1b[1madmin\x1b[0m).',
      "Try: \x1b[1mpromtool query instant http://localhost:9090 'sum by (service) (rate(http_requests_total[5m]))'\x1b[0m, \x1b[1mamtool alert query\x1b[0m, \x1b[1mlogcli query '{app=\"checkout\"}'\x1b[0m.",
    ],
    spec: {
      observability: {
        series: SHOP_SERIES,
        rules: { '/etc/prometheus/rules/shop.yml': ALERT_RULES },
        firingSince: 1,
        logs: [
          {
            labels: { app: 'checkout', env: 'prod' },
            repeat: {
              every: 7,
              from: -3600,
              lines: [
                '{"level":"info","msg":"order placed","order":"A-{n}","ms":118}',
                '{"level":"error","msg":"payment failed","order":"A-{n}","status":503,"upstream":"payments"}',
                '{"level":"info","msg":"order placed","order":"A-{n}","ms":97}',
              ],
            },
          },
          { labels: { app: 'catalog', env: 'prod' }, repeat: { every: 3, from: -3600, lines: ['level=info msg="cache hit" sku=SKU-{n}'] } },
        ],
        collector: true,
        traces: [
          {
            every: 7,
            from: -3600,
            root: {
              service: 'frontend',
              name: 'POST /api/checkout',
              ms: 3,
              attrs: { 'http.request.method': 'POST', 'http.route': '/api/checkout', 'http.response.status_code': 200 },
              children: [
                {
                  service: 'checkout',
                  name: 'PlaceOrder',
                  ms: 4,
                  children: [
                    { service: 'inventory', name: 'ReserveStock', ms: 8 },
                    { id: 'charge', service: 'payments', name: 'POST /charge', ms: 40, attrs: { 'http.route': '/charge', 'http.response.status_code': 200 } },
                  ],
                },
              ],
            },
            phases: [{ nth: 3, spans: { charge: { ms: 900, error: 'upstream connect error', attrs: { 'http.response.status_code': 503 } } } }],
          },
        ],
      },
      grafana: {
        datasources: [
          { name: 'Prometheus', uid: 'prom', url: 'http://localhost:9090', isDefault: true },
          { name: 'Loki', uid: 'loki', type: 'loki', url: 'http://localhost:3100' },
          { name: 'Tempo', uid: 'tempo', type: 'tempo', url: 'http://localhost:3200' },
        ],
        webhookReceiver: true,
      },
    },
  },
  {
    id: 'aws',
    title: 'AWS account',
    icon: '☁️',
    summary: 'A mock AWS account (us-east-1) for the aws CLI, Terraform and the AWS Console. Everything is billed, in pretend dollars.',
    tips: [
      'The CLI is configured as the IAM user \x1b[1mstudent\x1b[0m: try \x1b[1maws sts get-caller-identity\x1b[0m, \x1b[1maws ec2 describe-images --owners amazon\x1b[0m.',
      'Open \x1b[1m🌐 Browser\x1b[0m above → ☁️ AWS Console, press \x1b[1mFill in\x1b[0m and sign in. Clicks and commands change the same account.',
      'The domain \x1b[1mbrightmugs.example\x1b[0m is registered in this account, for practising with Route 53 and certificates.',
      'Terraform works too: write a main.tf with the aws provider, then \x1b[1mterraform init\x1b[0m and \x1b[1mterraform apply\x1b[0m.',
    ],
    spec: { aws: { domains: [{ name: 'brightmugs.example' }] } },
  },
  {
    id: 'argocd',
    title: 'Kubernetes + Argo CD',
    icon: '⛵',
    summary: 'A kind cluster with Argo CD installed and a Git repository of manifests to deploy.',
    tips: [
      'Manifests: \x1b[1mhttps://github.com/acme/gitops.git\x1b[0m (path \x1b[1mapps/shop\x1b[0m). The argocd CLI is logged in.',
      'For the web UI: \x1b[1mkubectl port-forward svc/argocd-server -n argocd 8080:443\x1b[0m, then \x1b[1m🌐 Browser\x1b[0m → ⛵ Argo CD.',
      "Log in as \x1b[1madmin\x1b[0m; the password: \x1b[1mkubectl -n argocd get secret argocd-initial-admin-secret -o jsonpath='{.data.password}' | base64 -d\x1b[0m",
    ],
    spec: {
      argocd: true,
      gitHosted: [{ url: 'https://github.com/acme/gitops.git', message: 'Add shop manifests', files: { 'apps/shop/deployment.yaml': SHOP_DEPLOYMENT, 'apps/shop/service.yaml': SHOP_SERVICE } }],
      kubeImages: { 'ghcr.io/acme/shop:*': { listen: [8080], http: { '/': { body: 'shop {tag}\n' } } } },
      registryImages: ['ghcr.io/acme/shop:1.0', 'ghcr.io/acme/shop:1.1'],
    },
  },
  {
    id: 'headlamp',
    title: 'Kubernetes + Headlamp',
    icon: '🔦',
    summary: 'A kind cluster with a small shop (one pod crashing) and Headlamp, a Kubernetes web UI, installed with Helm.',
    tips: [
      'Headlamp runs in \x1b[1mkube-system\x1b[0m: \x1b[1mkubectl port-forward -n kube-system svc/my-headlamp 8080:80\x1b[0m, then \x1b[1m🌐 Browser\x1b[0m → 🔦 Headlamp.',
      'Sign in with a token: \x1b[1mkubectl create token my-headlamp -n kube-system\x1b[0m (copy it, paste it in the browser).',
      'The shop runs in namespace \x1b[1mshop\x1b[0m. One deployment is crash-looping: find out why, in the UI or with kubectl.',
    ],
    spec: {
      kubeImages: {
        'ghcr.io/acme/shop:*': { listen: [8080], http: { '/': { body: 'shop {tag}\n' } } },
        'ghcr.io/acme/worker:1.4': { logs: ['worker starting', 'connecting to redis at redis:6379', 'FATAL: dial tcp: lookup redis on 10.96.0.10:53: no such host'], exitCode: 1 },
      },
      registryImages: ['ghcr.io/acme/shop:1.0'],
      kubeManifests: SHOP_NS + SHOP_DEPLOYMENT.replace('metadata:\n  name: shop\n', 'metadata:\n  name: shop\n  namespace: shop\n') + '---\n' + SHOP_SERVICE.replace('metadata:\n  name: shop\n', 'metadata:\n  name: shop\n  namespace: shop\n') + '---\n' + WORKER,
      setup: ['helm repo add headlamp https://kubernetes-sigs.github.io/headlamp/', 'helm install my-headlamp headlamp/headlamp --namespace kube-system', 'sleep 120'],
    },
  },
  {
    id: 'vault',
    title: 'HashiCorp Vault',
    icon: '🔐',
    summary: 'A Vault server (initialized and unsealed) with a KV engine, a few secrets, a read-only policy and a userpass login.',
    tips: [
      'The CLI is signed in as root (\x1b[1mVAULT_ADDR\x1b[0m, \x1b[1mVAULT_TOKEN\x1b[0m): try \x1b[1mvault kv list secret/shop\x1b[0m, \x1b[1mvault policy read shop-read\x1b[0m.',
      'Open \x1b[1m🌐 Browser\x1b[0m above → 🔐 Vault. Sign in with the token (\x1b[1mecho $VAULT_TOKEN\x1b[0m), or as \x1b[1mana\x1b[0m / \x1b[1mreadonly-pw\x1b[0m (Username) to see what a reader sees.',
      'The unseal keys are in \x1b[1m~/vault-keys.txt\x1b[0m: seal it (\x1b[1mvault operator seal\x1b[0m) and unseal it again in the browser.',
    ],
    spec: {
      vault: { servers: [{ addr: 'vault.internal:8200', sealed: false, env: 'token', keysFile: '/home/student/vault-keys.txt' }] },
      setup: [
        'vault secrets enable -path=secret kv-v2',
        'vault kv put secret/shop/db username=shop password=Sh0p-db-2026',
        'vault kv put secret/shop/db username=shop password=Sh0p-db-2027',
        'vault kv put secret/shop/stripe api_key=sk_test_not_a_real_key',
        'vault kv put secret/billing/smtp user=billing password=smtp-pass',
        `printf 'path "secret/data/shop/*" {\n  capabilities = ["read"]\n}\npath "secret/metadata/shop/*" {\n  capabilities = ["read", "list"]\n}\n' > /tmp/shop-read.hcl`,
        'vault policy write shop-read /tmp/shop-read.hcl',
        'vault auth enable userpass',
        'vault write auth/userpass/users/ana password=readonly-pw token_policies=shop-read',
        'rm /tmp/shop-read.hcl',
      ],
    },
  },
  {
    id: 'github',
    title: 'GitHub pull requests',
    icon: '🔀',
    summary: 'A shop repository on GitHub with CI on pull requests, a protected main branch and a teammate’s pull request whose test fails.',
    tips: [
      'The repository is cloned in \x1b[1m~/shop\x1b[0m. Try \x1b[1mgh pr list\x1b[0m, \x1b[1mgh pr checks 1\x1b[0m, \x1b[1mgh pr diff 1\x1b[0m.',
      'Open \x1b[1m🌐 Browser\x1b[0m above → 🔀 GitHub: review alex’s pull request, read the failing job’s log, look at Settings → Branches.',
      'main is protected (a pull request, 1 approval and the \x1b[1mtest\x1b[0m check): push a branch, open a pull request, and watch the merge box.',
    ],
    spec: {
      gitHosted: [
        {
          url: 'https://github.com/acme/shop.git',
          message: 'Initial shop',
          files: {
            'package.json': '{\n  "name": "shop",\n  "version": "1.0.0",\n  "scripts": { "test": "jest" }\n}\n',
            'package-lock.json': '{ "name": "shop", "lockfileVersion": 3 }\n',
            'src/cart.js': 'export function total(price, discount) {\n  return price - price * discount;\n}\n',
            'src/cart.test.js': "import { total } from './cart';\ntest('applies a 10% discount', () => expect(total(100, 0.1)).toBe(90));\n",
            'README.md': '# Acme Shop\n\nThe cart and checkout of the Acme shop.\n\nRun the tests with `npm test`.\n',
            '.github/workflows/ci.yml':
              'name: CI\non:\n  pull_request:\n  push:\n    branches: [main]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v6\n      - uses: actions/setup-node@v6\n        with:\n          node-version: 22\n      - run: npm ci\n      - run: npm test\n',
          },
          branches: [
            {
              name: 'alex/round-totals',
              files: { 'src/cart.js': 'export function total(price, discount) {\n  return Math.round(price + price * discount);\n}\n' },
              message: 'Round cart totals',
              author: 'alex-dev',
            },
          ],
        },
      ],
      projects: {
        shop: {
          tests: [
            { suite: 'src/cart.test.js', name: 'cart › applies a 10% discount', file: 'src/cart.js', regex: 'price - price \\* discount', failure: 'expect(received).toBe(expected) // Object.is equality\n\nExpected: 90\nReceived: 110' },
          ],
        },
      },
      branchProtection: { 'https://github.com/acme/shop.git': { main: { requiredApprovals: 1, requiredChecks: ['test'], dismissStaleReviews: true } } },
      pullRequests: {
        'https://github.com/acme/shop.git': [
          { title: 'Round cart totals', head: 'alex/round-totals', author: 'alex-dev', body: 'Totals like 89.99999 look odd on the receipt, so this rounds them.\n\nI could not run the tests locally.', reviewers: ['student'], labels: ['cart'], ageMinutes: 40 },
        ],
      },
      setup: ['git clone -q https://github.com/acme/shop.git'],
      cwd: '/home/student/shop',
    },
  },
  {
    id: 'gitlab',
    title: 'GitLab pipelines',
    icon: '⛓️',
    summary: 'A web project on GitLab: a teammate’s red merge request, staging deployed by every push to main, and a production job that waits for you.',
    tips: [
      'The project is cloned in \x1b[1m~/web\x1b[0m. Try \x1b[1mglab mr list\x1b[0m, \x1b[1mglab ci status\x1b[0m, \x1b[1mglab api projects/:id/environments\x1b[0m.',
      'Open \x1b[1m🌐 Browser\x1b[0m above → ⛓️ GitLab: read the failing job of merge request !1, then press ▶ on deploy_production in main’s pipeline.',
      'Settings holds the CI/CD variables, the runners’ tags, the protected branches and “Pipelines must succeed”.',
    ],
    spec: {
      gitHosted: [
        {
          url: 'https://gitlab.com/acme/web.git',
          message: 'Initial web',
          files: {
            VERSION: '1.4.0\n',
            'package.json': '{\n  "name": "web",\n  "version": "1.4.0",\n  "scripts": { "test": "jest" }\n}\n',
            'package-lock.json': '{ "name": "web", "lockfileVersion": 3 }\n',
            'src/total.js': 'export function total(price, discount) {\n  return price - price * discount;\n}\n',
            'src/total.test.js': "import { total } from './total';\ntest('takes 10% off', () => expect(total(100, 0.1)).toBe(90));\n",
            Dockerfile: 'FROM nginx:1.27-alpine\nCOPY src/ /usr/share/nginx/html/\n',
            'README.md': '# Acme web\n\nEvery push to `main` goes to staging. Production is one click: `deploy_production` in the pipeline.\n',
            '.gitlab-ci.yml': GITLAB_CI,
          },
          branches: [{ name: 'alex/round-totals', files: { 'src/total.js': 'export function total(price, discount) {\n  return Math.round((price + price * discount) * 100) / 100;\n}\n' }, message: 'Round totals to whole cents', author: 'alex-dev' }],
        },
      ],
      projects: {
        web: { tests: [{ suite: 'src/total.test.js', name: 'takes 10% off', file: 'src/total.js', regex: 'price - price \\* discount', failure: 'expect(received).toBe(expected) // Object.is equality\n\nExpected: 90\nReceived: 110' }] },
      },
      forge: { 'https://gitlab.com/acme/web.git': { variables: { KUBECONFIG: { value: 'apiVersion: v1\nkind: Config\nclusters:\n- name: acme\n', file: true, protected: true } } } },
      pullRequests: { 'https://gitlab.com/acme/web.git': [{ title: 'Round totals to whole cents', head: 'alex/round-totals', author: 'alex-dev', body: 'Totals such as 89.99999 look odd on the receipt.', reviewers: ['student'], ageMinutes: 90 }] },
      registryImages: ['registry.gitlab.com/acme/web:1.4.0'],
      kubeImages: { 'registry.gitlab.com/acme/web:*': { listen: [80], http: { '/': { body: 'acme web {tag}\n' } } } },
      kubeManifests: GITLAB_MANIFESTS,
      setup: [
        'git clone -q https://gitlab.com/acme/web.git',
        'cd web',
        'git commit -q --allow-empty -m "Release 1.4.0"',
        'git push -q',
        'sleep 180',
        'glab ci trigger deploy_production',
        'sleep 7200',
        'echo 1.5.0 > VERSION',
        'git commit -qam "Release 1.5.0"',
        'git push -q',
        'sleep 900',
      ],
      cwd: '/home/student/web',
    },
  },
  {
    id: 'jenkins',
    title: 'Jenkins pipelines',
    icon: '🏗️',
    summary: 'A Jenkins controller with one Linux agent, a multibranch pipeline for the shop repository and a parameterised deploy job.',
    tips: [
      'The CLI is ready: \x1b[1mjava -jar ~/jenkins-cli.jar list-jobs\x1b[0m, \x1b[1m… console shop/main\x1b[0m, \x1b[1m… build deploy -s -p ENV=prod\x1b[0m.',
      'Check a Jenkinsfile before pushing it: \x1b[1mjava -jar ~/jenkins-cli.jar declarative-linter < Jenkinsfile\x1b[0m.',
      'The REST API answers curl: \x1b[1mcurl -s -u $JENKINS_USER_ID:$JENKINS_API_TOKEN ${JENKINS_URL}api/json | jq\x1b[0m. Push a branch from ~/shop and watch shop/<branch> appear.',
      'Or open \x1b[1m🌐 Browser → Jenkins\x1b[0m (admin / lab-password): stage view, console output, nodes and credentials.',
    ],
    spec: {
      gitHosted: [
        {
          url: 'https://github.com/acme/shop.git',
          message: 'Initial shop',
          files: {
            'package.json': '{\n  "name": "shop",\n  "version": "1.0.0",\n  "scripts": { "test": "jest" }\n}\n',
            'package-lock.json': '{ "name": "shop", "lockfileVersion": 3 }\n',
            'src/cart.js': 'export function total(price, discount) {\n  return price - price * discount;\n}\n',
            'src/cart.test.js': "import { total } from './cart';\ntest('applies a 10% discount', () => expect(total(100, 0.1)).toBe(90));\n",
            'README.md': '# Acme Shop\n\nThe cart and checkout of the Acme shop.\n\nRun the tests with `npm test`.\n',
            Jenkinsfile:
              "pipeline {\n  agent { label 'linux' }\n  tools { nodejs 'node-22' }\n  options { timeout(time: 10, unit: 'MINUTES') }\n  stages {\n    stage('Install') {\n      steps { sh 'npm ci' }\n    }\n    stage('Test') {\n      steps { sh 'npm test' }\n    }\n    stage('Publish') {\n      when { branch 'main' }\n      steps { echo \"Would publish shop ${env.GIT_COMMIT.take(7)}\" }\n    }\n  }\n  post {\n    failure { echo 'Tests failed: read the Test stage above.' }\n  }\n}\n",
          },
        },
      ],
      projects: {
        shop: {
          tests: [
            { suite: 'src/cart.test.js', name: 'cart › applies a 10% discount', file: 'src/cart.js', regex: 'price - price \\* discount', failure: 'expect(received).toBe(expected) // Object.is equality\n\nExpected: 90\nReceived: 110' },
          ],
        },
      },
      jenkins: {
        builtInExecutors: 0,
        agents: [{ name: 'agent-1', labels: ['linux', 'node'], executors: 2, node: '22' }],
        credentials: [{ kind: 'secretText', id: 'deploy-token', description: 'Deploy API token', secret: 'dpl_7f3a9c2e5b81d046' }],
        jobs: [
          { name: 'shop', type: 'multibranch', repo: 'https://github.com/acme/shop.git', description: 'Builds every branch and pull request of acme/shop.' },
          {
            name: 'deploy',
            description: 'Deploys a version of the shop.',
            script:
              "pipeline {\n  agent { label 'linux' }\n  parameters {\n    choice(name: 'ENV', choices: ['staging', 'prod'], description: 'Where to deploy')\n    string(name: 'VERSION', defaultValue: 'latest', description: 'Image tag')\n  }\n  environment { TOKEN = credentials('deploy-token') }\n  stages {\n    stage('Deploy') {\n      steps {\n        sh 'echo \"Deploying shop:$VERSION to $ENV with token $TOKEN\"'\n      }\n    }\n  }\n}\n",
            builds: 1,
          },
        ],
      },
      setup: ['git clone -q https://github.com/acme/shop.git'],
      cwd: '/home/student/shop',
    },
  },
  {
    id: 'mlflow',
    title: 'MLflow tracking server',
    icon: '🧪',
    summary: 'A team MLflow tracking server with a churn experiment (five runs) and a registered model with a @champion alias.',
    tips: [
      'The project is in \x1b[1m~/churn\x1b[0m: edit \x1b[1mparams.yaml\x1b[0m and run \x1b[1mpython3 train.py\x1b[0m to log another run (MLFLOW_TRACKING_URI is set).',
      'Try \x1b[1mmlflow runs list --experiment-id 1\x1b[0m, or the REST API: \x1b[1mcurl -s $MLFLOW_TRACKING_URI/api/2.0/mlflow/registered-models/get?name=churn | jq\x1b[0m.',
      'Open \x1b[1m🌐 Browser\x1b[0m above → 🧪 MLflow: sort and filter the runs, compare two, register a model and move its aliases.',
    ],
    spec: {
      cwd: '/home/student/churn',
      env: { MLFLOW_TRACKING_URI: 'http://mlflow.internal:5000' },
      datasets: [{ path: '/home/student/churn/data/churn.csv', rows: 200 }],
      mlflow: { servers: ['mlflow.internal:5000'] },
      files: {
        '/home/student/churn/train.py':
          'import mlflow\nimport mlflow.sklearn\nimport pandas as pd\nimport yaml\nfrom sklearn.linear_model import LogisticRegression\nfrom sklearn.metrics import accuracy_score, f1_score\nfrom sklearn.model_selection import train_test_split\n\nparams = yaml.safe_load(open("params.yaml"))["train"]\n\ndf = pd.read_csv("data/churn.csv")\nX = df.drop(columns=["customer_id", "churned"])\ny = df["churned"]\nX_train, X_test, y_train, y_test = train_test_split(X, y, test_size=0.25, random_state=42)\n\nmlflow.set_experiment("churn")\nwith mlflow.start_run():\n    model = LogisticRegression(C=params["C"], max_iter=params["max_iter"])\n    model.fit(X_train, y_train)\n    pred = model.predict(X_test)\n    acc = accuracy_score(y_test, pred)\n    f1 = f1_score(y_test, pred)\n\n    mlflow.log_params(params)\n    mlflow.log_metrics({"accuracy": acc, "f1": f1})\n    mlflow.sklearn.log_model(model, "model", registered_model_name="churn")\n    print(f"accuracy={acc:.4f} f1={f1:.4f}")\n',
        '/home/student/churn/params.yaml': 'train:\n  C: 1.0\n  max_iter: 200\n',
      },
      setup: [
        ...['0.01', '0.1', '1.0', '0.3', '0.001'].map((c) => `printf 'train:\\n  C: ${c}\\n  max_iter: 200\\n' > params.yaml && python3 train.py > /dev/null 2>&1`),
        "printf 'train:\\n  C: 1.0\\n  max_iter: 200\\n' > params.yaml",
        `curl -s -X POST $MLFLOW_TRACKING_URI/api/2.0/mlflow/registered-models/alias -d '{"name":"churn","alias":"champion","version":"3"}' > /dev/null`,
      ],
    },
  },
  {
    id: 'llm',
    title: 'LLM server (vLLM, scripted replies)',
    icon: '💬',
    summary: 'A simulated vLLM server on port 8000 with a model whose replies are written in a file: no neural network runs. Token counts, limits, temperature, JSON schemas and metrics follow the rules of the real server.',
    tips: [
      'Ask it: \x1b[1m./ask.sh "What is a pod?"\x1b[0m. The other scripted topics are in \x1b[1m/srv/models/lab/replies.yaml\x1b[0m; add your own replies there and ask again.',
      `Count tokens: \x1b[1mcurl -s localhost:8000/tokenize -H 'Content-Type: application/json' -d '{"prompt": "How long is this?"}' | jq\x1b[0m.`,
      'Watch it work: \x1b[1mcurl -s localhost:8000/metrics | grep tokens\x1b[0m and \x1b[1mdocker logs llm\x1b[0m.',
    ],
    spec: {
      files: {
        '/srv/models/lab/config.json': '{"architectures": ["ScriptedForCausalLM"], "model_type": "scripted", "max_position_embeddings": 4096}\n',
        '/srv/models/lab/replies.yaml':
          '# Scripted replies: the model answers only what is written here.\n# ask = words of the question (a|b = either), needs = words that must be in the prompt, p = how likely the reply is,\n# data = the same reply as fields, for requests with a response_format.\nreplies:\n  - ask: [pod]\n    say:\n      - { text: "A pod is the smallest thing Kubernetes runs: one or more containers that share an address and volumes.", p: 7, data: { topic: kubernetes, term: pod } }\n      - { text: "Think of a pod as a wrapper around your container that Kubernetes can start, stop and replace.", p: 3, data: { topic: kubernetes, term: pod } }\n  - ask: [container]\n    say:\n      - { text: "A container is a process with its own view of files, network and users, started from an image.", p: 7, data: { topic: docker, term: container } }\n      - { text: "A container packs a program with everything it needs, so it runs the same everywhere.", p: 4, data: { topic: docker, term: container } }\n  - ask: [on call|on-call]\n    say:\n      - { text: "Being on call means you answer when production needs a person, and you hand over what you learned.", p: 1, data: { topic: operations, term: on call } }\n',
        '/home/student/ask.sh': {
          mode: '755',
          content:
            '#!/bin/bash\n# ./ask.sh "question" [temperature]\njq -n --arg q "$1" --argjson t "${2:-0.7}" \'{model: "lab", messages: [{role: "user", content: $q}], temperature: $t}\' |\n  curl -s localhost:8000/v1/chat/completions -H \'Content-Type: application/json\' -d @- |\n  jq -r \'.choices[0].message.content // .error.message\'\n',
        },
      },
      setup: ['docker run -d --name llm -p 8000:8000 -v /srv/models/lab:/models/lab vllm/vllm-openai-cpu:v0.35.0-x86_64 /models/lab --served-model-name lab > /dev/null 2>&1'],
    },
  },
  {
    id: 'search',
    title: 'Search by meaning (pgvector and embeddings)',
    icon: '🧭',
    summary: 'PostgreSQL with pgvector on db1, twenty runbook notes in a table, and a simulated vLLM server that turns text into vectors. No neural network runs: the vectors come from a small classical method over word lists, and the distances are really computed.',
    tips: [
      'Search: \x1b[1m./search.sh "no room left on the drive"\x1b[0m finds the notes about a full disk, which use other words. What means the same is listed in \x1b[1m/srv/models/words/words.yaml\x1b[0m; the model knows nothing else.',
      'Open the database: \x1b[1mpsql -h db1 -U app docs\x1b[0m (the password is in ~/.pgpass). \x1b[1m\\d notes\x1b[0m shows the vector column; \x1b[1m<=>\x1b[0m is the cosine distance.',
      'Build an index: \x1b[1mCREATE INDEX ON notes USING hnsw (embedding vector_cosine_ops);\x1b[0m With twenty rows PostgreSQL still reads the whole table; \x1b[1mSET enable_seqscan = off;\x1b[0m and EXPLAIN show the index at work.',
    ],
    spec: {
      machines: [{ hostname: 'db1', ip: '10.0.2.21', packages: ['postgresql', 'postgresql-16-pgvector'] }],
      postgres: [
        { host: 'db1', sql: "CREATE ROLE app LOGIN PASSWORD 'docs-db-pw'; CREATE DATABASE docs OWNER app;" },
        { host: 'db1', db: 'docs', sql: 'CREATE EXTENSION vector; CREATE TABLE notes (id serial PRIMARY KEY, body text NOT NULL, embedding vector(64)); ALTER TABLE notes OWNER TO app; ALTER SEQUENCE notes_id_seq OWNER TO app;' },
      ],
      files: {
        '/srv/models/words/config.json': '{"architectures": ["WordListEmbeddingModel"], "model_type": "word-lists", "hidden_size": 64, "max_position_embeddings": 512}\n',
        '/srv/models/words/words.yaml':
          '# The embedding model of the lab: no neural network. Words of one list share a direction, every word also has its own.\nsame:\n  - [disk, drive, storage, filesystem, volume]\n  - [full, space, room, free, clean]\n  - [certificate, https, tls, padlock, certbot]\n  - [expired, renew, old]\n  - [pod, container, kubernetes]\n  - [crash, crashloopbackoff, killed, dies, restarts]\n  - [memory, ram, leak]\n  - [image, registry, pull]\n  - [query, sql, plan, index]\n  - [slow, takes forever, behind, lag]\n  - [database, table, postgresql, replica, primary]\n  - [restore, backup, undo, bring back, roll back, revert]\n  - [commit, merge, git, branch]\n  - [release, deploy, version]\n  - [log in, login, ssh, password, locked out]\n  - [firewall, port, blocked]\n  - [name, dns, resolves, address, ttl]\n  - [alert, pager, on call]\n  - [bill, cost, money, expensive]\n  - [cron, schedule, job, nightly]\n',
        '/home/student/notes.txt': NOTES,
        '/home/student/.pgpass': { mode: '600', content: 'db1:5432:docs:app:docs-db-pw\n' },
        '/home/student/embed.sh': {
          mode: '755',
          content: "#!/bin/bash\n# ./embed.sh \"text\": its vector, the way pgvector reads it\njq -n --arg t \"$1\" '{model: \"words\", input: $t}' |\n  curl -s localhost:8000/v1/embeddings -H 'Content-Type: application/json' -d @- |\n  jq -c '.data[0].embedding'\n",
        },
        '/home/student/load.sh': {
          mode: '755',
          content: '#!/bin/bash\n# Put every line of notes.txt into the table, with its vector\n{\n  echo "TRUNCATE notes;"\n  while read -r line; do\n    echo "INSERT INTO notes (body, embedding) VALUES (\'${line//\\\'/\'\'}\', \'$(./embed.sh "$line")\');"\n  done < notes.txt\n} | psql -q -h db1 -U app docs\n',
        },
        '/home/student/search.sh': {
          mode: '755',
          content: '#!/bin/bash\n# ./search.sh "text" [how many]: the notes closest in meaning (distance 0 = the same direction)\npsql -h db1 -U app docs <<EOF\nSELECT round((embedding <=> \'$(./embed.sh "$1")\')::numeric, 2) AS distance, body\nFROM notes ORDER BY embedding <=> \'$(./embed.sh "$1")\' LIMIT ${2:-3};\nEOF\n',
        },
      },
      setup: [
        'ssh ubuntu@db1 "echo \\"listen_addresses = \'*\'\\" | sudo tee -a /etc/postgresql/16/main/postgresql.conf > /dev/null; echo \'host docs app 10.0.0.0/8 scram-sha-256\' | sudo tee -a /etc/postgresql/16/main/pg_hba.conf > /dev/null; sudo systemctl restart postgresql"',
        'docker run -d --name words -p 8000:8000 -v /srv/models/words:/models/words vllm/vllm-openai-cpu:v0.35.0-x86_64 /models/words --served-model-name words > /dev/null 2>&1',
        './load.sh',
      ],
    },
  },
  {
    id: 'pgadmin',
    title: 'pgAdmin 4 and PostgreSQL',
    icon: '🗄️',
    summary: 'pgAdmin 4 in web mode on this machine with the PostgreSQL server db1 registered: a shop database (customers, orders) and a few application sessions, one of them idle in transaction.',
    tips: [
      'Open \x1b[1m🌐 Browser\x1b[0m above → 🗄️ pgAdmin 4 and sign in as \x1b[1mdba@example.com\x1b[0m / \x1b[1mpgadmin-lab\x1b[0m. Pick db1 in the Object Explorer to connect (its password is saved).',
      "Tools → Query Tool: Explain \x1b[1mSELECT * FROM orders WHERE customer_id = 7\x1b[0m, create an index on orders (customer_id) and Explain again.",
      'The server\'s Dashboard lists the sessions with Cancel and Terminate. From the terminal: \x1b[1mssh ubuntu@db1 "sudo -u postgres psql -d shop"\x1b[0m.',
    ],
    spec: {
      machines: [{ hostname: 'db1', ip: '10.0.2.21', packages: ['postgresql'] }],
      postgres: [
        { host: 'db1', sql: "CREATE ROLE shop LOGIN PASSWORD 'shop-db-pw'; CREATE DATABASE shop OWNER shop;" },
        {
          host: 'db1',
          db: 'shop',
          sql: "CREATE TABLE customers (id serial PRIMARY KEY, name text NOT NULL, email text); INSERT INTO customers (name, email) SELECT 'customer ' || g, 'c' || g || '@example.com' FROM generate_series(1, 200) g; CREATE TABLE orders (id serial PRIMARY KEY, customer_id int NOT NULL, total numeric(10,2), created_at timestamptz DEFAULT now()); INSERT INTO orders (customer_id, total) SELECT g % 200 + 1, (g % 97) + 0.5 FROM generate_series(1, 5000) g; ALTER TABLE customers OWNER TO shop; ALTER TABLE orders OWNER TO shop; ALTER SEQUENCE customers_id_seq OWNER TO shop; ALTER SEQUENCE orders_id_seq OWNER TO shop;",
          sessions: [
            { user: 'shop', app: 'shop-api', client: '10.0.2.12', state: 'idle', query: 'SELECT id, total FROM orders WHERE customer_id = 42', since: 30 },
            { user: 'shop', app: 'nightly-report', client: '10.0.2.31', state: 'idle in transaction', query: 'SELECT sum(total) FROM orders', since: 3600, locks: [{ table: 'orders', mode: 'access share' }] },
          ],
        },
      ],
      pgadmin: { email: 'dba@example.com', password: 'pgadmin-lab', servers: [{ name: 'db1', host: 'db1', db: 'shop', username: 'shop', password: 'shop-db-pw' }] },
      setup: [
        `ssh ubuntu@db1 "echo \\"listen_addresses = '*'\\" | sudo tee -a /etc/postgresql/16/main/postgresql.conf >/dev/null"`,
        `ssh ubuntu@db1 "echo 'host shop all 10.0.1.15/32 scram-sha-256' | sudo tee -a /etc/postgresql/16/main/pg_hba.conf >/dev/null"`,
        'ssh ubuntu@db1 "sudo systemctl restart postgresql"',
      ],
    },
  },
  {
    id: 'openshift',
    title: 'OpenShift',
    icon: '🧩',
    summary: 'A simulated OpenShift cluster (3 control plane nodes, 2 workers) with projects, routes, security context constraints, builds and pipelines. You are logged in as developer.',
    tips: [
      'Start an app: \x1b[1moc new-project demo\x1b[0m, \x1b[1moc new-app --name=hello --image=quay.io/redhattraining/hello-world-nginx:v1.0\x1b[0m, \x1b[1moc expose service/hello\x1b[0m, then \x1b[1mcurl http://hello-demo.apps.ocp4.example.com\x1b[0m.',
      'Use the web console: \x1b[1m🌐 Browser\x1b[0m → 🧩 OpenShift, log in with \x1b[1mhtpasswd_provider\x1b[0m as developer / developer (or admin / redhatocp).',
      'Build from source: \x1b[1moc new-app nodejs~https://github.com/acme/web-app.git\x1b[0m, then \x1b[1moc logs -f bc/web-app\x1b[0m. In the console it is ＋ → Import from Git.',
      'Run a pipeline (in a project): \x1b[1moc apply -f pipeline.yaml\x1b[0m, \x1b[1mtkn pipeline start build-test-tell --showlog\x1b[0m. Break the test in the file and watch what still runs.',
      'Meet the security rules: \x1b[1moc new-app --name=web --image=nginx\x1b[0m, then \x1b[1moc status --suggest\x1b[0m and \x1b[1moc logs deployment/web\x1b[0m.',
      'Be the cluster admin: \x1b[1moc login -u admin -p redhatocp\x1b[0m (and back: \x1b[1moc login -u developer -p developer\x1b[0m). Then \x1b[1moc get clusteroperators\x1b[0m, \x1b[1moc get scc\x1b[0m, \x1b[1moc debug node/worker-0\x1b[0m.',
      'Upgrade the cluster (as admin): \x1b[1moc adm upgrade\x1b[0m, \x1b[1moc adm upgrade --to-latest\x1b[0m, then \x1b[1msleep 600\x1b[0m and \x1b[1moc adm upgrade status\x1b[0m. Or in the console: Administration → Cluster Settings. Operators are under Ecosystem → Software Catalog.',
    ],
    spec: {
      openshift: { login: 'developer' },
      gitHosted: [
        {
          url: 'https://github.com/acme/web-app.git',
          message: 'A small web app',
          files: {
            'package.json': '{\n  "name": "web-app",\n  "version": "1.0.0",\n  "main": "server.js",\n  "scripts": { "start": "node server.js" },\n  "dependencies": { "express": "^4.19.0" }\n}\n',
            'server.js': "const express = require('express');\nconst app = express();\n\napp.get('/', (req, res) => res.send('Hello from source code\\n'));\napp.listen(8080, () => console.log('web-app listening on :8080'));\n",
          },
        },
      ],
      files: {
        '/home/student/pipeline.yaml': {
          content: `apiVersion: tekton.dev/v1
kind: Pipeline
metadata:
  name: build-test-tell
spec:
  tasks:
    - name: build
      taskSpec:
        steps:
          - name: build
            image: registry.access.redhat.com/ubi9/ubi-minimal
            script: echo "building"
    - name: test
      runAfter: [build]
      taskSpec:
        steps:
          - name: test
            image: registry.access.redhat.com/ubi9/ubi-minimal
            script: |
              test 2 -eq 2
              echo "tests passed"
  finally:
    - name: tell
      taskSpec:
        steps:
          - name: tell
            image: registry.access.redhat.com/ubi9/ubi-minimal
            script: echo "the tests ended as $(tasks.test.status)"
`,
          owner: 'student',
        },
      },
    },
  },
  {
    id: 'kafka',
    title: 'Kafka and Kafka UI',
    icon: '📨',
    summary: 'A three-broker Kafka cluster with a shop writing orders, a shipping service on two workers consuming them, and Kafka UI on this machine.',
    tips: [
      'Open \x1b[1m🌐 Browser\x1b[0m above → 📨 Kafka UI → cluster \x1b[1mshop\x1b[0m: Brokers, Topics, Consumers. Set a Refresh rate to watch time pass.',
      'Stop a broker (\x1b[1mssh ubuntu@kafka2 sudo systemctl stop kafka\x1b[0m) or a worker (\x1b[1mssh ubuntu@worker2 sudo systemctl stop shipping\x1b[0m) and see URP and lag change.',
      'From the terminal: \x1b[1mkafka-consumer-groups.sh --bootstrap-server kafka1:9092 --describe --group shipping\x1b[0m.',
    ],
    spec: {
      machines: [
        { hostname: 'kafka1', ip: '10.0.4.11' },
        { hostname: 'kafka2', ip: '10.0.4.12' },
        { hostname: 'kafka3', ip: '10.0.4.13' },
        { hostname: 'worker1', ip: '10.0.4.21' },
        { hostname: 'worker2', ip: '10.0.4.22' },
      ],
      kafka: {
        brokers: ['kafka1', 'kafka2', 'kafka3'],
        topics: [
          { name: 'orders', partitions: 6, replication: 3, config: { 'min.insync.replicas': '2' } },
          { name: 'payments', partitions: 3, replication: 3, config: { 'min.insync.replicas': '2' }, keyed: true, messages: ['c1:{"paid":10}', 'c2:{"paid":20}', 'c3:{"paid":7}'] },
        ],
        producers: [{ topic: 'orders', perMinute: 60, keys: 60, value: '{"order":{n},"customer":"{key}"}', first: 7000 }],
        apps: [
          { service: 'shipping', host: 'worker1', group: 'shipping', topic: 'orders', perMinute: 50 },
          { service: 'shipping', host: 'worker2', group: 'shipping', topic: 'orders', perMinute: 50 },
        ],
        history: 30,
        ui: { name: 'shop' },
      },
    },
  },
];

export const findPreset = (id: string | undefined): SandboxPreset => SANDBOX_PRESETS.find((p) => p.id === id) ?? SANDBOX_PRESETS[0];
