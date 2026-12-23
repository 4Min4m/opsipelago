import { describe, expect, it } from 'vitest';
import { apiCall, browse } from '../../browser';
import '../../packs/cloud';
import { cloud, q } from '../testkit';
import type { ConsolePage } from './pages';
import { LAB_PASSWORD } from './session';

const ORIGIN = 'https://console.aws.amazon.com';
const VPC = 'vpc-0d1e2f3a4b5c6d7e8';
const SUBNETS = ['subnet-0a1b2c3d4e5f60718', 'subnet-0b2c3d4e5f6071829'];
const AMI = 'ami-04b70fa74e45c3917';

type T = ReturnType<typeof cloud>;
type Data = Record<string, { result: Record<string, unknown> } | { error: { code: string; message: string } }>;

function signin(user = 'student', password = LAB_PASSWORD, t: T = cloud()) {
  expect(apiCall(t.state, `${ORIGIN}/signin`, 'POST', '/api/signin', { account: '123456789012', username: user, password }).ok).toBe(true);
  return t;
}
/** What a button does: one API call, which must work. */
function call<R = Record<string, unknown>>(t: T, service: string, op: string, params: Record<string, unknown> = {}): R {
  const r = apiCall(t.state, `${ORIGIN}/console/home`, 'POST', '/api/call', { service, op, params });
  if (!r.ok) throw new Error(`${op}: ${r.error}`);
  return r.data as R;
}
function page(t: T, path: string) {
  const r = browse(t.state, ORIGIN + path);
  if (r.kind !== 'page') throw new Error(`not a page: ${path}`);
  return r.page as ConsolePage & { data: Data };
}
/** A page's list, failing on an error in any of its calls. */
function list<R = Record<string, unknown>>(t: T, path: string, key: string, name: string): R[] {
  const p = page(t, path);
  for (const [k, v] of Object.entries(p.data)) if ('error' in v) throw new Error(`${path} ${k}: ${v.error.message}`);
  return (p.data[key] as { result: Record<string, R[]> }).result[name];
}

describe('AWS Console: load balancers and target groups', () => {
  it('creates a target group and a load balancer with a listener, and shows rules on the pages', () => {
    const t = signin();
    const tg = call<{ TargetGroups: { TargetGroupArn: string }[] }>(t, 'elbv2', 'create-target-group', { name: 'web', protocol: 'HTTP', port: '80', 'vpc-id': VPC, 'target-type': 'instance', 'health-check-protocol': 'HTTP', 'health-check-path': '/healthz', 'health-check-port': 'traffic-port', 'healthy-threshold-count': '3', matcher: 'HttpCode=200-299' }).TargetGroups[0].TargetGroupArn;
    const id = call<{ Instances: { InstanceId: string }[] }>(t, 'ec2', 'run-instances', { 'image-id': AMI, 'instance-type': 't3.micro' }).Instances[0].InstanceId;
    t.run('sleep 60');
    call(t, 'elbv2', 'register-targets', { 'target-group-arn': tg, targets: [`Id=${id},Port=8080`] });
    const lb = call<{ LoadBalancers: { LoadBalancerArn: string }[] }>(t, 'elbv2', 'create-load-balancer', { name: 'shop', scheme: 'internet-facing', type: 'application', subnets: SUBNETS }).LoadBalancers[0].LoadBalancerArn;
    const listener = call<{ Listeners: { ListenerArn: string }[] }>(t, 'elbv2', 'create-listener', { 'load-balancer-arn': lb, protocol: 'HTTP', port: '80', 'default-actions': [JSON.stringify([{ Type: 'forward', TargetGroupArn: tg }])] }).Listeners[0].ListenerArn;
    call(t, 'elbv2', 'create-rule', { 'listener-arn': listener, priority: '1', conditions: [JSON.stringify([{ Field: 'path-pattern', Values: ['/a,b/*', '/api/*'] }])], actions: [JSON.stringify([{ Type: 'fixed-response', FixedResponseConfig: { StatusCode: '404', ContentType: 'text/plain', MessageBody: 'no, sorry' } }])] });

    expect(list(t, '/ec2/load-balancers/shop', 'listeners', 'Listeners')).toMatchObject([{ Port: 80, Protocol: 'HTTP' }]);
    expect(list(t, '/ec2/load-balancers/shop/80', 'rules:80', 'Rules')).toMatchObject([
      { Priority: '1', Conditions: [{ Values: ['/a,b/*', '/api/*'] }], Actions: [{ FixedResponseConfig: { MessageBody: 'no, sorry' } }] },
      { IsDefault: true },
    ]);
    expect(list(t, '/ec2/target-groups/web', 'health', 'TargetHealthDescriptions')).toMatchObject([{ Target: { Id: id, Port: 8080 } }]);
    expect(list(t, '/ec2/target-groups/web', 'targetGroups', 'TargetGroups')).toMatchObject([{ HealthCheckPath: '/healthz', HealthyThresholdCount: 3, Matcher: { HttpCode: '200-299' } }]);
    expect(q(t, "aws elbv2 describe-load-balancers --names shop --query 'LoadBalancers[0].Scheme' --output text")).toBe('internet-facing');
  });

  it('offers only issued certificates for an HTTPS listener', () => {
    const t = signin();
    q(t, 'aws acm request-certificate --domain-name shop.example.com --validation-method DNS');
    expect(list(t, '/ec2/load-balancers/create/application', 'certificates', 'CertificateSummaryList')).toEqual([]);
    expect(page(t, '/ec2/load-balancers/create/application').sslPolicies).toContain('ELBSecurityPolicy-TLS13-1-2-Res-2021-06');
  });
});

