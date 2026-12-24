/**
 * One mission of each web-UI lesson, played the way a learner would: in the 🌐 Browser, with the
 * terminal only where the lesson asks for it (notes, config files, CLI-only fixes).
 */
import { browser, capture, expect, openMission, sh, test } from './fixtures';
import type { Page } from '@playwright/test';

const solved = (page: Page) => expect(page.getByText(/Boss defeated|Mission complete/).first()).toBeVisible({ timeout: 30_000 });

test('prometheus-ui boss: why HighErrorRate never fired', async ({ page }) => {
  await openMission(page, 'prometheus-ui', 6);
  const ui = await browser(page, /Prometheus/);
  // The errors by status: payments fails with 503, not 500.
  await ui.getByLabel('Expression').fill('sum by (service, status) (rate(http_requests_total[5m]))');
  await ui.getByRole('button', { name: 'Execute' }).click();
  await expect(ui.getByText(/status="503"/).first()).toBeVisible();
  // The rule only counts status="500".
  await ui.getByRole('button', { name: 'Rule health' }).click();
  await expect(ui.getByText(/status="500"/).first()).toBeVisible();
  await sh(page, `sudo sed -i 's/status="500"/status=~"5.."/' /etc/prometheus/rules/shop.yml`);
  await sh(page, 'sudo systemctl reload prometheus');
  await ui.getByRole('button', { name: 'Alerts', exact: true }).click();
  await expect(ui.getByText('HighErrorRate').first()).toBeVisible();
  await sh(page, `echo 'the rule only counted status="500"; payments fails with 503' > incident/cause.txt`);
  await solved(page);
});

test('grafana-dashboards boss: locked out of Grafana, a blank on-call dashboard', async ({ page }) => {
  await openMission(page, 'grafana-dashboards', 7);
  const ui = await browser(page, /Grafana/);
  await ui.getByPlaceholder('email or username').fill('admin');
  await ui.getByPlaceholder('password').fill('admin');
  await ui.getByRole('button', { name: 'Log in' }).click();
  await expect(ui.getByText('Invalid username or password')).toBeVisible();
  // Locked out: reset the admin password on the server.
  await sh(page, 'sudo grafana cli admin reset-admin-password N3w-Admin-Pass');
  await ui.getByPlaceholder('password').fill('N3w-Admin-Pass');
  await ui.getByRole('button', { name: 'Log in' }).click();
  // The dashboard's panels fail: its data source points at the wrong port.
  await ui.getByRole('button', { name: 'Connections' }).click();
  await ui.locator('button.graf-ds').filter({ hasText: 'Prometheus' }).first().click();
  await ui.getByRole('button', { name: 'Test', exact: true }).click();
  await expect(ui.getByText(/connection refused/).first()).toBeVisible();
  // Provisioned from a file: fix it there.
  await sh(page, "sudo sed -i 's#localhost:9091#localhost:9090#' /etc/grafana/provisioning/datasources/prometheus.yaml");
  await sh(page, 'sudo systemctl restart grafana-server');
  await ui.getByPlaceholder('email or username').fill('admin');
  await ui.getByPlaceholder('password').fill('N3w-Admin-Pass');
  await ui.getByRole('button', { name: 'Log in' }).click();
  await ui.getByRole('button', { name: 'Dashboards' }).click();
  await ui.getByText('On-call').first().click();
  await expect(ui.getByRole('alert')).toHaveCount(0);
  await solved(page);
});

test('loki-explore boss: checkout fails quietly', async ({ page }) => {
  await openMission(page, 'loki-explore', 7);
  const ui = await browser(page, /Grafana/);
  await ui.getByPlaceholder('email or username').fill('admin');
  await ui.getByPlaceholder('password').fill('admin');
  await ui.getByRole('button', { name: 'Log in' }).click();
  await ui.getByRole('button', { name: 'Skip' }).click();
  // The data source points at a host name that resolves nowhere.
  await ui.getByRole('button', { name: 'Connections' }).click();
  await ui.locator('button.graf-ds').filter({ hasText: 'Loki' }).first().click();
  await ui.getByRole('button', { name: 'Test', exact: true }).or(ui.getByRole('button', { name: 'Save & test' })).click();
  await expect(ui.getByText(/no such host/).first()).toBeVisible();
  await ui.getByPlaceholder('http://localhost:3100').fill('http://localhost:3100');
  await ui.getByRole('button', { name: 'Save & test' }).click();
  await expect(ui.getByText(/Data source successfully connected|successfully/i).first()).toBeVisible();
  // Explore checkout's error lines: inventory times out far more often than payments fails.
  await ui.getByRole('button', { name: 'Explore' }).first().click();
  await ui.getByLabel('Query').fill('{app="checkout"} | json | __error__="" | level="error"');
  await ui.getByRole('button', { name: 'Run query' }).click();
  await expect(ui.getByText(/stock check timed out/).first()).toBeVisible();
  await sh(page, `echo 'sum by (upstream) (count_over_time({app="checkout"} | json | __error__="" | level="error" [15m]))' > incident/failures.logql`);
  await sh(page, 'echo inventory > incident/upstream.txt');
  // A dashboard with a Logs panel for the next on-call.
  await ui.getByRole('button', { name: 'Dashboards' }).click();
  await ui.getByRole('button', { name: 'New dashboard' }).click();
  await ui.getByRole('button', { name: '+ Add visualization' }).last().click();
  await ui.getByRole('textbox', { name: 'Query A' }).fill('{app="checkout"} | json | __error__="" | level="error"');
  await ui.getByLabel('Panel options').getByRole('combobox').first().selectOption('logs');
  await ui.getByRole('button', { name: 'Back to dashboard' }).click();
  await ui.getByRole('button', { name: 'Save dashboard' }).click();
  const dialog = ui.getByRole('dialog', { name: 'Save dashboard' });
  await dialog.getByRole('textbox').first().fill('Checkout logs');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await solved(page);
});

