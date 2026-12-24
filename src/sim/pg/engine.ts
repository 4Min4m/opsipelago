/** Executes parsed SQL against a cluster as a role, with PostgreSQL's privilege rules and messages. */
import { hasTablePriv, ownedBy, rolesOf } from './privs';
import { evalExpr, Row, stamp, test } from './expr';
import { createExtension, dropExtension } from './extensions';
import { createIndex, dropIndex, uniqueViolation } from './indexes';
import { acquire, checkWriteTime, lockMode, rememberCreated } from './locks';
import { countScans, explain } from './plan';
import { backendHooks, endTransaction, LSN0, walHooks } from './txn';
import { returning, select } from './select';
import { parse, Privilege, splitStatements, SqlError, Stmt } from './sql';
import type { Column, Database, PgCluster, Role, Table, Value } from './types';
import { checkEfSearch, checkVectorType, EF_SEARCH, isVectorType, toVector } from './vector';

export interface Session {
  cluster: PgCluster;
  role: Role;
  db: Database;
  now: number;
  /** Called by pg_reload_conf(). */
  reload?: () => void;
  /** This connection's backend (pg_stat_activity), when it is a client connection. */
  pid?: number;
  /** SET parameters of this session (lock_timeout, statement_timeout, application_name). */
  settings?: Record<string, string>;
  /** Inside BEGIN ... COMMIT, or a multi-statement -c string (an implicit transaction). */
  inTxn?: 'explicit' | 'implicit';
  /** A statement failed inside BEGIN: everything but ROLLBACK/COMMIT is refused. */
  aborted?: boolean;
  /** The query being run (pg_stat_activity.query). */
  query?: string;
  /** The server machine (system views that look at other servers: replication). */
  machine?: import('../state').SimState;
  /** Let simulated time pass (a statement waiting for a lock). */
  wait?: (ms: number) => void;
  /** A NOTICE/WARNING line for the client (stderr). */
  notice?: (msg: string) => void;
}

export interface Result {
  tag?: string;
  /** A WARNING the server sends with the result. */
  warning?: string;
  /** A NOTICE the server sends with the result. */
  notice?: string;
  columns?: string[];
  /** Per column: right-align numbers like psql. */
  numeric?: boolean[];
  /** Per column: decimal places of numeric(p,s) columns. */
  scale?: (number | undefined)[];
  /** Per column: its SQL type, for clients that convert values. */
  types?: import('./expr').SqlType[];
  rows?: Value[][];
}

const TABLE_PRIVS: Privilege[] = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'];

export { canConnect, hasTablePriv } from './privs';

/** Settings SHOW knows besides the ones read from postgresql.conf. */
export const GUC_DEFAULTS: Record<string, string> = {
  lock_timeout: '0',
  statement_timeout: '0',
  idle_in_transaction_session_timeout: '0',
  application_name: 'psql',
  max_connections: '100',
  shared_buffers: '128MB',
  work_mem: '4MB',
  wal_level: 'replica',
  max_wal_senders: '10',
  max_replication_slots: '10',
  hot_standby: 'on',
  synchronous_commit: 'on',
  synchronous_standby_names: '',
  primary_conninfo: '',
  primary_slot_name: '',
  wal_keep_size: '0',
  max_slot_wal_keep_size: '-1',
  data_directory: '/var/lib/postgresql/16/main',
  config_file: '/etc/postgresql/16/main/postgresql.conf',
  hba_file: '/etc/postgresql/16/main/pg_hba.conf',
  password_encryption: 'scram-sha-256',
  random_page_cost: '4',
  seq_page_cost: '1',
  enable_seqscan: 'on',
  enable_indexscan: 'on',
  enable_bitmapscan: 'on',
  log_lock_waits: 'off',
  log_statement: 'none',
  deadlock_timeout: '1s',
  [EF_SEARCH]: '40',
};

export function showSetting(s: Session, name: string): string | null {
  const n = name.toLowerCase();
  if (s.settings?.[n] !== undefined) return s.settings[n];
  if (n === 'server_version') return s.cluster.version;
  if (n === 'listen_addresses') return s.cluster.loaded.listen.join(',');
  if (n === 'port') return String(s.cluster.loaded.port);
  if (s.cluster.loaded.conf?.[n] !== undefined) return s.cluster.loaded.conf[n];
  return GUC_DEFAULTS[n] ?? null;
}

