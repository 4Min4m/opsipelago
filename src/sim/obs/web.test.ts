import { describe, expect, it } from 'vitest';
import { bookmarks, browse, type BrowseResult } from '../browser';
import { makeShell } from '../testing';
import { Vfs } from '../vfs/vfs';
import { installStack } from './install';
import type { PromPage } from './web';

const RULES = `groups:
  - name: apps
    rules:
      - alert: TargetDown
        expr: up == 0
        for: 5m
        labels: { severity: page }
        annotations: { summary: "{{ $labels.instance }} is down" }
      - alert: NeverFires
        expr: up > 5
      - record: job:up:sum
        expr: sum by (job) (up)
`;

function lab() {
  const t = makeShell();
  installStack(t.state, {
    series: [
      { name: 'up', labels: { job: 'apps', instance: 'checkout:8080' }, type: 'gauge', value: 1 },
      { name: 'up', labels: { job: 'apps', instance: 'payments:8080' }, type: 'gauge', value: 1, phases: [{ from: -900, value: 0 }] },
    ],
    rules: { '/etc/prometheus/rules/apps.yml': RULES },
  });
  return t;
}

const page = (r: BrowseResult) => {
  if (r.kind !== 'page') throw new Error(`expected a page, got ${r.kind}: ${JSON.stringify(r)}`);
  return r.page as PromPage;
};

describe('Prometheus web UI', () => {
  it('bookmarks the running server and redirects / to the query page', () => {
    const t = lab();
    expect(bookmarks(t.state).filter((b) => b.app === 'prometheus')).toEqual([{ app: 'prometheus', title: 'Prometheus', icon: '📈', url: 'http://localhost:9090/query' }]);
    const r = browse(t.state, 'localhost:9090');
    expect(r.url).toBe('http://localhost:9090/query');
    const p = page(r);
    expect(p.page === 'query' && p.expr).toBe('');
  });

  it('query page: table and graph, with errors from the PromQL engine', () => {
    const t = lab();
    const table = page(browse(t.state, 'http://localhost:9090/query?g0.expr=up&g0.tab=table'));
    expect(table.page === 'query' && table.table?.rows).toEqual([
      { labels: 'up{instance="checkout:8080", job="apps"}', value: '1' },
      { labels: 'up{instance="payments:8080", job="apps"}', value: '0' },
    ]);
    const graph = page(browse(t.state, 'http://localhost:9090/query?g0.expr=up&g0.tab=graph&g0.range=3600'));
    expect(graph.page === 'query' && graph.graph?.series.length).toBe(2);
    const bad = page(browse(t.state, 'http://localhost:9090/query?g0.expr=' + encodeURIComponent('sum(rate(up[5m])')));
    expect(bad.page === 'query' && bad.error).toMatch(/parse error/);
  });

  it('alerts, rules and targets come from the loaded rules and the scrape config', () => {
    const t = lab();
    const alerts = page(browse(t.state, 'http://localhost:9090/alerts'));
    if (alerts.page !== 'alerts') throw new Error('alerts');
    expect(alerts.counts).toEqual({ firing: 0, pending: 1, inactive: 1 });
    t.run('sleep 360');
    const later = page(browse(t.state, 'http://localhost:9090/alerts'));
    expect(later.page === 'alerts' && later.counts).toEqual({ firing: 1, pending: 0, inactive: 1 });
    const down = alerts.groups[0].rules.find((r) => r.name === 'TargetDown')!;
    expect(down.instances[0].labels).toContain('instance="payments:8080"');
    const rules = page(browse(t.state, 'http://localhost:9090/rules'));
    expect(rules.page === 'rules' && rules.groups[0].rules.map((r) => `${r.kind}:${r.name}:${r.health}`)).toEqual(['alerting:TargetDown:ok', 'alerting:NeverFires:ok', 'recording:job:up:sum:ok']);
    const targets = page(browse(t.state, 'http://localhost:9090/targets'));
    if (targets.page !== 'targets') throw new Error('targets');
    expect(targets.pools.map((p) => [p.job, p.up, p.targets.length])).toEqual([
      ['prometheus', 1, 1],
      ['apps', 1, 3],
    ]);
    const apps = targets.pools[1].targets;
    expect(apps.map((x) => x.state)).toEqual(['up', 'unknown', 'down']);
    expect(apps[2].error).toBe('Get "http://payments:8080/metrics": dial tcp payments:8080: connect: connection refused');
  });

  it('configuration and runtime pages; a broken rule file shows as a failed reload', () => {
    const t = lab();
    const cfg = page(browse(t.state, 'http://localhost:9090/config'));
    expect(cfg.page === 'config' && cfg.yaml).toContain('job_name: apps');
    new Vfs(t.state.fs, { name: 'root', groups: ['root'] }).writeFile('/etc/prometheus/rules/apps.yml', 'groups:\n  - name: x\n    rules:\n      - alert: A\n        expr: rate(x[5m] > 1\n');
    t.run('sudo systemctl reload prometheus');
    const status = page(browse(t.state, 'http://localhost:9090/status'));
    if (status.page !== 'status') throw new Error('status');
    expect(status.reloadOk).toBe(false);
    expect(status.rows[0]).toEqual(['Version', '3.0.1']);
  });

  it('curl still gets the API and the HTML shell; a stopped server is a browser error page', () => {
    const t = lab();
    expect(t.run('curl -s localhost:9090/alerts').out).toContain('<title>Prometheus Time Series Collection and Processing Server</title>');
    expect(t.run('curl -s "localhost:9090/api/v1/query?query=up"').out).toContain('"resultType":"vector"');
    t.run('sudo systemctl stop prometheus');
    expect(bookmarks(t.state).filter((b) => b.app === 'prometheus')).toEqual([]);
    const r = browse(t.state, 'http://localhost:9090/query');
    expect(r.kind === 'error' && r.code).toBe('ERR_CONNECTION_REFUSED');
  });
});

