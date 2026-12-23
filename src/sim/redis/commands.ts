/** Redis's data commands: strings, lists, hashes, sets, sorted sets, keys and expiry. */
import { globRegex } from './config';
import { byteLength, encodingOf, memoryOf, stringLength, stringOf } from './memory';
import { dbOf, put, remove } from './store';
import { arr, bulk, bulks, err, int, nil, ok, RedisDb, RedisEntry, RedisKind, RedisServer, Reply } from './types';

export interface DataContext {
  s: RedisServer;
  /** The selected database. */
  db: string;
  now: number;
}

/** A command's reply as an exception, to leave nested helpers with Redis's error. */
export class RedisError extends Error {}

export const NOT_INT = 'ERR value is not an integer or out of range';
const SYNTAX = 'ERR syntax error';
const WRONGTYPE = 'WRONGTYPE Operation against a key holding the wrong kind of value';

type Handler = (c: DataContext, a: string[]) => Reply;
interface Def {
  /** Number of words including the command (negative: at least that many). */
  arity: number;
  write?: boolean;
  /** May grow memory: refused over maxmemory when nothing can be evicted. */
  grow?: boolean;
  run: Handler;
}

export function toInt(v: string): number {
  if (!/^-?\d+$/.test(v) || !Number.isSafeInteger(Number(v))) throw new RedisError(NOT_INT);
  return Number(v);
}

function toFloat(v: string, what = 'ERR value is not a valid float'): number {
  const inf = /^([+-]?)inf(inity)?$/i.exec(v);
  if (inf) return inf[1] === '-' ? -Infinity : Infinity;
  if (!v.trim() || Number.isNaN(Number(v))) throw new RedisError(what);
  return Number(v);
}

const number = (n: number) => (n === Infinity ? 'inf' : n === -Infinity ? '-inf' : String(Number(n.toPrecision(17))));

/** Look a key up (of `kind`, when given) and mark it as used; expired keys are gone already. */
function peek(c: DataContext, key: string, kind?: RedisKind): RedisEntry | undefined {
  const db = dbOf(c.s, c.db);
  const e = Object.hasOwn(db, key) ? db[key] : undefined;
  if (e && e.px !== undefined && e.px <= c.now) {
    remove(c.s, db, key);
    c.s.stats.expired++;
    return undefined;
  }
  if (e && kind && e.t !== kind) throw new RedisError(WRONGTYPE);
  return e;
}

export function use(c: DataContext, key: string, kind?: RedisKind): RedisEntry | undefined {
  const e = peek(c, key, kind);
  if (e) {
    e.at = c.now;
    if (e.f < 255) e.f++;
  }
  return e;
}

/** A read: counts a hit or a miss. */
function read(c: DataContext, key: string, kind?: RedisKind): RedisEntry | undefined {
  const e = use(c, key, kind);
  if (e) c.s.stats.hits++;
  else c.s.stats.misses++;
  return e;
}

const store = (c: DataContext, key: string, e: RedisEntry) => put(c.s, dbOf(c.s, c.db), key, e);
const drop = (c: DataContext, key: string) => remove(c.s, dbOf(c.s, c.db), key);
const fresh = (c: DataContext, t: RedisKind, more: Partial<RedisEntry> = {}): RedisEntry => ({ t, at: c.now, f: 5, mem: 0, ...more });

export const setString = (c: DataContext, key: string, v: string, px?: number) => store(c, key, fresh(c, 'string', { s: v, ...(px !== undefined ? { px } : {}) }));

/** Change a collection in place; an empty one is deleted, as in Redis. */
function change(c: DataContext, key: string, e: RedisEntry): void {
  const empty = e.t === 'hash' ? !Object.keys(e.h!).length : e.t === 'zset' ? !Object.keys(e.z!).length : e.t !== 'string' && !e.l!.length;
  if (empty) drop(c, key);
  else store(c, key, e);
}

const collection = (c: DataContext, key: string, t: Exclude<RedisKind, 'string'>): RedisEntry =>
  use(c, key, t) ?? fresh(c, t, t === 'hash' ? { h: {} } : t === 'zset' ? { z: {} } : { l: [] });

