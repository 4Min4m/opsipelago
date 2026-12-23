/** redis-cli and redis-server on the command line. */
import { remoteSession } from '../machines/ssh';
import type { CommandContext, CommandDef } from '../shell/types';
import { splitArgs } from './config';
import { memoryOf, stringLength } from './memory';
import { connect, Conn, execute } from './server';
import type { RedisEntry, RedisKind, Reply } from './types';

const CLI_HELP = `redis-cli 7.0.15

Usage: redis-cli [OPTIONS] [cmd [arg [arg ...]]]
  -h <hostname>      Server hostname (default: 127.0.0.1).
  -p <port>          Server port (default: 6379).
  -a <password>      Password to use when connecting to the server.
                     You can also use the REDISCLI_AUTH environment
                     variable to pass this password more safely
                     (if both are used, this argument takes precedence).
  --user <username>  Used to send ACL style 'AUTH username pass'. Needs -a.
  -u <uri>           Server URI.
  -r <repeat>        Execute specified command N times.
  -i <interval>      When -r is used, waits <interval> seconds per command.
  -n <db>            Database number.
  -x                 Read last argument from STDIN.
  -e                 Return exit error code when command execution fails.
  --raw              Use raw formatting for replies (default when STDOUT is
                     not a tty).
  --no-raw           Force formatted output even when STDOUT is not a tty.
  --csv              Output in CSV format.
  --stat             Print rolling stats about server: mem, clients, ...
  --bigkeys          Sample Redis keys looking for keys with many elements (complexity).
  --memkeys          Sample Redis keys looking for keys consuming a lot of memory.
  --scan             List all keys using the SCAN command.
  --pattern <pat>    Keys pattern when using the --scan, --bigkeys or --hotkeys
                     options (default: *).
  --no-auth-warning  Don't show warning message when using password on command
                     line interface.
  --help             Output this help and exit.
  --version          Output version and exit.

(opsipelago: the options above are the simulated ones.)
`;

const quoted = (s: string) => `"${s.replace(/[\\"]/g, '\\$&').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t')}"`;

/** A reply as redis-cli shows it on a terminal. */
function formatted(r: Reply, indent = ''): string {
  if (r.k === 'status') return `${r.v}\n`;
  if (r.k === 'err') return `(error) ${r.v}\n`;
  if (r.k === 'int') return `(integer) ${r.v}\n`;
  if (r.k === 'bulk') return `${quoted(r.v)}\n`;
  if (r.k === 'nil') return '(nil)\n';
  if (r.k === 'text') return r.v;
  if (r.k !== 'arr' || !r.v.length) return '(empty array)\n';
  const width = String(r.v.length).length;
  const pad = indent + ' '.repeat(width + 2);
  return r.v.map((x, i) => `${i ? indent : ''}${String(i + 1).padStart(width)}) ${formatted(x, pad)}`).join('');
}

/** A reply when the output is piped or redirected, or with --raw. */
function raw(r: Reply): string {
  if (r.k === 'err') return `${r.v}\n\n`;
  if (r.k === 'nil') return '\n';
  if (r.k === 'text') return r.v;
  if (r.k !== 'arr') return `${r.v}\n`;
  const flat = (x: Reply): string[] => (x.k === 'arr' ? (x.v.length ? x.v.flatMap(flat) : ['']) : [x.k === 'nil' ? '' : String(x.v)]);
  return flat(r).join('\n') + '\n';
}

function csv(r: Reply): string {
  if (r.k === 'err') return `ERROR,${quoted(r.v)}`;
  if (r.k === 'nil') return 'NULL';
  if (r.k === 'int') return String(r.v);
  return r.k === 'arr' ? r.v.map(csv).join(',') : quoted(r.v);
}

interface Options {
  host: string;
  port: number;
  pass?: string;
  user?: string;
  warn: boolean;
  db: string;
  repeat: number;
  interval: number;
  format: 'tty' | 'raw' | 'csv';
  exitOnError: boolean;
  stdinArg: boolean;
  mode?: 'scan' | 'bigkeys' | 'memkeys' | 'stat' | 'pipe';
  pattern: string;
  cmd: string[];
}

const UNSUPPORTED = new Set(['-s', '-X', '-d', '-D', '-c', '-2', '-3', '--json', '--quoted-json', '--latency', '--latency-history', '--latency-dist', '--lru-test', '--replica', '--rdb', '--hotkeys', '--eval', '--cluster', '--tls', '--askpass', '--quoted-input', '--intrinsic-latency', '--functions-rdb', '--verbose']);

