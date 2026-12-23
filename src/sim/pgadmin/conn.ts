/**
 * pgAdmin's database connections. Each is a real client backend on the server (pg_stat_activity shows
 * "pgAdmin 4 - DB:shop" for the Object Explorer, "pgAdmin 4 - CONN:1234567" for a Query Tool), opened from the
 * machine pgAdmin runs on, so pg_hba.conf, passwords and privileges apply. Between requests a connection is plain
 * data (`PgAdminConn`): its session is rebuilt from it for each request, and a terminated backend is a lost
 * connection.
 */
import { findMachine, worldOf } from '../machines';
import type { Session } from '../pg/engine';
import { cell } from '../pg/format';
import { attach, backends, detach } from '../pg/locks';
import { runStatement } from '../pg/psql';
import { connect, reloadCluster } from '../pg/server';
import { parse, splitStatements, SqlError } from '../pg/sql';
import type { Value } from '../pg/types';
import type { SimState } from '../state';
import type { PgAdminConn, PgAdminServer, PgAdminState, PlanNode, QueryOutcome } from './types';

export const LOST = 'server closed the connection unexpectedly\n\tThis probably means the server terminated abnormally\n\tbefore or while processing the request.';

/** The application_name pgAdmin sets. */
export const appName = (c: { kind: string; id: number; db: string }) => (c.kind === 'browser' ? `pgAdmin 4 - DB:${c.db}` : `pgAdmin 4 - CONN:${1_000_000 + ((c.id * 7_919_011) % 9_000_000)}`);

/** Passwords pgAdmin holds for a connected server, for this run of the app (not saved: plain data would keep them). */
const held = new WeakMap<PgAdminState, Map<number, string>>();
export function heldPassword(db: PgAdminState, serverId: number): string | undefined {
  return held.get(db)?.get(serverId);
}
function hold(db: PgAdminState, serverId: number, password: string | undefined): void {
  if (password === undefined) return;
  if (!held.has(db)) held.set(db, new Map());
  held.get(db)!.set(serverId, password);
}

const world = (m: SimState) => worldOf(m) ?? m;

function tick(m: SimState, ms: number): void {
  m.clock += ms;
  const w = worldOf(m);
  if (w) w.clock = Math.max(w.clock, m.clock);
}

/** The server machine a connection lives on. */
function serverMachine(m: SimState, hostname: string): SimState | undefined {
  if (m.hostname === hostname) return m;
  return findMachine(world(m), hostname);
}

/** Open a connection (libpq from the pgAdmin machine). Returns the error text when it fails. */
export function openConn(m: SimState, srv: PgAdminServer, kind: 'browser' | 'query', db: string, password: string | undefined, owner: string): PgAdminConn | string {
  const pa = m.pgadmin!;
  const pw = password ?? srv.password ?? heldPassword(pa, srv.id);
  const r = connect(m, { host: srv.host, port: srv.port, user: srv.username, db, password: pw, osUser: 'www-data' });
  if (!r.ok) return r.error;
  hold(pa, srv.id, pw);
  const id = pa.nextId++;
  const conn: PgAdminConn = { id, kind, serverId: srv.id, owner, machine: r.machine.hostname, pid: 0, db, user: r.user };
  const s = build(m, conn, r.machine)!;
  attach(s, { app: appName(conn), client: r.client });
  conn.pid = s.pid!;
  if (kind === 'query') {
    const prefs = pa.prefs[owner];
    conn.autoCommit = prefs?.autoCommit ?? true;
    conn.autoRollback = prefs?.autoRollback ?? true;
    conn.editor = '';
    conn.history = [];
  }
  pa.conns.push(conn);
  return conn;
}

function build(m: SimState, conn: PgAdminConn, target?: SimState, notices?: string[]): Session | null {
  const t = target ?? serverMachine(m, conn.machine);
  const c = t?.pg;
  if (!t || !c || !c.databases[conn.db] || !c.roles[conn.user]) return null;
  const s: Session = {
    cluster: c,
    role: c.roles[conn.user],
    db: c.databases[conn.db],
    now: Math.max(m.clock, t.clock),
    reload: () => reloadCluster(t),
    machine: t,
    settings: conn.settings ?? { application_name: appName(conn) },
    inTxn: conn.inTxn,
    aborted: conn.aborted,
    wait: (ms) => {
      tick(m, ms);
      s.now = Math.max(s.now + ms, m.clock);
    },
    notice: (msg) => notices?.push(msg),
  };
  if (conn.pid) s.pid = conn.pid;
  return s;
}

/** Is the connection's backend still there? */
export function alive(m: SimState, conn: PgAdminConn): boolean {
  const c = serverMachine(m, conn.machine)?.pg;
  return !!c && backends(c).some((b) => b.pid === conn.pid);
}

