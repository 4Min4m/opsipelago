/**
 * Page data for functions and messages: Lambda, EventBridge rules, SNS and CloudWatch Logs. Used by `pages.ts` like
 * `appPages.ts`: every table and value comes from an API call made as the signed-in identity.
 */
import type { Caller } from '../api';
import { findFn, PY_RUNTIMES } from '../lambda';
import { nextRuns } from '../schedule';
import type { PageData } from './appPages';

const rows = <T>(d: PageData, key: string, list: string): T[] => (d.ok(key)?.[list] as T[] | undefined) ?? [];

/** One metric over the last `hours`, as the Monitor and Monitoring tabs draw it. */
function metric(d: PageData, c: Caller, name: string, ns: string, dim: string, statistic: string, hours: number) {
  const now = c.state.clock;
  d.call(`metric:${name}`, 'cloudwatch', 'get-metric-statistics', { namespace: ns, 'metric-name': name, dimensions: [dim], statistics: [statistic], period: hours > 24 ? 3600 : hours > 3 ? 900 : 300, 'start-time': new Date(now - hours * 3600_000).toISOString(), 'end-time': new Date(now).toISOString() });
}
const RANGES = [1, 3, 12, 24, 168];
const range = (q: URLSearchParams | undefined, standard: number) => {
  const h = Number(q?.get('hours'));
  return RANGES.includes(h) ? h : standard;
};

/** /lambda/functions[/<name>], /lambda/create. */
export function lambdaPage(d: PageData, view: string, id: string, q: URLSearchParams, c: Caller): void {
  d.extra.runtimes = PY_RUNTIMES;
  if (view === 'create') {
    d.call('roles', 'iam', 'list-roles');
    return;
  }
  if (!id) {
    d.call('functions', 'lambda', 'list-functions');
    return;
  }
  const [name] = id.split('/');
  d.call('function', 'lambda', 'get-function', { 'function-name': name });
  if (!d.ok('function')) return;
  // GetFunction also returns the link the console downloads the code from.
  d.extra.files = { ...findFn(c.aws, c.region, name)!.files };
  d.call('policy', 'lambda', 'get-policy', { 'function-name': name });
  // Triggers: the rules and topics the resource policy lets in, looked up by name.
  const doc = JSON.parse(String(d.ok('policy')?.Policy ?? '{"Statement":[]}')) as { Statement: { Condition?: { ArnLike?: Record<string, string> } }[] };
  for (const s of doc.Statement) {
    const source = s.Condition?.ArnLike?.['AWS:SourceArn'] ?? '';
    const rule = new RegExp(`^arn:aws:events:${c.region}:\\d{12}:rule/([\\w.-]+)$`).exec(source)?.[1];
    if (rule) {
      d.call(`rule:${rule}`, 'events', 'describe-rule', { name: rule });
      d.call(`targets:${rule}`, 'events', 'list-targets-by-rule', { rule });
    }
  }
  const role = String((d.ok('function')!.Configuration as { Role: string }).Role).split('/').pop()!;
  d.call('attached', 'iam', 'list-attached-role-policies', { 'role-name': role });
  d.call('inline', 'iam', 'list-role-policies', { 'role-name': role });
  d.call('roles', 'iam', 'list-roles');
  d.call('rules', 'events', 'list-rules');
  d.call('topics', 'sns', 'list-topics');
  d.call('subscriptions', 'sns', 'list-subscriptions');
  const hours = (d.extra.hours = range(q, 3));
  metric(d, c, 'Invocations', 'AWS/Lambda', `Name=FunctionName,Value=${name}`, 'Sum', hours);
  metric(d, c, 'Errors', 'AWS/Lambda', `Name=FunctionName,Value=${name}`, 'Sum', hours);
  metric(d, c, 'Duration', 'AWS/Lambda', `Name=FunctionName,Value=${name}`, 'Average', hours);
}

/** /events/rules[/<name>[/edit]], /events/create. */
export function eventsPage(d: PageData, view: string, id: string, c: Caller): void {
  const targets = () => {
    d.call('functions', 'lambda', 'list-functions');
    d.call('topics', 'sns', 'list-topics');
  };
  if (view === 'create') return targets();
  if (!id) {
    d.call('rules', 'events', 'list-rules');
    return;
  }
  const [name] = id.split('/');
  d.call('rule', 'events', 'describe-rule', { name });
  if (!d.ok('rule')) return;
  d.call('targets', 'events', 'list-targets-by-rule', { rule: name });
  targets();
  const rule = c.aws.events?.rules.find((r) => r.region === c.region && r.name === name);
  d.extra.next = rule?.schedule ? nextAfterNow(rule.schedule, rule.created, c.state.clock) : [];
  const hours = (d.extra.hours = 24);
  for (const m of ['TriggeredRules', 'Invocations', 'FailedInvocations']) metric(d, c, m, 'AWS/Events', `Name=RuleName,Value=${name}`, 'Sum', hours);
}

/** A rate keeps counting from when the rule was saved; a cron follows the clock. */
function nextAfterNow(schedule: string, created: number, now: number): number[] {
  if (!schedule.startsWith('rate')) return nextRuns(schedule, now);
  const [first, second] = nextRuns(schedule, created, 2);
  const step = second - first;
  const at = Math.max(first, first + Math.ceil((now - first + 1) / step) * step);
  return Array.from({ length: 10 }, (_, i) => at + i * step);
}

/** /sns/topics[/<name>], /sns/create-topic, /sns/publish/<name>, /sns/subscriptions, /sns/create-subscription. */
export function snsPage(d: PageData, view: string, id: string, c: Caller): void {
  if (view === 'create-topic') return;
  if (id) {
    const arn = `arn:aws:sns:${c.region}:${c.aws.account}:${id}`;
    d.call('topic', 'sns', 'get-topic-attributes', { 'topic-arn': arn });
    if (view === 'topics' && d.ok('topic')) d.call('subscriptions', 'sns', 'list-subscriptions-by-topic', { 'topic-arn': arn });
    return;
  }
  d.call('topics', 'sns', 'list-topics');
  if (view !== 'topics') d.call('subscriptions', 'sns', 'list-subscriptions');
  if (view === 'create-subscription') d.call('functions', 'lambda', 'list-functions');
}

/** /cloudwatch/log-groups[/<name>[?stream=<name>|*&filter=...&range=<minutes>]]. */
export function logsPage(d: PageData, id: string, q: URLSearchParams, c: Caller): void {
  d.call('groups', 'logs', 'describe-log-groups', id ? { 'log-group-name-prefix': id } : {});
  if (!id || !rows<{ logGroupName: string }>(d, 'groups', 'logGroups').some((g) => g.logGroupName === id)) return;
  const stream = q.get('stream');
  if (!stream) {
    d.call('streams', 'logs', 'describe-log-streams', { 'log-group-name': id, 'order-by': 'LastEventTime', descending: true });
    return;
  }
  const minutes = Number(q.get('range')) || 0;
  d.call('events', 'logs', 'filter-log-events', {
    'log-group-name': id,
    ...(stream === '*' ? {} : { 'log-stream-names': [stream] }),
    ...(q.get('filter') ? { 'filter-pattern': q.get('filter')! } : {}),
    ...(minutes ? { 'start-time': c.state.clock - minutes * 60_000 } : {}),
  });
}

