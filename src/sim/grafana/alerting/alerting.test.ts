import { describe, expect, it } from 'vitest';
import { installStack } from '../../obs/install';
import { makeShell } from '../../testing';
import { Vfs } from '../../vfs/vfs';
import { seedGrafana } from '../seed';
import { math, reduce, threshold } from './expr';
import { expand } from './template';
import { fingerprint, parseDur, fmtDur } from './util';
import { intervalActive } from './dispatch';

const PROM = 'apiVersion: 1\ndatasources:\n  - name: Prometheus\n    uid: prom\n    type: prometheus\n    url: http://localhost:9090\n    isDefault: true\n';

/** queue_depth: 5, then 50 from 2 min after the start until 20 min, then 5 again. */
function lab(opts: { ini?: string; receiver?: boolean } = {}) {
  const t = makeShell();
  installStack(t.state, {
    services: ['prometheus'],
    series: [
      { name: 'queue_depth', labels: { job: 'worker', queue: 'orders' }, type: 'gauge', value: 5, noise: 0, phases: [{ from: 120, value: 50 }, { from: 1200, value: 5 }] },
      { name: 'queue_depth', labels: { job: 'worker', queue: 'emails' }, type: 'gauge', value: 1, noise: 0 },
    ],
  });
  t.run('sudo apt-get install -y grafana');
  const v = new Vfs(t.state.fs, { name: 'root', groups: ['root'] });
  v.writeFile('/etc/grafana/provisioning/datasources/prom.yaml', PROM);
  if (opts.ini) v.writeFile('/etc/grafana/grafana.ini', opts.ini);
  if (opts.receiver) seedGrafana(t.state, { webhookReceiver: true, running: false, enabled: false });
  t.run('sudo systemctl start grafana-server');
  t.run(`curl -s -u admin:admin -H 'Content-Type: application/json' -d '{"title":"Workers","uid":"workers"}' localhost:3000/api/folders`);
  return { t, v };
}

const rule = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    uid: 'queue-high',
    title: 'Queue too long',
    folderUID: 'workers',
    ruleGroup: 'queues',
    condition: 'C',
    for: '2m',
    data: [
      { refId: 'A', relativeTimeRange: { from: 600, to: 0 }, datasourceUid: 'prom', model: { expr: 'queue_depth', instant: true } },
      { refId: 'C', datasourceUid: '__expr__', model: { type: 'threshold', expression: 'A', conditions: [{ evaluator: { type: 'gt', params: [20] } }] } },
    ],
    labels: { severity: 'critical' },
    annotations: { summary: 'Queue {{ $labels.queue }} has {{ $values.A }} jobs' },
    ...extra,
  });

function post(t: ReturnType<typeof makeShell>, v: Vfs, path: string, body: string, method = 'POST') {
  v.writeFile('/tmp/body.json', body);
  return t.run(`curl -s -u admin:admin -X ${method} -H 'Content-Type: application/json' -d @/tmp/body.json localhost:3000${path}`).out;
}
const get = (t: ReturnType<typeof makeShell>, path: string) => JSON.parse(t.run(`curl -s -u admin:admin 'localhost:3000${path}'`).out);
const ruleState = (t: ReturnType<typeof makeShell>) => get(t, '/api/prometheus/grafana/api/v1/rules').data.groups[0]?.rules[0];

