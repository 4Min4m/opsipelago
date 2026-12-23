/**
 * pgAdmin 4 in server mode, mounted by Apache at /pgadmin4 (setup-web.sh). Signing in sets the `pga4_session`
 * cookie; pages are page models for the in-app browser (curl gets the application's HTML shell); the UI's buttons
 * call pgAdmin's own JSON endpoints under /pgadmin4 (servers, connect, Query Tool, Dashboard cancel/terminate,
 * the role dialog, the Grant Wizard, preferences). Every database action goes through a real connection from this
 * machine, so pg_hba.conf, passwords, privileges and locks apply as they would to psql.
 */
import { PAGE_TYPE, registerWebApp, wantsPage } from '../browser';
import type { HttpResult, Request } from '../net';
import type { SimState } from '../state';
import { appHandlers } from '../systemd/hooks';
import { closeConn, endTxn, execute, openConn, query } from './conn';
import { browserConn, browserPage, grantSql, newRoleSql, preferencesPage, queryToolPage, serverOf } from './pages';
import { pgadminMounted } from './setup';
import { DEFAULT_PREFS, type PgAdminConn, type PgAdminState } from './types';

export const SESSION_COOKIE = 'pga4_session';
const BASE = '/pgadmin4';
const SERVER = 'Apache/2.4.58 (Ubuntu)';

type Req = Request & { body?: string };

const json = (o: unknown, status = 200, headers: Record<string, string> = {}): HttpResult => ({ kind: 'response', res: { status, body: JSON.stringify(o), headers: { Server: SERVER, 'Content-Type': 'application/json', ...headers } } });
/** pgAdmin's error answers: `{success: 0, errormsg}` with an HTTP error status. */
const fail = (errormsg: string, status = 500) => json({ success: 0, errormsg, info: '', result: null, data: null }, status);
const ok = (data: unknown = null, info = '') => json({ success: 1, errormsg: '', info, result: null, data });
const redirect = (to: string, headers: Record<string, string> = {}): HttpResult => ({ kind: 'response', res: { status: 302, body: `<!doctype html>\n<html lang=en>\n<title>Redirecting...</title>\n<h1>Redirecting...</h1>\n<p>You should be redirected automatically to the target URL: <a href="${to}">${to}</a>. If not, click the link.\n`, headers: { Server: SERVER, Location: to, 'Content-Type': 'text/html; charset=utf-8', ...headers } } });
const SHELL = `<!DOCTYPE html>\n<html lang="en">\n<head>\n    <meta charset="utf-8">\n    <title>pgAdmin 4</title>\n</head>\n<body>\n<div id="root"></div>\n<script src="/pgadmin4/static/js/generated/app.bundle.js"></script>\n</body>\n</html>\n`;

const cookies = (req: Req): Record<string, string> => Object.fromEntries((req.headers?.cookie ?? '').split(';').map((c) => c.trim().split('=')).filter((p) => p.length >= 2 && p[0]).map(([k, ...v]) => [k, v.join('=')]));

