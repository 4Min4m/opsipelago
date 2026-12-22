import { useState } from 'react';
import { BASE, dataOf, Dialog, errorOf, Field, Grid, nodeUrl, Properties, Switch, type Ctx, type TreeServer } from './common';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Panel = Record<string, any>;
/* eslint-enable @typescript-eslint/no-explicit-any */

/** The Object Explorer: Servers → databases → tables, and Login/Group Roles. */
export function Tree({ ctx, onPick }: { ctx: Ctx; onPick?: () => void }) {
  const servers = (ctx.p.servers ?? []) as TreeServer[];
  const current: string = ctx.p.node ?? '';
  const [open, setOpen] = useState<Set<string>>(() => {
    const s = new Set<string>(['servers']);
    const parts = current.split('/');
    for (let i = 2; i <= parts.length; i += 2) s.add(parts.slice(0, i).join('/'));
    if (current.includes('/database/')) s.add(`${parts.slice(0, 2).join('/')}/databases`);
    if (current.includes('/table/')) s.add(`${parts.slice(0, 4).join('/')}/tables`);
    if (current.includes('/role/')) s.add(`${parts.slice(0, 2).join('/')}/roles`);
    return s;
  });
  const [connecting, setConnecting] = useState<TreeServer | null>(null);
  const [password, setPassword] = useState('');
  const [save, setSave] = useState(false);
  const toggle = (k: string) => setOpen((s) => (s.has(k) ? new Set([...s].filter((x) => x !== k)) : new Set([...s, k])));
  const pick = (node: string) => {
    onPick?.();
    ctx.go(nodeUrl(node));
  };
  const connect = (srv: TreeServer, body: Record<string, unknown> = {}) => {
    const r = ctx.call('POST', `${BASE}/browser/server/connect/${srv.id}`, body);
    if (r.ok) {
      setConnecting(null);
      setPassword('');
      setOpen((s) => new Set([...s, `server/${srv.id}`]));
      pick(`server/${srv.id}`);
    } else if (r.status === 428 && !connecting) setConnecting(srv);
    else ctx.notify(errorOf(r));
  };
  const item = (key: string, label: string, opts: { node?: string; kids?: boolean; onClick?: () => void; muted?: boolean; icon: string; depth: number }) => (
    <div className="pga-node" style={{ paddingLeft: `${opts.depth * 14}px` }}>
      {opts.kids ? (
        <button type="button" className="pga-twisty" aria-label={`${open.has(key) ? 'Collapse' : 'Expand'} ${label}`} aria-expanded={open.has(key)} onClick={() => toggle(key)}>
          {open.has(key) ? '▾' : '▸'}
        </button>
      ) : (
        <span className="pga-twisty" aria-hidden="true" />
      )}
      <button
        type="button"
        className={`pga-node-label${opts.node && opts.node === current ? ' current' : ''}${opts.muted ? ' muted' : ''}`}
        aria-current={opts.node && opts.node === current ? 'true' : undefined}
        onClick={opts.onClick ?? (() => (opts.node ? pick(opts.node) : toggle(key)))}
      >
        <span className="pga-icon" aria-hidden="true">
          {opts.icon}
        </span>
        {label}
      </button>
    </div>
  );
  return (
    <nav className="pga-tree" aria-label="Object Explorer">
      <h2>Object Explorer</h2>
      <ul role="list">
        <li>{item('servers', `Servers (${servers.length})`, { kids: servers.length > 0, icon: '▤', depth: 0 })}</li>
        {open.has('servers') &&
          servers.map((s) => {
            const sk = `server/${s.id}`;
            return (
              <li key={s.id}>
                {item(sk, s.name, { node: sk, kids: s.connected, icon: s.connected ? '◉' : '○', depth: 1, muted: !s.connected, onClick: s.connected ? undefined : () => connect(s) })}
                {s.connected && open.has(sk) && (
                  <ul role="list">
                    <li>{item(`${sk}/databases`, `Databases (${s.databases?.length ?? 0})`, { kids: true, icon: '▦', depth: 2 })}</li>
                    {open.has(`${sk}/databases`) &&
                      s.databases?.map((d) => {
                        const dk = `${sk}/database/${d.name}`;
                        return (
                          <li key={d.name}>
                            {item(dk, d.name, { node: dk, kids: true, icon: '⛁', depth: 3 })}
                            {open.has(dk) && (
                              <ul role="list">
                                <li>{item(`${dk}/tables`, `Tables (${d.tables.length})`, { kids: d.tables.length > 0, icon: '▦', depth: 4 })}</li>
                                {open.has(`${dk}/tables`) &&
                                  d.tables.map((t) => (
                                    <li key={t}>{item(`${dk}/table/${t}`, t, { node: `${dk}/table/${t}`, icon: '▥', depth: 5 })}</li>
                                  ))}
                              </ul>
                            )}
                          </li>
                        );
                      })}
                    <li>{item(`${sk}/roles`, `Login/Group Roles (${s.roles?.length ?? 0})`, { kids: true, icon: '☺', depth: 2 })}</li>
                    {open.has(`${sk}/roles`) && s.roles?.map((r) => <li key={r.name}>{item(`${sk}/role/${r.name}`, r.name, { node: `${sk}/role/${r.name}`, icon: r.login ? '☺' : '☷', depth: 3 })}</li>)}
                  </ul>
                )}
              </li>
            );
          })}
      </ul>
      {!servers.length && <p className="pga-muted small">No servers yet. Use Object → Register → Server…</p>}
      {connecting && (
        <Dialog title={`Connect to Server`} ok="OK" disabled={!password} onClose={() => setConnecting(null)} onOk={() => connect(connecting, { password, savePassword: save })}>
          <p>
            Please enter the password for the user <strong>{connecting.name}</strong> to connect the server.
          </p>
          <Field label="Password">
            <input type="password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <Switch label="Save Password" on={save} onChange={setSave} />
        </Dialog>
      )}
    </nav>
  );
}

