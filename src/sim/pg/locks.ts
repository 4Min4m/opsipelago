/**
 * Backends and table locks: every client connection is a backend (pg_stat_activity); statements take table
 * locks with PostgreSQL's conflict table and queue behind conflicting holders *and* earlier waiters (a waiting
 * ACCESS EXCLUSIVE blocks the SELECTs that come after it). A blocked statement honours lock_timeout and
 * statement_timeout; with neither, psql would wait for ever, so the simulation cancels it after a minute as
 * Ctrl+C would, and says so. Seeded backends (initialState.postgresSessions) hold locks or wait for them,
 * and run their statement once their lock is granted.
 */
import type { Session } from './engine';
import { backendHooks, endTransaction, txnEndHooks } from './txn';
import { intervalSeconds, relOid, sqlFunctions, sqlFunctionTypes, stamp } from './expr';
import { systemRelations } from './select';
import { SqlError } from './sql';
import type { Backend, PgCluster, Value } from './types';

export type LockMode = 'AccessShareLock' | 'RowShareLock' | 'RowExclusiveLock' | 'ShareUpdateExclusiveLock' | 'ShareLock' | 'ShareRowExclusiveLock' | 'ExclusiveLock' | 'AccessExclusiveLock';
const MODES: LockMode[] = ['AccessShareLock', 'RowShareLock', 'RowExclusiveLock', 'ShareUpdateExclusiveLock', 'ShareLock', 'ShareRowExclusiveLock', 'ExclusiveLock', 'AccessExclusiveLock'];

/** PostgreSQL's table-level lock conflicts (by index in MODES). */
const CONFLICTS: number[][] = [[7], [6, 7], [4, 5, 6, 7], [3, 4, 5, 6, 7], [2, 3, 5, 6, 7], [2, 3, 4, 5, 6, 7], [1, 2, 3, 4, 5, 6, 7], [0, 1, 2, 3, 4, 5, 6, 7]];
export const conflicts = (a: LockMode, b: LockMode) => CONFLICTS[MODES.indexOf(a)].includes(MODES.indexOf(b));

/** LOCK TABLE ... IN <mode> MODE. */
export function lockMode(words: string): LockMode {
  const m = words.toLowerCase().replace(/\s+/g, ' ').trim();
  const map: Record<string, LockMode> = { 'access share': 'AccessShareLock', 'row share': 'RowShareLock', 'row exclusive': 'RowExclusiveLock', 'share update exclusive': 'ShareUpdateExclusiveLock', share: 'ShareLock', 'share row exclusive': 'ShareRowExclusiveLock', exclusive: 'ExclusiveLock', 'access exclusive': 'AccessExclusiveLock' };
  if (!map[m]) throw new SqlError(`syntax error at or near "${m.split(' ').pop()}"`);
  return map[m];
}

/** The time a blocked statement may wait: the smaller of lock_timeout and statement_timeout (ms, 0 = none). */
/** A time setting (lock_timeout, statement_timeout) in ms: the session's SET, else postgresql.conf; 0 = off. */
export function settingMs(s: Session, k: string): number {
  const v = s.settings?.[k] ?? s.cluster.loaded.conf?.[k] ?? '0';
  if (/^\d+$/.test(v)) return Number(v);
  const sec = intervalSeconds(v.replace(/(\d)(ms|s|min|h|d)$/, '$1 $2'));
  return sec === null ? 0 : sec * 1000;
}

/** A statement that writes `rows` rows takes about 20 µs a row (heap, WAL, index entries); past statement_timeout it is cancelled. */
export const WRITE_MS_PER_ROW = 0.02;
export function checkWriteTime(s: Session, rows: number): void {
  const limit = settingMs(s, 'statement_timeout');
  if (limit && rows * WRITE_MS_PER_ROW > limit) throw new SqlError('canceling statement due to statement timeout');
}

function timeoutMs(s: Session): { ms: number; which: 'lock' | 'statement' } | null {
  const ms = (k: string) => settingMs(s, k);
  const lock = ms('lock_timeout'), stmt = ms('statement_timeout');
  if (!lock && !stmt) return null;
  if (lock && (!stmt || lock <= stmt)) return { ms: lock, which: 'lock' };
  return { ms: stmt, which: 'statement' };
}

export function backends(c: PgCluster): Backend[] {
  return (c.backends ??= []);
}

const me = (s: Session) => (s.pid ? backends(s.cluster).find((b) => b.pid === s.pid) : undefined);

