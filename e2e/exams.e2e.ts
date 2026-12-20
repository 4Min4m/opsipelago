import { expect, test } from './fixtures';

/** Step 128b: the Exams and Projects lists, a practice exam sitting, a project's restart dialog, a knowledge check. */

test('a practice exam: intro, flag, finish dialog, report @phone', async ({ page }) => {
  await page.goto('/exams');
  await expect(page.getByRole('heading', { name: 'Exams', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Exam simulators' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Practice exams' })).toBeVisible();

  await page.goto('/exams/cka');
  await expect(page.getByRole('note', { name: 'Practice notice' })).toBeVisible();
  await page.getByRole('button', { name: 'Start the exam' }).click();
  await expect(page.locator('.xs-timer')).toHaveText(/^00:[34]\d:\d\d$/, { timeout: 60_000 });

  const flag = page.locator('.xs-flag');
  await flag.click();
  await expect(flag).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('tab', { name: '1 flagged' })).toBeVisible();
  await page.getByRole('tab', { name: '2', exact: true }).click();
  await expect(page.locator('.xs-task__meta')).toHaveText('Task 2 of 6');

  await page.getByRole('button', { name: 'Finish', exact: true }).click();
  const confirm = page.getByRole('dialog', { name: 'Finish and score?' });
  await expect(confirm).toContainText('4 tasks were never opened. 1 flagged task.');
  await confirm.getByRole('button', { name: 'Yes, finish and score' }).click();

  await expect(page.getByText(/^Not passed yet/)).toBeVisible();
  await expect(page.getByRole('list', { name: 'Score by area' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Practise next' })).toBeVisible();
  await expect(page.getByText('Practice result on Opsipelago. Not an official certification.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Tasks' })).toBeVisible();
});

test('the SRE path has its own practice exam, whose weak areas open lessons from other folders (step 162)', async ({ page }) => {
  await page.goto('/map/sre');
  await expect(page.getByRole('combobox').first()).toHaveValue('sre');
  await page.goto('/exams');
  await expect(page.getByText('Modelled on hands-on SRE interviews')).toBeVisible();
  await page.goto('/exams/sre-practice');
  await expect(page.getByRole('note', { name: 'Practice notice' })).toContainText('Modelled on hands-on SRE interviews.');
  await page.getByRole('button', { name: 'Start the exam' }).click();
  await expect(page.locator('.xs-timer')).toHaveText(/^00:4\d:\d\d$/, { timeout: 60_000 });
  await page.getByRole('button', { name: 'Finish', exact: true }).click();
  await page.getByRole('dialog', { name: 'Finish and score?' }).getByRole('button', { name: 'Yes, finish and score' }).click();
  await expect(page.getByRole('heading', { name: 'Practise next' })).toBeVisible();
  // Every weak area links to a lesson, though the SRE branches borrow them from the DevOps folder.
  await expect(page.locator('.ex-next__list li')).toHaveCount(6);
  await expect(page.locator('.ex-next__list li button')).toHaveCount(6);
});

test('a project: the stages and the restart dialog keep the machine on Keep @phone', async ({ page }) => {
  await page.goto('/projects');
  await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'Start', exact: true }).first().click();
  await expect(page.locator('.cp-head .xs-eyebrow')).toHaveText('Project · stage 1 of 6', { timeout: 60_000 });
  await expect(page.locator('.cp-stages li[aria-current="step"]')).toHaveCount(1);

  await page.getByRole('button', { name: 'Restart the project' }).click();
  const dialog = page.getByRole('dialog', { name: 'Start this project over?' });
  await expect(dialog).toContainText('XP you already earned stays.');
  await dialog.getByRole('button', { name: 'Keep my machine' }).click();
  await expect(dialog).toBeHidden();
});

test('a knowledge check: pick, check, feedback, continue', async ({ page }) => {
  await page.goto('/lessons/foundations/1');
  const card = page.locator('.quiz-card');
  await expect(card).toContainText('Knowledge check');
  await expect(card).toContainText('0/8 correct');
  await card.locator('.quiz-option').first().click();
  await expect(card.locator('.quiz-option').first()).toHaveAttribute('aria-pressed', 'true');
  await card.getByRole('button', { name: /^Check/ }).click();
  await expect(card.getByRole('status')).toContainText(/Correct|Not quite/);
  await card.getByRole('button', { name: /^Continue/ }).click();
  await expect(card.getByRole('status')).toHaveCount(0);
});