function parseArgs(ctx: CommandContext): Options | number {
  const o: Options = { host: '127.0.0.1', port: 6379, pass: ctx.env.REDISCLI_AUTH, warn: true, db: '0', repeat: 1, interval: 0, format: ctx.stdoutIsTTY && remoteSession.tty ? 'tty' : 'raw', exitOnError: false, stdinArg: false, pattern: '*', cmd: [] };
  let given = false;
  const a = [...ctx.args];
  while (a.length) {
    const x = a[0];
    if (!x.startsWith('-')) break;
    a.shift();
    const v = a[0];
    const bad = () => {
      ctx.err(`Unrecognized option or bad number of args for: '${x}'\n`);
      return 1;
    };
    if (x === '--help' || (x === '-h' && v === undefined)) return ctx.out(CLI_HELP), 0;
    if (x === '--version' || x === '-v') return ctx.out('redis-cli 7.0.15\n'), 0;
    if (x === '--raw') o.format = 'raw';
    else if (x === '--no-raw') o.format = 'tty';
    else if (x === '--csv') o.format = 'csv';
    else if (x === '-e') o.exitOnError = true;
    else if (x === '-x') o.stdinArg = true;
    else if (x === '--no-auth-warning') o.warn = false;
    else if (['--scan', '--bigkeys', '--memkeys', '--stat', '--pipe'].includes(x)) o.mode = x.slice(2) as Options['mode'];
    else if (UNSUPPORTED.has(x)) return ctx.err(`opsipelago: redis-cli ${x} is not simulated\n`), 1;
    else if (['-h', '-p', '-a', '--pass', '--user', '-n', '-r', '-i', '-u', '--pattern'].includes(x)) {
      if (v === undefined) return bad();
      a.shift();
      if (x === '-h') o.host = v;
      else if (x === '-p') {
        if (!/^\d+$/.test(v) || Number(v) > 65535) return ctx.err('Invalid server port.\n'), 1;
        o.port = Number(v);
      } else if (x === '-a' || x === '--pass') {
        o.pass = v;
        given = true;
      } else if (x === '--user') o.user = v;
      else if (x === '-n') o.db = v;
      else if (x === '-r') o.repeat = Number(v);
      else if (x === '-i') o.interval = Number(v);
      else if (x === '--pattern') o.pattern = v;
      else {
        const m = /^redis:\/\/(?:([^:@]*)(?::([^@]*))?@)?([^:/]+)(?::(\d+))?(?:\/(\d+))?$/.exec(v);
        if (!m) return ctx.err('Invalid URI scheme\n'), 1;
        if (m[1]) o.user = m[1];
        if (m[2] !== undefined) {
          o.pass = decodeURIComponent(m[2]);
          given = true;
        }
        o.host = m[3];
        if (m[4]) o.port = Number(m[4]);
        if (m[5]) o.db = m[5];
      }
    } else return bad();
  }
  o.cmd = a;
  if (given && o.warn) ctx.note("Warning: Using a password with '-a' or '-u' option on the command line interface may not be safe.\n");
  return o;
}

const KINDS: [RedisKind | 'stream', string, string][] = [['list', 'lists', 'items'], ['hash', 'hashs', 'fields'], ['string', 'strings', 'bytes'], ['stream', 'streams', 'entries'], ['set', 'sets', 'members'], ['zset', 'zsets', 'members']];

const elements = (e: RedisEntry) => (e.t === 'string' ? stringLength(e) : e.t === 'hash' ? Object.keys(e.h!).length : e.t === 'zset' ? Object.keys(e.z!).length : e.l!.length);

function bigkeys(ctx: CommandContext, c: Conn, byMemory: boolean): void {
  const db = Object.entries(c.s.dbs[c.db] ?? {});
  const out = ['', '# Scanning the entire keyspace to find biggest keys as well as', '# average sizes per key type.  You can use -i 0.1 to sleep 0.1 sec', '# per 100 SCAN commands (not usually needed).', ''];
  const best: Record<string, { key: string; n: number }> = {};
  const sum: Record<string, { n: number; total: number }> = {};
  db.forEach(([key, e], i) => {
    const n = byMemory ? memoryOf(key, e) : elements(e);
    const s = (sum[e.t] ??= { n: 0, total: 0 });
    s.n++;
    s.total += n;
    if (best[e.t] && best[e.t].n >= n) return;
    best[e.t] = { key, n };
    out.push(`[${((Math.floor(i / 10) * 1000) / db.length).toFixed(2).padStart(5, '0')}%] Biggest ${e.t.padEnd(6)} found so far '${quoted(key)}' with ${n} ${byMemory ? 'bytes' : KINDS.find((k) => k[0] === e.t)![2]}`);
  });
  const length = db.reduce((n, [k]) => n + k.length, 0);
  out.push('', '-------- summary -------', '', `Sampled ${db.length} keys in the keyspace!`, `Total key length in bytes is ${length} (avg len ${(db.length ? length / db.length : 0).toFixed(2)})`, '');
  for (const [t, , unit] of KINDS) if (best[t]) out.push(`Biggest ${t.padStart(6)} found '${quoted(best[t].key)}' has ${best[t].n} ${byMemory ? 'bytes' : unit}`);
  out.push('');
  for (const [t, many, unit] of KINDS) {
    const s = sum[t] ?? { n: 0, total: 0 };
    out.push(`${s.n} ${many} with ${s.total} ${byMemory ? 'bytes' : unit} (${(db.length ? (s.n / db.length) * 100 : 0).toFixed(2).padStart(5, '0')}% of keys, avg size ${(s.n ? s.total / s.n : 0).toFixed(2)})`);
  }
  ctx.out(out.join('\n') + '\n');
}

