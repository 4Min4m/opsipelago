import { describe, expect, it } from 'vitest';
import { makeShell } from '../../testing';
import { installReceiver, RECEIVER_LOG } from '../../grafana/alerting/receiver';
import { installStack } from '../install';
import { parseConfig, routesFor, routesTree } from './config';

const RULES = `groups:
  - name: lab
    rules:
      - alert: NodeDown
        expr: up{job="node"} == 0
        labels:
          severity: critical
        annotations:
          summary: "{{ $labels.node }} is down"
      - alert: DiskFull
        expr: disk_used_ratio > 0.9
        labels:
          severity: warning
        annotations:
          summary: "disk on {{ $labels.node }}"
      - alert: DBReplicationLag
        expr: pg_replication_lag_seconds > 30
        for: 1m
        labels:
          severity: critical
          team: db
`;

const CONFIG = `global:
  smtp_smarthost: localhost:25
  smtp_from: alertmanager@lab.local
  smtp_require_tls: false
route:
  receiver: oncall
  group_by: [alertname]
  group_wait: 10s
  group_interval: 1m
  repeat_interval: 1h
  routes:
    - matchers: ['team="db"']
      receiver: dba
receivers:
  - name: oncall
    email_configs:
      - to: oncall@lab.local
  - name: dba
    webhook_configs:
      - url: http://localhost:9000/dba
inhibit_rules:
  - source_matchers: [alertname="NodeDown"]
    target_matchers: [severity="warning"]
    equal: [node]
`;

function lab(config = CONFIG) {
  const t = makeShell();
  installStack(t.state, {
    series: [
      { name: 'up', labels: { job: 'node', node: 'db-1' }, type: 'gauge', value: 1, noise: 0, phases: [{ from: 120, value: 0 }] },
      { name: 'disk_used_ratio', labels: { node: 'db-1' }, type: 'gauge', value: 0.95, noise: 0 },
      { name: 'disk_used_ratio', labels: { node: 'web-1' }, type: 'gauge', value: 0.97, noise: 0 },
      { name: 'pg_replication_lag_seconds', labels: { node: 'db-2' }, type: 'gauge', value: 120, noise: 0 },
    ],
    rules: { '/etc/prometheus/rules/lab.yml': RULES },
  });
  installReceiver(t.state);
  t.vfs().writeFile('/tmp/am.yml', config);
  t.setup('sudo cp /tmp/am.yml /etc/alertmanager/alertmanager.yml', 'sudo systemctl restart alertmanager');
  return t;
}

