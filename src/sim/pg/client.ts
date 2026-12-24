/**
 * PostgreSQL connections for Python code in a notebook: libpq's rules (addresses, pg_hba.conf, passwords), one
 * backend per connection, transactions as the driver asks for them. The driver itself is `src/py/psycopg.ts`.
 */
import { registerPyCall, type PyHost } from '../pyhost';
import type { Session } from './engine';
import { cell } from './format';
import { attach, backends, detach } from './locks';
import { runStatement } from './psql';
import { connect, reloadCluster } from './server';
import { parse, splitStatements, SqlError } from './sql';
import { sqlState } from './sqlstate';

const LOST = 'consuming input failed: server closed the connection unexpectedly\n\tThis probably means the server terminated abnormally\n\tbefore or while processing the request.';

registerPyCall('pg.connect', (h, a) => {
  const text = (k: string) => (a[k] === null || a[k] === undefined || a[k] === '' ? undefined : String(a[k]));
  const user = text('user') ?? h.state.user;
  const db = text('dbname') ?? user;
  const r = connect(h.state, { host: text('host'), port: Number(a.port ?? 5432), user, db, password: text('password'), osUser: h.state.user });
  h.pass(5);
  if (!r.ok) return { error: { message: r.error } };
  const m = r.machine;
  const s: Session = {
    cluster: r.cluster,
    role: r.cluster.roles[r.user],
    db: r.db,
    now: Math.max(h.state.clock, m.clock),
    reload: () => reloadCluster(m),
    machine: m,
    settings: { application_name: text('application_name') ?? '' },
    wait: (ms) => {
      h.pass(ms);
      s.now = Math.max(s.now + ms, h.state.clock);
    },
  };
  attach(s, { app: text('application_name') ?? '', client: r.client });
  const id = h.nextId++;
  h.conns.set(id, s);
  return { id, user: r.user, dbname: r.db.name, pid: s.pid };
});

function session(h: PyHost, id: unknown): Session | null {
  const s = h.conns.get(Number(id)) as Session | undefined;
  return s && s.machine?.pg === s.cluster && backends(s.cluster).some((b) => b.pid === s.pid) ? s : null;
}

registerPyCall('pg.run', (h, a) => {
  const s = session(h, a.id);
  if (!s) return { error: { message: LOST, lost: true } };
  s.now = Math.max(s.now, h.state.clock);
  const notices: string[] = [];
  s.notice = (m) => notices.push(m);
  const status = () => (s.inTxn === 'explicit' ? (s.aborted ? 'INERROR' : 'INTRANS') : 'IDLE');
  try {
    let last: ReturnType<typeof runStatement> = {};
    for (const sql of splitStatements(String(a.sql)).filter((t) => t.trim())) {
      last = runStatement(s, sql, parse(sql));
      if (last.notice) notices.push(`NOTICE:  ${last.notice}`);
      if (last.warning) notices.push(`WARNING:  ${last.warning}`);
    }
    h.pass(1);
    const types = last.columns?.map((_, i) => last.types?.[i] ?? 'unknown');
    return {
      status: status(),
      tag: last.tag ?? '',
      notices,
      ...(last.columns ? { columns: last.columns, types, rows: (last.rows ?? []).map((r) => r.map((v, i) => (types![i] === 'numeric' && v !== null ? cell(v, last.scale?.[i]) : v))) } : {}),
    };
  } catch (e) {
    if (!(e instanceof SqlError)) throw e;
    h.pass(1);
    return { status: status(), notices, error: { message: e.message, detail: e.detail ?? null, hint: e.hint ?? null, sqlstate: sqlState(e.message) } };
  }
});

registerPyCall('pg.close', (h, a) => {
  const s = session(h, a.id);
  if (s) detach(s);
  h.conns.delete(Number(a.id));
  return {};
});