/** Who stands in the way of `mode` on `table`: holders, then earlier waiters (the lock queue). */
function blockers(c: PgCluster, db: string, table: string, mode: LockMode, self?: number): Backend[] {
  return backends(c).filter((b) => b.pid !== self && b.locks.some((l) => l.db === db && l.table === table && conflicts(mode, l.mode)));
}

/** Take a table lock for this session's transaction (a no-op for internal sessions without a backend). */
export function acquire(s: Session, table: string, mode: LockMode, nowait = false): void {
  const b = me(s);
  if (!b) return;
  if (b.locks.some((l) => l.db === s.db.name && l.table === table && l.granted && MODES.indexOf(l.mode) >= MODES.indexOf(mode))) {
    if (transactional(mode)) remember(s, b, table);
    return;
  }
  const blocked = blockers(s.cluster, s.db.name, table, mode, b.pid);
  if (blocked.length) {
    if (nowait) throw new SqlError(`could not obtain lock on relation "${table}"`);
    waitFor(s, table, blocked);
  }
  b.locks.push({ db: s.db.name, table, mode, granted: true });
  if (transactional(mode)) remember(s, b, table);
}

/** Writes a rollback undoes; CONCURRENTLY builds and drops (SHARE UPDATE EXCLUSIVE) commit in stages of their own. */
const transactional = (mode: LockMode) => mode !== 'AccessShareLock' && mode !== 'ShareUpdateExclusiveLock';

/** Before the first write to a table in this transaction: keep a copy for a rollback. */
function remember(s: Session, b: Backend, table: string): void {
  const key = `${s.db.name}/${table}`;
  b.undo ??= {};
  if (key in b.undo) return;
  const t = s.db.tables[table];
  b.undo[key] = t ? structuredClone(t) : null;
}

/** CREATE TABLE inside a transaction: a rollback drops it again. */
export function rememberCreated(s: Session, table: string): void {
  const b = me(s);
  if (!b) return;
  b.undo ??= {};
  const key = `${s.db.name}/${table}`;
  if (!(key in b.undo)) b.undo[key] = null;
}

/** Undo every write of the backend's transaction (ROLLBACK, a terminated or disconnected session). */
export function rollbackBackend(c: PgCluster, b: Backend): void {
  for (const [key, t] of Object.entries(b.undo ?? {})) {
    const i = key.indexOf('/');
    const db = c.databases[key.slice(0, i)];
    if (!db) continue;
    const name = key.slice(i + 1);
    if (t) db.tables[name] = t;
    else delete db.tables[name];
  }
  b.undo = undefined;
}

function waitFor(s: Session, table: string, blocked: Backend[]): void {
  const ends = blocked.map((x) => x.until).filter((u): u is number => u !== undefined);
  const releaseAt = ends.length === blocked.length ? Math.max(...ends) : undefined;
  const limit = timeoutMs(s);
  if (releaseAt !== undefined && (!limit || releaseAt - s.now <= limit.ms)) {
    // The holders commit on their own: wait for them.
    s.wait?.(Math.max(0, releaseAt - s.now));
    settle(s.cluster, s.now);
    return;
  }
  if (limit) {
    s.wait?.(limit.ms);
    throw new SqlError(`canceling statement due to ${limit.which} timeout`);
  }
  s.notice?.(`opsipelago: this statement waits for a lock on "${table}" held or awaited by PID ${blocked.map((x) => x.pid).join(', ')}. Real psql would wait until that transaction ends; the simulation cancels it after 60 s, as Ctrl+C would. Set lock_timeout, or find the blocker in pg_stat_activity.`);
  s.wait?.(60_000);
  throw new SqlError('canceling statement due to user request');
}

/** Seeded holders whose time has come commit; waiters whose lock is free get it and run their statement. */
export function settle(c: PgCluster, now: number, run?: (b: Backend) => void): void {
  for (const b of backends(c)) {
    if (b.until !== undefined && b.until <= now) release(b, now);
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const b of backends(c)) {
      const w = b.locks.find((l) => !l.granted);
      if (!w) continue;
      const ahead = backends(c).filter((x) => x !== b && x.locks.some((l) => l.db === w.db && l.table === w.table && conflicts(w.mode, l.mode) && (l.granted || backends(c).indexOf(x) < backends(c).indexOf(b))));
      if (ahead.length) continue;
      w.granted = true;
      b.waitEventType = undefined;
      b.waitEvent = undefined;
      changed = true;
      if (run) run(b);
      else if (b.then) backendHooks.run?.(c, b, now);
      b.then = undefined;
      b.state = b.after ?? 'idle';
      b.stateChange = now;
      if (b.state === 'idle') release(b, now);
    }
  }
}

