/** A Redis 7.0 server as plain data (`SimState.redis`): its live settings, data and counters. */

export type RedisKind = 'string' | 'list' | 'hash' | 'set' | 'zset';

export interface RedisEntry {
  t: RedisKind;
  /** Strings: the text; with `len`, that text repeated up to `len` characters (big cached pages stay small in the save). */
  s?: string;
  len?: number;
  l?: string[];
  h?: Record<string, string>;
  z?: Record<string, number>;
  /** When it expires (ms since the epoch); absent = never. */
  px?: number;
  /** Last access (ms), for LRU and OBJECT IDLETIME. */
  at: number;
  /** Access frequency (LFU counter). */
  f: number;
  /** Its share of used_memory, in bytes, as last stored. */
  mem: number;
}

export type RedisDb = Record<string, RedisEntry>;

/** An application that keeps writing cache entries to the server while simulated time passes. */
export interface RedisTraffic {
  /** Keys are `<prefix><n>`, n running through 1..`count` again and again. */
  prefix: string;
  count: number;
  /** Bytes per value. */
  size: number;
  /** Writes per second (may be below 1). */
  perSecond: number;
  /** Seconds to live; absent = the application sets none. */
  ttl?: number;
  /** The machine the application runs on; it reads its TTL from `file` (a VAR=value line) before each write. */
  from?: string;
  file?: string;
  var?: string;
  /** Runtime: the next key number and when the application last wrote. */
  next?: number;
  at?: number;
}

export interface RedisServer {
  /** Settings in effect: redis.conf at start, then CONFIG SET. */
  config: Record<string, string>;
  dbs: Record<string, RedisDb>;
  startedAt: number;
  runId: string;
  pid: number;
  /** Sum of the entries' bytes (INFO's used_memory adds the server's own). */
  bytes: number;
  peak: number;
  /** Changes since the last save, and all changes ever (a replica compares it with what it copied). */
  dirty: number;
  writes: number;
  lastSave: number;
  saves: number;
  /** The last snapshot could not be written: writes are refused (MISCONF). */
  saveFailed?: boolean;
  aofRewrites: number;
  /** The database the AOF's last command ran in. */
  aofDb?: string;
  stats: { connections: number; commands: number; hits: number; misses: number; expired: number; evicted: number; errors: number; syncFull: number };
  repl: { id: string; id2?: string; offset: number; /** As a replica: whether the link to the master is up, since when, and the master's offset copied so far. */ link?: 'up' | 'down'; since?: number; seen?: string };
  nextClient: number;
  traffic?: RedisTraffic[];
  /** Resident memory already counted in the machine's memory figures (kB). */
  rssKb?: number;
  /** The signal that ended the last process (systemd restarts it unless it was stopped on purpose). */
  signal?: number;
}

export type Reply =
  | { k: 'status' | 'bulk' | 'err' | 'text'; v: string }
  | { k: 'int'; v: number }
  | { k: 'nil' }
  | { k: 'arr'; v: Reply[] };

export const ok: Reply = { k: 'status', v: 'OK' };
export const nil: Reply = { k: 'nil' };
export const int = (v: number): Reply => ({ k: 'int', v });
export const bulk = (v: string): Reply => ({ k: 'bulk', v });
export const err = (v: string): Reply => ({ k: 'err', v });
/** Text redis-cli prints as it is, even on a terminal (INFO, CLIENT LIST, MEMORY DOCTOR). */
export const text = (v: string): Reply => ({ k: 'text', v });
export const arr = (v: Reply[]): Reply => ({ k: 'arr', v });
export const bulks = (v: string[]): Reply => arr(v.map(bulk));
