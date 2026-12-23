import { useState } from 'react';
import { patchJson, send, Kind, Link, Status, type Ctx, type Tone } from './common';
import { PanelBuilds } from './Builds';
import { DeleteDialog } from './Detail';

interface Node {
  id: string;
  kind: string;
  name: string;
  app?: string;
  link: string;
  apiPath: string;
  desired: number;
  pods: { name: string; status: string; tone: Tone; restarts: string; link: string }[];
  services: { name: string; link: string; ports: string[] }[];
  routes: { name: string; link: string; location: string; ok: boolean }[];
  labels: Record<string, string>;
  connects: string[];
  builds: { name: string; link: string; git?: string; start: boolean; last?: { name: string; link: string; phase: string; tone: Tone; age: string } }[];
  can: { scale: boolean; edit: boolean; delete: boolean };
}

const COLORS: Record<Tone, string> = { ok: 'var(--ocp-ok)', warn: 'var(--ocp-warn)', error: 'var(--ocp-bad)', info: 'var(--ocp-link)' };

/** A ring with one piece per pod in its state's colour; grey for pods that are wanted but not there. */
function Ring({ node }: { node: Node }) {
  const total = Math.max(node.desired, node.pods.length, 1);
  const around = 2 * Math.PI * 40;
  const piece = around / total;
  return (
    <svg viewBox="0 0 100 100" aria-hidden>
      <circle cx="50" cy="50" r="40" className="ocp-ring-bg" />
      {node.pods.map((p, i) => (
        <circle key={p.name} cx="50" cy="50" r="40" fill="none" stroke={COLORS[p.tone]} strokeWidth="9" strokeDasharray={`${Math.max(piece - (total > 1 ? 3 : 0), 1)} ${around}`} strokeDashoffset={-i * piece} transform="rotate(-90 50 50)" />
      ))}
    </svg>
  );
}

export function podText(n: { pods: { tone: Tone }[]; desired: number }): string {
  return n.desired === 0 && !n.pods.length ? 'Scaled to 0' : `${n.pods.filter((p) => p.tone === 'ok').length} of ${n.desired} ${n.desired === 1 ? 'Pod' : 'Pods'}`;
}

export function Topology({ ctx, onCreateProject }: { ctx: Ctx; onCreateProject: () => void }) {
  const p = ctx.p;
  const [selected, setSelected] = useState<string>();
  if (!p.nodes)
    return (
      <>
        <h1>Topology</h1>
        <p>
          Select a Project to view the topology, or <button type="button" className="ocp-link" onClick={onCreateProject}>create a Project</button>.
        </p>
        <ul className="ocp-plain">
          {(p.projects as string[]).map((n) => (
            <li key={n}>
              <Kind kind="Project" /> <Link ctx={ctx} to={`/topology/ns/${n}`}>{n}</Link>
            </li>
          ))}
        </ul>
      </>
    );
  const nodes = p.nodes as Node[];
  const node = nodes.find((n) => n.id === selected);
  const apps = [...new Set(nodes.map((n) => n.app))].sort((a, b) => (a === undefined ? 1 : b === undefined ? -1 : a.localeCompare(b)));
  return (
    <>
      <div className="ocp-head">
        <h1>Topology</h1>
        <div className="ocp-row">
          {p.mayCreate && (
            <button type="button" className="ocp-btn" onClick={() => ctx.navigate(`/add/ns/${p.scope}`)}>
              Add to Project
            </button>
          )}
          <button type="button" className="ocp-btn" onClick={() => ctx.navigate(`/topology/ns/${p.scope}${p.view === 'graph' ? '?view=list' : ''}`)}>
            {p.view === 'graph' ? 'List view' : 'Graph view'}
          </button>
        </div>
      </div>
      {!nodes.length && (
        <div className="ocp-center">
          <h2>No resources found</h2>
          <p>
            <Link ctx={ctx} to={`/deploy-image/ns/${p.scope}`}>Start building your application</Link> or visit the <Link ctx={ctx} to={`/add/ns/${p.scope}`}>Add page</Link> for more details.
          </p>
        </div>
      )}
      <div className={node ? 'ocp-topo with-panel' : 'ocp-topo'}>
        <div className={`ocp-graph ${p.view}`}>
          {apps.map((app) => (
            <section key={app ?? ''} className={app ? 'ocp-app' : 'ocp-app none'} aria-label={app ? `Application ${app}` : 'No application group'}>
              {nodes
                .filter((n) => n.app === app)
                .map((n) => (
                  <div key={n.id} className="ocp-node">
                    <button type="button" className="ocp-node-main" aria-pressed={n.id === selected} aria-label={`${n.kind} ${n.name}, ${podText(n)}`} onClick={() => setSelected(n.id === selected ? undefined : n.id)}>
                      {p.view === 'graph' && <Ring node={n} />}
                      <span className="ocp-node-name">
                        <Kind kind={n.kind} /> {n.name}
                      </span>
                      <small className="ocp-muted">{podText(n)}</small>
                      {n.connects.length > 0 && <small className="ocp-muted">→ {n.connects.join(', ')}</small>}
                    </button>
                    {n.routes[0]?.ok && (
                      <button type="button" className="ocp-open" aria-label={`Open URL of ${n.name}`} title={n.routes[0].location} onClick={() => ctx.navigate(n.routes[0].location)}>
                        ↗
                      </button>
                    )}
                    {n.builds[0]?.last && (
                      <button type="button" className="ocp-open build" aria-label={`Build ${n.builds[0].last.name}: ${n.builds[0].last.phase}`} title={`Build ${n.builds[0].last.phase}`} onClick={() => ctx.navigate(`${n.builds[0].last!.link}/logs`)}>
                        <Status tone={n.builds[0].last.tone}>{''}</Status>
                      </button>
                    )}
                  </div>
                ))}
              {app && <h2>{app}</h2>}
            </section>
          ))}
        </div>
        {node && <Panel key={node.id} ctx={ctx} node={node} onClose={() => setSelected(undefined)} />}
      </div>
    </>
  );
}

