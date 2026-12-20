import { useState } from 'react';
import { ago, duration, jobHref, Link, Notice, Status, submit, Title, type Ctx } from './common';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

const last = (ctx: Ctx, l: { number: number; at: number; href: string } | null) =>
  l ? (
    <>
      {ago(ctx.p, l.at)}{' '}
      <Link ctx={ctx} to={l.href}>
        #{l.number}
      </Link>
    </>
  ) : (
    <span className="jk-muted">N/A</span>
  );

/** The dashboard: every job with its status, last success, last failure and last duration. */
export function Dashboard({ ctx }: { ctx: Ctx }) {
  const jobs = ctx.p.jobs as Any[];
  if (!jobs.length)
    return (
      <div className="jk-empty">
        <h1>Welcome to Jenkins!</h1>
        <p>This page is where your Jenkins jobs will be displayed. To get started, set up a pipeline.</p>
        {ctx.p.user?.admin && (
          <button type="button" className="jk-btn primary" onClick={() => ctx.navigate('/view/all/newJob')}>
            Create a job
          </button>
        )}
      </div>
    );
  return (
    <>
      <div className="jk-tabs" role="tablist" aria-label="Views">
        <span role="tab" aria-selected="true" className="active">
          All
        </span>
      </div>
      <div className="jk-scroll">
        <table className="jk-table">
          <thead>
            <tr>
              <th scope="col">S</th>
              <th scope="col">Name</th>
              <th scope="col">Last Success</th>
              <th scope="col">Last Failure</th>
              <th scope="col">Last Duration</th>
            </tr>
          </thead>
          <tbody>
            {jobs.map((j) => (
              <tr key={j.name}>
                <td>
                  <Status of={j.color} building={j.building} />
                </td>
                <td>
                  <Link ctx={ctx} to={j.href} className="strong">
                    {j.name}
                  </Link>
                  {j.type === 'multibranch' && <span className="jk-muted small"> · {j.branches} branch{j.branches === 1 ? '' : 'es'} and pull requests</span>}
                </td>
                <td>{j.type === 'multibranch' ? <span className="jk-muted">—</span> : last(ctx, j.lastSuccess)}</td>
                <td>{j.type === 'multibranch' ? <span className="jk-muted">—</span> : last(ctx, j.lastFailure)}</td>
                <td>{j.lastDurationMs === null ? <span className="jk-muted">N/A</span> : duration(j.lastDurationMs)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

const STAGE_CLASS: Record<string, string> = { SUCCESS: 'ok', FAILED: 'bad', UNSTABLE: 'warn', ABORTED: 'aborted', SKIPPED: 'skipped', NOT_EXECUTED: 'skipped', IN_PROGRESS: 'running' };
const STAGE_LABEL: Record<string, string> = { SUCCESS: 'Success', FAILED: 'Failed', UNSTABLE: 'Unstable', ABORTED: 'Aborted', SKIPPED: 'Skipped', NOT_EXECUTED: 'Not executed', IN_PROGRESS: 'In progress' };

/** The stage view: one row per build, one column per stage, each cell coloured by the stage's result. */
function StageView({ ctx, view }: { ctx: Ctx; view: { stages: string[]; rows: Any[] } }) {
  if (!view.rows.length) return <p className="jk-muted">No data available. This Pipeline has not yet run.</p>;
  if (!view.stages.length) return <p className="jk-muted">No stages ran yet (the last build stopped before its first stage: open its console output).</p>;
  return (
    <div className="jk-scroll">
      <table className="jk-stages">
        <caption className="jk-sr">Stage View: the last builds and the result of each stage</caption>
        <thead>
          <tr>
            <th scope="col">Build</th>
            {view.stages.map((s) => (
              <th key={s} scope="col">
                {s}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {view.rows.map((r) => (
            <tr key={r.number}>
              <th scope="row">
                <Link ctx={ctx} to={r.href}>
                  #{r.number}
                </Link>
                <span className="jk-muted small">{r.waiting ? 'Waiting for an executor' : `${ago(ctx.p, r.startedAt)} ago`}</span>
              </th>
              {r.cells.map((c: Any, i: number) =>
                c ? (
                  <td key={i} className={`jk-cell ${STAGE_CLASS[c.status] ?? ''}`}>
                    <button type="button" onClick={() => ctx.navigate(c.href)} aria-label={`${view.stages[i]}, build ${r.number}: ${STAGE_LABEL[c.status] ?? c.status}, ${duration(c.durationMs)}. Open the log`}>
                      <span>{c.status === 'SKIPPED' || c.status === 'NOT_EXECUTED' ? '—' : duration(c.durationMs)}</span>
                      <small>{STAGE_LABEL[c.status] ?? c.status}</small>
                    </button>
                  </td>
                ) : (
                  <td key={i} className="jk-cell empty" />
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function BuildHistory({ ctx, builds }: { ctx: Ctx; builds: Any[] }) {
  return (
    <section className="jk-panel" aria-label="Build history">
      <h2>Builds</h2>
      {!builds.length ? (
        <p className="jk-muted small">No builds</p>
      ) : (
        <ul className="jk-history">
          {builds.map((b) => (
            <li key={b.number}>
              <Status of={b.result} building={b.building} size="s" />
              <Link ctx={ctx} to={b.href} className="strong">
                #{b.number}
              </Link>
              <span className="jk-muted small">{b.waiting ? 'pending' : `${ago(ctx.p, b.startedAt)} ago`}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** A pipeline job (or a branch of a multibranch project): stage view, permalinks and build history. */
export function Job({ ctx }: { ctx: Ctx }) {
  const job = ctx.p.job as Any;
  const builds = ctx.p.builds as Any[];
  const done = builds.filter((b) => !b.building);
  const link = (label: string, b: Any) =>
    b && (
      <li key={label}>
        <Link ctx={ctx} to={b.href}>
          {label} (#{b.number}), {ago(ctx.p, b.startedAt + b.durationMs)} ago
        </Link>
      </li>
    );
  return (
    <div className="jk-job">
      <div className="jk-job-main">
        <Title status={job.color} building={job.building}>
          {job.branchOf ? `${job.source?.pr ? job.source.pr.title : job.name}` : job.name}
        </Title>
        {job.branchOf && (
          <p className="jk-muted">
            {job.source?.pr ? `Pull request #${job.source.pr.number}: ${job.source.pr.head} → ${job.source.pr.base}` : `Branch ${job.source?.branch ?? job.name}`} of {job.branchOf}
          </p>
        )}
        {job.description && <p>{job.description}</p>}
        {job.disabled && (
          <Notice kind="warning">
            This project is currently disabled.{' '}
            {ctx.p.user?.admin && (
              <button type="button" className="jk-btn" onClick={() => submit(ctx, 'POST', `${jobHref(ctx)}enable`)}>
                Enable
              </button>
            )}
          </Notice>
        )}
        {!job.definition && !job.branchOf && <Notice kind="warning">This pipeline has no definition yet: open Configure and write a Pipeline script or point it at a Jenkinsfile in Git.</Notice>}
        <h2 className="jk-h2">Stage View</h2>
        <StageView ctx={ctx} view={ctx.p.stageView} />
        <h2 className="jk-h2">Permalinks</h2>
        {done.length ? (
          <ul className="jk-permalinks">
            {link('Last build', done[0])}
            {link('Last stable build', done.find((b) => b.result === 'SUCCESS'))}
            {link('Last successful build', done.find((b) => b.result === 'SUCCESS' || b.result === 'UNSTABLE'))}
            {link('Last failed build', done.find((b) => b.result === 'FAILURE'))}
            {link('Last unsuccessful build', done.find((b) => b.result !== 'SUCCESS'))}
          </ul>
        ) : (
          <p className="jk-muted">No builds yet.</p>
        )}
      </div>
      <BuildHistory ctx={ctx} builds={builds} />
    </div>
  );
}

/** A multibranch project: its branches and pull requests, each a job of its own. */
export function Multibranch({ ctx }: { ctx: Ctx }) {
  const job = ctx.p.job as Any;
  const [tab, setTab] = useState<'branches' | 'pulls'>('branches');
  const rows = (tab === 'branches' ? ctx.p.branches : ctx.p.pulls) as Any[];
  return (
    <>
      <Title>{job.name}</Title>
      {job.description && <p>{job.description}</p>}
      <p className="jk-muted small">
        {job.repo ? (
          <>
            Branch source: <code>{job.repo}</code> · Jenkinsfile: <code>{job.scriptPath}</code>
            {job.indexedAt !== null && <> · scanned {ago(ctx.p, job.indexedAt)} ago</>}
          </>
        ) : (
          'No branch source yet: open Configure and add the repository.'
        )}
      </p>
      <div className="jk-tabs" role="tablist" aria-label="Branches and pull requests">
        {(
          [
            ['branches', `Branches (${ctx.p.branches.length})`],
            ['pulls', `Pull Requests (${ctx.p.pulls.length})`],
          ] as const
        ).map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>
      {!rows.length ? (
        <p className="jk-muted">{tab === 'branches' ? 'No branch with a Jenkinsfile was found. Scan the repository after pushing one.' : 'No open pull requests with a Jenkinsfile.'}</p>
      ) : (
        <div className="jk-scroll">
          <table className="jk-table">
            <thead>
              <tr>
                <th scope="col">S</th>
                <th scope="col">Name</th>
                <th scope="col">Last Success</th>
                <th scope="col">Last Failure</th>
                <th scope="col">Last Duration</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.name}>
                  <td>
                    <Status of={r.color} building={r.building} />
                  </td>
                  <td>
                    <Link ctx={ctx} to={r.href} className="strong">
                      {r.name}
                    </Link>
                    {r.title && <span className="jk-muted small"> {r.title}</span>}
                  </td>
                  <td>{last(ctx, r.lastSuccess)}</td>
                  <td>{last(ctx, r.lastFailure)}</td>
                  <td>{r.lastDurationMs === null ? <span className="jk-muted">N/A</span> : duration(r.lastDurationMs)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

/** The scan log of a multibranch project. */
export function Indexing({ ctx }: { ctx: Ctx }) {
  return (
    <>
      <Title>Scan Repository Log</Title>
      {ctx.p.indexedAt !== null && <p className="jk-muted">Last scan {ago(ctx.p, ctx.p.indexedAt)} ago</p>}
      <pre className="jk-console">{(ctx.p.lines as string[]).join('\n') || 'This project has not been scanned yet.'}</pre>
    </>
  );
}

/** "This build requires parameters": one field per parameter, then Build. */
export function BuildParams({ ctx }: { ctx: Ctx }) {
  const params = ctx.p.params as Any[];
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(params.map((p) => [p.name, p.type === 'choice' ? (p.choices?.[0] ?? p.default) : p.default])));
  const set = (k: string, v: string) => setValues({ ...values, [k]: v });
  return (
    <form
      className="jk-form"
      onSubmit={(e) => {
        e.preventDefault();
        const q = new URLSearchParams(values).toString();
        if (submit(ctx, 'POST', `${ctx.p.job.href}buildWithParameters?${q}`, undefined, ctx.p.job.href)) ctx.notify('Build scheduled', 'success');
      }}
    >
      <Title>Pipeline {ctx.p.job.fullName}</Title>
      <p>This build requires parameters:</p>
      {params.map((p) => (
        <label key={p.name} className="jk-field">
          <span>{p.name}</span>
          {p.type === 'choice' ? (
            <select value={values[p.name]} onChange={(e) => set(p.name, e.target.value)}>
              {(p.choices ?? []).map((c: string) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          ) : p.type === 'boolean' ? (
            <input type="checkbox" checked={values[p.name] === 'true'} onChange={(e) => set(p.name, String(e.target.checked))} />
          ) : p.type === 'text' ? (
            <textarea rows={4} value={values[p.name]} onChange={(e) => set(p.name, e.target.value)} />
          ) : (
            <input type={p.type === 'password' ? 'password' : 'text'} value={values[p.name]} onChange={(e) => set(p.name, e.target.value)} />
          )}
          {p.description && <small>{p.description}</small>}
        </label>
      ))}
      <div>
        <button type="submit" className="jk-btn primary">
          Build
        </button>
      </div>
    </form>
  );
}

/** Configure: the description, triggers and the pipeline definition (a script, or a Jenkinsfile from Git). */
export function Configure({ ctx }: { ctx: Ctx }) {
  const job = ctx.p.job as Any;
  const [description, setDescription] = useState<string>(job.description);
  const [enabled, setEnabled] = useState<boolean>(!job.disabled);
  const [pushTrigger, setPushTrigger] = useState<boolean>(job.pushTrigger);
  const [def, setDef] = useState<Any>({ kind: 'script', script: '', repo: '', branch: '*/main', scriptPath: 'Jenkinsfile', credentialsId: '', ...job.definition });
  const [repo, setRepo] = useState<string>(job.repo);
  const [scriptPath, setScriptPath] = useState<string>(job.scriptPath);
  const save = () => {
    const body =
      job.type === 'multibranch'
        ? { description, disabled: !enabled, repo, scriptPath }
        : { description, disabled: !enabled, pushTrigger, definition: def.kind === 'script' ? { kind: 'script', script: def.script } : { kind: 'scm', repo: def.repo, branch: def.branch, scriptPath: def.scriptPath, credentialsId: def.credentialsId } };
    if (submit(ctx, 'POST', `${job.href}configSubmit`, body)) ctx.notify('Saved', 'success');
  };
  return (
    <form
      className="jk-form"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <Title>Configure {job.fullName}</Title>
      <div className="jk-switch">
        <label>
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> {enabled ? 'Enabled' : 'Disabled'}
        </label>
      </div>
      <h2 className="jk-h2">General</h2>
      <label className="jk-field">
        <span>Description</span>
        <textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
      </label>
      {job.type === 'multibranch' ? (
        <>
          <h2 className="jk-h2">Branch Sources</h2>
          <fieldset className="jk-box">
            <legend>GitHub</legend>
            <label className="jk-field">
              <span>Repository HTTPS URL</span>
              <input value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="https://github.com/acme/shop.git" spellCheck={false} />
            </label>
            <p className="jk-muted small">Behaviours: discover branches (excluding branches that are also filed as PRs) and pull requests from origin (the merge head).</p>
          </fieldset>
          <h2 className="jk-h2">Build Configuration</h2>
          <label className="jk-field">
            <span>Script Path</span>
            <input value={scriptPath} onChange={(e) => setScriptPath(e.target.value)} spellCheck={false} />
          </label>
        </>
      ) : (
        <>
          <h2 className="jk-h2">Build Triggers</h2>
          <label className="jk-check">
            <input type="checkbox" checked={pushTrigger} onChange={(e) => setPushTrigger(e.target.checked)} /> GitHub hook trigger for GITScm polling
          </label>
          <p className="jk-muted small">A <code>triggers {'{ }'}</code> block in the Jenkinsfile (pollSCM, githubPush) takes effect after the next build reads it.</p>
          <h2 className="jk-h2">Pipeline</h2>
          <label className="jk-field">
            <span>Definition</span>
            <select value={def.kind} onChange={(e) => setDef({ ...def, kind: e.target.value })}>
              <option value="script">Pipeline script</option>
              <option value="scm">Pipeline script from SCM</option>
            </select>
          </label>
          {def.kind === 'script' ? (
            <label className="jk-field">
              <span>Script</span>
              <textarea className="jk-code" rows={16} value={def.script} onChange={(e) => setDef({ ...def, script: e.target.value })} spellCheck={false} />
            </label>
          ) : (
            <fieldset className="jk-box">
              <legend>SCM: Git</legend>
              <label className="jk-field">
                <span>Repository URL</span>
                <input value={def.repo} onChange={(e) => setDef({ ...def, repo: e.target.value })} spellCheck={false} />
              </label>
              <label className="jk-field">
                <span>Credentials</span>
                <select value={def.credentialsId} onChange={(e) => setDef({ ...def, credentialsId: e.target.value })}>
                  <option value="">- none -</option>
                  {(ctx.p.credentialIds as string[]).map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </label>
              <label className="jk-field">
                <span>Branch Specifier (blank for 'any')</span>
                <input value={def.branch} onChange={(e) => setDef({ ...def, branch: e.target.value })} spellCheck={false} />
              </label>
              <label className="jk-field">
                <span>Script Path</span>
                <input value={def.scriptPath} onChange={(e) => setDef({ ...def, scriptPath: e.target.value })} spellCheck={false} />
              </label>
            </fieldset>
          )}
        </>
      )}
      <div className="jk-row">
        <button type="submit" className="jk-btn primary">
          Save
        </button>
        <button type="button" className="jk-btn" onClick={() => ctx.navigate(job.href)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** New Item: a name and the kind of project. */
export function NewItem({ ctx }: { ctx: Ctx }) {
  const [name, setName] = useState('');
  const [mode, setMode] = useState<'pipeline' | 'multibranch' | ''>('');
  const kinds = [
    ['pipeline', 'Pipeline', 'Orchestrates long-running activities that can span multiple build agents. Suitable for building pipelines (formerly known as workflows) and/or organizing complex activities.'],
    ['multibranch', 'Multibranch Pipeline', 'Creates a set of Pipeline projects according to detected branches in one SCM repository.'],
  ] as const;
  return (
    <form
      className="jk-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!mode) return ctx.notify('Please select an item type');
        submit(ctx, 'POST', '/createItem', { name, mode });
      }}
    >
      <Title>New Item</Title>
      <label className="jk-field">
        <span>Enter an item name</span>
        <input value={name} onChange={(e) => setName(e.target.value)} spellCheck={false} />
        {!name && <small>» This field cannot be empty, please enter a valid name</small>}
      </label>
      <fieldset className="jk-kinds">
        <legend>Select an item type</legend>
        {kinds.map(([id, label, text]) => (
          <label key={id} className={`jk-kind${mode === id ? ' selected' : ''}`}>
            <input type="radio" name="mode" checked={mode === id} onChange={() => setMode(id)} />
            <span>
              <strong>{label}</strong>
              <small>{text}</small>
            </span>
          </label>
        ))}
        <p className="jk-muted small">Freestyle projects, folders and organization folders are not simulated here.</p>
      </fieldset>
      <div>
        <button type="submit" className="jk-btn primary" disabled={!name || !mode}>
          OK
        </button>
      </div>
    </form>
  );
}
