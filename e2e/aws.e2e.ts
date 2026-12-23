import type { Locator, Page } from '@playwright/test';
import { browser, capture, expect, sandbox, sh, test } from './fixtures';

/** Sign in as the lab user and open a service from the Services menu. */
async function service(page: Page, name: RegExp): Promise<Locator> {
  const ui = await browser(page, /AWS Console/);
  await ui.getByRole('button', { name: 'Fill in' }).click();
  await ui.getByRole('button', { name: 'Sign in' }).click();
  await ui.getByRole('button', { name: 'Services', exact: true }).click();
  await ui.getByRole('menuitem', { name }).click();
  return ui;
}

test('AWS Console: sign in as the lab user, see a CLI bucket, create one in the console @phone', async ({ page }) => {
  await sandbox(page, 'aws');
  await sh(page, 'aws s3 mb s3://made-by-cli-e2e');
  const ui = await browser(page, /AWS Console/);
  await expect(ui.getByRole('heading', { name: 'Sign in as IAM user' })).toBeVisible();
  await ui.getByRole('button', { name: 'Fill in' }).click();
  await ui.getByRole('button', { name: 'Sign in' }).click();
  await expect(ui.getByRole('button', { name: 'Console Home' })).toBeVisible();

  await ui.getByRole('button', { name: 'Services', exact: true }).click();
  await ui.getByRole('menuitem', { name: /S3/ }).click();
  await expect(ui.getByText('made-by-cli-e2e')).toBeVisible();
  await ui.getByRole('button', { name: 'Create bucket' }).first().click();
  await ui.getByLabel(/^Bucket name/).fill('made-in-console-e2e');
  await ui.getByRole('button', { name: 'Create bucket' }).last().click();
  await expect(ui.getByText('made-in-console-e2e').first()).toBeVisible();
  await expect.poll(() => capture(page, 'aws s3 ls | grep -c e2e')).toBe('2');
});

test('AWS Console: a target group, then a load balancer that forwards to it, then a rule', async ({ page }) => {
  await sandbox(page, 'aws');
  await sh(page, 'aws ec2 run-instances --image-id ami-04b70fa74e45c3917 --instance-type t3.micro --query "Instances[0].State.Name" --output text; sleep 60');
  const ui = await service(page, /^EC2/);
  await ui.getByRole('link', { name: 'Target Groups' }).click();
  await ui.getByRole('button', { name: 'Create target group' }).click();
  await ui.getByLabel(/^Target group name/).fill('web');
  await ui.getByLabel(/^Health check path/).fill('/healthz');
  await ui.getByRole('button', { name: 'Next' }).click();
  await ui.getByRole('table', { name: 'available instances' }).getByRole('checkbox').check();
  await ui.getByRole('button', { name: 'Create target group' }).click();
  await expect(ui.getByText('Successfully created the target group: web')).toBeVisible();

  await ui.getByRole('link', { name: 'Load Balancers' }).click();
  await ui.getByRole('button', { name: 'Create load balancer' }).click();
  await ui.getByRole('button', { name: 'Create', exact: true }).click();
  await ui.getByLabel(/^Load balancer name/).fill('shop');
  await ui.getByLabel(/^us-east-1a/).check();
  await ui.getByLabel(/^Target group/).selectOption({ index: 1 });
  await ui.getByRole('button', { name: 'Create load balancer' }).click();
  await expect(ui.getByText(/At least two subnets in two different Availability Zones/)).toBeVisible();
  await ui.getByLabel(/^us-east-1b/).check();
  await ui.getByRole('button', { name: 'Create load balancer' }).click();
  await expect(ui.getByText(/Successfully created load balancer: shop/)).toBeVisible();

  await ui.getByRole('link', { name: 'HTTP:80' }).click();
  await ui.getByRole('button', { name: 'Add rule' }).click();
  const dialog = ui.getByRole('dialog', { name: 'Add rule' });
  await dialog.getByLabel(/^Path is/).fill('/old/*');
  await dialog.getByLabel('Return fixed response').check();
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(ui.getByText('Path Pattern is /old/*')).toBeVisible();
  await expect.poll(() => capture(page, "aws elbv2 describe-target-groups --names web --query 'TargetGroups[0].[HealthCheckPath,length(LoadBalancerArns)]' --output json | tr -d ' \\n'")).toBe('["/healthz",1]');
});

