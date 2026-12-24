/** CREATE / DROP EXTENSION: the modules Ubuntu's PostgreSQL package brings, and pgvector once its package is installed. */
import type { Result, Session } from './engine';
import { ownedBy } from './privs';
import { sqlFunctions, sqlFunctionTypes } from './expr';
import { systemRelations } from './select';
import { extensionFile } from './server';
import { SqlError, type Stmt } from './sql';
import type { Value } from './types';
import { isVectorType, VECTOR_FUNCTIONS } from './vector';

interface Extension {
  version: string;
  comment: string;
  /** A database owner may create it (trusted in its control file). */
  trusted?: boolean;
}

const CONTRIB: Record<string, Extension> = {
  btree_gin: { version: '1.3', comment: 'support for indexing common datatypes in GIN', trusted: true },
  btree_gist: { version: '1.7', comment: 'support for indexing common datatypes in GiST', trusted: true },
  citext: { version: '1.6', comment: 'data type for case-insensitive character strings', trusted: true },
  hstore: { version: '1.8', comment: 'data type for storing sets of (key, value) pairs', trusted: true },
  pg_stat_statements: { version: '1.10', comment: 'track planning and execution statistics of all SQL statements executed' },
  pg_trgm: { version: '1.6', comment: 'text similarity measurement and index searching based on trigrams', trusted: true },
  pgcrypto: { version: '1.3', comment: 'cryptographic functions', trusted: true },
  postgres_fdw: { version: '1.1', comment: 'foreign-data wrapper for remote PostgreSQL servers' },
  'uuid-ossp': { version: '1.1', comment: 'generate universally unique identifiers (UUIDs)', trusted: true },
};
const PLPGSQL: Extension = { version: '1.0', comment: 'PL/pgSQL procedural language' };
export const VECTOR: Extension = { version: '0.6.0', comment: 'vector data type and ivfflat and hnsw access methods' };

const isRds = (s: Session) => !!s.cluster.roles.rdsadmin?.superuser;
/** pgvector is there once `apt-get install postgresql-16-pgvector` put its files on the server (RDS brings it). */
const hasVector = (s: Session) => isRds(s) || (!!s.machine && extensionFile(s.machine, 'vector'));
const available = (s: Session): Record<string, Extension> => ({ ...CONTRIB, plpgsql: PLPGSQL, ...(hasVector(s) ? { vector: VECTOR } : {}) });

export function createExtension(s: Session, st: Extract<Stmt, { kind: 'createExtension' }>): Result {
  const tag = 'CREATE EXTENSION';
  if (st.name === 'plpgsql' || s.db.extensions?.[st.name]) {
    if (st.ifNotExists) return { tag, notice: `extension "${st.name}" already exists, skipping` };
    throw new SqlError(`extension "${st.name}" already exists`);
  }
  const x = available(s)[st.name];
  if (!x) throw new SqlError(`extension "${st.name}" is not available`, `Could not open extension control file "/usr/share/postgresql/16/extension/${st.name}.control": No such file or directory.`, 'The extension must first be installed on the system where PostgreSQL is running.');
  const owner = ownedBy(s, s.db.owner);
  if (!s.role.superuser && !((x.trusted || isRds(s)) && owner)) throw new SqlError(`permission denied to create extension "${st.name}"`, undefined, x.trusted ? 'Must have CREATE privilege on current database to create this extension.' : 'Must be superuser to create this extension.');
  (s.db.extensions ??= {})[st.name] = x.version;
  return { tag, ...(st.name === 'vector' ? {} : { notice: `opsipelago: ${st.name} is listed in \\dx, but its functions are not simulated` }) };
}

export function dropExtension(s: Session, st: Extract<Stmt, { kind: 'dropExtension' }>): Result {
  const tag = 'DROP EXTENSION';
  if (!s.db.extensions?.[st.name]) {
    if (st.ifExists) return { tag, notice: `extension "${st.name}" does not exist, skipping` };
    throw new SqlError(`extension "${st.name}" does not exist`);
  }
  if (!ownedBy(s, s.db.owner)) throw new SqlError(`must be owner of extension ${st.name}`);
  const users = st.name === 'vector' ? Object.values(s.db.tables).flatMap((t) => t.columns.filter((c) => isVectorType(c.type)).map((c) => ({ t, c }))) : [];
  if (users.length && !st.cascade) {
    throw new SqlError('cannot drop extension vector because other objects depend on it', users.map(({ t, c }) => `column ${c.name} of table ${t.name} depends on type vector`).join('\n'), 'Use DROP ... CASCADE to drop the dependent objects too.');
  }
  for (const { t, c } of users) {
    const i = t.columns.indexOf(c);
    t.columns.splice(i, 1);
    t.rows.forEach((r) => r.splice(i, 1));
    t.indexes = t.indexes?.filter((x) => !x.columns.includes(c.name));
  }
  delete s.db.extensions[st.name];
  return { tag, ...(users.length ? { notice: users.length === 1 ? `drop cascades to column ${users[0].c.name} of table ${users[0].t.name}` : `drop cascades to ${users.length} other objects` } : {}) };
}

/** \\dx: name, version, schema, description. */
export const installed = (s: Session): Value[][] =>
  [['plpgsql', '1.0', 'pg_catalog', PLPGSQL.comment], ...Object.entries(s.db.extensions ?? {}).map(([n, v]) => [n, v, 'public', ({ ...CONTRIB, vector: VECTOR })[n]?.comment ?? ''])].sort((a, b) => (a[0] < b[0] ? -1 : 1));

systemRelations.pg_extension = (s) => ({
  columns: [['oid', 'oid'], ['extname', 'name'], ['extversion', 'text']],
  rows: installed(s).map((r, i) => [r[0] === 'plpgsql' ? 13569 : 16500 + i, r[0], r[1]]),
});
systemRelations.pg_available_extensions = (s) => ({
  columns: [['name', 'name'], ['default_version', 'text'], ['installed_version', 'text'], ['comment', 'text']],
  rows: Object.entries(available(s)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([n, x]) => [n, x.version, n === 'plpgsql' ? '1.0' : s.db.extensions?.[n] ?? null, x.comment]),
});

for (const [name, fn] of Object.entries(VECTOR_FUNCTIONS)) {
  sqlFunctions[name] = (s, a) => {
    if (!s.db.extensions?.vector) throw new SqlError(`function ${name}(${a.map(() => 'unknown').join(', ')}) does not exist`, undefined, 'No function matches the given name and argument types. You might need to add explicit type casts.');
    return fn(s, a);
  };
  sqlFunctionTypes[name] = name === 'vector_dims' ? 'int' : 'double';
}
