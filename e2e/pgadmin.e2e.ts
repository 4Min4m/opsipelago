import { browser, capture, expect, sandbox, sh, test } from './fixtures';

test('pgAdmin: sign in, connect, explain a query as a plan tree, index it, and see the plan change @phone', async ({ page }) => {
  await sandbox(page, 'pgadmin');
  const ui = await browser(page, /pgAdmin 4/);
  await expect(ui.getByRole('heading', { name: 'Login' })).toBeVisible();
  await ui.getByLabel('Email Address / Username').fill('dba@example.com');
  await ui.getByLabel('Password').fill('wrong-password');
  await ui.getByRole('button', { name: 'Login' }).click();
  await expect(ui.getByRole('alert')).toHaveText('Incorrect username or password.');
  await ui.getByLabel('Password').fill('pgadmin-lab');
  await ui.getByRole('button', { name: 'Login' }).click();
  await expect(ui.getByRole('heading', { name: 'Welcome to the Database Console' })).toBeVisible();

  const explorer = ui.getByRole('navigation', { name: 'Object Explorer' });
  if (!(await explorer.isVisible())) await ui.getByRole('button', { name: 'Object Explorer' }).click();
  await explorer.getByRole('button', { name: 'Expand Servers (1)' }).or(explorer.getByRole('button', { name: 'db1', exact: true })).first().waitFor();
  if (await explorer.getByRole('button', { name: 'Expand Servers (1)' }).isVisible()) await explorer.getByRole('button', { name: 'Expand Servers (1)' }).click();
  await explorer.getByRole('button', { name: 'db1', exact: true }).click();
  await expect(ui.getByRole('table', { name: 'Sessions' })).toContainText('nightly-report');
  await expect(ui.getByRole('table', { name: 'Sessions' })).toContainText('pgAdmin 4 - DB:shop');

  await ui.getByRole('button', { name: 'Query Tool', exact: true }).click();
  await expect(ui.getByRole('heading', { name: 'shop/shop@db1' })).toBeVisible();
  await ui.getByRole('textbox', { name: 'Query', exact: true }).fill('SELECT * FROM orders WHERE customer_id = 7');
  await ui.getByRole('button', { name: 'Explain', exact: true }).click();
  await expect(ui.getByRole('list', { name: 'Query plan' })).toContainText('Seq Scan on orders');
  await ui.getByRole('textbox', { name: 'Query', exact: true }).fill('CREATE INDEX orders_customer_id_idx ON orders (customer_id)');
  await ui.getByRole('button', { name: /Execute script/ }).click();
  await expect(ui.getByRole('tabpanel', { name: 'Messages' })).toContainText('CREATE INDEX');
  await ui.getByRole('textbox', { name: 'Query', exact: true }).fill('SELECT * FROM orders WHERE customer_id = 7');
  await ui.getByRole('button', { name: 'Explain Analyze' }).click();
  await expect(ui.getByRole('list', { name: 'Query plan' })).toContainText('orders_customer_id_idx');
  await ui.getByRole('button', { name: /Execute script/ }).click();
  await expect(ui.getByRole('table', { name: 'Data Output' })).toBeVisible();
  await expect.poll(() => capture(page, `ssh ubuntu@db1 "sudo -u postgres psql -d shop -tAc \\"SELECT indexname FROM pg_indexes WHERE tablename = 'orders' ORDER BY 1\\""`)).toContain('orders_customer_id_idx');
});