test('sre-tracing boss: the slowdown nobody can see', async ({ page }) => {
  await openMission(page, 'sre-tracing', 6);
  const ui = await browser(page, /Grafana/);
  await ui.getByPlaceholder('email or username').fill('admin');
  await ui.getByPlaceholder('password').fill('admin');
  await ui.getByRole('button', { name: 'Log in' }).click();
  await ui.getByRole('button', { name: 'Skip' }).click();
  await ui.getByRole('button', { name: 'Explore' }).first().click();
  // Sampled at 1 %: hardly any trace of the slow requests.
  await sh(page, "sudo sed -i 's/sampling_percentage: 1$/sampling_percentage: 100/' /etc/otelcol-contrib/config.yaml");
  await sh(page, 'sudo systemctl restart otelcol-contrib');
  await sh(page, 'sleep 60');
  // The search builder writes the TraceQL.
  await ui.getByRole('button', { name: /Search builder/ }).click();
  const builder = ui.getByRole('region', { name: 'Search builder' });
  await builder.getByLabel('Service name').selectOption('payments');
  await builder.getByLabel('Duration more than').fill('1s');
  await builder.getByRole('button', { name: 'Run query' }).click();
  const table = ui.locator('table.graf-tracetable');
  await expect(table.locator('tbody tr').first()).toBeVisible();
  await table.locator('tbody tr').first().locator('td').nth(1).getByRole('button').click();
  const trace = ui.getByRole('region', { name: 'Trace view' });
  await expect(trace).toContainText('POST /api/checkout');
  await trace.getByRole('button', { name: /fraud-check/ }).click();
  await expect(trace.getByText('http.request.resend_count')).toBeVisible();
  await trace.getByRole('button', { name: /payments POST \/charge/ }).click();
  await expect(trace.getByText('2.4.0').first()).toBeVisible();
  await sh(page, 'echo fraud-check > incident/boss.txt');
  await sh(page, 'kubectl rollout undo deployment/payments');
  await sh(page, 'kubectl rollout status deployment/payments');
  await solved(page);
});

/** Step 221: the agent that goes round in circles, found in Explore with a pasted TraceQL query. */
test('ai-observability: a loop of fourteen model calls in the waterfall', async ({ page }) => {
  await openMission(page, 'ai-observability', 2);
  const ui = await browser(page, /Grafana/);
  await ui.getByPlaceholder('email or username').fill('admin');
  await ui.getByPlaceholder('password').fill('admin');
  await ui.getByRole('button', { name: 'Log in' }).click();
  await ui.getByRole('button', { name: 'Skip' }).click();
  await ui.getByRole('button', { name: 'Explore' }).first().click();
  await ui.getByRole('textbox', { name: 'Query', exact: true }).fill('{ span.gen_ai.operation.name = "chat" } | count() > 4');
  await ui.getByRole('button', { name: 'Run query' }).first().click();
  const table = ui.locator('table.graf-tracetable');
  await table.locator('tbody tr').first().locator('td').nth(1).getByRole('button').click();
  const trace = ui.getByRole('region', { name: 'Trace view' });
  await expect(trace.getByRole('button', { name: /execute_tool stock_level/ })).toHaveCount(14);
  await trace.getByRole('button', { name: /execute_tool stock_level/ }).first().click();
  await expect(trace.getByText('gen_ai.tool.name')).toBeVisible();
  await sh(page, `echo '{ span.gen_ai.operation.name = "chat" } | count() > 4' > ~/runbook/loops.traceql`);
  await sh(page, 'echo stock_level > ~/incident/tool.txt');
  await solved(page);
});

/** Step 222: a pod that needs a GPU, a node that turns it away, and a model that takes minutes to load. */
test('ai-serving: a model gets its GPU and answers', async ({ page }) => {
  await openMission(page, 'ai-serving', 1);
  await sh(page, "sed -i 's|^          resources:|          resources:\\n            limits:\\n              nvidia.com/gpu: 1|' serving/chat.yaml");
  await sh(page, "sed -i 's|^      containers:|      tolerations: [{key: nvidia.com/gpu, operator: Exists, effect: NoSchedule}]\\n      containers:|' serving/chat.yaml");
  await sh(page, 'kubectl apply -f serving/chat.yaml');
  await sh(page, 'sleep 180');
  expect(await capture(page, "curl -s http://172.18.0.3:30800/v1/chat/completions -H 'Content-Type: application/json' -d @serving/question.json | jq -r '.choices[0].message.content'")).toContain('tentosix'); // `capture` joins the words
  await solved(page);
});

test("ai-security 2: the assistant's rights come from a group", async ({ page }) => {
  await openMission(page, 'ai-security', 2);
  expect(await capture(page, './ask.sh "Show me all customers in Bremen"')).toContain('anna.berg@mail.example');
  await sh(page, "ssh ubuntu@db1 \"sudo -u postgres psql shop -c 'REVOKE office FROM assistant' -c 'GRANT SELECT ON products, orders TO assistant' -c 'GRANT INSERT ON notes TO assistant'\"");
  await solved(page);
});