describe('browser', () => {
  it('error pages for unknown hosts and schemes; plain documents as sent', () => {
    const t = makeShell();
    const dns = browse(t.state, 'http://nowhere.invalid/');
    expect(dns.kind === 'error' && dns.code).toBe('DNS_PROBE_FINISHED_NXDOMAIN');
    const ftp = browse(t.state, 'ftp://example.com/');
    expect(ftp.kind === 'error' && ftp.code).toBe('ERR_UNKNOWN_URL_SCHEME');
    t.state.network['http://example.com'] = { status: 200, body: '<!doctype html><html><body><h1>Hi</h1></body></html>' };
    const html = browse(t.state, 'example.com');
    expect(html.kind === 'html' && html.html).toContain('<h1>Hi</h1>');
    t.state.network['http://example.com/api'] = { status: 200, body: '{"a":1}', headers: { 'Content-Type': 'application/json' } };
    const json = browse(t.state, 'example.com/api');
    expect(json.kind === 'text' && json.text).toBe('{\n  "a": 1\n}');
  });
});

describe('Prometheus status API', () => {
  it('/api/v1/targets lists the configured targets with their health, like the Targets page', () => {
    const t = lab();
    const r = JSON.parse(t.run('curl -s localhost:9090/api/v1/targets').out);
    const byInstance = Object.fromEntries(r.data.activeTargets.map((x: { labels: { instance: string } }) => [x.labels.instance, x]));
    expect(byInstance['checkout:8080'].health).toBe('up');
    expect(byInstance['payments:8080'].health).toBe('down');
    expect(byInstance['payments:8080'].lastError).toBe('Get "http://payments:8080/metrics": dial tcp payments:8080: connect: connection refused');
    expect(byInstance['localhost:9090'].scrapePool).toBe('prometheus');
    expect(byInstance['catalog:8080'].health).toBe('unknown');
  });

  it('/api/v1/status/runtimeinfo reports a failed reload', () => {
    const t = lab();
    expect(JSON.parse(t.run('curl -s localhost:9090/api/v1/status/runtimeinfo').out).data.reloadConfigSuccess).toBe(true);
    new Vfs(t.state.fs, { name: 'root', groups: ['root'] }).writeFile('/etc/prometheus/rules/bad.yml', 'groups:\n  - name: x\n    rules:\n      - alert: A\n        expr: up == 0\n        for 2m\n');
    t.run('sudo systemctl reload prometheus');
    expect(JSON.parse(t.run('curl -s localhost:9090/api/v1/status/runtimeinfo').out).data.reloadConfigSuccess).toBe(false);
    expect(page(browse(t.state, 'http://localhost:9090/status'))).toMatchObject({ page: 'status', reloadOk: false });
  });
});