describe('alertmanager.yml', () => {
  it('is validated with Alertmanager’s messages', () => {
    const bad = (s: string) => () => parseConfig(s);
    expect(bad('route:\n  receiver: x\nreceivers:\n  - name: y\n')).toThrow('undefined receiver "x" used in route');
    expect(bad('route:\n  group_by: [a]\nreceivers:\n  - name: y\n')).toThrow('root route must specify a default receiver');
    expect(bad('route:\n  receiver: y\n  matchers: [a="b"]\nreceivers:\n  - name: y\n')).toThrow('root route must not have any matchers');
    expect(bad('route:\n  receiver: y\nreceivers:\n  - name: y\n  - name: y\n')).toThrow('notification config name "y" is not unique');
    expect(bad('route:\n  receiver: y\nreceivers:\n  - name: y\n    email_configs:\n      - to: a@b\n')).toThrow('no global SMTP smarthost set');
    expect(bad('route:\n  receiver: y\n  group_wait: 30x\nreceivers:\n  - name: y\n')).toThrow('not a valid duration string: "30x"');
    expect(bad('route:\n  receiver: y\n  reciever: z\nreceivers:\n  - name: y\n')).toThrow('line 3: field reciever not found in type config.plain');
    expect(bad('route:\n  receiver: y\nreceivers:\n  - name: y\n    webhook_configs:\n      - url: localhost:9000\n')).toThrow('unsupported scheme "localhost" for URL');
    expect(bad('route:\n  receiver: y\n  routes:\n    - matchers: [team=]db]\nreceivers:\n  - name: y\n')).toThrow();
  });

  it('routes the first matching child unless it continues, and draws the tree', () => {
    const c = parseConfig(`route:
  receiver: oncall
  routes:
    - matchers: [team="db"]
      receiver: dba
      routes:
        - matchers: [severity="critical"]
          receiver: dba-pager
          continue: true
        - matchers: [severity=~"critical|warning"]
          receiver: dba-chat
    - match_re: { severity: "warn.*" }
      receiver: chat
receivers: [{ name: oncall }, { name: dba }, { name: dba-pager }, { name: dba-chat }, { name: chat }]
`);
    expect(routesFor(c, { team: 'db', severity: 'critical' }).map((r) => r.receiver)).toEqual(['dba-pager', 'dba-chat']);
    expect(routesFor(c, { team: 'db', severity: 'info' }).map((r) => r.receiver)).toEqual(['dba']);
    expect(routesFor(c, { severity: 'warning' }).map((r) => r.receiver)).toEqual(['chat']);
    expect(routesFor(c, {}).map((r) => r.receiver)).toEqual(['oncall']);
    expect(routesTree(c)).toBe(`Routing tree:
└── default-route  receiver: oncall
    ├── {team="db"}  receiver: dba
    │   ├── {severity="critical"}  continue: true  receiver: dba-pager
    │   └── {severity=~"critical|warning"}  receiver: dba-chat
    └── {severity=~"warn.*"}  receiver: chat

`);
  });

  it('amtool check-config, config routes show/test, and a bad file at start and at reload', () => {
    const t = lab();
    const ok = t.run('amtool check-config /etc/alertmanager/alertmanager.yml');
    expect(ok.out).toBe("Checking '/etc/alertmanager/alertmanager.yml'  SUCCESS\nFound:\n - global config\n - route\n - 1 inhibit rules\n - 2 receivers\n - 0 templates\n\n");
    expect(t.run('amtool config routes test team=db severity=critical').out).toBe('dba\n');
    expect(t.run('amtool config routes test --verify.receivers=oncall team=db').code).toBe(1);
    expect(t.run('amtool config routes show').out).toContain('└── {team="db"}  receiver: dba');
    t.vfs().writeFile('/tmp/bad.yml', CONFIG.replace('receiver: dba', 'receiver: dba-team'));
    const bad = t.run('amtool check-config /tmp/bad.yml');
    expect(bad.code).toBe(1);
    expect(bad.out).toBe("Checking '/tmp/bad.yml'  FAILED: undefined receiver \"dba-team\" used in route\n\n");
    expect(bad.err).toBe('amtool: error: failed to validate 1 file(s)\n');
    // A reload with the bad file keeps the running config; the API says why.
    t.setup('sudo cp /tmp/bad.yml /etc/alertmanager/alertmanager.yml');
    expect(t.run('curl -s -X POST localhost:9093/-/reload').out).toBe('failed to reload config: undefined receiver "dba-team" used in route\n');
    expect(t.run('amtool config routes test team=db').out).toBe('dba\n');
    expect(t.run('sudo journalctl -u alertmanager --no-pager').out).toContain('msg="Loading configuration file failed" file=/etc/alertmanager/alertmanager.yml err="undefined receiver \\"dba-team\\" used in route"');
    // A restart with it fails.
    t.setup('sudo systemctl restart alertmanager');
    expect(t.run('systemctl is-active alertmanager').out.trim()).toBe('failed');
    expect(t.run('amtool alert query').err).toContain('connect: connection refused');
  });
});

