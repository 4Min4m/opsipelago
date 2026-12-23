/** Redis on disk: RDB snapshots and the append-only file (a base snapshot plus the commands since), as files of the machine. */
import type { SimState } from '../state';
import { Vfs } from '../vfs/vfs';
import { DATA, RedisError } from './commands';
import { stringLength } from './memory';
import { expire, recount } from './store';
import type { RedisDb, RedisServer } from './types';

export const rootVfs = (m: SimState) => new Vfs(m.fs, { name: 'root', groups: ['root'] }, () => m.clock);

const HEAD = 'REDIS0010\u00fa\tredis-ver\u00067.0.15\u00fa\nredis-bits\u00c0@';
const DATASET = 'opsipelago-dataset:';

export type Dbs = Record<string, RedisDb>;
type Files = Pick<RedisServer, 'config'>;

/** Roughly what the snapshot weighs: short values as they are, longer text compressed. */
function rdbSize(dbs: Dbs): number {
  let n = 89;
  for (const db of Object.values(dbs)) for (const [k, e] of Object.entries(db)) {
    const v = e.t === 'string' ? stringLength(e) : e.mem;
    n += k.length + 4 + (e.px !== undefined ? 9 : 0) + (v <= 20 ? v : Math.round(v * 0.4) + 12);
  }
  return n;
}

function encode(dbs: Dbs): string {
  return `${HEAD}${DATASET}${JSON.stringify(dbs)}`;
}

function decode(text: string): Dbs | null {
  const at = text.indexOf(DATASET);
  if (!text.startsWith('REDIS') || at < 0) return null;
  try {
    return JSON.parse(text.slice(at + DATASET.length)) as Dbs;
  } catch {
    return null;
  }
}

/** Write a file as the redis user (mode 0660, the service's umask); false when the disk is full or the directory is gone. */
function write(m: SimState, path: string, content: string, size?: number): boolean {
  const v = rootVfs(m);
  try {
    v.writeFile(path, content);
    v.chown(path, 'redis', 'redis');
    v.chmod(path, 0o660);
    const node = v.lookup(path);
    if (size !== undefined && node.type === 'file') node.size = size;
    return true;
  } catch {
    return false;
  }
}

function read(m: SimState, path: string): string | null {
  try {
    return rootVfs(m).readFile(path);
  } catch {
    return null;
  }
}

export const rdbPath = (s: Files) => `${s.config.dir.replace(/\/$/, '')}/${s.config.dbfilename}`;
const aofDir = (s: Files) => `${s.config.dir.replace(/\/$/, '')}/${s.config.appenddirname}`;

export const saveRdb = (m: SimState, s: RedisServer): boolean => write(m, rdbPath(s), encode(s.dbs), rdbSize(s.dbs));

/** The AOF's files from its manifest. */
function manifest(m: SimState, s: Files): { seq: number; base: string; incr: string } | null {
  const text = read(m, `${aofDir(s)}/${s.config.appendfilename}.manifest`);
  if (text === null) return null;
  const file = (type: string) => new RegExp(`^file (\\S+) seq (\\d+) type ${type}$`, 'm').exec(text);
  const base = file('b');
  const incr = file('i');
  return { seq: Number(incr?.[2] ?? 1), base: base?.[1] ?? '', incr: incr?.[1] ?? '' };
}

/** Create the AOF from the data in memory, or (`rewrite`) replace it with a compact one: the next sequence number. */
export function newAof(m: SimState, s: RedisServer): boolean {
  const old = manifest(m, s);
  const seq = (old?.seq ?? 0) + 1;
  const dir = aofDir(s);
  const v = rootVfs(m);
  if (!v.exists(dir)) {
    try {
      v.mkdir(dir, { parents: true });
      v.chown(dir, 'redis', 'redis');
      v.chmod(dir, 0o750);
    } catch {
      return false;
    }
  }
  const name = s.config.appendfilename;
  const base = `${name}.${seq}.base.rdb`;
  const incr = `${name}.${seq}.incr.aof`;
  const done = write(m, `${dir}/${base}`, encode(s.dbs), rdbSize(s.dbs)) && write(m, `${dir}/${incr}`, '') && write(m, `${dir}/${name}.manifest`, `file ${base} seq ${seq} type b\nfile ${incr} seq ${seq} type i\n`);
  if (done && old) for (const f of [old.base, old.incr]) if (f && v.exists(`${dir}/${f}`)) v.remove(`${dir}/${f}`);
  delete s.aofDb;
  return done;
}

/** Many writes at once (an application's traffic): fold them into the base file instead of listing each one. */
export function foldAof(m: SimState, s: RedisServer): void {
  const f = manifest(m, s);
  if (!f) return;
  write(m, `${aofDir(s)}/${f.base}`, encode(s.dbs), rdbSize(s.dbs));
  write(m, `${aofDir(s)}/${f.incr}`, '');
  delete s.aofDb;
}

const resp = (argv: string[]) => `*${argv.length}\r\n${argv.map((a) => `$${new TextEncoder().encode(a).length}\r\n${a}\r\n`).join('')}`;
export const respLength = (argv: string[]) => new TextEncoder().encode(resp(argv)).length;

/** Append a write command to the AOF. */
export function appendAof(m: SimState, s: RedisServer, db: string, argv: string[]): void {
  const f = manifest(m, s);
  if (!f) return;
  try {
    rootVfs(m).writeFile(`${aofDir(s)}/${f.incr}`, (s.aofDb === db ? '' : resp(['SELECT', db])) + resp(argv), { append: true });
    s.aofDb = db;
  } catch {
    /* disk full: the write stays in memory only */
  }
}

