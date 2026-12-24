/**
 * The world as Python code in a notebook reaches it: one synchronous call with JSON in and out. HTTP goes through the
 * same stack as curl; other clients (PostgreSQL) come with their pack. Calls take simulated time.
 */
import { httpRequest, parseUrl } from './net';
import { runTicks } from './registry';
import type { Shell } from './shell/shell';
import type { SimState } from './state';

export interface PyHost {
  /** The workstation the notebook runs on. */
  state: SimState;
  /** Open connections by number. They live as long as the notebook. */
  conns: Map<number, unknown>;
  nextId: number;
  /** Let simulated time pass; services, schedules and controllers catch up. */
  pass(ms: number): void;
}
type Handler = (host: PyHost, args: Record<string, unknown>) => unknown;

const handlers = new Map<string, Handler>();
export const registerPyCall = (name: string, h: Handler): void => void handlers.set(name, h);

export function pyHost(shell: Shell): PyHost {
  const state = shell.state;
  return {
    state,
    conns: new Map(),
    nextId: 1,
    pass(ms) {
      state.clock += Math.max(0, Math.round(ms));
      runTicks(state, (s) => shell.spawn(s));
    },
  };
}

/** What Python calls. The answer is JSON; a problem of ours is `{ "unsupported": "..." }`. */
export function pyCall(host: PyHost | null, name: string, json: string): string {
  if (!host) return JSON.stringify(name === 'clock' ? { ms: null } : { unsupported: 'opsipelago: this notebook has no network and no servers' });
  const h = handlers.get(name);
  if (!h) return JSON.stringify({ unsupported: `opsipelago: no ${name.split('.')[0]} in this notebook` });
  return JSON.stringify(h(host, JSON.parse(json) as Record<string, unknown>));
}

registerPyCall('clock', (h) => ({ ms: h.state.clock }));
registerPyCall('sleep', (h, a) => {
  h.pass(Number(a.seconds) * 1000);
  return {};
});

/** The next piece of a streamed answer arrives. Services catch up at the end, not hundreds of times. */
registerPyCall('drip', (h, a) => {
  if (a.last) h.pass(Number(a.ms));
  else h.state.clock += Number(a.ms);
  return {};
});

registerPyCall('http', (h, a) => {
  const req = parseUrl(String(a.url), String(a.method));
  if (!req) return { error: { code: 3, message: `Invalid URL '${String(a.url)}'` } };
  req.headers = a.headers as Record<string, string>;
  if (a.body !== null && a.body !== undefined) req.body = String(a.body);
  if (a.insecure) req.insecure = true;
  if (typeof a.timeout === 'number') req.giveUpMs = a.timeout * 1000;
  const r = httpRequest(h.state, req);
  if (r.kind === 'error') {
    // A server that never answers keeps the caller waiting for as long as it is willing to.
    h.pass(r.code === 28 ? Number(a.timeout ?? 130) * 1000 : 2);
    return { error: { code: r.code, message: r.message } };
  }
  const ms = r.res.latencyMs ?? 3;
  // A client's read timeout is about the next bytes, not about the whole answer.
  if (typeof a.timeout === 'number' && (r.res.firstMs ?? ms) > a.timeout * 1000) {
    h.pass(a.timeout * 1000);
    return { error: { code: 28, message: 'timed out', read: true } };
  }
  if (r.res.firstMs !== undefined && r.res.firstMs < ms) {
    // Server-sent events: Python reads them one by one and the clock moves with each (`drip`).
    h.pass(r.res.firstMs);
    const pieces = r.res.body.split(/(?<=\n\n)/);
    return { status: r.res.status, headers: r.res.headers ?? {}, body: '', pieces, gapMs: (ms - r.res.firstMs) / Math.max(1, pieces.length - 1) };
  }
  h.pass(ms);
  return { status: r.res.status, headers: r.res.headers ?? {}, body: r.res.body };
});
