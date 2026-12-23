import { expect, test } from './fixtures';

/** Step 133b: the prerendered pages, their head, robots.txt and sitemap.xml, and the fallback for the app's own paths. */

test('a prerendered page is in the HTML itself, with its own head', async ({ request }) => {
  const html = await (await request.get('/paths/sre')).text();
  expect(html).toContain('<html lang="en" data-path="/paths/sre">');
  expect(html).toContain('<title>Site Reliability Engineer: start here · Opsipelago: learn DevOps and more</title>');
  expect(html).toMatch(/<link rel="canonical" href="https?:\/\/[^"]+\/paths\/sre" \/>/);
  expect(html).toContain('<meta property="og:title" content="Site Reliability Engineer: start here · Opsipelago: learn DevOps and more" />');
  expect(html).toContain('<h1 class="sh-title">Start here</h1>');
  // Step 133c: its share image, served by the host.
  const image = /<meta property="og:image" content="https?:\/\/[^/"]+(\/og\/paths-sre\.png)\?v=[0-9a-f]{8}" \/>/.exec(html);
  expect(image).not.toBeNull();
  const png = await request.get(image![1]);
  expect(png.status()).toBe(200);
  expect(png.headers()['content-type']).toBe('image/png');
  expect(html).toContain('<meta name="twitter:card" content="summary_large_image" />');
  expect(await (await request.get('/robots.txt')).text()).toMatch(/Sitemap: https?:\/\/[^\s]+\/sitemap\.xml/);
  const sitemap = await (await request.get('/sitemap.xml')).text();
  expect(sitemap).toMatch(/<loc>https?:\/\/[^<]+\/achievements\/boss<\/loc>/);
});

test('without JavaScript the page can still be read, with a note on what needs it @phone', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto('/lessons');
  await expect(page.getByRole('heading', { level: 1, name: 'Every lesson' })).toBeVisible();
  await expect(page.getByText(/needs JavaScript for its simulated terminal/)).toBeVisible();
  await page.goto('/about');
  await expect(page.getByRole('heading', { level: 1, name: 'About & disclaimers' })).toBeVisible();
  await context.close();
});

test('the app replaces the prerendered page with the same page, and keeps the head in step', async ({ page }) => {
  await page.goto('/paths/sre');
  await expect(page.getByRole('heading', { level: 1, name: 'Start here' })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Roadmap' }).first()).toHaveValue('sre');
  await expect(page).toHaveTitle('Site Reliability Engineer: start here · Opsipelago: learn DevOps and more');
  await page.getByRole('contentinfo').getByRole('link', { name: 'Every lesson' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Every lesson' })).toBeVisible();
  await expect(page).toHaveTitle('Every lesson · Opsipelago: learn DevOps and more');
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', /\/lessons$/);
  await expect(page.locator('meta[property="og:url"]')).toHaveAttribute('content', /\/lessons$/);
});

test("an app path the host answers with index.html never shows the landing page's copy @phone", async ({ page }) => {
  // Watch the first paint: the landing copy in index.html must stay hidden until the map is drawn.
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { seen: string[] }).seen = seen;
    new MutationObserver(() => {
      const html = document.documentElement;
      if (html.classList.contains('dq-stale') && !seen.includes('hidden')) seen.push('hidden');
      if (html.getAttribute('data-path') === '/' && !html.classList.contains('dq-stale') && document.querySelector('.dq-landing')) seen.push('landing shown');
    }).observe(document, { subtree: true, childList: true, attributes: true });
  });
  await page.goto('/map');
  await expect(page.getByRole('heading', { level: 1 }).first()).not.toHaveText(/learn devops/i);
  await expect(page.locator('html')).not.toHaveClass(/dq-stale/);
  await expect(page).toHaveTitle('Map · Opsipelago: learn DevOps and more');
  expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual(['hidden']);
});
