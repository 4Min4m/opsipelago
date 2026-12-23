import { describe, expect, it } from 'vitest';
import '../../game/packs/platform';
import { buildInitialState } from '../../game/initialState';
import { findPreset } from '../../game/sandboxPresets';
import { apiCall, bookmarks, browse, type WebPage } from '../browser';
import { makeShell } from '../testing';

const UI = 'http://localhost/pgadmin4/';

function world(seed: Record<string, unknown> = {}) {
  const t = makeShell(
    buildInitialState({
      machines: [{ hostname: 'db1', ip: '10.0.2.21', packages: ['postgresql'] }],
      postgres: [
        { host: 'db1', sql: "CREATE ROLE shop LOGIN PASSWORD 'shop-pass'; CREATE DATABASE shop OWNER shop;" },
        { host: 'db1', db: 'shop', sql: "CREATE TABLE orders (id serial PRIMARY KEY, customer text NOT NULL, total numeric(10,2)); INSERT INTO orders (customer, total) SELECT 'c' || g, g FROM generate_series(1, 500) g; ALTER TABLE orders OWNER TO shop; ALTER SEQUENCE orders_id_seq OWNER TO shop;" },
      ],
      ...seed,
    } as never),
  );
  t.setup(
    `ssh ubuntu@db1 "echo \\"listen_addresses = '*'\\" | sudo tee -a /etc/postgresql/16/main/postgresql.conf >/dev/null"`,
    `ssh ubuntu@db1 "echo 'host all all 10.0.0.0/8 scram-sha-256' | sudo tee -a /etc/postgresql/16/main/pg_hba.conf >/dev/null"`,
    'ssh ubuntu@db1 "sudo systemctl restart postgresql"',
  );
  const open = (path: string) => {
    const r = browse(t.state, new URL(path, UI).toString());
    if (r.kind !== 'page') throw new Error(`${path}: ${r.kind} ${JSON.stringify(r).slice(0, 300)}`);
    return r as { url: string; page: WebPage & Record<string, any> };
  };
  const call = (method: string, path: string, body?: unknown) => apiCall(t.state, UI, method, `/pgadmin4${path}`, body);
  return { t, open, call };
}

function installed() {
  const w = world();
  const r = w.t.run('sudo apt-get update -qq && sudo apt-get install -y -qq pgadmin4-web && sudo PGADMIN_SETUP_EMAIL=dba@example.com PGADMIN_SETUP_PASSWORD=pgadmin-pass /usr/pgadmin4/bin/setup-web.sh --yes');
  expect(r.err, r.err).toBe("");
  expect(r.out).toContain('You can now start using pgAdmin 4 in web mode at http://127.0.0.1/pgadmin4');
  return w;
}

function signedIn() {
  const w = installed();
  expect(w.call('POST', '/authenticate/login', { email: 'dba@example.com', password: 'pgadmin-pass' }).ok).toBe(true);
  const r = w.call('POST', '/browser/server/obj', { name: 'db1', host: 'db1', port: 5432, db: 'shop', username: 'shop', password: 'shop-pass', savePassword: true });
  expect(r).toMatchObject({ ok: true });
  return w;
}

