/**
 * The console's pages as page models: which service and view the address names, the navigation bar (account,
 * region, the signed-in identity) and the API results the page shows. Each result is fetched as the session's
 * user or role, so a denied call becomes the error banner the real console shows in its place.
 */
import type { WebPage } from '../../browser';
import type { SimState } from '../../state';
import { AMIS, INSTANCE_TYPES, REGIONS } from '../api';
import { REGION_NAMES } from '../alarms';
import { publicRead } from '../api';
import { ec2AppPage, rdsPage } from './appPages';
import { acmPage, kmsPage, route53Page } from './edgePages';
import { eventsPage, lambdaPage, logsPage, snsPage } from './monPages';
import { callerOf, consoleCall, type CallResult } from './server';
import { consoleOf, type ConsoleSession } from './session';

/** The services the console simulates, in the Services menu. */
export const SERVICES: { id: string; name: string; icon: string; global?: boolean; summary: string }[] = [
  { id: 'ec2', name: 'EC2', icon: '🖥️', summary: 'Virtual servers in the cloud' },
  { id: 's3', name: 'S3', icon: '🪣', global: true, summary: 'Scalable storage in the cloud' },
  { id: 'iam', name: 'IAM', icon: '🔐', global: true, summary: 'Manage access to AWS resources' },
  { id: 'vpc', name: 'VPC', icon: '🌐', summary: 'Isolated cloud resources' },
  { id: 'rds', name: 'Aurora and RDS', icon: '🗄️', summary: 'Managed relational database service' },
  { id: 'route53', name: 'Route 53', icon: '🧭', global: true, summary: 'Scalable DNS and domain name registration' },
  { id: 'acm', name: 'Certificate Manager', icon: '📜', summary: 'Provision and manage SSL/TLS certificates' },
  { id: 'kms', name: 'Key Management Service', icon: '🗝️', summary: 'Securely generate and manage encryption keys' },
  { id: 'lambda', name: 'Lambda', icon: '⚡', summary: 'Run code without thinking about servers' },
  { id: 'events', name: 'Amazon EventBridge', icon: '⏰', summary: 'Serverless service for building event-driven applications' },
  { id: 'sns', name: 'Simple Notification Service', icon: '📣', summary: 'SNS managed message topics for Pub/Sub' },
  { id: 'cloudwatch', name: 'CloudWatch', icon: '📈', summary: 'Monitor resources and applications' },
  { id: 'billing', name: 'Billing and Cost Management', icon: '💲', global: true, summary: 'Costs, Cost Explorer and budgets' },
];
/** Services the real console has that this one doesn't (they say so instead of failing silently). */
export const NOT_SIMULATED: Record<string, string> = { cloudformation: 'CloudFormation', cloudfront: 'CloudFront', cloudtrail: 'CloudTrail', dynamodb: 'DynamoDB', eks: 'Elastic Kubernetes Service', sqs: 'Simple Queue Service' };

export type ConsolePage = WebPage & {
  app: 'aws-console';
  page: string;
  account: string;
  [k: string]: unknown;
};

