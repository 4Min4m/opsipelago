import { useState } from 'react';
import { act, Link, type Ctx, type J } from '../forge/common';
import { at, projectApi } from './common';

interface Draft {
  key: string;
  value: string;
  type: string;
  protected: boolean;
  masked: boolean;
  isNew: boolean;
}

function Variables({ ctx }: { ctx: Ctx }) {
  const rows = ctx.p.variables as J[];
  const [edit, setEdit] = useState<Draft | null>(null);
  const [shown, setShown] = useState(false);
  const save = () => {
    if (!edit) return;
    const body = { key: edit.key.trim(), value: edit.value, variable_type: edit.type, protected: edit.protected, masked: edit.masked };
    const ok = edit.isNew ? act(ctx, 'POST', projectApi(ctx, '/variables'), body, `Variable ${body.key} has been added.`) : act(ctx, 'PUT', projectApi(ctx, `/variables/${edit.key}`), body, `Variable ${edit.key} has been updated.`);
    if (ok) setEdit(null);
  };
  const flags = (v: J) => [v.type === 'file' && 'File', v.protected && 'Protected', v.masked && 'Masked'].filter(Boolean) as string[];
  return (
    <section className="fg-box" aria-label="Variables">
      <div className="fg-box-head fg-wrap">
        <h2 className="fg-h3 fg-grow">
          Variables <span className="fg-counter">{rows.length}</span>
        </h2>
        <button type="button" className="fg-btn small" onClick={() => setShown(!shown)}>
          {shown ? 'Hide values' : 'Reveal values'}
        </button>
        <button type="button" className="fg-btn small primary" onClick={() => setEdit({ key: '', value: '', type: 'env_var', protected: true, masked: false, isNew: true })}>
          Add variable
        </button>
      </div>
      <p className="fg-pad fg-muted">Variables store information that jobs can use, like passwords and secret keys. A protected variable is only given to pipelines on protected branches and tags; a masked one is hidden in job logs.</p>
      {edit && (
        <form
          className="fg-pad fg-stack gl-line"
          aria-label={edit.isNew ? 'Add variable' : 'Edit variable'}
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <label className="fg-field">
            <span>Type</span>
            <select value={edit.type} onChange={(e) => setEdit({ ...edit, type: e.target.value })}>
              <option value="env_var">Variable (default)</option>
              <option value="file">File</option>
            </select>
            <span className="fg-muted small">{edit.type === 'file' ? 'The job gets a file with this content; the variable holds its path.' : 'The job gets the value itself.'}</span>
          </label>
          <label className="fg-check">
            <input type="checkbox" checked={edit.masked} onChange={(e) => setEdit({ ...edit, masked: e.target.checked })} />
            <span>
              Mask variable <span className="fg-muted small">Hidden in job logs. The value must be one line, without spaces, of at least 8 characters.</span>
            </span>
          </label>
          <label className="fg-check">
            <input type="checkbox" checked={edit.protected} onChange={(e) => setEdit({ ...edit, protected: e.target.checked })} />
            <span>
              Protect variable <span className="fg-muted small">Export variable to pipelines running on protected branches and tags only.</span>
            </span>
          </label>
          <label className="fg-field">
            <span>Key</span>
            <input value={edit.key} readOnly={!edit.isNew} placeholder="DEPLOY_TOKEN" onChange={(e) => setEdit({ ...edit, key: e.target.value })} />
          </label>
          <label className="fg-field">
            <span>Value</span>
            <textarea rows={4} className="fg-mono" value={edit.value} onChange={(e) => setEdit({ ...edit, value: e.target.value })} />
          </label>
          <div className="fg-row">
            <button type="submit" className="fg-btn primary">
              {edit.isNew ? 'Add variable' : 'Save changes'}
            </button>
            <button type="button" className="fg-btn" onClick={() => setEdit(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      <ul className="fg-list gl-line">
        {rows.map((v) => (
          <li key={v.key} className="fg-row fg-wrap">
            <div className="fg-grow">
              <code className="fg-strong">{v.key}</code>{' '}
              {flags(v).map((f) => (
                <span key={f} className="fg-label">
                  {f}
                </span>
              ))}
              <div className="fg-muted fg-ellipsis fg-mono small">{shown ? v.value : '*****'}</div>
            </div>
            <button type="button" className="fg-icon" aria-label={`Edit ${v.key}`} onClick={() => setEdit({ key: v.key, value: v.value, type: v.type, protected: v.protected, masked: v.masked, isNew: false })}>
              ✎
            </button>
            <button type="button" className="fg-icon danger" aria-label={`Delete ${v.key}`} onClick={() => act(ctx, 'DELETE', projectApi(ctx, `/variables/${v.key}`), undefined, `Variable ${v.key} has been deleted.`)}>
              🗑
            </button>
          </li>
        ))}
        {!rows.length && <li className="fg-row fg-muted">There are no variables yet.</li>}
      </ul>
    </section>
  );
}

function Runners({ ctx }: { ctx: Ctx }) {
  const { runners } = ctx.p;
  const row = (name: string, tags: string[], kind: string) => (
    <li key={name} className="fg-row fg-wrap">
      <span className="fg-status ok" role="img" aria-label="Online">
        ●
      </span>
      <strong>{name}</strong> <span className="fg-muted small">{kind}</span>
      <span className="fg-grow gl-taglist">
        {tags.map((t) => (
          <span key={t} className="fg-label">
            {t}
          </span>
        ))}
      </span>
    </li>
  );
  return (
    <section className="fg-box" aria-label="Runners">
      <h2 className="fg-h3 fg-pad">Runners</h2>
      <p className="fg-pad fg-muted">Runners pick up and execute CI/CD jobs. A job with tags only runs on a runner that has all of them.</p>
      <ul className="fg-list gl-line">
        {(runners.project as J[]).map((r) => row(r.name, r.tags, 'Assigned project runner'))}
        {row('saas-linux-small-amd64', runners.instance, 'Instance runner')}
      </ul>
    </section>
  );
}

function ProtectedBranches({ ctx }: { ctx: Ctx }) {
  const { p } = ctx;
  const rows = p.protected as J[];
  const [name, setName] = useState('');
  return (
    <section className="fg-box" aria-label="Protected branches">
      <h2 className="fg-h3 fg-pad">Protected branches</h2>
      <p className="fg-pad fg-muted">Only maintainers can push and merge to protected branches, nobody can force push to them or delete them, and only their pipelines get protected variables. Wildcards such as *-stable or production/* are supported.</p>
      <form
        className="fg-pad fg-row fg-wrap gl-line"
        aria-label="Protect a branch"
        onSubmit={(e) => {
          e.preventDefault();
          if (act(ctx, 'POST', projectApi(ctx, '/protected_branches'), { name }, `${name} is protected.`)) setName('');
        }}
      >
        <label className="fg-field fg-grow">
          <span>Branch or wildcard</span>
          <input list="gl-branches" value={name} placeholder="Select branch or create wildcard" onChange={(e) => setName(e.target.value)} />
          <datalist id="gl-branches">
            {(p.branches as string[]).map((b) => (
              <option key={b} value={b} />
            ))}
          </datalist>
        </label>
        <button type="submit" className="fg-btn primary" disabled={!name.trim()}>
          Protect
        </button>
      </form>
      <ul className="fg-list gl-line">
        {rows.map((r) => (
          <li key={r.name} className="fg-row fg-wrap">
            <div className="gl-name">
              <code className="fg-branch">{r.name}</code>
              {r.default && <span className="fg-label">default</span>}
              {r.wildcard && (
                <div className="fg-muted small">
                  {(r.matches as string[]).length} matching branch{(r.matches as string[]).length === 1 ? '' : 'es'}: {r.matches.join(', ') || 'none yet'}
                </div>
              )}
            </div>
            <span className="fg-muted small">Push and merge: Maintainers</span>
            <button type="button" className="fg-btn small danger" aria-label={`Unprotect ${r.name}`} onClick={() => act(ctx, 'DELETE', projectApi(ctx, `/protected_branches/${encodeURIComponent(r.name)}`), undefined, `${r.name} is no longer protected.`)}>
              Unprotect
            </button>
          </li>
        ))}
        {!rows.length && <li className="fg-row fg-muted">There are currently no protected branches.</li>}
      </ul>
    </section>
  );
}

function MergeSettings({ ctx }: { ctx: Ctx }) {
  const { p } = ctx;
  const [must, setMust] = useState<boolean>(p.mustSucceed);
  const [remove, setRemove] = useState<boolean>(p.removeSource);
  return (
    <form
      className="fg-box fg-pad fg-stack"
      aria-label="Merge requests"
      onSubmit={(e) => {
        e.preventDefault();
        act(ctx, 'PUT', projectApi(ctx), { only_allow_merge_if_pipeline_succeeds: must, remove_source_branch_after_merge: remove }, 'Project was successfully updated.');
      }}
    >
      <h2 className="fg-h3">Merge requests</h2>
      <fieldset className="gl-fieldset">
        <legend>Merge options</legend>
        <label className="fg-check">
          <input type="checkbox" checked={remove} onChange={(e) => setRemove(e.target.checked)} />
          <span>
            Enable “Delete source branch” option by default <span className="fg-muted small">Existing merge requests and protected branches are not affected.</span>
          </span>
        </label>
      </fieldset>
      <fieldset className="gl-fieldset">
        <legend>Merge checks</legend>
        <label className="fg-check">
          <input type="checkbox" checked={must} onChange={(e) => setMust(e.target.checked)} />
          <span>
            Pipelines must succeed <span className="fg-muted small">Merge requests can’t be merged if the latest pipeline did not succeed or is still running, or if there is none.</span>
          </span>
        </label>
      </fieldset>
      <div className="fg-row">
        <button type="submit" className="fg-btn primary">
          Save changes
        </button>
      </div>
    </form>
  );
}

export function Settings({ ctx }: { ctx: Ctx }) {
  const { p } = ctx;
  return (
    <div className="fg-settings">
      <nav className="fg-settings-nav" aria-label="Settings">
        {[
          ['ci_cd', 'CI/CD'],
          ['repository', 'Repository'],
          ['merge_requests', 'Merge requests'],
        ].map(([id, label]) => (
          <Link key={id} ctx={ctx} to={at(ctx, `settings/${id}`)} className={`fg-nav-item${p.section === id ? ' active' : ''}`}>
            {label}
          </Link>
        ))}
      </nav>
      <div className="fg-grow fg-stack">
        {p.section === 'ci_cd' && (
          <>
            <h1 className="fg-h2">CI/CD settings</h1>
            <Variables ctx={ctx} />
            <Runners ctx={ctx} />
          </>
        )}
        {p.section === 'repository' && (
          <>
            <h1 className="fg-h2">Repository settings</h1>
            <ProtectedBranches ctx={ctx} />
          </>
        )}
        {p.section === 'merge_requests' && (
          <>
            <h1 className="fg-h2">Merge request settings</h1>
            <MergeSettings ctx={ctx} />
          </>
        )}
      </div>
    </div>
  );
}
