/**
 * Traces as *models*, like metrics and logs: each `TraceSpec` is a kind of request that produces one trace every
 * `every` seconds, its spans built from a tree of `SpanSpec`s with phases that slow a span down, fail it or drop it
 * (from a time, while something about the live system holds, or only for every nth trace). Whether a trace was
 * stored depends on the path to Tempo at the time it happened: the OpenTelemetry Collector's export status
 * (running, an exporter that reaches Tempo, its sampling percentage), recorded as it changes.
 */
import type { SimState } from '../state';
import { observe, predAt } from './metrics';
import type { AttrValue, ExportStatus, ObsState, SpanKind, SpanSpec, TraceSpec } from './types';

export interface Span {
  spanId: string;
  parentId?: string;
  service: string;
  name: string;
  kind: SpanKind;
  /** ms (fractions are kept: µs precision). */
  start: number;
  duration: number;
  status: 'unset' | 'ok' | 'error';
  statusMessage?: string;
  attrs: Record<string, AttrValue>;
  resource: Record<string, AttrValue>;
}

export interface Trace {
  traceId: string;
  start: number;
  /** Root span first, then depth-first. */
  spans: Span[];
}

/** How long Tempo keeps traces (its default block retention, 14 days). */
export const RETENTION = 14 * 86400;
/** Tempo's OTLP receivers in this lab (the collector owns 4317/4318 on the same machine). */
export const TEMPO_OTLP_GRPC = 4417;
export const TEMPO_OTLP_HTTP = 4418;
export const TEMPO_HTTP = 3200;

// ---------------------------------------------------------------- ids

const M64 = (1n << 64n) - 1n;
const K1 = 0x9e3779b97f4a7c15n;
const K1_INV = modInverse(K1);

function modInverse(a: bigint): bigint {
  // Newton's iteration for the inverse of an odd number modulo 2^64.
  let x = a;
  for (let i = 0; i < 6; i++) x = (x * (2n - a * x)) & M64;
  return x;
}
const mix = (x: bigint) => {
  let v = x ^ (x >> 31n);
  v = (v * K1) & M64;
  return v ^ (v >> 29n);
};
function unmix(v: bigint): bigint {
  // Undo v ^= v >> 29 (applied after the multiply), then the multiply, then x ^= x >> 31.
  let y = v;
  y ^= y >> 29n;
  y ^= y >> 58n;
  let x = (y * K1_INV) & M64;
  x ^= x >> 31n;
  x ^= x >> 62n;
  return x;
}

function fnv(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h;
}
const hex8 = (n: number) => (n >>> 0).toString(16).padStart(8, '0');

/** A trace id that looks random but names its model and sequence number (so Tempo can find it again). */
export function traceIdOf(spec: number, n: number): string {
  const x = (BigInt(spec) << 40n) | BigInt(n);
  const hi = mix(x).toString(16).padStart(16, '0');
  return hi + hex8(fnv(`a${hi}`)) + hex8(fnv(`b${hi}`));
}

/** The model and sequence number behind a trace id (undefined if it is not one of ours). */
export function decodeTraceId(id: string): { spec: number; n: number } | undefined {
  const h = id.toLowerCase().replace(/^0+(?=.{32}$)/, '').padStart(32, '0');
  if (!/^[0-9a-f]{32}$/.test(h)) return undefined;
  const hi = h.slice(0, 16);
  if (h.slice(16) !== hex8(fnv(`a${hi}`)) + hex8(fnv(`b${hi}`))) return undefined;
  const x = unmix(BigInt(`0x${hi}`));
  return { spec: Number(x >> 40n), n: Number(x & ((1n << 40n) - 1n)) };
}

const spanIdOf = (traceId: string, i: number) => hex8(fnv(`${traceId}:${i}`)) + hex8(fnv(`${i}:${traceId}:s`));
const unit = (seed: string) => (fnv(seed) % 10000) / 10000;

// ---------------------------------------------------------------- export status

const COLLECTOR_UNIT = 'otelcol-contrib.service';
const tempoUp = (state: SimState) => state.processes.some((p) => p.ports?.includes(TEMPO_HTTP) && /tempo/.test(p.command.split(/\s+/)[0]));

/** Where spans go right now. */
export function exportNow(state: SimState): ExportStatus {
  const obs = state.obs!;
  if (!tempoUp(state)) return { ok: false, percent: 100, problem: 'tempo is not running' };
  if (!obs.collector) return { ok: true, percent: 100 };
  if (!state.processes.some((p) => p.unit === COLLECTOR_UNIT)) return { ok: false, percent: 100, problem: 'the collector is not running' };
  return obs.otelLoaded ?? { ok: false, percent: 100, problem: 'the collector has not loaded a configuration' };
}

