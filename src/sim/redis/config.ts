/** redis.conf and CONFIG: which settings exist, how their values are checked, reading the file and rewriting it. */
import { memoryText, parseMemory } from './memory';

export const POLICIES = ['volatile-lru', 'volatile-lfu', 'volatile-random', 'volatile-ttl', 'allkeys-lru', 'allkeys-lfu', 'allkeys-random', 'noeviction'];

type Kind = 'bool' | 'int' | 'mem' | 'string' | 'save' | { enum: string[] };
interface Setting {
  kind: Kind;
  default: string;
  /** Only a restart changes it. */
  immutable?: boolean;
  min?: number;
  max?: number;
}

const S: Record<string, Setting> = {};
const add = (kind: Kind, list: Record<string, string>, more: Partial<Setting> = {}) => {
  for (const [k, d] of Object.entries(list)) S[k] = { kind, default: d, ...more };
};
const INT_MAX = 2147483647;

add('bool', {
  activedefrag: 'no', activerehashing: 'yes', 'aof-load-truncated': 'yes', 'aof-rewrite-incremental-fsync': 'yes', 'aof-timestamp-enabled': 'no',
  'aof-use-rdb-preamble': 'yes', appendonly: 'no', 'crash-log-enabled': 'yes', 'disable-thp': 'yes', 'dynamic-hz': 'yes', 'jemalloc-bg-thread': 'yes',
  'latency-tracking': 'yes', 'lazyfree-lazy-eviction': 'no', 'lazyfree-lazy-expire': 'no', 'lazyfree-lazy-server-del': 'no', 'lazyfree-lazy-user-del': 'no',
  'lazyfree-lazy-user-flush': 'no', 'no-appendfsync-on-rewrite': 'no', 'protected-mode': 'yes', 'rdb-save-incremental-fsync': 'yes', rdbcompression: 'yes',
  'repl-disable-tcp-nodelay': 'no', 'repl-diskless-sync': 'yes', 'replica-ignore-maxmemory': 'yes', 'replica-lazy-flush': 'no', 'replica-read-only': 'yes',
  'replica-serve-stale-data': 'yes', 'stop-writes-on-bgsave-error': 'yes',
});
add('bool', { 'always-show-logo': 'no', 'cluster-enabled': 'no', daemonize: 'no', rdbchecksum: 'yes', 'set-proc-title': 'yes' }, { immutable: true });
add('int', {
  'active-expire-effort': '1', 'auto-aof-rewrite-percentage': '100', 'hash-max-listpack-entries': '512', 'hash-max-listpack-value': '64', hz: '10',
  'latency-monitor-threshold': '0', 'lfu-decay-time': '1', 'lfu-log-factor': '10', 'list-compress-depth': '0', 'lua-time-limit': '5000',
  'maxmemory-eviction-tenacity': '10', 'min-replicas-max-lag': '10', 'min-replicas-to-write': '0', 'repl-backlog-ttl': '3600', 'repl-diskless-sync-delay': '5',
  'repl-ping-replica-period': '10', 'repl-timeout': '60', 'replica-priority': '100', 'set-max-intset-entries': '512', 'shutdown-timeout': '10',
  'slowlog-log-slower-than': '10000', 'slowlog-max-len': '128', 'tcp-keepalive': '300', timeout: '0', 'zset-max-listpack-entries': '128', 'zset-max-listpack-value': '64',
}, { min: 0, max: INT_MAX });
add('int', { 'maxmemory-samples': '5' }, { min: 1, max: INT_MAX });
add('int', { maxclients: '10000' }, { min: 1, max: 4294967295 });
add('int', { port: '6379', 'tls-port': '0' }, { min: 0, max: 65535 });
add('int', { databases: '16', 'io-threads': '1', 'tcp-backlog': '511' }, { min: 1, max: INT_MAX, immutable: true });
add('int', { 'list-max-listpack-size': '-2' }, { min: -INT_MAX, max: INT_MAX });
add('mem', { 'auto-aof-rewrite-min-size': '67108864', maxmemory: '0', 'maxmemory-clients': '0', 'proto-max-bulk-len': '536870912', 'repl-backlog-size': '1048576' });
add('string', { bind: '* -::*', dbfilename: 'dump.rdb', dir: '/', logfile: '', masterauth: '', masteruser: '', 'notify-keyspace-events': '', requirepass: '' });
add('string', { aclfile: '', appendfilename: 'appendonly.aof', appenddirname: 'appendonlydir', pidfile: '', replicaof: '', unixsocket: '' }, { immutable: true });
add('save', { save: '3600 1 300 100 60 10000' });
add({ enum: ['everysec', 'always', 'no'] }, { appendfsync: 'everysec' });
add({ enum: ['debug', 'verbose', 'notice', 'warning'] }, { loglevel: 'notice' });
add({ enum: POLICIES }, { 'maxmemory-policy': 'noeviction' });
add({ enum: ['disabled', 'on-empty-db', 'swapdb'] }, { 'repl-diskless-load': 'disabled' });

