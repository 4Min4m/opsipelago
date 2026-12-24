import { describe, expect, it } from 'vitest';
import { apiCall, browse } from '../browser';
import type { GrafanaPage } from '../grafana/pages';
import { makeShell } from '../testing';
import { Vfs } from '../vfs/vfs';
import { installStack } from './install';
import { DEFAULT_OTELCOL_CONFIG } from './otelcol';
import { decodeTraceId, observeExport, traceIdOf, tracesBetween } from './traces';
import { matchTrace, parseTraceQL } from './traceql';
import type { TraceSpec } from './types';
import { searchTraces } from './tempo';

const CHECKOUT: TraceSpec = {
  every: 10,
  from: -3600,
  root: {
    service: 'frontend',
    name: 'POST /checkout',
    ms: 4,
    attrs: { 'http.request.method': 'POST', 'http.route': '/checkout', 'http.response.status_code': 200 },
    children: [
      {
        service: 'checkout',
        name: 'PlaceOrder',
        ms: 6,
        children: [
          { service: 'inventory', name: 'SELECT stock', kind: 'client', ms: 12, attrs: { 'db.system': 'postgresql' } },
          { id: 'charge', service: 'payments', name: 'POST /charge', ms: 80, attrs: { 'http.route': '/charge' } },
        ],
      },
    ],
  },
  phases: [
    { from: -900, nth: 4, spans: { charge: { ms: 2400, error: 'upstream timeout', attrs: { 'retry.count': 3 } } } },
  ],
};

const root = (t: ReturnType<typeof makeShell>) => new Vfs(t.state.fs, { name: 'root', groups: ['root'] }, () => t.state.clock);

function lab(collector?: string) {
  const t = makeShell();
  installStack(t.state, { traces: [CHECKOUT], collector: collector === undefined ? true : { config: collector, since: -1200 } });
  t.state.obs!.otelLog = undefined;
  observeExport(t.state);
  return t;
}

