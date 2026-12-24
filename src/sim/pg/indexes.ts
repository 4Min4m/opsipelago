/** CREATE INDEX [CONCURRENTLY], DROP INDEX, unique indexes. */
import { acquire, waitForOlderTransactions } from './locks';
import type { Result, Session } from './engine';
import { relOid, sqlFunctions, sqlFunctionTypes } from './expr';
import { systemRelations } from './select';
import { SqlError, Stmt } from './sql';
import type { Index, Table, Value } from './types';
import { checkHnsw, dimsOf, hnswPages, isVectorType, vectorBytes } from './vector';

/** Every index name in a database, the primary keys' included. */
function indexNames(s: Session): Map<string, Table> {
  const out = new Map<string, Table>();
  for (const t of Object.values(s.db.tables)) {
    if (t.columns.some((c) => c.primaryKey)) out.set(`${t.name}_pkey`, t);
    for (const i of t.indexes ?? []) out.set(i.name, t);
  }
  return out;
}

/** PostgreSQL's generated name: table_col1_col2_idx (or _key for unique), made unique with a number. */
function defaultName(s: Session, t: Table, cols: string[], unique: boolean): string {
  const base = `${t.name}_${cols.join('_')}_${unique ? 'key' : 'idx'}`.slice(0, 63);
  const taken = indexNames(s);
  if (!taken.has(base) && !s.db.tables[base]) return base;
  for (let n = 1; ; n++) if (!taken.has(base + n)) return base + n;
}

function duplicateKey(t: Table, cols: string[]): Value[] | null {
  const idx = cols.map((c) => t.columns.findIndex((x) => x.name === c));
  const seen = new Set<string>();
  for (const r of t.rows) {
    const vals = idx.map((i) => r[i]);
    if (vals.some((v) => v === null)) continue;
    const k = JSON.stringify(vals);
    if (seen.has(k)) return vals;
    seen.add(k);
  }
  return null;
}

export function createIndex(s: Session, st: Extract<Stmt, { kind: 'createIndex' }>): Result {
  const t = s.db.tables[st.table];
  if (!t) throw new SqlError(`relation "${st.table}" does not exist`);
  if (!s.role.superuser && t.owner !== s.role.name) throw new SqlError(`must be owner of table ${t.name}`);
  if (st.concurrently && s.inTxn) throw new SqlError('CREATE INDEX CONCURRENTLY cannot run inside a transaction block');
  for (const c of st.cols) if (!t.columns.some((x) => x.name === c)) throw new SqlError(`column "${c}" does not exist`);
  const name = st.name ?? defaultName(s, t, st.cols, st.unique);
  if (indexNames(s).has(name) || s.db.tables[name]) {
    if (st.ifNotExists) return { tag: 'CREATE INDEX', notice: `relation "${name}" already exists, skipping` };
    throw new SqlError(`relation "${name}" already exists`);
  }
  const extra = st.method ? { method: st.method, opclass: st.opclass, ...(st.options ? { options: st.options } : {}) } : {};
  if (st.method) checkHnsw(s, t, { name, columns: st.cols, unique: st.unique, valid: true, ...extra });
  // A plain build blocks writes (SHARE); CONCURRENTLY lets them through but waits for older transactions.
  acquire(s, t.name, st.concurrently ? 'ShareUpdateExclusiveLock' : 'ShareLock');
  const index: Index = { name, columns: st.cols, unique: st.unique, valid: true, ...extra, ...(st.constraint ? { constraint: true } : {}) };
  if (st.concurrently) {
    // The index is registered (invalid) before the waits: a failure leaves it behind, INVALID.
    (t.indexes ??= []).push({ ...index, valid: false });
    waitForOlderTransactions(s, t.name);
  }
  const dup = st.unique ? duplicateKey(t, st.cols) : null;
  if (dup) {
    if (!st.concurrently) t.indexes = (t.indexes ?? []).filter((i) => i.name !== name);
    throw new SqlError(`could not create unique index "${name}"`, `Key (${st.cols.join(', ')})=(${dup.join(', ')}) is duplicated.`);
  }
  if (st.concurrently) t.indexes!.find((i) => i.name === name)!.valid = true;
  else (t.indexes ??= []).push(index);
  return { tag: st.constraint ? 'ALTER TABLE' : 'CREATE INDEX' };
}

