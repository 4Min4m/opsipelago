import { browser, capture, expect, sandbox, sh, test } from './fixtures';

test('GitLab: follow a red merge request to its log, turn on the merge check, see it block @phone', async ({ page }) => {
  await sandbox(page, 'gitlab');
  const ui = await browser(page, /GitLab/);
  await expect(ui.getByRole('region', { name: 'Open merge requests' })).toBeVisible();
  await ui.getByRole('link', { name: 'Round totals to whole cents' }).click();
  const widget = ui.getByRole('region', { name: 'Merge request status' });
  await expect(widget).toContainText('Merge request pipeline');
  await expect(widget).toContainText('failed');
  // A red pipeline alone only warns.
  await expect(widget.getByRole('button', { name: 'Merge', exact: true })).toBeVisible();
  await widget.getByRole('link', { name: /^#\d+$/ }).click();
  await ui.getByRole('region', { name: 'Stage test' }).getByRole('link', { name: 'unit-tests' }).click();
  await expect(ui.getByLabel('Job log')).toContainText('Received: 110');

  const project = ui.getByRole('navigation', { name: 'Project' });
  await project.getByRole('link', { name: 'Settings' }).click();
  await ui.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: 'Merge requests' }).click();
  await ui.getByLabel(/Pipelines must succeed/).check();
  await ui.getByRole('button', { name: 'Save changes' }).click();
  await expect(ui.getByText('Project was successfully updated.')).toBeVisible();
  await project.getByRole('link', { name: /Merge requests/ }).click();
  await ui.getByRole('link', { name: 'Round totals to whole cents' }).click();
  await expect(widget).toContainText('Merge blocked: Pipeline must succeed.');
  await expect(widget.getByRole('button', { name: 'Merge', exact: true })).toHaveCount(0);
  await expect.poll(() => capture(page, 'glab api projects/:id/merge_requests/1 | jq -r .detailed_merge_status')).toBe('ci_must_pass');
});

test('GitLab: open a merge request from the banner and let auto-merge finish it', async ({ page }) => {
  await sandbox(page, 'gitlab');
  await sh(page, 'git switch -q -c docs/tests && echo "Tests: npm test." >> README.md && git commit -qam "Document the tests" && git push -q -u origin docs/tests');
  const ui = await browser(page, /GitLab/);
  await ui.getByRole('link', { name: 'acme/web', exact: true }).click();
  await ui.getByRole('button', { name: 'Create merge request' }).click();
  const form = ui.getByRole('form', { name: 'New merge request' });
  await expect(form.getByLabel('Title')).toHaveValue('Document the tests');
  await form.getByRole('button', { name: 'Create merge request' }).click();
  await expect(ui.getByRole('heading', { name: /Document the tests !2/ })).toBeVisible();
  const widget = ui.getByRole('region', { name: 'Merge request status' });
  await widget.getByRole('button', { name: 'Set to auto-merge' }).click();
  await expect(widget).toContainText('Set by you to be merged automatically');
  // The page follows the pipeline, and GitLab merges when it has passed.
  await expect(widget).toContainText('Merged by student', { timeout: 40_000 });
  await expect(widget).toContainText('The source branch has been deleted.');
  await expect.poll(() => capture(page, 'glab mr list --merged | grep -c docs/tests')).toBe('1');
});

test('GitLab: play the production job, then roll production back from Environments', async ({ page }) => {
  await sandbox(page, 'gitlab');
  const ui = await browser(page, /GitLab/);
  await ui.getByRole('link', { name: 'acme/web', exact: true }).click();
  const project = ui.getByRole('navigation', { name: 'Project' });
  await project.getByRole('link', { name: 'Pipelines' }).click();
  await ui.getByRole('link', { name: 'Release 1.5.0' }).click();
  await ui.getByRole('button', { name: 'Run deploy_production' }).click();
  await expect(ui.getByRole('button', { name: 'Retry deploy_production' })).toBeVisible({ timeout: 40_000 });

  await project.getByRole('link', { name: 'Environments' }).click();
  await expect(ui.getByRole('region', { name: 'Environment production' })).toContainText('Release 1.5.0');
  await ui.getByRole('link', { name: 'production', exact: true }).click();
  await ui.getByRole('listitem').filter({ hasText: 'Release 1.4.0' }).getByRole('button', { name: /^Rollback/ }).click();
  await ui.getByRole('alertdialog').getByRole('button', { name: 'Rollback environment' }).click();
  await expect(ui.getByRole('list', { name: 'Deployment history' }).getByRole('listitem').first()).toContainText(/Passed.*Release 1\.4\.0.*latest/, { timeout: 40_000 });
  await expect.poll(() => capture(page, "kubectl get deploy web -n production -o jsonpath='{.spec.template.spec.containers[0].image}'")).toBe('registry.gitlab.com/acme/web:1.4.0');
});

test('GitLab: CI/CD variables and protected branches in Settings', async ({ page }) => {
  await sandbox(page, 'gitlab');
  const ui = await browser(page, /GitLab/);
  await ui.getByRole('link', { name: 'acme/web', exact: true }).click();
  await ui.getByRole('navigation', { name: 'Project' }).getByRole('link', { name: 'Settings' }).click();
  await ui.getByRole('button', { name: 'Add variable' }).click();
  const form = ui.getByRole('form', { name: 'Add variable' });
  await form.getByLabel('Key').fill('API_TOKEN');
  await form.getByRole('textbox', { name: 'Value' }).fill('short');
  await form.getByLabel(/^Mask variable/).check();
  await form.getByRole('button', { name: 'Add variable' }).click();
  await expect(ui.getByRole('alert')).toContainText('value is invalid');
  await form.getByRole('textbox', { name: 'Value' }).fill('lab-token-2026');
  await form.getByRole('button', { name: 'Add variable' }).click();
  await expect(ui.getByRole('region', { name: 'Variables' })).toContainText('API_TOKEN');
  await expect.poll(() => capture(page, "glab variable list | awk '/API_TOKEN/ {print $2 \"-\" $3}'")).toBe('true-true');

  await ui.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: 'Repository' }).click();
  await ui.getByLabel('Branch or wildcard').fill('release/*');
  await ui.getByRole('button', { name: 'Protect', exact: true }).click();
  await expect(ui.getByRole('region', { name: 'Protected branches' })).toContainText('0 matching branches');
});
