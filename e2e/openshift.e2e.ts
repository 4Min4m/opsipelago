import type { Page } from '@playwright/test';
import { browser, expect, sandbox, sh, test } from './fixtures';

/** The OpenShift web console in the 🌐 Browser: sign in, deploy, look around, change things. */
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.locator('.ocp').screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};
async function login(page: Page, user: string, password: string) {
  const web = await browser(page, /OpenShift/);
  await web.getByRole('button', { name: 'htpasswd_provider' }).click();
  await shot(page, 'login');
  await web.getByLabel('Username').fill(user);
  await web.getByLabel('Password').fill(password);
  await web.getByRole('button', { name: 'Log in', exact: true }).click();
  return web;
}

test('a developer deploys an image with a secure route, scales it and splits traffic @phone', async ({ page }) => {
  await sandbox(page, 'openshift');
  const web = await login(page, 'developer', 'developer');
  await web.getByRole('button', { name: 'Create Project' }).click();
  const dialog = web.getByRole('dialog', { name: 'Create Project' });
  await dialog.getByLabel('Name', { exact: true }).fill('shop');
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(web.getByRole('heading', { name: 'shop' })).toBeVisible();
  await web.getByRole('button', { name: 'Quick create' }).click();
  await web.getByRole('menuitem', { name: 'Container images' }).click();
  await web.getByLabel('Image name from external registry').fill('quay.io/redhattraining/hello-world-nginx:v1.0');
  await web.getByRole('button', { name: 'Validate' }).click();
  await expect(web.getByText('Validated')).toBeVisible();
  await web.getByLabel('Name', { exact: true }).fill('web');
  await web.getByLabel('Secure Route').check();
  await web.getByLabel('TLS termination').selectOption('edge');
  await web.getByLabel('Insecure traffic').selectOption('Redirect');
  await shot(page, 'deploy');
  await web.getByRole('button', { name: 'Create', exact: true }).click();
  // Topology watches the pod come up.
  const node = web.getByRole('button', { name: /^Deployment web/ });
  await expect(node).toHaveAccessibleName('Deployment web, 1 of 1 Pod', { timeout: 20_000 });
  await node.click();
  await shot(page, 'topology');
  await web.getByRole('tab', { name: 'Details' }).click();
  await web.getByRole('button', { name: 'Increase the Pod count' }).click();
  await expect(node).toHaveAccessibleName('Deployment web, 2 of 2 Pods', { timeout: 20_000 });
  await web.getByRole('tab', { name: 'Resources' }).click();
  await web.getByRole('complementary').getByRole('button', { name: 'web', exact: true }).last().click();
  await expect(web.getByText('Accepted')).toBeVisible();
  await shot(page, 'route');
  await web.getByRole('button', { name: 'Actions' }).click();
  await web.getByRole('menuitem', { name: 'Edit Route' }).click();
  await expect(web.getByLabel('Hostname')).toHaveValue('web-shop.apps.ocp4.example.com');
  await shot(page, 'route-form');
});

test('the login command, a pod\'s pages, the environment editor and the cluster pages', async ({ page }) => {
  await sandbox(page, 'openshift');
  await sh(page, 'oc new-project shop && oc create deployment web --image=quay.io/redhattraining/hello-world-nginx:v1.0 && oc create configmap web-settings --from-literal=MODE=sale');
  await sh(page, 'sleep 30');
  const web = await login(page, 'developer', 'developer');
  await web.getByRole('button', { name: 'User menu' }).click();
  await web.getByRole('menuitem', { name: 'Copy login command' }).click();
  await web.getByRole('button', { name: 'Display Token' }).click();
  await expect(web.getByLabel('Login command')).toContainText('oc login --token=sha256~');
  await shot(page, 'token');
  await web.getByRole('button', { name: /OpenShift/ }).first().click();
  await web.getByRole('button', { name: 'shop', exact: true }).click();
  await web.getByRole('navigation', { name: 'Container Platform' }).getByRole('button', { name: 'Pods', exact: true }).click();
  await web.getByLabel('Project', { exact: true }).selectOption('shop');
  await web.getByRole('button', { name: /^web-\w+-\w+$/ }).click();
  await shot(page, 'pod');
  await web.getByRole('tab', { name: 'Logs' }).click();
  await expect(web.getByLabel('Log', { exact: true }).first()).toBeVisible();
  await web.getByRole('tab', { name: 'YAML' }).click();
  await expect(web.getByLabel('YAML editor')).toHaveValue(/kind: Pod/);
  await web.getByRole('navigation', { name: 'Container Platform' }).getByRole('button', { name: 'Deployments', exact: true }).click();
  await web.getByRole('button', { name: 'web', exact: true }).click();
  await web.getByRole('tab', { name: 'Environment' }).click();
  await web.getByLabel('Add all from ConfigMap or Secret').selectOption('ConfigMap web-settings');
  await web.getByRole('button', { name: 'Save' }).click();
  await expect(web.getByText('Successfully updated the environment variables.')).toBeVisible();
  await shot(page, 'environment');
  await web.getByRole('button', { name: 'User menu' }).click();
  await web.getByRole('menuitem', { name: 'Log out' }).click();
  await web.getByRole('button', { name: 'htpasswd_provider' }).click();
  await web.getByLabel('Username').fill('admin');
  await web.getByLabel('Password').fill('redhatocp');
  await web.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(web.getByRole('heading', { name: 'Overview' })).toBeVisible();
  await shot(page, 'overview');
  await web.getByRole('button', { name: 'View settings' }).click();
  await web.getByRole('tab', { name: 'ClusterOperators' }).click();
  await expect(web.getByText('authentication', { exact: true })).toBeVisible();
  await shot(page, 'operators');
});

