/**
 * OTLP over HTTP (step 221): spans a program really sends (`POST /v1/traces`, JSON) to the collector on 4318 or straight
 * to Tempo on 4418. They are kept next to the trace models and answer the same searches. What the collector does with
 * them (dropped, sampled) follows its export status at that moment; the sender gets 200 either way, as with a real one.
 */
import type { HttpResult, Request } from '../net';
import type { SimState } from '../state';
import { appHandlers } from '../systemd/hooks';
import { exportNow, sampled, type Span } from './traces';
import type { AttrValue, SpanKind } from './types';

/** Spans kept (the oldest go first). */
const KEEP = 4000;
const KINDS: SpanKind[] = ['internal', 'internal', 'server', 'client', 'producer', 'consumer'];

type J = Record<string, unknown>;
class Bad extends Error {}

const reply = (status: number, body: string, type = 'text/plain; charset=utf-8'): HttpResult => ({ kind: 'response', res: { status, body, headers: { 'Content-Type': type } } });
const list = (v: unknown): J[] => (Array.isArray(v) ? (v as J[]) : []);

/** An OTLP value; lists and maps are kept as their JSON text. */
function value(v: J | undefined): AttrValue {
  if (!v) return '';
  if (typeof v.stringValue === 'string') return v.stringValue;
  if (typeof v.boolValue === 'boolean') return v.boolValue;
  if (v.intValue !== undefined) return Number(v.intValue);
  if (v.doubleValue !== undefined) return Number(v.doubleValue);
  return JSON.stringify(v.arrayValue ?? v.kvlistValue ?? '');
}
const attributes = (v: unknown): Record<string, AttrValue> => Object.fromEntries(list(v).map((a) => [String(a.key), value(a.value as J)]));

/** A hex id, refused in the words of the collector's JSON decoder. */
function id(v: unknown, bytes: number, field: string): string {
  const s = String(v ?? '');
  const where = `readSpan.${field}: parse ${field.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)}:`;
  if (s.length !== bytes * 2) throw new Bad(`${where}invalid length for ID`);
  const odd = /[^0-9a-fA-F]/.exec(s);
  if (odd) throw new Bad(`${where}cannot unmarshal ID from string '${s}': encoding/hex: invalid byte: U+${odd[0].charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')} '${odd[0]}'`);
  return s.toLowerCase();
}

function time(v: unknown, field: string): number {
  if (!/^\d+$/.test(String(v ?? ''))) throw new Bad(`${field}: invalid value ${JSON.stringify(v ?? null)}`);
  return Number(BigInt(String(v)) / 1000n) / 1000;
}

type Pushed = Span & { traceId: string };

function spansOf(body: string): Pushed[] {
  let doc: J;
  try {
    doc = JSON.parse(body) as J;
  } catch {
    throw new Bad('invalid JSON in the request body');
  }
  return list(doc?.resourceSpans).flatMap((rs) => {
    const resource = attributes((rs.resource as J | undefined)?.attributes);
    resource['service.name'] ??= 'unknown_service';
    return list(rs.scopeSpans).flatMap((ss) =>
      list(ss.spans).map((s): Pushed => {
        const start = time(s.startTimeUnixNano, 'startTimeUnixNano');
        const status = (s.status ?? {}) as J;
        const failed = status.code === 2 || status.code === 'STATUS_CODE_ERROR';
        const kind = typeof s.kind === 'number' ? KINDS[s.kind] : (String(s.kind ?? '').replace('SPAN_KIND_', '').toLowerCase() as SpanKind);
        return {
          traceId: id(s.traceId, 16, 'traceId'),
          spanId: id(s.spanId, 8, 'spanId'),
          ...(s.parentSpanId ? { parentId: id(s.parentSpanId, 8, 'parentSpanId') } : {}),
          service: String(resource['service.name']),
          name: String(s.name ?? ''),
          kind: ['server', 'client', 'producer', 'consumer'].includes(kind) ? kind : 'internal',
          start,
          duration: Math.max(0, Math.round((time(s.endTimeUnixNano ?? s.startTimeUnixNano, 'endTimeUnixNano') - start) * 1000) / 1000),
          status: failed ? 'error' : status.code === 1 || status.code === 'STATUS_CODE_OK' ? 'ok' : 'unset',
          ...(failed && status.message ? { statusMessage: String(status.message) } : {}),
          attrs: attributes(s.attributes),
          resource,
        };
      }),
    );
  });
}

/** Receive one export request. `direct`: Tempo's own receiver, with no collector in between. */
export function receiveSpans(state: SimState, req: Request & { body?: string }, direct = false): HttpResult {
  if (req.path.split('?')[0] !== '/v1/traces') return reply(404, '404 page not found\n');
  if ((req.method ?? 'GET') !== 'POST') return reply(405, '405 method not allowed, supported: [POST]');
  const type = Object.entries(req.headers ?? {}).find(([k]) => k.toLowerCase() === 'content-type')?.[1]?.split(';')[0].trim();
  if (type === 'application/x-protobuf') return reply(415, 'opsipelago: OTLP in protobuf is not simulated; send JSON (Content-Type: application/json)');
  if (type !== 'application/json') return reply(415, '415 unsupported media type, supported: [application/json, application/x-protobuf]');
  try {
    const spans = spansOf(req.body ?? '');
    const st = direct ? { ok: true, percent: 100 } : exportNow(state);
    if (state.obs && st.ok) {
      const kept = spans.filter((s) => sampled(s.traceId, st.percent));
      state.obs.pushed = [...(state.obs.pushed ?? []), ...kept].slice(-KEEP);
    }
    return reply(200, '{"partialSuccess":{}}', 'application/json');
  } catch (e) {
    if (e instanceof Bad) return reply(400, JSON.stringify({ code: 3, message: e.message }), 'application/json');
    throw e;
  }
}

appHandlers.otelcol = (state, req) => (req.port === 4318 ? receiveSpans(state, req) : undefined);
