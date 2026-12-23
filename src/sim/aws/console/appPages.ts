/**
 * Page data for the application services: load balancers and target groups, launch templates and Auto Scaling
 * groups (under EC2, as in the real console), and RDS. Kept apart from `pages.ts`, which holds the frame.
 */
import { AMIS, INSTANCE_TYPES } from '../api';
import { SSL_POLICIES } from '../elb';
import { DB_CLASSES, DB_STORAGE_GB_MONTH, DB_VERSIONS, DEFAULT_DB_VERSION } from '../rds';
import type { CallResult } from './server';

export interface PageData {
  /** One API call as the signed-in identity, stored under `key` for the page (`region`: another one than the console's). */
  call: (key: string, service: string, op: string, params?: Record<string, string | string[] | boolean | number>, region?: string) => CallResult;
  /** The result of an earlier call (undefined when it was denied or failed). */
  ok: (key: string) => Record<string, unknown> | undefined;
  /** Values the page needs that no API call gives. */
  extra: Record<string, unknown>;
}

const rows = <T>(d: PageData, key: string, list: string): T[] => (d.ok(key)?.[list] as T[] | undefined) ?? [];

function network(d: PageData) {
  d.call('vpcs', 'ec2', 'describe-vpcs');
  d.call('subnets', 'ec2', 'describe-subnets');
  d.call('securityGroups', 'ec2', 'describe-security-groups');
}

function certificates(d: PageData) {
  d.call('certificates', 'acm', 'list-certificates', { 'certificate-statuses': ['ISSUED'] });
  d.extra.sslPolicies = SSL_POLICIES;
}

/** /ec2/load-balancers[/<name>[/<listener port>]] and /ec2/load-balancers/create. */
function loadBalancers(d: PageData, id: string) {
  d.call('loadBalancers', 'elbv2', 'describe-load-balancers');
  if (!id) return;
  d.call('targetGroups', 'elbv2', 'describe-target-groups');
  certificates(d);
  network(d);
  const [name, port] = id.split('/');
  const lb = rows<{ LoadBalancerArn: string; LoadBalancerName: string }>(d, 'loadBalancers', 'LoadBalancers').find((l) => l.LoadBalancerName === name);
  if (!lb) return;
  d.call('tags', 'elbv2', 'describe-tags', { 'resource-arns': [lb.LoadBalancerArn] });
  d.call('listeners', 'elbv2', 'describe-listeners', { 'load-balancer-arn': lb.LoadBalancerArn });
  for (const l of rows<{ ListenerArn: string; Port: number; Protocol: string }>(d, 'listeners', 'Listeners')) {
    d.call(`rules:${l.Port}`, 'elbv2', 'describe-rules', { 'listener-arn': l.ListenerArn });
    if (port === String(l.Port) && l.Protocol === 'HTTPS') d.call('listenerCertificates', 'elbv2', 'describe-listener-certificates', { 'listener-arn': l.ListenerArn });
  }
}

/** /ec2/target-groups[/<name>] and /ec2/target-groups/create. */
function targetGroups(d: PageData, id: string) {
  d.call('targetGroups', 'elbv2', 'describe-target-groups');
  if (!id) return;
  d.call('instances', 'ec2', 'describe-instances');
  if (id === 'create') return void d.call('vpcs', 'ec2', 'describe-vpcs');
  const tg = rows<{ TargetGroupArn: string; TargetGroupName: string }>(d, 'targetGroups', 'TargetGroups').find((t) => t.TargetGroupName === id);
  if (!tg) return;
  d.call('health', 'elbv2', 'describe-target-health', { 'target-group-arn': tg.TargetGroupArn });
  d.call('tags', 'elbv2', 'describe-tags', { 'resource-arns': [tg.TargetGroupArn] });
}

/** /ec2/launch-templates[/<lt-id>[/new-version]] and /ec2/launch-templates/create. */
function launchTemplates(d: PageData, id: string) {
  d.call('launchTemplates', 'ec2', 'describe-launch-templates');
  if (!id) return;
  const [lt, action] = id.split('/');
  if (lt !== 'create') d.call('versions', 'ec2', 'describe-launch-template-versions', { 'launch-template-id': lt });
  if (lt === 'create' || action === 'new-version') {
    d.call('images', 'ec2', 'describe-images');
    d.call('keyPairs', 'ec2', 'describe-key-pairs');
    d.call('securityGroups', 'ec2', 'describe-security-groups');
    d.extra.instanceTypes = Object.entries(INSTANCE_TYPES).map(([name, t]) => ({ name, ...t }));
    d.extra.quickStart = Object.keys(AMIS);
  }
}