export function dropIndex(s: Session, st: Extract<Stmt, { kind: 'dropIndex' }>): Result {
  if (st.concurrently && s.inTxn) throw new SqlError('DROP INDEX CONCURRENTLY cannot run inside a transaction block');
  for (const n of st.names) {
    const t = indexNames(s).get(n);
    if (!t) {
      if (st.ifExists) continue;
      throw new SqlError(`index "${n}" does not exist`);
    }
    if (n === `${t.name}_pkey`) throw new SqlError(`cannot drop index ${n} because constraint ${n} on table ${t.name} requires it`, undefined, `You can drop constraint ${n} on table ${t.name} instead.`);
    if (!s.role.superuser && t.owner !== s.role.name) throw new SqlError(`must be owner of index ${n}`);
    acquire(s, t.name, st.concurrently ? 'ShareUpdateExclusiveLock' : 'AccessExclusiveLock');
    // CONCURRENTLY does not block other sessions, but waits until every transaction that touched the table has ended.
    if (st.concurrently) waitForOlderTransactions(s, t.name);
    t.indexes = (t.indexes ?? []).filter((i) => i.name !== n);
  }
  return { tag: 'DROP INDEX' };
}

/** A new row against the table's unique indexes. */
export function uniqueViolation(t: Table, row: Value[]): void {
  for (const ix of t.indexes ?? []) {
    if (!ix.unique) continue;
    const idx = ix.columns.map((c) => t.columns.findIndex((x) => x.name === c));
    const vals = idx.map((i) => row[i]);
    if (vals.some((v) => v === null)) continue;
    if (t.rows.some((r) => idx.every((i, k) => r[i] === vals[k]))) {
      throw new SqlError(`duplicate key value violates unique constraint "${ix.name}"`, `Key (${ix.columns.join(', ')})=(${vals.join(', ')}) already exists.`);
    }
  }
}

// ---------------------------------------------------------------- catalog views and sizes

function allIndexes(t: Table): Index[] {
  const pk = t.columns.filter((c) => c.primaryKey).map((c) => c.name);
  return [...(pk.length ? [{ name: `${t.name}_pkey`, columns: pk, unique: true, valid: true }] : []), ...(t.indexes ?? [])];
}

/** What follows the table in an index's definition: btree (a, b), hnsw (embedding vector_cosine_ops) WITH (m='16'). */
export const indexBody = (i: Index) =>
  i.method ? `${i.method} (${i.columns[0]} ${i.opclass})${i.options ? ` WITH (${Object.entries(i.options).map(([k, v]) => `${k}='${v}'`).join(', ')})` : ''}` : `btree (${i.columns.join(', ')})`;
const indexDef = (t: Table, i: Index) => `CREATE ${i.unique ? 'UNIQUE ' : ''}INDEX ${i.name} ON public.${t.name} USING ${indexBody(i)}`;

/** Heap pages: rows × (their width + 28 bytes of header) over 8 kB pages, at least one page once written. */
export function tablePages(t: Table): number {
  if (!t.rows.length) return 0;
  const width = t.columns.reduce((a, c, i) => {
    if (isVectorType(c.type)) return a + vectorBytes(dimsOf(c.type) ?? String(t.rows[0][i] ?? '').split(',').length);
    const v = t.rows[0][i];
    return a + (typeof v === 'number' ? (/^(bigint|bigserial)/.test(c.type) ? 8 : 4) : v === null ? 0 : String(v).length + 1);
  }, 0);
  return Math.ceil((t.rows.length * (width + 28)) / 8136);
}

export function indexPages(t: Table, i: Index): number {
  if (i.method === 'hnsw') return hnswPages(t, i);
  return 1 + Math.ceil((t.rows.length * (16 + i.columns.length * 8)) / 8192);
}

systemRelations.pg_indexes = (s) => ({
  columns: [['schemaname', 'name'], ['tablename', 'name'], ['indexname', 'name'], ['tablespace', 'name'], ['indexdef', 'text']],
  rows: Object.values(s.db.tables).flatMap((t) => allIndexes(t).map((i) => ['public', t.name, i.name, null, indexDef(t, i)] as Value[])),
});

systemRelations.pg_stat_user_indexes = (s) => ({
  columns: [['relid', 'oid'], ['indexrelid', 'oid'], ['schemaname', 'name'], ['relname', 'name'], ['indexrelname', 'name'], ['idx_scan', 'bigint'], ['idx_tup_read', 'bigint'], ['idx_tup_fetch', 'bigint']],
  rows: Object.values(s.db.tables).flatMap((t) => allIndexes(t).map((i, n) => [relOid(s.db, t.name), (relOid(s.db, t.name) ?? 0) + 1 + n, 'public', t.name, i.name, t.indexes?.find((x) => x.name === i.name)?.scans ?? 0, 0, 0] as Value[])),
});

