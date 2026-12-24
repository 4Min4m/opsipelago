import { browser, expect, screen, sh, test } from './fixtures';

/** Step 128a: the exam simulator — the notice and consent, a sitting with flags and a pausable clock, the results. */

test('an exam simulator sitting: consent, flag, pause, finish, results @phone', async ({ page }) => {
  await page.goto('/exam-sims/cka-sim');
  await expect(page.getByRole('heading', { name: 'Before you start' })).toBeVisible();
  const start = page.getByRole('button', { name: 'Start the timer' });
  await expect(start).toBeDisabled();
  await page.getByLabel('I understand this is practice.').check();
  await start.click();

  await expect(page.locator('.xs-timer')).toHaveText(/^\d\d:\d\d:\d\d$/);
  const flag = page.locator('.xs-flag:visible');
  await expect(flag).toHaveAttribute('aria-pressed', 'false');
  await flag.click();
  await expect(flag).toHaveAttribute('aria-pressed', 'true');
  await expect(flag).toContainText('⚑ Flagged');

  await page.getByRole('button', { name: 'Pause' }).click();
  const paused = page.getByRole('dialog', { name: 'Paused' });
  await expect(paused).toBeVisible();
  const frozen = await page.locator('.xs-timer').textContent();
  await page.waitForTimeout(1500);
  await expect(page.locator('.xs-timer')).toHaveText(frozen ?? '');
  await paused.getByRole('button', { name: 'Resume' }).click();
  await expect(paused).toBeHidden();

  await page.getByRole('button', { name: 'Finish' }).click();
  const confirm = page.getByRole('dialog', { name: 'Finish and score?' });
  await expect(confirm).toContainText('1 flagged task.');
  await confirm.getByRole('button', { name: 'Yes, finish and score' }).click();

  await expect(page.getByText('Not passed yet')).toBeVisible();
  await expect(page.getByText('Not an official certification.')).toBeVisible();
  await page.getByRole('button', { name: /^Review all \d+ tasks$/ }).click();
  await expect(page.getByRole('region', { name: 'Every task' })).toBeVisible();
});

test('the cloud operations simulator: the AWS Console works in a sitting, beside the terminal @phone', async ({ page }) => {
  await page.goto('/exam-sims/cloud-ops-sim');
  await page.getByLabel('I understand this is practice.').check();
  await page.getByRole('button', { name: 'Start the timer' }).click();
  await expect(page.locator('.xs-timer')).toHaveText(/^\d\d:\d\d:\d\d$/);
  const ui = await browser(page, /AWS Console/);
  await ui.getByRole('button', { name: 'Fill in' }).click();
  await ui.getByRole('button', { name: 'Sign in' }).click();
  await ui.getByRole('button', { name: 'Services', exact: true }).click();
  await ui.getByRole('menuitem', { name: /S3/ }).click();
  await expect(ui.getByText('kettle-exports')).toBeVisible();
});

test('the Terraform simulator: a task directory answers terraform in a sitting @phone', async ({ page }) => {
  await page.goto('/exam-sims/terraform-sim');
  await page.getByLabel('I understand this is practice.').check();
  await page.getByRole('button', { name: 'Start the timer' }).click();
  await expect(page.locator('.xs-timer')).toHaveText(/^\d\d:\d\d:\d\d$/);
  await sh(page, 'cd exam/network && terraform init > /dev/null; terraform validate');
  await expect.poll(() => screen(page)).toContain('Reference to undeclared resource');
});

test('the OpenShift simulator: oc and the web console show the same cluster in a sitting @phone', async ({ page }) => {
  await page.goto('/exam-sims/openshift-admin-sim');
  await expect(page.getByText(/OpenShift is a trademark of Red Hat, Inc\./).first()).toBeVisible();
  await page.getByLabel('I understand this is practice.').check();
  await page.getByRole('button', { name: 'Start the timer' }).click();
  await expect(page.locator('.xs-timer')).toHaveText(/^\d\d:\d\d:\d\d$/);
  await sh(page, 'oc whoami; oc get mcp worker -o jsonpath={.spec.paused}');
  await expect.poll(() => screen(page)).toMatch(/kube:admin\s+true/);
  const ui = await browser(page, /OpenShift/);
  await expect(ui.getByRole('button', { name: /Log in/i }).or(ui.getByText('kubeadmin')).first()).toBeVisible();
});
