import { describe, expect, it } from 'vitest';
import { makeShell } from '../testing';
import { installStack } from './install';
import { query } from './promql';

function lab() {
  const t = makeShell();
  installStack(t.state, {
    series: [
      { name: 'up', labels: { job: 'apps', instance: 'checkout:8080' }, type: 'gauge', value: 1 },
      { name: 'up', labels: { job: 'apps', instance: 'payments:8080' }, type: 'gauge', value: 1, phases: [{ from: -900, value: 0 }] },
      { name: 'http_requests_total', labels: { service: 'checkout', status: '200' }, type: 'counter', rate: 90 },
      { name: 'http_requests_total', labels: { service: 'checkout', status: '500' }, type: 'counter', rate: 10, phases: [{ when: { fileContains: { path: '/etc/fixed', text: 'yes' } }, rate: 0 }] },
      { name: 'http_requests_total', labels: { service: 'catalog', status: '200' }, type: 'counter', rate: 50 },
      { name: 'http_request_duration_seconds', labels: { service: 'checkout' }, type: 'histogram', rate: 100, latency: { p50: 0.08, p99: 1.2 } },
    ],
    logs: [{ labels: { app: 'checkout' }, repeat: { every: 30, from: -3600, lines: ['{"level":"info","msg":"order placed","order":"A-{n}"}', '{"level":"error","msg":"payment declined","order":"B-77","status":502}'] } }],
  });
  return t;
}

describe('PromQL', () => {
  it('selectors, rate, aggregation, ratios, quantiles', () => {
    const t = lab();
    const now = Math.floor(t.state.clock / 1000);
    const v = query(t.state, 'up == 0', now);
    expect(v.type === 'vector' && v.v.map((s) => s.labels.instance)).toEqual(['payments:8080']);
    const r = query(t.state, 'sum by (service) (rate(http_requests_total[5m]))', now);
    expect(r.type === 'vector' && Object.fromEntries(r.v.map((s) => [s.labels.service, Math.round(s.value)]))).toEqual({ checkout: 100, catalog: 50 });
    const ratio = query(t.state, 'sum by (service) (rate(http_requests_total{status=~"5.."}[5m])) / sum by (service) (rate(http_requests_total[5m]))', now);
    expect(ratio.type === 'vector' && Math.round(ratio.v[0].value * 100)).toBe(10);
    const p99 = query(t.state, 'histogram_quantile(0.99, sum by (le) (rate(http_request_duration_seconds_bucket[5m])))', now);
    expect(p99.type === 'vector' && p99.v[0].value).toBeGreaterThan(0.9);
    expect(() => query(t.state, 'rate(http_requests_total)', now)).toThrow('expected type range vector');
    expect(() => query(t.state, 'sum(rate(x[5m])', now)).toThrow('parse error');
  });
  it('promtool, rules, alerts and silences', () => {
    const t = lab();
    expect(t.run('promtool query instant http://localhost:9090 \'up{instance="payments:8080"}\'').out).toMatch(/^up\{instance="payments:8080", job="apps"\} => 0 @\[\d+\]\n$/);
    t.vfs().writeFile('/home/student/bad.yml', 'groups:\n  - name: x\n    rules:\n      - alert: A\n        expr: rate(x[5m] > 1\n');
    const bad = t.run('promtool check rules bad.yml');
    expect(bad.code).toBe(1);
    expect(bad.err).toContain('could not parse expression');
    t.vfs().writeFile('/home/student/ok.yml', 'groups:\n  - name: apps\n    rules:\n      - alert: TargetDown\n        expr: up == 0\n        for: 1m\n        labels:\n          severity: page\n        annotations:\n          summary: "{{ $labels.instance }} is down"\n');
    expect(t.run('promtool check rules ok.yml').out).toContain('SUCCESS: 1 rules found');
    t.setup('sudo cp ok.yml /etc/prometheus/rules/apps.yml', 'sudo systemctl reload prometheus');
    expect(t.run('amtool alert').out).not.toContain('TargetDown');
    t.setup('sleep 2m');
    const a = t.run('amtool alert query');
    expect(a.out).toContain('TargetDown');
    expect(a.out).toContain('payments:8080 is down');
    const id = t.run('amtool silence add alertname=TargetDown --comment="maintenance" --duration=1h').out.trim();
    expect(t.run('amtool alert').out).not.toContain('TargetDown');
    expect(t.run('amtool silence query').out).toContain(id);
    expect(t.run('curl -s localhost:9090/api/v1/alerts').out).toContain('"state":"firing"');
  });
  it('metrics react to fixes', () => {
    const t = lab();
    const q = 'sum(rate(http_requests_total{status="500"}[1m]))';
    expect(t.run(`promtool query instant http://localhost:9090 '${q}'`).out).toContain('=> 10 @');
    t.setup('echo yes | sudo tee /etc/fixed', `promtool query instant http://localhost:9090 '${q}'`, 'sleep 2m');
    expect(t.run(`promtool query instant http://localhost:9090 '${q}'`).out).toContain('=> 0 @');
  });
});

