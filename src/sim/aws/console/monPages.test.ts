import { describe, expect, it } from 'vitest';
import { apiCall, browse } from '../../browser';
import '../../packs/cloud';
import { nextRuns } from '../schedule';
import { cloud, q } from '../testkit';
import type { ConsolePage } from './pages';
import { LAB_PASSWORD } from './session';

const ORIGIN = 'https://console.aws.amazon.com';
type T = ReturnType<typeof cloud>;
type Data = Record<string, { result: Record<string, unknown> } | { error: { code: string; message: string } }>;
const FN = 'arn:aws:lambda:us-east-1:123456789012:function:report';
const TRUST = JSON.stringify({ Version: '2012-10-17', Statement: [{ Effect: 'Allow', Principal: { Service: 'lambda.amazonaws.com' }, Action: 'sts:AssumeRole' }] });
const CODE = 'def lambda_handler(event, context):\n    print("got", event["n"])\n    return {"half": event["n"] / 2}\n';

function signin(t: T, user = 'student') {
  expect(apiCall(t.state, `${ORIGIN}/signin`, 'POST', '/api/signin', { account: '123456789012', username: user, password: LAB_PASSWORD }).ok).toBe(true);
  return t;
}
const send = (t: T, service: string, op: string, params: Record<string, unknown> = {}, files?: Record<string, string>) => apiCall(t.state, `${ORIGIN}/console/home`, 'POST', '/api/call', { service, op, params, ...(files ? { files } : {}) });
function call<R = Record<string, unknown>>(t: T, service: string, op: string, params: Record<string, unknown> = {}, files?: Record<string, string>): R {
  const r = send(t, service, op, params, files);
  if (!r.ok) throw new Error(`${op}: ${r.error}`);
  return r.data as R;
}
function page(t: T, path: string) {
  const r = browse(t.state, ORIGIN + path);
  if (r.kind !== 'page') throw new Error(`not a page: ${path}`);
  return r.page as ConsolePage & { data: Data };
}
const got = <R = Record<string, unknown>>(t: T, path: string, key: string): R => {
  const c = page(t, path).data[key];
  if (!c || 'error' in c) throw new Error(`${path} ${key}: ${c ? c.error.message : 'not fetched'}`);
  return c.result as R;
};
const failed = (r: ReturnType<typeof send>) => (r.ok ? undefined : r.error);

/** The lab account with a function `report` made the console's way. */
function lab(files: Record<string, string> = { 'lambda_function.py': CODE }) {
  const t = signin(cloud());
  const role = call<{ Role: { Arn: string } }>(t, 'iam', 'create-role', { 'role-name': 'report-role', 'assume-role-policy-document': TRUST }).Role.Arn;
  call(t, 'iam', 'attach-role-policy', { 'role-name': 'report-role', 'policy-arn': 'arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole' });
  call(t, 'lambda', 'create-function', { 'function-name': 'report', runtime: 'python3.12', role, handler: 'lambda_function.lambda_handler' }, files);
  t.run('sleep 5');
  return t;
}
const allow = (t: T, principal: string, source: string) => call(t, 'lambda', 'add-permission', { 'function-name': 'report', 'statement-id': 's1', action: 'lambda:InvokeFunction', principal, 'source-arn': source });

