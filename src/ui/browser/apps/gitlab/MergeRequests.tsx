import { useState } from 'react';
import { act, ago, Avatar, CommitRow, DiffView, errorText, Label, Link, StatePill, UserText, type Ctx, type J } from '../forge/common';
import { at, CiIcon, enc, projectApi, StageIcons } from './common';
import { PipelineRows } from './Pipelines';

export function MrRows({ ctx, rows, empty }: { ctx: Ctx; rows: J[]; empty: string }) {
  if (!rows.length) return <p className="fg-pad fg-center fg-muted">{empty}</p>;
  return (
    <ul className="fg-list">
      {rows.map((r) => (
        <li key={`${r.slug}!${r.iid}`} className="fg-row fg-start">
          <div className="fg-grow">
            <Link ctx={ctx} to={`/${r.slug}/-/merge_requests/${r.iid}`} className="fg-strong">
              {r.title}
            </Link>{' '}
            {(r.labels as string[]).map((l) => (
              <Label key={l} name={l} />
            ))}
            <div className="fg-muted small">
              {ctx.p.repo ? '' : r.slug}!{r.iid} · created {ago(r.createdAt, ctx.p.now)} by {r.author} · {r.source} → {r.target}
              {r.approved ? ' · Approved' : ''}
              {r.autoMerge ? ' · Auto-merge set' : ''}
              {r.state === 'merged' ? ` · merged ${ago(r.mergedAt, ctx.p.now)}` : ''}
            </div>
          </div>
          {r.notes > 0 && <span className="fg-muted small">💬 {r.notes}</span>}
          {r.pipeline && <CiIcon status={r.pipeline} name="Pipeline" />}
        </li>
      ))}
    </ul>
  );
}

export function MrList({ ctx }: { ctx: Ctx }) {
  const { p } = ctx;
  return (
    <div className="fg-stack">
      <div className="fg-toolbar">
        <h1 className="fg-h2 fg-grow">Merge requests</h1>
        <button type="button" className="fg-btn primary" onClick={() => ctx.navigate(at(ctx, 'merge_requests/new'))}>
          New merge request
        </button>
      </div>
      <nav className="gl-tabs" aria-label="Merge request state">
        {[
          ['opened', 'Open'],
          ['merged', 'Merged'],
          ['closed', 'Closed'],
          ['all', 'All'],
        ].map(([id, label]) => (
          <Link key={id} ctx={ctx} to={at(ctx, `merge_requests?state=${id}`)} className={p.state === id ? 'active' : ''}>
            {label}
            <span className="fg-counter">{p.counts[id]}</span>
          </Link>
        ))}
      </nav>
      <div className="fg-box">
        <MrRows ctx={ctx} rows={p.mrs} empty={p.state === 'opened' ? 'There are no open merge requests.' : 'No merge requests match.'} />
      </div>
    </div>
  );
}