describe('AWS Console: launch templates and Auto Scaling groups', () => {
  it('creates a template, a group with a scaling policy, a new version and an instance refresh', () => {
    const t = signin();
    const data = { ImageId: AMI, InstanceType: 't3.micro', UserData: Buffer.from('#!/bin/bash\necho hi\n').toString('base64') };
    const lt = call<{ LaunchTemplate: { LaunchTemplateId: string } }>(t, 'ec2', 'create-launch-template', { 'launch-template-name': 'web', 'launch-template-data': JSON.stringify(data) }).LaunchTemplate.LaunchTemplateId;
    call(t, 'autoscaling', 'create-auto-scaling-group', { 'auto-scaling-group-name': 'web', 'launch-template': JSON.stringify({ LaunchTemplateId: lt, Version: '$Latest' }), 'vpc-zone-identifier': SUBNETS.join(','), 'min-size': '1', 'max-size': '3', 'desired-capacity': '2', 'health-check-type': 'EC2', 'health-check-grace-period': '60', tags: [JSON.stringify([{ Key: 'Name', Value: 'web server', PropagateAtLaunch: true }])] });
    call(t, 'autoscaling', 'put-scaling-policy', { 'auto-scaling-group-name': 'web', 'policy-name': 'Target Tracking Policy', 'policy-type': 'TargetTrackingScaling', 'target-tracking-configuration': JSON.stringify({ PredefinedMetricSpecification: { PredefinedMetricType: 'ASGAverageCPUUtilization' }, TargetValue: 50, DisableScaleIn: false }) });
    t.run('sleep 120');
    expect(list(t, '/ec2/auto-scaling-groups/web', 'groups', 'AutoScalingGroups')).toMatchObject([{ DesiredCapacity: 2, HealthCheckGracePeriod: 60, LaunchTemplate: { Version: '$Latest' }, Tags: [{ Key: 'Name', Value: 'web server', PropagateAtLaunch: true }] }]);
    expect(list(t, '/ec2/auto-scaling-groups/web', 'policies', 'ScalingPolicies')).toMatchObject([{ PolicyName: 'Target Tracking Policy', TargetTrackingConfiguration: { TargetValue: 50, DisableScaleIn: false } }]);
    expect(list(t, '/ec2/auto-scaling-groups/web', 'activities', 'Activities')).toHaveLength(2);

    call(t, 'ec2', 'create-launch-template-version', { 'launch-template-id': lt, 'launch-template-data': JSON.stringify({ ...data, InstanceType: 't3.small' }) });
    expect(list(t, `/ec2/launch-templates/${lt}`, 'versions', 'LaunchTemplateVersions')).toMatchObject([{ VersionNumber: 2 }, { VersionNumber: 1, DefaultVersion: true }]);
    call(t, 'autoscaling', 'start-instance-refresh', { 'auto-scaling-group-name': 'web', preferences: JSON.stringify({ MinHealthyPercentage: 50, InstanceWarmup: 0 }) });
    t.run('sleep 900');
    expect(list(t, '/ec2/auto-scaling-groups/web', 'refreshes', 'InstanceRefreshes')).toMatchObject([{ Status: 'Successful' }]);
// Nobody uses the group, so target tracking also scaled it in; whatever is left runs the new version.
    expect(q(t, "aws autoscaling describe-auto-scaling-groups --auto-scaling-group-names web --query 'AutoScalingGroups[0].Instances[].InstanceType' --output text")).toMatch(/^t3\.small(\tt3\.small)?$/);
    call(t, 'autoscaling', 'delete-auto-scaling-group', { 'auto-scaling-group-name': 'web', 'force-delete': true });
    expect(list(t, '/ec2/auto-scaling-groups', 'groups', 'AutoScalingGroups')).toEqual([]);
  });
});