export const redisCli: CommandDef = {
  name: 'redis-cli',
  summary: 'talk to a Redis server (redis-cli [-h host] [-a password] command ...)',
  run(ctx) {
    const o = parseArgs(ctx);
    if (typeof o === 'number') return o;
    if (ctx.state.context) return ctx.err('opsipelago: redis-cli inside containers and pods is not simulated\n'), 1;
    const r = connect(ctx.state, o.host, o.port);
    if (!r.ok) return ctx.err(`Could not connect to Redis at ${o.host}:${o.port}: ${r.error}\n`), 1;
    const c = r.conn;
    if (o.pass !== undefined) {
      const auth = execute(c, ['AUTH', ...(o.user ? [o.user] : []), o.pass]);
      if (auth.k === 'err') ctx.err(`AUTH failed: ${auth.v}\n`);
    }
    if (o.db !== '0') {
      const sel = execute(c, ['SELECT', o.db]);
      if (sel.k === 'err') ctx.err(`SELECT ${o.db} failed: ${sel.v}\n`);
    }
    let failed = false;
    const run = (argv: string[]) => {
      const reply = execute(c, argv);
      if (reply.k === 'err') failed = true;
      if (reply.k === 'text' && !reply.v) return;
      ctx.out(o.format === 'tty' ? formatted(reply) : o.format === 'csv' ? csv(reply) + '\n' : raw(reply));
    };

    if (o.mode) {
      const probe = execute(c, ['DBSIZE']);
      if (probe.k === 'err') return ctx.err(o.mode === 'scan' ? `ERROR: ${probe.v}\n` : `${probe.v}\n`), 1;
      if (o.mode === 'scan') {
        const keys = execute(c, ['KEYS', o.pattern]);
        if (keys.k === 'arr') ctx.out(keys.v.map((k) => (k.k === 'bulk' ? (o.format === 'tty' ? quoted(k.v) : k.v) + '\n' : '')).join(''));
        return 0;
      }
      if (o.mode === 'stat') return ctx.err('opsipelago: redis-cli --stat runs until Ctrl+C, which is not simulated; use: redis-cli info stats\n'), 1;
      if (o.mode === 'pipe') return ctx.err('opsipelago: redis-cli --pipe is not simulated; feed plain commands instead: redis-cli < file\n'), 1;
      bigkeys(ctx, c, o.mode === 'memkeys');
      return 0;
    }

    if (o.stdinArg) o.cmd.push(ctx.stdin);
    if (o.cmd.length) {
      if (!Number.isInteger(o.repeat) || o.repeat < 1 || o.repeat > 1000) return ctx.err('opsipelago: redis-cli -r takes 1 to 1000 repetitions here\n'), 1;
      for (let i = 0; i < o.repeat && !c.closed; i++) {
        if (i && o.interval) ctx.shell.exec(['sleep', String(o.interval)]);
        run(o.cmd);
      }
      return failed && o.exitOnError ? 1 : 0;
    }
    if (!ctx.stdin) return ctx.err('opsipelago: the interactive redis-cli prompt is not simulated; give the command on the same line: redis-cli ping\n'), 1;
    for (const line of ctx.stdin.split('\n')) {
      if (!line.trim() || c.closed) continue;
      const argv = splitArgs(line);
      if (argv) run(argv);
      else ctx.out('Invalid argument(s)\n');
    }
    return failed && o.exitOnError ? 1 : 0;
  },
};

export const redisServer: CommandDef = {
  name: 'redis-server',
  summary: 'the Redis server (systemd runs it: systemctl start redis-server)',
  run(ctx) {
    if (['--version', '-v'].includes(ctx.args[0])) return ctx.out('Redis server v=7.0.15 sha=00000000:0 malloc=jemalloc-5.3.0 bits=64 build=9d5b9ad0902a17d6\n'), 0;
    ctx.err('opsipelago: starting redis-server by hand is not simulated; it runs as a service: sudo systemctl start redis-server\n');
    return 1;
  },
};

