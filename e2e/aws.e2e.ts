import type { Locator, Page } from '@playwright/test';
import { browser, capture, expect, sandbox, sh, test } from './fixtures';

/** Sign in as the lab user and open a service from the Services menu. */
async function service(page: Page, name: RegExp): Promise<Locator> {
  const ui = await browser(page, /AWS Console/);
  await ui.getByRole('button', { name: 'Fill in' }).click();
  await ui.getByRole('button', { name: 'Sign in' }).click();
  await ui.getByRole('button', { name: 'Services' }).click();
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

  await ui.getByRole('button', { name: 'Services' }).click();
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