function release(b: Backend, now: number): void {
  b.locks = [];
  b.until = undefined;
  if (b.state !== 'active') {
    b.state = 'idle';
    b.xactStart = null;
    b.stateChange = now;
  }
}

// ---------------------------------------------------------------- client backends

/** Register a client connection; psql calls this once connected. */
export function attach(s: Session, info: { app?: string; client?: string | null }): void {
  const c = s.cluster;
  c.nextPid ??= 4000 + Object.keys(c.databases).length * 17;
  const pid = ++c.nextPid;
  s.pid = pid;
  backends(c).push({ pid, user: s.role.name, db: s.db.name, app: info.app ?? 'psql', client: info.client ?? null, backendStart: s.now, xactStart: null, queryStart: s.now, stateChange: s.now, state: 'idle', query: '', locks: [] });
}

/** The client disconnects: its transaction ends, its locks go. */
export function detach(s: Session): void {
  if (!s.pid) return;
  const c = s.cluster;
  const mine = me(s);
  if (mine?.undo) rollbackBackend(c, mine);
  c.backends = backends(c).filter((b) => b.pid !== s.pid);
  s.pid = undefined;
  settle(c, s.now);
}

/** Before a statement: the backend is active with this query. */
export function statementStart(s: Session, sql: string): void {
  const b = me(s);
  if (!b) return;
  settle(s.cluster, s.now);
  b.state = 'active';
  b.query = sql;
  b.queryStart = b.stateChange = s.now;
  if (!b.xactStart) b.xactStart = s.now;
}

/** After a statement: idle, or idle in transaction inside BEGIN. */
export function statementEnd(s: Session, failed: boolean): void {
  const b = me(s);
  if (!b) return;
  b.stateChange = s.now;
  if (s.inTxn === 'explicit') b.state = failed ? 'idle in transaction (aborted)' : 'idle in transaction';
  else {
    b.state = 'idle';
    // Outside BEGIN a statement is its own transaction: a failed one leaves nothing behind.
    endTransaction(s, failed);
  }
}

txnEndHooks.push((s, rollback) => {
  const b = me(s);
  if (!b) return;
  if (rollback) rollbackBackend(s.cluster, b);
  b.undo = undefined;
  b.locks = [];
  b.xactStart = null;
  settle(s.cluster, s.now);
});

/** CREATE INDEX CONCURRENTLY: wait until every transaction that holds a lock on the table has ended. */
export function waitForOlderTransactions(s: Session, table: string): void {
  const self = me(s);
  if (!self) return;
  const older = backends(s.cluster).filter((b) => b !== self && b.xactStart !== null && b.locks.some((l) => l.db === s.db.name && l.table === table && l.granted));
  if (older.length) waitFor(s, table, older);
}

// ---------------------------------------------------------------- SQL functions and views

function signal(s: Session, args: Value[], terminate: boolean): boolean {
  const pid = Number(args[0]);
  const b = backends(s.cluster).find((x) => x.pid === pid);
  if (!b) {
    s.notice?.(`WARNING:  PID ${pid} is not a PostgreSQL backend process`);
    return false;
  }
  if (!s.role.superuser && b.user !== s.role.name) {
    throw new SqlError(`permission denied to ${terminate ? 'terminate' : 'cancel'} process`, `Only roles with privileges of the role whose ${terminate ? 'process is being terminated' : 'query is being canceled'} or with privileges of the "pg_signal_backend" role may ${terminate ? 'terminate' : 'cancel'} this process.`);
  }
  if (b.pid === s.pid) throw new SqlError(terminate ? 'terminating connection due to administrator command' : 'canceling statement due to user request');
  if (terminate) {
    // Its open transaction rolls back.
    rollbackBackend(s.cluster, b);
    s.cluster.backends = backends(s.cluster).filter((x) => x !== b);
  } else if (b.state === 'active') {
    // The running (or waiting) statement fails; a transaction stays open but aborted.
    b.locks = b.locks.filter((l) => l.granted);
    b.waitEventType = b.waitEvent = undefined;
    b.state = b.xactStart !== null && b.after === 'idle in transaction' ? 'idle in transaction (aborted)' : 'idle';
    if (b.state === 'idle') release(b, s.now);
  }
  settle(s.cluster, s.now);
  return true;
}