/** The commands in an AOF; null when it is damaged. */
function commandsIn(text: string): string[][] | null {
  const bytes = new TextEncoder().encode(text);
  const dec = new TextDecoder();
  const out: string[][] = [];
  let i = 0;
  const line = () => {
    const end = bytes.indexOf(13, i);
    if (end < 0) return null;
    const l = dec.decode(bytes.subarray(i, end));
    i = end + 2;
    return l;
  };
  while (i < bytes.length) {
    const head = /^\*(\d+)$/.exec(line() ?? '');
    if (!head) return null;
    const argv: string[] = [];
    for (let n = 0; n < Number(head[1]); n++) {
      const len = /^\$(\d+)$/.exec(line() ?? '');
      if (!len || i + Number(len[1]) + 2 > bytes.length) return null;
      argv.push(dec.decode(bytes.subarray(i, i + Number(len[1]))));
      i += Number(len[1]) + 2;
    }
    out.push(argv);
  }
  return out;
}

/** An empty server, enough to replay commands on. */
export function blank(config: Record<string, string>): RedisServer {
  return {
    config, dbs: {}, startedAt: 0, runId: '', pid: 0, bytes: 0, peak: 0, dirty: 0, writes: 0, lastSave: 0, saves: 0, aofRewrites: 0,
    stats: { connections: 0, commands: 0, hits: 0, misses: 0, expired: 0, evicted: 0, errors: 0, syncFull: 0 },
    repl: { id: '', offset: 0 }, nextClient: 3,
  };
}

export interface Loaded {
  dbs: Dbs;
  /** Log lines ("* Loading RDB produced by version 7.0.15"). */
  log: string[];
  /** The files are damaged: the server exits. */
  failed?: boolean;
  /** appendonly is on and there is no AOF yet: the server starts empty and creates one. */
  createAof?: boolean;
}

/**
 * What redis-server loads when it starts with this configuration. With `appendonly yes` only the AOF counts: without
 * one the server starts empty, even next to a full dump.rdb.
 */
export function loadData(m: SimState, config: Record<string, string>, now: number): Loaded {
  const s = blank(config);
  const log: string[] = [];
  const rdb = (path: string, text: string): boolean => {
    const dbs = decode(text);
    if (!dbs) {
      log.push('# Wrong signature trying to load DB from file', '# Fatal error loading the DB, check server logs. Exiting.');
      return false;
    }
    s.dbs = dbs;
    const age = Math.max(0, Math.round((now - rootVfs(m).stat(path).mtime) / 1000));
    const total = Object.values(dbs).reduce((n, d) => n + Object.keys(d).length, 0);
    const old = expire(s, now).length;
    log.push('* Loading RDB produced by version 7.0.15', `* RDB age ${age} seconds`, `* Done loading RDB, keys loaded: ${total - old}, keys expired: ${old}.`);
    return true;
  };
  if (config.appendonly === 'yes') {
    const f = manifest(m, s);
    if (!f) return { dbs: {}, log, createAof: true };
    const base = read(m, `${aofDir(s)}/${f.base}`);
    const incr = read(m, `${aofDir(s)}/${f.incr}`);
    if (base === null || incr === null) return { dbs: {}, log: [`# AOF loading error: The AOF file ${base === null ? f.base : f.incr} doesn't exist`], failed: true };
    log.push('* Reading RDB base file on AOF loading...');
    if (!rdb(`${aofDir(s)}/${f.base}`, base)) return { dbs: {}, log, failed: true };
    log.push(`* DB loaded from base file ${f.base}: 0.000 seconds`);
    const cmds = commandsIn(incr);
    if (!cmds) return { dbs: {}, log: [...log, `# Bad file format reading the append only file ${f.incr}: make a backup of your AOF file, then use ./redis-check-aof --fix <filename.manifest>`], failed: true };
    let db = '0';
    for (const argv of cmds) {
      const name = argv[0].toLowerCase();
      if (name === 'select') db = argv[1];
      else if (name === 'flushall') s.dbs = {};
      else if (name === 'flushdb') delete s.dbs[db];
      else
        try {
          DATA[name]?.run({ s, db, now }, argv);
        } catch (e) {
          if (!(e instanceof RedisError)) throw e;
        }
    }
    log.push(`* DB loaded from incr file ${f.incr}: 0.000 seconds`, '* DB loaded from append only file: 0.000 seconds', `* Opening AOF incr file ${f.incr} on server start`);
  } else {
    const text = read(m, rdbPath(s));
    if (text !== null) {
      if (!rdb(rdbPath(s), text)) return { dbs: {}, log, failed: true };
      log.push('* DB loaded from disk: 0.000 seconds');
    }
  }
  expire(s, now);
  recount(s);
  return { dbs: s.dbs, log };
}

/** The AOF's size on disk (INFO's aof_current_size and aof_base_size). */
export function aofBytes(m: SimState, s: Files): { total: number; base: number } {
  const f = manifest(m, s);
  const size = (name: string) => {
    try {
      const n = rootVfs(m).lookup(`${aofDir(s)}/${name}`);
      return n.type === 'file' ? n.size ?? n.content.length : 0;
    } catch {
      return 0;
    }
  };
  const base = f ? size(f.base) : 0;
  return { base, total: base + (f ? size(f.incr) : 0) };
}