export function scaleTo(ctx: Ctx, apiPath: string, replicas: number): boolean {
  return send(ctx, 'PATCH', `${apiPath}/scale`, { spec: { replicas } });
}

function Panel({ ctx, node, onClose }: { ctx: Ctx; node: Node; onClose: () => void }) {
  const [tab, setTab] = useState<'Details' | 'Resources'>('Resources');
  const [app, setApp] = useState<string>();
  const [deleting, setDeleting] = useState(false);
  return (
    <aside className="ocp-panel" aria-label={`${node.name} details`}>
      <div className="ocp-head">
        <h2>
          <Kind kind={node.kind} /> <Link ctx={ctx} to={node.link}>{node.name}</Link>
        </h2>
        <button type="button" className="ocp-icon" aria-label="Close" onClick={onClose}>
          ✕
        </button>
      </div>
      <div className="ocp-tabs" role="tablist">
        {(['Details', 'Resources'] as const).map((t) => (
          <button key={t} type="button" role="tab" aria-selected={t === tab} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </div>
      {tab === 'Details' ? (
        <>
          <div className="ocp-scale">
            <strong>{podText(node)}</strong>
            {node.can.scale && (
              <>
                <button type="button" className="ocp-btn" aria-label="Increase the Pod count" onClick={() => scaleTo(ctx, node.apiPath, node.desired + 1)}>
                  ▲
                </button>
                <button type="button" className="ocp-btn" aria-label="Decrease the Pod count" disabled={node.desired === 0} onClick={() => scaleTo(ctx, node.apiPath, node.desired - 1)}>
                  ▼
                </button>
              </>
            )}
          </div>
          <p className="ocp-muted">{Object.entries(node.labels).map(([k, v]) => `${k}=${v}`).join(', ') || 'No labels'}</p>
          {node.can.edit && node.kind !== 'Pod' && (
            <form
              className="ocp-row"
              onSubmit={(e) => {
                e.preventDefault();
                const path = '/metadata/labels/app.kubernetes.io~1part-of';
                const value = (app ?? '').trim();
                const base = Object.keys(node.labels).length ? [] : [{ op: 'add', path: '/metadata/labels', value: {} }];
                if (send(ctx, 'PATCH', patchJson(node.apiPath), value ? [...base, { op: 'add', path, value }] : [{ op: 'remove', path }])) setApp(undefined);
              }}
            >
              <input aria-label="Application grouping" placeholder="Application grouping" value={app ?? node.app ?? ''} onChange={(e) => setApp(e.target.value)} />
              <button type="submit" className="ocp-btn" disabled={app === undefined || (!app.trim() && !node.app)}>
                Save
              </button>
            </form>
          )}
          {node.can.delete && (
            <button type="button" className="ocp-btn danger" onClick={() => setDeleting(true)}>
              Delete {node.kind}
            </button>
          )}
        </>
      ) : (
        <>
          <h3>Pods</h3>
          {node.pods.map((q) => (
            <div key={q.name} className="ocp-item">
              <Link ctx={ctx} to={q.link}>{q.name}</Link> <Status tone={q.tone}>{q.status}</Status> <Link ctx={ctx} to={`${q.link}/logs`}>View logs</Link>
            </div>
          ))}
          {!node.pods.length && <p className="ocp-muted">No Pods found for this resource.</p>}
          <PanelBuilds ctx={ctx} builds={node.builds} />
          <h3>Services</h3>
          {node.services.map((s) => (
            <div key={s.name} className="ocp-item">
              <Kind kind="Service" /> <Link ctx={ctx} to={s.link}>{s.name}</Link>
              {s.ports.map((x) => (
                <small key={x} className="ocp-muted">{x}</small>
              ))}
            </div>
          ))}
          {!node.services.length && <p className="ocp-muted">No Services found for this resource.</p>}
          <h3>Routes</h3>
          {node.routes.map((r) => (
            <div key={r.name} className="ocp-item">
              <Kind kind="Route" /> <Link ctx={ctx} to={r.link}>{r.name}</Link>
              <small>Location: {r.ok ? <Link ctx={ctx} to={r.location}>{r.location} ↗</Link> : 'Not accepted by the router'}</small>
            </div>
          ))}
          {!node.routes.length && <p className="ocp-muted">No Routes found for this resource.</p>}
        </>
      )}
      {deleting && <DeleteDialog ctx={ctx} kind={node.kind} name={node.name} apiPath={node.apiPath} onClose={() => setDeleting(false)} onDone={onClose} />}
    </aside>
  );
}