sqlFunctions.pg_terminate_backend = (s, a) => signal(s, a, true);
sqlFunctions.pg_cancel_backend = (s, a) => signal(s, a, false);
sqlFunctionTypes.pg_terminate_backend = sqlFunctionTypes.pg_cancel_backend = 'bool';
sqlFunctions.pg_backend_pid = (s) => s.pid ?? 0;
sqlFunctions.pg_blocking_pids = (s, a) => {
  const b = backends(s.cluster).find((x) => x.pid === Number(a[0]));
  const w = b?.locks.find((l) => !l.granted);
  if (!b || !w) return '{}';
  return `{${blockers(s.cluster, w.db, w.table, w.mode, b.pid)
    .filter((x) => x.locks.some((l) => l.db === w.db && l.table === w.table && conflicts(w.mode, l.mode) && (l.granted || backends(s.cluster).indexOf(x) < backends(s.cluster).indexOf(b))))
    .map((x) => x.pid)
    .join(',')}}`;
};
sqlFunctionTypes.pg_blocking_pids = 'text';

const ts = (ms: number | null | undefined) => (ms === null || ms === undefined ? null : stamp(ms));

systemRelations.pg_stat_activity = (s) => {
  const priv = (b: Backend) => s.role.superuser || b.user === s.role.name;
  const rows: Value[][] = backends(s.cluster).map((b) => {
    const mine = priv(b);
    const dbOid = 16384 + Object.keys(s.cluster.databases).indexOf(b.db);
    return [dbOid, b.db, b.pid, null, 10, b.user, b.app, mine ? b.client : null, mine ? b.client && b.clientHostname ? b.clientHostname : null : null, mine ? (b.client ? 50000 + (b.pid % 9000) : -1) : null, ts(b.backendStart), mine ? ts(b.xactStart) : null, mine ? ts(b.queryStart) : null, mine ? ts(b.stateChange) : null, mine ? b.waitEventType ?? (b.state.startsWith('idle') ? 'Client' : null) : null, mine ? b.waitEvent ?? (b.state.startsWith('idle') ? 'ClientRead' : null) : null, mine ? b.state : null, null, null, mine ? b.query : '<insufficient privilege>', b.backendType ?? 'client backend'];
  });
  for (const [pid, type, ev] of [[3101, 'autovacuum launcher', 'AutoVacuumMain'], [3104, 'logical replication launcher', 'LogicalLauncherMain'], [3096, 'checkpointer', 'CheckpointerMain'], [3097, 'background writer', 'BgWriterHibernate'], [3099, 'walwriter', 'WalWriterMain']] as const) {
    rows.push([null, null, pid, null, null, null, '', null, null, null, ts(s.cluster.startedAt ?? s.now), null, null, null, 'Activity', ev, null, null, null, '', type]);
  }
  return {
    columns: [['datid', 'oid'], ['datname', 'name'], ['pid', 'integer'], ['leader_pid', 'integer'], ['usesysid', 'oid'], ['usename', 'name'], ['application_name', 'text'], ['client_addr', 'inet'], ['client_hostname', 'text'], ['client_port', 'integer'], ['backend_start', 'timestamp with time zone'], ['xact_start', 'timestamp with time zone'], ['query_start', 'timestamp with time zone'], ['state_change', 'timestamp with time zone'], ['wait_event_type', 'text'], ['wait_event', 'text'], ['state', 'text'], ['backend_xid', 'xid'], ['backend_xmin', 'xid'], ['query', 'text'], ['backend_type', 'text']],
    rows,
  };
};

systemRelations.pg_locks = (s) => {
  const rows: Value[][] = [];
  for (const b of backends(s.cluster)) {
    for (const l of b.locks) rows.push(['relation', 16384 + Object.keys(s.cluster.databases).indexOf(l.db), relOid(s.cluster.databases[l.db], l.table), null, null, null, null, null, null, null, `${3 + (b.pid % 7)}/${b.pid % 1000}`, b.pid, l.mode, l.granted, !l.granted ? false : true, l.granted ? null : ts(b.stateChange)]);
    rows.push(['virtualxid', null, null, null, null, `${3 + (b.pid % 7)}/${b.pid % 1000}`, null, null, null, null, `${3 + (b.pid % 7)}/${b.pid % 1000}`, b.pid, 'ExclusiveLock', true, true, null]);
  }
  return {
    columns: [['locktype', 'text'], ['database', 'oid'], ['relation', 'oid'], ['page', 'integer'], ['tuple', 'smallint'], ['virtualxid', 'text'], ['transactionid', 'xid'], ['classid', 'oid'], ['objid', 'oid'], ['objsubid', 'smallint'], ['virtualtransaction', 'text'], ['pid', 'integer'], ['mode', 'text'], ['granted', 'boolean'], ['fastpath', 'boolean'], ['waitstart', 'timestamp with time zone']],
    rows,
  };
};
