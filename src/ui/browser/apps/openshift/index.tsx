import { useEffect, useRef, useState } from 'react';
import type { AppPageProps } from '../../Browser';
import { Alert, Dialog, Menu, Text, type Ctx, type OcpPage } from './common';
import { Detail } from './Detail';
import { Add, BindingForm, DeployImage, ImportYaml, RouteFormPage } from './Forms';
import { ImportGit } from './ImportGit';
import './openshift.css';
import { EventsPage, List, Overview, Simple } from './Pages';
import { HtpasswdForm, OAuth, Settings } from './ClusterSettings';
import { Catalog, InstalledOperators, Operator, Subscribe } from './Operators';
import { SignIn } from './SignIn';
import { Topology } from './Topology';

const LIVE_LIMIT = 30; // polls (2 s of simulated time each, more where nodes restart) before live updates pause

/** The OpenShift web console and its sign-in pages, drawn from the page models their servers send. */
export default function OpenShiftConsole({ page, url, navigate, api }: AppPageProps) {
  const p = page as unknown as OcpPage;
  const [toasts, setToasts] = useState<{ id: number; text: string; kind: 'error' | 'success' }[]>([]);
  const [menu, setMenu] = useState(false);
  const [creating, setCreating] = useState(false);
  const [live, setLive] = useState(true);
  const polls = useRef(0);
  const notify: Ctx['notify'] = (text, kind = 'error') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-2), { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 8000);
  };
  const ctx: Ctx = { p, url, navigate, api, notify };

  // An upgrade takes about an hour: a page that sets its own pace may be watched to the end.
  const limit = p.pace ? 3 * LIVE_LIMIT : LIVE_LIMIT;
  // The console watches what it shows; here simulated time moves on (2 s per poll) while something is on its way.
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    polls.current = 0;
    // A new page begins at its top, also after a click far down in the long menu.
    for (let e = root.current?.parentElement; e && e !== document.body; e = e.parentElement) if (e.scrollTop) e.scrollTop = 0;
  }, [p.path]);
  useEffect(() => {
    if (!p.progressing || !live || polls.current >= limit) return;
    const t = setTimeout(() => {
      polls.current += 1;
      api('GET', '/api/console/version', undefined, { wait: p.pace ?? 2 });
      navigate(url);
    }, 1200);
    return () => clearTimeout(t);
  });

  const messages = (
    <div className="ocp-toasts" aria-live="polite">
      {toasts.map((t) => (
        <Alert key={t.id} tone={t.kind === 'error' ? 'error' : 'ok'} title={t.text} />
      ))}
    </div>
  );
  if (p.host === 'oauth')
    return (
      <div className="ocp">
        <SignIn ctx={ctx} />
        {messages}
      </div>
    );

  const go = (to: string) => {
    setMenu(false);
    navigate(to);
  };
  const scope = p.project ? `/ns/${p.project}` : '/all-namespaces';
  const paused = p.progressing && (!live || polls.current >= limit);
  // The address without the object's own part: `/k8s/ns/shop/pods/web-1` belongs to the menu entry `…/pods`.
  const active = (to: string) => p.path === to || (to !== '/' && p.path.startsWith(`${to}/`)) || (to.startsWith('/topology') && p.path.startsWith('/topology'));
  return (
    <div className="ocp" ref={root}>
      <header className="ocp-top">
        <button type="button" className="ocp-icon ocp-nav-btn" aria-label="Menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>
          ☰
        </button>
        <button type="button" className="ocp-brand" onClick={() => go('/')}>
          Container Platform
        </button>
        <span className="ocp-gap" />
        <Menu
          name="Quick create"
          label="＋"
          className="ocp-icon"
          items={[
            { text: 'Import YAML', run: () => go(`/k8s${scope}/import`) },
            { text: 'Import from Git', run: () => go(`/import${scope}`) },
            { text: 'Container images', run: () => go(`/deploy-image${scope}`) },
          ]}
        />
        <Menu name="Help" label="?" className="ocp-icon" items={[{ text: 'Command Line Tools', run: () => go('/command-line-tools') }]} />
        <Menu
          name="User menu"
          label={`${p.user} ▾`}
          className="ocp-user"
          items={[
            { text: 'User Preferences', run: () => go('/user-preferences') },
            { text: 'Copy login command', run: () => navigate(p.tokenUrl) },
            {
              text: 'Log out',
              run: () => {
                const r = api('POST', '/api/console/logout', undefined, { read: true });
                if (r.ok) navigate((r.data as { next: string }).next);
              },
            },
          ]}
        />
      </header>
      {p.temporary && (
        <p className="ocp-banner">
          You are logged in as a temporary administrative user. Update the cluster OAuth configuration to allow others to log in.
        </p>
      )}
      <div className="ocp-shell">
        <nav className={`ocp-side${menu ? ' open' : ''}`} aria-label="Container Platform">
          {(p.nav as { section: string; items: { label: string; to: string }[] }[]).map((s) => (
            <details key={s.section} open={/Home|Workloads|Networking|Builds|Pipelines/.test(s.section) || s.items.some((i) => active(i.to)) || undefined}>
              <summary>{s.section}</summary>
              {s.items.map((i) => (
                <button key={i.label} type="button" className={active(i.to) ? 'active' : ''} aria-current={active(i.to) ? 'page' : undefined} onClick={() => go(i.to)}>
                  {i.label}
                </button>
              ))}
            </details>
          ))}
        </nav>
        <div className="ocp-main">
          {p.scope !== undefined && !/^\/k8s\/cluster/.test(p.path) && <ProjectBar ctx={ctx} onCreate={() => setCreating(true)} />}
          {p.progressing && (
            <p className="ocp-live" role="status">
              {paused ? 'Live updates paused. ' : 'Watching: simulated time passes while something is on its way. '}
              <button
                type="button"
                className="ocp-link"
                onClick={() => {
                  polls.current = 0;
                  setLive(!!paused);
                  if (paused) navigate(url);
                }}
              >
                {paused ? 'Resume' : 'Pause'}
              </button>
            </p>
          )}
          <Body ctx={ctx} onCreateProject={() => setCreating(true)} />
        </div>
      </div>
      {creating && <CreateProject ctx={ctx} onClose={() => setCreating(false)} />}
      {messages}
    </div>
  );
}