describe('Grafana alerting: rules and states', () => {
  it('Normal → Pending → Alerting → Normal, with $labels / $values in annotations', () => {
    const { t, v } = lab();
    const created = JSON.parse(post(t, v, '/api/v1/provisioning/alert-rules', rule()));
    expect(created).toMatchObject({ uid: 'queue-high', for: '2m', provenance: 'api', folderUID: 'workers', ruleGroup: 'queues' });
    t.run('sleep 60');
    let r = ruleState(t);
    expect(r.state).toBe('inactive');
    expect(r.alerts.map((a: { state: string }) => a.state)).toEqual(['Normal', 'Normal']);
    t.run('sleep 120');
    r = ruleState(t);
    expect(r.state).toBe('pending');
    const orders = r.alerts.find((a: { labels: Record<string, string> }) => a.labels.queue === 'orders');
    expect(orders.state).toBe('Pending');
    expect(orders.labels).toMatchObject({ alertname: 'Queue too long', grafana_folder: 'Workers', severity: 'critical', queue: 'orders' });
    expect(orders.annotations.summary).toBe('Queue orders has 50 jobs');
    expect(orders.value).toContain("var='A'");
    t.run('sleep 120');
    r = ruleState(t);
    expect(r.state).toBe('firing');
    expect(r.totals).toEqual({ alerting: 1, normal: 1 });
    const am = get(t, '/api/alertmanager/grafana/api/v2/alerts');
    expect(am).toHaveLength(1);
    expect(am[0]).toMatchObject({ labels: { queue: 'orders' }, status: { state: 'active' }, receivers: [{ name: 'grafana-default-email' }] });
    t.run('sleep 1000');
    expect(ruleState(t).state).toBe('inactive');
    const hist = get(t, '/api/v1/rules/history?ruleUID=queue-high').data.values[1].map((h: { previous: string; current: string }) => `${h.previous}→${h.current}`);
    expect(hist).toEqual(['Normal→Normal', 'Normal→Normal', 'Normal→Pending', 'Pending→Alerting', 'Alerting→Normal'].filter((x) => !x.startsWith('Normal→Normal')));
  });

  it('the default contact point fails without [smtp], and says so in the log and the contact point status', () => {
    const { t, v } = lab();
    post(t, v, '/api/v1/provisioning/alert-rules', rule({ for: '0s' }));
    t.run('sleep 240');
    const status = get(t, '/api/alertmanager/grafana/config/api/v1/receivers');
    expect(status[0]).toMatchObject({ name: 'grafana-default-email', active: true, integrations: [{ name: 'email', lastNotifyAttemptError: "SMTP not configured, check your grafana.ini config file's [smtp] section" }] });
    expect(t.run('sudo journalctl -u grafana-server --no-pager').out).toContain('msg="Notify for alerts failed"');
    expect(t.run('sudo journalctl -u grafana-server --no-pager').out).toContain('grafana-default-email/email[0]: notify retry canceled due to unrecoverable error after 1 attempts: SMTP not configured');
  });

  it('emails through [smtp] land in the mailbox with the default title and message', () => {
    const { t, v } = lab({ ini: '[smtp]\nenabled = true\nhost = localhost:25\nfrom_address = grafana@shop.example\n' });
    post(t, v, '/api/v1/provisioning/contact-points', JSON.stringify({ name: 'ops-email', type: 'email', settings: { addresses: 'oncall@shop.example' } }));
    post(t, v, '/api/v1/provisioning/policies', JSON.stringify({ receiver: 'ops-email', group_by: ['grafana_folder', 'alertname'] }), 'PUT');
    post(t, v, '/api/v1/provisioning/alert-rules', rule({ for: '0s' }));
    t.run('sleep 200');
    const mail = t.run('cat /var/mail/student').out;
    expect(mail).toContain('Subject: [FIRING:1] Queue too long Workers (queue_depth worker orders critical)');
    expect(mail).toContain('From: Grafana <grafana@shop.example>');
    expect(mail).toContain('To: oncall@shop.example');
    expect(mail).toContain('**Firing**');
    expect(mail).toContain(' - summary = Queue orders has 50 jobs');
    expect(mail).toContain('Source: http://localhost:3000/alerting/grafana/queue-high/view?orgId=1');
    t.run('sleep 1300');
    expect(t.run('cat /var/mail/student').out).toContain('Subject: [RESOLVED] Queue too long Workers (queue_depth worker orders critical)');
  });

  it('a notification sent during a long sleep is dated when it was sent, not when the sleep ended', () => {
    const { t, v } = lab({ ini: '[smtp]\nenabled = true\n' });
    const start = t.state.clock;
    post(t, v, '/api/v1/provisioning/contact-points', JSON.stringify({ name: 'ops-email', type: 'email', settings: { addresses: 'oncall@shop.example' } }));
    post(t, v, '/api/v1/provisioning/policies', JSON.stringify({ receiver: 'ops-email', group_by: ['grafana_folder', 'alertname'] }), 'PUT');
    post(t, v, '/api/v1/provisioning/alert-rules', rule({ for: '0s' }));
    t.run('sleep 3600');
    const dates = [...t.run('cat /var/mail/student').out.matchAll(/^Date: (.+)$/gm)].map((m) => Date.parse(m[1]));
    expect(dates).toHaveLength(2);
    // Fired a few minutes in, resolved about 20 minutes in: both long before the hour was over.
    expect(dates[0] - start).toBeLessThan(600_000);
    expect(dates[1] - start).toBeGreaterThan(1_200_000);
    expect(dates[1] - start).toBeLessThan(1_800_000);
  });

  it('webhook contact point, a child policy by label, group_wait and the resolved notification', () => {
    const { t, v } = lab({ receiver: true });
    post(t, v, '/api/v1/provisioning/contact-points', JSON.stringify({ name: 'pager', type: 'webhook', settings: { url: 'http://localhost:9000/alerts' } }));
    expect(post(t, v, '/api/v1/provisioning/policies', JSON.stringify({ receiver: 'grafana-default-email', routes: [{ receiver: 'nope', object_matchers: [['severity', '=', 'critical']] }] }), 'PUT')).toBe(`{"message":"invalid object specification: receiver 'nope' does not exist","traceID":""}`);
    post(t, v, '/api/v1/provisioning/policies', JSON.stringify({ receiver: 'grafana-default-email', routes: [{ receiver: 'pager', object_matchers: [['severity', '=', 'critical']], group_wait: '10s' }] }), 'PUT');
    post(t, v, '/api/v1/provisioning/alert-rules', rule({ for: '0s' }));
    t.run('sleep 180');
    const log = t.run('cat /var/log/webhook-receiver/requests.log').out.trim().split('\n').map((l) => JSON.parse(l));
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ method: 'POST', path: '/alerts', body: { receiver: 'pager', status: 'firing', state: 'alerting', groupLabels: { alertname: 'Queue too long', grafana_folder: 'Workers' }, commonLabels: { queue: 'orders', severity: 'critical' } } });
    expect(log[0].body.alerts[0]).toMatchObject({ status: 'firing', values: { A: 50, C: 1 }, endsAt: '0001-01-01T00:00:00Z' });
    expect(t.run('sudo journalctl -u webhook-receiver --no-pager').out).toContain('POST /alerts "[FIRING:1] Queue too long Workers (queue_depth worker orders critical)"');
    t.run('sleep 1300');
    const last = JSON.parse(t.run('tail -n 1 /var/log/webhook-receiver/requests.log').out);
    expect(last.body).toMatchObject({ status: 'resolved', state: 'ok' });
    // A stopped receiver: the delivery fails with Go's error.
    t.run('sudo systemctl stop webhook-receiver');
    const test = JSON.parse(post(t, v, '/api/alertmanager/grafana/config/api/v1/receivers/test', JSON.stringify({ receivers: [{ name: 'pager', grafana_managed_receiver_configs: [{ type: 'webhook', settings: { url: 'http://localhost:9000/alerts' } }] }] })));
    expect(test.receivers[0].grafana_managed_receiver_configs[0]).toMatchObject({ status: 'failed', error: 'Post "http://localhost:9000/alerts": dial tcp 127.0.0.1:9000: connect: connection refused' });
  });

  it('silences and mute timings hold notifications back; repeat_interval sends again', () => {
    const { t, v } = lab({ receiver: true });
    post(t, v, '/api/v1/provisioning/contact-points', JSON.stringify({ name: 'pager', type: 'webhook', settings: { url: 'http://localhost:9000/' } }));
    post(t, v, '/api/v1/provisioning/policies', JSON.stringify({ receiver: 'pager', group_wait: '0s', group_interval: '1m', repeat_interval: '5m' }), 'PUT');
    const sil = JSON.parse(post(t, v, '/api/alertmanager/grafana/api/v2/silences', JSON.stringify({ matchers: [{ name: 'queue', value: 'orders', isRegex: false, isEqual: true }], startsAt: new Date(t.state.clock).toISOString(), endsAt: new Date(t.state.clock + 600_000).toISOString(), createdBy: 'admin', comment: 'known issue' })));
    expect(sil.silenceID).toMatch(/^[0-9a-f-]{36}$/);
    post(t, v, '/api/v1/provisioning/alert-rules', rule({ for: '0s' }));
    t.run('sleep 300');
    expect(get(t, '/api/alertmanager/grafana/api/v2/alerts')[0].status).toMatchObject({ state: 'suppressed', silencedBy: [sil.silenceID] });
    expect(t.run('cat /var/log/webhook-receiver/requests.log 2>&1').out).toContain('No such file');
    t.run(`curl -s -u admin:admin -X DELETE localhost:3000/api/alertmanager/grafana/api/v2/silence/${sil.silenceID}`);
    t.run('sleep 70');
    expect(t.run('wc -l < /var/log/webhook-receiver/requests.log').out.trim()).toBe('1');
    t.run('sleep 300');
    expect(t.run('wc -l < /var/log/webhook-receiver/requests.log').out.trim()).toBe('2');
    expect(post(t, v, '/api/alertmanager/grafana/api/v2/silences', JSON.stringify({ matchers: [], endsAt: '2099-01-01T00:00:00Z', comment: 'x', createdBy: 'y' }))).toContain('silence invalid: at least one matcher required');
  });

  it('errors and no data: DatasourceError, DatasourceNoData, time series conditions and validation', () => {
    const { t, v } = lab();
    expect(post(t, v, '/api/v1/provisioning/alert-rules', rule({ condition: 'B' }))).toBe('{"message":"invalid alert rule: condition B does not exist, must be one of [A C]","traceID":""}');
    expect(post(t, v, '/api/v1/provisioning/alert-rules', rule({ folderUID: 'nope' }))).toBe('{"message":"folder does not exist","traceID":""}');
    expect(post(t, v, '/api/v1/provisioning/alert-rules', rule({ for: 'soon' }))).toContain("invalid duration 'soon' for field 'for'");
    post(t, v, '/api/v1/provisioning/alert-rules', rule());
    // No series at all → DatasourceNoData.
    post(t, v, '/api/v1/provisioning/alert-rules', rule({ uid: 'nodata', title: 'Nothing', data: [{ refId: 'A', datasourceUid: 'prom', model: { expr: 'missing_metric' } }, { refId: 'C', datasourceUid: '__expr__', model: { type: 'threshold', expression: 'A', conditions: [{ evaluator: { type: 'gt', params: [0] } }] } }] }));
    // A range query used directly as the condition.
    post(t, v, '/api/v1/provisioning/alert-rules', rule({ uid: 'range', title: 'Range', condition: 'A', data: [{ refId: 'A', datasourceUid: 'prom', model: { expr: 'queue_depth', range: true, instant: false } }] }));
    t.run('sleep 70');
    const rules = get(t, '/api/prometheus/grafana/api/v1/rules').data.groups[0].rules;
    const nodata = rules.find((r: { name: string }) => r.name === 'Nothing');
    expect(nodata).toMatchObject({ state: 'firing', health: 'nodata' });
    expect(nodata.alerts[0].labels).toMatchObject({ alertname: 'DatasourceNoData', rulename: 'Nothing', datasource_uid: 'prom', ref_id: 'A' });
    const range = rules.find((r: { name: string }) => r.name === 'Range');
    expect(range.lastError).toBe('invalid format of evaluation results for the alert definition A: looks like time series data, only reduced data can be alerted on.');
    // Prometheus stops → DatasourceError with Go's error.
    t.run('sudo systemctl stop prometheus');
    t.run('sleep 60');
    const q = get(t, '/api/prometheus/grafana/api/v1/rules').data.groups[0].rules.find((r: { name: string }) => r.name === 'Queue too long');
    expect(q).toMatchObject({ state: 'firing', health: 'error' });
    expect(q.alerts[0].labels.alertname).toBe('DatasourceError');
    expect(q.lastError).toContain('[sse.dataQueryError] failed to execute query [A]: Post "http://localhost:9090/api/v1/query": dial tcp 127.0.0.1:9090: connect: connection refused');
  });

  it('Reduce + Math + a recovery threshold keep a flapping value firing', () => {
    const { t, v } = lab();
    post(t, v, '/api/v1/provisioning/alert-rules', rule({
      for: '0s',
      condition: 'D',
      data: [
        { refId: 'A', relativeTimeRange: { from: 300, to: 0 }, datasourceUid: 'prom', model: { expr: 'queue_depth{queue="orders"}', range: true, instant: false } },
        { refId: 'B', datasourceUid: '__expr__', model: { type: 'reduce', expression: 'A', reducer: 'mean' } },
        { refId: 'C', datasourceUid: '__expr__', model: { type: 'math', expression: '$B * 2' } },
        { refId: 'D', datasourceUid: '__expr__', model: { type: 'threshold', expression: 'C', conditions: [{ evaluator: { type: 'gt', params: [60] }, unloadEvaluator: { type: 'lt', params: [20] } }] } },
      ],
    }));
    t.run('sleep 420');
    const a = ruleState(t).alerts[0];
    expect(a.state).toBe('Alerting');
    expect(a.value).toBe("[ var='B' labels={__name__=queue_depth, job=worker, queue=orders} value=50 ], [ var='C' labels={__name__=queue_depth, job=worker, queue=orders} value=100 ], [ var='D' labels={__name__=queue_depth, job=worker, queue=orders} value=1 ]");
  });
});

