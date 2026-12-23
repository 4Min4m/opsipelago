import { act, Link, type Ctx, type J, type Site } from '../forge/common';

export const enc = (s: string) => s.split('/').map(encodeURIComponent).join('/');

/** GitLab's addresses: everything about a project lives under `/-/`. */
export const GITLAB: Site = {
  host: 'gitlab.com',
  root: '/-',
  newRequest: 'New merge request',
  compare: 'Create merge request',
  requestMark: '!',
  newRequestUrl: (slug, base, branch) => `/${slug}/-/merge_requests/new?${new URLSearchParams({ 'merge_request[source_branch]': branch, ...(base ? { 'merge_request[target_branch]': base } : {}) })}`,
  requestUrl: (slug, n) => `/${slug}/-/merge_requests/${n}`,
  branchApi: (slug, branch) => `/projects/${encodeURIComponent(slug)}/repository/branches/${encodeURIComponent(branch)}`,
};

/** The project's address in the REST API. */
export const projectApi = (ctx: Ctx, path = '') => `/projects/${encodeURIComponent(ctx.p.repo!.slug)}${path}`;
/** The project's address on the site: `at(ctx, 'pipelines/12')`. */
export const at = (ctx: Ctx, path: string) => `/${ctx.p.repo!.slug}/-/${path}`;

const STATUS: Record<string, [symbol: string, tone: string, label: string]> = {
  success: ['✓', 'ok', 'Passed'],
  passed: ['✓', 'ok', 'Passed'],
  warning: ['!', 'warn', 'Warning'],
  failed: ['✕', 'bad', 'Failed'],
  running: ['●', 'info', 'Running'],
  pending: ['‖', 'warn', 'Pending'],
  created: ['○', 'muted', 'Created'],
  canceled: ['⊘', 'muted', 'Canceled'],
  skipped: ['»', 'muted', 'Skipped'],
  manual: ['▸', 'muted', 'Manual'],
  blocked: ['▸', 'muted', 'Blocked'],
};

export function CiIcon({ status, name }: { status: string; name?: string }) {
  const [symbol, tone, label] = STATUS[status] ?? STATUS.created;
  const text = name ? `${name}: ${label.toLowerCase()}` : label;
  return (
    <span className={`gl-icon ${tone}${status === 'running' ? ' spin' : ''}`} role="img" aria-label={text} title={text}>
      {symbol}
    </span>
  );
}

/** The status pill of a pipeline or a job: "✓ Passed", "▸ Blocked". */
export function CiBadge({ status }: { status: string }) {
  const [symbol, tone, label] = STATUS[status] ?? STATUS.created;
  return (
    <span className={`gl-badge ${tone}`}>
      <span aria-hidden className={status === 'running' ? 'spin' : undefined}>
        {symbol}
      </span>{' '}
      {label}
    </span>
  );
}

/** A pipeline's stages in one row of icons; each opens the pipeline. */
export function StageIcons({ ctx, pipeline }: { ctx: Ctx; pipeline: J }) {
  return (
    <span className="gl-stages">
      {(pipeline.stages as J[]).map((s) => (
        <Link key={s.name} ctx={ctx} to={at(ctx, `pipelines/${pipeline.id}`)}>
          <CiIcon status={s.status} name={`${s.name} stage`} />
        </Link>
      ))}
    </span>
  );
}

/** Play (manual) and retry (finished) buttons of a job. */
export function JobAction({ ctx, job, label }: { ctx: Ctx; job: J; label?: boolean }) {
  const go = (what: 'play' | 'retry') => {
    if (!act(ctx, 'POST', projectApi(ctx, `/jobs/${job.id}/${what}`))) return;
    // A retry is a new job with its own page.
    if (what === 'retry' && ctx.p.page === 'job') ctx.navigate(at(ctx, `pipelines/${ctx.p.pipeline.id}`));
  };
  if (job.playable)
    return (
      <button type="button" className={label ? 'fg-btn' : 'gl-act'} aria-label={`Run ${job.name}`} title={`Run ${job.name}`} onClick={() => go('play')}>
        {label ? 'Run job' : '▶'}
      </button>
    );
  if (job.retryable)
    return (
      <button type="button" className={label ? 'fg-btn' : 'gl-act'} aria-label={`Retry ${job.name}`} title={`Retry ${job.name}`} onClick={() => go('retry')}>
        {label ? 'Retry' : '↻'}
      </button>
    );
  return null;
}

/** "main", "refs/merge-requests/1" or a tag, linked. */
export function RefLink({ ctx, pipeline }: { ctx: Ctx; pipeline: J }) {
  if (pipeline.mr)
    return (
      <Link ctx={ctx} to={at(ctx, `merge_requests/${pipeline.mr}`)} className="fg-branch">
        !{pipeline.mr}
      </Link>
    );
  return (
    <Link ctx={ctx} to={at(ctx, `tree/${enc(pipeline.ref)}`)} className="fg-branch">
      {pipeline.ref}
    </Link>
  );
}
