import { useEffect, useRef, useState } from 'react';
import type { AppPageProps } from '../../Browser';
import './jenkins.css';
import { Build, Console } from './Build';
import { ago, jobHref, Link, Notice, Status, submit, Title, type Ctx, type JPage } from './common';
import { BuildParams, Configure, Dashboard, Indexing, Job, Multibranch, NewItem } from './Jobs';
import { CredentialForm, Credentials, Login, Manage, Node, Nodes } from './Manage';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

/** How many 2-second steps the page follows a running build before it pauses on its own. */
const LIVE_LIMIT = 60;

/** The Automation Server console (simulated Jenkins), drawn from the controller's page models. */
export default function Jenkins({ page: raw, url, navigate, api }: AppPageProps) {
  const p = raw as unknown as JPage;
  const [toasts, setToasts] = useState<{ id: number; text: string; kind: 'error' | 'success' }[]>([]);
  const [menu, setMenu] = useState(false);
  const [live, setLive] = useState(true);
  const polls = useRef(0);
  const notify: Ctx['notify'] = (text, kind = 'error') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-2), { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 6000);
  };
  const call: Ctx['call'] = (method, path, body) => api(method, path, body, { headers: p.crumb ? { 'Jenkins-Crumb': p.crumb } : undefined, read: path === '/j_spring_security_check' });
  const go = (to: string) => {
    setMenu(false);
    navigate(to);
  };
  const ctx: Ctx = { p, url, navigate: go, call, notify };
  const path = new URL(url).pathname;

  // While a build runs, the page follows it (like Jenkins' own refreshing pages): 2 s of simulated time per step.
  useEffect(() => {
    polls.current = 0;
  }, [path]);
  useEffect(() => {
    if (!p.live || !live || polls.current >= LIVE_LIMIT) return;
    const t = setTimeout(() => {
      polls.current += 1;
      api('GET', '/api/json', undefined, { wait: 2 });
      navigate(url);
    }, 1200);
    return () => clearTimeout(t);
  });

  const toastList = (
    <div className="jk-toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`jk-toast ${t.kind}`} role={t.kind === 'error' ? 'alert' : 'status'}>
          {t.text}
        </div>
      ))}
    </div>
  );

  if (p.page === 'login')
    return (
      <div className="jk jk-bare">
        <Login ctx={ctx} />
        {toastList}
      </div>
    );

  const paused = p.live && (!live || polls.current >= LIVE_LIMIT);
  return (
    <div className="jk">
      <header className="jk-top">
        <button type="button" className="jk-menu-btn" aria-label="Menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>
          ☰
        </button>
        <button type="button" className="jk-brand" onClick={() => go('/')}>
          Automation Server
        </button>
        <span className="jk-spacer" />
        {p.user ? (
          <>
            <span className="jk-user" aria-label="Signed in as">
              👤 {p.user.fullName}
            </span>
            <button type="button" className="jk-top-link" onClick={() => go('/logout')}>
              log out
            </button>
          </>
        ) : (
          <button type="button" className="jk-top-link" onClick={() => go(`/login?from=${encodeURIComponent(path)}`)}>
            log in
          </button>
        )}
      </header>
      <nav className="jk-crumbs" aria-label="Breadcrumbs">
        <button type="button" className="jk-link" onClick={() => go('/')}>
          Dashboard
        </button>
        {(p.crumbs ?? []).map((c) => (
          <span key={c.href}>
            <span aria-hidden className="jk-sep">
              ›
            </span>
            <button type="button" className="jk-link" onClick={() => go(c.href)}>
              {c.label}
            </button>
          </span>
        ))}
      </nav>
      {p.live && (
        <div className="jk-live" role="status">
          {paused ? (
            <>
              Paused.{' '}
              <button
                type="button"
                className="jk-link"
                onClick={() => {
                  polls.current = 0;
                  setLive(true);
                  navigate(url);
                }}
              >
                Resume
              </button>
            </>
          ) : (
            <>
              <span className="jk-spin" aria-hidden>
                ◔
              </span>{' '}
              A build is running: simulated time passes while you watch.{' '}
              <button type="button" className="jk-link" onClick={() => setLive(false)}>
                Pause
              </button>
            </>
          )}
        </div>
      )}
      <div className="jk-shell">
        <div className={`jk-side${menu ? ' open' : ''}`}>
          <Tasks ctx={ctx} />
          {Array.isArray(p.queue) && <Panels ctx={ctx} />}
        </div>
        <div className="jk-main">
          <Page ctx={ctx} />
        </div>
      </div>
      {toastList}
    </div>
  );
}