/** Old names that still work. */
const ALIASES: Record<string, string> = { slaveof: 'replicaof', 'slave-read-only': 'replica-read-only', 'slave-priority': 'replica-priority', 'slave-serve-stale-data': 'replica-serve-stale-data', 'hash-max-ziplist-entries': 'hash-max-listpack-entries', 'hash-max-ziplist-value': 'hash-max-listpack-value' };
/** Directives redis.conf may hold that CONFIG doesn't show here: accepted and left alone. */
const PASSIVE = new Set(['user', 'latency-tracking-info-percentiles', 'client-output-buffer-limit', 'include', 'rename-command', 'proc-title-template', 'oom-score-adj', 'oom-score-adj-values', 'hll-sparse-max-bytes', 'stream-node-max-bytes', 'stream-node-max-entries', 'acllog-max-len', 'rdb-del-sync-files', 'repl-diskless-sync-max-replicas', 'locale-collate', 'supervised', 'bind-source-addr', 'enable-debug-command', 'enable-module-command', 'enable-protected-configs']);

export const settingName = (n: string): string => ALIASES[n.toLowerCase()] ?? n.toLowerCase();
export const isSetting = (n: string): boolean => settingName(n) in S;
export const isImmutable = (n: string): boolean => !!S[settingName(n)]?.immutable;
/** Settings only redis.conf may change (enable-protected-configs is off), so a client can't point the snapshot at another file. */
export const isProtected = (n: string): boolean => ['dir', 'dbfilename'].includes(settingName(n));
export const settingNames = (): string[] => Object.keys(S);
export const defaults = (): Record<string, string> => Object.fromEntries(Object.entries(S).map(([k, s]) => [k, s.default]));

/** Check a value and bring it into the form CONFIG GET shows, or say what is wrong with it. */
export function normalize(name: string, value: string): { value: string } | { error: string } {
  const s = S[settingName(name)];
  if (!s) return { value };
  if (s.kind === 'bool') return /^(yes|no)$/i.test(value) ? { value: value.toLowerCase() } : { error: "argument must be 'yes' or 'no'" };
  if (s.kind === 'mem') {
    const n = parseMemory(value);
    return n === null ? { error: 'argument must be a memory value' } : { value: String(n) };
  }
  if (s.kind === 'int') {
    if (!/^-?\d+$/.test(value)) return { error: "argument couldn't be parsed into an integer" };
    const n = Number(value);
    return n < s.min! || n > s.max! ? { error: `argument must be between ${s.min} and ${s.max} inclusive` } : { value: String(n) };
  }
  if (s.kind === 'save') {
    const p = value.split(/\s+/).filter(Boolean);
    return p.length % 2 || p.some((x) => !/^\d+$/.test(x)) || p.some((x, i) => i % 2 === 0 && Number(x) < 1) ? { error: 'Invalid save parameters' } : { value: p.join(' ') };
  }
  if (typeof s.kind === 'object') return s.kind.enum.includes(value.toLowerCase()) ? { value: value.toLowerCase() } : { error: `argument(s) must be one of the following: ${s.kind.enum.join(', ')}` };
  return { value };
}

/** Split a line the way Redis does (sdssplitargs): words, "quoted \n text" and 'quoted text'. Null when quotes don't match. */
export function splitArgs(line: string): string[] | null {
  const out: string[] = [];
  let i = 0;
  while (i < line.length) {
    while (/\s/.test(line[i] ?? '')) i++;
    if (i >= line.length) break;
    let cur = '';
    while (i < line.length && !/\s/.test(line[i])) {
      const q = line[i];
      if (q !== '"' && q !== "'") {
        cur += q;
        i++;
        continue;
      }
      i++;
      while (i < line.length && line[i] !== q) {
        if (q === '"' && line[i] === '\\' && i + 1 < line.length) {
          const c = line[++i];
          cur += { n: '\n', r: '\r', t: '\t', b: '\b', a: '\x07' }[c] ?? c;
        } else if (q === "'" && line[i] === '\\' && line[i + 1] === "'") {
          cur += "'";
          i++;
        } else cur += line[i];
        i++;
      }
      if (i >= line.length) return null;
      i++;
      if (i < line.length && !/\s/.test(line[i])) return null;
    }
    out.push(cur);
  }
  return out;
}

export interface ParsedConf {
  config: Record<string, string>;
  /** What redis-server prints on stderr before it exits. */
  error?: string[];
}