type Params = Record<string, string | string[] | boolean | number>;

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Build the page for a path such as /ec2/instances/i-0abc or /s3/buckets/my-bucket. */
export function buildPage(state: SimState, s: ConsoleSession, path: string, q: URLSearchParams): ConsolePage {
  const aws = state.aws!;
  const [, service = 'console', view = 'home', ...rest] = path.split('/');
  const id = rest.map(decodeURIComponent).join('/');
  const svc = SERVICES.find((x) => x.id === service);
  const region = s.region;
  const c = callerOf(state, s, region);
  const data: Record<string, CallResult> = {};
  const call = (key: string, sv: string, op: string, params: Params = {}, other?: string) => (data[key] = consoleCall(state, other ? callerOf(state, s, other) : c, sv, op, params));
  const ok = (key: string): Record<string, unknown> | undefined => ('result' in (data[key] ?? {}) ? ((data[key] as { result: Record<string, unknown> }).result) : undefined);
  if (svc) s.recent = [svc.id, ...s.recent.filter((r) => r !== svc.id)].slice(0, 6);
  const u = aws.users[s.user];
  const extra: Record<string, unknown> = {};

  const monthStart = (() => {
    const d = new Date(state.clock);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  })();
  const tomorrow = Math.floor(state.clock / 86400_000) * 86400_000 + 86400_000;
  const costByService = (key: string) => call(key, 'ce', 'get-cost-and-usage', { 'time-period': `Start=${iso(monthStart)},End=${iso(tomorrow)}`, granularity: 'MONTHLY', metrics: ['UnblendedCost'], 'group-by': ['Type=DIMENSION,Key=SERVICE'] });

  switch (service) {
    case 'console':
      call('identity', 'sts', 'get-caller-identity');
      costByService('costs');
      call('instances', 'ec2', 'describe-instances');
      break;
    case 'ec2':
      if (view === 'home') {
        call('instances', 'ec2', 'describe-instances');
        call('securityGroups', 'ec2', 'describe-security-groups');
        call('volumes', 'ec2', 'describe-volumes');
        call('keyPairs', 'ec2', 'describe-key-pairs');
        call('addresses', 'ec2', 'describe-addresses');
        call('loadBalancers', 'elbv2', 'describe-load-balancers');
        call('groups', 'autoscaling', 'describe-auto-scaling-groups');
      } else if (view === 'instances') {
        call('instances', 'ec2', 'describe-instances', id ? { 'instance-ids': [id] } : {});
        if (id) {
          call('securityGroups', 'ec2', 'describe-security-groups');
          call('volumes', 'ec2', 'describe-volumes');
          call('subnets', 'ec2', 'describe-subnets');
        }
      } else if (view === 'launch') {
        call('images', 'ec2', 'describe-images');
        call('keyPairs', 'ec2', 'describe-key-pairs');
        call('vpcs', 'ec2', 'describe-vpcs');
        call('subnets', 'ec2', 'describe-subnets');
        call('securityGroups', 'ec2', 'describe-security-groups');
        extra.instanceTypes = Object.entries(INSTANCE_TYPES).map(([name, t]) => ({ name, ...t }));
        extra.quickStart = Object.keys(AMIS);
      } else if (view === 'security-groups') {
        call('securityGroups', 'ec2', 'describe-security-groups');
        call('vpcs', 'ec2', 'describe-vpcs');
      } else if (view === 'key-pairs') call('keyPairs', 'ec2', 'describe-key-pairs');
      else if (view === 'volumes') {
        call('volumes', 'ec2', 'describe-volumes');
        call('instances', 'ec2', 'describe-instances');
      } else if (view === 'elastic-ips') {
        call('addresses', 'ec2', 'describe-addresses');
        call('instances', 'ec2', 'describe-instances');
      } else ec2AppPage({ call, ok, extra }, view, id);
      break;
    case 'rds':
      rdsPage({ call, ok, extra }, view, id);
      break;
    case 'route53':
      route53Page({ call, ok, extra }, view, id);
      break;
    case 'acm':
      acmPage({ call, ok, extra }, view, id);
      break;
    case 'kms':
      kmsPage({ call, ok, extra }, view, id);
      break;
    case 's3':
      if (view === 'buckets' && id) {
        const prefix = q.get('prefix') ?? '';
        call('location', 's3api', 'get-bucket-location', { bucket: id });
        call('objects', 's3api', 'list-objects-v2', { bucket: id, prefix, delimiter: '/' });
        call('versioning', 's3api', 'get-bucket-versioning', { bucket: id });
        call('website', 's3api', 'get-bucket-website', { bucket: id });
        call('publicAccess', 's3api', 'get-public-access-block', { bucket: id });
        call('policy', 's3api', 'get-bucket-policy', { bucket: id });
        call('tags', 's3api', 'get-bucket-tagging', { bucket: id });
        call('encryption', 's3api', 'get-bucket-encryption', { bucket: id });
        const b = aws.buckets[id];
        if (b) call('aliases', 'kms', 'list-aliases', {}, b.region);
        if (b && ok('location')) extra.bucket = { name: b.name, region: b.region, created: b.created, public: publicRead(b), websiteEndpoint: `http://${b.name}.s3-website-${b.region}.amazonaws.com` };
        extra.prefix = prefix;
      } else {
        call('buckets', 's3api', 'list-buckets');
        if (ok('buckets')) extra.access = Object.fromEntries(Object.values(aws.buckets).map((b) => [b.name, { region: b.region, public: publicRead(b), blocked: b.blockPublic }]));
      }
      break;
    case 'iam':
      if (view === 'home') {
        call('users', 'iam', 'list-users');
        call('roles', 'iam', 'list-roles');
        call('policies', 'iam', 'list-policies', { scope: 'Local' });
        call('identity', 'sts', 'get-caller-identity');
      } else if (view === 'users' && id && id !== 'create') {
        call('user', 'iam', 'get-user', { 'user-name': id });
        call('attached', 'iam', 'list-attached-user-policies', { 'user-name': id });
        call('inline', 'iam', 'list-user-policies', { 'user-name': id });
        call('keys', 'iam', 'list-access-keys', { 'user-name': id });
        call('login', 'iam', 'get-login-profile', { 'user-name': id });
        call('policies', 'iam', 'list-policies');
        const tab = q.get('tab');
        const inlineName = q.get('inline');
        if (tab === 'permissions' && inlineName) call('inlineDoc', 'iam', 'get-user-policy', { 'user-name': id, 'policy-name': inlineName });
      } else if (view === 'users') {
        call('users', 'iam', 'list-users');
        if (id === 'create') call('policies', 'iam', 'list-policies');
        else if (ok('users')) {
          const list = (ok('users')!.Users as { UserName: string }[]) ?? [];
          extra.userInfo = Object.fromEntries(list.map((x) => [x.UserName, { console: !!aws.users[x.UserName]?.login, keys: Object.values(aws.keys).filter((k) => k.user === x.UserName).length }]));
        }
      } else if (view === 'roles') {
        if (id) {
          call('role', 'iam', 'get-role', { 'role-name': id });
          call('attached', 'iam', 'list-attached-role-policies', { 'role-name': id });
          call('inline', 'iam', 'list-role-policies', { 'role-name': id });
          call('policies', 'iam', 'list-policies');
        } else call('roles', 'iam', 'list-roles');
      } else if (view === 'policies') {
        if (id && id !== 'create') {
          const arn = q.get('arn') ?? `arn:aws:iam::${aws.account}:policy/${id}`;
          call('policy', 'iam', 'get-policy', { 'policy-arn': arn });
          const v = (ok('policy')?.Policy as { DefaultVersionId?: string } | undefined)?.DefaultVersionId;
          if (v) call('version', 'iam', 'get-policy-version', { 'policy-arn': arn, 'version-id': v });
        } else if (!id) call('policies', 'iam', 'list-policies');
      }
      break;
    case 'vpc':
      call('vpcs', 'ec2', 'describe-vpcs');
      call('subnets', 'ec2', 'describe-subnets');
      call('routeTables', 'ec2', 'describe-route-tables');
      call('igws', 'ec2', 'describe-internet-gateways');
      call('nats', 'ec2', 'describe-nat-gateways');
      if (view === 'home') call('securityGroups', 'ec2', 'describe-security-groups');
      break;
    case 'lambda':
      lambdaPage({ call, ok, extra }, view, id, q, c);
      break;
    case 'events':
      eventsPage({ call, ok, extra }, view, id, c);
      break;
    case 'sns':
      snsPage({ call, ok, extra }, view, id, c);
      break;
    case 'cloudwatch': {
      if (view === 'log-groups') {
        logsPage({ call, ok, extra }, id, q, c);
        break;
      }
      call('alarms', 'cloudwatch', 'describe-alarms', id ? { 'alarm-names': [id] } : {});
      const a = id ? ((ok('alarms')?.MetricAlarms as Record<string, unknown>[] | undefined) ?? [])[0] : undefined;
      if (a) {
        const hours = Number(q.get('hours') ?? 3);
        const range = [1, 3, 12, 24].includes(hours) ? hours : 3;
        const dims = ((a.Dimensions as { Name: string; Value: string }[] | undefined) ?? []).map((d) => `Name=${d.Name},Value=${d.Value}`);
        const period = Math.max(60, Number(a.Period ?? 300));
        call('datapoints', 'cloudwatch', 'get-metric-statistics', { namespace: String(a.Namespace), 'metric-name': String(a.MetricName), dimensions: dims, 'start-time': new Date(state.clock - range * 3600_000).toISOString(), 'end-time': new Date(state.clock).toISOString(), period, statistics: [String(a.Statistic ?? 'Average')] });
        call('history', 'cloudwatch', 'describe-alarm-history', { 'alarm-name': id });
        extra.hours = range;
      }
      break;
    }
    case 'billing': {
      costByService('costs');
      const end = new Date(monthStart);
      const sixAgo = Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - 5, 1);
      call('monthly', 'ce', 'get-cost-and-usage', { 'time-period': `Start=${iso(sixAgo)},End=${iso(tomorrow)}`, granularity: 'MONTHLY', metrics: ['UnblendedCost'] });
      const d = new Date(state.clock);
      const monthEnd = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
      if (tomorrow < monthEnd) call('forecast', 'ce', 'get-cost-forecast', { 'time-period': `Start=${iso(tomorrow - 86400_000)},End=${iso(monthEnd)}`, metric: 'UNBLENDED_COST', granularity: 'MONTHLY' });
      call('budgets', 'budgets', 'describe-budgets', { 'account-id': aws.account });
      break;
    }
    case 'switchrole':
      extra.history = consoleOf(aws).roleHistory ?? [];
      break;
  }

  const name = svc?.name ?? (service === 'console' ? 'Console Home' : service === 'switchrole' ? 'Switch Role' : NOT_SIMULATED[service] ?? service);
  return {
    app: 'aws-console',
    title: `${name} | ${region}`,
    page: svc || service === 'console' || service === 'switchrole' ? `${service}/${view}` : 'unsupported',
    service,
    view,
    id,
    query: Object.fromEntries(q.entries()),
    account: aws.account,
    user: s.user,
    role: s.role ?? null,
    roleHistory: consoleOf(aws).roleHistory ?? [],
    region,
    global: !!svc?.global,
    regions: REGIONS.map((r) => ({ id: r, name: REGION_NAMES[r] ?? r })),
    services: SERVICES,
    recent: s.recent,
    now: state.clock,
    hasConsoleAccess: !!u?.login,
    data,
    ...extra,
  };
}
