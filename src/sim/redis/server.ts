/** One client connection to a Redis server: authentication, the server commands, and what every write leads to. */
import type { SimState } from '../state';
import { Vfs } from '../vfs/vfs';
import { DATA, RedisError, toInt } from './commands';
import { globRegex, isImmutable, isProtected, isSetting, normalize, rewriteConf, settingName, settingNames } from './config';
import { bindAddresses, Dialed, dial, log, masterOf, portOf, processOf, replicasOf } from './host';
import { info } from './info';
import { REDIS_CONF_PATH } from './package';
import { appendAof, newAof, respLength, saveRdb } from './persist';
import { evict, usedMemory } from './store';
import { arr, bulk, bulks, err, int, nil, ok, RedisServer, Reply, text } from './types';

export interface Conn {
  /** The machine the server runs on, and the server. */
  m: SimState;
  s: RedisServer;
  db: string;
  authed: boolean;
  id: number;
  name: string;
  from: string;
  remote: boolean;
  /** The server ended the connection (QUIT, SHUTDOWN, protected mode). */
  closed?: boolean;
}

const DENIED =
  '-DENIED Redis is running in protected mode because protected mode is enabled and no password is set for the default user. In this mode connections are only accepted from the loopback interface. If you want to connect from external computers to Redis you may adopt one of the following solutions: 1) Just disable protected mode sending the command \'CONFIG SET protected-mode no\' from the loopback interface by connecting to Redis from the same host the server is running, however MAKE SURE Redis is not publicly accessible from internet if you do so. Use CONFIG REWRITE to make this change permanent. 2) Alternatively you can just disable the protected mode by editing the Redis configuration file, and setting the protected mode option to \'no\', and then restarting the server. 3) If you started the server manually just for testing, restart it with the \'--protected-mode no\' option. 4) Setup a an authentication password for the default user. NOTE: You only need to do one of the above things in order for the server to start accepting connections from the outside.'.slice(1);

/** Connect like a client library: the TCP connection, then a session with the default user. */
export function connect(client: SimState, host: string, port: number): { ok: true; conn: Conn } | Extract<Dialed, { ok: false }> {
  const d = dial(client, host, port);
  if (!d.ok) return d;
  d.server.stats.connections++;
  return { ok: true, conn: { m: d.machine, s: d.server, db: '0', authed: !d.server.config.requirepass, id: d.server.nextClient++, name: '', from: d.from, remote: d.remote } };
}

/** Commands of the real server that this one doesn't have. */
const MISSING = new Set(
  'subscribe psubscribe publish monitor multi exec discard watch eval evalsha script function xadd xread xrange xlen setbit getbit bitcount pfadd pfcount geoadd geosearch cluster sentinel migrate dump restore copy move sort sscan hscan zscan blpop brpop lmove rpoplpush sinter sunion sdiff spop srandmember zpopmin zpopmax zrank zcount hello reset failover module swapdb latency setrange msetnx linsert lset lpos lpushx rpushx hsetnx hincrbyfloat hstrlen hrandfield smove zremrangebyrank zremrangebyscore zrevrangebyscore expiretime pexpiretime'.split(' '),
);

const arity = (name: string) => err(`ERR wrong number of arguments for '${name}' command`);
const unknownSub = (name: string, sub: string) => err(`ERR unknown subcommand '${sub}'. Try ${name.toUpperCase()} HELP.`);

function configGet(s: RedisServer, patterns: string[]): Reply {
  const res = patterns.map((p) => globRegex(p, 'i'));
  return bulks(settingNames().filter((n) => res.some((re) => re.test(n))).flatMap((n) => [n, s.config[n]]));
}