/** Read redis.conf as the server does at start: the last value of a directive wins, `save` lines add up. */
export function parseConf(text: string): ParsedConf {
  const config = defaults();
  let saves: string[] | null = null;
  const lines = text.split('\n');
  for (const [i, raw] of lines.entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const fail = (why: string): ParsedConf => ({ config, error: ['*** FATAL CONFIG FILE ERROR (Redis 7.0.15) ***', `Reading the configuration file, at line ${i + 1}`, `>>> '${line}'`, why] });
    const args = splitArgs(line);
    if (!args) return fail('Unbalanced quotes in configuration line');
    const name = settingName(args[0]);
    if (PASSIVE.has(name)) continue;
    const s = S[name];
    if (!s) return fail('Bad directive or wrong number of arguments');
    if (name === 'replicaof' && args.length === 3 && args[1].toLowerCase() === 'no' && args[2].toLowerCase() === 'one') {
      config.replicaof = '';
      continue;
    }
    const multi = name === 'bind' || name === 'save' || name === 'replicaof';
    if (multi ? args.length < 2 : args.length !== 2) return fail(typeof s.kind === 'object' || s.kind === 'string' ? 'wrong number of arguments' : 'Bad directive or wrong number of arguments');
    const value = args.slice(1).join(' ');
    if (name === 'replicaof' && value && !/^\S+ \d+$/.test(value)) return fail(args.length === 3 ? 'Invalid master port' : 'wrong number of arguments');
    const n = normalize(name, value);
    if ('error' in n) return fail(n.error);
    if (name === 'save') {
      if (!n.value) saves = [];
      else (saves ??= []).push(n.value);
      config.save = saves.join(' ');
    } else config[name] = n.value;
  }
  return { config };
}

const quote = (v: string) => `"${v.replace(/[\\"]/g, '\\$&')}"`;

/** The line(s) CONFIG REWRITE writes for a setting. */
function linesOf(name: string, value: string): string[] {
  const kind = S[name].kind;
  if (name === 'save') {
    if (!value) return ['save ""'];
    const p = value.split(' ');
    return Array.from({ length: p.length / 2 }, (_, i) => `save ${p[2 * i]} ${p[2 * i + 1]}`);
  }
  if (kind === 'mem') return [`${name} ${memoryText(Number(value))}`];
  if (kind === 'string' && name !== 'bind' && name !== 'replicaof') return [`${name} ${quote(value)}`];
  return [`${name} ${value}`];
}

/** CONFIG REWRITE: change the file's own lines in place, add changed settings it doesn't mention at the end. */
export function rewriteConf(text: string, config: Record<string, string>): string {
  const base = defaults();
  const done = new Set<string>();
  const out: string[] = [];
  const kept = new Set<string>();
  for (const raw of text.replace(/\n+$/, '').split('\n')) {
    const line = raw.trim();
    const word = line && !line.startsWith('#') ? line.split(/\s+/)[0].toLowerCase() : '';
    const name = settingName(word);
    if (!word || !S[name]) {
      if (word) kept.add(name);
      out.push(raw.trimEnd());
      continue;
    }
    if (done.has(name)) continue;
    done.add(name);
    // An unset string (no password, no master) loses its line; everything else keeps one.
    if (config[name] === '' && base[name] === '' && name !== 'save') continue;
    out.push(...linesOf(name, config[name]));
  }
  const extra: string[] = [];
  if (!kept.has('latency-tracking-info-percentiles')) extra.push('latency-tracking-info-percentiles 50 99 99.9');
  if (!done.has('save')) extra.push(...linesOf('save', config.save));
  for (const [k, v] of Object.entries(config)) if (S[k] && k !== 'save' && !done.has(k) && v !== base[k]) extra.push(...linesOf(k, v));
  if (!kept.has('user') && !config.requirepass) extra.push('user default on nopass ~* &* +@all');
  const marker = '# Generated by CONFIG REWRITE';
  if (!extra.length) return out.join('\n') + '\n';
  return [...out, ...(out.includes(marker) ? [] : ['', marker]), ...extra].join('\n') + '\n';
}

/** Glob patterns of KEYS, SCAN MATCH and CONFIG GET. */
export function globRegex(pattern: string, flags = ''): RegExp {
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*') re += '[\\s\\S]*';
    else if (c === '?') re += '[\\s\\S]';
    else if (c === '[') {
      const end = pattern.indexOf(']', i + 1);
      if (end < 0) re += '\\[';
      else {
        re += `[${pattern.slice(i + 1, end).replace(/\\/g, '\\\\')}]`;
        i = end;
      }
    } else if (c === '\\' && i + 1 < pattern.length) re += pattern[++i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    else re += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, flags);
}
