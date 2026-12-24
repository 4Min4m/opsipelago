/**
 * pgAdmin's page models: the Object Explorer tree, the selected object's tabs (Dashboard, Properties, SQL,
 * Statistics) and the Query Tool. Catalog facts come from the server's cluster; anything a role could be refused
 * (sessions, locks) is read through the connection, as that role.
 */
import { indexPages, tablePages } from '../pg/indexes';
import type { Database, PgCluster, Role, Table } from '../pg/types';
import type { SimState } from '../state';
import { alive, clusterOf, query, txnStatus } from './conn';
import { DEFAULT_PREFS, type PgAdminConn, type PgAdminServer, type PgAdminState } from './types';

export interface TreeServer {
  id: number;
  name: string;
  group: string;
  connected: boolean;
  databases?: { name: string; tables: string[] }[];
  roles?: { name: string; login: boolean }[];
}

/** The node path in the tree: server/1, server/1/database/shop, server/1/database/shop/table/orders, server/1/role/app. */
export interface NodeRef {
  server: number;
  db?: string;
  table?: string;
  role?: string;
}

export function parseNode(node: string | null): NodeRef | undefined {
  const m = /^server\/(\d+)(?:\/database\/([^/]+)(?:\/table\/([^/]+))?|\/role\/([^/]+))?$/.exec(node ?? '');
  if (!m) return undefined;
  return { server: Number(m[1]), db: m[2], table: m[3], role: m[4] };
}

export const browserConn = (pa: PgAdminState, serverId: number, owner: string) => pa.conns.find((c) => c.kind === 'browser' && c.serverId === serverId && c.owner === owner);

export function tree(m: SimState, owner: string): TreeServer[] {
  const pa = m.pgadmin!;
  return pa.servers
    .filter((s) => s.owner === owner)
    .map((s) => {
      const c = browserConn(pa, s.id, owner);
      const cl = c && alive(m, c) ? clusterOf(m, c) : undefined;
      if (!cl) return { id: s.id, name: s.name, group: s.group, connected: false };
      return {
        id: s.id,
        name: s.name,
        group: s.group,
        connected: true,
        databases: Object.values(cl.databases)
          .filter((d) => d.name !== 'template0' && d.name !== 'template1')
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((d) => ({ name: d.name, tables: Object.keys(d.tables).sort() })),
        roles: Object.values(cl.roles)
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((r) => ({ name: r.name, login: r.login })),
      };
    });
}

const roleSql = (r: Role) =>
  `-- Role: ${r.name}\n-- DROP ROLE IF EXISTS ${r.name};\n\nCREATE ROLE ${r.name} WITH\n  ${r.login ? 'LOGIN' : 'NOLOGIN'}\n  ${r.superuser ? 'SUPERUSER' : 'NOSUPERUSER'}\n  INHERIT\n  ${r.createdb ? 'CREATEDB' : 'NOCREATEDB'}\n  ${r.createrole ? 'CREATEROLE' : 'NOCREATEROLE'}\n  ${r.replication ? 'REPLICATION' : 'NOREPLICATION'}\n  NOBYPASSRLS${r.password ? `\n  ENCRYPTED PASSWORD 'SCRAM-SHA-256$4096:xxxxxx'` : ''};\n`;

/** The SQL a new role's dialog generates (its SQL tab), from the dialog's fields. */
export function newRoleSql(f: { name?: string; login?: boolean; superuser?: boolean; createdb?: boolean; createrole?: boolean; replication?: boolean; password?: string; limit?: number }): string {
  const name = /^[a-z_][a-z0-9_]*$/.test(f.name ?? '') ? f.name! : `"${(f.name ?? '').replace(/"/g, '""')}"`;
  return `CREATE ROLE ${name} WITH\n  ${f.login ? 'LOGIN' : 'NOLOGIN'}\n  ${f.superuser ? 'SUPERUSER' : 'NOSUPERUSER'}\n  INHERIT\n  ${f.createdb ? 'CREATEDB' : 'NOCREATEDB'}\n  ${f.createrole ? 'CREATEROLE' : 'NOCREATEROLE'}\n  ${f.replication ? 'REPLICATION' : 'NOREPLICATION'}\n  NOBYPASSRLS\n  CONNECTION LIMIT ${f.limit ?? -1}${f.password ? `\n  PASSWORD 'xxxxxx'` : ''};`;
}

