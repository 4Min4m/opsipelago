/**
 * Grafana's Tempo data source: TraceQL searches and traces by id, asked of Tempo over the simulated network from
 * Grafana's machine, and turned into the models Explore draws (a table of traces, a span waterfall).
 */
import type { SimState } from '../state';
import { dsRequest } from './query';
import type { DataSource } from './types';

export interface TraceRow {
  traceID: string;
  rootService: string;
  rootName: string;
  start: number;
  durationMs: number;
  matched: number;
  spans: { spanID: string; service: string; name: string; start: number; durationMs: number; attrs: [string, string][] }[];
}

export interface SpanView {
  spanID: string;
  parentID?: string;
  depth: number;
  service: string;
  name: string;
  kind: string;
  /** ms after the trace's start. */
  offset: number;
  durationMs: number;
  error?: string;
  status: 'unset' | 'ok' | 'error';
  attrs: [string, string][];
  resource: [string, string][];
}

export interface TraceView {
  traceID: string;
  rootService: string;
  rootName: string;
  start: number;
  durationMs: number;
  services: string[];
  depth: number;
  spans: SpanView[];
}

/** Is this Explore query a trace id (Grafana opens the trace instead of searching)? */
export const isTraceId = (q: string) => /^[0-9a-fA-F]{16,32}$/.test(q.trim());

type OtlpValue = { stringValue?: string; intValue?: string; doubleValue?: number; boolValue?: boolean };
const valueText = (v: OtlpValue) => (v.stringValue ?? v.intValue ?? (v.doubleValue !== undefined ? String(v.doubleValue) : v.boolValue !== undefined ? String(v.boolValue) : ''));
const fromB64 = (s: string) => [...atob(s)].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
const ms = (ns: string) => Number(BigInt(ns) / 1000n) / 1000;
const round = (x: number) => Math.round(x * 1000) / 1000;

/** A TraceQL search over [from, to] (ms). */
export function tempoSearch(state: SimState, ds: DataSource, q: string, from: number, to: number, limit = 20): { rows: TraceRow[] } | { error: string } {
  const r = dsRequest(state, ds, 'GET', '/api/search', { q, limit: String(limit), spss: '3', start: String(Math.floor(from / 1000)), end: String(Math.ceil(to / 1000)) });
  if (!r.ok) return { error: r.error.replace(/^\d{3}: /, '') };
  type Res = { traces?: { traceID: string; rootServiceName?: string; rootTraceName?: string; startTimeUnixNano: string; durationMs?: number; spanSet?: { matched: number; spans: { spanID: string; name?: string; startTimeUnixNano: string; durationNanos: string; attributes?: { key: string; value: OtlpValue }[] }[] } }[] };
  const rows = ((r.data as Res).traces ?? []).map((t) => ({
    traceID: t.traceID,
    rootService: t.rootServiceName ?? '<root span not yet received>',
    rootName: t.rootTraceName ?? '',
    start: ms(t.startTimeUnixNano),
    durationMs: t.durationMs ?? 0,
    matched: t.spanSet?.matched ?? 0,
    spans: (t.spanSet?.spans ?? []).map((s) => {
      const attrs = (s.attributes ?? []).map((a): [string, string] => [a.key, valueText(a.value)]);
      return { spanID: s.spanID, service: attrs.find(([k]) => k === 'service.name')?.[1] ?? '', name: s.name ?? '', start: ms(s.startTimeUnixNano), durationMs: round(Number(s.durationNanos) / 1e6), attrs: attrs.filter(([k]) => k !== 'service.name') };
    }),
  }));
  return { rows };
}

/** One trace by id, as a span waterfall. */
export function tempoTrace(state: SimState, ds: DataSource, id: string): { trace: TraceView } | { error: string } {
  const r = dsRequest(state, ds, 'GET', `/api/traces/${id.trim()}`);
  if (!r.ok) return { error: /^404: /.test(r.error) ? `failed to get trace with id: ${id.trim()} Status: 404 Not Found Body: ${r.error.replace(/^404: /, '')}` : r.error };
  type Res = { batches: { resource: { attributes: { key: string; value: OtlpValue }[] }; scopeSpans: { spans: { traceId: string; spanId: string; parentSpanId?: string; name: string; kind: string; startTimeUnixNano: string; endTimeUnixNano: string; attributes?: { key: string; value: OtlpValue }[]; status?: { code?: string; message?: string } }[] }[] }[] };
  const raw = (r.data as Res).batches.flatMap((b) => {
    const resource = b.resource.attributes.map((a): [string, string] => [a.key, valueText(a.value)]);
    const service = resource.find(([k]) => k === 'service.name')?.[1] ?? '';
    return b.scopeSpans.flatMap((sc) => sc.spans.map((s) => ({ s, resource, service })));
  });
  if (!raw.length) return { error: `failed to get trace with id: ${id.trim()} Status: 404 Not Found Body: trace not found` };
  const start = Math.min(...raw.map((x) => ms(x.s.startTimeUnixNano)));
  const end = Math.max(...raw.map((x) => ms(x.s.endTimeUnixNano)));
  const nodes = raw.map(({ s, resource, service }) => ({
    spanID: fromB64(s.spanId),
    ...(s.parentSpanId ? { parentID: fromB64(s.parentSpanId) } : {}),
    depth: 0,
    service,
    name: s.name,
    kind: s.kind.replace('SPAN_KIND_', '').toLowerCase(),
    offset: round(ms(s.startTimeUnixNano) - start),
    durationMs: round(ms(s.endTimeUnixNano) - ms(s.startTimeUnixNano)),
    status: (s.status?.code === 'STATUS_CODE_ERROR' ? 'error' : s.status?.code === 'STATUS_CODE_OK' ? 'ok' : 'unset') as SpanView['status'],
    ...(s.status?.message ? { error: s.status.message } : {}),
    attrs: (s.attributes ?? []).map((a): [string, string] => [a.key, valueText(a.value)]),
    resource,
  }));
  // Depth-first, children by start time, as the trace view lists them.
  const children = new Map<string | undefined, SpanView[]>();
  const ids = new Set(nodes.map((n) => n.spanID));
  for (const n of nodes) {
    const p = n.parentID && ids.has(n.parentID) ? n.parentID : undefined;
    children.set(p, [...(children.get(p) ?? []), n]);
  }
  const spans: SpanView[] = [];
  const walk = (p: string | undefined, depth: number) => {
    for (const n of (children.get(p) ?? []).sort((a, b) => a.offset - b.offset)) {
      spans.push({ ...n, depth });
      walk(n.spanID, depth + 1);
    }
  };
  walk(undefined, 0);
  const root = spans[0];
  return {
    trace: {
      traceID: fromB64(raw[0].s.traceId),
      rootService: root.service,
      rootName: root.name,
      start,
      durationMs: round(end - start),
      services: [...new Set(spans.map((s) => s.service))],
      depth: Math.max(...spans.map((s) => s.depth)) + 1,
      spans,
    },
  };
}

/** Service and span names for the search builder. */
export function tempoNames(state: SimState, ds: DataSource, from: number, to: number): { services: string[]; names: string[] } {
  const get = (tag: string) => {
    const r = dsRequest(state, ds, 'GET', `/api/v2/search/tag/${tag}/values`, { start: String(Math.floor(from / 1000)), end: String(Math.ceil(to / 1000)) });
    return r.ok ? ((r.data as { tagValues?: { value: string }[] }).tagValues ?? []).map((v) => v.value) : [];
  };
  return { services: get('resource.service.name'), names: get('name') };
}