/** An expiry option (EX 10, PX, EXAT, PXAT) as a time in ms. */
function expiry(c: DataContext, unit: string, raw: string, cmd: string): number {
  const n = toInt(raw);
  if (n <= 0) throw new RedisError(`ERR invalid expire time in '${cmd}' command`);
  return unit === 'EX' ? c.now + n * 1000 : unit === 'PX' ? c.now + n : unit === 'EXAT' ? n * 1000 : n;
}

function set(c: DataContext, a: string[]): Reply {
  const [, key, value, ...rest] = a;
  let px: number | undefined;
  let keep = false;
  let cond = '';
  let get = false;
  for (let i = 0; i < rest.length; i++) {
    const o = rest[i].toUpperCase();
    if ((o === 'NX' || o === 'XX') && !cond) cond = o;
    else if (o === 'GET') get = true;
    else if (o === 'KEEPTTL' && px === undefined) keep = true;
    else if (['EX', 'PX', 'EXAT', 'PXAT'].includes(o) && px === undefined && !keep && rest[i + 1] !== undefined) px = expiry(c, o, rest[++i], 'set');
    else return err(SYNTAX);
  }
  const old = get ? use(c, key, 'string') : peek(c, key);
  const before: Reply = get ? (old ? bulk(stringOf(old)) : nil) : ok;
  if ((cond === 'NX' && old) || (cond === 'XX' && !old)) return get ? before : nil;
  setString(c, key, value, keep ? old?.px : px);
  return before;
}

function incr(c: DataContext, key: string, by: number): Reply {
  const e = use(c, key, 'string');
  const n = (e ? toInt(stringOf(e)) : 0) + by;
  if (!Number.isSafeInteger(n)) return err('ERR increment or decrement would overflow');
  setString(c, key, String(n), e?.px);
  return int(n);
}

/** EXPIRE and its relatives: `at` is the new expiry in ms. */
function expireAt(c: DataContext, a: string[], at: number): Reply {
  const e = peek(c, a[1]);
  if (!e) return int(0);
  for (const o of a.slice(3)) {
    const f = o.toUpperCase();
    if (!['NX', 'XX', 'GT', 'LT'].includes(f)) return err(`ERR Unsupported option ${o}`);
    if ((f === 'NX' && e.px !== undefined) || (f === 'XX' && e.px === undefined) || (f === 'GT' && (e.px === undefined || at <= e.px)) || (f === 'LT' && e.px !== undefined && at >= e.px)) return int(0);
  }
  if (at <= c.now) drop(c, a[1]);
  else {
    e.px = at;
    store(c, a[1], e);
  }
  return int(1);
}

function ttl(c: DataContext, key: string): number {
  const e = peek(c, key);
  return !e ? -2 : e.px === undefined ? -1 : e.px - c.now;
}

function range<T>(list: T[], from: number, to: number): T[] {
  const n = list.length;
  const start = Math.max(0, from < 0 ? n + from : from);
  const stop = Math.min(n - 1, to < 0 ? n + to : to);
  return start > stop ? [] : list.slice(start, stop + 1);
}

function push(c: DataContext, a: string[], left: boolean): Reply {
  const e = collection(c, a[1], 'list');
  for (const v of a.slice(2)) if (left) e.l!.unshift(v);
  else e.l!.push(v);
  change(c, a[1], e);
  return int(e.l!.length);
}

function pop(c: DataContext, a: string[], left: boolean): Reply {
  if (a.length > 3) return err(`ERR wrong number of arguments for '${a[0].toLowerCase()}' command`);
  const count = a[2] === undefined ? undefined : toInt(a[2]);
  if (count !== undefined && count < 0) return err('ERR value is out of range, must be positive');
  const e = use(c, a[1], 'list');
  if (!e) return nil;
  const out = left ? e.l!.splice(0, count ?? 1) : e.l!.splice(Math.max(0, e.l!.length - (count ?? 1))).reverse();
  change(c, a[1], e);
  return count === undefined ? bulk(out[0]) : bulks(out);
}

const ranked = (z: Record<string, number>) => Object.entries(z).sort((x, y) => x[1] - y[1] || (x[0] < y[0] ? -1 : 1));