const same = (a: ExportStatus, b: ExportStatus) => a.ok === b.ok && a.percent === b.percent;

/** Record the export status now (call before reading traces, and as time passes). */
export function observeExport(state: SimState): void {
  const obs = state.obs;
  if (!obs?.traces?.length) return;
  const now = exportNow(state);
  const log = (obs.otelLog ??= []);
  const last = log[log.length - 1];
  if (!last) log.push({ at: state.clock, ...now });
  else if (!same(last, now)) log.push({ at: Math.max(state.clock, last.at + 1), ...now });
}

/** The export status at time t (ms). */
export function exportAt(obs: ObsState, t: number): ExportStatus {
  if (obs.collector?.since !== undefined && t < obs.epoch + obs.collector.since * 1000) return { ok: true, percent: 100 };
  const log = obs.otelLog ?? [];
  let cur: ExportStatus = log[0] ?? { ok: true, percent: 100 };
  for (const e of log) if (e.at <= t) cur = e;
  return cur;
}

/** probabilistic_sampler keeps a trace by a hash of its id. */
export const sampled = (traceId: string, percent: number) => percent >= 100 || (fnv(traceId) % 10000) < percent * 100;

// ---------------------------------------------------------------- building a trace

const keyOf = (s: SpanSpec) => s.id ?? `${s.service}/${s.name}`;

/** The span tree with the phases in force for trace n at time t applied (undefined: the root was dropped). */
function effective(obs: ObsState, spec: TraceSpec, n: number, t: number): SpanSpec | undefined {
  const patches: TraceSpec['phases'] = (spec.phases ?? []).filter((ph) => (ph.from === undefined || obs.epoch + ph.from * 1000 <= t) && (!ph.when || predAt(obs, ph.when, t)) && n % (ph.nth ?? 1) === 0 && (!ph.only || ph.only.includes(n)));
  const walk = (s: SpanSpec): SpanSpec | undefined => {
    let out: SpanSpec = { ...s };
    for (const ph of patches) {
      const p = ph.spans[keyOf(s)];
      if (!p) continue;
      if (p.drop) return undefined;
      const { drop: _d, ok, attrs, resource, ...rest } = p;
      out = { ...out, ...rest, attrs: { ...out.attrs, ...attrs }, resource: { ...out.resource, ...resource } };
      if (ok) delete out.error;
    }
    out.children = (s.children ?? []).map(walk).filter((c): c is SpanSpec => !!c);
    return out;
  };
  return walk(spec.root);
}

const round3 = (x: number) => Math.round(x * 1000) / 1000;

function build(traceId: string, root: SpanSpec, t: number): Span[] {
  const spans: Span[] = [];
  let idx = 0;
  const place = (s: SpanSpec, parent: Span | undefined, start: number, step: number): number => {
    const i = idx++;
    const own = Math.max(0.05, s.ms * (0.85 + 0.3 * unit(`${traceId}/${i}`)));
    const span: Span = {
      spanId: spanIdOf(traceId, i),
      ...(parent ? { parentId: parent.spanId } : {}),
      service: s.service,
      name: s.name,
      kind: s.kind ?? (!parent || parent.service !== s.service ? 'server' : 'internal'),
      start: round3(start),
      duration: 0,
      status: s.error ? 'error' : 'unset',
      ...(s.error ? { statusMessage: s.error } : {}),
      attrs: { ...(s.attrs ?? {}), ...Object.fromEntries(Object.entries(s.grow ?? {}).map(([k, by]) => [k, Number(s.attrs?.[k] ?? 0) + by * step])) },
      resource: { 'service.name': s.service, ...(s.resource ?? {}) },
    };
    spans.push(span);
    let cursor = start + own / 2;
    let end = cursor;
    for (const c of s.children ?? []) {
      for (let k = 0; k < (c.times ?? 1); k++) {
        const cEnd = place(c, span, s.parallel ? start + own / 2 : cursor + 0.05, c.times ? k : step);
        end = Math.max(end, cEnd);
        if (!s.parallel) cursor = cEnd;
      }
    }
    const finish = end + own / 2;
    span.duration = round3(finish - start);
    return finish;
  };
  place(root, undefined, t, 0);
  return spans;
}