function table(s: Session, name: string): Table {
  const t = s.db.tables[name];
  if (!t) throw new SqlError(`relation "${name}" does not exist`);
  return t;
}

function need(s: Session, t: Table, priv: string): void {
  if (!hasTablePriv(s, t, priv)) throw new SqlError(`permission denied for table ${t.name}`);
}


/** Convert a value to a column's type, as PostgreSQL's input functions do. */
function coerce(col: Column, v: Value): Value {
  if (v === null) return null;
  if (/^(int|integer|bigint|smallint)/.test(col.type)) {
    const n = typeof v === 'number' ? v : /^\s*-?\d+\s*$/.test(String(v)) ? Number(v) : NaN;
    if (!Number.isInteger(n)) throw new SqlError(`invalid input syntax for type ${col.type === 'int' ? 'integer' : col.type}: "${v}"`);
    return n;
  }
  if (/^(numeric|decimal|real|double|float)/.test(col.type)) {
    const n = Number(v);
    if (Number.isNaN(n) || v === '') throw new SqlError(`invalid input syntax for type numeric: "${v}"`);
    const scale = /\(\d+,(\d+)\)/.exec(col.type)?.[1];
    return scale ? Number(n.toFixed(Number(scale))) : n;
  }
  if (col.type === 'boolean' || col.type === 'bool') {
    if (typeof v === 'boolean') return v;
    const s = String(v).toLowerCase();
    if (['t', 'true', 'yes', 'on', '1'].includes(s)) return true;
    if (['f', 'false', 'no', 'off', '0'].includes(s)) return false;
    throw new SqlError(`invalid input syntax for type boolean: "${v}"`);
  }
  if (isVectorType(col.type)) return toVector(v, col.type);
  const len = /varying\((\d+)\)|varchar\((\d+)\)/.exec(col.type);
  if (len && String(v).length > Number(len[1] ?? len[2])) throw new SqlError(`value too long for type character varying(${len[1] ?? len[2]})`);
  return String(v);
}

/** Primary keys of a table being bulk-loaded, so a big INSERT ... SELECT stays linear. */
type PkSet = Set<string>;
const pkOf = (t: Table) => t.columns.map((c, i) => (c.primaryKey ? i : -1)).filter((i) => i >= 0);
function pkSet(t: Table): PkSet | undefined {
  const pk = pkOf(t);
  return pk.length ? new Set(t.rows.map((r) => JSON.stringify(pk.map((i) => r[i])))) : undefined;
}

function insertRow(s: Session, t: Table, cols: string[] | undefined, values: Value[], keys?: PkSet): void {
  const names = cols ?? t.columns.map((c) => c.name).slice(0, values.length);
  if (values.length > names.length) throw new SqlError('INSERT has more expressions than target columns');
  if (values.length < names.length) throw new SqlError('INSERT has more target columns than expressions');
  for (const n of names) if (!t.columns.some((c) => c.name === n)) throw new SqlError(`column "${n}" of relation "${t.name}" does not exist`);
  const row: Value[] = t.columns.map((c) => {
    const i = names.indexOf(c.name);
    if (i >= 0) return coerce(c, values[i]);
    if (c.sequence) return ++s.db.sequences[c.sequence];
    if (c.defaultValue === 'now()') return stamp(s.now);
    return c.defaultValue ?? null;
  });
  t.columns.forEach((c, i) => {
    if (c.notNull && row[i] === null) {
      throw new SqlError(`null value in column "${c.name}" of relation "${t.name}" violates not-null constraint`, `Failing row contains (${row.map((v) => (v === null ? 'null' : String(v))).join(', ')}).`);
    }
  });
  const pk = pkOf(t);
  const key = keys && JSON.stringify(pk.map((i) => row[i]));
  if (pk.length && (key !== undefined ? keys!.has(key) : t.rows.some((r) => pk.every((i) => r[i] === row[i])))) {
    throw new SqlError(`duplicate key value violates unique constraint "${t.name}_pkey"`, `Key (${pk.map((i) => t.columns[i].name).join(', ')})=(${pk.map((i) => row[i]).join(', ')}) already exists.`);
  }
  uniqueViolation(t, row);
  t.rows.push(row);
  if (key !== undefined) keys!.add(key);
}