describe('trace model', () => {
  it('trace ids name their model and sequence number', () => {
    for (const [s, n] of [[0, 0], [3, 12345], [17, 2 ** 39 - 1]]) expect(decodeTraceId(traceIdOf(s, n))).toEqual({ spec: s, n });
    expect(decodeTraceId('0123456789abcdef0123456789abcdef')).toBeUndefined();
    expect(traceIdOf(0, 1)).toMatch(/^[0-9a-f]{32}$/);
  });

  it('builds span trees with parents, durations and phases', () => {
    const t = lab();
    const all = [...tracesBetween(t.state, t.state.clock - 3600_000, t.state.clock)];
    expect(all.length).toBe(360);
    const tr = all[0];
    expect(tr.spans.map((s) => s.name)).toEqual(['POST /checkout', 'PlaceOrder', 'SELECT stock', 'POST /charge']);
    expect(tr.spans[1].parentId).toBe(tr.spans[0].spanId);
    expect(tr.spans[0].kind).toBe('server');
    expect(tr.spans[2].kind).toBe('client');
    const root = tr.spans[0];
    for (const s of tr.spans.slice(1)) expect(s.start + s.duration).toBeLessThanOrEqual(root.start + root.duration + 0.001);
    const slow = all.filter((x) => x.spans[3].duration > 1000);
    expect(slow.length).toBeGreaterThan(15);
    expect(slow.every((x) => x.spans[3].status === 'error' && x.spans[3].attrs['retry.count'] === 3 && x.start >= t.state.obs!.epoch - 900_000)).toBe(true);
  });

  it('TraceQL: filters, attributes, structure and pipelines', () => {
    const t = lab();
    const n = (q: string) => searchTraces(t.state, q, t.state.clock - 3600_000, t.state.clock, 1000).length;
    expect(n('{}')).toBe(360);
    expect(n('{ resource.service.name = "payments" && status = error }')).toBe(n('{ duration > 1s }'));
    expect(n('{ .retry.count = 3 }')).toBe(n('{ span.retry.count >= 3 }'));
    expect(n('{ status = error }')).toBeGreaterThan(15);
    expect(n('{ name = "POST /checkout" } >> { status = error }')).toBe(n('{ status = error }'));
    expect(n('{ name = "PlaceOrder" } > { status = error }')).toBe(n('{ status = error }'));
    expect(n('{ resource.service.name = "inventory" } > { }')).toBe(0);
    expect(n('{ resource.service.name = "inventory" } ~ { resource.service.name = "payments" && status = error }')).toBe(n('{ status = error }'));
    expect(n('{ rootServiceName = "frontend" && traceDuration > 2s }')).toBe(n('{ status = error }'));
    expect(n('{ resource.service.name =~ "pay.*" } && { span.db.system = "postgresql" }')).toBe(360);
    expect(n('{ } | count() > 3')).toBe(360);
    expect(n('{ } | count() > 4')).toBe(0);
    expect(n('{ resource.service.name = "payments" } | avg(duration) > 1s')).toBe(n('{ status = error }'));
    expect(n('{ span.http.route = "/charge" } | select(span.retry.count)')).toBe(360);
    expect(n('{ kind = server && span.http.response.status_code = 200 }')).toBe(360);
    expect(n('{ .missing != "x" }')).toBe(0);
    expect(n('{ .missing = nil }')).toBe(360);
    const m = matchTrace(parseTraceQL('{ status = error }'), [...tracesBetween(t.state, t.state.clock - 900_000, t.state.clock)].find((x) => x.spans[3].status === 'error')!);
    expect(m?.spans.map((s) => s.name)).toEqual(['POST /charge']);
    expect(() => parseTraceQL('{ duration > }')).toThrow(/parse error at line 1, col 14: syntax error: unexpected CLOSE_BRACE/);
    expect(() => parseTraceQL('{ .a = 1 } | rate()')).toThrow(/not simulated/);
    expect(() => parseTraceQL('{ .a = 1')).toThrow(/unexpected \$end/);
  });

  it('Tempo HTTP API: search, trace by id, tags', () => {
    const t = lab();
    const s = JSON.parse(t.run(`curl -s -G localhost:3200/api/search --data-urlencode 'q={ status = error }' --data-urlencode limit=2`).out);
    expect(s.traces).toHaveLength(2);
    expect(s.traces[0]).toMatchObject({ rootServiceName: 'frontend', rootTraceName: 'POST /checkout' });
    expect(s.traces[0].durationMs).toBeGreaterThan(2000);
    expect(s.traces[0].spanSet.spans[0].attributes).toContainEqual({ key: 'service.name', value: { stringValue: 'payments' } });
    const id = s.traces[0].traceID;
    const tr = JSON.parse(t.run(`curl -s localhost:3200/api/traces/${id}`).out);
    expect(tr.batches).toHaveLength(4);
    expect(tr.batches[3].scopeSpans[0].spans[0]).toMatchObject({ name: 'POST /charge', kind: 'SPAN_KIND_SERVER', status: { code: 'STATUS_CODE_ERROR', message: 'upstream timeout' } });
    expect(t.run('curl -s -w " %{http_code}" localhost:3200/api/traces/0123456789abcdef0123456789abcdef').out).toBe('trace not found 404');
    expect(t.run(`curl -s -G localhost:3200/api/search --data-urlencode 'q={ duration > }'`).out).toContain('invalid TraceQL query: parse error');
    expect(JSON.parse(t.run('curl -s localhost:3200/api/v2/search/tag/resource.service.name/values').out).tagValues.map((v: { value: string }) => v.value)).toEqual(['checkout', 'frontend', 'inventory', 'payments']);
    expect(JSON.parse(t.run('curl -s localhost:3200/api/search/tags').out).tagNames).toContain('http.route');
    expect(t.run('curl -s localhost:3200/ready').out).toBe('ready');
  });

  it('the collector: config errors, a broken exporter loses spans, the fix brings them back', () => {
    const broken = DEFAULT_OTELCOL_CONFIG.replace('    tls:\n      insecure: true\n', '');
    const t = lab(broken);
    expect(t.run('systemctl is-active otelcol-contrib').out).toBe('active\n');
    expect(t.run('journalctl -u otelcol-contrib --no-pager').out).toContain('Exporting failed. Dropping data.');
    expect(t.run('journalctl -u otelcol-contrib --no-pager').out).toContain('tls: first record does not look like a TLS handshake');
    const since = (s: number) => [...tracesBetween(t.state, t.state.clock - s * 1000, t.state.clock)].length;
    expect(since(1200)).toBe(0);
    expect(Math.abs(since(3600) - 240)).toBeLessThanOrEqual(1);
    root(t).writeFile('/etc/otelcol-contrib/config.yaml', DEFAULT_OTELCOL_CONFIG.replace('exporters: [otlp/tempo]', 'exporters: [otlp/tmepo]'));
    expect(t.run('otelcol-contrib validate --config=/etc/otelcol-contrib/config.yaml').err).toBe('Error: invalid configuration: service::pipelines::traces: references exporter "otlp/tmepo" which is not configured\n');
    t.run('sudo systemctl restart otelcol-contrib');
    expect(t.run('systemctl is-active otelcol-contrib').out).toBe('failed\n');
    root(t).writeFile('/etc/otelcol-contrib/config.yaml', DEFAULT_OTELCOL_CONFIG.replace('processors: [batch]', 'processors: [batch, probabilistic_sampler]').replace('  batch: {}\n', '  batch: {}\n  probabilistic_sampler:\n    sampling_percentage: 10\n'));
    expect(t.run('otelcol-contrib validate --config=/etc/otelcol-contrib/config.yaml').code).toBe(0);
    t.run('sudo systemctl restart otelcol-contrib');
    t.run('sleep 600');
    const sampledCount = since(600);
    expect(sampledCount).toBeGreaterThan(0);
    expect(sampledCount).toBeLessThan(20);
    root(t).writeFile('/etc/otelcol-contrib/config.yaml', DEFAULT_OTELCOL_CONFIG);
    t.run('sudo systemctl restart otelcol-contrib');
    t.run('sleep 300');
    expect(since(290)).toBeGreaterThan(25);
    expect(t.run('otelcol-contrib --version').out).toBe('otelcol-contrib version 0.114.0\n');
    root(t).writeFile('/tmp/c.yaml', 'receivers:\n  otlpp: {}\n');
    expect(t.run('otelcol-contrib validate --config=/tmp/c.yaml').err).toContain(`'receivers' unknown type: "otlpp" for id: "otlpp"`);
  });
});