/** Trace n of model `spec` (whether or not it was stored). */
export function traceOf(obs: ObsState, spec: number, n: number): Trace | undefined {
  const ts = obs.traces?.[spec];
  if (!ts) return undefined;
  const t = obs.epoch + ts.from * 1000 + n * ts.every * 1000;
  const traceId = traceIdOf(spec, n);
  const root = effective(obs, ts, n, t);
  if (!root) return undefined;
  return { traceId, start: t, spans: build(traceId, root, t) };
}

/** Was this trace stored in Tempo (the export path worked and the sampler kept it)? */
function stored(obs: ObsState, tr: Trace): boolean {
  const st = exportAt(obs, tr.start);
  return st.ok && sampled(tr.traceId, st.percent);
}

/** Traces Tempo holds that started in [from, to] (ms), newest first, built lazily. */
export function* tracesBetween(state: SimState, from: number, to: number): Generator<Trace> {
  const sent = pushedTraces(state).filter((tr) => tr.start >= Math.max(from, state.clock - RETENTION * 1000) && tr.start <= to);
  for (const tr of modelledBetween(state, from, to)) {
    while (sent.length && sent[0].start >= tr.start) yield sent.shift()!;
    yield tr;
  }
  yield* sent;
}

/** Traces put together from the spans programs sent, newest first; a span whose parent never arrived hangs below the root. */
function pushedTraces(state: SimState): Trace[] {
  const byId = new Map<string, Span[]>();
  for (const { traceId, ...span } of state.obs?.pushed ?? []) (byId.get(traceId) ?? byId.set(traceId, []).get(traceId)!).push(span);
  return [...byId].map(([traceId, found]) => assemble(traceId, found)).sort((a, b) => b.start - a.start);
}

function assemble(traceId: string, found: Span[]): Trace {
  const byStart = [...found].sort((a, b) => a.start - b.start || b.duration - a.duration);
  const ids = new Set(byStart.map((s) => s.spanId));
  const roots = byStart.filter((s) => !s.parentId || !ids.has(s.parentId));
  // Real root spans first; without one the earliest span stands in.
  roots.sort((a, b) => Number(!!a.parentId) - Number(!!b.parentId));
  const spans: Span[] = [];
  const walk = (s: Span) => {
    if (spans.includes(s)) return;
    spans.push(s);
    byStart.filter((c) => c.parentId === s.spanId).forEach(walk);
  };
  roots.forEach(walk);
  return { traceId, start: Math.min(...byStart.map((s) => s.start)), spans: spans.length ? spans : byStart };
}

function* modelledBetween(state: SimState, from: number, to: number): Generator<Trace> {
  const obs = state.obs;
  if (!obs?.traces?.length) return;
  observe(state);
  observeExport(state);
  const end = Math.min(to, state.clock);
  const start = Math.max(from, state.clock - RETENTION * 1000);
  const cands: [number, number, number][] = [];
  obs.traces.forEach((ts, i) => {
    const t0 = obs.epoch + ts.from * 1000;
    const step = ts.every * 1000;
    const last = Math.min(end, ts.to === undefined ? end : obs.epoch + ts.to * 1000);
    if (last < t0) return;
    const nMax = Math.floor((last - t0) / step);
    const nMin = Math.max(0, Math.ceil((start - t0) / step));
    for (let n = nMax; n >= nMin; n--) cands.push([t0 + n * step, i, n]);
  });
  cands.sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, i, n] of cands) {
    const tr = traceOf(obs, i, n);
    if (tr && stored(obs, tr) && tr.spans[0].start + tr.spans[0].duration <= state.clock + 1) yield tr;
  }
}

/** One stored trace by id. */
export function findTrace(state: SimState, id: string): Trace | undefined {
  const obs = state.obs;
  const sent = pushedTraces(state).find((tr) => tr.traceId === id.toLowerCase().padStart(32, '0'));
  if (sent) return sent;
  const d = decodeTraceId(id);
  if (!obs || !d) return undefined;
  observe(state);
  observeExport(state);
  const ts = obs.traces?.[d.spec];
  if (!ts) return undefined;
  const tr = traceOf(obs, d.spec, d.n);
  if (!tr || tr.start > state.clock || tr.start < state.clock - RETENTION * 1000) return undefined;
  if (ts.to !== undefined && tr.start > obs.epoch + ts.to * 1000) return undefined;
  return stored(obs, tr) ? tr : undefined;
}

/** The trace's whole duration (ms) and its root. */
export function traceSummary(tr: Trace): { rootService: string; rootName: string; duration: number } {
  const r = tr.spans[0];
  const end = Math.max(...tr.spans.map((s) => s.start + s.duration));
  return { rootService: r.service, rootName: r.name, duration: round3(end - tr.start) };
}