/** Dashboard: Sessions (with Cancel and Terminate) and Locks, as the connected role sees them. */
function Dashboard({ ctx, panel, server }: { ctx: Ctx; panel: Panel; server: number }) {
  const d = panel.dashboard as { sessions: Record<string, string | null>[]; locks: Record<string, string | null>[]; error?: string; me: number };
  const [confirm, setConfirm] = useState<{ pid: string; how: 'cancel' | 'terminate' } | null>(null);
  const cols = ['pid', 'datname', 'usename', 'application_name', 'client_addr', 'backend_start', 'xact_start', 'state', 'wait_event', 'blocking_pids', 'query'];
  const doIt = () => {
    if (!confirm) return;
    const r = ctx.call('DELETE', `${BASE}/dashboard/${confirm.how === 'cancel' ? 'cancel_query' : 'terminate_session'}/${server}/${confirm.pid}`);
    setConfirm(null);
    if (r.ok) ctx.notify((r.data as { info: string }).info, 'success');
    else ctx.notify(errorOf(r));
  };
  return (
    <div className="pga-dash">
      <section aria-label="Server activity">
        <div className="pga-row">
          <h3>Sessions</h3>
          <span className="pga-spacer" />
          <button type="button" className="pga-btn small" onClick={() => ctx.go(nodeUrl(ctx.p.node, 'dashboard'))}>
            Refresh
          </button>
        </div>
        {d.error && <p className="pga-alert">{d.error}</p>}
        <Grid
          label="Sessions"
          columns={cols.map((c) => (c === 'datname' ? 'Database' : c === 'usename' ? 'User' : c === 'application_name' ? 'Application' : c === 'client_addr' ? 'Client' : c === 'backend_start' ? 'Backend start' : c === 'xact_start' ? 'Transaction start' : c === 'state' ? 'State' : c === 'wait_event' ? 'Wait event' : c === 'blocking_pids' ? 'Blocking PIDs' : c === 'query' ? 'Query' : 'PID'))}
          rows={d.sessions.map((s) => cols.map((c) => s[c] ?? null))}
          actions={(row) => {
            const pid = String(row[0]);
            const self = pid === String(d.me);
            return (
              <span className="pga-row nowrap">
                <button type="button" className="pga-icon-btn" disabled={self} aria-label={`Cancel the active query of PID ${pid}`} title="Cancel the active query" onClick={() => setConfirm({ pid, how: 'cancel' })}>
                  ■
                </button>
                <button type="button" className="pga-icon-btn danger" disabled={self} aria-label={`Terminate session PID ${pid}`} title="Terminate the session" onClick={() => setConfirm({ pid, how: 'terminate' })}>
                  ✕
                </button>
              </span>
            );
          }}
        />
      </section>
      <section aria-label="Locks">
        <h3>Locks</h3>
        <Grid label="Locks" columns={['PID', 'Lock type', 'Target relation', 'Mode', 'Granted?']} rows={d.locks.map((l) => [l.pid, l.locktype, l.relation, l.mode, l.granted === 't' ? 'true' : 'false'])} />
      </section>
      {confirm && (
        <Dialog title={confirm.how === 'cancel' ? 'Cancel Active Query?' : 'Terminate Session?'} ok="Yes" onClose={() => setConfirm(null)} onOk={doIt}>
          <p>{confirm.how === 'cancel' ? `Are you sure you wish to cancel the active query of PID ${confirm.pid}?` : `Are you sure you wish to terminate the session of PID ${confirm.pid}?`}</p>
        </Dialog>
      )}
    </div>
  );
}