/** COPY ... FROM stdin: tab-separated lines, \N for NULL. */
export function copyIn(s: Session, tableName: string, cols: string[], lines: string[]): Result {
  const t = table(s, tableName);
  need(s, t, 'INSERT');
  for (const line of lines) insertRow(s, t, cols.length ? cols : undefined, line.split('\t').map((v) => (v === '\\N' ? null : v)));
  return { tag: `COPY ${lines.length}` };
}

function grantTargets(s: Session, st: Extract<Stmt, { kind: 'grant' }>): Table[] {
  if (st.target.type === 'allTables') return Object.values(s.db.tables);
  if (st.target.type === 'table') return st.target.names.map((n) => table(s, n));
  return [];
}

function role(s: Session, name: string): Role {
  const r = s.cluster.roles[name];
  if (!r) throw new SqlError(`role "${name}" does not exist`);
  return r;
}

/** The command tag of a statement that writes (a standby refuses it), or null for a read. */
function writeTag(st: Stmt): string | null {
  switch (st.kind) {
    case 'insert':
    case 'update':
    case 'delete':
      return st.kind.toUpperCase();
    case 'truncate':
      return 'TRUNCATE TABLE';
    case 'createTable':
    case 'createIndex':
    case 'createSequence':
    case 'createDatabase':
      return { createTable: 'CREATE TABLE', createIndex: 'CREATE INDEX', createSequence: 'CREATE SEQUENCE', createDatabase: 'CREATE DATABASE' }[st.kind];
    case 'createExtension':
      return 'CREATE EXTENSION';
    case 'dropExtension':
      return 'DROP EXTENSION';
    case 'dropIndex':
      return 'DROP INDEX';
    case 'drop':
      return `DROP ${st.what.toUpperCase()}`;
    case 'addColumn':
    case 'dropColumn':
    case 'setDefault':
    case 'addPrimaryKey':
      return 'ALTER TABLE';
    case 'alterOwner':
      return `ALTER ${st.what.toUpperCase()}`;
    case 'role':
      return st.create ? 'CREATE ROLE' : 'ALTER ROLE';
    case 'grant':
    case 'grantRole':
      return st.revoke ? 'REVOKE' : 'GRANT';
    case 'copy':
      return 'COPY FROM';
    default:
      return null;
  }
}

export function execute(s: Session, st: Stmt): Result {
  const tag = writeTag(st);
  if (tag && s.cluster.standby) throw new SqlError(`cannot execute ${tag} in a read-only transaction`);
  if (st.kind === 'lock' && s.cluster.standby && !/^(access share|row share|row exclusive)$/i.test(st.mode.trim())) throw new SqlError('cannot execute LOCK TABLE during recovery');
  const r = run(s, st);
  if (tag) {
    // Every write goes to the WAL: the LSN moves (and a standby has something to replay).
    const rows = Number(/ (\d+)$/.exec(r.tag ?? '')?.[1] ?? 1);
    s.cluster.wal = (s.cluster.wal ?? LSN0) + 152 + 72 * Math.max(1, rows);
    s.cluster.lastCommit = s.now;
    for (const h of walHooks) h(s);
  }
  return r;
}

