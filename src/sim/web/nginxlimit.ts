/**
 * nginx's request rate limits (`limit_req`) and its two log files. The arithmetic is ngx_http_limit_req_module's: each
 * key has an "excess" in thousandths of a request that drains at the zone's rate; a request that would push it over
 * the burst is refused and does not count.
 */
import type { Request } from '../net';
import type { SimState } from '../state';
import { Vfs } from '../vfs/vfs';

export interface LimitZone {
  name: string;
  /** The variable whose value has its own limit. */
  key: string;
  /** Requests per second × 1000. */
  rate: number;
}

export interface LimitRule {
  zone: string;
  burst: number;
  nodelay: boolean;
  /** `file:line`. */
  at: string;
}

declare module '../state' {
  interface SimState {
    /** The shared memory of nginx's `limit_req` zones: "zone|key" → excess and when it was last updated. */
    nginxLimits?: Record<string, { excess: number; last: number }>;
  }
}

/** The variables a zone may count by. */
export const LIMIT_KEY = /^\$(binary_remote_addr|remote_addr|server_name|host|request_uri|uri|http_[a-z0-9_]+)$/;

/** Requests of the simulated clients come from the machine itself. */
export const CLIENT = '127.0.0.1';

function keyValue(variable: string, req: Request): string {
  const v = variable.slice(1);
  if (v.startsWith('http_')) return req.headers?.[v.slice(5).replace(/_/g, '-')] ?? '';
  if (v === 'host' || v === 'server_name') return (req.headers?.host ?? req.host).split(':')[0];
  if (v === 'request_uri') return req.path;
  if (v === 'uri') return req.path.split('?')[0];
  return CLIENT;
}

const thousandths = (n: number) => `${Math.floor(n / 1000)}.${String(n % 1000).padStart(3, '0')}`;

/** What the limits say about a request: refused (with nginx's log text), or let through after a delay. */
export function limit(state: SimState, zones: LimitZone[], rules: LimitRule[], req: Request): { refused: string } | { delayMs: number } {
  const store = (state.nginxLimits ??= {});
  const updates: [string, number][] = [];
  let delayMs = 0;
  for (const r of rules) {
    const zone = zones.find((z) => z.name === r.zone);
    const value = zone && keyValue(zone.key, req);
    if (!zone || !value) continue; // an empty key is not limited
    const id = `${zone.name}|${value}`;
    const was = store[id];
    const excess = was ? Math.max(0, was.excess - Math.floor((zone.rate * Math.abs(state.clock - was.last)) / 1000) + 1000) : 0;
    if (excess > r.burst * 1000) return { refused: `limiting requests, excess: ${thousandths(excess)} by zone "${zone.name}"` };
    updates.push([id, excess]);
    if (!r.nodelay) delayMs = Math.max(delayMs, Math.floor((excess * 1000) / zone.rate));
  }
  if (!req.silent) for (const [id, excess] of updates) store[id] = { excess, last: state.clock };
  return { delayMs };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const p2 = (n: number) => String(n).padStart(2, '0');
/** Old lines go once a file reaches this many, so a saved machine stays small. */
const MAX_LINES = 2000;

function append(state: SimState, path: string, line: string): void {
  const vfs = new Vfs(state.fs, { name: 'root', groups: ['root'] }, () => state.clock);
  try {
    const old = vfs.exists(path) ? vfs.readFile(path) : '';
    const lines = old.split('\n');
    vfs.writeFile(path, (lines.length > MAX_LINES ? lines.slice(-MAX_LINES).join('\n') : old) + line + '\n');
  } catch {
    /* no such folder: nginx would have said so at its start */
  }
}

/** One line of the "combined" log format. */
export function logAccess(state: SimState, path: string | null, req: Request, status: number, bytes: number): void {
  if (!path || req.silent) return;
  const d = new Date(state.clock);
  const time = `${p2(d.getUTCDate())}/${MONTHS[d.getUTCMonth()]}/${d.getUTCFullYear()}:${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())} +0000`;
  append(state, path, `${CLIENT} - - [${time}] "${req.method} ${req.path} HTTP/1.1" ${status} ${bytes} "-" "${req.headers?.['user-agent'] ?? 'curl/8.5.0'}"`);
}

export function logError(state: SimState, path: string | null, req: Request, server: string, text: string): void {
  if (!path || req.silent) return;
  const d = new Date(state.clock);
  const time = `${d.getUTCFullYear()}/${p2(d.getUTCMonth() + 1)}/${p2(d.getUTCDate())} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())}`;
  append(state, path, `${time} [error] 1201#1201: *1 ${text}, client: ${CLIENT}, server: ${server}, request: "${req.method} ${req.path} HTTP/1.1", host: "${req.headers?.host ?? `${req.host}${req.port === 80 ? '' : `:${req.port}`}`}"`);
}
