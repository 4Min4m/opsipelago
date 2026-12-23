/** redis-server's life on a machine: reading redis.conf at start, stopping, and what happens while time passes. */
import { worldOf } from '../machines';
import { md5 } from '../ml/md5';
import { registerTick } from '../registry';
import { refreshProc } from '../state';
import type { Process, SimState } from '../state';
import { appStart, exitHooks } from '../systemd/hooks';
import { Systemd } from '../systemd/manager';
import { parseConf } from './config';
import { bindAddresses, dial, log, masterOf, portOf, processOf, redisMachines, running, UNIT } from './host';
import { residentMemory } from './info';
import { REDIS_CONF, REDIS_CONF_PATH } from './package';
import { blank, foldAof, loadData, newAof, respLength, rootVfs } from './persist';
import { bgsave, shutdownHook, snapshot } from './server';
import { use } from './commands';
import { dbOf, evict, expire, put, recount, usedMemory } from './store';
import type { RedisServer, RedisTraffic } from './types';

/** RedisServer.signal of a process the out-of-memory killer ended. */
const OOM = 137;

/** The directories and permissions the package's postinst sets. */
function prepare(m: SimState): void {
  const v = rootVfs(m);
  if (v.exists('/var/lib/redis') || !m.users.some((u) => u.name === 'redis')) return;
  for (const [dir, mode, group] of [['/etc/redis', 0o2770, 'redis'], ['/var/lib/redis', 0o750, 'redis'], ['/var/log/redis', 0o2750, 'adm']] as const) {
    if (!v.exists(dir)) v.mkdir(dir, { parents: true });
    v.chown(dir, 'redis', group);
    v.chmod(dir, mode);
  }
  if (!v.exists(REDIS_CONF_PATH)) v.writeFile(REDIS_CONF_PATH, REDIS_CONF);
  v.chown(REDIS_CONF_PATH, 'redis', 'redis');
  v.chmod(REDIS_CONF_PATH, 0o640);
}

appStart.redis = (m) => {
  prepare(m);
  const v = rootVfs(m);
  let file: string;
  try {
    const node = v.lookup(REDIS_CONF_PATH);
    if (node.owner !== 'redis' && !(node.mode & 0o004) && !(node.group === 'redis' && node.mode & 0o040)) throw new Error('denied');
    file = v.readFile(REDIS_CONF_PATH);
  } catch {
    return { error: [`Fatal error, can't open config file '${REDIS_CONF_PATH}': ${v.exists(REDIS_CONF_PATH) ? 'Permission denied' : 'No such file or directory'}`] };
  }
  const { config, error } = parseConf(file);
  if (error) return { error };
  if (!v.isDir(config.dir)) return { error: ['*** FATAL CONFIG FILE ERROR (Redis 7.0.15) ***', `Reading the configuration file, at line ${file.split('\n').findIndex((l) => /^\s*dir\s/.test(l)) + 1}`, `>>> 'dir ${config.dir}'`, 'No such file or directory'] };
  const pid = m.nextPid - 1;
  const port = Number(config.port);
  const who = { config, pid };
  log(m, who, ['# oO0OoO0OoO0Oo Redis is starting oO0OoO0OoO0Oo', `# Redis version=7.0.15, bits=64, commit=00000000, modified=0, pid=${pid}, just started`, '# Configuration loaded'], 'C');
  log(m, who, ['* monotonic clock: POSIX clock_gettime']);
  if (m.processes.some((p) => p.ports?.includes(port))) {
    log(m, who, [`# Warning: Could not create server TCP listening socket ${bindAddresses(config.bind)[0]}:${port}: bind: Address already in use`, `# Failed listening on port ${port} (TCP), aborting.`]);
    return { error: [] };
  }
  const old = m.redis;
  const id = (salt: string) => (md5(salt + m.hostname + m.clock) + md5(m.hostname + salt)).slice(0, 40);
  const s: RedisServer = { ...blank(config), startedAt: m.clock, lastSave: m.clock, runId: id('run'), pid, repl: { id: id('repl'), offset: 0 }, traffic: old?.traffic, rssKb: old?.rssKb };
  const loaded = loadData(m, config, m.clock);
  log(m, who, [
    `* Running mode=standalone, port=${port}.`,
    '# Server initialized',
    "# WARNING Memory overcommit must be enabled! Without it, a background save or replication may fail under low memory condition. Being disabled, it can can also cause failures without low memory condition, see https://github.com/jemalloc/jemalloc/issues/1328. To fix this issue add 'vm.overcommit_memory = 1' to /etc/sysctl.conf and then reboot or run the command 'sysctl vm.overcommit_memory=1' for this to take effect.",
    ...loaded.log,
  ]);
  if (loaded.failed) return { error: [] };
  s.dbs = loaded.dbs;
  recount(s);
  m.redis = s;
  if (loaded.createAof) {
    newAof(m, s);
    log(m, who, [`* Creating AOF base file ${config.appendfilename}.1.base.rdb on server start`, `* Creating AOF incr file ${config.appendfilename}.1.incr.aof on server start`]);
  }
  const master = masterOf(s);
  if (master) {
    s.repl.link = 'down';
    s.repl.since = m.clock;
  }
  log(m, who, ['* Ready to accept connections', ...(master ? [`* Connecting to MASTER ${master.host}:${master.port}`, '* MASTER <-> REPLICA sync started'] : [])]);
  return { ports: [port], bind: { [port]: bindAddresses(config.bind) }, log: [] };
};