function Body({ ctx, onCreateProject }: { ctx: Ctx; onCreateProject: () => void }) {
  const p = ctx.p;
  // A form or an editor starts afresh on another page, and keeps what was typed when this one is fetched again.
  switch (p.page) {
    case 'overview':
      return <Overview ctx={ctx} />;
    case 'list':
      return <List key={p.path} ctx={ctx} onCreateProject={onCreateProject} />;
    case 'detail':
      return <Detail key={p.path} ctx={ctx} />;
    case 'events':
      return <EventsPage ctx={ctx} />;
    case 'settings':
      return <Settings ctx={ctx} />;
    case 'oauth':
      return <OAuth ctx={ctx} />;
    case 'idp-form':
      return <HtpasswdForm ctx={ctx} />;
    case 'catalog':
      return <Catalog ctx={ctx} />;
    case 'subscribe':
      return <Subscribe key={ctx.url} ctx={ctx} />;
    case 'operators':
      return <InstalledOperators ctx={ctx} />;
    case 'operator':
      return <Operator key={p.path} ctx={ctx} />;
    case 'topology':
      return <Topology key={p.path} ctx={ctx} onCreateProject={onCreateProject} />;
    case 'add':
      return <Add ctx={ctx} onCreateProject={onCreateProject} />;
    case 'deploy-image':
      return <DeployImage key={p.path} ctx={ctx} onCreateProject={onCreateProject} />;
    case 'import-git':
      return <ImportGit key={p.path} ctx={ctx} onCreateProject={onCreateProject} />;
    case 'import-yaml':
      return <ImportYaml key={p.path} ctx={ctx} />;
    case 'route-form':
      return <RouteFormPage key={p.path} ctx={ctx} />;
    case 'binding-form':
      return <BindingForm key={p.path} ctx={ctx} />;
  }
  return <Simple ctx={ctx} />;
}

/** The project selector: the same page for another project. */
function ProjectBar({ ctx, onCreate }: { ctx: Ctx; onCreate: () => void }) {
  const p = ctx.p;
  const [platform, setPlatform] = useState(false);
  const change = (ns: string) => {
    if (ns === '~create') return onCreate();
    const where = ns ? `/ns/${ns}` : '/all-namespaces';
    // An object belongs to one project: changing it goes to the list.
    const base = p.path.replace(/^(\/k8s\/(?:ns\/[^/]+|all-namespaces)\/[^/]+)\/.*$/, '$1');
    ctx.navigate(base.replace(/\/ns\/[^/]+|\/all-namespaces/, where));
  };
  const names: string[] = [...p.projects, ...(platform ? p.platformProjects : [])].filter((n, i, all) => all.indexOf(n) === i).sort();
  const current = p.scope ?? '';
  return (
    <div className="ocp-project">
      <label>
        Project:{' '}
        <select aria-label="Project" value={current} onChange={(e) => change(e.target.value)}>
          <option value="">All Projects</option>
          {current && !names.includes(current) && <option>{current}</option>}
          {names.map((n) => (
            <option key={n}>{n}</option>
          ))}
          <option value="~create">Create Project…</option>
        </select>
      </label>
      {p.platformProjects.length > 0 && (
        <label className="ocp-check">
          <input type="checkbox" checked={platform} onChange={(e) => setPlatform(e.target.checked)} /> Show default projects
        </label>
      )}
    </div>
  );
}

function CreateProject({ ctx, onClose }: { ctx: Ctx; onClose: () => void }) {
  const [name, setName] = useState('');
  const [displayName, setDisplay] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState('');
  return (
    <Dialog
      title="Create Project"
      submit="Create"
      onClose={onClose}
      disabled={!name}
      onSubmit={() => {
        const r = ctx.api('POST', '/api/kubernetes/apis/project.openshift.io/v1/projectrequests', { apiVersion: 'project.openshift.io/v1', kind: 'ProjectRequest', metadata: { name }, displayName, description });
        if (!r.ok) return setError(r.error);
        onClose();
        const page = /^\/(topology|add|deploy-image|import)\//.exec(ctx.p.path)?.[1];
        ctx.navigate(page ? `/${page}/ns/${name}` : `/k8s/cluster/projects/${name}`);
      }}
    >
      <p className="ocp-muted">An OpenShift project is an alternative representation of a Kubernetes namespace.</p>
      <Text label="Name" value={name} set={setName} />
      <Text label="Display name" value={displayName} set={setDisplay} />
      <Text label="Description" value={description} set={setDescription} />
      {error && <Alert tone="error" title="An error occurred">{error}</Alert>}
    </Dialog>
  );
}