describe('pgAdmin 4 (web mode behind Apache)', () => {
  it('installs, refuses setup without an account, serves /pgadmin4 and keeps Apache serving its own pages', () => {
    const { t, open } = world();
    t.run('sudo apt-get update -qq && sudo apt-get install -y -qq pgadmin4-web');
    expect(t.run('curl -s localhost/').out).toContain('Apache2');
    expect(t.run('curl -s -o /dev/null -w "%{http_code}" localhost/pgadmin4/').out).toBe('404');
    const bare = t.run('sudo /usr/pgadmin4/bin/setup-web.sh');
    expect(bare.code).toBe(1);
    expect(bare.out).toContain('Email address:');
    expect(t.run('/usr/pgadmin4/bin/setup-web.sh').out).toBe('This script must be run as root\n');
    const weak = t.run('sudo PGADMIN_SETUP_EMAIL=dba@example.com PGADMIN_SETUP_PASSWORD=abc /usr/pgadmin4/bin/setup-web.sh --yes');
    expect(weak.out).toContain('Password must be at least 6 characters');
    t.run('sudo PGADMIN_SETUP_EMAIL=dba@example.com PGADMIN_SETUP_PASSWORD=pgadmin-pass /usr/pgadmin4/bin/setup-web.sh --yes');
    expect(t.run('cat /etc/apache2/conf-enabled/pgadmin4.conf').out).toContain('WSGIScriptAlias /pgadmin4');
    expect(t.run('curl -s localhost/').out).toContain('Apache2');
    expect(t.run('curl -sI localhost/pgadmin4/browser/').out).toContain('Location: /pgadmin4/login?next=%2Fpgadmin4%2Fbrowser');
    expect(bookmarks(t.state)).toContainEqual({ app: 'pgadmin', title: 'pgAdmin 4', icon: '🗄️', url: UI });
    expect(open('/pgadmin4/').page).toMatchObject({ app: 'pgadmin', page: 'login' });
  });

  it('signs in, registers a server over the network and shows its tree, properties and SQL', () => {
    const w = installed();
    expect(w.call('POST', '/authenticate/login', { email: 'dba@example.com', password: 'nope' })).toMatchObject({ ok: false, status: 401, data: { errormsg: 'Incorrect username or password.' } });
    w.call('POST', '/authenticate/login', { email: 'DBA@example.com', password: 'pgadmin-pass' });
    const bad = w.call('POST', '/browser/server/obj', { name: 'db1', host: 'db1', db: 'shop', username: 'shop', password: 'wrong' });
    expect(bad).toMatchObject({ ok: false, status: 428 });
    expect((bad.data as { errormsg: string }).errormsg).toContain('FATAL:  password authentication failed for user "shop"');
    expect(w.call('POST', '/browser/server/connect/1', { password: 'shop-pass', savePassword: true }).ok).toBe(true);
    const home = w.open('/pgadmin4/browser/?node=server/1');
    expect(home.page.servers[0]).toMatchObject({ name: 'db1', connected: true });
    expect(home.page.servers[0].databases.map((d: { name: string }) => d.name)).toEqual(['postgres', 'shop']);
    expect(home.page.panel.dashboard.sessions.some((s: Record<string, string>) => s.application_name === 'pgAdmin 4 - DB:shop')).toBe(true);
    const table = w.open('/pgadmin4/browser/?node=server/1/database/shop/table/orders&tab=sql').page.panel;
    expect(table.sql).toContain('CREATE TABLE IF NOT EXISTS public.orders');
    expect(table.sql).toContain("id integer NOT NULL DEFAULT nextval('orders_id_seq'::regclass)");
    expect(table.columns.map((c: { name: string }) => c.name)).toEqual(['id', 'customer', 'total']);
    expect(table.statistics).toContainEqual(['Live tuples', '500']);
  });

  it('runs the Query Tool with auto-commit, explains a plan as a tree, and holds a transaction with auto-commit off', () => {
    const w = signedIn();
    const qt = w.call('POST', '/sqleditor/new', { server: 1, db: 'shop' });
    expect(qt.ok).toBe(true);
    const id = (qt.data as { data: { id: number } }).data.id;
    const run = (sql: string, explain?: string) => (w.call('POST', `/sqleditor/query_tool_start/${id}`, { sql, explain }).data as { data: any }).data;
    const sel = run("SELECT customer, total FROM orders WHERE customer = 'c42'");
    expect(sel).toMatchObject({ ok: true, columns: ['customer', 'total'], rows: [['c42', '42.00']] });
    expect(sel.messages).toMatch(/^Successfully run\. Total query runtime: \d+ msec\.\n1 rows affected\.$/);
    const plan = run("SELECT * FROM orders WHERE customer = 'c42'", 'analyze').plan;
    expect(plan.label).toBe('Seq Scan on orders');
    expect(plan.detail.join('\n')).toContain("Filter: (customer = 'c42'::text)");
    expect(run('CREATE INDEX orders_customer_idx ON orders (customer)').messages).toMatch(/^CREATE INDEX\n\nQuery returned successfully in \d+ msec\.$/);
    expect(run("SELECT * FROM orders WHERE customer = 'c42'", 'explain').plan.label).toBe('Index Scan using orders_customer_idx on orders');
    const err = run('SELECT nope FROM orders');
    expect(err.ok).toBe(false);
    expect(err.messages).toContain('ERROR:  column "nope" does not exist\n\nSQL state: 42703');

    w.call('POST', `/sqleditor/auto_commit/${id}`, { on: false });
    run("UPDATE orders SET total = 0 WHERE customer = 'c1'");
    const tool = w.open(`/pgadmin4/sqleditor/panel/${id}`).page;
    expect(tool.conn).toMatchObject({ autoCommit: false, status: 'in transaction' });
    const dash = w.open('/pgadmin4/browser/?node=server/1').page.panel.dashboard;
    const mine = dash.sessions.find((s: Record<string, string>) => s.pid === String(tool.conn.pid));
    expect(mine.state).toBe('idle in transaction');
    expect(mine.application_name).toMatch(/^pgAdmin 4 - CONN:\d{7}$/);
    const rb = w.call('POST', `/sqleditor/rollback/${id}`);
    expect((rb.data as { data: any }).data.messages, JSON.stringify(rb)).toMatch(/^ROLLBACK/);
    expect(run("SELECT total FROM orders WHERE customer = 'c1'").rows).toEqual([['1.00']]);
  });

  it('cancels and terminates from the Dashboard as the connected role, and a terminated Query Tool loses its connection', () => {
    const w = signedIn();
    const id = (w.call('POST', '/sqleditor/new', { server: 1, db: 'shop' }).data as { data: { id: number } }).data.id;
    w.call('POST', `/sqleditor/auto_commit/${id}`, { on: false });
    w.call('POST', `/sqleditor/query_tool_start/${id}`, { sql: 'ALTER TABLE orders ADD COLUMN gift_note text' });
    const pid = w.open(`/pgadmin4/sqleditor/panel/${id}`).page.conn.pid;
    // psql on db1 as the app: the insert waits behind the open ALTER TABLE.
    const ins = w.t.run(`ssh ubuntu@db1 "PGPASSWORD=shop-pass psql -h localhost -U shop -d shop -c \\"INSERT INTO orders (customer) VALUES ('x')\\""`);
    expect(ins.err).toContain('canceling statement due to user request');
    expect(w.call('DELETE', `/dashboard/terminate_session/1/${pid}`)).toMatchObject({ ok: true });
    const lost = (w.call('POST', `/sqleditor/query_tool_start/${id}`, { sql: 'SELECT 1' }).data as { data: any }).data;
    expect(lost).toMatchObject({ lost: true });
    expect(lost.messages).toContain('server closed the connection unexpectedly');
    // The ALTER was rolled back with the session.
    const cols = w.open('/pgadmin4/browser/?node=server/1/database/shop/table/orders').page.panel.columns.map((c: { name: string }) => c.name);
    expect(cols).not.toContain('gift_note');
    // The dashboard's own session cannot be signalled.
    const own = w.open('/pgadmin4/browser/?node=server/1').page.panel.dashboard.me;
    expect(w.call('DELETE', `/dashboard/cancel_query/1/${own}`)).toMatchObject({ ok: false, status: 400 });
  });

  it('creates a login role from the dialog (showing its SQL) and grants SELECT with the Grant Wizard', () => {
    const w = installed();
    w.call('POST', '/authenticate/login', { email: 'dba@example.com', password: 'pgadmin-pass' });
    w.t.run(`ssh ubuntu@db1 "sudo -u postgres psql -c \\"ALTER ROLE shop CREATEROLE\\""`);
    w.call('POST', '/browser/server/obj', { name: 'db1', host: 'db1', db: 'shop', username: 'shop', password: 'shop-pass', savePassword: true });
    const sql = (w.call('POST', '/browser/role/msql/1', { name: 'reporting', login: true, password: 'r3port' }).data as { data: string }).data;
    expect(sql).toBe("CREATE ROLE reporting WITH\n  LOGIN\n  NOSUPERUSER\n  INHERIT\n  NOCREATEDB\n  NOCREATEROLE\n  NOREPLICATION\n  NOBYPASSRLS\n  CONNECTION LIMIT -1\n  PASSWORD 'xxxxxx';");
    const made = w.call('POST', '/browser/role/obj/1', { name: 'reporting', login: true, password: 'r3port' });
    expect(made.ok, JSON.stringify(made)).toBe(true);
    expect(w.call('POST', '/grant_wizard/save/1/shop', { tables: ['orders'], role: 'reporting', privileges: ['SELECT'] }).ok).toBe(true);
    const privs = w.open('/pgadmin4/browser/?node=server/1/database/shop/table/orders').page.panel.privileges;
    expect(privs).toContainEqual({ grantee: 'reporting', privileges: 'SELECT', acl: 'r' });
    expect(w.t.run(`ssh ubuntu@db1 "PGPASSWORD=r3port psql -h localhost -U reporting -d shop -tAc 'SELECT count(*) FROM orders'"`).out).toBe('500\n');
  });

  it('the pgadmin sandbox signs in and connects to db1 with the saved password', () => {
    const t = makeShell(buildInitialState(findPreset('pgadmin').spec));
    expect(apiCall(t.state, UI, 'POST', '/pgadmin4/authenticate/login', { email: 'dba@example.com', password: 'pgadmin-lab' }).ok).toBe(true);
    expect(apiCall(t.state, UI, 'POST', '/pgadmin4/browser/server/connect/1', {}).ok).toBe(true);
    const r = browse(t.state, UI + 'browser/?node=server/1') as { page: Record<string, any> };
    const apps = r.page.panel.dashboard.sessions.map((s: Record<string, string>) => `${s.application_name}:${s.state}`);
    expect(apps).toContain('nightly-report:idle in transaction');
  });
});

describe('has_table_privilege', () => {
  it('answers for owners, grants and PUBLIC, and errors on unknown roles', () => {
    const { t } = world();
    const q = (sql: string) => t.run(`ssh ubuntu@db1 "sudo -u postgres psql -d shop -tAc \\"${sql}\\""`);
    q("CREATE ROLE reporting LOGIN; GRANT SELECT ON orders TO reporting");
    expect(q("SELECT has_table_privilege('reporting', 'orders', 'SELECT'), has_table_privilege('reporting', 'public.orders', 'INSERT'), has_table_privilege('shop', 'orders', 'DELETE')").out).toBe('t|f|t\n');
    expect(q("SELECT has_table_privilege('nobody', 'orders', 'SELECT')").err).toContain('ERROR:  role "nobody" does not exist');
    expect(q("SELECT rolname, rolsuper, rolcanlogin, rolpassword FROM pg_roles WHERE rolname IN ('reporting', 'shop') ORDER BY 1").out).toBe('reporting|f|t|********\nshop|f|t|********\n');
  });
});
