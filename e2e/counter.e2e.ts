import { expect, test as base } from '@playwright/test';

/**
 * Step 134: what the visitor counter sends (GoatCounter's /count endpoint, our own sender). The counter host is
 * answered here, never reached. The shared fixture opts every other test out of counting.
 */
const test = base;
const COUNTER = /^https:\/\/[^/]+\.goatcounter\.com\/count\?/;

test('page views and events go to the counter with only their documented, anonymous fields', async ({ page }) => {
  const hits: Record<string, string>[] = [];
  await page.route(COUNTER, (route) => {
    hits.push(Object.fromEntries(new URL(route.request().url()).searchParams));
    return route.fulfill({ status: 200, contentType: 'image/gif', body: '' });
  });
  await page.route((url) => url.hostname !== 'localhost' && !COUNTER.test(url.href), (route) => route.abort());

  await page.goto('/about?utm_campaign=launch&utm_source=newsletter&email=someone%40example.org');
  await expect.poll(() => hits.length).toBeGreaterThan(0);
  const first = hits[0];
  expect(first.p).toBe('/about');
  expect(first.t).toBe('About & disclaimers · Opsipelago: learn DevOps and more');
  expect(first.q).toBe('?utm_campaign=launch&utm_source=newsletter');
  expect(first.e).toBeUndefined();
  // Counted once, the campaign tags leave the address bar; anything else in it stays (step 200).
  await expect(page).toHaveURL(/\/about\?email=someone%40example\.org$/);
  expect(Object.keys(first).sort()).toEqual(expect.arrayContaining(['p', 'rnd', 't']));
  for (const k of Object.keys(first)) expect(['p', 't', 'r', 'q', 'b', 'rnd']).toContain(k);

  // An event: the theme toggle in the header.
  await page.locator('header.app-header').getByRole('button', { name: /^Theme:/ }).click();
  await expect.poll(() => hits.find((h) => h.e === 'true')).toMatchObject({ p: 'theme-changed', t: 'The theme was changed' });

  // A later page view carries no referrer or campaign.
  await page.getByRole('contentinfo').getByRole('link', { name: 'Every lesson' }).click();
  await expect.poll(() => hits.find((h) => h.p === '/lessons')).toBeTruthy();
  expect(hits.find((h) => h.p === '/lessons')!.q).toBeUndefined();

  // Switching the counter off in the settings stops it at once, without a reload.
  await page.goto('/profile#settings');
  const before = hits.length;
  await page.getByRole('checkbox', { name: /count/i }).uncheck();
  await page.locator('header.app-header').getByRole('button', { name: /^Theme:/ }).click();
  await page.getByRole('contentinfo').getByRole('link', { name: 'Privacy' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Privacy' })).toBeVisible();
  await page.waitForTimeout(300);
  expect(hits.slice(before).filter((h) => h.p !== '/profile')).toEqual([]);
});

test('the Privacy page lists every event @phone', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('opsipelago-no-count', '1'));
  await page.goto('/privacy');
  for (const name of ['first-visit-notice-dismissed', 'path-selected', 'exam-finished', 'card-shared', 'progress-transferred', 'theme-changed']) {
    await expect(page.getByText(name, { exact: true })).toBeVisible();
  }
  await expect(page.getByText(/no script from GoatCounter is\s+loaded/)).toBeVisible();
});
