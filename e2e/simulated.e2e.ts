import { browser, expect, openMission, sandbox, screen, sh, test } from './fixtures';

// Every simulated console names what it simulates, carries the SIMULATED badge and says who it is not affiliated with.
test('consoles are labelled as simulations @phone', async ({ page }) => {
  await sandbox(page, 'observability');
  const ui = await browser(page, /Prometheus/);
  await expect(ui.getByText('Metrics Console (simulated Prometheus)')).toBeVisible();
  await expect(ui.locator('.sim-badge').first()).toHaveText(/simulated/i);
  await expect(ui.getByText('Not affiliated with the Prometheus project or the Cloud Native Computing Foundation.', { exact: false })).toBeVisible();

  await ui.getByRole('button', { name: /Grafana/ }).first().click();
  await expect(ui.getByText('Dashboards Console (simulated Grafana)')).toBeVisible();
  await expect(ui.getByText('Simulation for learning. Not affiliated with Grafana Labs.')).toBeVisible();

  // A page that is not a vendor console still says the browser is simulated.
  await ui.getByLabel('Address').fill('http://localhost:9999/');
  await ui.getByRole('button', { name: 'Go', exact: true }).click();
  await expect(ui.getByText('Browser (simulated)')).toBeVisible();

  // The views above the terminal are consoles too.
  await page.getByRole('tab', { name: 'Chart', exact: true }).click();
  await expect(page.getByText('Chart Console (simulated Prometheus queries)')).toBeVisible();
});

// Every practice exam and exam simulator opens with the brief's notice and the trademark line.
test('exams open with the practice notice @phone', async ({ page }) => {
  const notice = 'Exam-style practice written for Opsipelago. These are not real exam questions, and Opsipelago is not affiliated with the certification owner.';
  for (const path of ['/exams/cka', '/exam-sims/cka-sim']) {
    await page.goto(path);
    const box = page.getByRole('note', { name: 'Practice notice' });
    await expect(box).toContainText(notice);
    await expect(box).toContainText('CKA is a trademark of The Linux Foundation');
  }
});

test('OpenShift sandbox: an app gets a route, and the browser opens it', async ({ page }) => {
  await sandbox(page, 'openshift');
  await sh(page, 'oc new-project shop');
  await sh(page, 'oc new-app --name=hello --image=openshift/hello-openshift && sleep 20 && oc expose service/hello');
  await sh(page, 'curl -s http://hello-shop.apps.ocp4.example.com');
  expect(await screen(page)).toContain('Hello OpenShift!');
});

test('OpenShift lesson: HTTPS on a route solves the mission', async ({ page }) => {
  await openMission(page, 'ocp-routes', 2);
  await sh(page, 'oc delete route storefront');
  await sh(page, 'oc create route edge storefront --service=storefront --insecure-policy=Redirect');
  await expect(page.getByText('Mission complete').first()).toBeVisible();
});
