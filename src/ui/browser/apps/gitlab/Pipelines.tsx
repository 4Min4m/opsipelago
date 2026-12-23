import { useEffect, useRef, useState } from 'react';
import { act, ago, Avatar, duration, errorText, Link, type Ctx, type J } from '../forge/common';
import { at, CiBadge, CiIcon, enc, JobAction, projectApi, RefLink, StageIcons } from './common';

export function Pipelines({ ctx }: { ctx: Ctx }) {
  const { p } = ctx;
  const go = (change: Record<string, string>) => {
    const q = new URLSearchParams(Object.entries({ scope: p.scope ?? '', ref: p.ref ?? '', status: p.status ?? '', ...change }).filter(([, v]) => v));
    ctx.navigate(at(ctx, `pipelines${q.size ? `?${q}` : ''}`));
  };
  return (
    <div className="fg-stack">
      <div className="fg-toolbar">
        <h1 className="fg-h2 fg-grow">Pipelines</h1>
        <button type="button" className="fg-btn primary" onClick={() => ctx.navigate(at(ctx, 'pipelines/new'))}>
          New pipeline
        </button>
      </div>
      <div className="fg-toolbar">
        <div className="fg-tabs" role="group" aria-label="Which pipelines">
          {[
            ['', 'All'],
            ['finished', 'Finished'],
            ['branches', 'Branches'],
            ['tags', 'Tags'],
          ].map(([id, label]) => (
            <button key={id} type="button" className={(p.scope ?? '') === id ? 'active' : ''} aria-pressed={(p.scope ?? '') === id} onClick={() => go({ scope: id })}>
              {label}
            </button>
          ))}
        </div>
        <select aria-label="Branch" value={p.ref ?? ''} onChange={(e) => go({ ref: e.target.value })}>
          <option value="">Any branch</option>
          {(p.branches as string[]).map((b) => (
            <option key={b}>{b}</option>
          ))}
        </select>
        <select aria-label="Status" value={p.status ?? ''} onChange={(e) => go({ status: e.target.value })}>
          <option value="">Any status</option>
          {['success', 'failed', 'running', 'pending', 'manual', 'created'].map((s) => (
            <option key={s} value={s}>
              {s === 'success' ? 'passed' : s}
            </option>
          ))}
        </select>
      </div>
      <PipelineRows ctx={ctx} rows={p.pipelines} empty="There are no pipelines here. Push a commit, or run one with New pipeline." />
    </div>
  );
}

export function PipelineRows({ ctx, rows, empty }: { ctx: Ctx; rows: J[]; empty: string }) {
  if (!rows.length) return <p className="fg-box fg-pad fg-muted fg-center">{empty}</p>;
  return (
    <ul className="fg-box fg-list" aria-label="Pipelines">
      {rows.map((r) => (
        <li key={r.id} className="gl-prow">
          <div className="gl-prow-status">
            <Link ctx={ctx} to={at(ctx, `pipelines/${r.id}`)}>
              <CiBadge status={r.badge} />
            </Link>
            <div className="fg-muted small">
              {r.finishedAt ? `${duration(r.durationMs)} · ${ago(r.finishedAt, ctx.p.now)}` : r.status === 'running' ? 'in progress' : 'waiting'}
            </div>
          </div>
          <div className="fg-grow">
            <Link ctx={ctx} to={at(ctx, `pipelines/${r.id}`)} className="fg-strong">
              {r.title}
            </Link>
            <div className="fg-muted small fg-row fg-wrap">
              <span>#{r.id}</span>
              <RefLink ctx={ctx} pipeline={r} />
              <Link ctx={ctx} to={at(ctx, `commit/${r.sha}`)} className="fg-sha">
                {r.sha.slice(0, 8)}
              </Link>
              <span>
                <Avatar user={r.actor} /> {r.actor}
              </span>
              <Tags pipeline={r} />
            </div>
          </div>
          <StageIcons ctx={ctx} pipeline={r} />
        </li>
      ))}
    </ul>
  );
}

function Tags({ pipeline }: { pipeline: J }) {
  return (
    <>
      {pipeline.latest && <span className="fg-label">latest</span>}
      {pipeline.source === 'merge_request_event' && <span className="fg-label">merge request</span>}
      {pipeline.error && <span className="fg-label">yaml invalid</span>}
    </>
  );
}