function configSet(c: Conn, a: string[]): Reply {
  if (a.length < 4 || a.length % 2) return arity('config|set');
  const next: Record<string, string> = {};
  for (let i = 2; i < a.length; i += 2) {
    const name = settingName(a[i]);
    const fail = (why: string) => err(`ERR CONFIG SET failed (possibly related to argument '${a[i]}') - ${why}`);
    if (!isSetting(name)) return err(`ERR Unknown option or number of arguments for CONFIG SET - '${a[i]}'`);
    if (isImmutable(name)) return fail("can't set immutable config");
    if (isProtected(name)) return fail("can't set protected config");
    if (name in next) return fail('duplicate parameter');
    const n = normalize(name, a[i + 1]);
    if ('error' in n) return fail(n.error);
    next[name] = n.value;
  }
  const { m, s } = c;
  const before = { ...s.config };
  Object.assign(s.config, next);
  if (next.maxmemory !== undefined && Number(next.maxmemory) && usedMemory(s) > Number(next.maxmemory))
    log(m, s, [`# WARNING: the new maxmemory value set via CONFIG SET (${next.maxmemory}) is smaller than the current memory usage (${usedMemory(s)}). This will result in key eviction and/or the inability to accept new write commands depending on the maxmemory-policy.`]);
  if (next.appendonly === 'yes' && before.appendonly !== 'yes') {
    log(m, s, ['* Background append only file rewriting started by pid ' + m.nextPid++, '* Background AOF rewrite finished successfully']);
    newAof(m, s);
    s.aofRewrites++;
  }
  if (next.port !== undefined || next.bind !== undefined) {
    const p = processOf(m);
    if (p) {
      p.ports = [portOf(s)];
      p.bind = { [portOf(s)]: bindAddresses(s.config.bind) };
    }
  }
  return ok;
}

function configRewrite(c: Conn): Reply {
  const v = new Vfs(c.m.fs, { name: 'redis', groups: ['redis'] }, () => c.m.clock);
  try {
    v.writeFile(REDIS_CONF_PATH, rewriteConf(v.readFile(REDIS_CONF_PATH), c.s.config));
  } catch {
    log(c.m, c.s, ['# CONFIG REWRITE failed: Permission denied']);
    return err('ERR Rewriting config file: Permission denied');
  }
  log(c.m, c.s, ['# CONFIG REWRITE executed with success.']);
  return ok;
}

/** Write the snapshot now (SAVE, BGSAVE, a save point, FLUSHALL, a clean shutdown). */
export function snapshot(m: SimState, s: RedisServer): boolean {
  s.lastSave = m.clock;
  s.saveFailed = !saveRdb(m, s);
  if (s.saveFailed) return false;
  s.saves++;
  s.dirty = 0;
  return true;
}

export function bgsave(m: SimState, s: RedisServer): boolean {
  const child = m.nextPid++;
  log(m, s, [`* Background saving started by pid ${child}`]);
  const done = snapshot(m, s);
  log(m, { ...s, pid: child }, done ? ['* DB saved on disk', '* Fork CoW for RDB: current 0 MB, peak 0 MB, average 0 MB'] : [`# Failed opening the temp RDB file temp-${child}.rdb (in server root dir ${s.config.dir}) for saving: No such file or directory`], 'C');
  log(m, s, [done ? '* Background saving terminated with success' : '# Background saving error']);
  return done;
}

const client = (c: Conn) => `addr=${c.from}:${40000 + ((c.id * 7919) % 20000)}`;

function clientList(c: Conn, cmd: string): string {
  const line = (id: number, addr: string, name: string, flags: string, last: string) =>
    `id=${id} ${addr} laddr=${c.remote ? c.m.machine?.ip ?? '0.0.0.0' : '127.0.0.1'}:${c.s.config.port} fd=${id + 5} name=${name} age=0 idle=0 flags=${flags} db=${c.db} sub=0 psub=0 ssub=0 multi=-1 qbuf=26 qbuf-free=20448 argv-mem=10 multi-mem=0 rbs=16384 rbp=16384 obl=0 oll=0 omem=0 tot-mem=37658 events=r cmd=${last} user=default redir=-1 resp=2\n`;
  return replicasOf(c.m).map((r, i) => line(100 + i, `addr=${r.ip}:4${1000 + i}`, '', 'S', 'replconf')).join('') + line(c.id, client(c), c.name, 'N', cmd);
}

function replicaOf(c: Conn, a: string[]): Reply {
  if (a.length !== 3) return arity(a[0].toLowerCase());
  const { m, s } = c;
  const who = `id=${c.id} ${client(c)} cmd=${a[0].toLowerCase()}`;
  if (a[1].toLowerCase() === 'no' && a[2].toLowerCase() === 'one') {
    if (s.config.replicaof) {
      s.repl.id2 = s.repl.id;
      s.repl.id = s.repl.id.slice(20) + s.repl.id.slice(0, 20);
      s.config.replicaof = '';
      log(m, s, ['* Discarding previously cached master state.', `* MASTER MODE enabled (user request from '${who}')`]);
    }
    delete s.repl.link;
    delete s.repl.seen;
    return ok;
  }
  if (!/^\d+$/.test(a[2]) || Number(a[2]) > 65535) return err('ERR Invalid master port');
  const to = `${a[1]} ${Number(a[2])}`;
  if (s.config.replicaof === to) return { k: 'status', v: 'OK Already connected to specified master' };
  s.config.replicaof = to;
  s.repl.link = 'down';
  s.repl.since = m.clock;
  delete s.repl.seen;
  log(m, s, [`* Connecting to MASTER ${a[1]}:${a[2]}`, '* MASTER <-> REPLICA sync started', `* REPLICAOF ${a[1]}:${a[2]} enabled (user request from '${who}')`]);
  return ok;
}

