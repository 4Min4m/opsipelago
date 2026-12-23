import { useState } from 'react';
import { Alert, Card, Events, Link, PairList, Status, Table, type Ctx, type Row, type Tone } from './common';

export function Overview({ ctx }: { ctx: Ctx }) {
  const p = ctx.p;
  return (
    <>
      <h1>Overview</h1>
      <div className="ocp-cols">
        <Card title="Details">
          <PairList pairs={p.details} />
          <Link ctx={ctx} to="/settings/cluster">View settings</Link>
        </Card>
        <div>
          <Card title="Status">
            <ul className="ocp-plain">
              {(p.status as { label: string; tone: Tone; text: string; link?: string }[]).map((s) => (
                <li key={s.label}>
                  <Status tone={s.tone}>
                    <Link ctx={ctx} to={s.link}>{s.label}</Link>
                  </Status>{' '}
                  <span className="ocp-muted">{s.text}</span>
                </li>
              ))}
            </ul>
            {(p.alerts as string[]).map((a) => (
              <Alert key={a} tone="warn" title={a} />
            ))}
          </Card>
          <Card title="Cluster inventory">
            <ul className="ocp-plain">
              {(p.inventory as { label: string; count: number; bad: number; waiting?: number; link: string }[]).map((i) => (
                <li key={i.label}>
                  <Link ctx={ctx} to={i.link}>{`${i.count} ${i.label}`}</Link> {i.bad > 0 && <Status tone="error">{i.bad}</Status>} {!!i.waiting && <Status tone="warn">{i.waiting}</Status>}
                </li>
              ))}
            </ul>
          </Card>
        </div>
        <Card title="Activity">
          <Events ctx={ctx} events={p.events} />
        </Card>
      </div>
    </>
  );
}

const FORM: Record<string, string> = { route: 'routes/~new', rolebinding: 'rolebindings/~new' };

export function List({ ctx, onCreateProject }: { ctx: Ctx; onCreateProject: () => void }) {
  const p = ctx.p;
  const [filter, setFilter] = useState('');
  const rows = (p.rows as Row[]).filter((r) => r.name.includes(filter.trim()));
  const single = p.kind === 'NetworkPolicy' ? p.kind : p.title.replace(/ies$/, 'y').replace(/s$/, '');
  const create = () => {
    if (p.form === 'project') return onCreateProject();
    if (p.namespaced && !p.scope) return ctx.notify('Select a project first.');
    ctx.navigate(p.namespaced ? `/k8s/ns/${p.scope}/${FORM[p.form] ?? 'import'}` : '/k8s/all-namespaces/import');
  };
  return (
    <>
      <div className="ocp-head">
        <h1>{p.title}</h1>
        {p.create && (
          <button type="button" className="ocp-btn primary" onClick={create}>
            Create {single}
          </button>
        )}
      </div>
      <div className="ocp-row">
        <input aria-label="Search by name" placeholder="Search by name…" value={filter} onChange={(e) => setFilter(e.target.value)} spellCheck={false} autoCapitalize="off" />
        {p.hidden > 0 && (
          <label className="ocp-check">
            <input type="checkbox" checked={!!p.showAll} onChange={() => ctx.navigate(p.path + (p.showAll ? '' : '?platform=1'))} /> Show default projects
          </label>
        )}
      </div>
      <Table ctx={ctx} head={p.head} rows={rows} kind={p.kind} empty={`No ${p.title} found`} />
    </>
  );
}

export function EventsPage({ ctx }: { ctx: Ctx }) {
  const [type, setType] = useState('');
  return (
    <>
      <h1>Events</h1>
      <div className="ocp-row">
        <select aria-label="Event type" value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">All types</option>
          <option>Normal</option>
          <option>Warning</option>
        </select>
      </div>
      <Events ctx={ctx} events={ctx.p.events.filter((e: { type: string }) => !type || e.type === type)} />
    </>
  );
}

export function Settings({ ctx }: { ctx: Ctx }) {
  const p = ctx.p;
  const tab = (id: string, text: string) => (
    <button type="button" role="tab" aria-selected={p.tab === id} onClick={() => ctx.navigate(id === 'details' ? '/settings/cluster' : `/settings/cluster/${id}`)}>
      {text}
    </button>
  );
  return (
    <>
      <h1>Cluster Settings</h1>
      <div className="ocp-tabs" role="tablist">
        {tab('details', 'Details')}
        {tab('clusteroperators', 'ClusterOperators')}
      </div>
      {p.tab === 'clusteroperators' ? (
        <Table ctx={ctx} head={p.head} rows={p.rows} kind="ClusterOperator" empty="No ClusterOperators found" />
      ) : (
        <>
          <Card title={`Current version ${p.version}`}>
            <PairList pairs={[['Channel', p.channel], ['Cluster ID', p.clusterID]]} />
          </Card>
          <Card title="Conditions">
            <Conditions rows={p.conditions} />
          </Card>
          <Card title="Update history">
            <Grid head={['Version', 'State', 'Started', 'Completed']} rows={p.history} />
          </Card>
        </>
      )}
    </>
  );
}

export function Grid({ head, rows }: { head: string[]; rows: string[][] }) {
  return (
    <div className="ocp-table-wrap">
      <table className="ocp-table">
        <thead>
          <tr>
            {head.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j}>{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Conditions({ rows }: { rows: { type: string; status: string; reason?: string; message?: string }[] }) {
  return rows.length ? <Grid head={['Type', 'Status', 'Reason', 'Message']} rows={rows.map((c) => [c.type, c.status, c.reason || '-', c.message || '-'])} /> : <p className="ocp-empty">No conditions found</p>;
}

/** Pages with a message only. */
export function Simple({ ctx }: { ctx: Ctx }) {
  const p = ctx.p;
  if (p.page === 'restricted')
    return (
      <div className="ocp-center">
        <h1>Restricted access</h1>
        <p>You don't have access to this section due to cluster policy</p>
        <Alert tone="error" title="Error details">{p.details}</Alert>
      </div>
    );
  if (p.page === 'not-here')
    return (
      <div className="ocp-center">
        <h1>{p.title}</h1>
        <Alert tone="info" title="Not simulated">{p.what}</Alert>
      </div>
    );
  if (p.page === 'tools')
    return (
      <>
        <h1>Command Line Tools</h1>
        <Card title="oc - OpenShift Command Line Interface (CLI)">
          <p>With the OpenShift command line interface, you can create applications and manage OpenShift projects from a terminal. It is already installed in the terminal of this simulator.</p>
          <Link ctx={ctx} to={p.tokenUrl}>Copy login command</Link>
        </Card>
      </>
    );
  return (
    <div className="ocp-center">
      <h1>404: Page Not Found</h1>
      <p>{p.missing ?? "We couldn't find that page."}</p>
      <button type="button" className="ocp-btn primary" onClick={() => ctx.navigate('/')}>
        Return to homepage
      </button>
    </div>
  );
}