function run(s: Session, st: Stmt): Result {
  switch (st.kind) {
    case 'select':
      for (const f of st.from) if (s.db.tables[f.table]) acquire(s, f.table, 'AccessShareLock');
      countScans(s, st);
      return select(s, st);
    case 'explain':
      return explain(s, st);
    case 'createIndex':
      return createIndex(s, st);
    case 'dropIndex':
      return dropIndex(s, st);
    case 'createExtension':
      return createExtension(s, st);
    case 'dropExtension':
      return dropExtension(s, st);
    case 'lock': {
      const mode = lockMode(st.mode);
      for (const n of st.tables) {
        const t = table(s, n);
        if (!ownedBy(s, t.owner) && !hasTablePriv(s, t, mode === 'AccessShareLock' ? 'SELECT' : 'UPDATE')) throw new SqlError(`permission denied for table ${n}`);
        if (s.inTxn !== 'explicit') throw new SqlError('LOCK TABLE can only be used in transaction blocks');
        acquire(s, n, mode, st.nowait);
      }
      return { tag: 'LOCK TABLE' };
    }
    case 'txn':
      if (st.tag === 'BEGIN' || st.tag === 'START TRANSACTION') {
        if (s.inTxn === 'explicit') return { tag: st.tag, warning: 'there is already a transaction in progress' };
        s.inTxn = 'explicit';
      } else {
        if (s.inTxn !== 'explicit') {
          endTransaction(s);
          return { tag: st.tag, warning: 'there is no transaction in progress' };
        }
        s.inTxn = undefined;
        endTransaction(s, st.tag === 'ROLLBACK' || !!s.aborted);
        if (s.aborted) {
          s.aborted = false;
          return { tag: 'ROLLBACK' };
        }
      }
      return { tag: st.tag };
    case 'set':
      if (st.name === EF_SEARCH) checkEfSearch(st.value.replace(/^- /, '-'));
      (s.settings ??= {})[st.name] = st.value.replace(/^'(.*)'$/, '$1');
      return { tag: 'SET' };
    case 'insert': {
      const t = table(s, st.table);
      need(s, t, 'INSERT');
      acquire(s, t.name, 'RowExclusiveLock');
      const had = t.rows.length;
      const back = () => (st.returning ? returning(s, t, t.rows.slice(had), st.returning) : {});
      if (st.select) {
        const res = select(s, st.select);
        const keys = pkSet(t);
        for (const r of res.rows ?? []) insertRow(s, t, st.cols, r, keys);
        return { tag: `INSERT 0 ${res.rows?.length ?? 0}`, ...back() };
      }
      for (const r of st.rows) insertRow(s, t, st.cols, r.map((e) => evalExpr(s, e)));
      return { tag: `INSERT 0 ${st.rows.length}`, ...back() };
    }
    case 'update': {
      const t = table(s, st.table);
      need(s, t, 'UPDATE');
      if (st.where) need(s, t, 'SELECT');
      acquire(s, t.name, 'RowExclusiveLock');
      let n = 0;
      const scope = t.columns.map((col) => ({ rel: t.name, table: t.name, col }));
      // A big UPDATE takes time: past statement_timeout it is cancelled and changes nothing.
      const hit = st.where ? t.rows.filter((vals) => test(s, st.where!, { scope, vals })) : t.rows;
      checkWriteTime(s, hit.length);
      for (const vals of hit) {
        const r: Row = { scope, vals };
        for (const [c, e] of st.sets) {
          const i = t.columns.findIndex((x) => x.name === c);
          if (i < 0) throw new SqlError(`column "${c}" of relation "${t.name}" does not exist`);
          vals[i] = coerce(t.columns[i], evalExpr(s, e, r));
        }
        n++;
      }
      return { tag: `UPDATE ${n}`, ...(st.returning ? returning(s, t, hit, st.returning) : {}) };
    }
    case 'delete': {
      const t = table(s, st.table);
      need(s, t, 'DELETE');
      if (st.where) need(s, t, 'SELECT');
      acquire(s, t.name, 'RowExclusiveLock');
      const old = t.rows;
      const before = old.length;
      const scope = t.columns.map((col) => ({ rel: t.name, table: t.name, col }));
      const kept = t.rows.filter((vals) => st.where && !test(s, st.where, { scope, vals }));
      checkWriteTime(s, before - kept.length);
      t.rows = kept;
      return { tag: `DELETE ${before - t.rows.length}`, ...(st.returning ? returning(s, t, old.filter(((keep) => (r: Value[]) => !keep.has(r))(new Set(kept))), st.returning) : {}) };
    }
    case 'truncate':
      for (const n of st.tables) {
        const t = table(s, n);
        need(s, t, 'TRUNCATE');
        acquire(s, t.name, 'AccessExclusiveLock');
        t.rows = [];
      }
      return { tag: 'TRUNCATE TABLE' };
    case 'createTable': {
      if (s.db.tables[st.name]) {
        if (st.ifNotExists) return { tag: 'CREATE TABLE' };
        throw new SqlError(`relation "${st.name}" already exists`);
      }
      if (!ownedBy(s, s.db.owner) && ![...rolesOf(s.cluster, s.role), 'PUBLIC'].some((r) => s.db.schemaCreate.includes(r))) {
        throw new SqlError('permission denied for schema public');
      }
      for (const c of st.cols) checkVectorType(s, c.type);
      const cols: Column[] = st.cols.map((c) => ({ name: c.name, type: c.type, notNull: c.notNull || st.pk.includes(c.name), primaryKey: c.primaryKey || st.pk.includes(c.name), defaultValue: c.defaultValue }));
      st.cols.forEach((c, i) => {
        if (c.serial) {
          const seq = `${st.name}_${c.name}_seq`;
          s.db.sequences[seq] = 0;
          cols[i].sequence = seq;
        }
      });
      const indexes = st.cols.filter((c) => c.unique && !c.primaryKey).map((c) => ({ name: `${st.name}_${c.name}_key`, columns: [c.name], unique: true, valid: true, constraint: true }));
      rememberCreated(s, st.name);
      s.db.tables[st.name] = { name: st.name, owner: s.role.name, columns: cols, rows: [], grants: {}, ...(indexes.length ? { indexes } : {}) };
      return { tag: 'CREATE TABLE' };
    }
    case 'addColumn': {
      const t = table(s, st.table);
      if (!ownedBy(s, t.owner)) throw new SqlError(`must be owner of table ${t.name}`);
      if (t.columns.some((c) => c.name === st.col.name)) {
        if (st.ifNotExists) return { tag: 'ALTER TABLE', notice: `column "${st.col.name}" of relation "${t.name}" already exists, skipping` };
        throw new SqlError(`column "${st.col.name}" of relation "${t.name}" already exists`);
      }
      checkVectorType(s, st.col.type);
      acquire(s, t.name, 'AccessExclusiveLock');
      const col: Column = { name: st.col.name, type: st.col.type, notNull: st.col.notNull, primaryKey: false, defaultValue: st.col.defaultValue };
      if (st.col.serial) {
        col.sequence = `${t.name}_${col.name}_seq`;
        s.db.sequences[col.sequence] = 0;
      }
      const fill = () => (col.sequence ? ++s.db.sequences[col.sequence] : col.defaultValue === 'now()' ? stamp(s.now) : col.defaultValue ?? null);
      const vals = t.rows.map(fill);
      if (col.notNull && vals.some((v) => v === null)) throw new SqlError(`column "${col.name}" of relation "${t.name}" contains null values`);
      t.columns.push(col);
      t.rows.forEach((r, i) => r.push(vals[i]));
      if (st.col.unique) (t.indexes ??= []).push({ name: `${t.name}_${col.name}_key`, columns: [col.name], unique: true, valid: true, constraint: true });
      return { tag: 'ALTER TABLE' };
    }
    case 'dropColumn': {
      const t = table(s, st.table);
      if (!ownedBy(s, t.owner)) throw new SqlError(`must be owner of table ${t.name}`);
      const i = t.columns.findIndex((c) => c.name === st.column);
      if (i < 0) {
        if (st.ifExists) return { tag: 'ALTER TABLE', notice: `column "${st.column}" of relation "${t.name}" does not exist, skipping` };
        throw new SqlError(`column "${st.column}" of relation "${t.name}" does not exist`);
      }
      acquire(s, t.name, 'AccessExclusiveLock');
      t.columns.splice(i, 1);
      t.rows.forEach((r) => r.splice(i, 1));
      t.indexes = t.indexes?.filter((x) => !x.columns.includes(st.column));
      return { tag: 'ALTER TABLE' };
    }
    case 'createSequence':
      s.db.sequences[st.name] ??= 0;
      return { tag: 'CREATE SEQUENCE' };
    case 'setDefault': {
      const t = table(s, st.table);
      const c = t.columns.find((x) => x.name === st.column);
      if (!c) throw new SqlError(`column "${st.column}" of relation "${t.name}" does not exist`);
      c.sequence = st.sequence;
      return { tag: 'ALTER TABLE' };
    }
    case 'addPrimaryKey': {
      const t = table(s, st.table);
      for (const c of t.columns) if (st.cols.includes(c.name)) c.primaryKey = c.notNull = true;
      return { tag: 'ALTER TABLE' };
    }
    case 'drop': {
      for (const n of st.names) {
        if (st.what === 'table') {
          const t = s.db.tables[n];
          if (!t) {
            if (st.ifExists) continue;
            throw new SqlError(`table "${n}" does not exist`);
          }
          if (!ownedBy(s, t.owner)) throw new SqlError(`must be owner of table ${n}`);
          acquire(s, n, 'AccessExclusiveLock');
          delete s.db.tables[n];
        } else if (st.what === 'sequence') delete s.db.sequences[n];
        else if (st.what === 'database') {
          const d = s.cluster.databases[n];
          if (!d) {
            if (st.ifExists) continue;
            throw new SqlError(`database "${n}" does not exist`);
          }
          if (d === s.db) throw new SqlError('cannot drop the currently open database');
          if (!ownedBy(s, d.owner)) throw new SqlError(`must be owner of database ${n}`);
          delete s.cluster.databases[n];
        } else {
          if (!s.cluster.roles[n]) {
            if (st.ifExists) continue;
            throw new SqlError(`role "${n}" does not exist`);
          }
          if (!s.role.superuser && !s.role.createrole) throw new SqlError(`permission denied to drop role`);
          if (n === s.role.name) throw new SqlError('current user cannot be dropped');
          const kept = [...Object.values(s.cluster.databases)].flatMap((d) => (d === s.db ? Object.values(d.tables).flatMap((t) => (t.owner === n ? [`owner of table ${t.name}`] : t.grants[n]?.length ? [`privileges for table ${t.name}`] : [])) : d.owner === n ? [`owner of database ${d.name}`] : []));
          if (kept.length) throw new SqlError(`role "${n}" cannot be dropped because some objects depend on it`, kept.join('\n'));
          for (const r of Object.values(s.cluster.roles)) r.memberOf = r.memberOf?.filter((x) => x !== n);
          delete s.cluster.roles[n];
        }
      }
      return { tag: `DROP ${st.what.toUpperCase()}` };
    }
    case 'createDatabase': {
      if (!s.role.superuser && !s.role.createdb) throw new SqlError('permission denied to create database');
      if (s.cluster.databases[st.name]) throw new SqlError(`database "${st.name}" already exists`);
      const owner = st.owner ? role(s, st.owner).name : s.role.name;
      s.cluster.databases[st.name] = { name: st.name, owner, tables: {}, sequences: {}, connect: ['PUBLIC'], schemaCreate: [] };
      return { tag: 'CREATE DATABASE' };
    }
    case 'role': {
      if (!s.role.superuser && !s.role.createrole && !(st.create === false && st.name === s.role.name && Object.keys(st.opts).every((k) => k === 'password'))) {
        throw new SqlError(st.create ? 'permission denied to create role' : 'permission denied to alter role');
      }
      if (st.create) {
        if (s.cluster.roles[st.name]) throw new SqlError(`role "${st.name}" already exists`);
        s.cluster.roles[st.name] = { name: st.name, login: !!st.opts.login, superuser: !!st.opts.superuser, createdb: !!st.opts.createdb, createrole: !!st.opts.createrole, ...(st.opts.replication ? { replication: true } : {}), password: st.opts.password ?? undefined };
        return { tag: 'CREATE ROLE' };
      }
      const r = role(s, st.name);
      for (const k of ['login', 'superuser', 'createdb', 'createrole', 'replication'] as const) if (st.opts[k] !== undefined) r[k] = st.opts[k]!;
      if (st.opts.password !== undefined) r.password = st.opts.password ?? undefined;
      return { tag: 'ALTER ROLE' };
    }
    case 'alterOwner': {
      const owner = role(s, st.owner).name;
      if (st.what === 'table') table(s, st.name).owner = owner;
      if (st.what === 'database') {
        const d = s.cluster.databases[st.name];
        if (!d) throw new SqlError(`database "${st.name}" does not exist`);
        if (!ownedBy(s, d.owner)) throw new SqlError(`must be owner of database ${st.name}`);
        d.owner = owner;
      }
      return { tag: `ALTER ${st.what.toUpperCase()}` };
    }
    case 'grant': {
      const roles = st.roles.map((r) => (r === 'PUBLIC' ? r : role(s, r).name));
      if (st.target.type === 'database') {
        const d = s.cluster.databases[st.target.name];
        if (!d) throw new SqlError(`database "${st.target.name}" does not exist`);
        if (!ownedBy(s, d.owner)) throw new SqlError(`permission denied for database ${d.name}`);
        const privs = st.privs === 'ALL' ? ['CONNECT', 'CREATE', 'TEMPORARY'] : st.privs;
        const bad = privs.find((p) => !['CONNECT', 'CREATE', 'TEMPORARY'].includes(p));
        if (bad) throw new SqlError(`invalid privilege type ${bad} for database`);
        if (privs.includes('CONNECT')) d.connect = st.revoke ? d.connect.filter((r) => !roles.includes(r)) : [...new Set([...d.connect, ...roles])];
        return { tag: st.revoke ? 'REVOKE' : 'GRANT' };
      }
      if (st.target.type === 'schema') {
        if (st.target.name !== 'public') throw new SqlError(`schema "${st.target.name}" does not exist`);
        if (!ownedBy(s, s.db.owner)) throw new SqlError('permission denied for schema public');
        const privs = st.privs === 'ALL' ? ['USAGE', 'CREATE'] : st.privs;
        if (privs.includes('CREATE')) s.db.schemaCreate = st.revoke ? s.db.schemaCreate.filter((r) => !roles.includes(r)) : [...new Set([...s.db.schemaCreate, ...roles])];
        return { tag: st.revoke ? 'REVOKE' : 'GRANT' };
      }
      const privs = st.privs === 'ALL' ? TABLE_PRIVS : st.privs;
      const bad = privs.find((p) => !TABLE_PRIVS.includes(p));
      if (bad) throw new SqlError(`invalid privilege type ${bad} for table`);
      for (const t of grantTargets(s, st)) {
        if (!ownedBy(s, t.owner)) throw new SqlError(`permission denied for table ${t.name}`);
        for (const r of roles) {
          const cur = new Set(t.grants[r] ?? []);
          for (const p of privs) (st.revoke ? cur.delete(p) : cur.add(p));
          t.grants[r] = [...cur];
        }
      }
      return { tag: st.revoke ? 'REVOKE' : 'GRANT' };
    }
    case 'grantRole': {
      const group = role(s, st.role);
      const members = st.to.map((r) => role(s, r));
      if (!s.role.superuser) throw new SqlError(`permission denied to ${st.revoke ? 'revoke' : 'grant'} role "${group.name}"`);
      let notice: string | undefined;
      for (const m of members) {
        if (!st.revoke && rolesOf(s.cluster, group).includes(m.name)) throw new SqlError(`role "${group.name}" is a member of role "${m.name}"`);
        const has = m.memberOf?.includes(group.name);
        if (st.revoke) m.memberOf = m.memberOf?.filter((x) => x !== group.name);
        else if (has) notice = `role "${m.name}" has already been granted membership in role "${group.name}" by role "${s.role.name}"`;
        else m.memberOf = [...(m.memberOf ?? []), group.name];
      }
      if (notice) return { tag: 'GRANT ROLE', notice };
      return { tag: st.revoke ? 'REVOKE ROLE' : 'GRANT ROLE' };
    }
    case 'show': {
      const v = showSetting(s, st.name);
      if (v === null) throw new SqlError(`unrecognized configuration parameter "${st.name}"`);
      return { columns: [st.name], rows: [[v]], numeric: [false] };
    }
    case 'noop':
      return { tag: st.tag };
    case 'copy':
      throw new SqlError('COPY from stdin needs psql');
  }
}

backendHooks.run = (c, b, now) => {
  const role = c.roles[b.user];
  const db = c.databases[b.db];
  if (!role || !db) return;
  for (const sql of splitStatements(b.then ?? '')) {
    try {
      execute({ cluster: c, role, db, now }, parse(sql));
    } catch (e) {
      if (!(e instanceof SqlError)) throw e;
    }
  }
};
