import { browser, capture, expect, sandbox, sh, test } from './fixtures';

test('Kafka UI: brokers, a new topic, a message, and a stopped broker shows as out of sync @phone', async ({ page }) => {
  await sandbox(page, 'kafka');
  const ui = await browser(page, /Kafka UI/);
  await expect(ui.getByRole('table', { name: 'Clusters' })).toContainText('online');
  await ui.getByRole('table', { name: 'Clusters' }).getByRole('button', { name: 'shop' }).click();
  await expect(ui.getByRole('table', { name: 'Brokers' }).getByRole('row')).toHaveCount(4);

  await ui.getByRole('button', { name: 'Topics', exact: true }).click();
  await ui.getByRole('button', { name: 'Add a Topic' }).click();
  await ui.getByLabel('Topic Name').fill('mail');
  await ui.getByLabel('Number of Partitions').fill('2');
  await ui.getByLabel('Replication Factor').fill('5');
  await ui.getByRole('button', { name: 'Create topic' }).click();
  await expect(ui.getByRole('alert')).toContainText('Replication factor: 5 larger than available brokers: 3.');
  await ui.getByLabel('Replication Factor').fill('3');
  await ui.getByRole('button', { name: 'Create topic' }).click();
  await expect(ui.getByRole('heading', { name: 'mail' })).toBeVisible();
  await ui.getByRole('button', { name: 'Produce Message' }).click();
  await ui.getByRole('textbox', { name: 'Key', exact: true }).fill('c7');
  await ui.getByRole('textbox', { name: 'Value', exact: true }).fill('hello from the browser');
  await ui.getByRole('button', { name: 'Produce', exact: true }).click();
  await expect(ui.getByText('Message successfully sent')).toBeVisible();
  await ui.getByRole('button', { name: 'Messages', exact: true }).click();
  await expect(ui.getByRole('table', { name: 'Messages' })).toContainText('hello from the browser');
  expect(await capture(page, 'kafka-topics.sh --bootstrap-server kafka1:9092 --list')).toContain('mail');

  await sh(page, 'ssh ubuntu@kafka2 sudo systemctl stop kafka');
  await ui.getByRole('button', { name: 'Overview', exact: true }).click();
  await expect(ui.getByRole('table', { name: 'Partitions' })).toContainText('2 out of sync');
});

test('Kafka UI: lag grows while a consumer is stopped and drains on the Refresh rate', async ({ page }) => {
  await sandbox(page, 'kafka');
  await sh(page, 'ssh ubuntu@worker2 sudo systemctl stop shipping');
  await sh(page, 'sleep 600');
  const ui = await browser(page, /Kafka UI/);
  await ui.getByRole('button', { name: /shop/ }).first().click();
  await ui.getByRole('navigation', { name: 'Kafka UI' }).getByRole('button', { name: 'Consumers' }).click();
  await ui.getByRole('table', { name: 'Consumer groups' }).getByRole('button', { name: 'shipping' }).click();
  const figures = ui.getByLabel('Consumer group', { exact: true });
  const lag = async () => Number((await figures.locator('div', { hasText: 'Total lag' }).locator('dd').innerText()).replace(/,/g, ''));
  expect(await lag()).toBeGreaterThan(50);
  // An active group's offsets can't be moved.
  await ui.getByRole('button', { name: 'Reset offset' }).click();
  await ui.getByLabel('All partitions').check();
  await ui.getByRole('button', { name: 'Submit' }).click();
  await expect(ui.getByRole('alert')).toContainText('group is in STABLE state');
  await ui.getByRole('button', { name: 'Cancel' }).click();
  await sh(page, 'ssh ubuntu@worker2 sudo systemctl start shipping');
  await ui.getByLabel('Refresh rate').selectOption('60');
  await expect.poll(lag, { timeout: 20_000 }).toBeLessThan(10);
});