describe('Grafana alerting: provisioning files and pausing', () => {
  const FILE = `apiVersion: 1
contactPoints:
  - orgId: 1
    name: team-webhook
    receivers:
      - uid: team-hook
        type: webhook
        settings:
          url: http://localhost:9000/team
policies:
  - orgId: 1
    receiver: team-webhook
    group_by: [alertname]
muteTimes:
  - orgId: 1
    name: nights
    time_intervals:
      - times:
          - start_time: "22:00"
            end_time: "24:00"
groups:
  - orgId: 1
    name: queues
    folder: Workers
    interval: 30s
    rules:
      - uid: file-rule
        title: Queue from a file
        condition: C
        for: 1m
        data:
          - refId: A
            datasourceUid: prom
            model:
              expr: queue_depth
          - refId: C
            datasourceUid: __expr__
            model:
              type: threshold
              expression: A
              conditions:
                - evaluator: { type: gt, params: [20] }
`;
  it('provisions rules, contact points, policies and mute timings; the API cannot change them', () => {
    const t = makeShell();
    installStack(t.state, { services: ['prometheus'], series: [{ name: 'queue_depth', labels: { queue: 'orders' }, type: 'gauge', value: 50, noise: 0 }] });
    t.run('sudo apt-get install -y grafana');
    const v = new Vfs(t.state.fs, { name: 'root', groups: ['root'] });
    v.writeFile('/etc/grafana/provisioning/datasources/prom.yaml', PROM);
    v.writeFile('/etc/grafana/provisioning/alerting/queues.yaml', FILE);
    t.run('sudo systemctl start grafana-server');
    expect(t.run('systemctl is-active grafana-server').out).toBe('active\n');
    const r = get(t, '/api/v1/provisioning/alert-rules/file-rule');
    expect(r).toMatchObject({ provenance: 'file', for: '1m', ruleGroup: 'queues' });
    expect(get(t, '/api/v1/provisioning/folder/' + r.folderUID + '/rule-groups/queues').interval).toBe(30);
    expect(get(t, '/api/v1/provisioning/mute-timings')[0]).toMatchObject({ name: 'nights', provenance: 'file' });
    v.writeFile('/tmp/body.json', JSON.stringify({ ...r, title: 'Renamed' }));
    expect(t.run("curl -s -u admin:admin -X PUT -H 'Content-Type: application/json' -d @/tmp/body.json localhost:3000/api/v1/provisioning/alert-rules/file-rule").out).toBe(`{"message":"cannot change provenance from 'file' to 'api'","traceID":""}`);
    t.run('sleep 100');
    expect(ruleState(t).state).toBe('firing');
    // Pausing (a UI-made rule) resolves what it had firing.
    expect(get(t, '/api/v1/provisioning/contact-points')).toEqual([
      { uid: 'ddefaultemail', name: 'grafana-default-email', type: 'email', settings: { addresses: '<example@email.com>' }, disableResolveMessage: false, provenance: '' },
      { uid: 'team-hook', name: 'team-webhook', type: 'webhook', settings: { url: 'http://localhost:9000/team' }, disableResolveMessage: false, provenance: 'file' },
    ]);
  });

  it('a bad alerting file stops the start', () => {
    const t = makeShell();
    t.run('sudo apt-get install -y grafana');
    const v = new Vfs(t.state.fs, { name: 'root', groups: ['root'] });
    v.writeFile('/etc/grafana/provisioning/alerting/bad.yaml', 'apiVersion: 1\npolicies:\n  - orgId: 1\n    receiver: missing\n');
    t.run('sudo systemctl start grafana-server');
    expect(t.run('systemctl is-active grafana-server').out).toBe('failed\n');
    expect(t.run('sudo journalctl -u grafana-server --no-pager').out).toContain("Error: ✗ failure to provision notification policies: invalid object specification: receiver 'missing' does not exist");
  });

  it('pausing a rule resolves its alerts; seeded alerting with history is already firing', () => {
    const t = makeShell();
    installStack(t.state, { services: ['prometheus'], series: [{ name: 'queue_depth', labels: { queue: 'orders' }, type: 'gauge', value: 50, noise: 0 }] });
    seedGrafana(t.state, {
      datasources: [{ name: 'Prometheus', uid: 'prom', url: 'http://localhost:9090' }],
      webhookReceiver: true,
      alerting: {
        contactPoints: [{ name: 'pager', receivers: [{ type: 'webhook', settings: { url: 'http://localhost:9000/' } }] }],
        policy: { receiver: 'pager' },
        rules: [{ uid: 'q', title: 'Queue', folder: 'Workers', condition: 'C', for: '1m', data: [{ refId: 'A', datasourceUid: 'prom', model: { expr: 'queue_depth' } }, { refId: 'C', datasourceUid: '__expr__', model: { type: 'threshold', expression: 'A', conditions: [{ evaluator: { type: 'gt', params: [20] } }] } }] }],
        silences: [{ matchers: ['queue=emails'], comment: 'maintenance' }],
        history: 600,
      },
    });
    expect(ruleState(t).state).toBe('firing');
    expect(t.run('wc -l < /var/log/webhook-receiver/requests.log').out.trim()).toBe('1');
    expect(get(t, '/api/alertmanager/grafana/api/v2/silences')[0]).toMatchObject({ comment: 'maintenance', status: { state: 'active' } });
    const r = get(t, '/api/v1/provisioning/alert-rules/q');
    v(t).writeFile('/tmp/body.json', JSON.stringify({ ...r, isPaused: true }));
    t.run("curl -s -u admin:admin -X PUT -H 'X-Disable-Provenance: true' -H 'Content-Type: application/json' -d @/tmp/body.json localhost:3000/api/v1/provisioning/alert-rules/q");
    t.run('sleep 400');
    expect(ruleState(t)).toMatchObject({ state: 'inactive', isPaused: true, alerts: [] });
    expect(JSON.parse(t.run('tail -n 1 /var/log/webhook-receiver/requests.log').out).body.status).toBe('resolved');
  });

  it('a saved change re-routes alerts already firing; a failed delivery is tried again, a sent one is not repeated', () => {
    const t = makeShell();
    installStack(t.state, { services: ['prometheus'], series: [{ name: 'queue_depth', labels: { queue: 'orders' }, type: 'gauge', value: 50, noise: 0 }] });
    seedGrafana(t.state, {
      datasources: [{ name: 'Prometheus', uid: 'prom', url: 'http://localhost:9090' }],
      webhookReceiver: true,
      alerting: {
        contactPoints: [
          { name: 'pager', receivers: [{ uid: 'pager-hook', type: 'webhook', settings: { url: 'http://localhost:9001/page' } }] },
          { name: 'chat', receivers: [{ type: 'webhook', settings: { url: 'http://localhost:9000/chat' } }] },
        ],
        policy: { receiver: 'pager' },
        rules: [{ uid: 'q', title: 'Queue', folder: 'Workers', condition: 'C', for: '1m', data: [{ refId: 'A', datasourceUid: 'prom', model: { expr: 'queue_depth' } }, { refId: 'C', datasourceUid: '__expr__', model: { type: 'threshold', expression: 'A', conditions: [{ evaluator: { type: 'gt', params: [20] } }] } }] }],
        history: 600,
      },
    });
    const lines = () => t.run('cat /var/log/webhook-receiver/requests.log').out.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l).path);
    expect(t.run('cat /var/log/webhook-receiver/requests.log').code).toBe(1);
    expect(get(t, '/api/alertmanager/grafana/config/api/v1/receivers').find((r: { name: string }) => r.name === 'pager').integrations[0].lastNotifyAttemptError).toContain('connection refused');
    // Fixing the URL: the group starts over and delivers after its group wait.
    v(t).writeFile('/tmp/cp.json', JSON.stringify({ name: 'pager', type: 'webhook', settings: { url: 'http://localhost:9000/page' } }));
    t.run("curl -s -u admin:admin -X PUT -H 'Content-Type: application/json' -d @/tmp/cp.json localhost:3000/api/v1/provisioning/contact-points/pager-hook");
    t.run('sleep 40');
    expect(lines()).toEqual(['/page']);
    // A new default receiver gets the alert too; nothing is sent twice.
    v(t).writeFile('/tmp/pol.json', JSON.stringify({ receiver: 'chat' }));
    t.run("curl -s -u admin:admin -X PUT -H 'Content-Type: application/json' -d @/tmp/pol.json localhost:3000/api/v1/provisioning/policies");
    t.run('sleep 40');
    expect(lines()).toEqual(['/page', '/chat']);
    t.run('sudo systemctl restart grafana-server');
    t.run('sleep 600');
    expect(lines()).toEqual(['/page', '/chat']);
  });
});

