import { execFileSync } from 'node:child_process';
import { mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { browser, capture, expect, openMission, sandbox, screen, sh, test } from '../e2e/fixtures';

/**
 * Screenshots and GIFs for the README and the launch posts (`npm run media`, step 152). Each test plays a real flow
 * of the production build, as the e2e suite does, and writes its file to `docs/media/`. GIFs are cut from the test's
 * video: the clip starts at `clip.start()` and ends at `clip.save()`.
 */
const OUT = join(process.cwd(), 'docs/media');
mkdirSync(OUT, { recursive: true });

async function shot(page: Page, name: string): Promise<void> {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(OUT, `${name}.png`) });
}

/** Types a command at a readable speed and waits for the prompt. */
async function typeCmd(page: Page, cmd: string): Promise<void> {
  const before = await screen(page);
  await page.locator('.xterm').first().click();
  await page.keyboard.type(cmd, { delay: 45 });
  await page.waitForTimeout(250);
  await page.keyboard.press('Enter');
  await expect.poll(async () => {
    const text = await screen(page);
    const last = text.split('\n').filter((l) => l.trim()).pop() ?? '';
    return text !== before && /\$\s*$/.test(last);
  }).toBe(true);
  await page.waitForTimeout(700);
}

/** A GIF from the test's video, between `start()` and `save()`. */
function clip(page: Page, name: string, { width = 960, fps = 10 } = {}) {
  const t0 = Date.now();
  let from = 0;
  return {
    start: () => { from = (Date.now() - t0) / 1000; },
    save: async () => {
      const to = (Date.now() - t0) / 1000;
      const video = page.video();
      if (!video) throw new Error('no video: the media config records one');
      await page.close();
      const src = await video.path();
      const out = join(OUT, `${name}.gif`);
      const filter = `fps=${fps},scale=${width}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`;
      execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', String(Math.max(0, from)), '-to', String(to), '-i', src, '-vf', filter, '-loop', '0', out]);
      console.log(`${name}.gif: ${(statSync(out).size / 1e6).toFixed(2)} MB, ${(to - from).toFixed(1)} s`);
    },
  };
}

test.describe('GIFs', () => {

  test('hero: the first mission, from the first command to the success card', async ({ page }) => {
    const gif = clip(page, 'hero', { width: 1280, fps: 10 });
    await page.goto('/lessons/linux-basics/1');
    await page.locator('.xterm').first().waitFor({ state: 'attached', timeout: 60_000 });
    await expect.poll(async () => /\$\s*$/.test(await screen(page))).toBe(true);
    await page.waitForTimeout(600);
    gif.start();
    await page.waitForTimeout(800);
    await typeCmd(page, 'ls ~/projects');
    await typeCmd(page, 'ls ~/projects/website');
    await typeCmd(page, 'cd ~/projects/website');
    await typeCmd(page, 'cat todo.txt');
    await expect(page.getByText('Mission complete').first()).toBeVisible();
    await page.waitForTimeout(2500);
    await gif.save();
  });

  test('a command changes the console: a deployment appears and scales in the Cluster view', async ({ page }) => {
    const gif = clip(page, 'cluster');
    await sandbox(page, 'headlamp');
    await sh(page, 'clear');
    await page.getByRole('tab', { name: 'Cluster', exact: true }).click();
    await page.waitForTimeout(800);
    gif.start();
    await page.waitForTimeout(600);
    await typeCmd(page, 'kubectl create deployment web --image=ghcr.io/acme/shop:1.0 --replicas=2');
    await page.waitForTimeout(1200);
    await typeCmd(page, 'kubectl scale deployment web --replicas=5');
    await page.waitForTimeout(2000);
    await gif.save();
  });

  test('Argo CD: sync an app until it is Healthy', async ({ page }) => {
    const gif = clip(page, 'argocd-sync');
    await sandbox(page, 'argocd');
    await sh(page, 'argocd app create shop --repo https://github.com/acme/gitops.git --path apps/shop --dest-server https://kubernetes.default.svc --dest-namespace shop --sync-option CreateNamespace=true');
    await sh(page, 'kubectl port-forward svc/argocd-server -n argocd 8080:443');
    const password = await capture(page, "kubectl -n argocd get secret argocd-initial-admin-secret -o jsonpath='{.data.password}' | base64 -d");
    await sh(page, 'clear');
    const ui = await browser(page, /Argo CD/);
    await ui.getByLabel('Username').fill('admin');
    await ui.getByLabel('Password').fill(password);
    await ui.getByRole('button', { name: 'SIGN IN' }).click();
    const tile = ui.locator('article.ac-tile').filter({ hasText: 'apps/shop' }).first();
    await expect(tile).toContainText('OutOfSync');
    await page.waitForTimeout(500);
    gif.start();
    await page.waitForTimeout(1200);
    await tile.getByRole('button', { name: /SYNC$/ }).click();
    await expect(tile).toContainText('Healthy', { timeout: 30_000 });
    await page.waitForTimeout(2000);
    await gif.save();
  });
});

