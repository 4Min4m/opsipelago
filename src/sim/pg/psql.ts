/** `psql`: connect (flags, PG* variables, URIs, ~/.pgpass), run -c / -f / stdin scripts, meta-commands. */
import { aclText } from './privs';
import type { CommandContext, CommandDef } from '../shell/types';
import { PG_VERSION } from './server';
import { copyIn, execute, Result, Session, showSetting } from './engine';
import { installed } from './extensions';
import { Grid, render } from './format';
import { indexBody } from './indexes';
import { connect, Connected, journal, reloadCluster } from './server';
import { attach, detach, statementEnd, statementStart } from './locks';
import { parse, splitStatements, SqlError, type Stmt } from './sql';
import { endTransaction } from './txn';
import type { Value } from './types';

export interface ConnOpts {
  host?: string;
  port?: number;
  user: string;
  db: string;
  password?: string;
}

/** Read the connection settings the way libpq does: flags, then PG* variables, then defaults. */
export function connOpts(ctx: CommandContext, flags: Record<string, string>, positional: string[]): ConnOpts {
  let host = flags.h ?? ctx.env.PGHOST;
  let port = flags.p ?? ctx.env.PGPORT;
  let user = flags.U ?? ctx.env.PGUSER;
  let db: string | undefined = flags.d ?? ctx.env.PGDATABASE;
  let password: string | undefined = ctx.env.PGPASSWORD;
  const uri = [flags.d, positional[0]].find((x) => x && /^postgres(ql)?:\/\//.test(x));
  if (uri) {
    const u = new URL(uri.replace(/^postgres(ql)?:/, 'http:'));
    host = u.hostname || host;
    port = u.port || port;
    user = decodeURIComponent(u.username) || user;
    if (u.password) password = decodeURIComponent(u.password);
    db = u.pathname.replace(/^\//, '') || db;
    if (db === uri) db = undefined;
  } else {
    if (!flags.d && positional[0]) db = positional[0];
    if (!flags.U && positional[1]) user = positional[1];
  }
  user ??= ctx.state.user;
  db ??= user;
  if (password === undefined) password = pgpass(ctx, host ?? 'localhost', String(port ?? 5432), db, user);
  return { host, port: port ? Number(port) : undefined, user, db, password };
}

function pgpass(ctx: CommandContext, host: string, port: string, db: string, user: string): string | undefined {
  const home = ctx.state.users.find((u) => u.name === ctx.state.user)?.home ?? '/root';
  const path = ctx.env.PGPASSFILE ?? `${home}/.pgpass`;
  let text: string;
  try {
    text = ctx.vfs.readFile(path);
  } catch {
    return undefined;
  }
  if (ctx.vfs.stat(path).mode & 0o077) {
    ctx.note(`WARNING: password file "${path}" has group or world access; permissions should be u=rw (0600) or less\n`);
    return undefined;
  }
  for (const line of text.split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue;
    const f = line.split(':');
    const ok = (pat: string, v: string) => pat === '*' || pat === v;
    if (f.length >= 5 && ok(f[0], host) && ok(f[1], port) && ok(f[2], db) && ok(f[3], user)) return f.slice(4).join(':');
  }
  return undefined;
}

export function open(ctx: CommandContext, o: ConnOpts): Connected {
  return connect(ctx.state, { host: o.host, port: o.port, user: o.user, db: o.db, password: o.password, osUser: ctx.state.user });
}

export function sessionOf(ctx: CommandContext, c: Extract<Connected, { ok: true }>, app = 'psql'): Session {
  const s: Session = {
    cluster: c.cluster,
    role: c.cluster.roles[c.user],
    db: c.db,
    now: ctx.state.clock,
    reload: () => reloadCluster(c.machine),
    machine: c.machine,
    settings: app === 'psql' ? {} : { application_name: app },
    wait: (ms) => {
      ctx.state.clock += ms;
      s.now = ctx.state.clock;
    },
    notice: (m) => ctx.err(m + '\n'),
  };
  attach(s, { app, client: c.client });
  openSessions.push(s);
  return s;
}

/** Sessions this command opened: they disconnect when it exits. */
const openSessions: Session[] = [];
export function closeSessions(): void {
  for (const s of openSessions.splice(0)) detach(s);
}

/** log_statement = ddl | mod | all: the statement goes to the server log (the journal here) before it runs. */
function logStatement(s: Session, sql: string): void {
  const level = showSetting(s, 'log_statement');
  const word = /^\s*(\w+)/.exec(sql)?.[1].toLowerCase() ?? '';
  const ddl = /^(create|alter|drop|grant|revoke|comment)$/.test(word);
  const mod = ddl || /^(insert|update|delete|truncate|copy)$/.test(word);
  if (!s.machine || !(level === 'all' || (level === 'mod' && mod) || (level === 'ddl' && ddl))) return;
  journal(s.machine, [`${s.role.name}@${s.db.name} LOG:  statement: ${sql}`]);
}

/** One statement as a client runs it: pg_stat_activity shows it, its locks end with the transaction. */
export function runStatement(s: Session, sql: string, stmt: Stmt): Result {
  if (s.aborted && !(stmt.kind === 'txn' && stmt.tag !== 'BEGIN' && stmt.tag !== 'START TRANSACTION')) {
    throw new SqlError('current transaction is aborted, commands ignored until end of transaction block');
  }
  statementStart(s, sql.trim());
  logStatement(s, sql.trim());
  let failed = true;
  try {
    const r = execute(s, stmt);
    failed = false;
    return r;
  } catch (e) {
    if (s.inTxn === 'explicit') s.aborted = true;
    throw e;
  } finally {
    statementEnd(s, failed);
  }
}

const flagWithValue = new Set(['h', 'p', 'U', 'd', 'c', 'f', 'v', 'F', 'o']);

export function parseFlags(args: string[]): { flags: Record<string, string>; commands: string[]; positional: string[]; bools: Set<string>; vars: Record<string, string> } {
  const flags: Record<string, string> = {};
  const commands: string[] = [];
  const positional: string[] = [];
  const bools = new Set<string>();
  const vars: Record<string, string> = {};
  const long: Record<string, string> = { host: 'h', port: 'p', username: 'U', dbname: 'd', command: 'c', file: 'f', 'tuples-only': 't', 'no-align': 'A', quiet: 'q', 'no-psqlrc': 'X', list: 'l', variable: 'v', 'field-separator': 'F', 'format': 'F', expanded: 'x' };
  for (let i = 0; i < args.length; i++) {
    let a = args[i];
    const lm = /^--([\w-]+)(?:=(.*))?$/.exec(a);
    if (lm) {
      const short = long[lm[1]];
      if (!short) throw new SqlError(`unrecognized option '${a}'`);
      a = '-' + short;
      if (lm[2] !== undefined) args = [...args.slice(0, i + 1), lm[2], ...args.slice(i + 1)];
    }
    if (/^-[a-zA-Z]/.test(a)) {
      for (let j = 1; j < a.length; j++) {
        const f = a[j];
        if (flagWithValue.has(f)) {
          const v = a.slice(j + 1) || args[++i];
          if (v === undefined) throw new SqlError(`option requires an argument -- '${f}'`);
          if (f === 'c') commands.push(v);
          else if (f === 'v') vars[v.split('=')[0]] = v.includes('=') ? v.slice(v.indexOf('=') + 1) : '';
          else flags[f] = v;
          break;
        }
        bools.add(f);
      }
    } else positional.push(a);
  }
  return { flags, commands, positional, bools, vars };
}

/** `:name`, `:'name'` (a quoted value) and `:"name"` (an identifier) outside quotes; an unknown name stays as it is. */
export function interpolate(sql: string, vars: Record<string, string>): string {
  return sql.replace(/'(?:[^']|'')*'|"[^"]*"|--[^\n]*|::|:'(\w+)'|:"(\w+)"|:(\w+)/g, (all, text?: string, ident?: string, plain?: string) => {
    const name = text ?? ident ?? plain;
    if (name === undefined || !Object.hasOwn(vars, name)) return all;
    const v = vars[name];
    return text ? `'${v.replace(/'/g, "''")}'` : ident ? `"${v.replace(/"/g, '""')}"` : v;
  });
}