export function ObjectPanel({ ctx }: { ctx: Ctx }) {
  const panel = ctx.p.panel as Panel | undefined;
  const node: string = ctx.p.node ?? '';
  const server = Number(/^server\/(\d+)/.exec(node)?.[1] ?? 0);
  if (!panel) {
    return (
      <div className="pga-welcome">
        <h1>Welcome to the Database Console</h1>
        <p>Register a PostgreSQL server (Object → Register → Server…), then pick an object in the Object Explorer to see its dashboard, properties and SQL.</p>
        <div className="pga-row">
          <button type="button" className="pga-btn primary" onClick={() => ctx.open('register')}>
            Add New Server
          </button>
        </div>
      </div>
    );
  }
  if (panel.kind === 'disconnected') {
    return (
      <div className="pga-welcome">
        <h1>{panel.name}</h1>
        <p className="pga-muted">Not connected. Pick the server in the Object Explorer to connect.</p>
        <Properties rows={panel.properties} />
      </div>
    );
  }
  const tabs = [...('dashboard' in panel ? ['dashboard'] : []), 'properties', ...(panel.sql ? ['sql'] : []), ...(panel.statistics ? ['statistics'] : [])];
  const tab = tabs.includes(ctx.p.tab) ? ctx.p.tab : tabs[0];
  const label = (t: string) => (t === 'sql' ? 'SQL' : t[0].toUpperCase() + t.slice(1));
  return (
    <div className="pga-panel">
      <div className="pga-tabs" role="tablist" aria-label={`${panel.name} tabs`}>
        {tabs.map((t) => (
          <button key={t} type="button" role="tab" aria-selected={t === tab} onClick={() => ctx.go(nodeUrl(node, t))}>
            {label(t)}
          </button>
        ))}
      </div>
      <div className="pga-tab-body" role="tabpanel" aria-label={label(tab)}>
        {tab === 'dashboard' && <Dashboard ctx={ctx} panel={panel} server={server} />}
        {tab === 'properties' && (
          <div className="pga-section">
            <Properties rows={panel.properties} />
            {panel.columns && (
              <>
                <h3>Columns</h3>
                <Grid label="Columns" columns={['Name', 'Data type', 'Not NULL?', 'Primary key?', 'Default']} rows={panel.columns.map((c: Panel) => [c.name, c.type, c.notNull ? 'Yes' : 'No', c.primaryKey ? 'Yes' : 'No', c.default])} />
                <h3>Indexes</h3>
                <Grid label="Indexes" columns={['Name', 'Columns', 'Unique?', 'Valid?']} rows={panel.indexes.map((i: Panel) => [i.name, i.columns, i.unique ? 'Yes' : 'No', i.valid ? 'Yes' : 'No'])} />
                <h3>Privileges</h3>
                <Grid label="Privileges" columns={['Grantee', 'Privileges', 'ACL']} rows={panel.privileges.map((g: Panel) => [g.grantee, g.privileges, g.acl])} />
              </>
            )}
          </div>
        )}
        {tab === 'sql' && <pre className="pga-code" aria-label="SQL">{panel.sql}</pre>}
        {tab === 'statistics' && <Properties rows={panel.statistics} />}
      </div>
    </div>
  );
}