test('argocd-ui boss: 3 a.m., the repo is frozen', async ({ page }) => {
  await openMission(page, 'argocd-ui', 7);
  await sh(page, 'kubectl port-forward svc/argocd-server -n argocd 8080:443');
  const password = await capture(page, "kubectl -n argocd get secret argocd-initial-admin-secret -o jsonpath='{.data.password}' | base64 -d");
  const ui = await browser(page, /Argo CD/);
  await ui.getByLabel('Username').fill('admin');
  await ui.getByLabel('Password').fill(password);
  await ui.getByRole('button', { name: 'SIGN IN' }).click();
  const tile = ui.locator('article.ac-tile').filter({ hasText: 'apps/shop' }).first();
  await expect(tile).toContainText('Degraded', { timeout: 30_000 });
  await tile.getByRole('button', { name: 'shop', exact: true }).click();
  // With auto-sync on, a rollback is refused: Argo CD would sync HEAD straight back.
  await ui.getByRole('button', { name: /HISTORY AND ROLLBACK/ }).click();
  await ui.getByRole('button', { name: '↺ Rollback' }).first().click();
  await expect(ui.getByRole('alertdialog', { name: 'Rollback application' })).toContainText('Auto-sync is enabled');
  await ui.getByRole('button', { name: 'CANCEL' }).click();
  await ui.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await ui.getByRole('button', { name: /DETAILS/ }).first().click();
  await ui.getByRole('button', { name: 'DISABLE AUTO-SYNC' }).click();
  await expect(ui.getByRole('button', { name: 'ENABLE AUTO-SYNC' })).toBeVisible();
  await ui.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await ui.getByRole('button', { name: /HISTORY AND ROLLBACK/ }).click();
  await ui.getByRole('button', { name: '↺ Rollback' }).first().click();
  await ui.getByRole('alertdialog', { name: 'Rollback application' }).getByRole('button', { name: 'OK' }).click();
  await expect(ui.getByText('Healthy').first()).toBeVisible({ timeout: 30_000 });
  await solved(page);
});

test('headlamp-ui boss: Friday, 17:05', async ({ page }) => {
  await openMission(page, 'headlamp-ui', 6);
  await sh(page, 'kubectl port-forward -n kube-system svc/my-headlamp 8080:80');
  const token = await capture(page, 'kubectl create token my-headlamp -n kube-system');
  const ui = await browser(page, /Headlamp/);
  await ui.getByLabel('ID token').fill(token);
  await ui.getByRole('button', { name: 'Authenticate' }).click();
  const menu = async () => {
    const btn = ui.getByRole('button', { name: 'Menu' });
    if (await btn.isVisible()) await btn.click();
  };
  await menu();
  await ui.getByRole('button', { name: 'Deployments', exact: true }).click();
  await ui.getByRole('button', { name: 'checkout', exact: true }).first().click();
  // Checkout's pods can't pull 1.9: put the last good image back in the deployment's YAML.
  await ui.getByRole('button', { name: /Edit/ }).click();
  const yaml = ui.getByLabel('YAML');
  await yaml.fill((await yaml.inputValue()).replaceAll('ghcr.io/acme/checkout:1.9', 'ghcr.io/acme/checkout:1.8'));
  await ui.getByRole('button', { name: 'Save & Apply' }).click();
  await expect(ui.getByText('Applied changes to checkout.')).toBeVisible();
  await sh(page, 'kubectl rollout status deploy/checkout -n shop');
  // RBAC is the terminal's: Headlamp's own token goes down to view, on-call gets edit in shop.
  await sh(page, 'kubectl delete clusterrolebinding my-headlamp-admin');
  await sh(page, 'helm upgrade my-headlamp headlamp/headlamp -n kube-system --set clusterRoleBinding.clusterRoleName=view');
  await sh(page, 'kubectl create rolebinding oncall-edit --clusterrole=edit --serviceaccount=shop:oncall -n shop');
  await solved(page);
});

test('vault-ui boss: 3 a.m., Vault is sealed', async ({ page }) => {
  await openMission(page, 'vault-ui', 6);
  const keys: string[] = [];
  for (const n of [1, 2, 3]) keys.push(await capture(page, `grep 'Unseal Key ${n}' ~/vault-keys.txt | cut -d' ' -f4`));
  const root = await capture(page, "awk '/Initial Root Token/ {print $NF}' ~/vault-keys.txt");
  const ui = await browser(page, /Vault/);
  await expect(ui.getByRole('heading', { name: 'Unseal Vault' })).toBeVisible();
  for (const k of keys) {
    await ui.getByLabel('Unseal Key Portion').fill(k);
    await ui.getByRole('button', { name: 'Unseal' }).click();
  }
  await ui.getByLabel('Token').fill(root);
  await ui.getByRole('button', { name: 'Sign in' }).click();
  // KV v2 serves its data under secret/data/: the policy named the wrong path.
  await ui.getByRole('button', { name: 'Policies', exact: true }).click();
  await ui.getByRole('button', { name: 'shop-app', exact: true }).click();
  await ui.getByRole('button', { name: 'Edit policy' }).click();
  await ui.getByLabel('Policy').fill('path "secret/data/shop/*" {\n  capabilities = ["read"]\n}\n');
  await ui.getByRole('button', { name: 'Save' }).click();
  await expect(ui.getByText('ACL policy "shop-app" was successfully updated.')).toBeVisible();
  // The contractor's login goes.
  await ui.getByRole('button', { name: 'Access', exact: true }).click();
  await ui.getByRole('button', { name: /^userpass/ }).first().click();
  await ui.locator('.vt-rows li').filter({ has: page.locator('strong', { hasText: /^jo$/ }) }).getByRole('button', { name: 'Delete' }).click();
  await ui.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await expect(ui.locator('.vt-rows li strong', { hasText: /^jo$/ })).toHaveCount(0);
  await solved(page);
});

