/** Tempo 2.6: its HTTP API (search with TraceQL, traces by id, tag names and values) over the trace models. */
import { registerTick } from '../registry';
import type { SimState } from '../state';
import { appHandlers, appStart } from '../systemd/hooks';
import { observe } from './metrics';
import { receiveSpans } from './otlpin';
import { matchTrace, parseTraceQL, shownValue, TraceQLError, type Match } from './traceql';
import { findTrace, observeExport, TEMPO_HTTP, TEMPO_OTLP_GRPC, TEMPO_OTLP_HTTP, traceSummary, tracesBetween, type Span, type Trace } from './traces';
import type { AttrValue } from './types';

export const TEMPO_VERSION = { version: '2.6.1', revision: '8d6b5a9', branch: 'HEAD', buildUser: '', buildDate: '', goVersion: 'go1.23.2' };

const ns = (ms: number) => BigInt(Math.round(ms * 1000)) * 1000n;
const nsStr = (ms: number) => ns(ms).toString();

const json = (o: unknown, status = 200) => ({ kind: 'response' as const, res: { status, body: JSON.stringify(o), headers: { 'Content-Type': 'application/json' } } });
const text = (body: string, status = 200) => ({ kind: 'response' as const, res: { status, body, headers: { 'Content-Type': 'text/plain; charset=utf-8' } } });

/** An OTLP attribute value. */
export function anyValue(v: AttrValue): Record<string, unknown> {
  if (typeof v === 'boolean') return { boolValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v };
  return { stringValue: v };
}
const attrList = (o: Record<string, AttrValue>) => Object.entries(o).map(([key, value]) => ({ key, value: anyValue(value) }));

const KIND: Record<string, string> = { server: 'SPAN_KIND_SERVER', client: 'SPAN_KIND_CLIENT', internal: 'SPAN_KIND_INTERNAL', producer: 'SPAN_KIND_PRODUCER', consumer: 'SPAN_KIND_CONSUMER' };
const b64 = (hex: string) => btoa(String.fromCharCode(...(hex.match(/../g) ?? []).map((h) => parseInt(h, 16))));

/** A trace as OTLP JSON resource spans (ids in base64, as Tempo's protobuf JSON has them). */
export function otlpTrace(tr: Trace): { resource: { attributes: unknown[] }; scopeSpans: unknown[] }[] {
  const byService = new Map<string, Span[]>();
  for (const s of tr.spans) {
    const k = JSON.stringify(s.resource);
    if (!byService.has(k)) byService.set(k, []);
    byService.get(k)!.push(s);
  }
  return [...byService.entries()].map(([k, spans]) => ({
    resource: { attributes: attrList(JSON.parse(k) as Record<string, AttrValue>) },
    scopeSpans: [
      {
        scope: { name: `${spans[0].service}-instrumentation` },
        spans: spans.map((s) => ({
          traceId: b64(tr.traceId),
          spanId: b64(s.spanId),
          ...(s.parentId ? { parentSpanId: b64(s.parentId) } : {}),
          name: s.name,
          kind: KIND[s.kind],
          startTimeUnixNano: nsStr(s.start),
          endTimeUnixNano: nsStr(s.start + s.duration),
          attributes: attrList(s.attrs),
          status: s.status === 'error' ? { code: 'STATUS_CODE_ERROR', ...(s.statusMessage ? { message: s.statusMessage } : {}) } : {},
        })),
      },
    ],
  }));
}

/** Tempo's search: traces matching a TraceQL query in [from, to] (ms), newest first. */
export function searchTraces(state: SimState, q: string, from: number, to: number, limit = 20): Match[] {
  const parsed = parseTraceQL(q);
  const out: Match[] = [];
  for (const tr of tracesBetween(state, from, to)) {
    const m = matchTrace(parsed, tr);
    if (m) out.push(m);
    if (out.length >= limit) break;
  }
  return out;
}

/** One search result as Tempo's /api/search answers it. */
export function searchResult(m: Match, spss = 3) {
  const sum = traceSummary(m.trace);
  const spans = m.spans.slice(0, spss).map((s) => {
    const attributes = m.show.flatMap((f) => {
      const v = shownValue(m.trace, s, f);
      return v === undefined ? [] : [{ key: f.replace(/^(span|resource)?\./, ''), value: anyValue(v) }];
    });
    return { spanID: s.spanId, name: s.name, startTimeUnixNano: nsStr(s.start), durationNanos: nsStr(s.duration), attributes: [{ key: 'service.name', value: { stringValue: s.service } }, ...attributes] };
  });
  const set = { spans, matched: m.spans.length };
  return { traceID: m.trace.traceId, rootServiceName: sum.rootService, rootTraceName: sum.rootName, startTimeUnixNano: nsStr(m.trace.start), durationMs: Math.max(1, Math.round(sum.duration)), spanSet: set, spanSets: [set] };
}

/** Tempo's time parameters: Unix seconds. */
const secs = (v: string | null, dflt: number) => (v && /^\d+(\.\d+)?$/.test(v) ? Number(v) * 1000 : dflt);