/** The process ends on its own terms: save when save points are set (or asked to), flush the AOF. False: the save failed and it stays up. */
function leave(m: SimState, s: RedisServer, save = !!s.config.save): boolean {
  const lines: string[] = [];
  if (s.config.appendonly === 'yes') lines.push('* Calling fsync() on the AOF file.');
  if (save) {
    lines.push('* Saving the final RDB snapshot before exiting.');
    if (!snapshot(m, s)) {
      log(m, s, [...lines, '# Error trying to save the DB, can\'t exit.']);
      return false;
    }
    lines.push('* DB saved on disk');
  }
  log(m, s, [...lines, '* Removing the pid file.', '# Redis is now ready to exit, bye bye...']);
  return true;
}

/** SIGTERM (systemctl stop, kill) saves; SIGKILL leaves whatever was on disk. */
exitHooks.push((m, p, signal) => {
  const s = m.redis;
  if (!s || processOf(m) !== p) return;
  s.signal = signal;
  if (signal === 15 || signal === 2) {
    log(m, s, [`# ${signal === 15 ? 'Received SIGTERM' : 'Received SIGINT'} scheduling shutdown...`, '# User requested shutdown...']);
    leave(m, s);
  }
});

shutdownHook.run = (m, save) => {
  const s = m.redis!;
  if (!leave(m, s, save)) return false;
  s.signal = 0;
  const p = processOf(m);
  m.processes = m.processes.filter((x) => x !== p);
  return true;
};

/** systemd notices that the main process died and, with Restart=always, starts it again. */
function respawn(m: SimState): void {
  if (!m.systemd) return;
  const sd = new Systemd(m);
  const u = sd.load(UNIT);
  const rt = u?.runtime;
  if (!u || rt?.active !== 'active' || !rt.mainPid || m.processes.some((p) => p.pid === rt.mainPid)) return;
  const signal = m.redis?.signal;
  const killed = signal === 9 || signal === OOM;
  sd.log('systemd', 1, UNIT, `${UNIT}: Main process exited, code=${killed ? 'killed' : 'exited'}, status=${killed ? '9/KILL' : '0/SUCCESS'}`, killed ? 5 : 6);
  sd.log('systemd', 1, UNIT, killed ? `${UNIT}: Failed with result '${signal === OOM ? 'oom-kill' : 'signal'}'.` : `${UNIT}: Deactivated successfully.`, killed ? 4 : 6);
  const again = u.config.restart === 'always' || (killed && ['on-failure', 'on-abnormal'].includes(u.config.restart));
  const restarts = rt.restarts + 1;
  rt.active = again || !killed ? 'inactive' : 'failed';
  rt.sub = rt.active === 'failed' ? 'failed' : 'dead';
  rt.result = killed ? 'signal' : 'success';
  rt.mainPid = null;
  if (!again) return;
  sd.log('systemd', 1, UNIT, `${UNIT}: Scheduled restart job, restart counter is at ${restarts}.`);
  rt.restarts = restarts;
  sd.start(UNIT);
}