/** Object → Register → Server…: General and Connection tabs in one form. */
export function RegisterServer({ ctx, onClose }: { ctx: Ctx; onClose: () => void }) {
  const [f, setF] = useState({ name: '', host: '', port: '5432', db: 'postgres', username: 'postgres', password: '', savePassword: false });
  const set = (k: keyof typeof f) => (v: string | boolean) => setF({ ...f, [k]: v });
  return (
    <Dialog
      title="Register - Server"
      ok="Save"
      onClose={onClose}
      onOk={() => {
        const r = ctx.call('POST', `${BASE}/browser/server/obj`, { ...f, port: Number(f.port) });
        const id = (r.data as { data?: { id?: number } } | null)?.data?.id;
        if (r.ok) {
          onClose();
          ctx.go(nodeUrl(`server/${id}`));
        } else {
          ctx.notify(errorOf(r));
          if (id) onClose();
        }
      }}
    >
      <Field label="Name">
        <input value={f.name} autoFocus spellCheck={false} onChange={(e) => set('name')(e.target.value)} />
      </Field>
      <Field label="Host name/address">
        <input value={f.host} spellCheck={false} autoCapitalize="off" onChange={(e) => set('host')(e.target.value)} />
      </Field>
      <Field label="Port">
        <input value={f.port} inputMode="numeric" onChange={(e) => set('port')(e.target.value)} />
      </Field>
      <Field label="Maintenance database">
        <input value={f.db} spellCheck={false} autoCapitalize="off" onChange={(e) => set('db')(e.target.value)} />
      </Field>
      <Field label="Username">
        <input value={f.username} spellCheck={false} autoCapitalize="off" onChange={(e) => set('username')(e.target.value)} />
      </Field>
      <Field label="Password">
        <input type="password" value={f.password} onChange={(e) => set('password')(e.target.value)} />
      </Field>
      <Switch label="Save password?" on={f.savePassword} onChange={set('savePassword')} />
    </Dialog>
  );
}

/** Object → Create → Login/Group Role…, with the SQL tab pgAdmin shows before saving. */
export function CreateRole({ ctx, server, onClose }: { ctx: Ctx; server: number; onClose: () => void }) {
  const [f, setF] = useState({ name: '', password: '', login: true, superuser: false, createdb: false, createrole: false, replication: false });
  const [showSql, setShowSql] = useState(false);
  const set = (k: keyof typeof f) => (v: string | boolean) => setF({ ...f, [k]: v });
  const sql = showSql ? dataOf<string>(ctx.peek(`${BASE}/browser/role/msql/${server}`, f)) : '';
  return (
    <Dialog
      title="Create - Login/Group Role"
      ok="Save"
      disabled={!f.name.trim()}
      wide
      onClose={onClose}
      onOk={() => {
        const r = ctx.call('POST', `${BASE}/browser/role/obj/${server}`, f);
        if (r.ok) {
          onClose();
          ctx.go(nodeUrl(dataOf<{ node: string }>(r).node));
        } else ctx.notify(errorOf(r));
      }}
    >
      <div className="pga-tabs" role="tablist" aria-label="Role dialog tabs">
        <button type="button" role="tab" aria-selected={!showSql} onClick={() => setShowSql(false)}>
          General
        </button>
        <button type="button" role="tab" aria-selected={showSql} onClick={() => setShowSql(true)}>
          SQL
        </button>
      </div>
      {showSql ? (
        <pre className="pga-code" aria-label="Generated SQL">
          {sql}
        </pre>
      ) : (
        <>
          <Field label="Name">
            <input value={f.name} autoFocus spellCheck={false} autoCapitalize="off" onChange={(e) => set('name')(e.target.value)} />
          </Field>
          <Field label="Password">
            <input type="password" value={f.password} onChange={(e) => set('password')(e.target.value)} />
          </Field>
          <Switch label="Can login?" on={f.login} onChange={set('login')} />
          <Switch label="Superuser?" on={f.superuser} onChange={set('superuser')} />
          <Switch label="Create roles?" on={f.createrole} onChange={set('createrole')} />
          <Switch label="Create databases?" on={f.createdb} onChange={set('createdb')} />
          <Switch label="Can initiate streaming replication and backups?" on={f.replication} onChange={set('replication')} />
        </>
      )}
    </Dialog>
  );
}