interface RunOpts {
  tuplesOnly: boolean;
  /** -x / \\x: one "-[ RECORD n ]" block per row. */
  expanded?: boolean;
  unaligned: boolean;
  sep: string;
  quiet: boolean;
  stopOnError: boolean;
  /** psql variables (-v, \\set). */
  vars: Record<string, string>;
  /** "psql:file:LINE: " prefix for errors in -f scripts. */
  file?: string;
}

function errorText(e: SqlError, prefix: string): string {
  return `${prefix}ERROR:  ${e.message}\n${e.detail ? `DETAIL:  ${e.detail}\n` : ''}${e.hint ? `HINT:  ${e.hint}\n` : ''}`;
}

function show(ctx: CommandContext, r: Result | Grid, o: RunOpts): void {
  if ((r as Result).warning) ctx.err(`WARNING:  ${(r as Result).warning}\n`);
  if ((r as Result).notice && !o.quiet) ctx.err(`NOTICE:  ${(r as Result).notice}\n`);
  if ('columns' in r && r.columns) {
    const g: Grid = { columns: r.columns, rows: r.rows ?? [], numeric: r.numeric, scale: (r as Result).scale, title: (r as Grid).title, footer: (r as Grid).footer };
    ctx.out(render(g, { tuplesOnly: o.tuplesOnly, unaligned: o.unaligned, sep: o.sep, expanded: o.expanded && !(r as Grid).title }));
    // INSERT ... RETURNING prints its rows and then its tag.
    if (/^(INSERT|UPDATE|DELETE)/.test((r as Result).tag ?? '') && !o.quiet) ctx.out((r as Result).tag + '\n');
  } else if ((r as Result).tag && !o.quiet) ctx.out((r as Result).tag + '\n');
}