test('pgAdmin: a Query Tool with auto-commit off holds a lock until the Dashboard terminates it', async ({ page }) => {
  await sandbox(page, 'pgadmin');
  const ui = await browser(page, /pgAdmin 4/);
  await ui.getByLabel('Email Address / Username').fill('dba@example.com');
  await ui.getByLabel('Password').fill('pgadmin-lab');
  await ui.getByRole('button', { name: 'Login' }).click();
  const explorer = ui.getByRole('navigation', { name: 'Object Explorer' });
  await explorer.getByRole('button', { name: 'db1', exact: true }).click();
  await ui.getByRole('button', { name: 'Query Tool', exact: true }).click();
  await ui.getByRole('button', { name: /Execute options/ }).click();
  await ui.getByLabel('Auto commit?').uncheck();
  await ui.getByRole('textbox', { name: 'Query', exact: true }).fill('ALTER TABLE customers ADD COLUMN vip boolean');
  await ui.getByRole('button', { name: /Execute script/ }).click();
  await expect(ui.getByRole('status').filter({ hasText: 'Transaction in progress' })).toBeVisible();
  // The application's INSERT waits behind the open ALTER TABLE.
  await sh(page, `ssh ubuntu@db1 "PGPASSWORD=shop-db-pw psql -h localhost -U shop -d shop -c \\"INSERT INTO customers (name) VALUES ('walk-in')\\"" || true`);
  await explorer.getByRole('button', { name: 'db1', exact: true }).click();
  const sessions = ui.getByRole('table', { name: 'Sessions' });
  const row = sessions.getByRole('row').filter({ hasText: 'ALTER TABLE customers ADD COLUMN vip boolean' });
  await expect(row).toContainText('idle in transaction');
  await row.getByRole('button', { name: /^Terminate session PID/ }).click();
  await ui.getByRole('dialog', { name: 'Terminate Session?' }).getByRole('button', { name: 'Yes' }).click();
  await expect(ui.getByText('Session terminated')).toBeVisible();
  await expect(sessions).not.toContainText('ALTER TABLE customers ADD COLUMN vip boolean');
  // Rolled back with the session: no column.
  expect(await capture(page, `ssh ubuntu@db1 "sudo -u postgres psql -d shop -c '\\\\d customers'"`)).not.toContain('vip');
});

test('The slow database: the lock queue is there when its stage starts, and after a reload @phone', async ({ page }) => {
  const db1 = (sql: string) => `ssh ubuntu@db1 "sudo -u postgres psql -d shop -c \\"${sql}\\""`;
  const query = "EXPLAIN ANALYZE SELECT id, status, total FROM orders WHERE customer_id = 1042 AND status = 'open' ORDER BY id DESC";
  const next = async () => {
    // On a phone the finished stage brings the Task tab back by itself.
    await expect(page.getByRole('heading', { name: /Stage complete/ })).toBeVisible();
    await page.getByRole('button', { name: /Next stage/ }).click();
  };
  await page.goto('/projects/slow-database');
  await page.locator('.xterm').first().waitFor({ state: 'attached', timeout: 60_000 });
  await sh(page, `${db1(query)} > ~/incident/before.txt`);
  await next();
  await sh(page, db1('CREATE INDEX CONCURRENTLY ON orders (customer_id)'));
  await sh(page, `${db1(query)} > ~/incident/after.txt`);
  await next();
  await expect(page.getByRole('heading', { name: '14:00: the release that hangs' })).toBeAttached();
  const waiting = `${db1("SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock'")} | sed -n 3p`;
  expect(await capture(page, waiting)).toBe('4');
  // The machine is saved shortly after the last command: reload once the third stage is in the save.
  const savedStage = () =>
    page.evaluate(
      () =>
        new Promise<number>((resolve, reject) => {
          const req = indexedDB.open('opsipelago');
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const get = req.result.transaction('capstones').objectStore('capstones').get('slow-database');
            get.onerror = () => reject(get.error);
            get.onsuccess = () => {
              req.result.close();
              resolve((get.result as { stage: number } | undefined)?.stage ?? -1);
            };
          };
        }),
    );
  await expect.poll(savedStage).toBe(2);
  await page.reload();
  await page.locator('.xterm').first().waitFor({ state: 'attached', timeout: 60_000 });
  expect(await capture(page, waiting)).toBe('4');
  await sh(page, db1("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = 'order-export'"));
  expect(await capture(page, waiting)).toBe('0');
});