test('AWS Console: a launch template and an Auto Scaling group in six steps', async ({ page }) => {
  await sandbox(page, 'aws');
  const ui = await service(page, /^EC2/);
  await ui.getByRole('link', { name: 'Launch Templates' }).click();
  await ui.getByRole('button', { name: 'Create launch template' }).click();
  await ui.getByLabel(/^Launch template name/).fill('web');
  await ui.getByLabel('Amazon Machine Image').selectOption({ index: 1 });
  await ui.getByLabel('Instance type').selectOption('t3.micro');
  await ui.getByLabel(/^User data/).fill('#!/bin/bash\necho "héllo" > /tmp/hi');
  await ui.getByRole('button', { name: 'Create launch template' }).click();
  await expect(ui.getByText('echo "héllo" > /tmp/hi')).toBeVisible();

  await ui.getByRole('link', { name: 'Auto Scaling Groups' }).click();
  await ui.getByRole('button', { name: 'Create Auto Scaling group' }).click();
  await ui.getByLabel(/^Auto Scaling group name/).fill('web-asg');
  await ui.getByLabel(/^Launch template/).selectOption({ label: 'web' });
  await ui.getByRole('button', { name: 'Next' }).click();
  await ui.getByLabel(/^us-east-1a/).check();
  await ui.getByLabel(/^us-east-1b/).check();
  await ui.getByRole('button', { name: 'Next' }).click();
  await ui.getByRole('button', { name: 'Next' }).click();
  await ui.getByLabel(/^Desired capacity/).fill('2');
  await ui.getByLabel(/^Max desired/).fill('4');
  await ui.getByLabel(/^Target tracking scaling policy/).check();
  await ui.getByRole('button', { name: 'Next' }).click();
  await ui.getByRole('button', { name: 'Next' }).click();
  await ui.getByRole('button', { name: 'Create Auto Scaling group' }).click();
  await expect(ui.getByText('web-asg created successfully')).toBeVisible();
  await ui.getByRole('tab', { name: 'Instance management' }).click();
  await expect(ui.getByRole('table', { name: 'group instances' }).getByRole('link')).toHaveCount(2);
  await expect.poll(() => capture(page, "aws autoscaling describe-auto-scaling-groups --query 'AutoScalingGroups[0].[MinSize,MaxSize]' --output json | tr -d ' \\n'")).toBe('[1,4]');
});

test('AWS Console: create an RDS database, then modify it at once @phone', async ({ page }) => {
  await sandbox(page, 'aws');
  const ui = await service(page, /Aurora and RDS/);
  await ui.getByRole('button', { name: 'Create database' }).click();
  await ui.getByLabel(/^Free tier/).check();
  await ui.getByLabel(/^DB instance identifier/).fill('shop');
  await ui.getByLabel(/^Master password/).fill('Sh0p-db-pass');
  await ui.getByLabel(/^Confirm master password/).fill('Sh0p-db-pass');
  await ui.getByLabel(/^Initial database name/).fill('shop');
  await ui.getByRole('button', { name: 'Create database' }).click();
  await expect(ui.getByText(/Creating database shop/)).toBeVisible();
  expect(await capture(page, "aws rds wait db-instance-available --db-instance-identifier shop; aws rds describe-db-instances --query 'DBInstances[0].DBName' --output text")).toBe('shop');

  // The browser is still on the page it was left on.
  const again = (await ui.isVisible()) ? ui : await browser(page);
  await again.getByRole('button', { name: 'Refresh' }).click();
  await again.getByRole('link', { name: 'shop' }).click();
  await again.getByRole('button', { name: 'Modify' }).click();
  await again.getByLabel('DB instance class').selectOption('db.t3.small');
  await again.getByRole('button', { name: 'Continue' }).click();
  await again.getByLabel(/^Apply immediately/).check();
  await again.getByRole('button', { name: 'Modify DB instance' }).click();
  await expect(again.getByText('Successfully modified instance shop')).toBeVisible();
  await expect.poll(() => capture(page, "aws rds describe-db-instances --query 'DBInstances[0].DBInstanceClass' --output text")).toBe('db.t3.small');
});