/** The task links on the left, for the page shown. */
function Tasks({ ctx }: { ctx: Ctx }) {
  const p = ctx.p;
  const admin = !!p.user?.admin;
  const [confirm, setConfirm] = useState(false);
  const items: { label: string; to?: string; run?: () => void; danger?: boolean }[] = [];
  const href = jobHref(ctx);
  if (p.page === 'dashboard' || p.page === 'manage' || p.page === 'computers' || p.page === 'credentials') {
    if (admin) items.push({ label: '+ New Item', to: '/view/all/newJob' });
    if (admin) items.push({ label: 'Manage Jenkins', to: '/manage/' });
    items.push({ label: 'Nodes', to: '/computer/' });
  }
  if (p.page === 'job') {
    const job = p.job as Any;
    items.push({ label: 'Status', to: href });
    if (!job.disabled && p.user)
      items.push(
        job.params.length
          ? { label: 'Build with Parameters', to: `${href}build?delay=0sec` }
          : {
              label: 'Build Now',
              run: () => {
                if (submit(ctx, 'POST', `${href}build?delay=0sec`, undefined, href)) ctx.notify('Build scheduled', 'success');
              },
            },
      );
    if (admin && !job.branchOf) items.push({ label: 'Configure', to: `${href}configure` });
    if (admin && !job.branchOf) items.push({ label: job.disabled ? 'Enable Project' : 'Disable Project', run: () => submit(ctx, 'POST', `${href}${job.disabled ? 'enable' : 'disable'}`) });
    if (admin && !job.branchOf) items.push({ label: 'Delete Pipeline', danger: true, run: () => setConfirm(true) });
    if (job.branchOf) items.push({ label: `Up to ${job.branchOf}`, to: p.crumbs![0].href });
  }
  if (p.page === 'multibranch') {
    items.push({ label: 'Status', to: href });
    if (admin) items.push({ label: 'Configure', to: `${href}configure` });
    if (p.user)
      items.push({
        label: 'Scan Multibranch Pipeline Now',
        run: () => {
          if (submit(ctx, 'POST', `${href}build?delay=0`, undefined, `${href}indexing/`)) ctx.notify('Scan done', 'success');
        },
      });
    items.push({ label: 'Scan Multibranch Pipeline Log', to: `${href}indexing/` });
    if (admin) items.push({ label: 'Delete Multibranch Pipeline', danger: true, run: () => setConfirm(true) });
  }
  if (p.page === 'build' || p.page === 'console') {
    const b = p.build as Any;
    items.push({ label: 'Status', to: b.href }, { label: 'Console Output', to: `${b.href}console` });
    if (p.prev) items.push({ label: 'Previous Build', to: p.prev });
    if (p.next) items.push({ label: 'Next Build', to: p.next });
    items.push({ label: 'Back to Project', to: p.job.href });
  }
  if (!items.length) return null;
  return (
    <nav className="jk-tasks" aria-label="Tasks">
      {items.map((i) => (
        <button key={i.label} type="button" className={i.danger ? 'danger' : ''} onClick={() => (i.to ? ctx.navigate(i.to) : i.run?.())}>
          {i.label}
        </button>
      ))}
      {confirm && (
        <div className="jk-confirm" role="alertdialog" aria-label="Confirm delete">
          <p>Delete the {p.page === 'multibranch' ? 'Multibranch Pipeline' : 'Pipeline'} ‘{p.job.name}’?</p>
          <div className="jk-row">
            <button type="button" className="jk-btn danger small" onClick={() => submit(ctx, 'POST', `${href}doDelete`, undefined, '/')}>
              Yes
            </button>
            <button type="button" className="jk-btn small" onClick={() => setConfirm(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </nav>
  );
}

/** Build Queue and Build Executor Status. */
function Panels({ ctx }: { ctx: Ctx }) {
  const queue = ctx.p.queue as Any[];
  const executors = ctx.p.executors as Any[];
  return (
    <>
      <section className="jk-panel" aria-label="Build Queue">
        <h2>Build Queue{queue.length ? ` (${queue.length})` : ''}</h2>
        {!queue.length ? (
          <p className="jk-muted small">No builds in the queue.</p>
        ) : (
          <ul className="jk-queue">
            {queue.map((q) => (
              <li key={`${q.job}#${q.number}`} title={q.why}>
                <Link ctx={ctx} to={q.href}>
                  {q.job}
                </Link>
                <small>
                  {q.why} · {ago(ctx.p, q.since)}
                </small>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="jk-panel" aria-label="Build Executor Status">
        <h2>Build Executor Status</h2>
        <ul className="jk-executors">
          {executors.map((n) => (
            <li key={n.name}>
              <Link ctx={ctx} to={n.href} className="strong">
                {n.name}
              </Link>
              {!n.online && <small className="jk-bad"> (offline)</small>}
              {n.executors === 0 ? (
                <small className="jk-muted"> no executors</small>
              ) : (
                <ol>
                  {Array.from({ length: n.executors }, (_, i) => {
                    const r = n.running[i];
                    return (
                      <li key={i}>
                        {r ? (
                          <Link ctx={ctx} to={r.href}>
                            {r.job} #{r.number}
                          </Link>
                        ) : (
                          <span className="jk-muted">Idle</span>
                        )}
                      </li>
                    );
                  })}
                </ol>
              )}
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

function Page({ ctx }: { ctx: Ctx }) {
  const p = ctx.p;
  switch (p.page) {
    case 'dashboard':
      return <Dashboard ctx={ctx} />;
    case 'job':
      return <Job ctx={ctx} />;
    case 'multibranch':
      return <Multibranch ctx={ctx} />;
    case 'indexing':
      return <Indexing ctx={ctx} />;
    case 'build-params':
      return <BuildParams key={p.path} ctx={ctx} />;
    case 'configure':
      return <Configure key={p.path} ctx={ctx} />;
    case 'new-item':
      return <NewItem ctx={ctx} />;
    case 'build':
      return <Build ctx={ctx} />;
    case 'console':
      return <Console ctx={ctx} />;
    case 'manage':
      return <Manage ctx={ctx} />;
    case 'computers':
      return <Nodes ctx={ctx} />;
    case 'computer':
      return <Node key={p.path} ctx={ctx} />;
    case 'credentials':
      return <Credentials ctx={ctx} />;
    case 'credential-form':
      return <CredentialForm key={p.path} ctx={ctx} />;
    case 'denied':
      return (
        <>
          <Title>Access Denied</Title>
          <Notice kind="error">{p.message}</Notice>
        </>
      );
    case 'error':
      return (
        <>
          <Title>Error</Title>
          <Notice kind="error">{p.message}</Notice>
        </>
      );
    default:
      return (
        <>
          <Title status="notbuilt">Not found</Title>
          <p className="jk-muted">{p.what}</p>
          <Status of="notbuilt" size="s" />
        </>
      );
  }
}
