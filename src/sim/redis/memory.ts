/** What values cost in memory (jemalloc size classes, as MEMORY USAGE reports them) and byte formats. */
import type { RedisEntry } from './types';

/** jemalloc's size class for an allocation of `n` bytes. */
export function allocated(n: number): number {
  if (n <= 8) return 8;
  if (n <= 128) return Math.ceil(n / 16) * 16;
  // Four classes per doubling: 160, 192, 224, 256, 320, ...
  const step = 2 ** Math.floor(Math.log2(n - 1)) / 4;
  return Math.ceil(n / step) * step;
}

const utf8 = new TextEncoder();
export const byteLength = (s: string): number => utf8.encode(s).length;

/** A dynamic string (sds): header, text and the trailing NUL. */
const sds = (len: number) => allocated(len + (len < 32 ? 1 : len < 256 ? 3 : len < 65536 ? 5 : 9) + 1);

const isInt = (s: string) => /^(0|-?[1-9]\d{0,18})$/.test(s) && BigInt(s) <= 9223372036854775807n && BigInt(s) >= -9223372036854775808n;

export const stringLength = (e: RedisEntry): number => e.len ?? byteLength(e.s ?? '');

/** The full text of a string value. */
export function stringOf(e: RedisEntry): string {
  const s = e.s ?? '';
  return e.len === undefined ? s : s.repeat(Math.ceil(e.len / Math.max(1, s.length))).slice(0, e.len);
}

function parts(e: RedisEntry): string[] {
  if (e.t === 'hash') return Object.entries(e.h ?? {}).flat();
  if (e.t === 'zset') return Object.entries(e.z ?? {}).flatMap(([m, s]) => [m, String(s)]);
  return e.l ?? [];
}

/** OBJECT ENCODING with the default hash/set/zset limits. */
export function encodingOf(e: RedisEntry): string {
  if (e.t === 'string') return e.len === undefined && isInt(e.s ?? '') ? 'int' : stringLength(e) <= 44 ? 'embstr' : 'raw';
  if (e.t === 'list') return 'quicklist';
  const p = parts(e);
  if (e.t === 'set') return p.length <= 512 && p.every(isInt) ? 'intset' : 'hashtable';
  const small = p.every((x) => byteLength(x) <= 64);
  if (e.t === 'hash') return small && p.length / 2 <= 512 ? 'listpack' : 'hashtable';
  return small && p.length / 2 <= 128 ? 'listpack' : 'skiplist';
}

const listpack = (p: string[]) => allocated(7 + p.reduce((n, x) => n + (/^\d{1,2}$/.test(x) ? 2 : byteLength(x) + (byteLength(x) < 64 ? 2 : 3)), 0));

/** MEMORY USAGE key: the key, its dictionary entry, the object and the data. */
export function memoryOf(key: string, e: RedisEntry): number {
  const base = sds(byteLength(key)) + 24;
  const enc = encodingOf(e);
  if (e.t === 'string') {
    const n = stringLength(e);
    if (enc === 'int') return base + 16;
    return base + (enc === 'embstr' ? allocated(n + 20) : 16 + sds(Math.max(n, 32)));
  }
  const p = parts(e);
  if (e.t === 'list') return base + 16 + 48 + 32 + listpack(p);
  if (enc === 'listpack') return base + 16 + listpack(p);
  if (enc === 'intset') return base + 16 + allocated(8 + 2 * p.length);
  const items = e.t === 'set' ? p.length : p.length / 2;
  return base + 16 + 64 + items * 32 + p.reduce((n, x) => n + sds(byteLength(x)), 0);
}

/** "919.68K", "1.20G" as INFO's *_human fields print bytes. */
export function human(n: number): string {
  if (n < 1024) return `${n}B`;
  for (const [u, d] of [['K', 1024], ['M', 1024 ** 2], ['G', 1024 ** 3]] as const) if (n < d * 1024 || u === 'G') return `${(n / d).toFixed(2)}${u}`;
  return `${n}B`;
}

const UNITS: Record<string, number> = { '': 1, b: 1, k: 1000, kb: 1024, m: 1e6, mb: 1024 ** 2, g: 1e9, gb: 1024 ** 3 };

/** redis.conf's memory values: 100mb, 1gb, 1048576. Null when it isn't one. */
export function parseMemory(v: string): number | null {
  const m = /^(\d+)([a-z]*)$/i.exec(v);
  const unit = m ? UNITS[m[2].toLowerCase()] : undefined;
  return m && unit !== undefined ? Number(m[1]) * unit : null;
}

/** How CONFIG REWRITE writes a memory value: in the biggest unit that divides it. */
export function memoryText(n: number): string {
  if (n > 0) for (const [u, d] of [['gb', 1024 ** 3], ['mb', 1024 ** 2], ['kb', 1024]] as const) if (n % d === 0) return `${n / d}${u}`;
  return String(n);
}