function zrange(c: DataContext, a: string[], reverse: boolean): Reply {
  const opts = a.slice(4).map((x) => x.toUpperCase());
  if (opts.some((o) => o !== 'WITHSCORES' && o !== 'REV')) return err(SYNTAX);
  const from = toInt(a[2]);
  const to = toInt(a[3]);
  const e = read(c, a[1], 'zset');
  const rows = ranked(e?.z ?? {});
  if (reverse || opts.includes('REV')) rows.reverse();
  return bulks(range(rows, from, to).flatMap(([m, s]) => (opts.includes('WITHSCORES') ? [m, number(s)] : [m])));
}

function zrangeByScore(c: DataContext, a: string[]): Reply {
  const bound = (v: string) => ({ n: toFloat(v.replace(/^\(/, ''), 'ERR min or max is not a float'), open: v.startsWith('(') });
  const lo = bound(a[2]);
  const hi = bound(a[3]);
  if (a.slice(4).some((x) => x.toUpperCase() !== 'WITHSCORES')) return err(SYNTAX);
  const rows = ranked(read(c, a[1], 'zset')?.z ?? {}).filter(([, s]) => (lo.open ? s > lo.n : s >= lo.n) && (hi.open ? s < hi.n : s <= hi.n));
  return bulks(rows.flatMap(([m, s]) => (a.length > 4 ? [m, number(s)] : [m])));
}

function zadd(c: DataContext, a: string[]): Reply {
  const pairs = a.slice(2);
  if (pairs.length % 2) return err(SYNTAX);
  const scores = pairs.filter((_, i) => i % 2 === 0).map((v) => toFloat(v));
  const e = collection(c, a[1], 'zset');
  let added = 0;
  scores.forEach((score, i) => {
    const m = pairs[2 * i + 1];
    if (!Object.hasOwn(e.z!, m)) added++;
    e.z![m] = score;
  });
  change(c, a[1], e);
  return int(added);
}

function keysOf(c: DataContext): string[] {
  const db: RedisDb = dbOf(c.s, c.db);
  return Object.keys(db).filter((k) => peek(c, k));
}

function scan(c: DataContext, a: string[]): Reply {
  if (!/^\d+$/.test(a[1])) return err('ERR invalid cursor');
  let match: RegExp | null = null;
  let count = 10;
  let type: string | null = null;
  for (let i = 2; i < a.length; i += 2) {
    const o = a[i].toUpperCase();
    if (a[i + 1] === undefined) return err(SYNTAX);
    if (o === 'MATCH') match = globRegex(a[i + 1]);
    else if (o === 'COUNT') count = toInt(a[i + 1]);
    else if (o === 'TYPE') type = a[i + 1].toLowerCase();
    else return err(SYNTAX);
  }
  if (count < 1) return err(SYNTAX);
  const all = keysOf(c);
  const from = Number(a[1]);
  const page = all.slice(from, from + count).filter((k) => (!match || match.test(k)) && (!type || dbOf(c.s, c.db)[k].t === type));
  return arr([bulk(from + count < all.length ? String(from + count) : '0'), bulks(page)]);
}

function object(c: DataContext, a: string[]): Reply {
  const sub = a[1].toUpperCase();
  if (!['ENCODING', 'IDLETIME', 'FREQ', 'REFCOUNT'].includes(sub)) return err(`ERR unknown subcommand '${a[1]}'. Try OBJECT HELP.`);
  if (a.length !== 3) return err(`ERR wrong number of arguments for 'object|${sub.toLowerCase()}' command`);
  const e = peek(c, a[2]);
  if (!e) return nil;
  const lfu = c.s.config['maxmemory-policy'].endsWith('lfu');
  const tail = 'Please note that when switching between policies at runtime LRU and LFU data will take some time to adjust.';
  if (sub === 'ENCODING') return bulk(encodingOf(e));
  if (sub === 'REFCOUNT') return int(1);
  if (sub === 'FREQ') return lfu ? int(e.f) : err(`ERR An LFU maxmemory policy is not selected, access frequency not tracked. ${tail}`);
  return lfu ? err(`ERR An LFU maxmemory policy is selected, idle time not tracked. ${tail}`) : int(Math.max(0, Math.floor((c.now - e.at) / 1000)));
}

const each = (a: string[], f: (k: string) => boolean): Reply => int(a.slice(1).filter(f).length);

export const DATA: Record<string, Def> = {
  get: { arity: 2, run: (c, a) => ((e) => (e ? bulk(stringOf(e)) : nil))(read(c, a[1], 'string')) },
  set: { arity: -3, write: true, grow: true, run: set },
  setnx: { arity: 3, write: true, grow: true, run: (c, a) => (peek(c, a[1]) ? int(0) : (setString(c, a[1], a[2]), int(1))) },
  setex: { arity: 4, write: true, grow: true, run: (c, a) => (setString(c, a[1], a[3], expiry(c, 'EX', a[2], 'setex')), ok) },
  psetex: { arity: 4, write: true, grow: true, run: (c, a) => (setString(c, a[1], a[3], expiry(c, 'PX', a[2], 'psetex')), ok) },
  getset: { arity: 3, write: true, grow: true, run: (c, a) => ((e) => (setString(c, a[1], a[2]), e))(((e) => (e ? bulk(stringOf(e)) : nil))(use(c, a[1], 'string'))) },
  getdel: { arity: 2, write: true, run: (c, a) => ((e) => (e ? (drop(c, a[1]), bulk(stringOf(e))) : nil))(read(c, a[1], 'string')) },
  getex: {
    arity: -2,
    write: true,
    run(c, a) {
      const o = a[2]?.toUpperCase();
      if (a.length > 4 || (o && o !== 'PERSIST' && (!['EX', 'PX', 'EXAT', 'PXAT'].includes(o) || a[3] === undefined))) return err(SYNTAX);
      const e = read(c, a[1], 'string');
      if (!e) return nil;
      if (o === 'PERSIST') delete e.px;
      else if (o) e.px = expiry(c, o, a[3], 'getex');
      if (o) store(c, a[1], e);
      return bulk(stringOf(e));
    },
  },
  mget: { arity: -2, run: (c, a) => arr(a.slice(1).map((k) => ((e) => (e?.t === 'string' ? bulk(stringOf(e)) : nil))(read(c, k)))) },
  mset: {
    arity: -3,
    write: true,
    grow: true,
    run(c, a) {
      if (a.length % 2 === 0) return err("ERR wrong number of arguments for 'mset' command");
      for (let i = 1; i < a.length; i += 2) setString(c, a[i], a[i + 1]);
      return ok;
    },
  },
  append: { arity: 3, write: true, grow: true, run: (c, a) => ((e) => ((v) => (setString(c, a[1], v, e?.px), int(byteLength(v))))((e ? stringOf(e) : '') + a[2]))(use(c, a[1], 'string')) },
  strlen: { arity: 2, run: (c, a) => ((e) => int(e ? stringLength(e) : 0))(read(c, a[1], 'string')) },
  getrange: { arity: 4, run: (c, a) => bulk(range([...((e) => (e ? stringOf(e) : ''))(read(c, a[1], 'string'))], toInt(a[2]), toInt(a[3])).join('')) },
  incr: { arity: 2, write: true, grow: true, run: (c, a) => incr(c, a[1], 1) },
  decr: { arity: 2, write: true, grow: true, run: (c, a) => incr(c, a[1], -1) },
  incrby: { arity: 3, write: true, grow: true, run: (c, a) => incr(c, a[1], toInt(a[2])) },
  decrby: { arity: 3, write: true, grow: true, run: (c, a) => incr(c, a[1], -toInt(a[2])) },
  incrbyfloat: { arity: 3, write: true, grow: true, run: (c, a) => ((e) => ((v) => (setString(c, a[1], v, e?.px), bulk(v)))(number(Number(((e ? toFloat(stringOf(e)) : 0) + toFloat(a[2])).toFixed(12)))))(use(c, a[1], 'string')) },

  del: { arity: -2, write: true, run: (c, a) => each(a, (k) => !!peek(c, k) && drop(c, k)) },
  unlink: { arity: -2, write: true, run: (c, a) => each(a, (k) => !!peek(c, k) && drop(c, k)) },
  exists: { arity: -2, run: (c, a) => each(a, (k) => !!read(c, k)) },
  touch: { arity: -2, run: (c, a) => each(a, (k) => !!use(c, k)) },
  type: { arity: 2, run: (c, a) => ({ k: 'status', v: peek(c, a[1])?.t ?? 'none' }) },
  expire: { arity: -3, write: true, run: (c, a) => expireAt(c, a, c.now + toInt(a[2]) * 1000) },
  pexpire: { arity: -3, write: true, run: (c, a) => expireAt(c, a, c.now + toInt(a[2])) },
  expireat: { arity: -3, write: true, run: (c, a) => expireAt(c, a, toInt(a[2]) * 1000) },
  pexpireat: { arity: -3, write: true, run: (c, a) => expireAt(c, a, toInt(a[2])) },
  ttl: { arity: 2, run: (c, a) => ((t) => int(t < 0 ? t : Math.round(t / 1000)))(ttl(c, a[1])) },
  pttl: { arity: 2, run: (c, a) => int(ttl(c, a[1])) },
  persist: { arity: 2, write: true, run: (c, a) => ((e) => (e?.px === undefined ? int(0) : (delete e.px, store(c, a[1], e), int(1))))(peek(c, a[1])) },
  keys: { arity: 2, run: (c, a) => bulks(keysOf(c).filter(((re) => (k: string) => re.test(k))(globRegex(a[1])))) },
  scan: { arity: -2, run: scan },
  dbsize: { arity: 1, run: (c) => int(keysOf(c).length) },
  randomkey: { arity: 1, run: (c) => ((k) => (k.length ? bulk(k[Math.floor(c.now / 1000) % k.length]) : nil))(keysOf(c)) },
  rename: {
    arity: 3,
    write: true,
    run(c, a) {
      const e = peek(c, a[1]);
      if (!e) return err('ERR no such key');
      drop(c, a[1]);
      store(c, a[2], e);
      return ok;
    },
  },
  object: { arity: -2, run: object },
  memory: {
    arity: -2,
    run(c, a) {
      if (a[1].toUpperCase() !== 'USAGE') return err(`ERR unknown subcommand '${a[1]}'. Try MEMORY HELP.`);
      if (a.length < 3) return err("ERR wrong number of arguments for 'memory|usage' command");
      const e = peek(c, a[2]);
      return e ? int(memoryOf(a[2], e)) : nil;
    },
  },

  lpush: { arity: -3, write: true, grow: true, run: (c, a) => push(c, a, true) },
  rpush: { arity: -3, write: true, grow: true, run: (c, a) => push(c, a, false) },
  lpop: { arity: -2, write: true, run: (c, a) => pop(c, a, true) },
  rpop: { arity: -2, write: true, run: (c, a) => pop(c, a, false) },
  llen: { arity: 2, run: (c, a) => int(read(c, a[1], 'list')?.l!.length ?? 0) },
  lrange: { arity: 4, run: (c, a) => ((from, to) => bulks(range(read(c, a[1], 'list')?.l ?? [], from, to)))(toInt(a[2]), toInt(a[3])) },
  lindex: { arity: 3, run: (c, a) => ((i) => ((l) => ((v) => (v === undefined ? nil : bulk(v)))(l[i < 0 ? l.length + i : i]))(read(c, a[1], 'list')?.l ?? []))(toInt(a[2])) },
  ltrim: { arity: 4, write: true, run: (c, a) => ((from, to) => ((e) => (e && ((e.l = range(e.l!, from, to)), change(c, a[1], e)), ok))(use(c, a[1], 'list')))(toInt(a[2]), toInt(a[3])) },
  lrem: {
    arity: 4,
    write: true,
    run(c, a) {
      const n = toInt(a[2]);
      const e = use(c, a[1], 'list');
      if (!e) return int(0);
      const l = n < 0 ? [...e.l!].reverse() : [...e.l!];
      let left = n === 0 ? Infinity : Math.abs(n);
      const kept = l.filter((v) => v !== a[3] || left-- <= 0);
      const removed = l.length - kept.length;
      e.l = n < 0 ? kept.reverse() : kept;
      change(c, a[1], e);
      return int(removed);
    },
  },

  hset: {
    arity: -4,
    write: true,
    grow: true,
    run(c, a) {
      if (a.length % 2) return err("ERR wrong number of arguments for 'hset' command");
      const e = collection(c, a[1], 'hash');
      let added = 0;
      for (let i = 2; i < a.length; i += 2) {
        if (!Object.hasOwn(e.h!, a[i])) added++;
        e.h![a[i]] = a[i + 1];
      }
      change(c, a[1], e);
      return int(added);
    },
  },
  hget: { arity: 3, run: (c, a) => ((h) => (h && Object.hasOwn(h, a[2]) ? bulk(h[a[2]]) : nil))(read(c, a[1], 'hash')?.h) },
  hmget: { arity: -3, run: (c, a) => ((h) => arr(a.slice(2).map((f) => (h && Object.hasOwn(h, f) ? bulk(h[f]) : nil))))(read(c, a[1], 'hash')?.h) },
  hgetall: { arity: 2, run: (c, a) => bulks(Object.entries(read(c, a[1], 'hash')?.h ?? {}).flat()) },
  hkeys: { arity: 2, run: (c, a) => bulks(Object.keys(read(c, a[1], 'hash')?.h ?? {})) },
  hvals: { arity: 2, run: (c, a) => bulks(Object.values(read(c, a[1], 'hash')?.h ?? {})) },
  hlen: { arity: 2, run: (c, a) => int(Object.keys(read(c, a[1], 'hash')?.h ?? {}).length) },
  hexists: { arity: 3, run: (c, a) => int(Object.hasOwn(read(c, a[1], 'hash')?.h ?? {}, a[2]) ? 1 : 0) },
  hdel: {
    arity: -3,
    write: true,
    run(c, a) {
      const e = use(c, a[1], 'hash');
      if (!e) return int(0);
      const gone = a.slice(2).filter((f) => Object.hasOwn(e.h!, f) && delete e.h![f]);
      change(c, a[1], e);
      return int(gone.length);
    },
  },
  hincrby: {
    arity: 4,
    write: true,
    grow: true,
    run(c, a) {
      const by = toInt(a[3]);
      const e = collection(c, a[1], 'hash');
      const old = e.h![a[2]] ?? '0';
      if (!/^-?\d+$/.test(old)) return err('ERR hash value is not an integer');
      e.h![a[2]] = String(Number(old) + by);
      change(c, a[1], e);
      return int(Number(e.h![a[2]]));
    },
  },

  sadd: {
    arity: -3,
    write: true,
    grow: true,
    run(c, a) {
      const e = collection(c, a[1], 'set');
      const fresh = [...new Set(a.slice(2))].filter((v) => !e.l!.includes(v));
      e.l!.push(...fresh);
      change(c, a[1], e);
      return int(fresh.length);
    },
  },
  srem: {
    arity: -3,
    write: true,
    run(c, a) {
      const e = use(c, a[1], 'set');
      if (!e) return int(0);
      const kept = e.l!.filter((v) => !a.slice(2).includes(v));
      const n = e.l!.length - kept.length;
      e.l = kept;
      change(c, a[1], e);
      return int(n);
    },
  },
  smembers: { arity: 2, run: (c, a) => bulks(read(c, a[1], 'set')?.l ?? []) },
  sismember: { arity: 3, run: (c, a) => int(read(c, a[1], 'set')?.l!.includes(a[2]) ? 1 : 0) },
  scard: { arity: 2, run: (c, a) => int(read(c, a[1], 'set')?.l!.length ?? 0) },

  zadd: { arity: -4, write: true, grow: true, run: zadd },
  zincrby: {
    arity: 4,
    write: true,
    grow: true,
    run(c, a) {
      const by = toFloat(a[2]);
      const e = collection(c, a[1], 'zset');
      e.z![a[3]] = (e.z![a[3]] ?? 0) + by;
      change(c, a[1], e);
      return bulk(number(e.z![a[3]]));
    },
  },
  zrange: { arity: -4, run: (c, a) => zrange(c, a, false) },
  zrevrange: { arity: -4, run: (c, a) => zrange(c, a, true) },
  zrangebyscore: { arity: -4, run: zrangeByScore },
  zscore: { arity: 3, run: (c, a) => ((z) => (z && Object.hasOwn(z, a[2]) ? bulk(number(z[a[2]])) : nil))(read(c, a[1], 'zset')?.z) },
  zcard: { arity: 2, run: (c, a) => int(Object.keys(read(c, a[1], 'zset')?.z ?? {}).length) },
  zrem: {
    arity: -3,
    write: true,
    run(c, a) {
      const e = use(c, a[1], 'zset');
      if (!e) return int(0);
      const gone = a.slice(2).filter((m) => Object.hasOwn(e.z!, m) && delete e.z![m]);
      change(c, a[1], e);
      return int(gone.length);
    },
  },
};