const ATTRS = (r: { superuser: boolean; createrole: boolean; createdb: boolean; login: boolean; replication?: boolean }) =>
  [r.superuser && 'Superuser', r.createrole && 'Create role', r.createdb && 'Create DB', !r.login && 'Cannot login', (r.superuser || r.replication) && 'Replication', r.superuser && 'Bypass RLS'].filter(Boolean).join(', ');

/** Backslash commands. Returns false to stop (\q). */
function meta(ctx: CommandContext, s: Session, cmd: string, o: RunOpts, conn: { reconnect(db: string): Session | null }): Session | false | null {
  const [name, ...args] = cmd.trim().split(/\s+/);
  const c = s.cluster;
  switch (name) {
    case '\\q':
      return false;
    case '\\l':
    case '\\l+':
    case '\\list': {
      const rows = Object.values(c.databases)
        .sort((a, b) => (a.name < b.name ? -1 : 1))
        .map((d) => [d.name, d.owner, 'UTF8', 'libc', 'C.UTF-8', 'C.UTF-8', '', '', d.connect.includes('PUBLIC') ? (d.name === 'template1' ? `=c/${d.owner}` : '') : [`${d.owner}=CTc/${d.owner}`, ...d.connect.map((r) => `${r}=c/${d.owner}`)].join('\n')] as Value[]);
      show(ctx, { title: 'List of databases', columns: ['Name', 'Owner', 'Encoding', 'Locale Provider', 'Collate', 'Ctype', 'ICU Locale', 'ICU Rules', 'Access privileges'], rows }, o);
      return s;
    }
    case '\\du':
    case '\\du+': {
      const rows = Object.values(c.roles)
        .sort((a, b) => (a.name < b.name ? -1 : 1))
        .map((r) => [r.name, ATTRS(r)] as Value[]);
      show(ctx, { title: 'List of roles', columns: ['Role name', 'Attributes'], rows, footer: false }, o);
      return s;
    }
    case '\\dt':
    case '\\dt+':
    case '\\d': {
      if (name === '\\d' && args[0]) {
        const t = s.db.tables[args[0].replace(/^public\./, '')];
        if (!t) {
          ctx.err(`Did not find any relation named "${args[0]}".\n`);
          return s;
        }
        const rows = t.columns.map((col) => [col.name, col.type === 'int' ? 'integer' : col.type, '', col.notNull ? 'not null' : '', col.sequence ? `nextval('${col.sequence}'::regclass)` : col.defaultValue === undefined ? '' : String(col.defaultValue)] as Value[]);
        let out = render({ title: `Table "public.${t.name}"`, columns: ['Column', 'Type', 'Collation', 'Nullable', 'Default'], rows, footer: false }, {});
        const pk = t.columns.filter((x) => x.primaryKey).map((x) => x.name);
        const idx = [...(pk.length ? [`    "${t.name}_pkey" PRIMARY KEY, btree (${pk.join(', ')})`] : []), ...[...(t.indexes ?? [])].sort((a, b) => (a.name < b.name ? -1 : 1)).map((i) => `    "${i.name}" ${i.constraint ? 'UNIQUE CONSTRAINT, ' : i.unique ? 'UNIQUE, ' : ''}${indexBody(i)}${i.valid ? '' : ' INVALID'}`)];
        if (idx.length) out = out.replace(/\n$/, '') + `Indexes:\n${idx.join('\n')}\n\n`;
        ctx.out(out);
        return s;
      }
      const rows = Object.values(s.db.tables)
        .sort((a, b) => (a.name < b.name ? -1 : 1))
        .map((t) => ['public', t.name, 'table', t.owner] as Value[]);
      if (!rows.length) ctx.err('Did not find any relations.\n');
      else show(ctx, { title: 'List of relations', columns: ['Schema', 'Name', 'Type', 'Owner'], rows }, o);
      return s;
    }
    case '\\dp':
    case '\\z': {
      const rows = Object.values(s.db.tables)
        .filter((t) => !args[0] || t.name === args[0].replace(/^public\./, ''))
        .sort((a, b) => (a.name < b.name ? -1 : 1))
        .map((t) => ['public', t.name, 'table', aclText(t), '', ''] as Value[]);
      show(ctx, { title: 'Access privileges', columns: ['Schema', 'Name', 'Type', 'Access privileges', 'Column privileges', 'Policies'], rows }, o);
      return s;
    }
    case '\\drg': {
      const rows = Object.values(c.roles)
        .sort((a, b) => (a.name < b.name ? -1 : 1))
        .flatMap((r) => [...(r.memberOf ?? [])].sort().map((m) => [r.name, m, 'INHERIT, SET', 'postgres'] as Value[]));
      if (!rows.length) ctx.err('Did not find any role grants.\n');
      else show(ctx, { title: 'List of role grants', columns: ['Role name', 'Member of', 'Options', 'Grantor'], rows }, o);
      return s;
    }
    case '\\di':
    case '\\di+': {
      const rows = Object.values(s.db.tables)
        .flatMap((t) => [...(t.columns.some((x) => x.primaryKey) ? [`${t.name}_pkey`] : []), ...(t.indexes ?? []).map((i) => i.name)].map((n) => ['public', n, 'index', t.owner, t.name] as Value[]))
        .sort((a, b) => (String(a[1]) < String(b[1]) ? -1 : 1));
      if (!rows.length) ctx.err('Did not find any relations.\n');
      else show(ctx, { title: 'List of relations', columns: ['Schema', 'Name', 'Type', 'Owner', 'Table'], rows }, o);
      return s;
    }
    case '\\dx':
    case '\\dx+':
      show(ctx, { title: 'List of installed extensions', columns: ['Name', 'Version', 'Schema', 'Description'], rows: installed(s) }, o);
      return s;
    case '\\x': {
      const v = (args[0] ?? '').toLowerCase();
      o.expanded = v === 'on' || v === 'auto' ? true : v === 'off' ? false : !o.expanded;
      if (!o.quiet) ctx.out(`Expanded display is ${v === 'auto' ? 'used automatically' : o.expanded ? 'on' : 'off'}.\n`);
      return s;
    }
    case '\\conninfo':
      ctx.out(`You are connected to database "${s.db.name}" as user "${s.role.name}" via socket in "/var/run/postgresql" at port "5432".\n`);
      return s;
    case '\\c':
    case '\\connect': {
      const next = conn.reconnect(args[0] ?? s.db.name);
      if (next) ctx.out(`You are now connected to database "${next.db.name}" as user "${next.role.name}".\n`);
      return next ?? s;
    }
    case '\\set':
      if (!args.length) ctx.out(Object.entries(o.vars).map(([k, v]) => `${k} = '${v}'\n`).join(''));
      else {
        o.vars[args[0]] = args.slice(1).map((a) => a.replace(/^'(.*)'$/, '$1')).join('');
        if (args[0] === 'ON_ERROR_STOP') o.stopOnError = /^(1|on|true)$/i.test(o.vars.ON_ERROR_STOP);
      }
      return s;
    case '\\echo':
      ctx.out(args.join(' ') + '\n');
      return s;
  }
  ctx.err(`invalid command ${name}\nTry \\? for help.\n`);
  return s;
}

