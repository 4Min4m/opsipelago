import { ROADMAPS } from '../src/game/roadmaps';
import { expect, openMission, sh, test } from './fixtures';

/** Step 133a: the public achievement pages a shared link opens, and the lesson index. */

test('a shared achievement link explains it honestly and invites the visitor in @phone', async ({ page }) => {
  await page.goto('/achievements/path');
  await expect(page.getByRole('heading', { level: 1, name: 'Path complete' })).toBeVisible();
  await expect(page.getByText('Practice achievement on Opsipelago. Not an official certification.')).toBeVisible();
  await expect(page.getByText(/You earned this/)).toHaveCount(0);
  await page.getByRole('link', { name: 'Try the first mission' }).click();
  await expect(page).toHaveURL(/\/lessons\/linux-basics\/1$/);
  await page.goto('/achievements/nope');
  await expect(page.getByRole('heading', { name: 'Off the map.' })).toBeVisible();
});

test('someone who earned a badge sees when, and its place on the profile', async ({ page }) => {
  await openMission(page, 'linux-basics', 1);
  await sh(page, 'cd ~/projects/website');
  await sh(page, 'cat todo.txt');
  await expect(page.getByText(/Mission complete|Next mission/).first()).toBeVisible();
  await page.goto('/achievements/first-mission');
  await expect(page.getByRole('heading', { level: 1, name: 'First steps' })).toBeVisible();
  await expect(page.getByText(/You earned this on \d{4}-\d{2}-\d{2}\./)).toBeVisible();
  await page.getByRole('link', { name: 'See it on your profile' }).click();
  await expect(page).toHaveURL(/\/profile\/first-mission$/);
  await expect(page.locator('#badge-first-mission')).toHaveClass(/focused/);
});

test('the lesson index lists every path by stage, and its lessons open @phone', async ({ page }) => {
  await page.goto('/lessons');
  await expect(page.getByRole('heading', { level: 1, name: 'Every lesson' })).toBeVisible();
  const paths = page.getByRole('navigation', { name: 'Career paths' }).getByRole('link');
  await expect(paths).toHaveCount(ROADMAPS.length);
  const sre = page.locator('#path-sre');
  await expect(sre.getByRole('heading', { level: 3 }).first()).toBeVisible();
  await sre.getByRole('link', { name: 'Finding your way around' }).click();
  await expect(page).toHaveURL(/\/lessons\/linux-basics\/1$/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