/** Attribute names and values seen in the last `range` (for the tag endpoints). */
function tags(state: SimState, from: number, to: number) {
  const span = new Map<string, Set<string>>();
  const res = new Map<string, Set<string>>();
  let i = 0;
  for (const tr of tracesBetween(state, from, to)) {
    for (const s of tr.spans) {
      for (const [k, v] of Object.entries(s.attrs)) (span.get(k) ?? span.set(k, new Set()).get(k)!).add(String(v));
      for (const [k, v] of Object.entries(s.resource)) (res.get(k) ?? res.set(k, new Set()).get(k)!).add(String(v));
      (span.get('\0name') ?? span.set('\0name', new Set()).get('\0name')!).add(s.name);
    }
    if (++i >= 2000) break;
  }
  return { span, res };
}

export const INTRINSIC_TAGS = ['duration', 'event:name', 'kind', 'name', 'rootName', 'rootServiceName', 'span:duration', 'span:kind', 'span:name', 'span:status', 'span:statusMessage', 'status', 'statusMessage', 'trace:duration', 'trace:rootName', 'trace:rootService', 'traceDuration'];

appHandlers.tempo = (state, req) => {
  if (req.port === TEMPO_OTLP_HTTP) return receiveSpans(state, req, true);
  const url = new URL(req.key.replace(/^https?:\/\/[^/]+/, 'http://x'));
  const params = url.searchParams;
  const p = url.pathname.replace(/\/$/, '') || '/';
  if (p === '/ready') return text('ready');
  if (p === '/api/echo') return text('echo');
  if (p === '/api/status/buildinfo') return json(TEMPO_VERSION);
  const end = secs(params.get('end'), state.clock);
  const start = secs(params.get('start'), end - 3600_000);
  const byId = /^\/api(\/v2)?\/traces\/([^/]+)$/.exec(p);
  if (byId) {
    if (!/^[0-9a-fA-F]{1,32}$/.test(byId[2])) return text(`failed to parse traceID: invalid traceID: ${byId[2]}`, 400);
    const tr = findTrace(state, byId[2]);
    if (!tr) return text('trace not found', 404);
    return byId[1] ? json({ trace: { resourceSpans: otlpTrace(tr) } }) : json({ batches: otlpTrace(tr) });
  }
  if (p === '/api/search') {
    const q = params.get('q') ?? '{}';
    const limit = Number(params.get('limit') ?? 20) || 20;
    const spss = Number(params.get('spss') ?? 3) || 3;
    if (end - start > 168 * 3600_000) return text(`range specified by start and end exceeds 168h0m0s. received start=${Math.floor(start / 1000)} end=${Math.floor(end / 1000)}`, 400);
    try {
      const found = searchTraces(state, q, start, end, limit);
      return json({ traces: found.map((m) => searchResult(m, spss)), metrics: { inspectedBytes: String(found.length * 18342), completedJobs: 1, totalJobs: 1 } });
    } catch (e) {
      if (e instanceof TraceQLError) return text(/^opsipelago:/.test(e.message) ? e.message : `invalid TraceQL query: ${e.message}`, 400);
      throw e;
    }
  }
  if (p === '/api/search/tags') {
    const t = tags(state, start, end);
    return json({ tagNames: [...new Set([...t.span.keys(), ...t.res.keys()])].filter((k) => k !== '\0name').sort() });
  }
  if (p === '/api/v2/search/tags') {
    const t = tags(state, start, end);
    const scope = params.get('scope');
    const scopes = [
      { name: 'span', tags: [...t.span.keys()].filter((k) => k !== '\0name').sort() },
      { name: 'resource', tags: [...t.res.keys()].sort() },
      { name: 'intrinsic', tags: INTRINSIC_TAGS },
    ].filter((s) => !scope || scope === 'all' || s.name === scope);
    return json({ scopes });
  }
  const v1 = /^\/api\/search\/tag\/([^/]+)\/values$/.exec(p);
  if (v1) {
    const t = tags(state, start, end);
    const k = decodeURIComponent(v1[1]);
    return json({ tagValues: [...(t.span.get(k) ?? t.res.get(k) ?? [])].sort() });
  }
  const v2 = /^\/api\/v2\/search\/tag\/([^/]+)\/values$/.exec(p);
  if (v2) {
    const t = tags(state, start, end);
    const tag = decodeURIComponent(v2[1]);
    const intrinsic: Record<string, string[]> = { status: ['error', 'ok', 'unset'], 'span:status': ['error', 'ok', 'unset'], kind: ['client', 'consumer', 'internal', 'producer', 'server', 'unspecified'], 'span:kind': ['client', 'consumer', 'internal', 'producer', 'server', 'unspecified'] };
    if (intrinsic[tag]) return json({ tagValues: intrinsic[tag].map((value) => ({ type: 'keyword', value })) });
    const m = /^(span|resource)?\.(.+)$/.exec(tag);
    const vals = tag === 'name' || tag === 'span:name' ? t.span.get('\0name') : m ? (m[1] === 'resource' ? t.res.get(m[2]) : m[1] === 'span' ? t.span.get(m[2]) : new Set([...(t.span.get(m[2]) ?? []), ...(t.res.get(m[2]) ?? [])])) : undefined;
    return json({ tagValues: [...(vals ?? [])].sort().map((value) => ({ type: /^-?\d+$/.test(value) ? 'int' : 'string', value })) });
  }
  return text('404 page not found', 404);
};

appStart.tempo = () => ({ ports: [TEMPO_HTTP, TEMPO_OTLP_GRPC, TEMPO_OTLP_HTTP] });

// The export path's status is recorded as simulated time passes (so a fix is dated when it happened).
registerTick((state) => {
  if (!state.obs?.traces?.length) return;
  observe(state);
  observeExport(state);
});