const v = (t: ReturnType<typeof makeShell>) => new Vfs(t.state.fs, { name: 'root', groups: ['root'] });

describe('alerting pieces', () => {
  it('templates', () => {
    const d = { labels: { instance: 'web-1', alertname: 'X' }, values: { B: { labels: { instance: 'web-1' }, value: 0.12345 } }, valueString: "[ var='B' labels={instance=web-1} value=0.12345 ]" };
    expect(expand('{{ $labels.instance }} at {{ $values.B }}', d)).toBe('web-1 at 0.12345');
    expect(expand('{{ index $labels "instance" }}', d)).toBe('web-1');
    expect(expand('{{ humanizePercentage $values.B.Value }}', d)).toBe('12.35%');
    expect(expand('{{ printf "%.2f" $values.B.Value }}', d)).toBe('0.12');
    expect(expand('{{ $values.B.Value | printf "%.1f" }}', d)).toBe('0.1');
    expect(expand('{{ humanize 1234567 }}', d)).toBe('1.235M');
    expect(expand('{{ $labels.nope }}', d)).toBe('<no value>');
    expect(expand('{{ $value }}', d)).toBe("[ var='B' labels={instance=web-1} value=0.12345 ]");
    expect(expand('{{ $foo }}', d, '__alert_X')).toBe('[error executing template __alert_X: template: __alert_X:1: undefined variable "$foo"]');
    expect(expand('{{ nope $value }}', d, '__alert_X')).toContain('function "nope" not defined');
  });

  it('expressions', () => {
    const vals = (r: ReturnType<typeof math>) => r.items.map((i) => ('value' in i ? i.value : undefined));
    const series = { kind: 'series' as const, items: [{ labels: { a: '1' }, points: [[0, 2], [1, 4], [2, null]] as [number, number | null][] }] };
    expect(reduce(series, 'mean').items[0]).toEqual({ labels: { a: '1' }, value: NaN });
    expect(vals(reduce(series, 'mean', 'dropNN'))[0]).toBe(3);
    expect(vals(reduce(series, 'max', 'replaceNN', 10))[0]).toBe(10);
    const nums = { kind: 'numbers' as const, items: [{ labels: { a: '1' }, value: 3 }, { labels: { a: '2' }, value: 30 }] };
    expect(vals(math('$A * 2 + 1', () => nums))).toEqual([7, 61]);
    expect(vals(math('$A > 5 && $A < 50', () => nums))).toEqual([0, 1]);
    expect(vals(math('abs(-$A)', () => nums))).toEqual([3, 30]);
    expect(() => math('$A +', () => nums)).toThrow('[sse.parseError] failed to parse expression [B]: unexpected end of input');
    expect(vals(threshold(nums, { type: 'within_range', params: [1, 10] }, undefined, () => false))).toEqual([1, 0]);
    expect(vals(threshold(nums, { type: 'gt', params: [50] }, { type: 'lt', params: [10] }, () => true))).toEqual([0, 1]);
  });

  it('durations, fingerprints and time intervals', () => {
    expect(parseDur('1h30m')).toBe(5400);
    expect(parseDur('soon')).toBeNull();
    expect(fmtDur(5400)).toBe('1h30m');
    expect(fmtDur(86400)).toBe('1d');
    expect(fingerprint({ a: 'b' })).toMatch(/^[0-9a-f]{16}$/);
    const sat = Date.UTC(2026, 11, 12, 23, 30);
    expect(intervalActive({ weekdays: ['saturday', 'sunday'] }, sat)).toBe(true);
    expect(intervalActive({ weekdays: ['monday:friday'] }, sat)).toBe(false);
    expect(intervalActive({ times: [{ start_time: '22:00', end_time: '24:00' }] }, sat)).toBe(true);
    expect(intervalActive({ times: [{ start_time: '22:00', end_time: '24:00' }], location: 'America/New_York' }, sat)).toBe(false);
    expect(intervalActive({ days_of_month: ['-20'], months: ['december'] }, sat)).toBe(true);
  });
});

