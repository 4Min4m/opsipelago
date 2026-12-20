import { expect, phoneTab, sh, test } from './fixtures';

/** Step 164: a practice interview, from the list to the debrief. */
test('practice interview: fix the broken web server, answer the follow-ups, read the debrief @phone', async ({ page }) => {
  await page.goto('/interview');
  const list = page.getByRole('region', { name: 'Practice interviews' });
  await expect(list.getByRole('heading', { name: 'The website is down' })).toBeVisible();
  // The random replay stays below, still locked for a new visitor.
  await expect(page.getByRole('button', { name: 'Start the clock' })).toHaveAttribute('aria-disabled', 'true');

  await list.getByRole('button', { name: 'Open the interview: The website is down' }).click();
  await expect(page.getByRole('heading', { name: 'The website is down' })).toBeVisible();
  await expect(page.getByText(/Thanks for coming in/)).toBeVisible();
  await page.getByRole('button', { name: 'Start the interview' }).click();
  await expect(page.getByRole('timer', { name: 'Time left' })).toHaveText(/^(20:00|19:5\d)$/);

  await sh(page, "ssh ubuntu@web1 sudo sed -i 's|root /var/www/shop$|root /var/www/shop;|' /etc/nginx/sites-enabled/shop");
  await sh(page, 'ssh ubuntu@web1 sudo systemctl enable --now nginx');
  const next = page.getByRole('button', { name: 'On to the follow-up questions' });
  if (!(await next.isVisible())) await phoneTab(page, 'Task').click();
  await next.click();

  for (const answer of [/to test the configuration/, /re-reads the config in place/, /An external check/]) {
    await page.getByRole('button', { name: answer }).click();
    await page.getByRole('button', { name: /^Check/ }).click();
    await expect(page.getByText('✓ Correct')).toBeVisible();
    await page.getByRole('button', { name: /^Continue/ }).click();
  }

  await expect(page.getByRole('heading', { name: 'You passed!' })).toBeVisible();
  await expect(page.getByText('100%')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'What a strong answer covers' })).toBeVisible();
  await expect(page.getByRole('heading', { name: "The interviewer's debrief" })).toBeVisible();
  await page.getByRole('button', { name: 'Other interviews' }).click();
  await expect(page.getByText(/Your record: 1\/1 passed/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
