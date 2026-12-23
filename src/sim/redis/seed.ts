/** A mission's starting Redis servers: settings, data, an application's traffic, past out-of-memory kills. */
import { findMachine } from '../machines';
import type { SimState } from '../state';
import { refreshProc } from '../state';
import { Systemd } from '../systemd/manager';
import { normalize, settingName, splitArgs } from './config';
import { processOf, UNIT } from './host';
import { oomKill, settleRedis } from './lifecycle';
import { REDIS_CONF_PATH } from './package';
import { foldAof, rootVfs } from './persist';
import { connect, execute, snapshot } from './server';
import { dbOf, put, recount } from './store';
import type { RedisTraffic } from './types';

export interface RedisSeed {
  /** A machine with the redis-server package. */
  host: string;
  /** redis.conf settings ("maxmemory": "64mb"); the server is restarted with them. */
  config?: Record<string, string>;
  /** Commands as in `redis-cli < file`, run on the server. */
  commands?: string[];
  /** Many similar keys, `<prefix>1` … `<prefix><count>`, last used `idle` seconds ago: strings of `size` bytes, or hashes with these `fields` (`{n}` = the key's number). */
  bulk?: { prefix: string; count: number; size?: number; fields?: Record<string, string>; ttl?: number; idle?: number }[];
  traffic?: RedisTraffic[];
  /** The machine's memory in MB. */
  memory?: number;
  /** The kernel killed redis-server for lack of memory this many hours ago (oldest first), and systemd restarted it. */
  oomKills?: number[];
}

/** Put a setting into redis.conf the way a person would: over its line, or under the comment about it. */
export function editConf(text: string, name: string, value: string): string {
  const lines = text.split('\n');
  const line = `${name} ${value === '' ? '""' : value}`;
  const own = lines.findIndex((l) => new RegExp(`^${name}\\s`).test(l));
  if (own >= 0) {
    const out = lines.filter((l, i) => i === own || !new RegExp(`^${name}\\s`).test(l));
    out[own] = line;
    return out.join('\n');
  }
  const hint = lines.findIndex((l) => new RegExp(`^#\\s*${name}\\s`).test(l));
  if (hint >= 0) lines.splice(hint, 1, line);
  else lines.splice(lines[lines.length - 1] === '' ? lines.length - 1 : lines.length, 0, line);
  return lines.join('\n');
}

export function seedRedis(world: SimState, seed: RedisSeed): void {
  const m = findMachine(world, seed.host);
  if (!m) throw new Error(`redis seed: no machine "${seed.host}"`);
  const v = rootVfs(m);
  if (!m.redis) throw new Error(`redis seed: redis-server is not installed on "${seed.host}"`);
  if (seed.memory && m.perf) {
    m.perf.memTotalKb = seed.memory * 1024 - 84_000;
    m.perf.memUsedKb = 310_000;
    m.perf.memBuffCacheKb = 420_000;
    m.perf.swapTotalKb = 0;
    m.perf.swapUsedKb = 0;
    refreshProc(m);
  }
  if (seed.config) {
    let conf = v.readFile(REDIS_CONF_PATH);
    for (const [k, value] of Object.entries(seed.config)) {
      const n = normalize(k, value);
      if ('error' in n) throw new Error(`redis seed: ${k}: ${n.error}`);
      conf = editConf(conf, settingName(k), value);
    }
    v.writeFile(REDIS_CONF_PATH, conf);
    const u = new Systemd(m).restart(UNIT);
    if (u?.runtime.active !== 'active') throw new Error(`redis seed: redis-server does not start on "${seed.host}"`);
  }
  const s = m.redis;
  for (const b of seed.bulk ?? [])
    for (let i = 1; i <= b.count; i++) {
      const at = m.clock - (b.idle ?? 0) * 1000 - (b.count - i) * 10;
      put(s, dbOf(s, '0'), `${b.prefix}${i}`, { ...(b.fields ? { t: 'hash' as const, h: Object.fromEntries(Object.entries(b.fields).map(([k, x]) => [k, x.replaceAll('{n}', String(i))])) } : { t: 'string' as const, s: `<html><!-- ${b.prefix}${i} -->`, len: b.size ?? 100 }), at, f: 5, mem: 0, ...(b.ttl ? { px: m.clock + b.ttl * 1000 } : {}) });
    }
  const r = connect(m, '127.0.0.1', Number(s.config.port));
  if (!r.ok) throw new Error(`redis seed: ${r.error}`);
  r.conn.authed = true;
  for (const line of seed.commands ?? []) {
    const reply = execute(r.conn, splitArgs(line) ?? []);
    if (reply.k === 'err') throw new Error(`redis seed: ${line}: ${reply.v}`);
  }
  recount(s);
  if (seed.traffic) s.traffic = structuredClone(seed.traffic);
  if (s.config.save) snapshot(m, s);
  if (s.config.appendonly === 'yes') foldAof(m, s);
  s.stats = { connections: 0, commands: 0, hits: 0, misses: 0, expired: 0, evicted: 0, errors: 0, syncFull: 0 };
  settleRedis(world);
  const p = processOf(m);
  if (seed.oomKills?.length && p && m.perf) {
    const sd = new Systemd(m);
    const clock = m.clock;
    const rt = sd.load(UNIT)!.runtime;
    // Its last start was after the last kill, not now.
    m.systemd!.journal = m.systemd!.journal.filter((e) => e.unit !== UNIT);
    seed.oomKills.forEach((hours, i) => {
      const at = clock - hours * 3_600_000;
      oomKill(m, { ...p, pid: p.pid - (seed.oomKills!.length - i) * 7 }, Math.round(m.perf!.memTotalKb * 0.86), at);
      m.clock = at;
      for (const [msg, prio] of [[`${UNIT}: Main process exited, code=killed, status=9/KILL`, 5], [`${UNIT}: Failed with result 'oom-kill'.`, 4], [`${UNIT}: Scheduled restart job, restart counter is at ${i + 1}.`, 6], [`Starting ${UNIT} - Advanced key-value store...`, 6], [`Started ${UNIT} - Advanced key-value store.`, 6]] as const) sd.log('systemd', 1, UNIT, msg, prio);
      rt.restarts = i + 1;
      rt.since = at;
      s.startedAt = at;
    });
    m.clock = clock;
    m.systemd!.journal.sort((a, b) => a.time - b.time);
  }
}
