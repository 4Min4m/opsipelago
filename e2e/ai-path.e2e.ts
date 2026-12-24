import { expect, lessonIndex, openMission, test } from './fixtures';

/** Step 225: the AI Engineer path — its island, "Start here", project and interviews. */

test('the path page shows three routes, says what is scripted, and the first lesson opens @phone', async ({ page }) => {
  await page.goto('/paths/ai-engineer');
  for (const name of ['I can program, show me the AI part', 'From zero to AI engineer', 'I run platforms, and now the models are coming']) await expect(page.getByText(name).first()).toBeVisible();
  await expect(page.getByText(/replies are scripted/).first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.goto('/lessons/ml-python-basics/1');
  await expect(page.locator('.notebook')).toBeVisible();
});

test('AI Isle: progress made on the ML path counts, and its project and interviews are listed', async ({ page }) => {
  const index = lessonIndex();
  await openMission(page, 'ai-model-calls', 1, { done: ['ai-model-calls', 'ml-python-basics'].flatMap((id) => index.get(id)!.missions), active: 'ai-engineer' });
  await page.goto('/map');
  await expect(page.getByRole('region', { name: 'AI Isle, exploring' })).toContainText(/[5-9] \/ 25/);
  await page.goto('/projects');
  await expect(page.getByText('The support assistant').first()).toBeVisible();
  await page.goto('/interview');
  await expect(page.getByRole('heading', { name: 'The chat that goes silent' })).toBeVisible();
});