describe('logcli', () => {
  it('filters, parses and counts logs', () => {
    const t = lab();
    const r = t.run('logcli query -q --limit=2 \'{app="checkout"} |= "error" | json | status >= 500\'');
    expect(r.out.split('\n').filter(Boolean)).toHaveLength(2);
    expect(r.out).toContain('payment declined');
    const q = 'sum by (order) (count_over_time({app="checkout"} | json | level="error" [1h]))';
    // instant-query: Loki's vector as logcli prints it (Go's json.MarshalIndent).
    const now = t.state.clock / 1000 + 1;
    expect(t.run(`logcli instant-query -q '${q}'`).out).toBe(`[\n  {\n    "metric": {\n      "order": "B-77"\n    },\n    "value": [\n      ${now},\n      "60"\n    ]\n  }\n]\n`);
    // query: a matrix over --since, at Loki's default step (range / 250, rounded down).
    const m = JSON.parse(t.run(`logcli query -q --since 1h '${q}'`).out);
    expect(m).toHaveLength(1);
    expect(m[0].metric).toEqual({ order: 'B-77' });
    expect(m[0].values.length).toBeLessThanOrEqual(258); // 3600 s / 14 s + 1; steps without lines are left out, as in Loki
    expect(m[0].values.length).toBeGreaterThan(200);
    expect(m[0].values[1][0] - m[0].values[0][0]).toBe(14);
    expect(JSON.parse(t.run(`logcli query -q --since 10m --step 1m '${q}'`).out)[0].values).toHaveLength(11);
    expect(t.run(`logcli query -q --since 30d --step 1s '${q}'`).err).toContain('exceeded maximum resolution of 11,000 points per timeseries');
    expect(t.run('logcli query \'{app=~".*"}\'').err).toContain('queries require at least one regexp');
  });
});

describe('history and live state', () => {
  it('an instant query is evaluated at its time parameter (Unix seconds or RFC 3339)', () => {
    const t = lab();
    const now = Math.floor(t.state.clock / 1000);
    const at = (time: string) => JSON.parse(t.run(`curl -s -G localhost:9090/api/v1/query --data-urlencode 'query=up{instance="payments:8080"}' --data-urlencode time=${time}`).out);
    expect(at(String(now - 1800)).data.result[0].value).toEqual([now - 1800, '1']);
    expect(at(String(now)).data.result[0].value).toEqual([now, '0']);
    expect(at(new Date((now - 1800) * 1000).toISOString()).data.result[0].value[1]).toBe('1');
    expect(at('yesterday')).toMatchObject({ status: 'error', errorType: 'bad_data', error: 'invalid parameter "time": cannot parse "yesterday" to a valid timestamp' });
  });

  it('a rollout during a long sleep changes the metrics from when it happened', () => {
    const t = makeShell();
    t.run('kubectl create deployment web --image=nginx:1.27 --replicas=1');
    installStack(t.state, {
      series: [
        { name: 'http_requests_total', labels: { service: 'web', status: '500' }, type: 'counter', rate: 0, phases: [{ when: { deploymentImage: { name: 'web', image: 'nginx:1.26' } }, rate: 10 }] },
        { name: 'web_replicas_ok', type: 'gauge', value: 0, noise: 0, phases: [{ when: { deploymentScaled: { name: 'web', min: 3 } }, value: 1 }] },
      ],
    });
    t.run('sleep 600');
    expect(t.run("promtool query instant http://localhost:9090 'sum(rate(http_requests_total[5m]))'").out).toContain('=> 0 @');
    t.run('kubectl set image deployment/web nginx=nginx:1.26');
    const changed = Math.floor(t.state.clock / 1000);
    t.run('sleep 1200');
    // Nothing looked at the metrics during the sleep: the change is still dated when the cluster made it.
    const rate = (at: number) => {
      const v = query(t.state, 'sum(rate(http_requests_total{status="500"}[5m]))', at);
      return v.type === 'vector' ? Math.round(v.v[0].value) : NaN;
    };
    expect(rate(changed - 60)).toBe(0);
    expect(rate(changed + 600)).toBe(10);
    // deploymentScaled with min: true only from 3 replicas.
    t.run('kubectl scale deployment/web --replicas=2');
    expect(t.run("promtool query instant http://localhost:9090 'web_replicas_ok'").out).toContain('=> 0 @');
    t.run('kubectl scale deployment/web --replicas=3');
    expect(t.run("promtool query instant http://localhost:9090 'web_replicas_ok'").out).toContain('=> 1 @');
  });
});

