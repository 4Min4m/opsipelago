import { expect, screen, sh, test } from './fixtures';

/** Step 214: the OpenShift Engineer path — its "Start here", project, practice exam and interviews. */

test('the path page shows three routes, its own project and exam, and real clusters to practise on', async ({ page }) => {
  await page.goto('/paths/openshift');
  for (const name of ['From zero to OpenShift', 'I know Kubernetes, show me OpenShift', 'Training for EX280 or EX288']) await expect(page.getByText(name).first()).toBeVisible();
  await expect(page.getByRole('region', { name: 'Try it on a real system' }).getByRole('link', { name: /Red Hat Developer Sandbox/ })).toBeVisible();
});

test('the project starts on a cluster, as admin, with the team folder', async ({ page }) => {
  await page.goto('/projects/moving-in');
  await page.locator('.xterm').first().waitFor({ state: 'attached', timeout: 60_000 });
  await sh(page, 'oc whoami');
  await expect.poll(() => screen(page)).toMatch(/^admin\s*$/m);
  await sh(page, 'ls ~/team');
  await expect.poll(() => screen(page)).toContain('invoices.yaml');
});

test('the practice exam names the owner of the exams it is modelled on', async ({ page }) => {
  await page.goto('/exams/openshift-practice');
  await expect(page.getByText(/OpenShift is a trademark of Red Hat, Inc\./)).toBeVisible();
});
