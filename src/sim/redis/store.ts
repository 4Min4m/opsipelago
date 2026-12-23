/** The keyspace: reading and writing entries, expiry, the memory limit and eviction. */
import { memoryOf } from './memory';
import type { RedisDb, RedisEntry, RedisServer } from './types';

/** What the server itself uses before it holds a key (INFO's used_memory of an empty 7.0.15). */
export const BASE_MEMORY = 941_752;

export const dbOf = (s: RedisServer, n: string): RedisDb => (s.dbs[n] ??= {});

export function usedMemory(s: RedisServer): number {
  return BASE_MEMORY + s.bytes;
}

/** Store (or store again, after a change) an entry and account for its memory. */
export function put(s: RedisServer, db: RedisDb, key: string, e: RedisEntry): void {
  s.bytes -= Object.hasOwn(db, key) ? db[key].mem : 0;
  // MEMORY USAGE plus the hash table slots (and a second table entry for keys with a TTL).
  e.mem = memoryOf(key, e) + 8 + (e.px !== undefined ? 32 : 0);
  db[key] = e;
  s.bytes += e.mem;
}

export function remove(s: RedisServer, db: RedisDb, key: string): boolean {
  if (!Object.hasOwn(db, key)) return false;
  s.bytes -= db[key].mem;
  delete db[key];
  return true;
}

/** Count the bytes again from the entries (after loading or copying a dataset). */
export function recount(s: RedisServer): void {
  s.bytes = 0;
  for (const db of Object.values(s.dbs)) for (const e of Object.values(db)) s.bytes += e.mem;
  s.peak = Math.max(s.peak, usedMemory(s));
}

/** Drop expired keys; returns them (db, key). */
export function expire(s: RedisServer, now: number): [string, string][] {
  const gone: [string, string][] = [];
  for (const [n, db] of Object.entries(s.dbs))
    for (const [k, e] of Object.entries(db))
      if (e.px !== undefined && e.px <= now) {
        remove(s, db, k);
        gone.push([n, k]);
      }
  s.stats.expired += gone.length;
  return gone;
}

/** A stable pseudo-random number for a key (the *-random policies must give the same result when a mission is replayed). */
function scatter(key: string, salt: number): number {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  return h >>> 0;
}

/**
 * Make room under maxmemory by the configured policy. Redis samples a few keys and evicts the best of them; here the
 * best of all keys goes first. Returns the evicted keys and whether the server is under its limit now. `room` frees that many bytes more, for
 * the writes that follow in the same batch.
 */
export function evict(s: RedisServer, room = 0): { gone: [string, string][]; fits: boolean } {
  const limit = Number(s.config.maxmemory);
  const gone: [string, string][] = [];
  if (!limit || usedMemory(s) <= limit) return { gone, fits: true };
  const policy = s.config['maxmemory-policy'];
  if (policy === 'noeviction') return { gone, fits: false };
  const [scope, how] = policy.split('-');
  const rows: { db: string; key: string; rank: number }[] = [];
  for (const [n, db] of Object.entries(s.dbs))
    for (const [key, e] of Object.entries(db)) {
      if (scope === 'volatile' && e.px === undefined) continue;
      rows.push({ db: n, key, rank: how === 'ttl' ? e.px! : how === 'lru' ? e.at : how === 'lfu' ? e.f * 1e14 + e.at : scatter(key, s.stats.evicted) });
    }
  rows.sort((a, b) => a.rank - b.rank);
  for (const r of rows) {
    if (usedMemory(s) <= limit - room) break;
    remove(s, s.dbs[r.db], r.key);
    gone.push([r.db, r.key]);
  }
  s.stats.evicted += gone.length;
  return { gone, fits: usedMemory(s) <= limit };
}
