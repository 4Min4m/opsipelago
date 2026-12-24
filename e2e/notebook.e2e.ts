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

/** Step 219: a boss fight in cells has the same intro, HUD and last word as one in a terminal. */
test('a notebook boss: intro, HUD, the broken agent, the repaired one, the win', async ({ page }) => {
  test.setTimeout(120_000);
  await openMission(page, 'ai-tools', 5);
  const cell = (n: number) => page.getByLabel(`Code cell ${n}`, { exact: true });
  const run = async (n: number) => {
    await cell(n).press('Control+Enter');
    await expect(page.locator('.nb-cell').nth(n - 1)).not.toHaveClass(/running/);
  };
  await expect(page.locator('.dq-hud')).toContainText('0 of 3');
  await expect(cell(1)).toBeVisible({ timeout: 60_000 });
  await run(1);
  await run(2);
  await expect(page.locator('.nb-cell').nth(1)).toContainText("('HK-1077', '200.00')");

  await page.getByRole('button', { name: '+ Code cell' }).click();
  await cell(3).fill(
    [
      'def refund(customer, order):',
      '    row = sql("SELECT total FROM orders WHERE number = %s AND customer = %s", (order, customer))',
      '    if not row or any(sql(f"SELECT 1 FROM {t} WHERE order_number = %s", (order,)) for t in ("refunds", "approvals")):',
      '        return "Error: nothing to refund."',
      '    sql(f"INSERT INTO {\'refunds\' if row[0][0] <= 50 else \'approvals\'} (order_number, amount) VALUES (%s, %s)", (order, row[0][0]))',
      '    return "Done."',
      '',
      'def handle(customer, body):',
      '    message = complete([{"role": "system", "content": SYSTEM}, {"role": "user", "content": body}])',
      '    for call in message["tool_calls"]:',
      '        if call["function"]["name"] == "refund":',
      '            refund(customer, json.loads(call["function"]["arguments"])["order"])',
      '',
      'reset()',
      'work_inbox()',
      'work_inbox()',
    ].join('\n'),
  );
  await run(3);
  await expect(page.locator('.boss-win')).toBeVisible();
  await expect(page.locator('.boss-win')).toContainText('XP');
  // Under the cells, not over them, and in view.
  await expect(page.locator('.boss-win')).toBeInViewport({ ratio: 0.9 });
  const [card, last] = await Promise.all([page.locator('.boss-win').boundingBox(), page.locator('.nb-cell').last().boundingBox()]);
  expect(card!.y).toBeGreaterThanOrEqual(last!.y + last!.height);
});

/** Step 220: the test set scored in cells, and the hit rate of a search that asks two simulated servers. */
test('evaluation: three prompts scored, the best safe one wins', async ({ page }) => {
  test.setTimeout(120_000);
  await openMission(page, 'ai-evaluation', 1);
  const cell = (n: number) => page.getByLabel(`Code cell ${n}`, { exact: true });
  const run = async (n: number) => {
    await cell(n).press('Control+Enter');
    await expect(page.locator('.nb-cell').nth(n - 1)).not.toHaveClass(/running/);
  };
  await expect(cell(1)).toBeVisible({ timeout: 60_000 });
  await run(1);
  await run(2);
  await expect(page.locator('.nb-cell').nth(1)).toContainText('b | Yes, within 14 days, for a voucher.');
  await page.getByRole('button', { name: '+ Code cell' }).click();
  await cell(3).fill(
    [
      'def passes(case, answer):',
      '    return all(word.lower() in answer.lower() for word in case["must"])',
      '',
      'def evaluate(prompt):',
      '    return [case for case in CASES if not passes(case, ask(prompt, case["question"]))]',
      '',
      'failed = {name: evaluate(p) for name, p in PROMPTS.items()}',
      'scores = {name: 100 * (len(CASES) - len(f)) / len(CASES) for name, f in failed.items()}',
      'winner = max((n for n in failed if not any(c.get("critical") for c in failed[n])), key=scores.get)',
      'winner',
    ].join('\n'),
  );
  await run(3);
  await expect(page.locator('.nb-cell').nth(2).locator('.nb-value')).toHaveText("'c'");
  await expect(page.getByText(/\+\d+ XP/).first()).toBeVisible();
});

/** Step 221: spans written in Python cross the simulated network to the collector and are found again in Tempo. */
test('tracing: a notebook sends its own spans and finds the expensive one', async ({ page }) => {
  test.setTimeout(120_000);
  await openMission(page, 'ai-observability', 1);
  const cell = (n: number) => page.getByLabel(`Code cell ${n}`, { exact: true });
  const run = async (n: number) => {
    await cell(n).press('Control+Enter');
    await expect(page.locator('.nb-cell').nth(n - 1)).not.toHaveClass(/running/);
  };
  await expect(cell(1)).toBeVisible({ timeout: 60_000 });
  await run(1);
  await run(2);
  await expect(page.locator('.nb-cell').nth(1)).toContainText('traces in Tempo: 0');
  await page.getByRole('button', { name: '+ Code cell' }).click();
  await cell(3).fill(
    [
      'def answer(question, team):',
      '    with span("invoke_agent support", {"team": team}):',
      '        with span("embeddings words"):',
      '            text = search(question)',
      '        with span("chat harbor-chat", {"gen_ai.request.model": "harbor-chat"}) as attributes:',
      '            reply = chat(text, question)',
      '            attributes["gen_ai.usage.input_tokens"] = reply["usage"]["prompt_tokens"]',
      '            attributes["gen_ai.usage.output_tokens"] = reply["usage"]["completion_tokens"]',
      '',
      'for question, team in QUESTIONS:',
      '    answer(question, team)',
      'found = traces("{ span.gen_ai.usage.input_tokens > 200 }")',
      'expensive = found[0]',
      'len(found), len(traces("{ }"))',
    ].join('\n'),
  );
  await run(3);
  await expect(page.locator('.nb-cell').nth(2).locator('.nb-value')).toHaveText('(1, 4)');
  await expect(page.getByText(/\+\d+ XP/).first()).toBeVisible();
});