describe('AWS Console: Lambda', () => {
  it('creates from source files, shows the code, tests with an event and deploys a change', () => {
    const t = lab();
    expect(page(t, '/lambda/functions/report').files).toEqual({ 'lambda_function.py': CODE });
    const run = (n: unknown) => call<{ Payload: string; LogResult: string; FunctionError?: string }>(t, 'lambda', 'invoke', { 'function-name': 'report', 'log-type': 'Tail', payload: JSON.stringify({ n }) });
    const ok = run(5);
    expect(ok.Payload).toBe('{"half": 2.5}');
    expect(ok.FunctionError).toBeUndefined();
    expect(atob(ok.LogResult)).toMatch(/^START[\s\S]*got 5\nEND|INIT_START[\s\S]*got 5\nEND/);
    const bad = run('x');
    expect(bad.FunctionError).toBe('Unhandled');
    expect(JSON.parse(bad.Payload).errorType).toBe('TypeError');
    expect(failed(send(t, 'lambda', 'invoke', { 'function-name': 'report', payload: '{nope' }))).toContain('Could not parse request body into json');

    call(t, 'lambda', 'update-function-code', { 'function-name': 'report' }, { 'lambda_function.py': CODE.replace('/ 2', '* 10') });
    t.run('sleep 3');
    expect(run(5).Payload).toBe('{"half": 50}');
    // Nothing was written to the learner's home: the API returns the payload.
    expect(q(t, 'ls ~')).not.toMatch(/-|out/);
    const sums = got<{ Datapoints: { Sum: number }[] }>(t, '/lambda/functions/report?hours=1', 'metric:Errors').Datapoints;
    expect(sums.reduce((n, d) => n + d.Sum, 0)).toBe(1);
  });

  it('lists a rule as a trigger only when the resource policy names it, and says when it is missing', () => {
    const t = lab();
    const arn = call<{ RuleArn: string }>(t, 'events', 'put-rule', { name: 'nightly', 'schedule-expression': 'rate(1 hour)' }).RuleArn;
    call(t, 'events', 'put-targets', { rule: 'nightly', targets: [JSON.stringify({ Id: '1', Arn: FN, Input: '{"n": 8}' })] });
    expect(page(t, '/lambda/functions/report').data['rule:nightly']).toBeUndefined();
    t.run('sleep 3600');
    const total = (key: string) => got<{ Datapoints: { Sum: number }[] }>(t, '/events/rules/nightly', `metric:${key}`).Datapoints.reduce((n, d) => n + d.Sum, 0);
    expect([total('TriggeredRules'), total('FailedInvocations'), total('Invocations')]).toEqual([1, 1, 0]);
    allow(t, 'events.amazonaws.com', arn);
    expect(got<{ Name: string }>(t, '/lambda/functions/report', 'rule:nightly').Name).toBe('nightly');
    t.run('sleep 3600');
    expect(total('Invocations')).toBe(1);
    expect(t.state.aws!.lambda!.functions[0].invocations.at(-1)).toMatchObject({ source: 'events', result: '{"half": 4.0}' });
    // Deleting the rule leaves the permission behind.
    call(t, 'events', 'remove-targets', { rule: 'nightly', ids: ['1'] });
    call(t, 'events', 'delete-rule', { name: 'nightly' });
    expect(page(t, '/lambda/functions/report').data['rule:nightly']).toMatchObject({ error: { code: 'ResourceNotFoundException' } });
  });

  it('answers like the CLI for a user without permissions', () => {
    const t = lab();
    t.state.aws!.users.reader = { ...t.state.aws!.users.student, name: 'reader', arn: 'arn:aws:iam::123456789012:user/reader', allow: [], login: { password: LAB_PASSWORD, reset: false, created: 0 } } as never;
    signin(t, 'reader');
    const p = page(t, '/lambda/functions/report');
    expect((p.data.function as { error: { message: string } }).error.message).toContain('not authorized to perform: lambda:GetFunction');
    expect(p.files).toBeUndefined();
    expect(page(t, '/cloudwatch/log-groups').data.groups).toHaveProperty('error');
  });
});

describe('AWS Console: EventBridge', () => {
  it('previews the next runs of cron and rate schedules', () => {
    const from = Date.UTC(2026, 11, 4, 18, 30, 20); // a Friday
    const days = (expr: string, n = 3) => nextRuns(expr, from, n).map((t) => new Date(t).toISOString().slice(0, 16));
    expect(days('cron(0 19 ? * MON-FRI *)')).toEqual(['2026-12-04T19:00', '2026-12-07T19:00', '2026-12-08T19:00']);
    expect(days('rate(12 hours)', 2)).toEqual(['2026-12-05T06:30', '2026-12-05T18:30']);
    expect(days('cron(0 0 31 12 ? 2026)')).toEqual(['2026-12-31T00:00']);
    expect(days('cron(0 7 * * * *)')).toEqual([]);
    expect(days('rate(1 hours)')).toEqual([]);
  });

  it('keeps counting a rate from when the rule was saved', () => {
    const t = lab();
    const saved = t.state.clock;
    call(t, 'events', 'put-rule', { name: 'r', 'schedule-expression': 'rate(1 hour)' });
    t.run('sleep 5400');
    const start = Math.floor(saved / 60_000) * 60_000;
    expect((page(t, '/events/rules/r').next as number[]).slice(0, 2)).toEqual([start + 2 * 3600_000, start + 3 * 3600_000]);
  });
});

