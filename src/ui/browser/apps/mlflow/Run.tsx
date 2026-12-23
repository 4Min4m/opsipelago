import { useState } from 'react';
import { ago, Description, Dialog, duration, Link, num, stamp, Tags, type Ctx, type RunRow } from './common';

/** A run: Overview (details, description, params, metrics, tags, registered models) and Artifacts (tree, preview, register). */
export function Run({ ctx }: { ctx: Ctx }) {
  const { p, go } = ctx;
  const e = p.experiment;
  const r = p.run as RunRow & { artifactUri: string; description: string };
  const base = `/experiments/${e.id}/runs/${r.id}`;
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(r.name);
  const ok = (res: { ok: boolean; error?: string }, done?: string) => {
    if (!res.ok) {
      ctx.notify(res.error ?? 'Request failed');
      return false;
    }
    if (done) ctx.notify(done, 'success');
    go(ctx.route);
    return true;
  };
  return (
    <>
      <nav className="mf-crumbs" aria-label="Breadcrumbs">
        <Link onClick={() => go(`/experiments/${e.id}`)}>{e.name}</Link>
        <span aria-hidden>›</span>
      </nav>
      <div className="mf-head mf-row">
        <h1>{r.name}</h1>
        {r.lifecycle === 'deleted' && <span className="mf-badge">Deleted</span>}
        <span className="mf-spacer" />
        <button
          type="button"
          className="mf-btn"
          onClick={() => {
            setName(r.name);
            setRenaming(true);
          }}
        >
          Rename
        </button>
      </div>
      {renaming && (
        <Dialog title="Rename run" ok="Save" disabled={!name.trim()} onClose={() => setRenaming(false)} onOk={() => ok(ctx.call('POST', 'runs/update', { run_id: r.id, run_name: name.trim() }), 'Run renamed.') && setRenaming(false)}>
          <label className="mf-field">
            New run name
            <input value={name} autoFocus spellCheck={false} autoCapitalize="off" onChange={(ev) => setName(ev.target.value)} />
          </label>
        </Dialog>
      )}
      <div className="mf-tabs" role="tablist" aria-label="Run">
        <button type="button" role="tab" aria-selected={p.tab === 'overview'} onClick={() => go(base)}>
          Overview
        </button>
        <button type="button" role="tab" aria-selected={p.tab === 'artifacts'} onClick={() => go(`${base}/artifacts`)}>
          Artifacts
        </button>
      </div>
      {p.tab === 'artifacts' ? <Artifacts ctx={ctx} base={base} /> : (
        <div role="tabpanel" aria-label="Overview">
          <Description what={r.name} text={r.description} onSave={(t) => ok(ctx.call('POST', 'runs/set-tag', { run_id: r.id, key: 'mlflow.note.content', value: t }), 'Description saved.')} />
          <section className="mf-section" aria-label="Details">
            <h3>Details</h3>
            <dl className="mf-details">
              <dt>Created at</dt>
              <dd title={stamp(r.created)}>{ago(p.now, r.created)}</dd>
              <dt>Created by</dt>
              <dd>{r.user}</dd>
              <dt>Experiment ID</dt>
              <dd>
                <code>{e.id}</code>
              </dd>
              <dt>Status</dt>
              <dd>
                <span className={`mf-dot ${r.status.toLowerCase()}`} aria-hidden /> {r.status === 'FINISHED' ? 'Finished' : r.status}
              </dd>
              <dt>Run ID</dt>
              <dd>
                <code>{r.id}</code>
              </dd>
              <dt>Duration</dt>
              <dd>{duration(r.duration)}</dd>
              <dt>Source</dt>
              <dd>
                <code>{r.source}</code>
              </dd>
              <dt>Registered models</dt>
              <dd>
                {r.models.length
                  ? r.models.map((m) => (
                      <Link key={`${m.name}${m.version}`} onClick={() => go(`/models/${encodeURIComponent(m.name)}/versions/${m.version}`)}>
                        {m.name} v{m.version}
                      </Link>
                    ))
                  : '—'}
              </dd>
            </dl>
          </section>
          <div className="mf-two">
            <section className="mf-section" aria-label="Parameters">
              <h3>Parameters ({Object.keys(r.params).length})</h3>
              <KeyTable rows={Object.entries(r.params)} head={['Parameter', 'Value']} empty="No parameters recorded" />
            </section>
            <section className="mf-section" aria-label="Metrics">
              <h3>Metrics ({Object.keys(r.metrics).length})</h3>
              <KeyTable rows={Object.entries(r.metrics).map(([k, v]) => [k, num(v)])} head={['Metric', 'Value']} empty="No metrics recorded" />
            </section>
          </div>
          <section className="mf-section" aria-label="Tags">
            <h3>Tags</h3>
            <Tags what={r.name} tags={r.tags} onAdd={(k, v) => ok(ctx.call('POST', 'runs/set-tag', { run_id: r.id, key: k, value: v }), `Tag ${k} saved.`)} onRemove={(k) => ok(ctx.call('POST', 'runs/delete-tag', { run_id: r.id, key: k }))} />
          </section>
        </div>
      )}
    </>
  );
}

