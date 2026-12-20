import { browser, capture, expect, sandbox, test } from './fixtures';

test('Automation Server: sign in, run a parameterised build, read the stage view and console @phone', async ({ page }) => {
  await sandbox(page, 'jenkins');
  const ui = await browser(page, /Jenkins/);
  await expect(ui.getByRole('heading', { name: 'Sign in to Jenkins' })).toBeVisible();
  await expect(ui.getByText('Lab login')).toBeVisible();
  await ui.getByLabel('Username').fill('admin');
  await ui.getByLabel('Password').fill('wrong');
  await ui.getByRole('button', { name: 'Sign in' }).click();
  await expect(ui.getByRole('alert')).toContainText('Invalid username or password');
  await ui.getByLabel('Password').fill('lab-password');
  await ui.getByRole('button', { name: 'Sign in' }).click();
  await expect(ui.getByRole('button', { name: 'deploy', exact: true })).toBeVisible();
  await expect(ui.getByText('Automation Server Console')).toBeVisible();

  await ui.getByRole('button', { name: 'deploy', exact: true }).click();
  await expect(ui.getByRole('heading', { name: 'deploy' })).toBeVisible();
  const menu = ui.getByRole('button', { name: 'Menu' });
  if (await menu.isVisible()) await menu.click();
  await ui.getByRole('button', { name: 'Build with Parameters' }).click();
  await ui.getByLabel(/^ENV/).selectOption('prod');
  await ui.getByLabel(/^VERSION/).fill('1.4.2');
  await ui.getByRole('button', { name: 'Build', exact: true }).click();
  await expect(ui.getByText('Build scheduled')).toBeVisible();
  // The stage view gains a row for build #2; its Deploy cell opens the log at that stage.
  const cell = ui.getByRole('button', { name: /^Deploy, build 2: Success/ });
  await expect(cell).toBeVisible({ timeout: 15000 });
  await cell.click();
  await expect(ui.getByText('Deploying shop:1.4.2 to prod with token ****', { exact: true })).toBeVisible();
  await expect(ui.getByText('dpl_7f3a9c2e5b81d046')).toHaveCount(0);
  await expect(ui.getByText('Finished: SUCCESS')).toBeVisible();
});

test('Automation Server: take an agent offline, add a credential, both seen from the CLI', async ({ page }) => {
  await sandbox(page, 'jenkins');
  const ui = await browser(page, /Jenkins/);
  await ui.getByLabel('Username').fill('admin');
  await ui.getByLabel('Password').fill('lab-password');
  await ui.getByRole('button', { name: 'Sign in' }).click();
  await ui.getByRole('button', { name: 'agent-1' }).first().click();
  await expect(ui.getByRole('heading', { name: /agent-1/ })).toBeVisible();
  await ui.getByLabel('Reason for taking it offline').fill('disk full');
  await ui.getByRole('button', { name: 'Mark this node temporarily offline' }).click();
  await expect(ui.getByRole('button', { name: 'Bring this node back online' })).toBeVisible();
  await expect.poll(() => capture(page, 'curl -s -u $JENKINS_USER_ID:$JENKINS_API_TOKEN ${JENKINS_URL}computer/agent-1/api/json | jq -r .offline')).toBe('true');

  await page.getByLabel('Address').fill('http://jenkins.lab:8080/manage/credentials/store/system/domain/_/');
  await page.getByLabel('Address').press('Enter');
  await expect(ui.getByRole('heading', { name: 'Global credentials (unrestricted)' })).toBeVisible();
  await ui.getByRole('button', { name: 'Add Credentials' }).click();
  await ui.getByLabel('Kind').selectOption('secretText');
  await ui.getByLabel(/^Secret/).fill('s3cr3t-value');
  await ui.getByLabel(/^ID/).fill('slack-webhook');
  await ui.getByRole('button', { name: 'Create' }).click();
  await expect(ui.getByText('slack-webhook').first()).toBeVisible();
  await expect(ui.getByText('s3cr3t-value')).toHaveCount(0);
  await expect.poll(() => capture(page, 'java -jar ~/jenkins-cli.jar list-credentials system::system::jenkins | grep -c slack-webhook || true')).toBe('1');
});