describe('AWS Console: RDS', () => {
  it('creates, modifies in the maintenance window or at once, snapshots and restores', () => {
    const t = signin();
    call(t, 'rds', 'create-db-subnet-group', { 'db-subnet-group-name': 'shop-db', 'db-subnet-group-description': 'shop, private', 'subnet-ids': SUBNETS });
    expect(page(t, '/rds/create').versions).toContain('16.4');
    call(t, 'rds', 'create-db-instance', { 'db-instance-identifier': 'shop', engine: 'postgres', 'engine-version': '16.4', 'db-instance-class': 'db.t3.micro', 'allocated-storage': '20', 'storage-type': 'gp3', 'master-username': 'postgres', 'master-user-password': 'Sh0p-db-pass', 'db-name': 'shop', 'db-subnet-group-name': 'shop-db', 'no-publicly-accessible': true, 'no-multi-az': true, 'backup-retention-period': '7', 'storage-encrypted': true });
    expect(list(t, '/rds/databases', 'databases', 'DBInstances')).toMatchObject([{ DBInstanceStatus: 'creating' }]);
    t.run('sleep 600');
    expect(list(t, '/rds/databases/shop', 'databases', 'DBInstances')).toMatchObject([{ DBInstanceStatus: 'available', PubliclyAccessible: false, StorageEncrypted: true, BackupRetentionPeriod: 7 }]);

    call(t, 'rds', 'modify-db-instance', { 'db-instance-identifier': 'shop', 'db-instance-class': 'db.t3.small' });
    expect(list(t, '/rds/databases/shop', 'databases', 'DBInstances')).toMatchObject([{ DBInstanceClass: 'db.t3.micro', PendingModifiedValues: { DBInstanceClass: 'db.t3.small' } }]);
    call(t, 'rds', 'modify-db-instance', { 'db-instance-identifier': 'shop', 'db-instance-class': 'db.t3.small', 'apply-immediately': true });
    t.run('sleep 600');
    call(t, 'rds', 'create-db-snapshot', { 'db-instance-identifier': 'shop', 'db-snapshot-identifier': 'before-release' });
    t.run('sleep 300');
    expect(list(t, '/rds/snapshots/before-release', 'snapshots', 'DBSnapshots')).toMatchObject([{ Status: 'available', SnapshotType: 'manual' }]);
    call(t, 'rds', 'restore-db-instance-from-db-snapshot', { 'db-instance-identifier': 'shop-restored', 'db-snapshot-identifier': 'before-release', 'db-instance-class': 'db.t3.micro', 'db-subnet-group-name': 'shop-db', 'no-publicly-accessible': true, 'no-multi-az': true });
    expect(q(t, "aws rds describe-db-instances --query 'DBInstances[].[DBInstanceIdentifier,DBInstanceClass]' --output text")).toBe('shop\tdb.t3.small\nshop-restored\tdb.t3.micro');
  });

  it('copies a snapshot of an unencrypted database with the aws/rds key', () => {
    const t = signin();
    q(t, 'aws rds create-db-instance --db-instance-identifier plain --engine postgres --db-instance-class db.t3.micro --master-username postgres --master-user-password Pla1n-pass-1');
    t.run('sleep 600');
    call(t, 'rds', 'create-db-snapshot', { 'db-instance-identifier': 'plain', 'db-snapshot-identifier': 'plain-1' });
    t.run('sleep 300');
    call(t, 'rds', 'copy-db-snapshot', { 'source-db-snapshot-identifier': 'plain-1', 'target-db-snapshot-identifier': 'plain-1-copy', 'kms-key-id': 'alias/aws/rds' });
    expect(list(t, '/rds/snapshots/plain-1-copy', 'snapshots', 'DBSnapshots')).toMatchObject([{ Encrypted: true }]);
  });

  it('shows what IAM denies as an error on the page, not as an empty list', () => {
    const t = cloud();
    q(t, 'aws iam create-user --user-name viewer');
    q(t, 'aws iam create-login-profile --user-name viewer --password Viewer-pass-1');
    signin('viewer', 'Viewer-pass-1', t);
    for (const [path, key, action] of [['/rds/databases', 'databases', 'rds:DescribeDBInstances'], ['/ec2/load-balancers', 'loadBalancers', 'elasticloadbalancing:DescribeLoadBalancers'], ['/ec2/auto-scaling-groups', 'groups', 'autoscaling:DescribeAutoScalingGroups'], ['/ec2/launch-templates', 'launchTemplates', 'ec2:DescribeLaunchTemplates']]) {
      const r = page(t, path).data[key];
      expect('error' in r ? r.error.message : `${path} is allowed`).toContain(action);
    }
  });

  it('builds every page for an administrator with nothing in the account', () => {
    const t = signin();
    for (const path of ['/ec2/home', '/ec2/load-balancers', '/ec2/load-balancers/create', '/ec2/target-groups', '/ec2/target-groups/create', '/ec2/launch-templates', '/ec2/launch-templates/create', '/ec2/auto-scaling-groups', '/ec2/auto-scaling-groups/create', '/rds/home', '/rds/databases', '/rds/create', '/rds/snapshots', '/rds/subnet-groups', '/rds/subnet-groups/create']) {
      const p = page(t, path);
      expect(p.page).not.toBe('unsupported');
      for (const [k, v] of Object.entries(p.data)) if ('error' in v) throw new Error(`${path} ${k}: ${v.error.message}`);
    }
    // Names that don't exist answer with an empty page or the API's error, not a crash.
    for (const path of ['/ec2/load-balancers/nope/80', '/ec2/target-groups/nope', '/ec2/auto-scaling-groups/nope']) expect(page(t, path).service).toBe('ec2');
    expect(page(t, '/rds/databases/nope').data.databases).toMatchObject({ error: { code: 'DBInstanceNotFound' } });
  });
});