test('AWS Console: a hosted zone, its name servers at the registrar, and a certificate proved by DNS @phone', async ({ page }) => {
  await sandbox(page, 'aws');
  const ui = await service(page, /Route 53/);
  await ui.getByRole('button', { name: 'Create hosted zone' }).click();
  await ui.getByLabel(/^Domain name/).fill('brightmugs.example');
  await ui.getByRole('button', { name: 'Create hosted zone' }).click();
  await expect(ui.getByText(/brightmugs\.example was successfully created/)).toBeVisible();
  const ns = await ui.getByRole('list', { name: 'Name servers' }).getByRole('listitem').allInnerTexts();
  expect(ns).toHaveLength(4);
  await ui.getByRole('button', { name: 'Create record' }).click();
  await ui.getByLabel(/^Record name/).fill('www');
  await ui.getByLabel(/^Value/).fill('192.0.2.10\n192.0.2.11');
  await ui.getByRole('button', { name: 'Create records' }).click();
  await expect(ui.getByText(/Record for www\.brightmugs\.example was successfully created/)).toBeVisible();
  const side = async (name: string) => {
    const toggle = ui.getByRole('button', { name: /^☰/ });
    if (await toggle.isVisible()) await toggle.click();
    await ui.getByRole('navigation', { name: /navigation$/ }).getByRole('link', { name }).click();
  };
  await side('Registered domains');
  await ui.getByRole('link', { name: 'brightmugs.example' }).click();
  await ui.getByRole('button', { name: 'Edit name servers' }).click();
  const dialog = ui.getByRole('dialog', { name: 'Edit name servers' });
  await dialog.getByLabel(/^Name servers/).fill(ns.join('\n'));
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await expect(ui.getByText(/name servers of brightmugs\.example were successfully updated/)).toBeVisible();

  await ui.getByRole('button', { name: 'Services', exact: true }).click();
  await ui.getByRole('menuitem', { name: /Certificate Manager/ }).click();
  await ui.getByRole('button', { name: 'Request', exact: true }).click();
  await ui.getByLabel('Fully qualified domain name', { exact: true }).fill('brightmugs.example');
  await ui.getByRole('button', { name: 'Add another name to this certificate' }).click();
  await ui.getByLabel('Fully qualified domain name 2').fill('www.brightmugs.example');
  await ui.getByRole('button', { name: 'Request', exact: true }).click();
  await ui.getByRole('button', { name: 'Create records in Route 53' }).click();
  await ui.getByRole('dialog').getByRole('button', { name: 'Create records' }).click();
  await expect(ui.getByText(/Successfully created DNS records/)).toBeVisible();
  expect(await capture(page, "sleep 300; aws acm list-certificates --query 'CertificateSummaryList[0].Status' --output text")).toBe('ISSUED');
  expect(await capture(page, 'dig +short www.brightmugs.example | sort | paste -sd,')).toBe('192.0.2.10,192.0.2.11');
});