/** The Grant Wizard's SQL. */
export function grantSql(tables: string[], role: string, privileges: string[]): string {
  const privs = privileges.length === 5 ? 'ALL' : privileges.join(', ');
  return tables.map((t) => `GRANT ${privs} ON TABLE public.${t} TO ${role};`).join('\n');
}

const ALL_PRIVS = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'];
const ACL: Record<string, string> = { SELECT: 'r', INSERT: 'a', UPDATE: 'w', DELETE: 'd', TRUNCATE: 'D' };

function privileges(t: Table): { grantee: string; privileges: string; acl: string }[] {
  const rows = [{ grantee: t.owner, privileges: 'ALL', acl: 'arwdDxtm' }];
  for (const [role, ps] of Object.entries(t.grants).sort()) {
    if (role === t.owner || !ps.length) continue;
    const all = ALL_PRIVS.every((p) => ps.includes(p));
    rows.push({ grantee: role, privileges: all ? 'ALL' : ALL_PRIVS.filter((p) => ps.includes(p)).join(', '), acl: ALL_PRIVS.filter((p) => ps.includes(p)).map((p) => ACL[p]).join('') });
  }
  return rows;
}

/** Type names as pgAdmin shows them (format_type): int → integer, timestamptz → timestamp with time zone. */
const TYPE_NAMES: Record<string, string> = { int: 'integer', int4: 'integer', int8: 'bigint', int2: 'smallint', serial: 'integer', bigserial: 'bigint', bool: 'boolean', varchar: 'character varying', timestamptz: 'timestamp with time zone', timestamp: 'timestamp without time zone', float8: 'double precision', float4: 'real', decimal: 'numeric' };
export function typeName(t: string): string {
  const m = /^(\w+)(.*)$/.exec(t.trim().toLowerCase());
  return m ? (TYPE_NAMES[m[1]] ?? m[1]) + m[2] : t;
}

function columnDefault(c: Table['columns'][number], t: Table): string | null {
  if (c.sequence) return `nextval('${c.sequence}'::regclass)`;
  if (c.defaultValue === undefined || c.defaultValue === null) return null;
  if (c.defaultValue === 'now()') return 'now()';
  return typeof c.defaultValue === 'string' ? `'${c.defaultValue}'::${typeName(c.type).split('(')[0]}` : String(c.defaultValue);
  void t;
}

function tableSql(t: Table): string {
  const pk = t.columns.filter((c) => c.primaryKey).map((c) => c.name);
  const cols = t.columns.map((c) => `    ${c.name} ${typeName(c.type)}${c.notNull || c.primaryKey ? ' NOT NULL' : ''}${columnDefault(c, t) ? ` DEFAULT ${columnDefault(c, t)}` : ''}`);
  if (pk.length) cols.push(`    CONSTRAINT ${t.name}_pkey PRIMARY KEY (${pk.join(', ')})`);
  const grants = privileges(t).map((p) => `GRANT ${p.privileges} ON TABLE public.${t.name} TO ${p.grantee};`);
  const idx = (t.indexes ?? [])
    .filter((i) => !i.constraint)
    .map((i) => `-- Index: ${i.name}\n\n-- DROP INDEX IF EXISTS public.${i.name};\n\nCREATE ${i.unique ? 'UNIQUE ' : ''}INDEX IF NOT EXISTS ${i.name}\n    ON public.${t.name} USING ${i.method ?? 'btree'}\n    (${i.columns.map((c) => (i.method ? `${c} ${i.opclass}` : `${c} ASC NULLS LAST`)).join(', ')})${i.options ? `\n    WITH (${Object.entries(i.options).map(([k, v]) => `${k}=${v}`).join(', ')})` : ''}\n    TABLESPACE pg_default;${i.valid ? '' : '\n-- INVALID: a failed CREATE INDEX CONCURRENTLY left it behind'}`);
  return [
    `-- Table: public.${t.name}\n\n-- DROP TABLE IF EXISTS public.${t.name};\n\nCREATE TABLE IF NOT EXISTS public.${t.name}\n(\n${cols.join(',\n')}\n)\n\nTABLESPACE pg_default;\n\nALTER TABLE IF EXISTS public.${t.name}\n    OWNER to ${t.owner};`,
    grants.join('\n'),
    ...idx,
  ].join('\n\n') + '\n';
}