const PRIVS = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'];

/** Tools → Grant Wizard: tables of a database, a grantee, privileges, and the SQL it will run. */
export function GrantWizard({ ctx, server, onClose }: { ctx: Ctx; server: number; onClose: () => void }) {
  const srv = ((ctx.p.servers ?? []) as TreeServer[]).find((s) => s.id === server);
  const fromNode = /\/database\/([^/]+)/.exec(ctx.p.node ?? '')?.[1];
  const [db, setDb] = useState(fromNode ?? srv?.databases?.[0]?.name ?? '');
  const tables = srv?.databases?.find((d) => d.name === db)?.tables ?? [];
  const [picked, setPicked] = useState<string[]>(() => {
    const t = /\/table\/([^/]+)/.exec(ctx.p.node ?? '')?.[1];
    return t ? [t] : [];
  });
  const [role, setRole] = useState('');
  const [privs, setPrivs] = useState<string[]>(['SELECT']);
  const ready = picked.length > 0 && !!role && privs.length > 0;
  const sql = ready ? dataOf<string>(ctx.peek(`${BASE}/grant_wizard/sql/${server}/${encodeURIComponent(db)}`, { tables: picked, role, privileges: privs })) : '';
  const flip = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  return (
    <Dialog
      title="Grant Wizard"
      ok="Finish"
      wide
      disabled={!ready}
      onClose={onClose}
      onOk={() => {
        const r = ctx.call('POST', `${BASE}/grant_wizard/save/${server}/${encodeURIComponent(db)}`, { tables: picked, role, privileges: privs });
        if (r.ok) {
          ctx.notify((r.data as { info: string }).info, 'success');
          onClose();
        } else ctx.notify(errorOf(r));
      }}
    >
      <Field label="Database">
        <select
          value={db}
          onChange={(e) => {
            setDb(e.target.value);
            setPicked([]);
          }}
        >
          {srv?.databases?.map((d) => (
            <option key={d.name}>{d.name}</option>
          ))}
        </select>
      </Field>
      <fieldset className="pga-fieldset">
        <legend>Object selection (tables in schema public)</legend>
        {tables.map((t) => (
          <label key={t} className="pga-check">
            <input type="checkbox" checked={picked.includes(t)} onChange={() => setPicked(flip(picked, t))} />
            {t}
          </label>
        ))}
        {!tables.length && <p className="pga-muted small">No tables in this database.</p>}
      </fieldset>
      <Field label="Grantee">
        <select value={role} onChange={(e) => setRole(e.target.value)}>
          <option value="">Select a role</option>
          {srv?.roles?.map((r) => (
            <option key={r.name}>{r.name}</option>
          ))}
        </select>
      </Field>
      <fieldset className="pga-fieldset">
        <legend>Privileges</legend>
        <div className="pga-row">
          {PRIVS.map((p) => (
            <label key={p} className="pga-check">
              <input type="checkbox" checked={privs.includes(p)} onChange={() => setPrivs(flip(privs, p))} />
              {p}
            </label>
          ))}
        </div>
      </fieldset>
      <Field label="Generated SQL">
        <pre className="pga-code" aria-label="Grant SQL">
          {sql || '-- Pick tables, a grantee and privileges'}
        </pre>
      </Field>
    </Dialog>
  );
}