/** The seconds to live an application uses now: its own setting, or a VAR=value line of its env file. */
function ttlOf(m: SimState, t: RedisTraffic): number | undefined {
  if (!t.file) return t.ttl;
  const world = worldOf(m) ?? m;
  const app = t.from ? world.machines?.[t.from] : world;
  if (!app) return t.ttl;
  try {
    const line = [...rootVfs(app).readFile(t.file).matchAll(new RegExp(`^\\s*${t.var}=["']?(\\d+)`, 'gm'))].pop();
    return line && Number(line[1]) > 0 ? Number(line[1]) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * An application's requests since the last look, cache-aside: read a page, store it on a miss. At most two rounds over
 * its keys are played; more would end in the same state. Returns how many pages it stored.
 */
function traffic(m: SimState, s: RedisServer, t: RedisTraffic): number {
  const now = m.clock;
  const from = t.at ?? now;
  const due = Math.floor(((now - from) / 1000) * t.perSecond);
  if (due <= 0) {
    t.at ??= now;
    return 0;
  }
  t.at = from + (due / t.perSecond) * 1000;
  const n = Math.min(due, t.count * 2);
  // The dataset at which the machine has no memory left: the kernel kills the server there (see account).
  const full = m.perf ? ((m.perf.memTotalKb - m.perf.memUsedKb + (s.rssKb ?? 0)) * 1024 - 6_434_816) / 1.03 : Infinity;
  const ttl = ttlOf(m, t);
  const bytes = t.size + 200;
  let stored = 0;
  let next = ((t.next ?? 0) + due - n) % t.count;
  for (let i = 0; i < n; i++) {
    const at = Math.round(t.at - ((n - 1 - i) / t.perSecond) * 1000);
    const key = `${t.prefix}${next + 1}`;
    next = (next + 1) % t.count;
    s.stats.commands++;
    const c = { s, db: '0', now: at };
    if (use(c, key)) {
      s.stats.hits++;
      continue;
    }
    s.stats.misses++;
    if (Number(s.config.maxmemory) && !evict(s).fits) {
      s.stats.errors++;
      continue;
    }
    if (Number(s.config.maxmemory) && usedMemory(s) + bytes > Number(s.config.maxmemory)) evict(s, Math.min((n - i) * bytes, Number(s.config.maxmemory) / 20));
    put(s, dbOf(s, '0'), key, { t: 'string', s: `<html><!-- ${key} -->`, len: t.size, at, f: 5, mem: 0, ...(ttl ? { px: at + ttl * 1000 } : {}) });
    s.stats.commands++;
    stored++;
    s.peak = Math.max(s.peak, usedMemory(s));
    if (usedMemory(s) > full + 8192) {
      t.at = at;
      break;
    }
  }
  t.next = next;
  s.dirty += stored;
  s.writes += stored;
  return stored;
}

/** Copy the master's data to a replica, or notice that the master is gone. */
function replicate(m: SimState, s: RedisServer): void {
  const master = masterOf(s);
  if (!master) return;
  const d = dial(m, master.host, master.port);
  const src = d.ok ? d.server : undefined;
  const refused = !d.ok ? d.error : src!.config.requirepass && s.config.masterauth !== src!.config.requirepass ? 'NOAUTH' : d.remote && src!.config['protected-mode'] === 'yes' && !src!.config.requirepass ? 'DENIED' : '';
  if (refused) {
    if (s.repl.link === 'up' || s.repl.seen === undefined) {
      const lost = s.repl.link === 'up';
      log(m, s, [
        ...(lost ? ['# Connection with master lost.', '* Caching the disconnected master state.', `* Reconnecting to MASTER ${master.host}:${master.port}`, '* MASTER <-> REPLICA sync started'] : []),
        refused === 'NOAUTH' ? '# MASTER aborted replication with an error: NOAUTH Authentication required.' : refused === 'DENIED' ? '# Error reply to PING from master: \'-DENIED Redis is running in protected mode because protected mode is enabled and no password is set for the default user.\'' : `# Error condition on socket for SYNC: ${refused}`,
      ]);
      if (lost) s.repl.since = m.clock;
      s.repl.seen = '';
    }
    s.repl.link = 'down';
    return;
  }
  const from = d.ok ? d.machine : m;
  if (s.repl.link !== 'up') {
    const me = `${m.machine?.ip ?? '127.0.0.1'}:${portOf(s)}`;
    log(from, src!, [`* Replica ${me} asks for synchronization`, `* Full resync requested by replica ${me}`, '* Starting BGSAVE for SYNC with target: replicas sockets', `* Synchronization with replica ${me} succeeded`]);
    const n = Object.values(src!.dbs).reduce((k, db) => k + Object.keys(db).length, 0);
    log(m, s, ['* Non blocking connect for SYNC fired the event.', '* Master replied to PING, replication can continue...', `* Partial resynchronization not possible (no cached master)`, `* Full resync from master: ${src!.repl.id}:${src!.repl.offset}`, '* MASTER <-> REPLICA sync: receiving streamed RDB from master with EOF to disk', '* MASTER <-> REPLICA sync: Flushing old data', '* MASTER <-> REPLICA sync: Loading DB in memory', '* Loading RDB produced by version 7.0.15', `* Done loading RDB, keys loaded: ${n}, keys expired: 0.`, '* MASTER <-> REPLICA sync: Finished with success']);
    src!.stats.syncFull++;
    src!.repl.offset ||= 14;
    s.repl.link = 'up';
    s.repl.seen = '';
  }
  s.repl.id = src!.repl.id;
  s.repl.offset = src!.repl.offset;
  const seen = `${src!.runId}:${src!.writes}`;
  if (s.repl.seen === seen) return;
  s.repl.seen = seen;
  s.dbs = structuredClone(src!.dbs);
  recount(s);
  s.dirty++;
  s.writes++;
  if (s.config.appendonly === 'yes') foldAof(m, s);
}

/** The kernel's out-of-memory killer: redis is the largest process, so it goes. */
export function oomKill(m: SimState, p: Process, rssKb: number, at = m.clock): void {
  const sd = m.systemd ? new Systemd(m) : null;
  const clock = m.clock;
  m.clock = at;
  sd?.log('kernel', 0, '', `Out of memory: Killed process ${p.pid} (redis-server) total-vm:${rssKb + 61_440}kB, anon-rss:${rssKb}kB, file-rss:0kB, shmem-rss:0kB, UID:112 pgtables:${Math.round(rssKb / 480)}kB oom_score_adj:0`, 3);
  sd?.log('systemd', 1, UNIT, `${UNIT}: A process of this unit has been killed by the OOM killer.`, 5);
  m.clock = clock;
}

/** Keep the process list, free and /proc/meminfo in step with the data. */
function account(m: SimState, s: RedisServer): void {
  const p = processOf(m);
  if (!p) return;
  const rss = Math.round(residentMemory(s) / 1024);
  p.rss = rss;
  p.vsz = rss + 61_440;
  if (!m.perf) return;
  p.mem = Math.round((rss / m.perf.memTotalKb) * 1000) / 10;
  if (rss === s.rssKb) return;
  m.perf.memUsedKb += rss - (s.rssKb ?? 6_000);
  s.rssKb = rss;
  if (m.perf.memUsedKb > m.perf.memTotalKb) {
    oomKill(m, p, rss);
    s.signal = OOM;
    m.processes = m.processes.filter((x) => x !== p);
    respawn(m);
    if (running(m)) account(m, m.redis!);
    return;
  }
  m.perf.memBuffCacheKb = Math.min(m.perf.memBuffCacheKb, Math.max(0, m.perf.memTotalKb - m.perf.memUsedKb - 40_000));
  refreshProc(m);
}

/** The snapshot of the first save point that is due. */
function savePoint(m: SimState, s: RedisServer): void {
  const points = s.config.save.split(' ').map(Number);
  for (let i = 0; i + 1 < points.length; i += 2)
    if (s.dirty >= points[i + 1] && m.clock - s.lastSave >= points[i] * 1000) {
      log(m, s, [`* ${points[i + 1]} changes in ${points[i]} seconds. Saving...`]);
      bgsave(m, s);
      return;
    }
}

/** Bring one server up to its machine's clock. */
function advance(m: SimState): void {
  respawn(m);
  const s = running(m);
  if (!s) return;
  if (!s.config.replicaof) {
    let stored = 0;
    for (const t of s.traffic ?? []) stored += traffic(m, s, t);
    const gone = expire(s, m.clock).length + evict(s).gone.length;
    s.dirty += gone;
    s.writes += gone;
    if ((stored || gone) && s.config.appendonly === 'yes') foldAof(m, s);
    if (stored && s.repl.offset) s.repl.offset += stored * respLength(['SET', 'page', '']);
  }
  account(m, s);
  // The kernel may just have killed it: the new process has nothing to save yet.
  if (m.redis === s && running(m)) savePoint(m, s);
}

/** Every Redis server of the network, up to now: masters first, then the replicas that copy them. */
export function settleRedis(state: SimState): void {
  const all = redisMachines(state);
  if (!all.length) return;
  for (const m of all) m.clock = Math.max(m.clock, state.clock);
  for (const m of all) advance(m);
  for (const m of all) {
    const s = running(m);
    if (s) replicate(m, s);
  }
}

registerTick((state) => settleRedis(state));