const size = (bytes: number) => (bytes < 10_240 ? `${bytes} bytes` : bytes < 10_485_760 ? `${Math.round(bytes / 1024)} kB` : `${Math.round(bytes / 1_048_576)} MB`);

function tablePanel(t: Table) {
  const tableBytes = tablePages(t) * 8192;
  const indexBytes = (t.indexes ?? []).reduce((n, i) => n + indexPages(t, i) * 8192, 0) + (t.columns.some((c) => c.primaryKey) ? Math.max(16_384, t.rows.length * 22) : 0);
  return {
    kind: 'table',
    name: t.name,
    properties: [
      ['Name', t.name],
      ['Owner', t.owner],
      ['Schema', 'public'],
      ['Tablespace', 'pg_default'],
      ['Rows (estimated)', String(t.rows.length)],
    ],
    columns: t.columns.map((c) => ({ name: c.name, type: typeName(c.type), notNull: c.notNull || c.primaryKey, primaryKey: c.primaryKey, default: columnDefault(c, t) })),
    indexes: [
      ...(t.columns.some((c) => c.primaryKey) ? [{ name: `${t.name}_pkey`, columns: t.columns.filter((c) => c.primaryKey).map((c) => c.name).join(', '), unique: true, valid: true, primary: true }] : []),
      ...(t.indexes ?? []).map((i) => ({ name: i.name, columns: i.columns.join(', '), unique: i.unique, valid: i.valid, primary: false })),
    ],
    privileges: privileges(t),
    sql: tableSql(t),
    statistics: [
      ['Sequential scans', String(t.seqScans ?? 0)],
      ['Index scans', String((t.indexes ?? []).reduce((n, i) => n + (i.scans ?? 0), 0))],
      ['Live tuples', String(t.rows.length)],
      ['Table size', size(tableBytes)],
      ['Indexes size', size(indexBytes)],
      ['Total size', size(tableBytes + indexBytes)],
    ],
  };
}

function dbPanel(d: Database) {
  return {
    kind: 'database',
    name: d.name,
    properties: [
      ['Database', d.name],
      ['Owner', d.owner],
      ['Encoding', 'UTF8'],
      ['Tables', String(Object.keys(d.tables).length)],
      ['Connect', d.connect.includes('PUBLIC') ? 'PUBLIC' : d.connect.join(', ')],
    ],
    sql: `-- Database: ${d.name}\n\n-- DROP DATABASE IF EXISTS ${d.name};\n\nCREATE DATABASE ${d.name}\n    WITH\n    OWNER = ${d.owner}\n    ENCODING = 'UTF8'\n    LOCALE_PROVIDER = 'libc'\n    CONNECTION LIMIT = -1\n    IS_TEMPLATE = False;\n`,
  };
}

function rolePanel(r: Role) {
  return {
    kind: 'role',
    name: r.name,
    properties: [
      ['Name', r.name],
      ['Can login?', r.login ? 'Yes' : 'No'],
      ['Superuser?', r.superuser ? 'Yes' : 'No'],
      ['Create roles?', r.createrole ? 'Yes' : 'No'],
      ['Create databases?', r.createdb ? 'Yes' : 'No'],
      ['Can initiate streaming replication and backups?', r.replication ? 'Yes' : 'No'],
      ['Password set?', r.password ? 'Yes' : 'No'],
    ],
    sql: roleSql(r),
  };
}

/** The Dashboard's Sessions and Locks, read as the connected role (pg_stat_activity hides other roles' queries). */
function dashboard(m: SimState, c: PgAdminConn, db?: string) {
  const where = db ? `WHERE datname = '${db.replace(/'/g, "''")}'` : `WHERE backend_type = 'client backend'`;
  const sessions = query(m, c, `SELECT pid, datname, usename, application_name, client_addr, backend_start, xact_start, state, wait_event_type, wait_event, pg_blocking_pids(pid) AS blocking_pids, query FROM pg_stat_activity ${where} ORDER BY pid`);
  const locks = query(m, c, `SELECT pid, locktype, relation::regclass AS relation, mode, granted FROM pg_locks WHERE locktype = 'relation' ORDER BY pid`);
  const cl = clusterOf(m, c);
  const rows = (r: ReturnType<typeof query>) => ('error' in r ? [] : r.rows.map((row) => Object.fromEntries(r.columns.map((k, i) => [k, row[i]]))));
  return {
    sessions: rows(sessions),
    locks: rows(locks).filter((l) => !db || (cl?.backends ?? []).some((b) => String(b.pid) === l.pid && b.db === db)),
    error: 'error' in sessions ? sessions.error : undefined,
    me: c.pid,
  };
}

