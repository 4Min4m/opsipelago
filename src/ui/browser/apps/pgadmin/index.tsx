import { useState } from 'react';
import type { AppPageProps } from '../../Browser';
import './pgadmin.css';
import { BASE, dataOf, errorOf, Field, Switch, type Ctx, type DialogName, type PPage, type TreeServer } from './common';
import { CreateRole, GrantWizard, ObjectPanel, RegisterServer, Tree } from './Explorer';
import { QueryTool } from './QueryTool';

function Login({ ctx, next }: { ctx: Ctx; next: string }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  return (
    <div className="pga-login">
      <form
        className="pga-login-card"
        aria-label="Login"
        onSubmit={(e) => {
          e.preventDefault();
          const r = ctx.call('POST', `${BASE}/authenticate/login`, { email, password });
          if (r.ok) ctx.go(next);
          else setError(errorOf(r));
        }}
      >
        <h1>Login</h1>
        {error && (
          <p className="pga-alert" role="alert">
            {error}
          </p>
        )}
        <Field label="Email Address / Username">
          <input value={email} autoFocus autoComplete="username" spellCheck={false} autoCapitalize="off" onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label="Password">
          <input type="password" value={password} autoComplete="current-password" onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <button type="submit" className="pga-btn primary" disabled={!email || !password}>
          Login
        </button>
      </form>
    </div>
  );
}

function Preferences({ ctx }: { ctx: Ctx }) {
  const prefs = ctx.p.prefs as { autoCommit: boolean; autoRollback: boolean };
  const [f, setF] = useState(prefs);
  return (
    <div className="pga-prefs">
      <h1>Preferences</h1>
      <section className="pga-section" aria-label="Query Tool options">
        <h2>Query Tool › Options</h2>
        <p className="pga-muted small">Defaults for Query Tools opened from now on. An open Query Tool keeps its own setting (Execute options).</p>
        <Switch label="Auto commit?" on={f.autoCommit} onChange={(v) => setF({ ...f, autoCommit: v })} />
        <Switch label="Auto rollback on error?" on={f.autoRollback} onChange={(v) => setF({ ...f, autoRollback: v })} />
      </section>
      <div className="pga-row">
        <button
          type="button"
          className="pga-btn primary"
          onClick={() => {
            const r = ctx.call('POST', `${BASE}/preferences`, f);
            if (r.ok) ctx.notify('Preferences saved', 'success');
            else ctx.notify(errorOf(r));
          }}
        >
          Save
        </button>
        <button type="button" className="pga-btn" onClick={() => ctx.go(`${BASE}/browser/`)}>
          Close
        </button>
      </div>
    </div>
  );
}

/**
 * The Database console (simulated pgAdmin 4 in server mode): Object Explorer, the selected object's Dashboard,
 * Properties, SQL and Statistics, Query Tools, the role dialog, the Grant Wizard and Preferences, drawn from the
 * page models pgAdmin's server sends. Buttons call its JSON endpoints under /pgadmin4.
 */