function KeyTable({ rows, head, empty }: { rows: [string, string][]; head: [string, string]; empty: string }) {
  if (!rows.length) return <p className="mf-muted">{empty}</p>;
  return (
    <table className="mf-table mf-kv">
      <thead>
        <tr>
          <th scope="col">{head[0]}</th>
          <th scope="col">{head[1]}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([k, v]) => (
          <tr key={k}>
            <th scope="row">{k}</th>
            <td>{v}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** The artifact tree (folders open on the selected path), a preview, and "Register model" for a logged model. */
function Artifacts({ ctx, base }: { ctx: Ctx; base: string }) {
  const { p, go } = ctx;
  const paths = p.artifacts as string[];
  const sel = p.selected as string;
  const r = p.run as RunRow & { artifactUri: string };
  const dirs = [...new Set(paths.flatMap((x) => x.split('/').slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join('/'))))];
  const entries = [...dirs.map((d) => ({ path: d, dir: true })), ...paths.map((x) => ({ path: x, dir: false }))].sort((a, b) => a.path.localeCompare(b.path));
  const visible = entries.filter((x) => {
    const parent = x.path.split('/').slice(0, -1).join('/');
    return !parent || sel === parent || sel.startsWith(parent + '/');
  });
  const [registering, setRegistering] = useState(false);
  return (
    <div className="mf-artifacts" role="tabpanel" aria-label="Artifacts">
      <ul className="mf-tree" aria-label="Artifact files">
        {!paths.length && <li className="mf-muted">No artifacts recorded</li>}
        {visible.map((x) => (
          <li key={x.path} style={{ paddingLeft: `${(x.path.split('/').length - 1) * 16}px` }}>
            <button type="button" className={`mf-tree-item${sel === x.path ? ' current' : ''}`} aria-current={sel === x.path ? 'true' : undefined} onClick={() => go(`${base}/artifacts/${x.path}`)}>
              <span aria-hidden>{x.dir ? (sel === x.path || sel.startsWith(x.path + '/') ? '▾ 📂' : '▸ 📁') : '📄'}</span> {x.path.split('/').pop()}
            </button>
          </li>
        ))}
      </ul>
      <div className="mf-preview">
        {!sel ? (
          <p className="mf-muted">Select a file to preview.</p>
        ) : (
          <>
            <p className="mf-muted small">
              Full Path: <code>{`${r.artifactUri}/${sel}`}</code>
            </p>
            {p.selectedIsModel && (
              <div className="mf-model-box">
                <p>
                  <strong>MLflow Model</strong> — this folder holds a logged model. Register it to give it a version in the Model Registry.
                </p>
                <button type="button" className="mf-btn primary" onClick={() => setRegistering(true)}>
                  Register model
                </button>
                <p className="mf-muted small">
                  Or in Python: <code>{`mlflow.register_model("runs:/${r.id}/${sel}", "<name>")`}</code>
                </p>
              </div>
            )}
            {p.preview === null && <p className="mf-muted">Preview is not available for binary files.</p>}
            {typeof p.preview === 'string' && <pre className="mf-code" tabIndex={0} aria-label={`Contents of ${sel}`}>{p.preview}</pre>}
          </>
        )}
      </div>
      {registering && <Register ctx={ctx} path={sel} onClose={() => setRegistering(false)} />}
    </div>
  );
}

const NEW = '__new__';

function Register({ ctx, path, onClose }: { ctx: Ctx; path: string; onClose: () => void }) {
  const { p } = ctx;
  const models = p.models as string[];
  const [model, setModel] = useState(models[0] ?? NEW);
  const [name, setName] = useState('');
  const target = model === NEW ? name.trim() : model;
  const register = () => {
    if (model === NEW) {
      const c = ctx.call('POST', 'registered-models/create', { name: target });
      if (!c.ok) return ctx.notify(c.error ?? 'Request failed');
    }
    const v = ctx.call('POST', 'model-versions/create', { name: target, run_id: p.run.id, source: `mlflow-artifacts:/${p.experiment.id}/${p.run.id}/artifacts/${path}` });
    if (!v.ok) return ctx.notify(v.error ?? 'Request failed');
    const version = (v.data as { model_version?: { version?: string } })?.model_version?.version;
    ctx.notify(`Registered ${target}, version ${version}.`, 'success');
    onClose();
    ctx.go(ctx.route);
  };
  return (
    <Dialog title="Register model" ok="Register" disabled={!target} onClose={onClose} onOk={register}>
      <label className="mf-field">
        Model
        <select value={model} onChange={(ev) => setModel(ev.target.value)}>
          {models.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
          <option value={NEW}>+ Create New Model</option>
        </select>
      </label>
      {model === NEW && (
        <label className="mf-field">
          Model Name
          <input value={name} autoFocus spellCheck={false} autoCapitalize="off" onChange={(ev) => setName(ev.target.value)} />
        </label>
      )}
    </Dialog>
  );
}
