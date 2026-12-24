import { expect, openMission, test } from './fixtures';

/** Step 218: a notebook with servers behind it, under the production Content-Security-Policy. */
test('a notebook reaches the simulated servers: requests, psycopg and the mission\'s checks', async ({ page }) => {
  test.setTimeout(120_000);
  await openMission(page, 'ml-llm-basics', 4);
  const cell = (n: number) => page.getByLabel(`Code cell ${n}`, { exact: true });
  const run = async (n: number) => {
    await cell(n).press('Control+Enter');
    await expect(page.locator('.nb-cell').nth(n - 1)).not.toHaveClass(/running/);
  };
  await expect(cell(1)).toBeVisible({ timeout: 60_000 });
  await run(1);
  await run(2);
  await expect(page.locator('.nb-cell').nth(1).locator('.nb-value')).toContainText('{"reason":');

  await page.getByRole('button', { name: '+ Code cell' }).click();
  await cell(3).fill(
    [
      'skipped = []',
      'with psycopg.connect(DSN) as conn:',
      '    for id, body in conn.execute("SELECT id, body FROM tickets WHERE reason IS NULL ORDER BY id").fetchall():',
      '        r = ask(body)',
      '        if not r.ok:',
      '            skipped.append(id)',
      '            continue',
      '        reason = json.loads(r.json()["choices"][0]["message"]["content"])["reason"]',
      '        conn.execute("UPDATE tickets SET reason = %s WHERE id = %s", (reason, id))',
      'skipped',
    ].join('\n'),
  );
  await run(3);
  await expect(page.locator('.nb-cell').nth(2).locator('.nb-value')).toHaveText('[4]');
  await expect(page.getByText(/\+\d+ XP/).first()).toBeVisible();
});