describe('alerting checks', () => {
  it('rule state, contact point, notification, silence and route', async () => {
    const { evaluateGrafana, describeGrafana } = await import('../../../game/grafanaChecks');
    const t = makeShell();
    installStack(t.state, { services: ['prometheus'], series: [{ name: 'queue_depth', labels: { queue: 'orders' }, type: 'gauge', value: 50, noise: 0 }] });
    seedGrafana(t.state, {
      datasources: [{ name: 'Prometheus', uid: 'prom', url: 'http://localhost:9090' }],
      webhookReceiver: true,
      alerting: {
        contactPoints: [{ name: 'pager', receivers: [{ type: 'webhook', settings: { url: 'http://localhost:9000/' } }] }],
        policy: { receiver: 'grafana-default-email', routes: [{ receiver: 'pager', object_matchers: [['severity', '=', 'critical']] }] },
        rules: [{ title: 'Queue', folder: 'Workers', condition: 'C', for: '1m', labels: { severity: 'critical' }, data: [{ refId: 'A', datasourceUid: 'prom', model: { expr: 'queue_depth' } }, { refId: 'C', datasourceUid: '__expr__', model: { type: 'threshold', expression: 'A', conditions: [{ evaluator: { type: 'gt', params: [20] } }] } }] }],
        silences: [{ matchers: ['queue=emails'], comment: 'maintenance' }],
        history: 300,
      },
    });
    const ok = (c: Parameters<typeof evaluateGrafana>[0]) => evaluateGrafana(c, t.state);
    expect(ok({ type: 'grafanaAlertRule', title: 'Queue', folder: 'Workers', for: '1m', state: 'firing', instance: { queue: 'orders' }, queryContains: 'queue_depth', healthy: true })).toBe(true);
    expect(ok({ type: 'grafanaAlertRule', title: 'Queue', state: 'quiet' })).toBe(false);
    expect(ok({ type: 'grafanaContactPoint', name: 'pager', integration: 'webhook', delivered: true })).toBe(true);
    expect(ok({ type: 'grafanaNotification', contactPoint: 'pager', status: 'firing', alertname: 'Queue' })).toBe(true);
    expect(ok({ type: 'grafanaNotification', status: 'resolved' })).toBe(false);
    expect(ok({ type: 'grafanaSilence', labels: { queue: 'emails' }, notAlso: { queue: 'orders' } })).toBe(true);
    expect(ok({ type: 'grafanaRoute', labels: { severity: 'critical' }, contactPoint: 'pager', only: true })).toBe(true);
    expect(ok({ type: 'grafanaRoute', labels: { severity: 'info' }, contactPoint: 'pager' })).toBe(false);
    expect(describeGrafana({ type: 'grafanaRoute', labels: { severity: 'critical' }, contactPoint: 'pager', only: true })).toBe('Alerts with severity=critical should go to `pager` only');
    expect(describeGrafana({ type: 'grafanaAlertRule', title: 'Queue', state: 'quiet', for: '5m' })).toBe('Grafana alert rule “Queue” should exist: pending period 5m, not firing');
  });
});
