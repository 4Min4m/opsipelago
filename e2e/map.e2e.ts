import { ISLAND_NAMES } from '../src/game/archipelago';
import { ROADMAPS } from '../src/game/roadmaps';
import { expect, lessonIndex, openMission, test } from './fixtures';

/** Step 124: the archipelago map (decision D2) — Base Camp, islands in the fog, waypoints, the side panel. */

test('a first visit: Base Camp open, the islands in the fog, the first waypoint ready @phone', async ({ page }) => {
  await page.goto('/map');
  await expect(page.getByRole('heading', { name: 'The Archipelago' })).toBeVisible();
  const camp = page.getByRole('region', { name: 'Base Camp, open' });
  await expect(camp).toBeVisible();
  await expect(page.getByRole('region', { name: 'DevOps Isle, not reached yet' })).toContainText('In the fog · clears after');
  const trail = camp.getByRole('group', { name: 'Base Camp waypoints' });
  const first = trail.getByRole('button').first();
  await expect(first).toHaveAttribute('aria-label', /, not started$/);
  await expect(trail.getByRole('button').nth(1)).toHaveAttribute('aria-label', /, locked\. Opens after /);
  // Keyboard: Tab reaches the trail, Enter opens the popover, Esc closes it and gives the focus back.
  await first.focus();
  await page.keyboard.press('Enter');
  const pop = page.getByRole('dialog');
  await expect(pop).toBeFocused();
  await expect(pop.getByRole('link', { name: 'Start' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(pop).toHaveCount(0);
  await expect(first).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(trail.getByRole('button').nth(1)).toBeFocused();
  // The side panel.
  const log = page.getByRole('complementary', { name: 'Your expedition' });
  await expect(log.getByText('Mission 1 of 2')).toBeVisible();
  await log.getByRole('link', { name: 'Start mission' }).click();
  await expect(page).toHaveURL(/\/lessons\/linux-basics\/1$/);
});

test('progress shows on the map: in progress, Continue, an island explored', async ({ page }) => {
  await openMission(page, 'files-permissions', 2);
  await page.goto('/map');
  await expect(page.getByRole('region', { name: 'Base Camp, exploring' })).toBeVisible();
  const trail = page.getByRole('group', { name: 'Base Camp waypoints' });
  await expect(trail.getByRole('button').first()).toHaveAttribute('aria-label', /, done$/);
  await expect(trail.getByRole('button').nth(1)).toHaveAttribute('aria-label', /, in progress$/);
  await expect(page.getByText('1 island explored.')).toBeVisible();
  const log = page.getByRole('complementary', { name: 'Your expedition' });
  await log.getByRole('link', { name: 'Continue mission' }).click();
  await expect(page).toHaveURL(/\/lessons\/files-permissions\/2$/);
});

test('My path switches the role; a path\'s full trail opens at /map/<roadmap>', async ({ page }) => {
  await page.goto('/map');
  const chips = page.getByRole('group', { name: 'Career path' });
  await chips.getByRole('button', { name: 'SRE' }).click();
  await expect(chips.getByRole('button', { name: 'SRE' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.roadmap-select')).toHaveValue('sre');
  await page.getByRole('region', { name: /^Cloud Isle/ }).getByRole('link', { name: 'Open the full trail' }).click();
  await expect(page).toHaveURL(/\/map\/cloud$/);
  await expect(page.locator('.roadmap-select')).toHaveValue('cloud');
  await expect(page.locator('.skill-tree')).toBeVisible();
  await page.getByRole('link', { name: '← The Archipelago' }).click();
  await expect(page).toHaveURL(/\/map$/);
});

test('from 768 px the islands are drawn on the sea; below it they are a list @phone', async ({ page }) => {
  await page.goto('/map');
  const wide = (page.viewportSize()?.width ?? 0) >= 768;
  const sea = page.getByRole('region', { name: /^Archipelago map/ });
  if (!wide) {
    await expect(sea).toHaveCount(0);
    await expect(page.getByRole('list', { name: 'Islands' })).toBeVisible();
    return;
  }
  await expect(sea).toBeVisible();
  await expect(page.getByRole('list', { name: 'Islands' })).toHaveCount(0);
  // Every island sits on the sea, and every path has a trail from Base Camp.
  const box = (await sea.boundingBox())!;
  const boxes: [string, { x: number; y: number; width: number; height: number }][] = [];
  for (const name of new Set(Object.values(ISLAND_NAMES))) {
    const b = (await sea.getByRole('region', { name: new RegExp(`^${name},`) }).boundingBox())!;
    expect(b.x, name).toBeGreaterThanOrEqual(box.x);
    expect(b.y, name).toBeGreaterThanOrEqual(box.y - 1);
    expect(b.y + b.height, name).toBeLessThanOrEqual(box.y + box.height + 1);
    boxes.push([name, b]);
  }
  // No two islands overlap (step 163 put a seventh one at the top centre).
  for (const [i, [a, p]] of boxes.entries())
    for (const [b, q] of boxes.slice(i + 1)) {
      const apart = p.x + p.width <= q.x + 1 || q.x + q.width <= p.x + 1 || p.y + p.height <= q.y + 1 || q.y + q.height <= p.y + 1;
      expect(apart, `${a} overlaps ${b}`).toBe(true);
    }
  await expect(sea.locator('line.dq-sea__trail')).toHaveCount(ROADMAPS.filter((r) => r.island !== false).length);
  await expect(sea.locator('line[data-island="ml-engineer"]')).toHaveClass(/is-open/);
  await expect(sea.locator('line[data-island="sre"]')).not.toHaveClass(/is-open/);
  // A lower island opens its popover upwards, over the sea.
  const ml = sea.getByRole('group', { name: 'ML Isle waypoints' }).getByRole('button').first();
  await ml.click();
  const pop = page.getByRole('dialog');
  await expect(pop).toBeVisible();
  const p = (await pop.boundingBox())!;
  expect(p.y + p.height).toBeLessThanOrEqual((await ml.boundingBox())!.y);
  expect(p.y).toBeGreaterThanOrEqual(box.y);
  // Tab moves from one island's trail to the next island's links.
  await page.keyboard.press('Escape');
  await expect(ml).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(sea.getByRole('region', { name: /^ML Isle/ }).getByRole('link', { name: 'Open the full trail' })).toBeFocused();
});

test('the Junior path (step 187) has no island: Base Camp is its island and opens its full trail @phone', async ({ page }) => {
  await page.goto('/map');
  const chips = page.getByRole('group', { name: 'Career path' });
  await chips.getByRole('button', { name: 'Junior' }).click();
  await expect(page.locator('.roadmap-select')).toHaveValue('junior');
  await expect(page.getByRole('region', { name: /^Junior/ })).toHaveCount(0);
  await page.getByRole('region', { name: /^Base Camp/ }).getByRole('link', { name: 'Open the full trail' }).click();
  await expect(page).toHaveURL(/\/map\/junior$/);
  await expect(page.locator('.skill-tree')).toBeVisible();
  await expect(page.locator('.skill-tree')).toContainText('Your first job on an ops team');
});

test('open islands hold their name, waypoints and link, on a tablet and on a desktop (step 214)', async ({ page }) => {
  // Every island open, so every one has a row of waypoints.
  const index = lessonIndex();
  const start = ['network-tools', 'bash-scripting', 'k8s-troubleshooting', 'docker-basics', 'images-dockerfile', 'text-processing', 'git-basics', 'k8s-scheduling', 'aws-fundamentals', 'incident-response'];
  await openMission(page, 'k8s-ingress-netpol', 1, { done: start.flatMap((id) => index.get(id)!.missions) });
  await page.goto('/map');
  for (const width of [768, 1024, 1280]) {
    await page.setViewportSize({ width, height: 1000 });
    const isles = page.locator('.dq-sea__isle');
    await expect(isles).toHaveCount(ROADMAPS.filter((r) => r.island !== false).length + 1);
    const out = await isles.evaluateAll((els) =>
      els.flatMap((el) => {
        const box = el.getBoundingClientRect();
        return [...el.children].filter((c) => {
          const b = c.getBoundingClientRect();
          return b.top < box.top + 4 || b.bottom > box.bottom - 4 || b.left < box.left - 1 || b.right > box.right + 1;
        }).map((c) => `${el.getAttribute('aria-label')}: ${c.textContent}`);
      }),
    );
    expect(out, `${width} px`).toEqual([]);
    if (process.env.SHOT) await page.locator('.dq-sea').screenshot({ path: `${process.env.SHOT}/open-${width}.png` });
  }
});