function body(req: Req): Record<string, unknown> {
  try {
    const b = JSON.parse(req.body ?? '{}');
    return b && typeof b === 'object' ? (b as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const str = (v: unknown) => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));

function signedIn(pa: PgAdminState, req: Req): string | undefined {
  const id = cookies(req)[SESSION_COOKIE];
  return id ? pa.sessions[id] : undefined;
}

function login(m: SimState, pa: PgAdminState, req: Req): HttpResult {
  const b = body(req);
  const email = str(b.email).trim().toLowerCase();
  const u = pa.users.find((x) => x.email.toLowerCase() === email);
  if (!u || u.password !== str(b.password)) return json({ success: 0, errormsg: 'Incorrect username or password.' }, 401);
  const id = `.${(m.clock * 2_654_435_761 + (Object.keys(pa.sessions).length + 1) * 97).toString(36)}`;
  pa.sessions[id] = u.email;
  return json({ success: 1 }, 200, { 'Set-Cookie': `${SESSION_COOKIE}=${id}; Path=${BASE}; HttpOnly; SameSite=Lax` });
}

function registerServer(m: SimState, pa: PgAdminState, owner: string, b: Record<string, unknown>): HttpResult {
  const name = str(b.name).trim();
  const host = str(b.host).trim();
  if (!name) return fail("'Name' cannot be empty.", 410);
  if (!host) return fail("Either 'Host name/address' or 'Service' must be specified.", 410);
  if (pa.servers.some((s) => s.owner === owner && s.name === name)) return fail('Server name already exists.', 410);
  const port = Number(b.port ?? 5432) || 5432;
  const srv = { id: pa.nextId++, name, group: 'Servers', host, port, db: str(b.db) || 'postgres', username: str(b.username) || 'postgres', owner, ...(b.savePassword ? { password: str(b.password) } : {}) };
  pa.servers.push(srv);
  if (b.connectNow !== false) {
    const c = openConn(m, srv, 'browser', srv.db, str(b.password) || undefined, owner);
    if (typeof c === 'string') return json({ success: 0, errormsg: `Unable to connect to server:\n\n${c}`, data: { id: srv.id } }, 428);
  }
  return ok({ id: srv.id, node: `server/${srv.id}` });
}

/** Cancel or terminate from the Dashboard: pg_cancel_backend / pg_terminate_backend as the connected role. */
function signal(m: SimState, c: PgAdminConn, pid: number, how: 'cancel' | 'terminate'): HttpResult {
  if (pid === c.pid) return fail('You cannot cancel or terminate the session pgAdmin uses for this dashboard.', 400);
  const fn = how === 'cancel' ? 'pg_cancel_backend' : 'pg_terminate_backend';
  const r = query(m, c, `SELECT ${fn}(${pid})`);
  if ('error' in r) return fail(r.error);
  if (r.rows[0]?.[0] !== 't') return fail(how === 'cancel' ? 'Failed to cancel the query.' : 'Failed to terminate the session.');
  return ok(null, how === 'cancel' ? 'Query cancelled' : 'Session terminated');
}

function api(m: SimState, pa: PgAdminState, owner: string, method: string, path: string, req: Req): HttpResult | undefined {
  const b = body(req);
  let r: RegExpExecArray | null;
  if (path === '/browser/server/obj' && method === 'POST') return registerServer(m, pa, owner, b);
  if ((r = /^\/browser\/server\/obj\/(\d+)$/.exec(path)) && method === 'DELETE') {
    const srv = serverOf(pa, Number(r[1]), owner);
    if (!srv) return fail('Could not find the required server.', 410);
    for (const c of pa.conns.filter((x) => x.serverId === srv.id)) closeConn(m, c);
    pa.servers = pa.servers.filter((s) => s !== srv);
    return ok(null, 'Server deleted');
  }
  if ((r = /^\/browser\/server\/(connect|disconnect)\/(\d+)$/.exec(path)) && method === 'POST') {
    const srv = serverOf(pa, Number(r[2]), owner);
    if (!srv) return fail('Could not find the required server.', 410);
    const existing = browserConn(pa, srv.id, owner);
    if (r[1] === 'disconnect') {
      for (const c of pa.conns.filter((x) => x.serverId === srv.id && x.owner === owner)) closeConn(m, c);
      return ok(null, 'Server disconnected.');
    }
    if (existing) closeConn(m, existing);
    const c = openConn(m, srv, 'browser', srv.db, b.password === undefined ? undefined : str(b.password), owner);
    if (typeof c === 'string') return json({ success: 0, errormsg: `Unable to connect to server:\n\n${c}` }, c.includes('no password supplied') || c.includes('password authentication failed') ? 428 : 500);
    if (b.savePassword && b.password !== undefined) srv.password = str(b.password);
    return ok({ connected: true }, 'Server connected.');
  }
  if ((r = /^\/dashboard\/(cancel_query|terminate_session)\/(\d+)\/(\d+)$/.exec(path)) && (method === 'DELETE' || method === 'POST')) {
    const c = browserConn(pa, Number(r[2]), owner);
    if (!c) return fail('Please connect to the server first.', 428);
    return signal(m, c, Number(r[3]), r[1] === 'cancel_query' ? 'cancel' : 'terminate');
  }
  if ((r = /^\/browser\/role\/(msql|obj)\/(\d+)$/.exec(path)) && method === 'POST') {
    const sql = newRoleSql({ name: str(b.name), login: !!b.login, superuser: !!b.superuser, createdb: !!b.createdb, createrole: !!b.createrole, replication: !!b.replication, password: b.password ? str(b.password) : undefined });
    if (r[1] === 'msql') return ok(sql);
    if (!str(b.name).trim()) return fail("'Name' cannot be empty.", 410);
    const c = browserConn(pa, Number(r[2]), owner);
    if (!c) return fail('Please connect to the server first.', 428);
    const real = sql.replace(`PASSWORD 'xxxxxx'`, `PASSWORD '${str(b.password).replace(/'/g, "''")}'`);
    const q = query(m, c, real);
    return 'error' in q ? fail(`ERROR:  ${q.error}`) : ok({ node: `server/${c.serverId}/role/${str(b.name)}` });
  }
  if ((r = /^\/grant_wizard\/(sql|save)\/(\d+)\/([^/]+)$/.exec(path)) && method === 'POST') {
    const tables = Array.isArray(b.tables) ? b.tables.map(str).filter(Boolean) : [];
    const privs = Array.isArray(b.privileges) ? b.privileges.map(str).filter((p) => ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'].includes(p)) : [];
    const role = str(b.role).trim();
    const sql = grantSql(tables, role, privs);
    if (r[1] === 'sql') return ok(sql);
    if (!tables.length || !role || !privs.length) return fail('Please select objects, a grantee and at least one privilege.', 410);
    const srv = serverOf(pa, Number(r[2]), owner);
    if (!srv) return fail('Could not find the required server.', 410);
    const db = decodeURIComponent(r[3]);
    // The wizard runs on a connection to the chosen database.
    const c = openConn(m, srv, 'browser', db, undefined, owner);
    if (typeof c === 'string') return fail(c);
    const q = query(m, c, sql.split('\n').join(' '));
    closeConn(m, c, true);
    return 'error' in q ? fail(`ERROR:  ${q.error}`) : ok(null, 'Privileges granted');
  }
  if (path === '/sqleditor/new' && method === 'POST') {
    const srv = serverOf(pa, Number(b.server), owner);
    if (!srv) return fail('Could not find the required server.', 410);
    if (!browserConn(pa, srv.id, owner)) return fail('Please connect to the server first.', 428);
    const c = openConn(m, srv, 'query', str(b.db) || srv.db, undefined, owner);
    if (typeof c === 'string') return fail(c);
    return ok({ id: c.id, url: `${BASE}/sqleditor/panel/${c.id}` });
  }
  if ((r = /^\/sqleditor\/([a-z_]+)\/(\d+)$/.exec(path)) && method === 'POST') {
    const c = pa.conns.find((x) => x.kind === 'query' && x.id === Number(r![2]) && x.owner === owner);
    if (!c) return fail('Transaction ID not found in the session.', 404);
    switch (r[1]) {
      case 'query_tool_start': {
        const mode = b.explain === 'analyze' ? 'analyze' : b.explain ? 'explain' : 'run';
        return ok(execute(m, c, str(b.sql), mode));
      }
      case 'commit':
      case 'rollback':
        return ok(endTxn(m, c, r[1] === 'commit'));
      case 'auto_commit':
        c.autoCommit = !!b.on;
        return ok({ autoCommit: c.autoCommit });
      case 'auto_rollback':
        c.autoRollback = !!b.on;
        return ok({ autoRollback: c.autoRollback });
      case 'editor':
        c.editor = str(b.sql);
        return ok(null);
      case 'close':
        closeConn(m, c, b.commit === true);
        return ok(null);
    }
    return undefined;
  }
  if (path === '/preferences' && method === 'POST') {
    const prev = pa.prefs[owner] ?? DEFAULT_PREFS;
    pa.prefs[owner] = { autoCommit: b.autoCommit === undefined ? prev.autoCommit : !!b.autoCommit, autoRollback: b.autoRollback === undefined ? prev.autoRollback : !!b.autoRollback };
    return ok(pa.prefs[owner], 'Preferences saved');
  }
  return undefined;
}

/** A request Apache passes to the pgAdmin application (anything under /pgadmin4). */
export function pgadminApp(m: SimState, req: Req): HttpResult | undefined {
  const url = new URL(req.key);
  if (!url.pathname.startsWith(BASE) || (url.pathname.length > BASE.length && url.pathname[BASE.length] !== '/')) return undefined;
  if (!pgadminMounted(m)) return undefined;
  const pa = m.pgadmin!;
  const path = url.pathname.slice(BASE.length).replace(/\/+$/, '') || '/';
  const method = req.method ?? 'GET';
  if (path === '/authenticate/login' && method === 'POST') return login(m, pa, req);
  if (path === '/misc/ping') return { kind: 'response', res: { status: 200, body: 'PING', headers: { Server: SERVER, 'Content-Type': 'text/html; charset=utf-8' } } };
  const owner = signedIn(pa, req);
  if (path === '/logout') {
    const id = cookies(req)[SESSION_COOKIE];
    if (id) delete pa.sessions[id];
    return method === 'GET' ? redirect(`${BASE}/login`) : json({ success: 1 }, 200, { 'Set-Cookie': `${SESSION_COOKIE}=; Path=${BASE}; Max-Age=0` });
  }
  if (path === '/login') {
    if (owner) return redirect(`${BASE}/browser/`);
    if (!wantsPage(req.headers)) return { kind: 'response', res: { status: 200, body: SHELL, headers: { Server: SERVER, 'Content-Type': 'text/html; charset=utf-8' } } };
    return page(pa, { page: 'login', title: 'pgAdmin 4' });
  }
  if (!owner) {
    if (method !== 'GET') return json({ success: 0, errormsg: 'Unauthorized' }, 401);
    return redirect(`${BASE}/login?next=${encodeURIComponent(url.pathname)}`);
  }
  if (method !== 'GET') return api(m, pa, owner, method, path, req) ?? fail(`The requested URL was not found on the server.`, 404);
  if (path === '/') return redirect(`${BASE}/browser/`);
  if (!wantsPage(req.headers)) return { kind: 'response', res: { status: 200, body: SHELL, headers: { Server: SERVER, 'Content-Type': 'text/html; charset=utf-8' } } };
  if (path === '/browser') return page(pa, { ...browserPage(m, owner, url.searchParams.get('node'), url.searchParams.get('tab')), user: owner });
  if (path === '/preferences') return page(pa, { ...preferencesPage(m, owner), user: owner });
  const q = /^\/sqleditor\/panel\/(\d+)$/.exec(path);
  if (q) {
    const c = pa.conns.find((x) => x.kind === 'query' && x.id === Number(q[1]) && x.owner === owner);
    if (!c) return page(pa, { page: 'notfound', title: 'pgAdmin 4', what: 'This Query Tool was closed.', user: owner });
    return page(pa, { ...queryToolPage(m, owner, c), user: owner });
  }
  return page(pa, { page: 'notfound', title: 'pgAdmin 4', what: `The requested URL ${url.pathname} was not found on the server.`, user: owner });
}

function page(pa: PgAdminState, data: Record<string, unknown>): HttpResult {
  return { kind: 'response', res: { status: 200, body: JSON.stringify({ app: 'pgadmin', version: pa.version, ...data }), headers: { Server: SERVER, 'Content-Type': PAGE_TYPE } } };
}

/** Where pgAdmin is served on this machine, if Apache runs with it mounted. */
export function pgadminHome(state: SimState): string | undefined {
  if (!pgadminMounted(state)) return undefined;
  const running = state.processes.some((p) => p.unit === 'apache2.service' && p.ports?.includes(80));
  return running ? `http://localhost${BASE}/` : undefined;
}

export function wirePgadminWeb(): void {
  appHandlers.apache2 = (state, req) => pgadminApp(state, req);
  registerWebApp({ id: 'pgadmin', title: 'pgAdmin 4', icon: '🗄️', homes: (state) => (pgadminHome(state) ? [pgadminHome(state)!] : []) });
}
