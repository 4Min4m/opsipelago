import { useState } from 'react';
import { act, ago, Link, type Ctx, type J } from '../forge/common';
import { at, CiBadge, JobAction, projectApi } from './common';

function DeployLine({ ctx, d }: { ctx: Ctx; d: J }) {
  return (
    <span>
      <Link ctx={ctx} to={at(ctx, `commit/${d.sha}`)} className="fg-sha">
        {String(d.sha).slice(0, 8)}
      </Link>{' '}
      {d.title} <span className="fg-branch">{d.ref}</span>
      <span className="fg-muted small">
        {' '}
        by {d.actor} {ago(d.at, ctx.p.now)} ·{' '}
        <Link ctx={ctx} to={at(ctx, `jobs/${d.jobId}`)}>
          {d.job} (#{d.jobId})
        </Link>
      </span>
    </span>
  );
}

export function Environments({ ctx }: { ctx: Ctx }) {
  const rows = ctx.p.environments as J[];
  return (
    <div className="fg-stack">
      <h1 className="fg-h2">Environments</h1>
      {!rows.length && (
        <div className="fg-box fg-pad fg-center fg-muted">
          No environments yet. A job with <code>environment:</code> creates one when it first runs.
        </div>
      )}
      {rows.map((e) => (
        <section key={e.id} className="fg-box" aria-label={`Environment ${e.name}`}>
          <div className="fg-box-head fg-wrap">
            <h2 className="fg-h3 fg-grow">
              <Link ctx={ctx} to={at(ctx, `environments/${e.id}`)} className="fg-strong">
                {e.name}
              </Link>
            </h2>
            {e.url && <span className="fg-muted small">{e.url}</span>}
            {e.waiting && <JobAction ctx={ctx} job={{ ...e.waiting, playable: true }} />}
          </div>
          {e.latest ? (
            <div className="fg-pad fg-row fg-wrap">
              <span className="gl-badge ok">✓ Latest deployed</span>
              <DeployLine ctx={ctx} d={e.latest} />
            </div>
          ) : (
            <p className="fg-pad fg-muted">There are no successful deployments for this environment yet.</p>
          )}
          {e.newest && (
            <div className="fg-pad fg-row fg-wrap gl-line">
              <CiBadge status={e.newest.status} />
              <DeployLine ctx={ctx} d={e.newest} />
            </div>
          )}
          {e.waiting && (
            <p className="fg-pad fg-muted small gl-line">
              {e.waiting.name} of pipeline{' '}
              <Link ctx={ctx} to={at(ctx, `pipelines/${e.waiting.pipeline}`)}>
                #{e.waiting.pipeline}
              </Link>{' '}
              waits to be started ({String(e.waiting.sha).slice(0, 8)}).
            </p>
          )}
        </section>
      ))}
    </div>
  );
}

/** One environment's deployment history, with "Re-deploy" on the latest and "Rollback" on earlier ones. */
export function Environment({ ctx }: { ctx: Ctx }) {
  const env = ctx.p.environment as J;
  const rows = ctx.p.deployments as J[];
  const [ask, setAsk] = useState<J | null>(null);
  const word = (d: J) => (d.latest ? 'Re-deploy' : 'Rollback');
  const go = () => {
    if (ask && act(ctx, 'POST', projectApi(ctx, `/jobs/${ask.jobId}/retry`), undefined, `${ask.job} was started again.`)) setAsk(null);
  };
  return (
    <div className="fg-stack">
      <Link ctx={ctx} to={at(ctx, 'environments')} className="fg-muted small">
        ← Environments
      </Link>
      <h1 className="fg-h2">{env.name}</h1>
      {env.url && <span className="fg-muted">{env.url}</span>}
      {ask && (
        <div className="fg-banner warn" role="alertdialog" aria-label={`${word(ask)} environment ${env.name}?`}>
          <span className="fg-grow">
            <strong>
              {word(ask)} environment {env.name}?
            </strong>{' '}
            This runs the job {ask.job} of commit {String(ask.sha).slice(0, 8)} (“{ask.title}”) again and puts the environment {ask.latest ? 'through the same version once more' : 'back in its earlier version'}.
          </span>
          <span className="fg-row">
            <button type="button" className="fg-btn primary" autoFocus onClick={go}>
              {word(ask)} environment
            </button>
            <button type="button" className="fg-btn" onClick={() => setAsk(null)}>
              Cancel
            </button>
          </span>
        </div>
      )}
      <ul className="fg-box fg-list" aria-label="Deployment history">
        {rows.map((d) => (
          <li key={d.iid} className="fg-row fg-wrap">
            <CiBadge status={d.status} />
            <span className="fg-muted small">#{d.iid}</span>
            <span className="fg-grow">
              <DeployLine ctx={ctx} d={d} />
              {d.latest && <span className="fg-label">latest</span>}
            </span>
            {d.canRedeploy && (
              <button type="button" className="fg-btn small" aria-label={`${word(d)} to ${String(d.sha).slice(0, 8)}`} onClick={() => setAsk(d)}>
                {word(d)}
              </button>
            )}
          </li>
        ))}
        {!rows.length && <li className="fg-row fg-muted">You don’t have any deployments right now.</li>}
      </ul>
    </div>
  );
}