export function NewMr({ ctx }: { ctx: Ctx }) {
  const { p } = ctx;
  const commits = p.commits as J[];
  const first = commits[commits.length - 1];
  const [title, setTitle] = useState<string>(commits.length === 1 ? first.headline : p.source ? String(p.source).replace(/^.*\//, '').replace(/[-_]/g, ' ').replace(/^./, (x) => x.toUpperCase()) : '');
  const [body, setBody] = useState<string>(commits.length === 1 ? first.body : '');
  const [draft, setDraft] = useState(false);
  const [remove, setRemove] = useState<boolean>(!!p.removeSource);
  const [squash, setSquash] = useState(false);
  const go = (source: string, target: string) => ctx.navigate(ctx.site.newRequestUrl(p.repo!.slug, target, source));
  const create = () => {
    const r = ctx.call('POST', projectApi(ctx, '/merge_requests'), { source_branch: p.source, target_branch: p.target, title: draft ? `Draft: ${title}` : title, description: body, remove_source_branch: remove, squash });
    if (!r.ok) return ctx.notify(errorText(r));
    ctx.navigate(at(ctx, `merge_requests/${(r.data as J).iid}`));
  };
  const picker = (label: string, value: string, set: (v: string) => void, blank?: boolean) => (
    <label className="fg-select">
      <span>{label}</span>
      <select aria-label={label} value={value} onChange={(e) => set(e.target.value)}>
        {blank && <option value="">Select source branch</option>}
        {(p.branches as string[]).map((b) => (
          <option key={b}>{b}</option>
        ))}
      </select>
    </label>
  );
  return (
    <div className="fg-stack">
      <h1 className="fg-h2">New merge request</h1>
      <div className="fg-box fg-pad fg-row fg-wrap">
        {picker('Source branch', p.source, (v) => go(v, p.target), true)}
        <span aria-hidden>→</span>
        {picker('Target branch', p.target, (v) => go(p.source, v))}
      </div>
      {p.problem && <div className="fg-banner warn">{p.problem}</div>}
      {p.ready && !p.problem && (
        <>
          <form
            className="fg-box fg-pad fg-stack"
            aria-label="New merge request"
            onSubmit={(e) => {
              e.preventDefault();
              create();
            }}
          >
            <label className="fg-field">
              <span>Title (required)</span>
              <input value={title} onChange={(e) => setTitle(e.target.value)} />
            </label>
            <Check checked={draft} set={setDraft} label="Mark as draft" note="Drafts cannot be merged until marked ready." />
            <label className="fg-field">
              <span>Description</span>
              <textarea rows={5} value={body} placeholder="Describe the goal of the changes and what reviewers should be aware of." onChange={(e) => setBody(e.target.value)} />
            </label>
            <fieldset className="gl-fieldset">
              <legend>Merge options</legend>
              <Check checked={remove} set={setRemove} label="Delete source branch when merge request is accepted." />
              <Check checked={squash} set={setSquash} label="Squash commits when merge request is accepted." />
            </fieldset>
            <div className="fg-row">
              <button type="submit" className="fg-btn primary">
                Create merge request
              </button>
            </div>
          </form>
          <h2 className="fg-h3">Commits</h2>
          <ul className="fg-box fg-list">
            {commits.map((c) => (
              <CommitRow key={c.sha} ctx={ctx} c={c} now={p.now} />
            ))}
          </ul>
          <h2 className="fg-h3">Changes</h2>
          <DiffView files={p.files} />
        </>
      )}
    </div>
  );
}

function Check({ checked, set, label, note }: { checked: boolean; set: (v: boolean) => void; label: string; note?: string }) {
  return (
    <label className="fg-check">
      <input type="checkbox" checked={checked} onChange={(e) => set(e.target.checked)} />
      <span>
        {label}
        {note && <span className="fg-muted small"> {note}</span>}
      </span>
    </label>
  );
}

const BLOCKED: Record<string, string> = {
  draft_status: 'Merge request must not be draft.',
  conflict: 'Merge conflicts must be resolved.',
  broken_status: 'The source or target branch no longer exists.',
  ci_must_pass: 'Pipeline must succeed.',
  ci_still_running: 'Pipeline must succeed. It is still running.',
};

/** The merge widget: pipeline, approval, and either the merge button or what blocks it. */
function Widget({ ctx }: { ctx: Ctx }) {
  const { p } = ctx;
  const mr = p.mr as J;
  const m = p.merge as J;
  const run = p.pipeline as J | null;
  const [remove, setRemove] = useState<boolean>(mr.removeSource);
  const [squash, setSquash] = useState<boolean>(mr.squash);
  const api = projectApi(ctx, `/merge_requests/${mr.iid}`);
  const merge = (auto: boolean) => act(ctx, 'PUT', `${api}/merge`, { merge_when_pipeline_succeeds: auto, squash, should_remove_source_branch: remove }, auto ? 'Auto-merge is set.' : undefined);
  const open = mr.state === 'open';
  return (
    <section className="fg-box fg-merge" aria-label="Merge request status">
      {run ? (
        <div className="fg-merge-sec fg-wrap">
          <CiIcon status={run.badge} />
          <span className="fg-grow">
            {run.mr ? 'Merge request pipeline' : 'Pipeline'}{' '}
            <Link ctx={ctx} to={at(ctx, `pipelines/${run.id}`)}>
              #{run.id}
            </Link>{' '}
            <strong>{run.badge === 'warning' ? 'passed with warnings' : run.badge}</strong> for {String(mr.sha).slice(0, 8)}
          </span>
          <StageIcons ctx={ctx} pipeline={run} />
        </div>
      ) : (
        <div className="fg-merge-sec fg-muted">No pipeline ran for this commit.</div>
      )}
      <div className="fg-merge-sec fg-wrap">
        {open && (
          <button type="button" className="fg-btn" onClick={() => act(ctx, 'POST', `${api}/${mr.youApproved ? 'unapprove' : 'approve'}`)}>
            {mr.youApproved ? 'Revoke approval' : 'Approve'}
          </button>
        )}
        <span className="fg-muted">{(mr.approvedBy as string[]).length ? `Approved by ${mr.approvedBy.join(', ')}` : 'Approval is optional'}</span>
      </div>
      {open && mr.autoMerge && (
        <div className="fg-merge-sec fg-wrap">
          <CiIcon status="running" name="Auto-merge" />
          <span className="fg-grow">
            <strong>Set by you to be merged automatically when all merge checks pass.</strong>
            <span className="fg-muted small"> {mr.removeSource ? 'The source branch will be deleted.' : 'The source branch will be kept.'}</span>
          </span>
          <button type="button" className="fg-btn" onClick={() => act(ctx, 'POST', `${api}/cancel_merge_when_pipeline_succeeds`)}>
            Cancel auto-merge
          </button>
        </div>
      )}
      {open && !mr.autoMerge && m.status !== 'mergeable' && (
        <div className="fg-merge-sec fg-wrap">
          <CiIcon status={m.status === 'ci_still_running' ? 'pending' : 'failed'} name="Merge check" />
          <span className="fg-grow">
            <strong>Merge blocked:</strong> {BLOCKED[m.status] ?? m.status}
          </span>
          {m.status === 'draft_status' && (
            <button type="button" className="fg-btn" onClick={() => act(ctx, 'PUT', api, { title: String(mr.title).replace(/^\s*draft:\s*/i, '') })}>
              Mark as ready
            </button>
          )}
        </div>
      )}
      {open && !mr.autoMerge && (m.status === 'mergeable' || m.canAutoMerge) && (
        <div className="fg-merge-sec fg-col">
          {m.status === 'mergeable' && <strong>Ready to merge!</strong>}
          <Check checked={remove} set={setRemove} label="Delete source branch" />
          <Check checked={squash} set={setSquash} label="Squash commits" />
          <div className="fg-row fg-wrap">
            {m.canAutoMerge && (
              <button type="button" className="fg-btn primary" onClick={() => merge(true)}>
                Set to auto-merge
              </button>
            )}
            {m.status === 'mergeable' && (
              <button type="button" className={`fg-btn${m.canAutoMerge ? '' : ' primary'}`} onClick={() => merge(false)}>
                {m.canAutoMerge ? 'Merge immediately' : 'Merge'}
              </button>
            )}
          </div>
          {mr.behind > 0 && (
            <span className="fg-muted small">
              The source branch is {mr.behind} commit{mr.behind === 1 ? '' : 's'} behind the target branch.
            </span>
          )}
        </div>
      )}
      {mr.state === 'merged' && (
        <div className="fg-merge-sec fg-wrap">
          <CiIcon status="success" name="Merged" />
          <span className="fg-grow">
            <strong>Merged by {mr.mergedBy}</strong> {ago(mr.mergedAt, p.now)} into <code className="fg-branch">{mr.target}</code> with{' '}
            <Link ctx={ctx} to={at(ctx, `commit/${mr.mergeCommit}`)} className="fg-sha">
              {String(mr.mergeCommit).slice(0, 8)}
            </Link>
            <span className="fg-muted small"> {mr.sourceExists ? 'The source branch still exists.' : 'The source branch has been deleted.'}</span>
          </span>
        </div>
      )}
      {p.mergePipeline && (
        <div className="fg-merge-sec fg-wrap">
          <CiIcon status={p.mergePipeline.badge} />
          <span className="fg-grow">
            Pipeline{' '}
            <Link ctx={ctx} to={at(ctx, `pipelines/${p.mergePipeline.id}`)}>
              #{p.mergePipeline.id}
            </Link>{' '}
            <strong>{p.mergePipeline.badge}</strong> on {mr.target}
          </span>
          <StageIcons ctx={ctx} pipeline={p.mergePipeline} />
        </div>
      )}
      {mr.state === 'closed' && <div className="fg-merge-sec">The changes were not merged into {mr.target}.</div>}
    </section>
  );
}

function Activity({ ctx }: { ctx: Ctx }) {
  const mr = ctx.p.mr as J;
  const [text, setText] = useState('');
  const api = projectApi(ctx, `/merge_requests/${mr.iid}`);
  return (
    <section className="fg-stack" aria-label="Activity">
      <h2 className="fg-h3">Activity</h2>
      <ul className="fg-timeline">
        {(mr.activity as J[]).map((n) =>
          n.system ? (
            <li key={n.id} className="fg-event">
              <span className="fg-dot" aria-hidden>
                •
              </span>
              <span>
                <strong>{n.user}</strong> {String(n.body).replace(/\*\*/g, '')} <span className="fg-muted">{ago(n.at, ctx.p.now)}</span>
              </span>
            </li>
          ) : (
            <li key={n.id} className="fg-event fg-comment">
              <Avatar user={n.user} />
              <div className="fg-box fg-grow">
                <div className="fg-box-head small">
                  <strong>{n.user}</strong> <span className="fg-muted">{ago(n.at, ctx.p.now)}</span>
                </div>
                <div className="fg-pad">
                  <UserText text={n.body} />
                </div>
              </div>
            </li>
          ),
        )}
      </ul>
      <form
        className="fg-stack"
        aria-label="Comment"
        onSubmit={(e) => {
          e.preventDefault();
          if (act(ctx, 'POST', `${api}/notes`, { body: text })) setText('');
        }}
      >
        <textarea rows={3} aria-label="Write a comment" placeholder="Write a comment…" value={text} onChange={(e) => setText(e.target.value)} />
        <div className="fg-row-end">
          {mr.state !== 'merged' && (
            <button type="button" className="fg-btn" onClick={() => act(ctx, 'PUT', api, { state_event: mr.state === 'open' ? 'close' : 'reopen' })}>
              {mr.state === 'open' ? 'Close merge request' : 'Reopen merge request'}
            </button>
          )}
          <button type="submit" className="fg-btn primary" disabled={!text.trim()}>
            Comment
          </button>
        </div>
      </form>
    </section>
  );
}

export function MergeRequest({ ctx }: { ctx: Ctx }) {
  const { p } = ctx;
  const mr = p.mr as J;
  const tabs: [string, string, string, number | null][] = [
    ['overview', 'Overview', '', (mr.notes as number) || null],
    ['commits', 'Commits', '/commits', (p.commits as J[]).length],
    ['pipelines', 'Pipelines', '/pipelines', (p.pipelines as J[]).length],
    ['diffs', 'Changes', '/diffs', (p.files as J[]).length],
  ];
  return (
    <div className="fg-stack">
      <header className="fg-stack">
        <h1 className="fg-h1">
          {mr.title} <span className="fg-muted">!{mr.iid}</span>
        </h1>
        <div className="fg-row fg-wrap fg-muted">
          <StatePill state={mr.state} draft={mr.draft} />
          <span>
            <strong>{mr.author}</strong> requested to merge
          </span>
          {mr.sourceExists ? (
            <Link ctx={ctx} to={at(ctx, `tree/${enc(mr.source)}`)} className="fg-branch">
              {mr.source}
            </Link>
          ) : (
            <code className="fg-branch">{mr.source}</code>
          )}
          <span>into</span>
          <Link ctx={ctx} to={at(ctx, `tree/${enc(mr.target)}`)} className="fg-branch">
            {mr.target}
          </Link>
          <span>{ago(mr.createdAt, p.now)}</span>
        </div>
      </header>
      <nav className="gl-tabs" aria-label="Merge request">
        {tabs.map(([id, label, path, n]) => (
          <Link key={id} ctx={ctx} to={at(ctx, `merge_requests/${mr.iid}${path}`)} className={p.tab === id ? 'active' : ''}>
            {label}
            {n !== null && <span className="fg-counter">{n}</span>}
          </Link>
        ))}
      </nav>
      {p.tab === 'overview' && (
        <>
          <div className="fg-box fg-pad">
            <UserText text={mr.body} empty="No description." />
            {(mr.reviewers as string[]).length > 0 && <p className="fg-muted small">Review requested from {mr.reviewers.join(', ')}</p>}
          </div>
          <Widget key={mr.sha} ctx={ctx} />
          <Activity ctx={ctx} />
        </>
      )}
      {p.tab === 'commits' && (
        <ul className="fg-box fg-list">
          {(p.commits as J[]).map((c) => (
            <CommitRow key={c.sha} ctx={ctx} c={c} now={p.now} />
          ))}
        </ul>
      )}
      {p.tab === 'pipelines' && (
        <>
          <div className="fg-row-end">
            <button type="button" className="fg-btn" onClick={() => act(ctx, 'POST', projectApi(ctx, `/merge_requests/${mr.iid}/pipelines`), undefined, 'Pipeline created.')}>
              Run pipeline
            </button>
          </div>
          <PipelineRows ctx={ctx} rows={p.pipelines} empty="There are no pipelines for this merge request yet." />
        </>
      )}
      {p.tab === 'diffs' && <DiffView files={p.files} />}
    </div>
  );
}
