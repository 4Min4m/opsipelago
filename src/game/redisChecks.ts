/** Mission checks for Redis: keys and their expiry, what a restart would load, settings live and in redis.conf. */
import { findMachine } from '../sim/machines';
import { globRegex, normalize, parseConf, settingName } from '../sim/redis/config';
import { running } from '../sim/redis/host';
import { stringOf } from '../sim/redis/memory';
import { REDIS_CONF_PATH } from '../sim/redis/package';
import { loadData, rootVfs } from '../sim/redis/persist';
import type { SimState } from '../sim/state';
import type { Check } from './types';

export type RedisCheck = Extract<Check, { type: 'redisKey' | 'redisKeys' | 'redisConfig' }>;

/** redis.conf as the server would read it now; null when it is missing or broken. */
function onFile(m: SimState): Record<string, string> | null {
  try {
    const c = parseConf(rootVfs(m).readFile(REDIS_CONF_PATH));
    return c.error ? null : c.config;
  } catch {
    return null;
  }
}

export function evaluateRedis(check: RedisCheck, state: SimState): boolean {
  const m = findMachine(state, check.host);
  const s = m && running(m);
  if (!m || !s) return false;
  const live = (px?: number) => px === undefined || px > m.clock;
  if (check.type === 'redisConfig') {
    const file = onFile(m);
    const name = settingName(check.name);
    const norm = (v: string) => ((n) => ('value' in n ? n.value : v))(normalize(name, v));
    return [s.config, file ?? {}].every((c) => {
      const v = c[name];
      if (v === undefined) return false;
      return (!check.values || check.values.some((x) => norm(x) === v)) && (check.min === undefined || Number(v) >= Number(norm(check.min))) && (check.max === undefined || Number(v) <= Number(norm(check.max)));
    });
  }
  if (check.type === 'redisKeys') {
    const file = check.onDisk ? onFile(m) : null;
    if (check.onDisk && !file) return false;
    const db = (check.onDisk ? loadData(m, file!, m.clock).dbs : s.dbs)['0'] ?? {};
    const re = globRegex(check.pattern);
    const n = Object.entries(db).filter(([k, e]) => re.test(k) && live(e.px) && (!check.withoutTtl || e.px === undefined)).length;
    return n >= (check.min ?? (check.max === undefined ? 1 : 0)) && n <= (check.max ?? Infinity);
  }
  const db = s.dbs['0'] ?? {};
  const e = Object.hasOwn(db, check.key) && live(db[check.key].px) ? db[check.key] : undefined;
  if (check.exists === false) return !e;
  if (!e || (check.kind && e.t !== check.kind)) return false;
  if (check.field !== undefined && e.h?.[check.field] === undefined) return false;
  if (check.value !== undefined && (check.field !== undefined ? e.h![check.field] : stringOf(e)) !== check.value) return false;
  if (check.ttl === false) return e.px === undefined;
  if (check.ttl === undefined && check.ttlMin === undefined && check.ttlMax === undefined) return true;
  if (e.px === undefined) return false;
  const left = (e.px - m.clock) / 1000;
  return left >= (check.ttlMin ?? 0) && left <= (check.ttlMax ?? Infinity);
}

export function describeRedis(check: RedisCheck): string {
  if (check.type === 'redisConfig') return `\`${check.name}\` on ${check.host} should be ${check.values ? check.values.map((v) => v || '""').join(' or ') : [check.min && `at least ${check.min}`, check.max && `at most ${check.max}`].filter(Boolean).join(' and ')}, in the running server and in redis.conf`;
  if (check.type === 'redisKeys') {
    const what = `keys matching \`${check.pattern}\`${check.withoutTtl ? ' without an expiry' : ''}`;
    if (check.onDisk) return `a restart of Redis on ${check.host} should bring back ${check.min ?? 1}+ ${what}`;
    return check.max === 0 ? `there should be no ${what} on ${check.host}` : `there should be ${check.min ?? 1}+ ${what} on ${check.host}`;
  }
  if (check.exists === false) return `the key \`${check.key}\` on ${check.host} should be gone`;
  const value = check.value !== undefined ? ` with ${check.field ? `\`${check.field}\` = ` : ''}\`${check.value}\`` : '';
  const ttl = check.ttl === false ? ', without an expiry' : check.ttlMax !== undefined || check.ttlMin !== undefined ? `, expiring in ${check.ttlMin ? `${check.ttlMin} to ` : 'at most '}${check.ttlMax ?? '∞'} s` : check.ttl ? ', with an expiry' : '';
  return `the key \`${check.key}\` should exist on ${check.host}${check.kind ? ` as a ${check.kind}` : ''}${value}${ttl}`;
}