describe('Grafana with Tempo', () => {
  it('health check, Explore search, the trace view and a missing trace', () => {
    const t = lab();
    t.run('sudo apt-get install -y grafana');
    root(t).writeFile('/etc/grafana/provisioning/datasources/tempo.yaml', 'apiVersion: 1\ndatasources:\n  - name: Tempo\n    uid: tempo\n    type: tempo\n    url: http://localhost:3200\n    isDefault: true\n');
    t.run('sudo systemctl start grafana-server');
    expect(t.run('curl -s -u admin:admin localhost:3000/api/datasources/uid/tempo/health').out).toContain('Data source is working');
    apiCall(t.state, 'http://localhost:3000/login', 'POST', '/login', { user: 'admin', password: 'admin' });
    const page = (expr: string) => {
      const r = browse(t.state, `http://localhost:3000/explore?ds=tempo&expr=${encodeURIComponent(expr)}`);
      if (r.kind !== 'page') throw new Error(r.kind);
      const p = r.page as GrafanaPage;
      if (p.page !== 'explore') throw new Error(p.page);
      return p;
    };
    const empty = page('');
    expect(empty.tempo?.services).toEqual(['checkout', 'frontend', 'inventory', 'payments']);
    expect(empty.tempo?.names).toContain('POST /charge');
    const s = page('{ status = error }');
    expect(s.traces?.rows.length).toBe(20);
    expect(s.traces?.rows[0]).toMatchObject({ rootService: 'frontend', rootName: 'POST /checkout', matched: 1 });
    expect(s.traces?.rows[0].spans[0]).toMatchObject({ service: 'payments', name: 'POST /charge' });
    const tr = page(s.traces!.rows[0].traceID).trace!;
    expect(tr.spans.map((x) => [x.depth, x.service, x.name])).toEqual([[0, 'frontend', 'POST /checkout'], [1, 'checkout', 'PlaceOrder'], [2, 'inventory', 'SELECT stock'], [2, 'payments', 'POST /charge']]);
    expect(tr.spans[3]).toMatchObject({ status: 'error', error: 'upstream timeout' });
    expect(tr.spans[3].attrs).toContainEqual(['retry.count', '3']);
    expect(tr.spans[0].offset).toBe(0);
    expect(tr.durationMs).toBeGreaterThan(2000);
    expect(page('0123456789abcdef0123456789abcdef').traceError).toBe('failed to get trace with id: 0123456789abcdef0123456789abcdef Status: 404 Not Found Body: trace not found');
    expect(page('{ duration > }').traces?.error).toMatch(/^invalid TraceQL query: parse error at line 1/);
  });
});

describe('trace phases that follow the live system', () => {
  it('a phase with `when` applies while the predicate holds, and history keeps the change', () => {
    const t = makeShell();
    installStack(t.state, { traces: [{ every: 10, from: -600, root: { service: 'api', name: 'GET /', ms: 5 }, phases: [{ when: { fileContains: { path: '/etc/slow', text: 'yes' } }, spans: { 'api/GET /': { ms: 900 } } }] }] });
    root(t).writeFile('/etc/slow', 'yes\n');
    const slow = () => searchTraces(t.state, '{ duration > 500ms }', t.state.clock - 600_000, t.state.clock, 1000).length;
    expect(slow()).toBe(60);
    root(t).writeFile('/etc/slow', 'no\n');
    t.run('sleep 100');
    // The window moved 100 s: 50 slow traces from before the change, then 10 fast ones.
    expect(slow()).toBe(50);
    expect(searchTraces(t.state, '{ duration < 500ms }', t.state.clock - 100_000, t.state.clock, 1000).length).toBe(10);
  });
});