/** Transaction status the Query Tool shows next to its buttons. */
export function txnStatus(m: SimState, conn: PgAdminConn): 'idle' | 'in transaction' | 'in error' | 'lost' {
  const c = serverMachine(m, conn.machine)?.pg;
  const b = c && backends(c).find((x) => x.pid === conn.pid);
  if (!b) return 'lost';
  if (b.state === 'idle in transaction (aborted)') return 'in error';
  return b.xactStart !== null ? 'in transaction' : 'idle';
}

/** Close a connection: an open transaction is committed or rolled back first (the Query Tool asks which). */
export function closeConn(m: SimState, conn: PgAdminConn, commit = false): void {
  const pa = m.pgadmin!;
  if (alive(m, conn)) {
    const s = build(m, conn);
    if (s) {
      if (s.inTxn === 'explicit') runOne(s, commit && !s.aborted ? 'COMMIT' : 'ROLLBACK');
      detach(s);
    }
  }
  pa.conns = pa.conns.filter((x) => x !== conn);
}

function runOne(s: Session, sql: string) {
  return runStatement(s, sql, parse(sql));
}

/** SQLSTATE codes pgAdmin prints under an error, for the messages the simulator produces. */
const SQLSTATES: [RegExp, string][] = [
  [/^relation ".*" does not exist/, '42P01'],
  [/^column .* does not exist/, '42703'],
  [/^syntax error/, '42601'],
  [/^duplicate key value/, '23505'],
  [/^could not create unique index/, '23505'],
  [/^permission denied/, '42501'],
  [/^must be owner/, '42501'],
  [/^canceling statement due to statement timeout/, '57014'],
  [/^canceling statement due to lock timeout/, '55P03'],
  [/^canceling statement due to user request/, '57014'],
  [/^could not obtain lock/, '55P03'],
  [/^current transaction is aborted/, '25P02'],
  [/^cannot execute .* in a read-only transaction/, '25006'],
  [/cannot run inside a transaction block/, '25001'],
  [/^role ".*" already exists/, '42710'],
  [/^role ".*" does not exist/, '42704'],
  [/^relation ".*" already exists/, '42P07'],
  [/^null value in column/, '23502'],
  [/^insert or update on table .* violates foreign key/, '23503'],
  [/^invalid input syntax/, '22P02'],
  [/^division by zero/, '22012'],
];

export function sqlState(message: string): string {
  return SQLSTATES.find(([re]) => re.test(message))?.[1] ?? 'XX000';
}

function errorMessage(e: SqlError): string {
  return `ERROR:  ${e.message}${e.detail ? `\nDETAIL:  ${e.detail}` : ''}${e.hint ? `\nHINT:  ${e.hint}` : ''}\n\nSQL state: ${sqlState(e.message)}`;
}

/** EXPLAIN's text as a tree of nodes (pgAdmin draws it as "Graphical" and "Analysis"). */
export function planTree(lines: string[]): PlanNode | undefined {
  if (!lines.length) return undefined;
  const split = (text: string): PlanNode => {
    const i = text.indexOf('  (');
    return { label: i >= 0 ? text.slice(0, i) : text, detail: i >= 0 ? [text.slice(i + 2)] : [], children: [] };
  };
  const root = split(lines[0].trim());
  const stack: { node: PlanNode; indent: number }[] = [{ node: root, indent: -1 }];
  for (const line of lines.slice(1)) {
    const child = /^(\s*)->\s+(.*)$/.exec(line);
    if (child) {
      const indent = child[1].length;
      while (stack.length > 1 && stack[stack.length - 1].indent >= indent) stack.pop();
      const node = split(child[2]);
      stack[stack.length - 1].node.children.push(node);
      stack.push({ node, indent });
    } else if (/^(Planning|Execution) Time:/.test(line.trim())) root.detail.push(line.trim());
    else stack[stack.length - 1].node.detail.push(line.trim());
  }
  return root;
}

const show = (v: Value, scale?: number): string | null => (v === null ? null : cell(v, scale));

/**
 * Execute the editor's script in a Query Tool the way pgAdmin does: auto-commit on, each statement commits; off, a
 * transaction is opened first and stays open until Commit or Rollback (with "auto rollback" after an error). The
 * last statement's rows are shown; tags and notices go to Messages.
 */
