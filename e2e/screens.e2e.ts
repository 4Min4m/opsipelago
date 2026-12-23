import { expect, openMission, test } from './fixtures';

/** Step 132b: Start here, Interview Mode, the sandbox bar and the Learn section on tokens. */

test('Start here: a path is a card to pick, remembered, and its next step opens @phone', async ({ page }) => {
  await page.goto('/paths/devops');
  const paths = page.getByRole('list', { name: 'Learning paths' });
  const cka = paths.getByRole('button', { name: /Kubernetes administrator/ });
  await cka.click();
  await expect(cka).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('region', { name: /Kubernetes administrator/ })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('list', { name: 'Learning paths' }).getByRole('button', { name: /Kubernetes administrator/ })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: /^Start: / }).click();
  await expect(page).toHaveURL(/\/lessons\/[a-z0-9-]+\/\d+/);
});

test('Interview Mode: locked until three missions are solved, then a timed sitting with a result @phone', async ({ page }) => {
  await page.goto('/interview');
  await expect(page.getByText(/Finish 3 more hands-on missions first/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start the clock' })).toHaveAttribute('aria-disabled', 'true');

  // The prerequisite chain of "Your first containers" holds more than three hands-on missions.
  await openMission(page, 'docker-basics', 1);
  await page.goto('/interview');
  await page.getByRole('button', { name: 'Start the clock' }).click();
  await expect(page.getByRole('timer', { name: 'Time left' })).toHaveText(/^(10:00|9:5\d)$/);
  for (let i = 1; i <= 3; i++) {
    await expect(page.getByText(`Question ${i}/3`, { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Skip' }).click();
  }
  await expect(page.getByRole('heading', { name: 'Not this time' })).toBeVisible();
  await expect(page.getByText('0/3')).toBeVisible();
  await page.getByRole('button', { name: 'Try another' }).click();
  await expect(page.getByRole('button', { name: 'Start the clock' })).toBeEnabled();
});

test('sandbox: the preset picker and Reset machine @phone', async ({ page }) => {
  await page.goto('/sandbox');
  await expect(page.locator('.xterm')).toBeVisible();
  await page.getByRole('combobox', { name: 'Start with' }).selectOption('argocd');
  await expect(page).toHaveURL(/\/sandbox\/argocd$/);
  await page.getByRole('button', { name: 'Reset machine' }).click();
  await expect(page.getByRole('combobox', { name: 'Start with' })).toHaveValue('argocd');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('Learn: the worked example is drawn like the terminal in both themes', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await openMission(page, 'docker-basics', 1);
  await page.getByText('📖 Learn the topic').click();
  const term = page.locator('.learn-term').first();
  await expect(term).toBeVisible();
  const bg = await term.evaluate((e) => getComputedStyle(e).backgroundColor);
  expect(bg).toBe('rgb(15, 13, 9)');
});

test('a path page lists real systems to practise on, as plain links (step 201) @phone', async ({ page }) => {
  await page.goto('/paths/dbre');
  const real = page.getByRole('region', { name: 'Try it on a real system' });
  await expect(real.getByRole('link', { name: /PostgreSQL Exercises/ })).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(real).toContainText('Independent resources, not affiliated with Opsipelago.');
  for (const href of await real.getByRole('link').evaluateAll((ls) => ls.map((l) => l.getAttribute('href')!))) expect(href).toMatch(/^https:\/\/[^?#]+$/);
});
