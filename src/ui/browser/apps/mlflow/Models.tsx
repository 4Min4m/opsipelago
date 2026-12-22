import { useState } from 'react';
import { ago, Description, Dialog, Link, stamp, Tags, type Ctx } from './common';

interface Version {
  version: number;
  registeredAt: number;
  createdBy: string;
  description: string;
  tags: Record<string, string>;
  aliases: string[];
  source: string;
  run: { id: string; name: string; experimentId: string } | null;
}

const ALIAS = /^[A-Za-z0-9_-]{1,255}$/;

function AliasChips({ aliases }: { aliases: string[] }) {
  return (
    <>
      {aliases.map((a) => (
        <span className="mf-alias" key={a}>
          @ {a}
        </span>
      ))}
    </>
  );
}

/** The Model Registry: every registered model, with its latest version and aliases. */
export function Models({ ctx }: { ctx: Ctx }) {
  const { p, go } = ctx;
  const [search, setSearch] = useState<string>(p.search);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  type M = { name: string; latestVersion: number | null; aliases: { alias: string; version: number }[]; lastModified: number; tags: Record<string, string> };
  return (
    <>
      <div className="mf-head mf-row">
        <h1>Registered Models</h1>
        <span className="mf-spacer" />
        <button type="button" className="mf-btn primary" onClick={() => setCreating(true)}>
          Create Model
        </button>
      </div>
      <p className="mf-muted small">Share and manage machine learning models: versions, aliases such as @champion, and tags.</p>
      <form
        className="mf-toolbar"
        role="search"
        onSubmit={(ev) => {
          ev.preventDefault();
          go(search.trim() ? `/models?searchInput=${encodeURIComponent(search.trim())}` : '/models');
        }}
      >
        <input className="mf-search" aria-label="Search models" placeholder="Filter registered models by name or tags" value={search} spellCheck={false} autoCapitalize="off" onChange={(ev) => setSearch(ev.target.value)} />
        <button type="submit" className="mf-btn">
          Search
        </button>
      </form>
      {!(p.models as M[]).length ? (
        <div className="mf-empty">{p.search ? 'No models match the filter.' : 'No models registered yet. Register a run’s model from its Artifacts tab.'}</div>
      ) : (
        <div className="mf-table-wrap">
          <table className="mf-table">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Latest version</th>
                <th scope="col">Aliased versions</th>
                <th scope="col">Last modified</th>
                <th scope="col">Tags</th>
              </tr>
            </thead>
            <tbody>
              {(p.models as M[]).map((m) => (
                <tr key={m.name}>
                  <th scope="row">
                    <Link onClick={() => go(`/models/${encodeURIComponent(m.name)}`)}>{m.name}</Link>
                  </th>
                  <td>{m.latestVersion ? <Link onClick={() => go(`/models/${encodeURIComponent(m.name)}/versions/${m.latestVersion}`)}>Version {m.latestVersion}</Link> : '—'}</td>
                  <td>
                    {m.aliases.length
                      ? m.aliases.map((a) => (
                          <span key={a.alias} className="mf-nowrap">
                            <span className="mf-alias">@ {a.alias}</span> : v{a.version}{' '}
                          </span>
                        ))
                      : '—'}
                  </td>
                  <td title={stamp(m.lastModified)}>{ago(p.now, m.lastModified)}</td>
                  <td>
                    {Object.entries(m.tags).map(([k, v]) => (
                      <code key={k} className="mf-chip">
                        {k}: {v}
                      </code>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {creating && (
        <Dialog
          title="Create Model"
          ok="Create"
          disabled={!name.trim()}
          onClose={() => setCreating(false)}
          onOk={() => {
            const r = ctx.call('POST', 'registered-models/create', { name: name.trim() });
            if (!r.ok) return ctx.notify(r.error ?? 'Request failed');
            setCreating(false);
            go(`/models/${encodeURIComponent(name.trim())}`);
          }}
        >
          <label className="mf-field">
            Model name
            <input value={name} autoFocus spellCheck={false} autoCapitalize="off" onChange={(ev) => setName(ev.target.value)} />
          </label>
        </Dialog>
      )}
    </>
  );
}

const result = (ctx: Ctx, r: { ok: boolean; error?: string }, done?: string) => {
  if (!r.ok) {
    ctx.notify(r.error ?? 'Request failed');
    return false;
  }
  if (done) ctx.notify(done, 'success');
  ctx.go(ctx.route);
  return true;
};

/** A registered model: description, tags, and its versions with their aliases. */
export function Model({ ctx }: { ctx: Ctx }) {
  const { p, go } = ctx;
  const m = p.model;
  const versions = p.versions as Version[];
  return (
    <>
      <nav className="mf-crumbs" aria-label="Breadcrumbs">
        <Link onClick={() => go('/models')}>Registered Models</Link>
        <span aria-hidden>›</span>
      </nav>
      <div className="mf-head">
        <h1>{m.name}</h1>
        <p className="mf-muted small">
          Created {ago(p.now, m.created)} · Last modified {ago(p.now, m.lastModified)}
        </p>
      </div>
      <Description what={m.name} text={m.description} onSave={(t) => result(ctx, ctx.call('PATCH', 'registered-models/update', { name: m.name, description: t }), 'Description saved.')} />
      <section className="mf-section" aria-label="Tags">
        <h3>Tags</h3>
        <Tags what={m.name} tags={m.tags} onAdd={(k, v) => result(ctx, ctx.call('POST', 'registered-models/set-tag', { name: m.name, key: k, value: v }), `Tag ${k} saved.`)} onRemove={(k) => result(ctx, ctx.call('DELETE', 'registered-models/delete-tag', { name: m.name, key: k }))} />
      </section>
      <section className="mf-section" aria-label="Versions">
        <h3>Versions</h3>
        {!versions.length ? (
          <p className="mf-muted">No versions. Register a run’s model from its Artifacts tab.</p>
        ) : (
          <div className="mf-table-wrap">
            <table className="mf-table">
              <thead>
                <tr>
                  <th scope="col">Version</th>
                  <th scope="col">Registered at</th>
                  <th scope="col">Created by</th>
                  <th scope="col">Tags</th>
                  <th scope="col">Aliases</th>
                  <th scope="col">Description</th>
                </tr>
              </thead>
              <tbody>
                {versions.map((v) => (
                  <tr key={v.version}>
                    <th scope="row">
                      <Link onClick={() => go(`/models/${encodeURIComponent(m.name)}/versions/${v.version}`)}>Version {v.version}</Link>
                    </th>
                    <td title={stamp(v.registeredAt)}>{ago(p.now, v.registeredAt)}</td>
                    <td>{v.createdBy}</td>
                    <td>
                      {Object.entries(v.tags).map(([k, val]) => (
                        <code key={k} className="mf-chip">
                          {k}: {val}
                        </code>
                      ))}
                    </td>
                    <td>
                      <AliasChips aliases={v.aliases} />
                    </td>
                    <td>{v.description}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

/** One model version: its aliases (add, move, remove), tags, description and the run it came from. */
export function Version({ ctx }: { ctx: Ctx }) {
  const { p, go } = ctx;
  const m = p.model as { name: string; aliases: Record<string, number> };
  const v = p.version as Version;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<string[]>(v.aliases);
  const [alias, setAlias] = useState('');
  const moving = draft.filter((a) => !v.aliases.includes(a) && m.aliases[a] !== undefined && m.aliases[a] !== v.version);
  const saveAliases = () => {
    for (const a of v.aliases.filter((x) => !draft.includes(x))) {
      const r = ctx.call('DELETE', 'registered-models/alias', { name: m.name, alias: a });
      if (!r.ok) return ctx.notify(r.error ?? 'Request failed');
    }
    for (const a of draft.filter((x) => !v.aliases.includes(x))) {
      const r = ctx.call('POST', 'registered-models/alias', { name: m.name, alias: a, version: String(v.version) });
      if (!r.ok) return ctx.notify(r.error ?? 'Request failed');
    }
    setEditing(false);
    result(ctx, { ok: true }, 'Aliases saved.');
  };
  const addAlias = () => {
    const a = alias.trim();
    if (!a) return;
    if (!ALIAS.test(a)) return ctx.notify('An alias may use letters, numbers, - and _ only.');
    if (/^v\d+$/i.test(a) || a.toLowerCase() === 'latest') return ctx.notify(`'${a}' is reserved and can't be used as an alias.`);
    if (!draft.includes(a)) setDraft([...draft, a]);
    setAlias('');
  };
  return (
    <>
      <nav className="mf-crumbs" aria-label="Breadcrumbs">
        <Link onClick={() => go('/models')}>Registered Models</Link>
        <span aria-hidden>›</span>
        <Link onClick={() => go(`/models/${encodeURIComponent(m.name)}`)}>{m.name}</Link>
        <span aria-hidden>›</span>
      </nav>
      <div className="mf-head">
        <h1>Version {v.version}</h1>
      </div>
      <section className="mf-section" aria-label="Details">
        <dl className="mf-details">
          <dt>Registered At</dt>
          <dd>{stamp(v.registeredAt)}</dd>
          <dt>Creator</dt>
          <dd>{v.createdBy}</dd>
          <dt>Source Run</dt>
          <dd>{v.run ? <Link onClick={() => go(`/experiments/${v.run!.experimentId}/runs/${v.run!.id}`)}>{v.run.name}</Link> : '—'}</dd>
          <dt>Aliases</dt>
          <dd className="mf-row">
            <AliasChips aliases={v.aliases} />
            {!v.aliases.length && <span className="mf-muted">None</span>}
            <button
              type="button"
              className="mf-btn small"
              onClick={() => {
                setDraft(v.aliases);
                setEditing(true);
              }}
            >
              {v.aliases.length ? 'Edit aliases' : 'Add alias'}
            </button>
          </dd>
        </dl>
        <p className="mf-muted small">
          Load it by alias: <code>{`models:/${m.name}@${v.aliases[0] ?? 'champion'}`}</code> · by version: <code>{`models:/${m.name}/${v.version}`}</code>
        </p>
      </section>
      {editing && (
        <Dialog title={`Add/Edit alias for model version ${v.version}`} ok="Save aliases" onClose={() => setEditing(false)} onOk={saveAliases}>
          <p className="mf-muted small">Aliases are named references to one version. An alias can point at only one version, so adding one that another version has moves it here.</p>
          <div className="mf-row">
            {draft.map((a) => (
              <span className="mf-alias" key={a}>
                @ {a}
                <button type="button" aria-label={`Remove alias ${a}`} onClick={() => setDraft(draft.filter((x) => x !== a))}>
                  ×
                </button>
              </span>
            ))}
          </div>
          <div className="mf-row">
            <input
              aria-label="New alias"
              placeholder="champion"
              value={alias}
              spellCheck={false}
              autoCapitalize="off"
              onChange={(ev) => setAlias(ev.target.value)}
              onKeyDown={(ev) => {
                if (ev.key === 'Enter') {
                  ev.preventDefault();
                  addAlias();
                }
              }}
            />
            <button type="button" className="mf-btn" onClick={addAlias}>
              Add
            </button>
          </div>
          {moving.map((a) => (
            <p key={a} className="mf-warn" role="status">
              The “{a}” alias is also being used by version {m.aliases[a]}. Adding it to this version will remove it from version {m.aliases[a]}.
            </p>
          ))}
        </Dialog>
      )}
      <Description what={`version ${v.version}`} text={v.description} onSave={(t) => result(ctx, ctx.call('PATCH', 'model-versions/update', { name: m.name, version: String(v.version), description: t }), 'Description saved.')} />
      <section className="mf-section" aria-label="Tags">
        <h3>Tags</h3>
        <Tags what={`version ${v.version}`} tags={v.tags} onAdd={(k, val) => result(ctx, ctx.call('POST', 'model-versions/set-tag', { name: m.name, version: String(v.version), key: k, value: val }), `Tag ${k} saved.`)} onRemove={(k) => result(ctx, ctx.call('DELETE', 'model-versions/delete-tag', { name: m.name, version: String(v.version), key: k }))} />
      </section>
      <section className="mf-section" aria-label="Source">
        <h3>Source</h3>
        <code className="mf-break">{v.source}</code>
      </section>
    </>
  );
}
