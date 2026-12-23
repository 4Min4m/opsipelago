import { expect, openMission, phoneTab, sh, skipMoments, test } from './fixtures';

test('a boss fight: intro, HUD with a stopwatch, losing with what cost a heart, then winning and sharing @phone', async ({ page }) => {
  await openMission(page, 'troubleshooting', 1, { intro: true });
  const intro = page.getByRole('region', { name: 'CrashLoop at 3 AM' });
  await expect(intro).toContainText('summit boss');
  await expect(intro).toContainText('3 objectives');
  await expect(intro).toContainText('3 of 3 hearts');
  await intro.getByLabel(/Play with a timer/).check();
  await intro.getByRole('button', { name: 'Face the boss' }).click();
  await page.locator('.xterm').first().waitFor({ state: 'attached' });

  const hud = page.getByRole('group', { name: 'Boss fight: CrashLoop at 3 AM' });
  await expect(hud.getByRole('progressbar', { name: 'Objectives' })).toHaveAttribute('aria-valuetext', / of 3$/);
  await expect(hud.getByRole('timer')).toHaveAttribute('aria-label', /elapsed$/);

  // Three Checks with objectives open cost the three hearts.
  const lesson = phoneTab(page, 'Lesson');
  for (let i = 0; i < 3; i++) {
    if (await lesson.isVisible()) await lesson.click();
    await page.getByRole('button', { name: 'Check', exact: true }).click();
  }
  const terminalTab = phoneTab(page, 'Terminal');
  if (await terminalTab.isVisible()) await terminalTab.click();
  const lose = page.locator('.boss-lose');
  await expect(lose).toContainText('CrashLoop at 3 AM wins this round.');
  await expect(lose.getByRole('listitem')).toHaveCount(3);
  await lose.getByRole('button', { name: 'Read the walkthrough' }).click();
  await expect(page.getByLabel('Walkthrough')).toBeVisible();

  // With the walkthrough the mission counts, but it is not a win: no flag, nothing to share (step 200).
  const fix = async () => {
    if (await terminalTab.isVisible()) await terminalTab.click();
    await sh(page, 'docker rm -f db');
    await sh(page, 'docker run -d --name db --restart always -e POSTGRES_PASSWORD=s3cret -v pgdata:/var/lib/postgresql/data postgres');
  };
  const win = page.locator('.boss-win');
  await fix();
  await expect(page.getByText('Beat this boss without the walkthrough to claim the win.')).toBeVisible();
  await expect(win).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Share this win' })).toHaveCount(0);
  await skipMoments(page);

  // Again, alone.
  await page.reload();
  await intro.getByLabel(/Play with a timer/).check();
  await intro.getByRole('button', { name: 'Face the boss' }).click();
  await page.locator('.xterm').first().waitFor({ state: 'attached' });
  await fix();
  await expect(win).toContainText('Summit reached');
  await expect(win).toContainText('♥ 3 / 3');
  await skipMoments(page); // the win queues level-up and badge moments
  await win.getByRole('button', { name: 'Share this win' }).click();
  const sheet = page.getByRole('dialog', { name: 'Share this win' });
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText('I beat “CrashLoop at 3 AM”, a boss fight in a simulated terminal, in ');
  await expect(sheet.getByRole('link', { name: 'Bluesky' })).toHaveAttribute('href', /^https:\/\/bsky\.app\/intent\/compose\?text=I%20beat/);
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
});