test.describe('screenshots', () => {
  test('the home page', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('link', { name: 'Start your first mission' }).first()).toBeVisible();
    await shot(page, 'home');
  });

  test('the map of career paths', async ({ page }) => {
    await page.goto('/map');
    await page.locator('svg').first().waitFor();
    await shot(page, 'map');
  });

  test('a mission mid-way: terminal, objectives and the Cluster view', async ({ page }) => {
    await sandbox(page, 'headlamp');
    await sh(page, 'clear');
    await sh(page, 'kubectl get pods -n shop');
    await page.getByRole('tab', { name: 'Cluster', exact: true }).click();
    await shot(page, 'cluster');
  });

  test('a boss fight', async ({ page }) => {
    await openMission(page, 'troubleshooting', 1, { intro: true });
    await shot(page, 'boss-intro');
    await page.getByRole('button', { name: 'Face the boss' }).click();
    await page.locator('.xterm').first().waitFor({ state: 'attached' });
    await expect.poll(async () => /\$\s*$/.test(await screen(page))).toBe(true);
    await shot(page, 'boss');
  });

  test('the simulated AWS console next to the terminal', async ({ page }) => {
    await sandbox(page, 'aws');
    await sh(page, 'aws s3 mb s3://shop-assets-prod');
    await sh(page, 'aws s3 mb s3://shop-logs-prod');
    const ui = await browser(page, /AWS Console/);
    await ui.getByRole('button', { name: 'Fill in' }).click();
    await ui.getByRole('button', { name: 'Sign in' }).click();
    await ui.getByRole('button', { name: 'Services', exact: true }).click();
    await ui.getByRole('menuitem', { name: /S3/ }).click();
    await expect(ui.getByText('shop-assets-prod')).toBeVisible();
    await shot(page, 'aws-console');
  });

  test('Grafana in the browser', async ({ page }) => {
    await sandbox(page, 'observability');
    const ui = await browser(page, /Grafana/);
    await ui.getByPlaceholder('email or username').fill('admin');
    await ui.getByPlaceholder('password').fill('admin');
    await ui.getByRole('button', { name: 'Log in' }).click();
    await ui.getByLabel('New password', { exact: true }).fill('s3cret-graf');
    await ui.getByLabel('Confirm new password').fill('s3cret-graf');
    await ui.getByRole('button', { name: 'Submit' }).click();
    await expect(ui.getByRole('heading', { name: 'Welcome to Grafana' })).toBeVisible();
    await ui.getByRole('button', { name: 'Explore' }).click();
    await ui.getByLabel('Query').fill('sum by (service) (rate(http_requests_total[5m]))');
    await ui.getByRole('button', { name: 'Run query' }).click();
    await expect(ui.locator('svg').first()).toBeVisible();
    await shot(page, 'grafana');
  });

  test('the exam simulator clock', async ({ page }) => {
    await page.goto('/exam-sims/cka-sim');
    await page.getByLabel('I understand this is practice.').check();
    await page.getByRole('button', { name: 'Start the timer' }).click();
    await expect(page.locator('.xs-timer')).toHaveText(/^\d\d:\d\d:\d\d$/);
    await shot(page, 'exam-sim');
  });

  test('an achievement page', async ({ page }) => {
    await page.goto('/achievements/boss-slayer');
    await page.waitForLoadState('networkidle');
    await shot(page, 'achievement');
  });
});

test.describe('phone', () => {
  test.use({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });

  test('the first mission on a phone', async ({ page }) => {
    await page.goto('/lessons/linux-basics/1');
    await expect(page.getByText(/left a file called/).first()).toBeAttached();
    await shot(page, 'phone');
  });
});