/** pg_index: one row per index; `indisvalid` is false after a failed CREATE INDEX CONCURRENTLY. Compare with `'name'::regclass`. */
systemRelations.pg_index = (s) => ({
  columns: [['indexrelid', 'regclass'], ['indrelid', 'regclass'], ['indnatts', 'smallint'], ['indisunique', 'boolean'], ['indisprimary', 'boolean'], ['indisvalid', 'boolean'], ['indisready', 'boolean'], ['indislive', 'boolean']],
  rows: Object.values(s.db.tables).flatMap((t) =>
    allIndexes(t).map((i) => {
      const primary = i.name === `${t.name}_pkey` && !t.indexes?.some((x) => x.name === i.name);
      return [i.name, t.name, i.columns.length, i.unique, primary, i.valid, true, true] as Value[];
    }),
  ),
});

systemRelations.pg_stat_user_tables = (s) => ({
  columns: [['relid', 'oid'], ['schemaname', 'name'], ['relname', 'name'], ['seq_scan', 'bigint'], ['idx_scan', 'bigint'], ['n_live_tup', 'bigint'], ['n_dead_tup', 'bigint']],
  rows: Object.values(s.db.tables).map((t) => [relOid(s.db, t.name), 'public', t.name, t.seqScans ?? 0, (t.indexes ?? []).reduce((a, i) => a + (i.scans ?? 0), 0), t.rows.length, 0] as Value[]),
});

function relationSize(s: Session, name: Value): number {
  const n = String(name).replace(/^public\./, '');
  const t = s.db.tables[n];
  if (t) return tablePages(t) * 8192;
  for (const tb of Object.values(s.db.tables)) {
    const i = allIndexes(tb).find((x) => x.name === n);
    if (i) return indexPages(tb, i) * 8192;
  }
  throw new SqlError(`relation "${name}" does not exist`);
}

sqlFunctions.pg_relation_size = (s, a) => relationSize(s, a[0]);
sqlFunctions.pg_table_size = (s, a) => relationSize(s, a[0]);
sqlFunctions.pg_indexes_size = (s, a) => {
  const t = s.db.tables[String(a[0]).replace(/^public\./, '')];
  if (!t) throw new SqlError(`relation "${a[0]}" does not exist`);
  return allIndexes(t).reduce((x, i) => x + indexPages(t, i) * 8192, 0);
};
sqlFunctions.pg_total_relation_size = (s, a) => relationSize(s, a[0]) + Number(sqlFunctions.pg_indexes_size(s, a));
sqlFunctions.pg_size_pretty = (_s, a) => {
  if (a[0] === null) return null;
  let n = Number(a[0]);
  for (const unit of ['bytes', 'kB', 'MB', 'GB', 'TB']) {
    // PostgreSQL switches unit once the value reaches 10 × 1024 of the smaller one, rounding half up.
    if (Math.abs(n) < 10240 || unit === 'TB') return `${Math.round(n)} ${unit}`;
    n /= 1024;
  }
  return null;
};
for (const f of ['pg_relation_size', 'pg_table_size', 'pg_indexes_size', 'pg_total_relation_size']) sqlFunctionTypes[f] = 'int';

/** has_table_privilege([role,] table, privilege): superusers and the owner have every privilege; others need a grant (to them or PUBLIC). */
sqlFunctions.has_table_privilege = (s, a) => {
  const [role, table, priv] = a.length >= 3 ? a.map(String) : [s.role.name, ...a.map(String)];
  const r = s.cluster.roles[role];
  if (!r) throw new SqlError(`role "${role}" does not exist`);
  const t = s.db.tables[table.replace(/^public\./, '')];
  if (!t) throw new SqlError(`relation "${table}" does not exist`);
  const want = priv.toUpperCase().replace(/ WITH GRANT OPTION$/, '');
  if (!['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'].includes(want)) throw new SqlError(`unrecognized privilege type: "${priv}"`);
  return r.superuser || t.owner === role || [role, 'PUBLIC'].some((g) => t.grants[g]?.includes(want));
};
sqlFunctionTypes.has_table_privilege = 'bool';

/** pg_roles: the roles of the cluster (passwords hidden, as in PostgreSQL). */
systemRelations.pg_roles = (s) => ({
  columns: [['rolname', 'name'], ['rolsuper', 'boolean'], ['rolinherit', 'boolean'], ['rolcreaterole', 'boolean'], ['rolcreatedb', 'boolean'], ['rolcanlogin', 'boolean'], ['rolreplication', 'boolean'], ['rolconnlimit', 'integer'], ['rolpassword', 'text'], ['oid', 'oid']],
  rows: Object.values(s.cluster.roles).map((r, i) => [r.name, r.superuser, true, r.createrole, r.createdb, r.login, !!r.replication, -1, '********', r.name === 'postgres' ? 10 : 16384 + i] as Value[]),
});