export function browserPage(m: SimState, owner: string, node: string | null, tab: string | null) {
  const pa = m.pgadmin!;
  const ref = parseNode(node);
  const srv = ref ? pa.servers.find((s) => s.id === ref.server && s.owner === owner) : undefined;
  const c = srv ? browserConn(pa, srv.id, owner) : undefined;
  const cl: PgCluster | undefined = c && alive(m, c) ? clusterOf(m, c) : undefined;
  let panel: Record<string, unknown> | undefined;
  if (srv && cl && ref) {
    if (ref.table && ref.db) {
      const t = cl.databases[ref.db]?.tables[ref.table];
      if (t) panel = tablePanel(t);
    } else if (ref.db) {
      const d = cl.databases[ref.db];
      if (d) panel = dbPanel(d);
    } else if (ref.role) {
      const r = cl.roles[ref.role];
      if (r) panel = rolePanel(r);
    } else {
      panel = {
        kind: 'server',
        name: srv.name,
        properties: [
          ['Name', srv.name],
          ['Server group', srv.group],
          ['Host name/address', srv.host],
          ['Port', String(srv.port)],
          ['Maintenance database', srv.db],
          ['Username', srv.username],
          ['Save password?', srv.password !== undefined ? 'Yes' : 'No'],
          ['Version', `PostgreSQL ${cl.version}`],
        ],
      };
    }
    if (panel && (panel.kind === 'server' || panel.kind === 'database')) panel.dashboard = dashboard(m, c!, ref.db);
  } else if (srv) panel = { kind: 'disconnected', name: srv.name, properties: [['Name', srv.name], ['Host name/address', srv.host], ['Port', String(srv.port)], ['Username', srv.username]] };
  return {
    page: 'browser',
    title: 'pgAdmin 4',
    node: node ?? '',
    tab: tab ?? (panel && 'dashboard' in panel ? 'dashboard' : 'properties'),
    servers: tree(m, owner),
    panel,
    queryTools: pa.conns.filter((x) => x.kind === 'query' && x.owner === owner).map((x) => ({ id: x.id, title: queryTitle(pa, x) })),
  };
}

export function queryTitle(pa: PgAdminState, c: PgAdminConn): string {
  const srv = pa.servers.find((s) => s.id === c.serverId);
  return `${c.db}/${c.user}@${srv?.name ?? '?'}`;
}

export function queryToolPage(m: SimState, owner: string, c: PgAdminConn) {
  const pa = m.pgadmin!;
  return {
    page: 'querytool',
    title: `${queryTitle(pa, c)} - Query Tool`,
    node: `server/${c.serverId}/database/${c.db}`,
    conn: {
      id: c.id,
      title: queryTitle(pa, c),
      db: c.db,
      user: c.user,
      pid: c.pid,
      autoCommit: !!c.autoCommit,
      autoRollback: !!c.autoRollback,
      status: txnStatus(m, c),
    },
    editor: c.editor ?? '',
    last: c.last,
    history: c.history ?? [],
    servers: tree(m, owner),
    queryTools: pa.conns.filter((x) => x.kind === 'query' && x.owner === owner).map((x) => ({ id: x.id, title: queryTitle(pa, x) })),
  };
}

export function preferencesPage(m: SimState, owner: string) {
  const pa = m.pgadmin!;
  return { page: 'preferences', title: 'Preferences - pgAdmin 4', prefs: pa.prefs[owner] ?? DEFAULT_PREFS, servers: tree(m, owner) };
}

export const serverOf = (pa: PgAdminState, id: number, owner: string): PgAdminServer | undefined => pa.servers.find((s) => s.id === id && s.owner === owner);
