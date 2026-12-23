import { expect, test } from './fixtures';

/** Step 123: the landing page at `/` (design 01-landing, brief §4.4). */

test('the sections come in the brief\'s order, with numbers from the content @phone', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your ops expedition starts here.');
  // The mini-sandbox's console panel has its own heading inside the hero: not a section of the page.
  const order = await page.locator('h1, h2, [aria-label="Numbers"], [aria-label="Features"], [aria-label="The honest part"], footer').evaluateAll((els) =>
    els.filter((e) => !e.closest('.dq-console')).map((e) => e.getAttribute('aria-label') ?? (e.tagName === 'FOOTER' ? 'footer' : e.textContent)),
  );
  expect(order).toEqual(['Your ops expedition starts here.', 'Numbers', 'Your first 30 minutes', 'How it works', 'Features', 'The honest part', 'footer']);
  // Every career path is named right under the headline, and its chip opens that path's page.
  const paths = page.getByRole('navigation', { name: 'Career paths' }).getByRole('link');
  expect(await paths.allTextContents()).toEqual(expect.arrayContaining(['DevOps', 'ML Engineer', 'SRE', 'Platform', 'Cloud']));
  await expect(paths.first()).toHaveAttribute('href', '/paths/devops');
  const nums = page.getByRole('region', { name: 'Numbers' }).locator('dd');
  await expect(nums).toHaveCount(6);
  for (const n of await nums.allTextContents()) expect(Number(n)).toBeGreaterThan(0);
  // The same counts appear in the copy.
  await expect(page.getByRole('heading', { name: `${await nums.first().textContent()} missions in a terminal that can't break` })).toBeVisible();
  await expect(page.getByText('Free · Simulated · Unofficial · Built with AI assistance')).toBeVisible();
});

test('a first visit starts the first mission; a returning visitor is offered the way back', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Start your first mission' }).click();
  await expect(page).toHaveURL(/\/lessons\/linux-basics\/1$/);
  await expect(page.locator('.xterm').first()).toBeAttached({ timeout: 60_000 });
  await page.evaluate(() => {
    const k = 'opsipelago-progress';
    const saved = JSON.parse(localStorage.getItem(k)!);
    saved.state.shared.missions['find-the-todo'] = { bestXp: 20, completions: 1, firstCompletedAt: new Date().toISOString(), noHints: true, onPar: true };
    localStorage.setItem(k, JSON.stringify(saved));
  });
  await page.goto('/');
  // `/` stays the landing page for a returning visitor: no redirect, a way back to the next mission instead.
  await expect(page).toHaveURL(/\/$/);
  await page.getByRole('link', { name: 'Continue where you left off' }).click();
  await expect(page).toHaveURL(/\/lessons\/linux-basics\/2$/);
});

test('the mini-sandbox loads the simulator only when asked, runs real commands and never touches progress @phone', async ({ page }) => {
  const scripts: string[] = [];
  page.on('request', (r) => r.resourceType() === 'script' && scripts.push(new URL(r.url()).pathname));
  await page.goto('/');
  const sandbox = page.locator('.dq-mini');
  await expect(sandbox.getByRole('group', { name: 'Suggested commands' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  const sim = (list: string[]) => list.filter((s) => /\/(miniEngine|kube|docker|git|initialState|controllers)-/.test(s));
  expect(sim(scripts)).toEqual([]);
  const progress = await page.evaluate(() => localStorage.getItem('opsipelago-progress'));

  await sandbox.getByRole('button', { name: 'kubectl get pods' }).click();
  const log = sandbox.getByRole('log');
  await expect(log).toContainText(/web-\S+\s+1\/1\s+Running/, { timeout: 60_000 });
  expect(sim(scripts).length).toBeGreaterThan(0);
  const panel = page.getByRole('region', { name: 'Cluster Console (simulated Kubernetes)' });
  await expect(panel.locator('.dq-chip')).toHaveText('2/2 ready');

  await sandbox.getByRole('textbox', { name: 'Simulated terminal input' }).fill('kubectl scale deploy web --replicas=4');
  await page.keyboard.press('Enter');
  await expect(log).toContainText('deployment.apps/web scaled');
  await expect(panel.locator('.dq-chip')).toHaveText('4/4 ready', { timeout: 15_000 });
  await expect(panel.getByRole('listitem').filter({ hasText: /^web-/ })).toHaveCount(4);

  const del = sandbox.getByRole('button', { name: /^kubectl delete pod web-/ });
  const victim = (await del.textContent())!.split(' ').pop()!;
  await del.click();
  await expect(log).toContainText(`pod "${victim}" deleted`);
  await expect(panel.locator('.dq-chip')).toHaveText('4/4 ready', { timeout: 15_000 });

  await sandbox.getByRole('button', { name: 'help' }).click();
  await expect(log).toContainText('Try these (all simulated):');
  expect(await page.evaluate(() => localStorage.getItem('opsipelago-progress'))).toBe(progress);
});

test('on a phone: the menu opens, the theme switches, nothing scrolls sideways @phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto('/');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  const menu = page.getByRole('button', { name: 'Menu' });
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await menu.click();
  await expect(menu).toHaveAttribute('aria-expanded', 'true');
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name: 'Exams' }).click();
  await expect(page).toHaveURL(/\/exams$/);
  await page.goBack();
  await page.getByRole('button', { name: /^Theme: System/ }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('the footer links the content pages, the author and a report link', async ({ page }) => {
  await page.goto('/');
  const footer = page.locator('footer');
  for (const name of ['About & disclaimers', "What's simulated", 'Privacy', 'Terms of use', 'Sources', 'License', 'Export my progress']) await expect(footer.getByRole('link', { name })).toBeVisible();
  await expect(footer.getByRole('link', { name: /LinkedIn/ })).toHaveAttribute('target', '_blank');
  await expect(footer.getByRole('link', { name: 'Report a mistake' })).toBeVisible();
  await expect(footer.getByRole('link', { name: 'Suggest a lesson' })).toHaveAttribute('href', /template=lesson-request\.yml/);
  await footer.getByRole('link', { name: 'Privacy' }).click();
  await expect(page).toHaveURL(/\/privacy$/);
});