function role(c: Conn): Reply {
  const { m, s } = c;
  const master = masterOf(s);
  if (master) return arr([bulk('slave'), bulk(master.host), int(master.port), bulk(s.repl.link === 'up' ? 'connected' : 'connect'), int(s.repl.link === 'up' ? s.repl.offset : -1)]);
  return arr([bulk('master'), int(s.repl.offset), arr(replicasOf(m).map((r) => bulks([r.ip, String(r.port), String(r.server.repl.offset)])))]);
}

/** MEMORY DOCTOR has three answers here: next to empty, a high peak, all fine. */
function doctor(s: RedisServer): string {
  if (usedMemory(s) < 5 * 1024 * 1024) return "Hi Sam, this instance is empty or is using very little memory, my issues detector can't be used in these conditions. Please, leave for your mission on Earth and fill it with some data. The new Sam and I will be back to our programming as soon as I finished rebooting.";
  if (s.peak > usedMemory(s) * 1.5)
    return 'Sam, I detected a few issues in this Redis instance memory implants:\n\n * Peak memory: In the past this instance used more than 150% the memory that is currently using. The allocator is normally not able to release memory after a peak, so you can expect to see a big fragmentation ratio, however this is actually harmless and is only due to the memory peak, and if the Redis instance Resident Set Size (RSS) is currently bigger than expected, the memory will be used as soon as you fill the Redis instance with more data. If the memory peak was only occasional and you want to try to reclaim memory, please try the MEMORY PURGE command, otherwise the only other option is to shutdown and restart the instance.\n\nI\'m here to keep you safe, Sam. I want to help you.\n';
  return 'Hi Sam, I can\'t find any memory issue in your instance. I can only account for what occurs on this base.\n';
}

/** Ends the server process (SHUTDOWN): set by the lifecycle, which knows systemd. */
export const shutdownHook: { run?: (m: SimState, save?: boolean) => boolean } = {};

type ServerCommand = (c: Conn, a: string[]) => Reply;

