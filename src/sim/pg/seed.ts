/** Superuser SQL without a client: mission seeding and validator checks. */
import type { LockMode } from './locks';
import type { SimState } from '../state';
import { copyIn, execute, Session } from './engine';
import { render } from './format';
import { beforeConnect, clusterOf } from './server';
import { parse, splitStatements, SqlError } from './sql';

function session(m: SimState, db: string): Session | null {
  const c = clusterOf(m);
  const d = c.databases[db];
  // A superuser: postgres, or rdsadmin on Amazon RDS.
  const role = c.roles.postgres?.superuser ? c.roles.postgres : Object.values(c.roles).find((r) => r.superuser) ?? c.roles.postgres;
  return d ? { cluster: c, role, db: d, now: m.clock, machine: m } : null;
}

/** Run statements as postgres; COPY blocks are not supported here. Throws on SQL errors (mission bugs). */
export function seedSql(m: SimState, db: string, sql: string): void {
  for (const stmt of splitStatements(sql)) {
    const s = session(m, db);
    if (!s) throw new Error(`postgres seed: database "${db}" does not exist`);
    const st = parse(stmt);
    if (st.kind === 'copy') copyIn(s, st.table, st.cols, []);
    else execute(s, st);
  }
}

/** The -tA output of one query run as postgres, or null if it fails. */
export function superSql(m: SimState, db: string, sql: string): string | null {
  // A standby catches up with its primary first, as it would for any client.
  for (const h of beforeConnect) h(m);
  const s = session(m, db);
  if (!s) return null;
  try {
    let out = '';
    for (const stmt of splitStatements(sql)) {
      const r = execute(s, parse(stmt));
      if (r.columns) out += render({ columns: r.columns, rows: r.rows ?? [], scale: r.scale }, { tuplesOnly: true, unaligned: true });
    }
    return out;
  } catch (e) {
    if (e instanceof SqlError) return null;
    throw e;
  }
}

/** A client connection already there when the mission starts (pg_stat_activity), holding or awaiting locks. */
export interface SessionSeed {
  user: string;
  db?: string;
  app?: string;
  client?: string;
  state?: 'active' | 'idle' | 'idle in transaction';
  query: string;
  /** Seconds since its transaction (and its current state) began. */
  since?: number;
  locks?: { table: string; mode: string; waiting?: boolean }[];
  /** Seconds until its transaction commits on its own (a long batch job); absent: never (a forgotten session). */
  commitsIn?: number;
  /** A waiting statement: SQL it runs once its lock is granted. */
  then?: string;
}

const MODE_NAMES: Record<string, LockMode> = { 'access share': 'AccessShareLock', 'row share': 'RowShareLock', 'row exclusive': 'RowExclusiveLock', 'share update exclusive': 'ShareUpdateExclusiveLock', share: 'ShareLock', 'share row exclusive': 'ShareRowExclusiveLock', exclusive: 'ExclusiveLock', 'access exclusive': 'AccessExclusiveLock' };

export function seedSessions(m: SimState, defaultDb: string, sessions: SessionSeed[], now: number): void {
  const c = m.pg;
  if (!c) throw new Error('postgres seed: no cluster');
  c.nextPid ??= 4000 + Object.keys(c.databases).length * 17;
  for (const x of sessions) {
    const db = x.db ?? defaultDb;
    if (!c.databases[db]) throw new Error(`postgres seed: database "${db}" does not exist`);
    if (!c.roles[x.user]) throw new Error(`postgres seed: role "${x.user}" does not exist`);
    const since = now - (x.since ?? 60) * 1000;
    const locks = (x.locks ?? []).map((l) => {
      const mode = MODE_NAMES[l.mode.toLowerCase()] ?? (l.mode as LockMode);
      if (!Object.values(MODE_NAMES).includes(mode)) throw new Error(`postgres seed: unknown lock mode "${l.mode}"`);
      return { db, table: l.table, mode, granted: !l.waiting };
    });
    const waiting = locks.some((l) => !l.granted);
    const state = waiting ? 'active' : x.state ?? 'idle in transaction';
    c.nextPid += 7 + (c.nextPid % 5);
    (c.backends ??= []).push({
      pid: c.nextPid,
      user: x.user,
      db,
      app: x.app ?? 'psql',
      client: x.client ?? null,
      backendStart: since - 30_000,
      xactStart: state === 'idle' ? null : since,
      queryStart: since,
      stateChange: since,
      state,
      query: x.query,
      locks,
      ...(waiting ? { waitEventType: 'Lock', waitEvent: 'relation', then: x.then, after: 'idle' as const } : {}),
      ...(x.commitsIn !== undefined ? { until: now + x.commitsIn * 1000 } : {}),
    });
  }
}