/** /ec2/auto-scaling-groups[/<name>] and /ec2/auto-scaling-groups/create. */
function autoScalingGroups(d: PageData, id: string) {
  if (id === 'create') {
    d.call('groups', 'autoscaling', 'describe-auto-scaling-groups');
    d.call('launchTemplates', 'ec2', 'describe-launch-templates');
    d.call('vpcs', 'ec2', 'describe-vpcs');
    d.call('subnets', 'ec2', 'describe-subnets');
    d.call('targetGroups', 'elbv2', 'describe-target-groups');
    return;
  }
  d.call('groups', 'autoscaling', 'describe-auto-scaling-groups', id ? { 'auto-scaling-group-names': [id] } : {});
  if (!id || !rows(d, 'groups', 'AutoScalingGroups').length) return;
  const name = { 'auto-scaling-group-name': id };
  d.call('activities', 'autoscaling', 'describe-scaling-activities', name);
  d.call('policies', 'autoscaling', 'describe-policies', name);
  d.call('refreshes', 'autoscaling', 'describe-instance-refreshes', name);
  d.call('launchTemplates', 'ec2', 'describe-launch-templates');
  d.call('targetGroups', 'elbv2', 'describe-target-groups');
  d.call('subnets', 'ec2', 'describe-subnets');
}

/** The EC2 views of this file; false when `view` is another one. */
export function ec2AppPage(d: PageData, view: string, id: string): boolean {
  const pages: Record<string, (d: PageData, id: string) => void> = {
    'load-balancers': loadBalancers,
    'target-groups': targetGroups,
    'launch-templates': launchTemplates,
    'auto-scaling-groups': autoScalingGroups,
  };
  if (!Object.hasOwn(pages, view)) return false;
  pages[view](d, id);
  return true;
}

/** /rds/home, /rds/databases[/<id>[/modify]], /rds/create, /rds/snapshots[/<id>], /rds/subnet-groups[/create]. */
export function rdsPage(d: PageData, view: string, id: string): void {
  const choices = () => {
    d.call('subnetGroups', 'rds', 'describe-db-subnet-groups');
    d.call('securityGroups', 'ec2', 'describe-security-groups');
    d.extra.classes = Object.entries(DB_CLASSES).map(([name, c]) => ({ name, ...c }));
    d.extra.storageGbMonth = DB_STORAGE_GB_MONTH;
  };
  switch (view) {
    case 'databases': {
      const [db] = id.split('/');
      d.call('databases', 'rds', 'describe-db-instances', db ? { 'db-instance-identifier': db } : {});
      if (db && d.ok('databases')) {
        d.call('snapshots', 'rds', 'describe-db-snapshots', { 'db-instance-identifier': db });
        choices();
      }
      break;
    }
    case 'create':
      choices();
      d.call('vpcs', 'ec2', 'describe-vpcs');
      d.call('databases', 'rds', 'describe-db-instances');
      d.call('aliases', 'kms', 'list-aliases');
      d.extra.versions = DB_VERSIONS;
      d.extra.defaultVersion = DEFAULT_DB_VERSION;
      break;
    case 'snapshots':
      d.call('snapshots', 'rds', 'describe-db-snapshots', id ? { 'db-snapshot-identifier': id } : {});
      d.call('aliases', 'kms', 'list-aliases');
      if (id && d.ok('snapshots')) choices();
      break;
    case 'subnet-groups':
      d.call('subnetGroups', 'rds', 'describe-db-subnet-groups');
      if (id) {
        d.call('vpcs', 'ec2', 'describe-vpcs');
        d.call('subnets', 'ec2', 'describe-subnets');
      }
      break;
    default:
      d.call('databases', 'rds', 'describe-db-instances');
      d.call('snapshots', 'rds', 'describe-db-snapshots');
      d.call('subnetGroups', 'rds', 'describe-db-subnet-groups');
  }
}