const SERVER: Record<string, { arity: number; run: ServerCommand }> = {
  ping: { arity: -1, run: (_c, a) => (a.length > 2 ? arity('ping') : a[1] !== undefined ? bulk(a[1]) : { k: 'status', v: 'PONG' }) },
  echo: { arity: 2, run: (_c, a) => bulk(a[1]) },
  quit: { arity: -1, run: (c) => ((c.closed = true), ok) },
  select: {
    arity: 2,
    run(c, a) {
      const n = toInt(a[1]);
      if (n < 0 || n >= Number(c.s.config.databases)) return err('ERR DB index is out of range');
      c.db = String(n);
      return ok;
    },
  },
  auth: {
    arity: -2,
    run(c, a) {
      if (a.length > 3) return err('ERR syntax error');
      const pass = c.s.config.requirepass;
      if (a.length === 2 && !pass) return err('ERR AUTH <password> called without any password configured for the default user. Are you sure your configuration is correct?');
      if ((a.length === 3 && a[1] !== 'default') || (pass && a[a.length - 1] !== pass)) return err('WRONGPASS invalid username-password pair or user is disabled.');
      c.authed = true;
      return ok;
    },
  },
  info: { arity: -1, run: (c, a) => (a.some((x) => /^(commandstats|latencystats)$/i.test(x)) ? err(`opsipelago: INFO ${a[1]} is not simulated`) : text(info(c.m, c.s, a.slice(1)))) },
  config: {
    arity: -2,
    run(c, a) {
      const sub = a[1].toLowerCase();
      if (sub === 'get') return a.length < 3 ? arity('config|get') : configGet(c.s, a.slice(2));
      if (sub === 'set') return configSet(c, a);
      if (sub === 'rewrite') return a.length === 2 ? configRewrite(c) : arity('config|rewrite');
      if (sub === 'resetstat') {
        c.s.stats = { connections: 0, commands: 0, hits: 0, misses: 0, expired: 0, evicted: 0, errors: 0, syncFull: 0 };
        return ok;
      }
      return unknownSub('config', a[1]);
    },
  },
  save: { arity: 1, run: (c) => (snapshot(c.m, c.s) ? (log(c.m, c.s, ['* DB saved on disk']), ok) : err('ERR')) },
  bgsave: { arity: -1, run: (c) => (bgsave(c.m, c.s), { k: 'status', v: 'Background saving started' }) },
  lastsave: { arity: 1, run: (c) => int(Math.floor(c.s.lastSave / 1000)) },
  bgrewriteaof: {
    arity: 1,
    run(c) {
      const { m, s } = c;
      log(m, s, [`* Background append only file rewriting started by pid ${m.nextPid++}`, '* Background AOF rewrite terminated with success', '* Background AOF rewrite finished successfully']);
      if (s.config.appendonly === 'yes') newAof(m, s);
      s.aofRewrites++;
      return { k: 'status', v: 'Background append only file rewriting started' };
    },
  },
  shutdown: {
    arity: -1,
    run(c, a) {
      const how = a[1]?.toLowerCase();
      if (a.length > 2 || (how && !['save', 'nosave', 'now', 'force'].includes(how))) return err('ERR syntax error');
      log(c.m, c.s, ['# User requested shutdown...']);
      if (!shutdownHook.run!(c.m, how === 'save' ? true : how === 'nosave' ? false : undefined)) return err('ERR Errors trying to SHUTDOWN. Check logs.');
      c.closed = true;
      return text('');
    },
  },
  replicaof: { arity: -1, run: replicaOf },
  slaveof: { arity: -1, run: replicaOf },
  role: { arity: 1, run: role },
  wait: { arity: 3, run: (c, a) => (toInt(a[1]), toInt(a[2]), int(replicasOf(c.m).length)) },
  client: {
    arity: -2,
    run(c, a) {
      const sub = a[1].toLowerCase();
      if (sub === 'id') return int(c.id);
      if (sub === 'getname') return c.name ? bulk(c.name) : nil;
      if (sub === 'list' || sub === 'info') return text(sub === 'info' ? clientList(c, 'client|info').split('\n').slice(-2).join('\n') : clientList(c, 'client|list'));
      if (sub === 'setname') {
        if (a.length !== 3) return arity('client|setname');
        if (/[^!-~]/.test(a[2])) return err('ERR Client names cannot contain spaces, newlines or special characters.');
        c.name = a[2];
        return ok;
      }
      return ['kill', 'pause', 'unpause', 'reply', 'tracking', 'no-evict'].includes(sub) ? err(`opsipelago: CLIENT ${a[1].toUpperCase()} is not simulated`) : unknownSub('client', a[1]);
    },
  },
  slowlog: {
    arity: -2,
    run: (_c, a) => (/^get$/i.test(a[1]) ? arr([]) : /^len$/i.test(a[1]) ? int(0) : /^reset$/i.test(a[1]) ? ok : unknownSub('slowlog', a[1])),
  },
  time: { arity: 1, run: (c) => bulks([String(Math.floor(c.m.clock / 1000)), String((c.m.clock % 1000) * 1000)]) },
  acl: { arity: -2, run: (c, a) => (/^whoami$/i.test(a[1]) ? bulk('default') : /^list$/i.test(a[1]) ? bulks([`user default on ${c.s.config.requirepass ? 'sanitize-payload #…' : 'nopass'} ~* &* +@all`]) : err(`opsipelago: ACL ${a[1].toUpperCase()} is not simulated (only WHOAMI and LIST)`)) },
  command: { arity: -1, run: (_c, a) => (/^count$/i.test(a[1] ?? '') ? int(240) : err('opsipelago: only COMMAND COUNT is simulated')) },
  debug: { arity: -2, run: () => err('ERR DEBUG command not allowed. If the enable-debug-command option is set to "local", you can run it from a local connection, otherwise you need to set this option in the configuration file, and then restart the server.') },
};

/** Commands that report a change even when they return 0 (HSET on an existing field...). */
const ALWAYS = new Set(['hset', 'zadd', 'ltrim', 'hincrby', 'zincrby', 'incr', 'decr', 'incrby', 'decrby']);
const EXPIRES = new Set(['expire', 'pexpire', 'expireat', 'pexpireat', 'getex']);

/** The command as the AOF and replicas get it: absolute expiry times instead of relative ones. */
function propagated(c: Conn, name: string, a: string[]): string[] {
  const e = c.s.dbs[c.db]?.[a[1]];
  if (EXPIRES.has(name)) return !e ? ['DEL', a[1]] : e.px === undefined ? ['PERSIST', a[1]] : ['PEXPIREAT', a[1], String(e.px)];
  if (['set', 'setex', 'psetex'].includes(name)) return ['SET', a[1], name === 'set' ? a[2] : a[3], ...(e?.px !== undefined ? ['PXAT', String(e.px)] : [])];
  return a;
}