describe('spans a program sends (OTLP over HTTP)', () => {
  const T = '5b8efff798038103d269b633813fc60c';
  const send = (t: ReturnType<typeof makeShell>, spans: object[], extra = '') => {
    root(t).writeFile('/tmp/s.json', JSON.stringify({ resourceSpans: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: 'assistant' } }] }, scopeSpans: [{ spans }] }] }));
    return t.run(`curl -s -w ' %{http_code}' -X POST -H 'Content-Type: application/json' -d @/tmp/s.json localhost:4318/v1/traces ${extra}`).out;
  };
  const span = (t: ReturnType<typeof makeShell>, over: object = {}) => ({
    traceId: T,
    spanId: 'eee19b7ec3c1b174',
    name: 'ask',
    kind: 2,
    startTimeUnixNano: `${t.state.clock - 3000}000000`,
    endTimeUnixNano: `${t.state.clock - 1000}000000`,
    ...over,
  });

  it('puts the spans together and finds them with TraceQL', () => {
    const t = lab();
    expect(send(t, [span(t, { spanId: 'eee19b7ec3c1b175', parentSpanId: 'eee19b7ec3c1b174', name: 'chat harbor-chat', kind: 3, attributes: [{ key: 'gen_ai.usage.input_tokens', value: { intValue: '512' } }], status: { code: 2, message: 'boom' } })])).toBe('{"partialSuccess":{}} 200');
    expect(send(t, [span(t)])).toContain('200');
    const [m] = searchTraces(t.state, '{ resource.service.name = "assistant" && span.gen_ai.usage.input_tokens > 500 && status = error }', t.state.clock - 60_000, t.state.clock);
    expect(m.trace).toMatchObject({ traceId: T, spans: [{ name: 'ask', kind: 'server', duration: 2000 }, { name: 'chat harbor-chat', kind: 'client', statusMessage: 'boom' }] });
    expect(t.run(`curl -s localhost:3200/api/traces/${T} | jq '.batches[0].scopeSpans[0].spans | length'`).out).toBe('2\n');
    // The modelled traces are still there, newest first.
    const all = [...tracesBetween(t.state, t.state.clock - 60_000, t.state.clock)].map((x) => x.start);
    expect(all.length).toBeGreaterThan(3);
    expect(all).toEqual([...all].sort((a, b) => b - a));
  });

  it('refuses what a collector refuses', () => {
    const t = lab();
    expect(t.run("curl -s -w ' %{http_code}' localhost:4318/v1/traces").out).toBe('405 method not allowed, supported: [POST] 405');
    expect(t.run("curl -s -w ' %{http_code}' -d '{}' localhost:4318/v1/traces").out).toBe('415 unsupported media type, supported: [application/json, application/x-protobuf] 415');
    expect(send(t, [span(t, { traceId: 'abc' })])).toBe('{"code":3,"message":"readSpan.traceId: parse trace_id:invalid length for ID"} 400');
    expect(t.run('curl -s localhost:4318/').out).toBe('404 page not found\n');
  });

  it('a collector that cannot reach Tempo says 200 and drops them', () => {
    const t = lab(DEFAULT_OTELCOL_CONFIG.replace('localhost:4417', 'localhost:9999'));
    expect(send(t, [span(t)])).toContain('200');
    expect(t.state.obs!.pushed ?? []).toEqual([]);
  });
});

describe('repeated spans', () => {
  it('an agent loop: steps one after another, tokens growing with each', () => {
    const t = makeShell();
    const step = { service: 'a', name: 'step', ms: 1, times: 3, children: [{ service: 'a', name: 'chat', ms: 5, attrs: { tokens: 100 }, grow: { tokens: 50 } }] };
    installStack(t.state, { traces: [{ every: 10, from: -60, root: { service: 'a', name: 'ask', ms: 1, children: [step] } }] });
    const [tr] = tracesBetween(t.state, t.state.clock - 60_000, t.state.clock);
    const chats = tr.spans.filter((s) => s.name === 'chat');
    expect(chats.map((s) => s.attrs.tokens)).toEqual([100, 150, 200]);
    expect(chats[1].start).toBeGreaterThan(chats[0].start + chats[0].duration);
  });
});
