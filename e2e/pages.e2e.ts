import { expect, sandbox, sh, test } from './fixtures';

// The footer links every content page; each opens with its title, and the Privacy page has the counter switch.
// On a phone the footer is not shown under app pages (step 136): the same links are in the Menu.
test('footer links the content pages @phone', async ({ page }, info) => {
  const phone = info.project.name === 'phone';
  await page.goto('/map');
  for (const [link, heading] of [
    ['About & disclaimers', 'About & disclaimers'],
    ["What's simulated", "What's simulated"],
    ['Privacy', 'Privacy'],
    ['Terms of use', 'Terms of use'],
    ['Sources', 'Sources'],
    ['License', 'License'],
  ] as const) {
    await page.goto('/map');
    await expect(page.locator('footer.app-footer')).toBeVisible({ visible: !phone });
    if (phone) await page.getByRole('button', { name: 'Menu' }).click();
    const links = phone ? page.getByRole('dialog', { name: 'Menu' }).getByRole('navigation', { name: 'About this site' }) : page.locator('footer.app-footer');
    await links.getByRole('link', { name: link, exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Menu' })).toBeHidden();
    // A reading page keeps its footer on a phone too.
    await expect(page.locator('footer.app-footer')).toBeVisible();
  }
  await page.goto('/privacy');
  await expect(page.getByRole('checkbox', { name: /Count my visits anonymously/ })).toBeVisible();
  await page.goto('/sources');
  await expect(page.getByRole('cell', { name: 'Terraform AWS provider' })).toBeVisible();
  // The old author page (a hash-router link) now lands on About, at its "Who made it" section.
  await page.goto('/#/author');
  await expect(page).toHaveURL(/\/about$/);
  await expect(page.getByRole('heading', { name: 'Who made it' })).toBeVisible();
});

test("a command that is not simulated says so once with the way to the list, and the list has it", async ({ page }) => {
  await sandbox(page, 'linux');
  await sh(page, 'wget example.org');
  const log = page.getByRole('log').first();
  await expect(log).toContainText("opsipelago: 'wget' is a real command, but it is not simulated. Try: curl -O URL");
  await expect(page.locator('.xterm-rows').first()).toContainText('/simulated');
  await page.goto('/simulated');
  await expect(page.getByRole('row', { name: 'wget curl -O URL' })).toBeVisible();
  await expect(page.getByRole('listitem').filter({ hasText: 'Dashboards Console (simulated Grafana)' })).toBeVisible();
});

test('the third-party notices ship with the site', async ({ request }) => {
  const res = await request.get('/third-party-notices.txt');
  expect(res.ok()).toBe(true);
  expect(await res.text()).toContain('# Third-party notices');
});