export function NewPipeline({ ctx }: { ctx: Ctx }) {
  const { p } = ctx;
  const [ref, setRef] = useState<string>(p.ref);
  const [vars, setVars] = useState([{ key: '', value: '' }]);
  const set = (i: number, k: 'key' | 'value', v: string) => {
    const next = vars.map((x, j) => (j === i ? { ...x, [k]: v } : x));
    setVars(next[next.length - 1].key ? [...next, { key: '', value: '' }] : next);
  };
  const run = () => {
    const r = ctx.call('POST', projectApi(ctx, '/pipeline'), { ref, variables: vars.filter((v) => v.key.trim()).map((v) => ({ key: v.key.trim(), value: v.value })) });
    if (!r.ok) return ctx.notify(errorText(r));
    ctx.navigate(at(ctx, `pipelines/${(r.data as J).id}`));
  };
  return (
    <form
      className="fg-box fg-pad fg-stack fg-rule"
      aria-label="Run pipeline"
      onSubmit={(e) => {
        e.preventDefault();
        run();
      }}
    >
      <h1 className="fg-h2">Run new pipeline</h1>
      <label className="fg-field">
        <span>Run for branch name or tag</span>
        <select value={ref} onChange={(e) => setRef(e.target.value)}>
          {[...(p.branches as string[]), ...(p.tags as string[])].map((b) => (
            <option key={b}>{b}</option>
          ))}
        </select>
      </label>
      <fieldset className="gl-fieldset">
        <legend>Variables</legend>
        {vars.map((v, i) => (
          <div key={i} className="gl-var-row">
            <input aria-label={`Variable ${i + 1} key`} placeholder="Input variable key" value={v.key} onChange={(e) => set(i, 'key', e.target.value)} />
            <input aria-label={`Variable ${i + 1} value`} placeholder="Input variable value" value={v.value} onChange={(e) => set(i, 'value', e.target.value)} />
          </div>
        ))}
        <p className="fg-muted small">Variables given here win over the project’s variables with the same key, for this pipeline only.</p>
      </fieldset>
      <div className="fg-row">
        <button type="submit" className="fg-btn primary">
          Run pipeline
        </button>
        <Link ctx={ctx} to={at(ctx, 'pipelines')}>
          Cancel
        </Link>
      </div>
    </form>
  );
}

