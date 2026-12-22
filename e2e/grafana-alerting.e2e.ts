import { browser, capture, expect, openMission, sandbox, test } from './fixtures';
import type { Locator, Page } from '@playwright/test';

async function login(page: Page): Promise<Locator> {
  const ui = await browser(page, /Grafana/);
  await ui.getByPlaceholder('email or username').fill('admin');
  await ui.getByPlaceholder('password').fill('admin');
  await ui.getByRole('button', { name: 'Log in' }).click();
  await ui.getByRole('button', { name: 'Skip' }).click();
  await ui.getByRole('button', { name: 'Alerting', exact: true }).first().click();
  return ui;
}

test('Grafana alerting: a webhook contact point, a rule that fires, a silence @phone', async ({ page }) => {
  await sandbox(page, 'observability');
  const ui = await login(page);

  // A webhook contact point, tested before it is saved.
  await ui.getByRole('button', { name: 'Contact points' }).click();
  await ui.getByRole('button', { name: '+ Add contact point' }).click();
  await ui.getByLabel('Name', { exact: true }).fill('ops-webhook');
  await ui.getByLabel('Integration 1', { exact: true }).last().selectOption('webhook');
  await ui.getByLabel('URL 1').fill('http://localhost:9000/alerts');
  await ui.getByRole('button', { name: 'Test' }).click();
  await expect(ui.getByText('Test notification sent.')).toBeVisible();
  await ui.getByRole('button', { name: 'Save contact point' }).click();
  await expect(ui.getByText('ops-webhook').first()).toBeVisible();

  // A rule on the 5xx rate, previewed, in a new folder and a 10 s group.
  await ui.getByRole('button', { name: 'Alert rules' }).click();
  await ui.getByRole('button', { name: '+ New alert rule' }).click();
  await ui.getByPlaceholder('Give your alert rule a name').fill('Checkout errors');
  await ui.getByLabel('Query A').fill('sum by (service) (rate(http_requests_total{status=~"5.."}[5m]))');
  await ui.getByRole('button', { name: 'Preview' }).click();
  await expect(ui.getByRole('table', { name: 'Preview' }).getByText('service=checkout', { exact: true })).toBeVisible();
  await ui.getByLabel('Folder').selectOption('__new__');
  await ui.getByLabel('New folder name').fill('Shop');
  await ui.getByRole('combobox', { name: /^Evaluation group/ }).selectOption('__new__');
  await ui.getByLabel('Evaluation group name').fill('shop');
  await ui.getByLabel('Evaluation interval').fill('10s');
  await ui.getByLabel('Pending period').fill('20s');
  await ui.getByRole('combobox', { name: /^Contact point/ }).selectOption('ops-webhook');
  await ui.getByRole('button', { name: 'Save rule and exit' }).last().click();

  // The view page watches the rule: Pending, then Firing.
  await expect(ui.getByRole('heading', { name: 'Checkout errors' })).toBeVisible();
  await expect(ui.getByText('Firing').first()).toBeVisible({ timeout: 20_000 });
  // Silence it.
  await ui.getByRole('button', { name: 'Silences' }).click();
  await ui.getByRole('button', { name: '+ Add silence' }).click();
  await ui.getByLabel('Label 1').fill('alertname');
  await ui.getByLabel('Value 1').fill('Checkout errors');
  await ui.getByLabel('Comment').fill('Payments are being fixed');
  await ui.getByRole('button', { name: 'Save silence' }).click();
  await expect(ui.getByText('Payments are being fixed')).toBeVisible();

  // The webhook got the firing notification.
  expect(await capture(page, 'grep -c FIRING /var/log/webhook-receiver/requests.log')).toMatch(/^[1-9]/);
});

test('Alerting in Grafana, boss: the pager that never rang, fixed in the UI', async ({ page }) => {
  await openMission(page, 'grafana-alerting', 6);
  const ui = await login(page);

  // 1. The rule was paused: resume it.
  await ui.getByRole('button', { name: 'Payments errors', exact: true }).click();
  await ui.getByRole('button', { name: 'Resume evaluation' }).click();

  // 2. The contact point posts to a port where nothing listens.
  await ui.getByRole('button', { name: 'Contact points' }).click();
  await ui.getByLabel('Contact point oncall-webhook').getByRole('button', { name: 'Edit' }).click();
  await ui.getByRole('button', { name: 'Test' }).click();
  await expect(ui.getByText(/connection refused/).first()).toBeVisible();
  await ui.getByLabel('URL 1').fill('http://localhost:9000/page');
  await ui.getByRole('button', { name: 'Test' }).click();
  await expect(ui.getByText('Test notification sent.')).toBeVisible();
  await ui.getByRole('button', { name: 'Save contact point' }).click();

  // 3. A week-long silence swallows every page.
  await ui.getByRole('button', { name: 'Silences' }).click();
  await ui.getByRole('button', { name: 'Expire' }).click();

  // The rule fires and the page goes out.
  await ui.getByRole('button', { name: 'Alert rules' }).click();
  await expect(page.getByText(/Boss defeated|Mission complete/).first()).toBeVisible({ timeout: 30_000 });
});

test('A week on call, Monday: the noisy alert gets a pending period in the rule editor', async ({ page }) => {
  await page.goto('/projects/incident-week');
  await page.locator('.xterm').first().waitFor({ state: 'attached', timeout: 60_000 });
  await expect(page.getByText('Monday: the alert that cried wolf').first()).toBeVisible();
  // The night's pages are in the mailbox.
  expect(Number(await capture(page, "grep -c 'Subject: \\[FIRING:1\\] Checkout latency' /var/mail/student"))).toBeGreaterThan(3);
  const ui = await login(page);
  await ui.getByRole('button', { name: 'Checkout latency', exact: true }).click();
  await ui.getByRole('button', { name: 'Edit', exact: true }).click();
  await ui.getByLabel('Pending period').fill('10m');
  await ui.getByRole('button', { name: 'Save rule and exit' }).last().click();
  await expect(ui.getByRole('heading', { name: 'Checkout latency' })).toBeVisible();
  await expect(page.getByRole('heading', { name: /Stage complete/ })).toBeVisible({ timeout: 30_000 });
});