test('from a Git URL to a running app, then a second build and its log @phone', async ({ page }) => {
  await sandbox(page, 'openshift');
  await sh(page, 'oc new-project shop');
  const web = await login(page, 'developer', 'developer');
  await expect(web.getByRole('heading', { name: 'Topology' }).or(web.getByRole('heading', { name: 'Projects' }))).toBeVisible();
  await web.getByLabel('Address').fill('https://console-openshift-console.apps.ocp4.example.com/import/ns/shop');
  await web.getByRole('button', { name: 'Go', exact: true }).click();
  await web.getByLabel('Git Repo URL').fill('https://github.com/acme/web-app.git');
  await web.getByRole('button', { name: 'Validate' }).click();
  await expect(web.getByText('Builder Image(s) detected: Node.js')).toBeVisible();
  await web.getByLabel('Secure Route').check();
  await web.getByLabel('TLS termination').selectOption('edge');
  await shot(page, 'import');
  await web.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(web.getByRole('button', { name: /^Build web-app-1/ })).toBeVisible();
  await shot(page, 'topology-building');
  const node = web.getByRole('button', { name: /^Deployment web-app/ });
  await expect(node).toHaveAccessibleName('Deployment web-app, 1 of 1 Pod', { timeout: 60_000 });
  await node.click();
  await shot(page, 'topology-built');
  await web.getByRole('complementary').getByRole('button', { name: 'web-app', exact: true }).nth(1).click();
  await expect(web.getByText('BuildConfig details').first()).toBeVisible();
  await shot(page, 'buildconfig');
  await web.getByRole('button', { name: 'Actions' }).click();
  await web.getByRole('menuitem', { name: 'Start build' }).click();
  await expect(web.getByRole('heading', { name: /web-app-2/ })).toBeVisible();
  await web.getByRole('tab', { name: 'Logs' }).click();
  await expect(web.getByLabel('Log', { exact: true })).toContainText('Push successful', { timeout: 60_000 });
  await shot(page, 'build-log');
});

test('a pipeline started from its form, with the graph and the log of each task @phone', async ({ page }) => {
  await sandbox(page, 'openshift');
  await sh(page, 'oc new-project shop && sed -i "s/test 2 -eq 2/test 2 -eq 3/" pipeline.yaml && oc apply -f pipeline.yaml');
  const web = await login(page, 'developer', 'developer');
  await expect(web.getByRole('button', { name: 'User menu' })).toBeVisible();
  await web.getByLabel('Address').fill('https://console-openshift-console.apps.ocp4.example.com/k8s/ns/shop/pipelines/build-test-tell');
  await web.getByRole('button', { name: 'Go', exact: true }).click();
  await expect(web.getByRole('img', { name: 'Task build' })).toBeVisible();
  await web.getByRole('button', { name: 'Actions' }).click();
  await web.getByRole('menuitem', { name: 'Start', exact: true }).click();
  await shot(page, 'start-pipeline');
  await web.getByRole('dialog', { name: 'Start Pipeline' }).getByRole('button', { name: 'Start' }).click();
  await expect(web.getByRole('button', { name: 'Finally task tell, Succeeded' })).toBeVisible({ timeout: 60_000 });
  await shot(page, 'pipelinerun');
  await web.getByRole('button', { name: 'Task test, Failed' }).click();
  await expect(web.getByLabel('Log of test')).toContainText('STEP-TEST');
  await web.getByRole('button', { name: /tell/ }).click();
  await expect(web.getByLabel('Log of tell')).toContainText('the tests ended as Failed');
  await shot(page, 'pipelinerun-logs');
});