export function execute(m: SimState, conn: PgAdminConn, sql: string, mode: 'run' | 'explain' | 'analyze' = 'run'): QueryOutcome {
  const at = m.clock;
  const notices: string[] = [];
  const out: QueryOutcome = { sql, at, ms: 0, ok: false, messages: '' };
  const s = alive(m, conn) ? build(m, conn, undefined, notices) : null;
  if (!s) {
    out.lost = true;
    out.messages = LOST;
    conn.last = out;
    return out;
  }
  const started = m.clock;
  const tags: string[] = [];
  let last: { columns?: string[]; rows?: Value[][]; scale?: (number | undefined)[] } | undefined;
  const texts = splitStatements(sql).filter((t) => t.trim());
  try {
    if (!texts.length) throw new SqlError('syntax error at end of input');
    if (!conn.autoCommit && s.inTxn !== 'explicit') runOne(s, 'BEGIN');
    texts.forEach((text, i) => {
      const body = mode !== 'run' && i === texts.length - 1 ? `EXPLAIN ${mode === 'analyze' ? '(ANALYZE) ' : ''}${text}` : text;
      const r = runStatement(s, body, parse(body));
      if (r.warning) notices.push(`WARNING:  ${r.warning}`);
      if (r.notice) notices.push(`NOTICE:  ${r.notice}`);
      if (r.columns) last = r;
      else if (r.tag) tags.push(r.tag);
    });
    out.ok = true;
  } catch (e) {
    if (!(e instanceof SqlError)) throw e;
    notices.push(errorMessage(e));
    if (s.inTxn === 'explicit' && conn.autoRollback && !conn.autoCommit) {
      runOne(s, 'ROLLBACK');
    }
  }
  tick(m, 1);
  const ms = 28 + (m.clock - started) + Math.min(900, Math.round((last?.rows?.length ?? 0) / 40));
  out.ms = ms;
  if (out.ok && last?.columns) {
    out.columns = last.columns;
    out.rows = (last.rows ?? []).map((r) => r.map((v, i) => show(v, last!.scale?.[i])));
    if (mode !== 'run') out.plan = planTree(out.rows.map((r) => r[0] ?? ''));
  }
  const tail = out.ok
    ? last?.columns && !tags.length
      ? `Successfully run. Total query runtime: ${ms} msec.\n${out.rows!.length} rows affected.`
      : `Query returned successfully in ${ms} msec.`
    : `Query returned with error in ${ms} msec.`;
  const shown = notices.map((n) => n.replace('Real psql would wait until that transaction ends; the simulation cancels it after 60 s, as Ctrl+C would.', 'pgAdmin would keep waiting until that transaction ends; the simulation cancels it after 60 s, as the Cancel button would.'));
  out.messages = [...shown, ...tags].join('\n\n') + (notices.length || tags.length ? '\n\n' : '') + tail;
  conn.inTxn = s.inTxn;
  conn.aborted = s.aborted;
  conn.settings = s.settings;
  conn.last = out;
  conn.editor = sql;
  conn.history = [{ sql, at, ok: out.ok, ms }, ...(conn.history ?? [])].slice(0, 50);
  return out;
}

/** The Commit or Rollback button. */
export function endTxn(m: SimState, conn: PgAdminConn, commit: boolean): QueryOutcome {
  const s = alive(m, conn) ? build(m, conn) : null;
  const out: QueryOutcome = { sql: commit ? 'COMMIT' : 'ROLLBACK', at: m.clock, ms: 21, ok: !!s, messages: LOST, ...(s ? {} : { lost: true }) };
  if (s) {
    const r = runOne(s, commit ? 'COMMIT' : 'ROLLBACK');
    out.messages = `${r.tag}${r.warning ? `\n\nWARNING:  ${r.warning}` : ''}\n\nQuery returned successfully in 21 msec.`;
    conn.inTxn = s.inTxn;
    conn.aborted = s.aborted;
  }
  conn.last = out;
  tick(m, 1);
  return out;
}

/** A query as the connected role (the dashboard, cancel and terminate): rows or the error text. */
export function query(m: SimState, conn: PgAdminConn, sql: string): { columns: string[]; rows: (string | null)[][] } | { error: string } {
  const s = alive(m, conn) ? build(m, conn) : null;
  if (!s) return { error: LOST };
  try {
    let r: ReturnType<typeof runOne> = {} as ReturnType<typeof runOne>;
    for (const text of splitStatements(sql).filter((x) => x.trim())) r = runOne(s, text);
    return { columns: r.columns ?? [], rows: (r.rows ?? []).map((row) => row.map((v, i) => show(v, r.scale?.[i]))) };
  } catch (e) {
    if (!(e instanceof SqlError)) throw e;
    return { error: e.message };
  } finally {
    conn.inTxn = s.inTxn;
  }
}

/** The server machine's cluster (properties read the catalog directly). */
export function clusterOf(m: SimState, conn: PgAdminConn) {
  return serverMachine(m, conn.machine)?.pg;
}