/** Run a script (SQL, meta-commands, COPY data). Returns psql's exit status. */
export function runScript(ctx: CommandContext, start: Session, text: string, o: RunOpts, conn: { reconnect(db: string): Session | null }): number {
  let s = start;
  const lines = text.split('\n');
  let buf = '';
  let bufLine = 1;
  let failed = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!buf.trim() && line.trim().startsWith('\\')) {
      const r = meta(ctx, s, line.trim(), o, conn);
      if (r === false) return failed && o.stopOnError ? 3 : 0;
      if (r) s = r;
      continue;
    }
    if (!buf.trim()) bufLine = i + 1;
    buf += line + '\n';
    const stmts = splitStatements(buf).map((q) => interpolate(q, o.vars));
    const complete = /;\s*(--.*)?$/.test(buf.trimEnd());
    if (!complete) continue;
    for (const sql of stmts) {
      try {
        const st = parse(sql);
        if (st.kind === 'copy') {
          const data: string[] = [];
          while (++i < lines.length && lines[i] !== '\\.') data.push(lines[i]);
          show(ctx, copyIn(s, st.table, st.cols, data), o);
        } else show(ctx, runStatement(s, sql, st), o);
      } catch (e) {
        if (!(e instanceof SqlError)) throw e;
        failed = true;
        ctx.err(errorText(e, o.file ? `psql:${o.file}:${bufLine}: ` : ''));
        if (o.stopOnError) return 3;
      }
    }
    buf = '';
  }
  if (buf.replace(/--.*$/gm, '').trim()) {
    // A last statement without a semicolon still runs at end of input.
    try {
      buf = interpolate(buf, o.vars);
      show(ctx, runStatement(s, buf, parse(buf)), o);
    } catch (e) {
      if (!(e instanceof SqlError)) throw e;
      failed = true;
      ctx.err(errorText(e, o.file ? `psql:${o.file}:${bufLine}: ` : ''));
      if (o.stopOnError) return 3;
    }
  }
  return 0;
}