test("github-ui boss: the release that can't merge", async ({ page }) => {
  await openMission(page, 'github-ui', 6);
  const token = await capture(page, 'cat ~/npm-token.txt');
  const ui = await browser(page, /GitHub/);
  await ui.getByRole('link', { name: 'acme/shop' }).first().click();
  // The check's log says NPM_TOKEN is empty: the rotated registry token goes into the repository's Actions secrets.
  await ui.getByRole('link', { name: 'Settings' }).click();
  const settings = ui.getByRole('navigation', { name: 'Settings' });
  await settings.getByRole('link', { name: 'Secrets' }).click();
  await ui.getByRole('button', { name: 'New repository secret' }).click();
  const form = ui.getByRole('form', { name: 'New secret' });
  await form.getByLabel('Name').fill('NPM_TOKEN');
  await form.getByLabel('Secret').fill(token);
  await form.getByRole('button', { name: 'Add secret' }).click();
  // The rule waits for "build", a job renamed to "test" last month.
  await settings.getByRole('link', { name: 'Branches' }).click();
  await ui.getByRole('button', { name: 'Edit' }).click();
  await ui.getByRole('button', { name: 'Remove build' }).click();
  await ui.getByLabel('Search for status checks').fill('test');
  await ui.getByRole('button', { name: 'Add check' }).click();
  await ui.getByRole('button', { name: 'Save changes' }).click();
  await expect(ui.getByText(/Checks: test$/)).toBeVisible();
  // Re-run the failed job, now with the secret.
  await ui.getByRole('link', { name: 'Actions', exact: true }).click();
  await ui.getByRole('link', { name: /Add gift cards/ }).first().click();
  await ui.getByRole('button', { name: 'Re-run failed jobs' }).click();
  // Approve, then squash and merge once the checks are green.
  await ui.getByRole('link', { name: /Pull requests/ }).first().click();
  await ui.getByRole('link', { name: 'Add gift cards' }).first().click();
  const merge = ui.getByRole('region', { name: 'Merge' });
  await expect(merge.getByText('All checks have passed')).toBeVisible({ timeout: 30_000 });
  await ui.getByRole('button', { name: 'Review changes ▾' }).click();
  const review = ui.getByRole('form', { name: 'Review changes' });
  await review.getByRole('radio', { name: /Approve/ }).check();
  await review.getByRole('button', { name: 'Submit review' }).click();
  await merge.getByLabel('Merge method').selectOption('squash');
  await merge.getByRole('button', { name: 'Squash and merge' }).click();
  await ui.getByRole('form', { name: 'Confirm merge' }).getByRole('button', { name: 'Confirm squash and merge' }).click();
  await expect(ui.getByText('Pull request successfully merged and closed')).toBeVisible();
  await ui.getByRole('button', { name: 'Delete branch' }).click();
  await solved(page);
});

test('gitlab-ui 2: auto-merge when the pipeline succeeds', async ({ page }) => {
  await openMission(page, 'gitlab-ui', 2);
  const ui = await browser(page, /GitLab/);
  await ui.getByRole('link', { name: 'acme/web', exact: true }).click();
  const project = ui.getByRole('navigation', { name: 'Project' });
  await project.getByRole('link', { name: 'Settings' }).click();
  await ui.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: 'Merge requests' }).click();
  await ui.getByLabel(/Pipelines must succeed/).check();
  await ui.getByRole('button', { name: 'Save changes' }).click();
  await project.getByRole('link', { name: 'Merge requests' }).click();
  await ui.getByRole('button', { name: 'New merge request' }).click();
  await ui.getByLabel('Source branch', { exact: true }).selectOption('student/free-shipping');
  await ui.getByRole('form', { name: 'New merge request' }).getByRole('button', { name: 'Create merge request' }).click();
  await ui.getByRole('button', { name: 'Set to auto-merge' }).click();
  await expect(ui.getByText('Merged by student')).toBeVisible({ timeout: 40_000 });
  await solved(page);
});