test('AWS Console: a KMS key with its own users, used as a bucket\'s default encryption', async ({ page }) => {
  await sandbox(page, 'aws');
  await sh(page, 'aws s3 mb s3://mugs-reports-7');
  const ui = await service(page, /Key Management Service/);
  await ui.getByRole('button', { name: 'Create key' }).click();
  await ui.getByRole('button', { name: 'Next' }).click();
  await ui.getByLabel(/^Alias/).fill('reports');
  await ui.getByRole('button', { name: 'Next' }).click();
  await ui.getByLabel(/^student \(User\)/).check();
  await ui.getByRole('button', { name: 'Next' }).click();
  await ui.getByLabel(/^student \(User\)/).check();
  await ui.getByRole('button', { name: 'Next' }).click();
  await expect(ui.getByLabel('Key policy')).toHaveValue(/Allow use of the key/);
  await ui.getByRole('button', { name: 'Finish' }).click();
  await expect(ui.getByText(/was created with alias reports/)).toBeVisible();
  await ui.getByRole('tab', { name: 'Key rotation' }).click();
  await ui.getByRole('button', { name: 'Enable', exact: true }).click();
  await expect(ui.getByText('Automatic key rotation is enabled.')).toBeVisible();

  await ui.getByRole('button', { name: 'Services', exact: true }).click();
  await ui.getByRole('menuitem', { name: /^🪣 ?S3|^S3/ }).last().click();
  await ui.getByRole('link', { name: 'mugs-reports-7' }).click();
  await ui.getByRole('tab', { name: 'Properties' }).click();
  await ui.locator('.aws-container', { hasText: 'Default encryption' }).getByRole('button', { name: 'Edit' }).click();
  await ui.getByLabel(/SSE-KMS/).check();
  await ui.getByRole('combobox', { name: /^AWS KMS key/ }).selectOption({ label: 'reports' });
  await ui.getByRole('button', { name: 'Save changes' }).click();
  await expect(ui.getByText('Successfully edited default encryption')).toBeVisible();
  await expect.poll(() => capture(page, 'echo 1 > r.csv; aws s3 cp --quiet r.csv s3://mugs-reports-7/; aws s3api head-object --bucket mugs-reports-7 --key r.csv --query ServerSideEncryption --output text')).toBe('aws:kms');
});

test('AWS Console: a function on a schedule, its failed run in the logs, and the retention @phone', async ({ page }) => {
  await sandbox(page, 'aws');
  const ui = await service(page, /Lambda/);
  await ui.getByRole('button', { name: 'Create function' }).click();
  await ui.getByLabel(/^Function name/).fill('digest');
  await ui.getByRole('button', { name: 'Create function' }).click();
  await ui.getByLabel('lambda_function.py').fill("def lambda_handler(event, context):\n    return event['shop']\n");
  await ui.getByRole('button', { name: 'Deploy' }).click();
  await expect(ui.getByText('Successfully updated the function digest.')).toBeVisible();
  await ui.getByRole('tab', { name: 'Configuration' }).click();
  await ui.getByRole('button', { name: 'Add trigger' }).click();
  const dialog = ui.getByRole('dialog', { name: 'Add trigger' });
  await dialog.getByLabel('Rule name').fill('digest-hourly');
  await dialog.getByLabel(/^Schedule expression/).fill('rate(1 hour)');
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(ui.getByText(/The trigger digest-hourly was successfully added/)).toBeVisible();
  expect(await capture(page, 'sleep 3700; aws lambda get-policy --function-name digest --query Policy --output text | jq -r ".Statement[0].Principal.Service"')).toBe('events.amazonaws.com');

  if (!(await ui.isVisible())) await browser(page);
  await ui.getByRole('tab', { name: 'Monitor' }).click();
  await ui.getByRole('button', { name: 'View CloudWatch logs' }).click();
  await ui.getByRole('button', { name: 'Search all log streams' }).click();
  await ui.getByLabel(/^Filter events/).fill('ERROR');
  await ui.getByRole('button', { name: 'Search', exact: true }).click();
  const events = ui.getByRole('table', { name: 'log events' });
  await expect(events).toContainText("KeyError: 'shop'");
  await expect(events.locator('tbody tr')).toHaveCount(1);
  await ui.getByRole('link', { name: '/aws/lambda/digest' }).click();
  await ui.getByRole('button', { name: /^Actions/ }).click();
  await ui.getByRole('menuitem', { name: 'Edit retention setting' }).click();
  await ui.getByLabel(/^Expire events after/).selectOption('30');
  await ui.getByRole('button', { name: 'Save' }).click();
  await expect(ui.getByText('30 days', { exact: true })).toBeVisible();
  expect(await capture(page, "aws logs describe-log-groups --query 'logGroups[0].retentionInDays'")).toBe('30');
});