/** The pipeline graph: a column per stage, a card per job. */
function Graph({ ctx, pipeline }: { ctx: Ctx; pipeline: J }) {
  if (!(pipeline.stages as J[]).length) return <p className="fg-box fg-pad fg-muted">This pipeline has no jobs.</p>;
  return (
    <div className="gl-graph" role="group" aria-label="Pipeline graph" tabIndex={0}>
      {(pipeline.stages as J[]).map((s) => (
        <section key={s.name} className="gl-stage" aria-label={`Stage ${s.name}`}>
          <h2 className="gl-stage-name">{s.name}</h2>
          <ul className="fg-plain">
            {(s.jobs as J[]).map((j) => (
              <li key={j.id} className="gl-job">
                <CiIcon status={j.warning ? 'warning' : j.status} />
                <Link ctx={ctx} to={at(ctx, `jobs/${j.id}`)} className="fg-grow fg-ellipsis">
                  {j.name}
                </Link>
                {j.stuck && <span className="gl-stuck">stuck</span>}
                <JobAction ctx={ctx} job={j} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

export function PipelineHead({ ctx, pipeline: r }: { ctx: Ctx; pipeline: J }) {
  return (
    <header className="fg-stack">
      <div className="fg-row fg-wrap">
        <h1 className="fg-h2 fg-grow">{r.title}</h1>
        {r.canRetry && (
          <button type="button" className="fg-btn" onClick={() => act(ctx, 'POST', projectApi(ctx, `/pipelines/${r.id}/retry`), undefined, 'Retrying the failed jobs.')}>
            Retry
          </button>
        )}
      </div>
      <div className="fg-row fg-wrap fg-muted">
        <CiBadge status={r.badge} />
        <span>
          Pipeline #{r.id} by <strong>{r.actor}</strong> {ago(r.createdAt, ctx.p.now)}, for
        </span>
        <RefLink ctx={ctx} pipeline={r} />
        <Link ctx={ctx} to={at(ctx, `commit/${r.sha}`)} className="fg-sha">
          {r.sha.slice(0, 8)}
        </Link>
        <Tags pipeline={r} />
        <span>⏱ {duration(r.durationMs)}</span>
      </div>
    </header>
  );
}

export function Pipeline({ ctx }: { ctx: Ctx }) {
  const { p } = ctx;
  const r = p.pipeline as J;
  const jobs = (r.stages as J[]).flatMap((s) => s.jobs as J[]);
  const tabs: [string, string, string, number | null][] = [
    ['graph', 'Pipeline', '', null],
    ['builds', 'Jobs', '/builds', jobs.length],
    ['failures', 'Failed Jobs', '/failures', (p.failures as J[]).length],
  ];
  return (
    <div className="fg-stack">
      <PipelineHead ctx={ctx} pipeline={r} />
      {r.error && (
        <div className="fg-banner bad" role="alert">
          {r.error}
        </div>
      )}
      <nav className="gl-tabs" aria-label="Pipeline">
        {tabs
          .filter(([id, , , n]) => id !== 'failures' || n)
          .map(([id, label, path, n]) => (
            <Link key={id} ctx={ctx} to={at(ctx, `pipelines/${r.id}${path}`)} className={p.tab === id ? 'active' : ''}>
              {label}
              {n !== null && <span className="fg-counter">{n}</span>}
            </Link>
          ))}
      </nav>
      {p.tab === 'graph' && <Graph ctx={ctx} pipeline={r} />}
      {p.tab === 'builds' && <JobRows ctx={ctx} rows={jobs} />}
      {p.tab === 'failures' &&
        (p.failures as J[]).map((f) => (
          <section key={f.id} className="fg-box fg-logs-box" aria-label={`${f.name} failure`}>
            <div className="fg-box-head">
              <CiIcon status="failed" />
              <Link ctx={ctx} to={at(ctx, `jobs/${f.id}`)} className="fg-strong fg-grow">
                {f.name}
              </Link>
              <span className="fg-muted small">{f.stage}</span>
            </div>
            <Trace lines={f.tail} label={`${f.name} last lines`} />
          </section>
        ))}
    </div>
  );
}

function JobRows({ ctx, rows }: { ctx: Ctx; rows: J[] }) {
  if (!rows.length) return <p className="fg-box fg-pad fg-muted fg-center">No jobs to show.</p>;
  return (
    <ul className="fg-box fg-list" aria-label="Jobs">
      {rows.map((j) => (
        <li key={j.id} className="fg-row fg-wrap">
          <CiBadge status={j.warning ? 'warning' : j.status} />
          <div className="fg-grow">
            <Link ctx={ctx} to={at(ctx, `jobs/${j.id}`)} className="fg-strong">
              {j.name}
            </Link>
            <div className="fg-muted small">
              #{j.id} · {j.stage}
              {j.ref ? ` · ${j.ref}` : ''}
              {(j.tags as string[]).map((t) => (
                <span key={t} className="fg-label">
                  {t}
                </span>
              ))}
              {j.stuck && <span className="gl-stuck">stuck</span>}
            </div>
          </div>
          <span className="fg-muted small">{duration(j.durationMs)}</span>
          <JobAction ctx={ctx} job={j} />
        </li>
      ))}
    </ul>
  );
}

export function Jobs({ ctx }: { ctx: Ctx }) {
  const { p } = ctx;
  return (
    <div className="fg-stack">
      <div className="fg-toolbar">
        <h1 className="fg-h2 fg-grow">Jobs</h1>
        <select aria-label="Status" value={p.status ?? ''} onChange={(e) => ctx.navigate(at(ctx, `jobs${e.target.value ? `?statuses=${e.target.value.toUpperCase()}` : ''}`))}>
          <option value="">Any status</option>
          {['success', 'failed', 'running', 'pending', 'manual', 'skipped'].map((s) => (
            <option key={s} value={s}>
              {s === 'success' ? 'passed' : s}
            </option>
          ))}
        </select>
      </div>
      <JobRows ctx={ctx} rows={p.jobs} />
    </div>
  );
}

/** A job's log: commands in bold, the error at the end in red. */
function Trace({ lines, label, follow }: { lines: string[]; label: string; follow?: boolean }) {
  const box = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (follow && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [follow, lines.length]);
  return (
    <pre ref={box} className="fg-log gl-log" aria-label={label} tabIndex={0}>
      {lines.map((l, i) => (
        <div key={i} className={/^ERROR:/.test(l) ? 'err' : /^WARNING:/.test(l) ? 'warn' : l.startsWith('$ ') ? 'group' : l === 'Job succeeded' ? 'good' : ''}>
          <span className="num" aria-hidden>
            {i + 1}
          </span>
          {l}
        </div>
      ))}
    </pre>
  );
}

export function Job({ ctx }: { ctx: Ctx }) {
  const { p } = ctx;
  const j = p.job as J;
  const r = p.pipeline as J;
  const lines = j.trace as string[];
  return (
    <div className="fg-stack">
      <header className="fg-row fg-wrap">
        <CiBadge status={j.warning ? 'warning' : j.status} />
        <h1 className="fg-h2 fg-grow">{j.name}</h1>
        <JobAction ctx={ctx} job={j} label />
      </header>
      {j.last && <div className="fg-banner">{j.last}</div>}
      <div className="fg-pr-body">
        <section className="fg-box fg-grow fg-logs-box" aria-label={`${j.name} log`}>
          {j.stuck ? (
            <div className="fg-banner warn" role="status">
              <span>
                This job is stuck because you don’t have any active runners online or available with any of these tags assigned to them:{' '}
                {(j.tags as string[]).map((t) => (
                  <span key={t} className="fg-label">
                    {t}
                  </span>
                ))}
              </span>
              <Link ctx={ctx} to={at(ctx, 'settings/ci_cd')}>
                Go to project CI settings
              </Link>
            </div>
          ) : j.status === 'manual' ? (
            <div className="fg-pad fg-center fg-stack">
              <strong>This job requires a manual action</strong>
              <span className="fg-muted">
                This job does not start automatically and must be started manually.{j.environment ? ` It deploys to ${j.environment}.` : ''} Run it with <strong>Run job</strong> above.
              </span>
            </div>
          ) : j.status === 'skipped' ? (
            <p className="fg-pad fg-muted">This job has been skipped: an earlier job failed.</p>
          ) : lines.length ? (
            <Trace lines={lines} label="Job log" follow={!j.finishedAt} />
          ) : (
            <p className="fg-pad fg-muted">{(j.waitsFor as string[]).length ? `This job has not been triggered yet. It waits for: ${j.waitsFor.join(', ')}.` : 'This job has not started yet.'}</p>
          )}
        </section>
        <aside className="fg-pr-side" aria-label="Job details">
          <section>
            <h2 className="fg-h4">Details</h2>
            {j.durationMs !== null && <div>Duration: {duration(j.durationMs)}</div>}
            {j.finishedAt && <div>Finished: {ago(j.finishedAt, p.now)}</div>}
            <div>Stage: {j.stage}</div>
            {j.environment && <div>Environment: {j.environment}</div>}
            {(j.tags as string[]).length > 0 && <div>Tags: {j.tags.join(', ')}</div>}
          </section>
          <section>
            <h2 className="fg-h4">Commit</h2>
            <Link ctx={ctx} to={at(ctx, `commit/${r.sha}`)} className="fg-sha">
              {r.sha.slice(0, 8)}
            </Link>{' '}
            {r.title}
          </section>
          <section>
            <h2 className="fg-h4">
              <Link ctx={ctx} to={at(ctx, `pipelines/${r.id}`)}>
                Pipeline #{r.id}
              </Link>
            </h2>
            <ul className="fg-plain">
              {(r.stages as J[]).flatMap((s) => s.jobs as J[]).map((x) => (
                <li key={x.id} className="fg-row">
                  <CiIcon status={x.warning ? 'warning' : x.status} />
                  <Link ctx={ctx} to={at(ctx, `jobs/${x.id}`)} className={x.id === j.id ? 'fg-strong' : ''}>
                    {x.name}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
          <Link ctx={ctx} to={at(ctx, `blob/${enc(r.sha)}/.gitlab-ci.yml`)}>
            Pipeline file: .gitlab-ci.yml
          </Link>
        </aside>
      </div>
    </div>
  );
}