export const psql: CommandDef = {
  name: 'psql',
  summary: 'PostgreSQL interactive terminal (scripts, -c, -f)',
  run(ctx) {
    try {
      return psqlRun(ctx);
    } finally {
      closeSessions();
    }
  },
};

function psqlRun(ctx: CommandContext): number {
  {
    if (ctx.args[0] === '--version' || ctx.args[0] === '-V') {
      ctx.out(`psql (PostgreSQL) ${PG_VERSION} (Ubuntu ${PG_VERSION}-0ubuntu0.24.04.1)\n`);
      return 0;
    }
    let parsed;
    try {
      parsed = parseFlags(ctx.args);
    } catch (e) {
      ctx.err(`psql: error: ${(e as Error).message}\npsql: hint: Try "psql --help" for more information.\n`);
      return 1;
    }
    const { flags, commands, positional, bools, vars } = parsed;
    if (positional[0] === '--version' || bools.has('V')) {
      ctx.out('psql (PostgreSQL) 16.4 (Ubuntu 16.4-0ubuntu0.24.04.2)\n');
      return 0;
    }
    const o = connOpts(ctx, flags, positional);
    if (bools.has('l')) o.db = flags.d ?? 'postgres';
    const c = open(ctx, o);
    if (!c.ok) {
      ctx.err(`psql: error: ${c.error}\n`);
      return 2;
    }
    let s = sessionOf(ctx, c);
    const run: RunOpts = {
      tuplesOnly: bools.has('t'),
      expanded: bools.has('x'),
      unaligned: bools.has('A'),
      sep: flags.F ?? '|',
      quiet: bools.has('q'),
      stopOnError: /^(1|on|true)$/i.test(vars.ON_ERROR_STOP ?? ''),
      vars,
    };
    const reconnect = {
      reconnect: (db: string) => {
        const next = open(ctx, { ...o, db });
        if (!next.ok) {
          ctx.err(`${next.error.replace(/^connection to server .*? failed: /, 'connection to server failed: ')}\nPrevious connection kept\n`);
          return null;
        }
        return sessionOf(ctx, next);
      },
    };
    if (bools.has('l')) {
      meta(ctx, s, '\\l', run, reconnect);
      return 0;
    }
    if (commands.length) {
      for (const cmd of commands) {
        if (cmd.trim().startsWith('\\')) {
          const r = meta(ctx, s, cmd, run, reconnect);
          if (r) s = r;
          continue;
        }
        let code = 0;
        // -c sends one query string: only the last statement's result is printed.
        const stmts = splitStatements(cmd);
        // Several statements in one -c string run as one transaction (unless they BEGIN their own).
        if (stmts.length > 1) s.inTxn = 'implicit';
        for (const [n, sql] of stmts.entries()) {
          try {
            const st = parse(sql);
            if (st.kind === 'txn' && s.inTxn === 'implicit') s.inTxn = undefined;
            const r = runStatement(s, sql, st);
            if (n === stmts.length - 1) show(ctx, r, run);
          } catch (e) {
            if (!(e instanceof SqlError)) throw e;
            ctx.err(errorText(e, ''));
            code = 1;
            break;
          }
        }
        if (s.inTxn === 'implicit') s.inTxn = undefined;
        endTransaction(s);
        if (code) return 1;
      }
      return 0;
    }
    if (flags.f) {
      let text: string;
      try {
        text = flags.f === '-' ? ctx.stdin : ctx.vfs.readFile(ctx.resolve(flags.f));
      } catch {
        ctx.err(`${flags.f}: No such file or directory\n`);
        return 1;
      }
      return runScript(ctx, s, text, { ...run, file: flags.f }, reconnect);
    }
    if (ctx.stdin) return runScript(ctx, s, ctx.stdin, run, reconnect);
    ctx.err('opsipelago: interactive psql is not simulated here; run SQL with -c "...", -f file.sql or a here-document (psql <<\'EOF\' ... EOF)\n');
    return 1;
  }
}