/** Record a change: the save points' counter, the AOF, the replication stream. */
export function changed(m: SimState, s: RedisServer, db: string, argv: string[], n = 1): void {
  s.dirty += n;
  s.writes += n;
  if (s.config.appendonly === 'yes') appendAof(m, s, db, argv);
  if (replicasOf(m).length) s.repl.offset += respLength(argv);
}

function flush(c: Conn, a: string[], every: boolean): Reply {
  if (a.length > 2 || (a[1] && !/^(a?sync)$/i.test(a[1]))) return err('ERR syntax error');
  const { m, s } = c;
  const gone = every ? Object.keys(s.dbs) : [c.db];
  let n = 0;
  for (const d of gone) {
    for (const e of Object.values(s.dbs[d] ?? {})) {
      s.bytes -= e.mem;
      n++;
    }
    delete s.dbs[d];
  }
  changed(m, s, c.db, a, n);
  // FLUSHALL also empties the snapshot on disk when save points are set.
  if (every && s.config.save) snapshot(m, s);
  return ok;
}

function dispatch(c: Conn, name: string, a: string[]): Reply {
  const { m, s } = c;
  if (name === 'memory' && /^doctor$/i.test(a[1] ?? '')) return text(doctor(s));
  if (name === 'memory' && /^(stats|purge|malloc-stats)$/i.test(a[1] ?? '')) return /^purge$/i.test(a[1]) ? ok : err(`opsipelago: MEMORY ${a[1].toUpperCase()} is not simulated (see INFO memory)`);
  const flushes = name === 'flushall' || name === 'flushdb';
  const own = Object.hasOwn(SERVER, name) ? SERVER[name] : undefined;
  if (own) return (own.arity > 0 ? a.length !== own.arity : a.length < -own.arity) ? arity(name) : own.run(c, a);
  const def = Object.hasOwn(DATA, name) ? DATA[name] : undefined;
  if (!def && !flushes) {
    if (MISSING.has(name)) return err(`opsipelago: ${name.toUpperCase()} is not simulated`);
    return err(`ERR unknown command '${a[0]}', with args beginning with: ${a.slice(1).map((x) => `'${x}' `).join('')}`);
  }
  if (def && (def.arity > 0 ? a.length !== def.arity : a.length < -def.arity)) return arity(name);
  if (flushes || def?.write) {
    if (s.config.replicaof && s.config['replica-read-only'] === 'yes') return err("READONLY You can't write against a read only replica.");
    if (s.saveFailed && s.config.save && s.config['stop-writes-on-bgsave-error'] === 'yes')
      return err("MISCONF Redis is configured to save RDB snapshots, but it's currently unable to persist to disk. Commands that may modify the data set are disabled, because this instance is configured to report errors during writes if RDB snapshotting fails (stop-writes-on-bgsave-error option). Please check the Redis logs for details about the RDB error.");
  }
  if (flushes) return flush(c, a, name === 'flushall');
  if (!s.config.replicaof) {
    const { gone, fits } = evict(s);
    for (const [db, k] of gone) changed(m, s, db, ['DEL', k]);
    if (!fits && def!.grow) return err("OOM command not allowed when used memory > 'maxmemory'.");
  }
  const r = def!.run({ s, db: c.db, now: m.clock }, a);
  if (def!.write && r.k !== 'err' && (ALWAYS.has(name) || (name === 'set' && a.length > 4) || (r.k !== 'nil' && !(r.k === 'int' && r.v === 0)))) changed(m, s, c.db, propagated(c, name, a));
  s.peak = Math.max(s.peak, usedMemory(s));
  return r;
}

/** Run one command on a connection. */
export function execute(c: Conn, argv: string[]): Reply {
  const { s } = c;
  const name = argv[0].toLowerCase();
  if (c.remote && s.config['protected-mode'] === 'yes' && !s.config.requirepass) {
    c.closed = true;
    return err(DENIED);
  }
  let r: Reply;
  if (!c.authed && !['auth', 'quit'].includes(name)) r = err('NOAUTH Authentication required.');
  else
    try {
      r = dispatch(c, name, argv);
    } catch (e) {
      if (!(e instanceof RedisError)) throw e;
      r = err(e.message);
    }
  s.stats.commands++;
  if (r.k === 'err') s.stats.errors++;
  return r;
}

