/** pg_dump, pg_restore, createdb, dropdb, createuser, pg_lsclusters. */
import type { CommandContext, CommandDef } from '../shell/types';
import { execute, hasTablePriv, Session } from './engine';
import { VECTOR } from './extensions';
import { cell } from './format';
import { indexBody } from './indexes';
import { connOpts, open, parseFlags, runScript, sessionOf } from './psql';
import { clusterOf, connect, PG_VERSION, running } from './server';
import { SqlError } from './sql';
import type { Database } from './types';

const VERSION_LINE = `${PG_VERSION} (Ubuntu ${PG_VERSION}-0ubuntu0.24.04.2)`;

function copyValue(v: unknown, scale?: number): string {
  if (v === null) return '\\N';
  return cell(v as never, scale).replace(/\\/g, '\\\\').replace(/\t/g, '\\t').replace(/\n/g, '\\n');
}

const scaleOf = (type: string) => {
  const m = /\(\d+,(\d+)\)/.exec(type);
  return m ? Number(m[1]) : undefined;
};

function colType(t: string): string {
  return t.startsWith('vector') ? `public.${t}` : t === 'int' ? 'integer' : t === 'varchar' ? 'character varying' : t.replace(/^varchar\(/, 'character varying(');
}

/** pg_dump's plain SQL format. */
export function dumpSql(db: Database): string {
  const parts: string[] = [
    `--\n-- PostgreSQL database dump\n--\n\n-- Dumped from database version ${VERSION_LINE}\n-- Dumped by pg_dump version ${VERSION_LINE}\n\n`,
    `SET statement_timeout = 0;\nSET lock_timeout = 0;\nSET client_encoding = 'UTF8';\nSET standard_conforming_strings = on;\nSELECT pg_catalog.set_config('search_path', '', false);\nSET check_function_bodies = false;\nSET client_min_messages = warning;\n\nSET default_tablespace = '';\n\nSET default_table_access_method = heap;\n\n`,
  ];
  for (const x of Object.keys(db.extensions ?? {}).sort()) {
    parts.push(`--\n-- Name: ${x}; Type: EXTENSION; Schema: -; Owner: -\n--\n\nCREATE EXTENSION IF NOT EXISTS ${/\W/.test(x) ? `"${x}"` : x} WITH SCHEMA public;\n\n\n`);
    if (x === 'vector') parts.push(`--\n-- Name: EXTENSION vector; Type: COMMENT; Schema: -; Owner: \n--\n\nCOMMENT ON EXTENSION vector IS '${VECTOR.comment}';\n\n\n`);
  }
  const tables = Object.values(db.tables).sort((a, b) => (a.name < b.name ? -1 : 1));
  for (const t of tables) {
    parts.push(`--\n-- Name: ${t.name}; Type: TABLE; Schema: public; Owner: ${t.owner}\n--\n\nCREATE TABLE public.${t.name} (\n${t.columns.map((c) => `    ${c.name} ${colType(c.type)}${c.defaultValue !== undefined && !c.sequence ? ` DEFAULT ${c.defaultValue === 'now()' ? 'now()' : typeof c.defaultValue === 'string' ? `'${c.defaultValue}'` : String(c.defaultValue)}` : ''}${c.notNull ? ' NOT NULL' : ''}`).join(',\n')}\n);\n\n\nALTER TABLE public.${t.name} OWNER TO ${t.owner};\n\n`);
    for (const c of t.columns.filter((x) => x.sequence)) {
      parts.push(`--\n-- Name: ${c.sequence}; Type: SEQUENCE; Schema: public; Owner: ${t.owner}\n--\n\nCREATE SEQUENCE public.${c.sequence}\n    AS integer\n    START WITH 1\n    INCREMENT BY 1\n    NO MINVALUE\n    NO MAXVALUE\n    CACHE 1;\n\n\nALTER SEQUENCE public.${c.sequence} OWNER TO ${t.owner};\n\n--\n-- Name: ${c.sequence}; Type: SEQUENCE OWNED BY; Schema: public; Owner: ${t.owner}\n--\n\nALTER SEQUENCE public.${c.sequence} OWNED BY public.${t.name}.${c.name};\n\n\n`);
      parts.push(`--\n-- Name: ${t.name} ${c.name}; Type: DEFAULT; Schema: public; Owner: ${t.owner}\n--\n\nALTER TABLE ONLY public.${t.name} ALTER COLUMN ${c.name} SET DEFAULT nextval('public.${c.sequence}'::regclass);\n\n\n`);
    }
  }
  for (const t of tables) {
    parts.push(`--\n-- Data for Name: ${t.name}; Type: TABLE DATA; Schema: public; Owner: ${t.owner}\n--\n\nCOPY public.${t.name} (${t.columns.map((c) => c.name).join(', ')}) FROM stdin;\n${t.rows.map((r) => r.map((v, i) => copyValue(v, scaleOf(t.columns[i].type))).join('\t') + '\n').join('')}\\.\n\n\n`);
  }
  for (const t of tables) {
    for (const c of t.columns.filter((x) => x.sequence)) {
      parts.push(`--\n-- Name: ${c.sequence}; Type: SEQUENCE SET; Schema: public; Owner: ${t.owner}\n--\n\nSELECT pg_catalog.setval('public.${c.sequence}', ${Math.max(1, db.sequences[c.sequence!] ?? 1)}, ${(db.sequences[c.sequence!] ?? 0) > 0});\n\n\n`);
    }
  }
  for (const t of tables) {
    const pk = t.columns.filter((c) => c.primaryKey).map((c) => c.name);
    if (pk.length) parts.push(`--\n-- Name: ${t.name} ${t.name}_pkey; Type: CONSTRAINT; Schema: public; Owner: ${t.owner}\n--\n\nALTER TABLE ONLY public.${t.name}\n    ADD CONSTRAINT ${t.name}_pkey PRIMARY KEY (${pk.join(', ')});\n\n\n`);
    for (const i of (t.indexes ?? []).filter((x) => x.constraint)) {
      parts.push(`--\n-- Name: ${t.name} ${i.name}; Type: CONSTRAINT; Schema: public; Owner: ${t.owner}\n--\n\nALTER TABLE ONLY public.${t.name}\n    ADD CONSTRAINT ${i.name} UNIQUE (${i.columns.join(', ')});\n\n\n`);
    }
  }
  // Indexes (pg_dump leaves out invalid ones).
  for (const t of tables) {
    for (const i of [...(t.indexes ?? [])].filter((x) => !x.constraint && x.valid).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      parts.push(`--\n-- Name: ${i.name}; Type: INDEX; Schema: public; Owner: ${t.owner}\n--\n\nCREATE ${i.unique ? 'UNIQUE ' : ''}INDEX ${i.name} ON public.${t.name} USING ${indexBody(i).replace(/ vector_/, ' public.vector_')};\n\n\n`);
    }
  }
  for (const t of tables) {
    for (const [role, privs] of Object.entries(t.grants)) {
      if (!privs.length) continue;
      parts.push(`--\n-- Name: TABLE ${t.name}; Type: ACL; Schema: public; Owner: ${t.owner}\n--\n\nGRANT ${privs.length === 5 ? 'ALL' : [...privs].sort().join(',')} ON TABLE public.${t.name} TO ${role === 'PUBLIC' ? 'PUBLIC' : role};\n\n\n`);
    }
  }
  parts.push('--\n-- PostgreSQL database dump complete\n--\n\n');
  return parts.join('');
}

const CUSTOM_MAGIC = 'PGDMP\u0001\u000f\u0000\u0004\u0008\u0001\u0001\u0001';

function b64(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function unb64(s: string): string {
  const bin = atob(s);
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

function fail(ctx: CommandContext, prog: string, msg: string, code = 1): number {
  ctx.err(`${prog}: error: ${msg}\n`);
  return code;
}

function connectFor(ctx: CommandContext, prog: string, args: string[], dbArg?: string): { s: Session; positional: string[]; bools: Set<string>; flags: Record<string, string> } | number {
  let p;
  try {
    p = parseFlags(args);
  } catch (e) {
    return fail(ctx, prog, (e as Error).message);
  }
  const o = connOpts(ctx, p.flags, dbArg !== undefined ? [dbArg] : p.positional);
  const c = open(ctx, o);
  if (!c.ok) return fail(ctx, prog, c.error);
  return { s: sessionOf(ctx, c), positional: p.positional, bools: p.bools, flags: p.flags };
}

/** Split flags that take values for pg_dump/pg_restore (-F c, -f file, -d db, -O owner...). */
function splitArgs(args: string[], valued: string[]): { rest: string[]; vals: Record<string, string>; bools: Set<string> } {
  const vals: Record<string, string> = {};
  const bools = new Set<string>();
  const rest: string[] = [];
  const longMap: Record<string, string> = { format: 'F', file: 'f', dbname: 'd', clean: 'c', 'if-exists': 'if-exists', create: 'C', list: 'l', owner: 'O', 'no-owner': 'no-owner' };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const lm = /^--([\w-]+)(?:=(.*))?$/.exec(a);
    if (lm && longMap[lm[1]]) {
      const k = longMap[lm[1]];
      if (valued.includes(k)) vals[k] = lm[2] ?? args[++i];
      else bools.add(k);
      continue;
    }
    const sm = /^-([A-Za-z])(.*)$/.exec(a);
    if (sm && valued.includes(sm[1])) {
      vals[sm[1]] = sm[2] || args[++i];
      continue;
    }
    if (sm && !['h', 'p', 'U'].includes(sm[1])) {
      for (const ch of sm[1] + sm[2]) bools.add(ch);
      continue;
    }
    rest.push(a);
    if (sm && ['h', 'p', 'U'].includes(sm[1]) && !sm[2]) rest.push(args[++i]);
  }
  return { rest, vals, bools };
}

export const pgDump: CommandDef = {
  name: 'pg_dump',
  summary: 'back up a PostgreSQL database (plain SQL or custom format)',
  run(ctx) {
    const { rest, vals } = splitArgs(ctx.args, ['F', 'f', 'd', 't']);
    const c = connectFor(ctx, 'pg_dump', vals.d ? [...rest, '-d', vals.d] : rest);
    if (typeof c === 'number') return c;
    const db = c.s.db;
    const denied = Object.values(db.tables).find((t) => !hasTablePriv(c.s, t, 'SELECT'));
    if (denied) return fail(ctx, 'pg_dump', `query failed: ERROR:  permission denied for table ${denied.name}\npg_dump: detail: Query was: LOCK TABLE public.${denied.name} IN ACCESS SHARE MODE`);
    let sql = dumpSql(db);
    if (vals.t) {
      const only = db.tables[vals.t];
      if (!only) return fail(ctx, 'pg_dump', `no matching tables were found for pattern "${vals.t}"`);
      sql = dumpSql({ ...db, tables: { [only.name]: only } });
    }
    const format = (vals.F ?? 'p').toLowerCase();
    if (!['p', 'plain', 'c', 'custom'].includes(format)) return fail(ctx, 'pg_dump', `opsipelago: pg_dump format "${vals.F}" is not simulated (plain, custom)`);
    const custom = format.startsWith('c');
    const out = custom ? `${CUSTOM_MAGIC}${db.name}\n${b64(sql)}\n` : sql;
    if (vals.f) {
      try {
        ctx.vfs.writeFile(ctx.resolve(vals.f), out);
      } catch (e) {
        return fail(ctx, 'pg_dump', `could not open output file "${vals.f}": ${(e as Error).message}`);
      }
      return 0;
    }
    if (custom && ctx.stdoutIsTTY) return fail(ctx, 'pg_dump', 'opsipelago: refusing to write a custom-format archive to the terminal; use -f file or a redirect');
    ctx.out(out);
    return 0;
  },
};

export const pgRestore: CommandDef = {
  name: 'pg_restore',
  summary: 'restore a custom-format pg_dump archive',
  run(ctx) {
    const { rest, vals, bools } = splitArgs(ctx.args, ['d', 'f']);
    const fileArg = rest.filter((a, i) => !['-h', '-p', '-U'].includes(rest[i - 1] ?? '') && !a.startsWith('-')).pop();
    let text: string;
    try {
      text = fileArg ? ctx.vfs.readFile(ctx.resolve(fileArg)) : ctx.stdin;
    } catch {
      return fail(ctx, 'pg_restore', `could not open input file "${fileArg}": No such file or directory`);
    }
    if (!text.startsWith('PGDMP')) return fail(ctx, 'pg_restore', 'input file appears to be a text format dump. Please use psql.');
    const [, payload] = text.slice(CUSTOM_MAGIC.length).split('\n');
    const sql = unb64(payload);
    if (bools.has('l')) {
      const toc = [...sql.matchAll(/^-- Name: ([^;]+); Type: ([^;]+); Schema: (\S+); Owner: (\S+)$/gm)].map((m, i) => `${i + 200}; 1259 ${16384 + i} ${m[2]} ${m[3]} ${m[1]} ${m[4]}`);
      ctx.out(`;\n; Archive created at ${new Date(ctx.state.clock).toISOString().replace('T', ' ').slice(0, 19)} UTC\n;     dbname: ${text.slice(CUSTOM_MAGIC.length).split('\n')[0]}\n;     TOC Entries: ${toc.length}\n;     Format: CUSTOM\n;\n${toc.join('\n')}\n`);
      return 0;
    }
    if (!vals.d) {
      ctx.out(sql);
      return 0;
    }
    const conn = rest.filter((a) => a !== fileArg);
    if (bools.has('C')) {
      const admin = connectFor(ctx, 'pg_restore', [...conn, '-d', vals.d]);
      if (typeof admin === 'number') return admin;
      const name = text.slice(CUSTOM_MAGIC.length).split('\n')[0];
      try {
        execute(admin.s, { kind: 'createDatabase', name });
      } catch (e) {
        return fail(ctx, 'pg_restore', `could not execute query: ERROR:  ${(e as SqlError).message}`);
      }
      vals.d = name;
    }
    const c = connectFor(ctx, 'pg_restore', [...conn, '-d', vals.d]);
    if (typeof c === 'number') return c;
    let script = sql;
    if (bools.has('c')) {
      const drops = [...sql.matchAll(/^CREATE TABLE public\.(\w+)/gm)].map((m) => `DROP TABLE ${bools.has('if-exists') ? 'IF EXISTS ' : ''}public.${m[1]};`);
      script = drops.join('\n') + '\n' + script;
    }
    let errors = 0;
    const collect: CommandContext = {
      ...ctx,
      out: () => undefined,
      err: (t: string) => {
        const m = /ERROR:\s+(.*)/.exec(t);
        if (m) {
          errors++;
          ctx.err(`pg_restore: error: could not execute query: ERROR:  ${m[1]}\n`);
        }
      },
    };
    runScript(collect, c.s, script, { tuplesOnly: false, unaligned: false, sep: '|', quiet: true, stopOnError: bools.has('e'), vars: {} }, { reconnect: () => null });
    if (errors) {
      ctx.err(`pg_restore: warning: errors ignored on restore: ${errors}\n`);
      return 1;
    }
    return 0;
  },
};

function simpleSql(prog: string, build: (name: string, opts: Set<string>, vals: Record<string, string>) => string, verb: string): CommandDef {
  return {
    name: prog,
    summary: `${verb} (a wrapper around SQL)`,
    run(ctx) {
      const { rest, vals, bools } = splitArgs(ctx.args, ['O']);
      const name = rest.filter((a, i) => !a.startsWith('-') && !['-h', '-p', '-U'].includes(rest[i - 1] ?? '')).pop();
      if (!name) return fail(ctx, prog, `missing required argument ${prog === 'createuser' ? 'role' : 'database'} name`);
      if (bools.has('P') || bools.has('W')) return fail(ctx, prog, `opsipelago: ${prog} cannot prompt for a password here; set it with psql -c "ALTER ROLE ... PASSWORD '...'"`);
      const conn = rest.filter((a) => a !== name);
      const c = connectFor(ctx, prog, [...conn, '-d', 'postgres']);
      if (typeof c === 'number') return c;
      const runSql = runScript({ ...ctx, out: () => undefined, err: (t: string) => ctx.err(t.replace(/^ERROR:\s+/, `${prog}: error: ${verb} failed: ERROR:  `)) }, c.s, build(name, bools, vals) + ';', { tuplesOnly: false, unaligned: false, sep: '|', quiet: true, stopOnError: true, vars: {} }, { reconnect: () => null });
      return runSql ? 1 : 0;
    },
  };
}

export const createdb = simpleSql('createdb', (n, _b, v) => `CREATE DATABASE ${n}${v.O ? ` OWNER ${v.O}` : ''}`, 'database creation');
export const dropdb = simpleSql('dropdb', (n) => `DROP DATABASE ${n}`, 'database removal');
export const createuser = simpleSql('createuser', (n, b) => `CREATE ROLE ${n} ${b.has('s') ? 'SUPERUSER ' : ''}${b.has('d') ? 'CREATEDB ' : ''}${b.has('L') ? 'NOLOGIN' : 'LOGIN'}`, 'creation of new role');

export const pgLsclusters: CommandDef = {
  name: 'pg_lsclusters',
  summary: 'show information about all PostgreSQL clusters',
  run(ctx) {
    if (!ctx.state.systemd?.binaries['/usr/lib/postgresql/16/bin/postgres']) {
      ctx.err("Command 'pg_lsclusters' not found, but can be installed with:\nsudo apt install postgresql-common\n");
      return 127;
    }
    const c = clusterOf(ctx.state);
    const up = running(ctx.state);
    ctx.out(`Ver Cluster Port Status Owner    Data directory              Log file\n16  main    ${c.loaded.port} ${up ? 'online' : 'down  '} postgres /var/lib/postgresql/16/main /var/log/postgresql/postgresql-16-main.log\n`);
    return 0;
  },
};


/** pg_isready: is the server accepting connections? (No authentication is attempted.) */
export const pgIsready: CommandDef = {
  name: 'pg_isready',
  summary: 'check the connection status of a PostgreSQL server',
  run(ctx) {
    let host: string | undefined;
    let port = 5432;
    let quiet = false;
    for (let i = 0; i < ctx.args.length; i++) {
      const a = ctx.args[i];
      const val = () => ctx.args[++i];
      if (a === '-h' || a === '--host') host = val();
      else if (a.startsWith('--host=')) host = a.slice(7);
      else if (a === '-p' || a === '--port') port = Number(val());
      else if (a.startsWith('--port=')) port = Number(a.slice(7));
      else if (a === '-U' || a === '-d' || a === '-t' || a === '--username' || a === '--dbname' || a === '--timeout') val();
      else if (a === '-q' || a === '--quiet') quiet = true;
      else {
        ctx.err(`pg_isready: error: opsipelago: option ${a} is not simulated\n`);
        return 3;
      }
    }
    const where = `${host && !host.startsWith('/') ? host : '/var/run/postgresql'}:${port}`;
    const r = connect(ctx.state, { host, port, user: 'postgres', db: 'postgres', osUser: ctx.state.user });
    const say = (s: string) => {
      if (!quiet) ctx.out(`${where} - ${s}\n`);
    };
    // Any answer from the server (even an authentication error) means it accepts connections.
    if (r.ok || /FATAL|fe_sendauth/.test(r.error)) return say('accepting connections'), 0;
    if (/could not translate host name/.test(r.error)) return say('no attempt'), 3;
    return say('no response'), 2;
  },
};