describe('AWS Console: SNS', () => {
  it('confirms by the link of the email, opened in the browser, and delivers what is published after that', () => {
    const t = lab();
    const arn = call<{ TopicArn: string }>(t, 'sns', 'create-topic', { name: 'news', attributes: JSON.stringify({ DisplayName: 'Shop, news' }) }).TopicArn;
    call(t, 'sns', 'subscribe', { 'topic-arn': arn, protocol: 'email', 'notification-endpoint': 'a@example.com' });
    const attrs = () => got<{ Attributes: Record<string, string> }>(t, '/sns/topics/news', 'topic').Attributes;
    expect(attrs()).toMatchObject({ DisplayName: 'Shop, news', SubscriptionsPending: '1' });
    call(t, 'sns', 'publish', { 'topic-arn': arn, message: 'too early' });
    const link = q(t, 'grep confirmation.html /var/mail/student').trim();
    expect(browse(t.state, link.replace(/Token=../, 'Token=zz'))).toMatchObject({ kind: 'html', status: 400 });
    const r = browse(t.state, link);
    expect(r).toMatchObject({ kind: 'html', status: 200 });
    expect((r as { html: string }).html).toContain('Subscription confirmed!');
    expect(attrs().SubscriptionsConfirmed).toBe('1');
    call(t, 'sns', 'publish', { 'topic-arn': arn, message: 'on time', subject: 'Hi' });
    expect(q(t, 'grep -c "too early" /var/mail/student || true')).toBe('0');
    const bye = /https:\/\/sns\S+unsubscribe\.html\S+/.exec(q(t, 'cat /var/mail/student'))![0];
    expect(q(t, `curl -s '${bye}'`)).toContain('Subscription removed!');
    expect(got<{ Subscriptions: unknown[] }>(t, '/sns/subscriptions', 'subscriptions').Subscriptions).toEqual([]);
  });
});

describe('AWS Console: CloudWatch Logs', () => {
  it('opens a group with slashes in its name, filters its events and sets the retention', () => {
    const t = lab();
    for (const n of [2, '"x"', 4]) call(t, 'lambda', 'invoke', { 'function-name': 'report', payload: `{"n": ${n}}` });
    const base = `/cloudwatch/log-groups/${encodeURIComponent('/aws/lambda/report')}`;
    const stream = got<{ logStreams: { logStreamName: string }[] }>(t, base, 'streams').logStreams[0].logStreamName;
    const events = (query: string) => got<{ events: { message: string }[] }>(t, `${base}?${query}`, 'events').events.map((e) => e.message);
    expect(events(`stream=${encodeURIComponent(stream)}`)[0]).toContain('INIT_START');
    expect(events('stream=*&filter=ERROR')).toHaveLength(1);
    expect(events('stream=*&filter=ERROR')[0]).toContain('TypeError');
    t.run('sleep 7200');
    expect(events('stream=*&range=60')).toEqual([]);
    expect(events('stream=*&range=720').length).toBeGreaterThan(5);
    call(t, 'logs', 'put-retention-policy', { 'log-group-name': '/aws/lambda/report', 'retention-in-days': '30' });
    expect(got<{ logGroups: { retentionInDays: number }[] }>(t, '/cloudwatch/log-groups', 'groups').logGroups[0].retentionInDays).toBe(30);
    expect(page(t, '/cloudwatch/log-groups/nope').data.streams).toBeUndefined();
    expect(page(t, '/cloudwatch/alarms').data.alarms).toBeDefined();
  });
});