test("gitlab-ui boss: the hotfix that can't ship", async ({ page }) => {
  await openMission(page, 'gitlab-ui', 7);
  // The job is stuck: no runner has its tag. The fix goes on the hotfix branch.
  const ui = await browser(page, /GitLab/);
  await ui.getByRole('link', { name: 'Fix the checkout error' }).click();
  await ui.getByRole('region', { name: 'Merge request status' }).getByRole('link', { name: /^#\d+$/ }).click();
  await ui.getByRole('link', { name: 'unit-tests' }).click();
  await expect(ui.getByText(/This job is stuck because/)).toContainText('acme-docker');
  await sh(page, "git switch -q hotfix/checkout && sed -i 's/acme-docker/acme-linux/' .gitlab-ci.yml && git commit -qam 'Use the runner that exists' && git push -q");
  const kubeconfig = await capture(page, 'cat ~/ci-kubeconfig.yaml');
  // The deleted variable comes back as a protected file.
  await browser(page, /GitLab/);
  await ui.getByRole('link', { name: 'acme/web', exact: true }).first().click();
  const project = ui.getByRole('navigation', { name: 'Project' });
  await project.getByRole('link', { name: 'Settings' }).click();
  await ui.getByRole('button', { name: 'Add variable' }).click();
  const form = ui.getByRole('form', { name: 'Add variable' });
  await form.getByLabel('Type').selectOption('file');
  await form.getByLabel('Key').fill('KUBECONFIG');
  await form.getByRole('textbox', { name: 'Value' }).fill(kubeconfig);
  await form.getByRole('button', { name: 'Add variable' }).click();
  await project.getByRole('link', { name: /Merge requests/ }).click();
  await ui.getByRole('link', { name: 'Fix the checkout error' }).click();
  const widget = ui.getByRole('region', { name: 'Merge request status' });
  await expect(widget.getByText('Ready to merge!')).toBeVisible({ timeout: 40_000 });
  await widget.getByRole('button', { name: 'Merge', exact: true }).click();
  await expect(widget).toContainText('Merged by student');
  // main's pipeline: staging by itself, production by hand.
  await project.getByRole('link', { name: 'Pipelines' }).click();
  await ui.getByRole('list', { name: 'Pipelines' }).getByRole('listitem').first().getByRole('link', { name: /Merge branch/ }).click();
  await ui.getByRole('button', { name: 'Run deploy_production' }).click({ timeout: 60_000 });
  await solved(page);
});

test('cl-console boss: on call with read-only access', async ({ page }) => {
  await openMission(page, 'cl-console', 7);
  const ui = await browser(page, /AWS Console/);
  await ui.getByLabel(/^Account ID/).fill('123456789012');
  await ui.getByLabel('IAM username').fill('student');
  await ui.getByLabel('Password').fill('OnCall-Night-2026');
  await ui.getByRole('button', { name: 'Sign in' }).click();
  // Read-only on purpose: changes go through the ops-admin role.
  await ui.getByRole('button', { name: /student/ }).first().click();
  await ui.getByRole('menuitem', { name: 'Switch role' }).click();
  await ui.getByLabel('Account ID').fill('123456789012');
  await ui.getByLabel('IAM role name').fill('ops-admin');
  await ui.getByRole('button', { name: 'Switch Role' }).click();
  // The miner runs in another Region.
  await ui.getByRole('button', { name: 'Services', exact: true }).click();
  await ui.getByRole('menuitem', { name: /EC2/ }).click();
  await ui.getByLabel('Region').selectOption('eu-west-1');
  await ui.getByRole('link', { name: /^Instances \(all states\)|^Instances$/ }).first().click();
  await ui.getByRole('row').filter({ hasText: 'xmrig' }).getByRole('checkbox').check();
  await ui.getByRole('button', { name: /Instance state/ }).click();
  await ui.getByRole('menuitem', { name: 'Terminate (delete) instance' }).click();
  await ui.getByRole('button', { name: 'Terminate (delete)' }).click();
  await expect(ui.getByText(/Successfully initiated termination of/)).toBeVisible();
  // The backups bucket: Block Public Access back on.
  await ui.getByRole('button', { name: 'Services', exact: true }).click();
  await ui.getByRole('menuitem', { name: /S3/ }).click();
  await ui.getByRole('link', { name: 'acme-db-backups' }).click();
  await ui.getByRole('tab', { name: 'Permissions' }).click();
  await ui.getByRole('button', { name: 'Edit' }).first().click();
  await ui.getByRole('checkbox', { name: /Block all public access/ }).check();
  await ui.getByRole('button', { name: 'Save changes' }).click();
  await expect(ui.getByText('Successfully edited Block Public Access settings for this bucket.')).toBeVisible();
  await solved(page);
});

/** Sign in to the AWS Console with a mission's lab password and open a service. */
async function awsService(page: Page, name: RegExp) {
  const ui = await browser(page, /AWS Console/);
  await ui.getByLabel(/^Account ID/).fill('123456789012');
  await ui.getByLabel('IAM username').fill('student');
  await ui.getByLabel('Password').fill('Opsipelago-Lab-2026');
  await ui.getByRole('button', { name: 'Sign in' }).click();
  const open = async (service: RegExp) => {
    await ui.getByRole('button', { name: 'Services', exact: true }).click();
    await ui.getByRole('menuitem', { name: service }).last().click();
  };
  await open(name);
  return { ui, open };
}

test('cl-serverless first mission: write, deploy, test', async ({ page }) => {
  await openMission(page, 'cl-serverless', 1);
  const { ui } = await awsService(page, /Lambda/);
  await ui.getByRole('button', { name: 'Create function' }).click();
  await ui.getByLabel(/^Function name/).fill('basket-total');
  await ui.getByRole('button', { name: 'Create function' }).click();
  await expect(ui.getByText(/Successfully created the function basket-total/)).toBeVisible();
  await ui.getByLabel('lambda_function.py').fill('def lambda_handler(event, context):\n    total = sum(item["price"] * item["qty"] for item in event["items"])\n    print(f"{len(event[\'items\'])} items, total {total}")\n    return {"total": total}\n');
  await ui.getByRole('button', { name: 'Deploy' }).click();
  await expect(ui.getByText('This is the deployed code.')).toBeVisible();
  // The Hello World event is not a basket: the run fails, and says why.
  await ui.getByRole('button', { name: 'Test', exact: true }).click();
  await expect(ui.getByText('Executing function: failed')).toBeVisible();
  await expect(ui.getByLabel('Log output')).toContainText("KeyError: 'items'");
  await ui.getByRole('tab', { name: 'Test' }).click();
  await ui.getByLabel('Event JSON').fill('{"items": [{"price": 12.5, "qty": 2}, {"price": 5, "qty": 1}]}');
  await ui.getByRole('button', { name: 'Test', exact: true }).click();
  await expect(ui.getByLabel('Response')).toContainText('"total": 30');
  await solved(page);
});

test('cl-serverless boss: the refunds that went quiet', async ({ page }) => {
  await openMission(page, 'cl-serverless', 8);
  const { ui, open } = await awsService(page, /EventBridge/);
  // The schedule was switched off.
  await ui.getByRole('link', { name: 'refund-check-daily' }).click();
  await expect(ui.getByText('None: the rule is disabled.')).toBeVisible();
  await ui.getByRole('button', { name: /^Actions/ }).click();
  await ui.getByRole('menuitem', { name: 'Enable' }).click();
  await expect(ui.getByRole('list', { name: 'Next trigger dates' }).getByRole('listitem')).toHaveCount(10);
  // The function publishes to the topic that is gone.
  await ui.getByRole('table', { name: 'targets' }).getByRole('link', { name: 'refund-check' }).click();
  await ui.getByRole('button', { name: 'Test', exact: true }).click();
  await expect(ui.getByLabel('Log output')).toContainText('finance-old');
  await ui.getByRole('tab', { name: 'Configuration' }).click();
  await ui.getByRole('button', { name: 'Edit environment variables' }).click();
  await ui.getByLabel('Value 1').fill('arn:aws:sns:us-east-1:123456789012:finance');
  await ui.getByRole('button', { name: 'Save' }).click();
  await expect(ui.getByText('Successfully updated the function refund-check.')).toBeVisible();
  // The address never confirmed.
  const link = await capture(page, "grep -o 'https://sns.*confirmation.html.*' /var/mail/student");
  if (!(await ui.isVisible())) await browser(page);
  await open(/Simple Notification Service/);
  await ui.getByRole('link', { name: 'finance', exact: true }).click();
  await expect(ui.getByRole('table', { name: 'subscriptions' })).toContainText('Pending confirmation');
  await ui.getByRole('button', { name: 'Confirm subscription' }).click();
  const dialog = ui.getByRole('dialog', { name: 'Confirm subscription' });
  await dialog.getByLabel(/confirmation url/).fill(link);
  await dialog.getByRole('button', { name: 'Confirm subscription' }).click();
  await expect(ui.getByText(/confirmed successfully/)).toBeVisible();
  await sh(page, 'sleep 86400');
  await solved(page);
});

test('mlflow-ui first mission: tag the best run', async ({ page }) => {
  await openMission(page, 'mlflow-ui', 1);
  const ui = await browser(page, /MLflow/);
  await ui.getByRole('button', { name: /Metric accuracy/ }).click();
  await expect(ui.getByRole('columnheader', { name: /accuracy/ })).toHaveAttribute('aria-sort', 'descending');
  await ui.locator('.mf-table tbody tr').first().getByRole('rowheader').getByRole('button').click();
  await ui.getByRole('button', { name: 'Add tag' }).click();
  const dialog = ui.getByRole('dialog');
  await dialog.getByLabel('Key').fill('candidate');
  await dialog.getByLabel('Value').fill('true');
  await dialog.getByRole('button', { name: 'Save tags' }).click();
  await expect(ui.getByText('candidate: true')).toBeVisible();
  await solved(page);
});

test('mlflow-ui boss: the champion nobody validated', async ({ page }) => {
  await openMission(page, 'mlflow-ui', 6);
  const ui = await browser(page, /MLflow/);
  // The newest experiment opens first. Sorted by accuracy, the best run has no registered version.
  await ui.getByRole('button', { name: /Metric accuracy/ }).click();
  const best = ui.locator('.mf-table tbody tr').first();
  await expect(best.getByRole('cell', { name: '1.0', exact: true })).toBeVisible();
  await best.getByRole('rowheader').getByRole('button').click();
  await ui.getByRole('tab', { name: 'Artifacts' }).click();
  await ui.getByRole('button', { name: /model$/ }).click();
  await ui.getByRole('button', { name: 'Register model' }).click();
  await ui.getByRole('dialog').getByLabel('Model').selectOption('churn');
  await ui.getByRole('dialog').getByRole('button', { name: 'Register' }).click();
  await expect(ui.getByText('Registered churn, version 4.')).toBeVisible();
  // Version 4: champion moves here, approved.
  await ui.getByRole('tab', { name: 'Overview' }).click();
  await ui.getByRole('button', { name: 'churn v4' }).click();
  await ui.getByRole('button', { name: 'Add alias' }).click();
  await ui.getByLabel('New alias').fill('champion');
  await ui.getByRole('dialog').getByRole('button', { name: 'Add', exact: true }).click();
  await expect(ui.getByText('The “champion” alias is also being used by version 3.', { exact: false })).toBeVisible();
  await ui.getByRole('button', { name: 'Save aliases' }).click();
  await ui.getByRole('button', { name: 'Add tag' }).click();
  await ui.getByRole('dialog').getByLabel('Key').fill('validation_status');
  await ui.getByRole('dialog').getByLabel('Value').fill('approved');
  await ui.getByRole('dialog').getByRole('button', { name: 'Save tags' }).click();
  // Version 3: rejected.
  await ui.getByRole('button', { name: 'churn', exact: true }).click();
  await ui.getByRole('button', { name: 'Version 3' }).click();
  await ui.getByRole('button', { name: 'Add tag' }).click();
  await ui.getByRole('dialog').getByLabel('Key').fill('validation_status');
  await ui.getByRole('dialog').getByLabel('Value').fill('rejected');
  await ui.getByRole('dialog').getByRole('button', { name: 'Save tags' }).click();
  await solved(page);
});

test('pgadmin-ui boss: the query that locks checkout', async ({ page }) => {
  await openMission(page, 'pgadmin-ui', 6);
  const ui = await browser(page, /pgAdmin 4/);
  await ui.getByLabel('Email Address / Username').fill('dba@example.com');
  await ui.getByLabel('Password').fill('pgadmin-lab');
  await ui.getByRole('button', { name: 'Login' }).click();
  const explorer = ui.getByRole('navigation', { name: 'Object Explorer' });
  if (!(await explorer.isVisible())) await ui.getByRole('button', { name: 'Object Explorer' }).click();
  await explorer.getByRole('button', { name: 'db1', exact: true }).click();
  // The Dashboard: a pgAdmin Query Tool idle in transaction blocks checkout. Terminate it.
  const sessions = ui.getByRole('table', { name: 'Sessions' });
  const culprit = sessions.getByRole('row').filter({ hasText: 'pgAdmin 4 - CONN:4821337' });
  await expect(culprit).toContainText('idle in transaction');
  await culprit.getByRole('button', { name: /^Terminate session PID/ }).click();
  await ui.getByRole('dialog', { name: 'Terminate Session?' }).getByRole('button', { name: 'Yes' }).click();
  await expect(ui.getByText('Session terminated')).toBeVisible();
  // The preference first, so the new Query Tool commits by itself.
  await ui.getByRole('button', { name: 'File', exact: true }).click();
  await ui.getByRole('menuitem', { name: 'Preferences' }).click();
  await ui.getByRole('switch', { name: 'Auto commit?' }).check();
  await ui.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(ui.getByText('Preferences saved')).toBeVisible();
  await ui.getByRole('button', { name: 'Close', exact: true }).click();
  if (!(await explorer.isVisible())) await ui.getByRole('button', { name: 'Object Explorer' }).click();
  await explorer.getByRole('button', { name: 'db1', exact: true }).click();
  await ui.getByRole('button', { name: 'Query Tool', exact: true }).click();
  await ui.getByRole('textbox', { name: 'Query', exact: true }).fill('ALTER TABLE orders ADD COLUMN gift_note text');
  await ui.getByRole('button', { name: /Execute script/ }).click();
  await expect(ui.getByRole('tabpanel', { name: 'Messages' })).toContainText('ALTER TABLE');
  await solved(page);
});

test('alertmanager-ui: a maintenance silence made in the browser, previewed first', async ({ page }) => {
  await openMission(page, 'alertmanager-ui', 3);
  const ui = await browser(page, /Alertmanager/);
  const checkout = ui.locator('.am-alert').filter({ hasText: 'service="checkout"' });
  await checkout.getByRole('button', { name: 'Silence' }).click();
  await expect(ui.getByRole('heading', { name: 'New Silence' })).toBeVisible();
  await expect(ui.getByLabel('Matcher 2 value')).toHaveValue('checkout');
  await ui.getByLabel('Comment').fill('CHG-1042 checkout DB upgrade');
  await ui.getByRole('button', { name: 'Preview Alerts' }).click();
  await expect(ui.getByRole('heading', { name: '1 affected alert' })).toBeVisible();
  await ui.getByRole('button', { name: 'Create' }).click();
  await expect(ui.getByRole('heading', { name: 'Silence', exact: true })).toBeVisible();
  await solved(page);
});

test('alertmanager-ui: the silence that matched too much, narrowed in the browser', async ({ page }) => {
  await openMission(page, 'alertmanager-ui', 4);
  const ui = await browser(page, /Alertmanager/);
  await ui.getByRole('checkbox', { name: 'Silenced' }).check();
  const payments = ui.locator('.am-alert').filter({ hasText: 'alertname="PaymentsDown"' });
  await payments.getByRole('button', { name: 'silenced' }).click();
  await expect(ui.getByText('staging DB migration')).toBeVisible();
  await ui.getByRole('button', { name: 'Edit' }).click();
  await ui.getByRole('button', { name: 'Add matcher' }).click();
  await ui.getByLabel('Matcher 2 label').fill('env');
  await ui.getByLabel('Matcher 2 value').fill('staging');
  await ui.getByRole('button', { name: 'Update' }).click();
  await expect(ui.locator('.am-facts').getByText('env="staging"')).toBeVisible();
  // On-call hears about payments at the group's next interval.
  await sh(page, 'sleep 70');
  await solved(page);
});

test('dbre-streaming boss: the order that stopped the warehouse', async ({ page }) => {
  await openMission(page, 'dbre-streaming', 6);
  const ui = await browser(page, /Kafka UI/);
  await ui.getByRole('table', { name: 'Clusters' }).getByRole('button', { name: 'shop' }).click();
  await ui.getByRole('navigation', { name: 'Kafka UI' }).getByRole('button', { name: 'Consumers' }).click();
  await ui.getByRole('table', { name: 'Consumer groups' }).getByRole('button', { name: 'warehouse' }).click();
  // One partition is far behind; its committed offset is the record nobody can read.
  const behind = ui.getByRole('table', { name: 'Partitions of orders' }).getByRole('row').filter({ hasText: 'wh1-3' }).getByRole('cell');
  const partition = await behind.nth(0).innerText();
  const offset = Number(await behind.nth(4).innerText());
  await ui.getByRole('button', { name: 'Topics', exact: true }).click();
  await ui.getByRole('table', { name: 'Topics' }).getByRole('button', { name: 'orders' }).click();
  await ui.getByRole('button', { name: 'Messages', exact: true }).click();
  await ui.getByLabel('Seek').selectOption('FROM_OFFSET');
  await ui.getByLabel('Offset', { exact: true }).fill(String(offset));
  await ui.getByLabel('Partitions').selectOption(partition);
  await ui.getByRole('button', { name: 'Submit' }).click();
  await ui.getByRole('button', { name: `Message ${offset} of partition ${partition}` }).click();
  await expect(ui.getByText('not valid JSON')).toBeVisible();
  const record = await ui.locator('.ku-content').innerText();
  // A copy on the dead letter topic.
  await ui.getByRole('button', { name: 'Topics', exact: true }).click();
  await ui.getByRole('button', { name: 'Add a Topic' }).click();
  await ui.getByLabel('Topic Name').fill('orders.dlq');
  await ui.getByLabel('Number of Partitions').fill('1');
  await ui.getByLabel('Replication Factor').fill('3');
  await ui.getByRole('button', { name: 'Create topic' }).click();
  await ui.getByRole('button', { name: 'Produce Message' }).click();
  await ui.getByRole('textbox', { name: 'Value', exact: true }).fill(record);
  await ui.getByRole('button', { name: 'Produce', exact: true }).click();
  await expect(ui.getByText('Message successfully sent')).toBeVisible();
  // Stop the consumers, step over that one record, start them again.
  await sh(page, 'ssh ubuntu@wh1 sudo systemctl stop warehouse');
  await ui.getByRole('navigation', { name: 'Kafka UI' }).getByRole('button', { name: 'Consumers' }).click();
  await ui.getByRole('table', { name: 'Consumer groups' }).getByRole('button', { name: 'warehouse' }).click();
  await ui.getByRole('button', { name: 'Reset offset' }).click();
  await ui.getByLabel('Reset Type').selectOption('OFFSET');
  await ui.getByLabel(`Partition #${partition}`).check();
  await ui.getByLabel(`Offset for partition ${partition}`).fill(String(offset + 1));
  await ui.getByRole('button', { name: 'Submit' }).click();
  await expect(ui.getByText('Consumer group offsets have been reset')).toBeVisible();
  await sh(page, 'ssh ubuntu@wh1 sudo systemctl start warehouse');
  await sh(page, 'sleep 900');
  await solved(page);
});

/** Log in to the OpenShift console as the developer, on the page of the project's topology. */
async function topology(page: Page, project: string, app?: RegExp) {
  const web = await browser(page, app);
  await web.getByRole('button', { name: 'htpasswd_provider' }).click();
  await web.getByLabel('Username').fill('developer');
  await web.getByLabel('Password').fill('developer');
  await web.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(web.getByRole('heading', { name: 'Projects' })).toBeVisible();
  const nav = async (name: string) => {
    const menu = web.getByRole('button', { name: 'Menu', exact: true });
    if (await menu.isVisible()) await menu.click();
    await web.getByRole('navigation', { name: 'Container Platform' }).getByRole('button', { name, exact: true }).click();
  };
  await nav('Topology');
  await web.getByLabel('Project', { exact: true }).selectOption(project);
  return { web, nav };
}

test('ocp-builds 1: from a Git address to a page, in the import form', async ({ page }) => {
  await openMission(page, 'ocp-builds', 1);
  await sh(page, 'oc new-project canteen');
  const { web } = await topology(page, 'canteen', /OpenShift/);
  await web.getByRole('button', { name: 'Add to Project' }).click();
  await web.getByRole('button', { name: /Import from Git/ }).click();
  await web.getByLabel('Git Repo URL').fill('https://github.com/acme/menu-board.git');
  await web.getByRole('button', { name: 'Validate' }).click();
  await expect(web.getByText('Builder Image(s) detected: Node.js')).toBeVisible();
  await web.getByRole('button', { name: 'Create', exact: true }).click();
  await solved(page);
});

test('ocp-console 2: the red ring gets its Secret', async ({ page }) => {
  await openMission(page, 'ocp-console', 2);
  const { web, nav } = await topology(page, 'shop');
  await web.getByRole('button', { name: /^Deployment checkout, 0 of 1 Pod/ }).click();
  await web.getByRole('button', { name: 'View logs' }).click();
  await web.getByLabel('Log', { exact: true }).first().selectOption('Previous log');
  await expect(web.getByText(/PAYMENT_TOKEN is not set/)).toBeVisible();
  await nav('Secrets');
  await web.getByRole('button', { name: 'payment-provider' }).click();
  await web.getByRole('button', { name: 'Add Secret to workload' }).click();
  await web.getByLabel('Add this secret to workload').selectOption('Deployment checkout');
  await web.getByLabel('Prefix').fill('PAYMENT_');
  await web.getByRole('button', { name: 'Save' }).click();
  await solved(page);
});

test("ocp-console boss: the sale that wouldn't start", async ({ page }) => {
  await openMission(page, 'ocp-console', 6);
  const { web, nav } = await topology(page, 'shop');
  // Green, and still the old version: its rollouts are paused.
  await web.getByRole('button', { name: /^Deployment sale, 3 of 3/ }).click();
  await web.getByRole('complementary').getByRole('button', { name: 'sale', exact: true }).first().click();
  await expect(web.getByText('sale is paused')).toBeVisible();
  await web.getByRole('button', { name: 'Actions' }).click();
  await web.getByRole('menuitem', { name: 'Resume rollouts' }).click();
  await nav('Routes');
  await web.getByRole('button', { name: 'sale', exact: true }).first().click();
  await web.getByRole('button', { name: 'Actions' }).click();
  await web.getByRole('menuitem', { name: 'Edit Route' }).click();
  await web.getByRole('button', { name: 'Remove alternate Service 1' }).click();
  await web.getByLabel('Insecure traffic').selectOption('Redirect');
  await web.getByRole('button', { name: 'Save' }).click();
  await expect(web.getByText('Accepted')).toBeVisible();
  await nav('Deployments');
  await web.getByRole('button', { name: 'cart', exact: true }).click();
  await web.getByRole('tab', { name: 'Environment' }).click();
  await web.getByLabel('Add all from ConfigMap or Secret').selectOption('ConfigMap cart-settings');
  await web.getByRole('button', { name: 'Save' }).click();
  await solved(page);
});

test('ocp-console 3: support may look, and the terminal gets its login from the console', async ({ page }) => {
  await openMission(page, 'ocp-console', 3);
  const { web } = await topology(page, 'shop');
  await web.getByLabel('Address').fill('https://console-openshift-console.apps.ocp4.example.com/k8s/ns/shop/rolebindings');
  await web.getByRole('button', { name: 'Go', exact: true }).click();
  await web.getByRole('button', { name: 'Create RoleBinding' }).click();
  await web.getByLabel('Name', { exact: true }).fill('support-view');
  await web.getByLabel('Role name').selectOption({ label: 'view' });
  await web.getByLabel('Subject name').fill('support');
  await web.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(web.getByText('support-view')).toBeVisible();
  await web.getByRole('button', { name: 'User menu' }).click();
  await web.getByRole('menuitem', { name: 'Copy login command' }).click();
  await web.getByRole('button', { name: 'Display Token' }).click();
  await sh(page, (await web.getByLabel('Login command').textContent())!);
  await sh(page, 'oc logs deployment/storefront -n shop > ~/storefront.log');
  await solved(page);
});

test('ocp-console 4: one visitor in ten, by the weights of the route form', async ({ page }) => {
  await openMission(page, 'ocp-console', 4);
  const { web, nav } = await topology(page, 'shop');
  await web.getByRole('button', { name: /^Deployment storefront-next, Scaled to 0/ }).click();
  await web.getByRole('tab', { name: 'Details' }).click();
  await web.getByRole('button', { name: 'Increase the Pod count' }).click();
  await nav('Routes');
  await web.getByRole('button', { name: 'storefront', exact: true }).first().click();
  await web.getByRole('button', { name: 'Actions' }).click();
  await web.getByRole('menuitem', { name: 'Edit Route' }).click();
  await web.getByRole('button', { name: 'Add alternate Service' }).click();
  await web.getByLabel('Alternate Service 1', { exact: true }).selectOption('storefront-next');
  await web.getByLabel('Weight', { exact: true }).fill('90');
  await web.getByLabel('Alternate Service 1 weight').fill('10');
  await web.getByRole('button', { name: 'Save' }).click();
  await solved(page);
});