export default function PgAdmin({ page: raw, url, navigate, api }: AppPageProps) {
  const p = raw as unknown as PPage;
  const [toasts, setToasts] = useState<{ id: number; text: string; kind: 'error' | 'success' }[]>([]);
  const [menu, setMenu] = useState<string | null>(null);
  const [side, setSide] = useState(false);
  const [dialog, setDialog] = useState<DialogName>(null);
  const notify: Ctx['notify'] = (text, kind = 'error') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-2), { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 6000);
  };
  const ctx: Ctx = {
    p,
    go: (to) => {
      setMenu(null);
      navigate(to);
    },
    call: (method, path, body) => api(method, path, body),
    peek: (path, body) => api('POST', path, body, { read: true }),
    notify,
    open: (d) => {
      setMenu(null);
      setDialog(d);
    },
  };
  if (p.page === 'login') return <div className="pga">{<Login ctx={ctx} next={new URL(url).searchParams.get('next') ?? `${BASE}/browser/`} />}</div>;

  const servers = (p.servers ?? []) as TreeServer[];
  const node: string = p.node ?? '';
  const selected = Number(/^server\/(\d+)/.exec(node)?.[1] ?? 0) || undefined;
  const connected = servers.find((s) => s.id === selected && s.connected);
  const queryTool = () => {
    if (!connected) return notify('Select a connected server or database in the Object Explorer first.');
    const db = /\/database\/([^/]+)/.exec(node)?.[1];
    const r = api('POST', `${BASE}/sqleditor/new`, { server: connected.id, db });
    if (r.ok) ctx.go(dataOf<{ url: string }>(r).url);
    else notify(errorOf(r));
  };
  const tools = (p.queryTools ?? []) as { id: number; title: string }[];
  const menus: Record<string, [string, () => void, boolean?][]> = {
    File: [
      ['Preferences', () => ctx.go(`${BASE}/preferences`)],
      ['Logout', () => {
        api('POST', `${BASE}/logout`);
        ctx.go(`${BASE}/login`);
      }],
    ],
    Object: [
      ['Register › Server…', () => ctx.open('register')],
      ['Create › Login/Group Role…', () => ctx.open('role'), !connected],
      ['Refresh', () => ctx.go(url)],
    ],
    Tools: [
      ['Query Tool', () => {
        setMenu(null);
        queryTool();
      }, !connected],
      ['Grant Wizard…', () => ctx.open('grant'), !connected],
    ],
  };

  const body = (() => {
    switch (p.page) {
      case 'browser':
        return <ObjectPanel ctx={ctx} />;
      case 'querytool':
        return <QueryTool key={p.conn.id} ctx={ctx} />;
      case 'preferences':
        return <Preferences ctx={ctx} />;
      default:
        return (
          <div className="pga-welcome" role="alert">
            <h1>Not Found</h1>
            <p>{p.what}</p>
          </div>
        );
    }
  })();

  return (
    <div className="pga">
      <header className="pga-top">
        <button type="button" className="pga-menu-btn" aria-label="Object Explorer" aria-expanded={side} onClick={() => setSide(!side)}>
          ☰
        </button>
        <button type="button" className="pga-brand" onClick={() => ctx.go(`${BASE}/browser/`)}>
          Database Console <span className="pga-version">{p.version}</span>
        </button>
        <nav className="pga-menus" aria-label="Menu bar">
          {Object.entries(menus).map(([name, items]) => (
            <span key={name} className="pga-menu-wrap">
              <button type="button" aria-expanded={menu === name} aria-haspopup="menu" onClick={() => setMenu(menu === name ? null : name)}>
                {name}
              </button>
              {menu === name && (
                <div className="pga-menu" role="menu" aria-label={name}>
                  {items.map(([label, run, off]) => (
                    <button key={label} type="button" role="menuitem" disabled={off} onClick={run}>
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </span>
          ))}
        </nav>
        <span className="pga-spacer" />
        <button type="button" className="pga-btn small" disabled={!connected} onClick={queryTool}>
          Query Tool
        </button>
        <span className="pga-user pga-muted small">{p.user}</span>
      </header>
      <div className="pga-shell">
        <aside className={`pga-side${side ? ' open' : ''}`}>
          <Tree key={node} ctx={ctx} onPick={() => setSide(false)} />
          {tools.length > 0 && (
            <nav className="pga-open-tools" aria-label="Open Query Tools">
              <h2>Query Tools</h2>
              {tools.map((t) => (
                <button key={t.id} type="button" className="pga-link" aria-current={p.page === 'querytool' && p.conn.id === t.id ? 'page' : undefined} onClick={() => ctx.go(`${BASE}/sqleditor/panel/${t.id}`)}>
                  {t.title}
                </button>
              ))}
            </nav>
          )}
        </aside>
        <div className="pga-main">{body}</div>
      </div>
      {dialog === 'register' && <RegisterServer ctx={ctx} onClose={() => setDialog(null)} />}
      {dialog === 'role' && connected && <CreateRole ctx={ctx} server={connected.id} onClose={() => setDialog(null)} />}
      {dialog === 'grant' && connected && <GrantWizard ctx={ctx} server={connected.id} onClose={() => setDialog(null)} />}
      <div className="pga-toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`pga-toast ${t.kind}`} role={t.kind === 'error' ? 'alert' : 'status'}>
            {t.text}
          </div>
        ))}
      </div>
    </div>
  );
}