describe('alerts, inhibition and silences', () => {
  it('routes, inhibits, notifies by email and webhook after group_wait, and resolves', () => {
    const t = lab();
    t.setup('sleep 5');
    expect(t.run('amtool alert query').out).toContain('DiskFull');
    // NodeDown fires two minutes in: then the db-1 disk warning is inhibited (same node), web-1's is not.
    t.setup('sleep 150');
    const q = t.run('amtool alert query -o extended').out;
    expect(q).toContain('alertname="NodeDown"');
    expect(q).toContain('node="web-1"');
    expect(q).not.toMatch(/alertname="DiskFull" node="db-1"/);
    expect(t.run('amtool alert query --inhibited DiskFull').out).toContain('suppressed');
    const api = JSON.parse(t.run("curl -s 'localhost:9093/api/v2/alerts?filter=alertname=\"DiskFull\"&filter=node=\"db-1\"'").out);
    expect(api[0].status.state).toBe('suppressed');
    expect(api[0].status.inhibitedBy).toHaveLength(1);
    // The database alert (for: 1m) went to the dba webhook; the rest to on-call's mailbox.
    const hooks = t.run(`cat ${RECEIVER_LOG}`).out;
    expect(hooks).toContain('"path":"/dba"');
    expect(hooks).toContain('"alertname":"DBReplicationLag"');
    expect(hooks).toContain('"groupKey":"{}/{team=\\"db\\"}:{alertname=\\"DBReplicationLag\\"}"');
    const mail = t.run('cat /var/mail/student').out;
    expect(mail).toContain('Subject: [FIRING:2] DiskFull (warning)');
    expect(mail).toContain('Subject: [FIRING:1] NodeDown (node db-1 critical)');
    expect(mail).toContain('To: oncall@lab.local');
    expect(mail).not.toContain('DBReplicationLag');
  });

  it('silences: matchers with every operator, no match-everything silence, expire', () => {
    const t = lab();
    t.setup('sleep 30');
    const all = t.run('amtool silence add severity=~".*" --comment="quiet please"');
    expect(all.code).toBe(1);
    expect(all.err).toBe('amtool: error: [POST /silences][400] postSilencesBadRequest  "silence invalid: at least one matcher must not match the empty string"\n');
    const id = t.run('amtool silence add alertname=DiskFull \'node!="db-1"\' -d 2h -c "OPS-1 resize web-1"').out.trim();
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(t.run('amtool alert query DiskFull').out).toContain('disk on db-1');
    expect(t.run('amtool alert query DiskFull').out).not.toContain('disk on web-1');
    expect(t.run('amtool silence query').out).toContain('alertname="DiskFull" node!="db-1"');
    expect(t.run(`amtool silence expire ${id}`).code).toBe(0);
    expect(t.run(`amtool silence expire ${id}`).err).toContain('already expired');
    expect(t.run('amtool silence query --expired -q').out.trim()).toBe(id);
    expect(t.run('amtool alert query DiskFull').out).toContain('disk on web-1');
  });

  it('the API: post a silence, list it, delete it', () => {
    const t = lab();
    const now = new Date(t.state.clock).toISOString();
    const end = new Date(t.state.clock + 3600_000).toISOString();
    const body = JSON.stringify({ matchers: [{ name: 'node', value: 'web-1', isRegex: false, isEqual: true }], startsAt: now, endsAt: end, createdBy: 'me', comment: 'x' });
    const r = JSON.parse(t.run(`curl -s -X POST -H 'Content-Type: application/json' -d '${body}' localhost:9093/api/v2/silences`).out);
    expect(r.silenceID).toMatch(/-/);
    expect(JSON.parse(t.run('curl -s localhost:9093/api/v2/silences').out)[0]).toMatchObject({ id: r.silenceID, status: { state: 'active' }, createdBy: 'me' });
    expect(t.run(`curl -s -o /dev/null -w '%{http_code}' -X DELETE localhost:9093/api/v2/silence/${r.silenceID}`).out).toBe('200');
    expect(JSON.parse(t.run(`curl -s localhost:9093/api/v2/silence/${r.silenceID}`).out).status.state).toBe('expired');
    const missing = t.run(`curl -s -w '%{http_code}' -X POST -d '{"matchers":[]}' localhost:9093/api/v2/silences`).out;
    expect(missing).toContain('422');
  });

  it('email needs STARTTLS by default: the failure is in the journal', () => {
    const t = lab(CONFIG.replace('  smtp_require_tls: false\n', ''));
    t.setup('sleep 60');
    expect(t.run('cat /var/mail/student').code).not.toBe(0);
    expect(t.run('sudo journalctl -u alertmanager --no-pager').out).toContain('msg="Notify for alerts failed" num_alerts=2 err="oncall/email[0]: notify retry canceled after 16 attempts: require_tls: true (default), but \\"localhost:25\\" does not advertise the STARTTLS extension"');
  });

  it('a fixed route reaches the receiver after a reload; without alerting in prometheus.yml nothing arrives', () => {
    const t = lab(CONFIG.replace(`    - matchers: ['team="db"']\n      receiver: dba\n`, ''));
    t.setup('sleep 120');
    expect(t.run(`cat ${RECEIVER_LOG}`).code).not.toBe(0);
    t.vfs().writeFile('/tmp/am.yml', CONFIG);
    t.setup('sudo cp /tmp/am.yml /etc/alertmanager/alertmanager.yml', 'sudo systemctl reload alertmanager', 'sleep 30');
    expect(t.run(`cat ${RECEIVER_LOG}`).out).toContain('DBReplicationLag');

    const u = lab();
    u.setup("sudo sed -i '/^alerting:/,/^$/d' /etc/prometheus/prometheus.yml", 'sudo systemctl restart prometheus alertmanager', 'sleep 120');
    expect(u.run('amtool alert query').out.trim()).toBe('Alertname  Starts At  Summary  State');
  });
});

describe('the web UI', () => {
  it('serves page models for the fragment routes', async () => {
    const { browse } = await import('../../browser');
    const t = lab();
    t.setup('sleep 150');
    const r = browse(t.state, 'http://localhost:9093/');
    expect(r.kind === 'page' && r.url).toBe('http://localhost:9093/#/alerts');
    const alerts = browse(t.state, 'http://localhost:9093/#/alerts?filter={alertname="DiskFull"}&inhibited=true');
    if (alerts.kind !== 'page') throw new Error(alerts.kind);
    const p = alerts.page as unknown as { page: string; groups: { receiver: string; alerts: { labels: Record<string, string>; state: string }[] }[]; receivers: string[] };
    expect(p.page).toBe('alerts');
    expect(p.receivers).toEqual(['oncall', 'dba']);
    expect(p.groups.flatMap((g) => g.alerts.map((a) => `${a.labels.node}:${a.state}`)).sort()).toEqual(['db-1:suppressed', 'web-1:active']);
    const id = t.run('amtool silence add node=web-1 -c "resize"').out.trim();
    const s = browse(t.state, `http://localhost:9093/#/silences/${id}`);
    expect(s.kind === 'page' && (s.page as unknown as { alerts: unknown[] }).alerts).toHaveLength(1);
    const status = browse(t.state, 'http://localhost:9093/#/status');
    expect(status.kind === 'page' && (status.page as unknown as { config: string }).config).toContain('receiver: dba');
    expect(t.run('curl -s localhost:9093/').out).toContain('<title>Alertmanager</title>');
  });
});
