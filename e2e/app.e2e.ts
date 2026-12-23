import { expect, openMission, phoneTab, capture, sh, test } from './fixtures';

test('the map loads and the first mission can be played to the end @phone', async ({ page }) => {
  await page.goto('/map');
  await expect(page.getByRole('heading', { name: 'The Archipelago' })).toBeVisible();
  await page.goto('/lessons/linux-basics/1');
  await page.locator('.xterm').first().waitFor({ state: 'attached' });
  await sh(page, 'cd ~/projects/website');
  await sh(page, 'cat todo.txt');
  const task = phoneTab(page, 'Lesson');
  if (await task.isVisible()) await task.click();
  await expect(page.getByText('Mission complete').first()).toBeVisible();
});

test('a mission ticks its objectives, offers help when stuck and ends in place of the key row @phone', async ({ page }) => {
  await openMission(page, 'linux-basics', 2);
  await page.locator('.xterm').first().waitFor({ state: 'attached' });
  await sh(page, 'mkdir -p app/src');
  for (const f of ['a', 'b', 'c']) await sh(page, `cat ${f}`);
  const stuck = page.getByRole('region', { name: 'Stuck?' });
  await expect(stuck).toContainText('Three commands in a row failed');
  await stuck.getByRole('button', { name: 'Keep trying' }).click();
  await expect(stuck).toBeHidden();

  const lesson = phoneTab(page, 'Lesson');
  if (await lesson.isVisible()) await lesson.click();
  const objectives = page.getByRole('region', { name: 'Objectives' });
  await expect(objectives).toContainText('1 of 4');
  await page.getByRole('button', { name: /^Hint/ }).click();
  await expect(page.getByText('Hint 1 of 3')).toBeVisible();
  await page.getByRole('button', { name: /Next hint/ }).click();
  await expect(page.getByText('Hint 2 of 3')).toBeVisible();

  await sh(page, 'mkdir -p app/logs app/config');
  await sh(page, 'touch app/config/app.env');
  const success = page.locator('.dq-term__success');
  await expect(success).toContainText('Mission complete');
  await expect(success).toContainText('commands (par 2) · 2 hints');
  await expect(success.getByRole('button', { name: /back to the map/ })).toBeFocused();
  await expect(page.getByRole('toolbar', { name: 'Extra keys' })).toBeHidden();
});

test('Breach week, Monday: the workload behind the Falco alerts is contained and Tuesday starts on the same machine', async ({ page }) => {
  await page.goto('/projects/breach-week');
  await page.locator('.xterm').first().waitFor({ state: 'attached', timeout: 60_000 });
  await expect(page.getByText('Monday: something is reading passwords').first()).toBeVisible();
  expect(await capture(page, "ssh prod-node1 'journalctl -u falco --no-pager' | grep -c /etc/shadow")).toMatch(/^\d{2,}$/);
  await sh(page, "ssh prod-node1 'journalctl -u falco --no-pager' > ~/incident/falco.txt");
  await sh(page, 'kubectl -n shop get deployment metrics-agent -o yaml > ~/incident/workload.yaml');
  await sh(page, 'echo payment > ~/incident/stolen.txt');
  await sh(page, 'kubectl -n shop scale deployment metrics-agent --replicas=0');
  await sh(page, 'kubectl -n shop delete rolebinding metrics-agent');
  await expect(page.getByRole('heading', { name: /Stage complete/ })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: /Next stage/ }).click();
  await expect(page.getByText('Tuesday: replace what it took').first()).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => capture(page, 'ls ~/incident | tr "\\n" ,')).toContain('falco.txt,new-payment-key');
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
});
