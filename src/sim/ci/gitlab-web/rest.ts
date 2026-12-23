/**
 * A part of GitLab's REST API at https://gitlab.com/api/v4: projects and their merge settings, merge requests,
 * pipelines, jobs, CI/CD variables, protected branches, environments. The pages' buttons, `glab api` and curl
 * (with a `PRIVATE-TOKEN` header) use it; every write goes through the same code as `glab`.
 */
import { iso, runEnd } from '../../forge';
import type { CiJob, CiRun, Deployment, ForgeVariable, PullRequest } from '../../forge/types';
import type { HttpResult, Request } from '../../net';
import type { SimState } from '../../state';
import { isProtectedRef, playGitlabJob, protectedRefs, retryable, retryGitlabJob, SHARED_RUNNER_TAGS, startGitlabPipeline } from '../gitlab';
import { byNewest, headPipeline, jobWord, mrPipelines, pipelineWord } from '../glstatus';
import { addNote, approveMr, cancelAutoMerge, canAutoMerge, closeMr, hasApproved, mergeMr, mergeStatus, openMr, reopenMr, setAutoMerge, setTitle, settleMrs, unapproveMr } from '../mrs';
import { findPull, latestReviews, prCommits, prTrees, pullsOf } from '../pulls';
import { defaultBranch, type RepoCtx } from '../web/common';
import { treeStats } from '../../git/ops';
import { environmentsOf, GL_HOST, GL_USER, GL_WEB_TOKEN, gitlabProjects, projectCtx, projectId } from './common';
import { slugOf } from '../../forge';

type J = Record<string, unknown>;

const json = (status: number, data?: unknown): HttpResult => ({
  kind: 'response',
  res: { status, body: data === undefined ? '' : JSON.stringify(data), headers: { 'Content-Type': 'application/json' } },
});
const text = (status: number, body: string): HttpResult => ({ kind: 'response', res: { status, body, headers: { 'Content-Type': 'text/plain' } } });
const fail = (status: number, message: unknown) => json(status, { message });
const notFound = (what: string) => fail(404, `404 ${what} Not Found`);
const missing = (name: string) => json(400, { error: `${name} is missing` });
const notAllowed = () => fail(405, '405 Method Not Allowed');
const notSimulated = (what: string) => fail(501, `opsipelago: ${what} is real, but not simulated here`);

/** The request's parameters: the query string and a JSON or form body. */
function params(req: Request, q: URLSearchParams): J | null {
  const out: J = Object.fromEntries(q);
  if (!req.body) return out;
  if (/^\s*[{[]/.test(req.body)) {
    try {
      const b = JSON.parse(req.body);
      return b && typeof b === 'object' && !Array.isArray(b) ? { ...out, ...b } : null;
    } catch {
      return null;
    }
  }
  return { ...out, ...Object.fromEntries(new URLSearchParams(req.body)) };
}

const str = (v: unknown): string | undefined => (v === undefined || v === null ? undefined : String(v));
const bool = (v: unknown): boolean | undefined => (v === undefined || v === null ? undefined : v === true || v === 'true' || v === '1' || v === 1);
const user = (username: string) => ({ username, name: username, state: 'active', web_url: `https://${GL_HOST}/${username}` });

// ------------------------------------------------------------------ representations

const web = (c: RepoCtx, path: string) => `https://${GL_HOST}/${c.slug}/-/${path}`;

export const runRef = (run: CiRun) => (run.pr ? `refs/merge-requests/${run.pr.number}/head` : run.tag ?? run.branch);

function projectJson(c: RepoCtx): J {
  return {
    id: projectId(c.slug),
    name: c.name,
    path: c.name,
    path_with_namespace: c.slug,
    default_branch: defaultBranch(c.remote),
    visibility: 'private',
    http_url_to_repo: c.url,
    web_url: `https://${GL_HOST}/${c.slug}`,
    only_allow_merge_if_pipeline_succeeds: !!c.repo.mergeSettings?.pipelinesMustSucceed,
    remove_source_branch_after_merge: c.repo.mergeSettings?.removeSourceBranch ?? true,
    merge_method: 'merge',
  };
}

function pipelineJson(c: RepoCtx, run: CiRun, full = false): J {
  const status = pipelineWord(run, c.now);
  const done = status === 'success' || status === 'failed' || status === 'canceled';
  return {
    id: run.id,
    iid: run.number,
    project_id: projectId(c.slug),
    sha: run.sha,
    ref: runRef(run),
    status,
    source: run.event,
    created_at: iso(run.createdAt),
    updated_at: iso(Math.min(c.now, runEnd(run))),
    web_url: web(c, `pipelines/${run.id}`),
    ...(full ? { user: user(run.actor), yaml_errors: run.error ?? null, tag: !!run.tag, finished_at: done ? iso(runEnd(run)) : null, duration: done ? Math.round((runEnd(run) - run.createdAt) / 1000) : null } : {}),
  };
}

function jobJson(c: RepoCtx, run: CiRun, job: CiJob): J {
  const status = jobWord(job, c.now);
  const started = job.startedAt !== undefined && job.startedAt <= c.now;
  const done = started && job.completedAt !== undefined && job.completedAt <= c.now;
  return {
    id: job.id,
    name: job.name,
    stage: job.stage ?? 'test',
    status,
    ref: runRef(run),
    tag: !!run.tag,
    allow_failure: !!job.allowFailure,
    created_at: iso(run.createdAt),
    started_at: started ? iso(job.startedAt!) : null,
    finished_at: done ? iso(job.completedAt!) : null,
    duration: done ? (job.completedAt! - job.startedAt!) / 1000 : null,
    failure_reason: status === 'failed' ? 'script_failure' : undefined,
    tag_list: job.labels ?? [],
    user: user(run.actor),
    pipeline: pipelineJson(c, run),
    web_url: web(c, `jobs/${job.id}`),
  };
}

export function mrJson(c: RepoCtx, mr: PullRequest): J {
  const status = mergeStatus(c.repo, c.remote, mr, c.now);
  const head = headPipeline(c.repo, mr);
  const { from, to } = prTrees(c.remote, mr);
  return {
    id: 340_000_000 + projectId(c.slug) % 100_000 + mr.number,
    iid: mr.number,
    project_id: projectId(c.slug),
    title: mr.title,
    description: mr.body,
    state: mr.state === 'open' ? 'opened' : mr.state,
    created_at: iso(mr.createdAt),
    updated_at: iso(mr.updatedAt),
    merged_by: mr.mergedBy ? user(mr.mergedBy) : null,
    merged_at: mr.mergedAt ? iso(mr.mergedAt) : null,
    closed_at: mr.state === 'closed' && mr.closedAt ? iso(mr.closedAt) : null,
    target_branch: mr.base,
    source_branch: mr.head,
    author: user(mr.author),
    reviewers: mr.requestedReviewers.map(user),
    labels: mr.labels,
    draft: !!mr.draft,
    merge_when_pipeline_succeeds: !!mr.autoMerge,
    merge_status: status === 'conflict' || status === 'broken_status' ? 'cannot_be_merged' : 'can_be_merged',
    detailed_merge_status: status,
    sha: mr.headSha,
    merge_commit_sha: mr.mergeCommit ?? null,
    user_notes_count: mr.comments.filter((n) => !n.system).length,
    force_remove_source_branch: !!mr.removeSource,
    squash: !!mr.squash,
    references: { short: `!${mr.number}`, relative: `!${mr.number}`, full: `${c.slug}!${mr.number}` },
    web_url: web(c, `merge_requests/${mr.number}`),
    has_conflicts: status === 'conflict',
    changes_count: String(treeStats(c.remote, from, to).length),
    head_pipeline: head ? pipelineJson(c, head, true) : null,
  };
}

const variableJson = (key: string, v: ForgeVariable): J => ({ variable_type: v.file ? 'file' : 'env_var', key, value: v.value, protected: !!v.protected, masked: !!v.masked, raw: false, environment_scope: '*', description: null });

function deploymentJson(c: RepoCtx, d: Deployment): J {
  const run = c.repo.runs.find((r) => r.id === d.runId);
  const job = run?.jobs.find((j) => j.name === d.job);
  return {
    id: 990_000_000 + d.iid,
    iid: d.iid,
    ref: d.ref,
    sha: d.sha,
    status: d.finishedAt > c.now ? 'running' : d.status,
    created_at: iso(d.startedAt),
    updated_at: iso(Math.min(c.now, d.finishedAt)),
    environment: { id: environmentsOf(c).find((e) => e.name === d.environment)?.id, name: d.environment, external_url: d.url ?? null },
    deployable: run && job ? { id: job.id, name: job.name, status: jobWord(job, c.now), pipeline: { id: run.id } } : null,
  };
}

// ------------------------------------------------------------------ variables

const VARIABLE_KEY = /^[A-Za-z0-9_]+$/;

/** GitLab's checks on a variable: returns the error body's `message`, or null. Shared with `glab variable`. */
export function variableProblem(key: string, value: string, masked: boolean): J | null {
  if (!VARIABLE_KEY.test(key)) return { key: ["can contain only letters, digits and '_'."] };
  // Masked values are one line, without spaces, of 8 characters or more.
  if (masked && !/^\S{8,}$/.test(value)) return { value: ['is invalid'] };
  return null;
}

function variables(c: RepoCtx, method: string, key: string | undefined, b: J): HttpResult {
  const store = c.repo.variables;
  if (!key) {
    if (method === 'GET') return json(200, Object.entries(store).map(([k, v]) => variableJson(k, v)));
    if (method !== 'POST') return notAllowed();
    const k = str(b.key);
    if (k === undefined) return missing('key');
    if (b.value === undefined) return missing('value');
    const value = String(b.value);
    const bad = variableProblem(k, value, !!bool(b.masked));
    if (bad) return fail(400, bad);
    if (store[k]) return fail(400, { key: [`(${k}) has already been taken`] });
    store[k] = { value, protected: !!bool(b.protected), masked: !!bool(b.masked), file: b.variable_type === 'file', updatedAt: c.now };
    return json(201, variableJson(k, store[k]));
  }
  const cur = store[key];
  if (!cur) return notFound('Variable');
  if (method === 'GET') return json(200, variableJson(key, cur));
  if (method === 'DELETE') {
    delete store[key];
    return json(204);
  }
  if (method !== 'PUT') return notAllowed();
  const next: ForgeVariable = {
    value: b.value === undefined ? cur.value : String(b.value),
    protected: bool(b.protected) ?? cur.protected,
    masked: bool(b.masked) ?? cur.masked,
    file: b.variable_type === undefined ? cur.file : b.variable_type === 'file',
    updatedAt: c.now,
  };
  const bad = variableProblem(key, next.value, !!next.masked);
  if (bad) return fail(400, bad);
  store[key] = next;
  return json(200, variableJson(key, next));
}

// ------------------------------------------------------------------ merge requests

function mergeRequests(c: RepoCtx, method: string, rest: string[], b: J): HttpResult {
  const { state, url, remote, repo } = c;
  if (!rest.length) {
    if (method === 'GET') {
      const want = str(b.state) ?? 'all';
      const list = pullsOf(repo)
        .filter((m) => (want === 'all' || (want === 'opened' ? 'open' : want) === m.state) && (!b.source_branch || m.head === b.source_branch) && (!b.target_branch || m.base === b.target_branch))
        .sort((x, y) => y.number - x.number);
      return json(200, list.map((m) => mrJson(c, m)));
    }
    if (method !== 'POST') return notAllowed();
    for (const k of ['source_branch', 'target_branch', 'title']) if (b[k] === undefined) return missing(k);
    if (!String(b.title).trim()) return fail(400, { title: ["can't be blank"] });
    const mr = openMr(state, url, remote, { title: String(b.title), body: str(b.description) ?? '', head: String(b.source_branch), base: String(b.target_branch), author: GL_USER, squash: bool(b.squash), removeSource: bool(b.remove_source_branch) });
    if (typeof mr === 'string') return fail(mr.startsWith('Another') ? 409 : 400, [mr]);
    return json(201, mrJson(c, mr));
  }
  const mr = findPull(repo, Number(rest[0]));
  if (!mr) return fail(404, '404 Not found');
  switch (`${method} ${rest.slice(1).join('/')}`) {
    case 'GET ':
      return json(200, mrJson(c, mr));
    case 'PUT ': {
      if (b.title !== undefined) {
        if (!String(b.title).trim()) return fail(400, { title: ["can't be blank"] });
        setTitle(state, mr, String(b.title));
      }
      if (b.description !== undefined) mr.body = String(b.description);
      if (b.squash !== undefined) mr.squash = bool(b.squash) || undefined;
      if (b.remove_source_branch !== undefined) mr.removeSource = bool(b.remove_source_branch) || undefined;
      if (b.labels !== undefined) mr.labels = (Array.isArray(b.labels) ? b.labels.map(String) : String(b.labels).split(',')).map((l) => l.trim()).filter(Boolean);
      if (b.state_event === 'close' && mr.state === 'open') closeMr(state, mr);
      if (b.state_event === 'reopen' && mr.state === 'closed') reopenMr(state, url, remote, mr);
      return json(200, mrJson(c, mr));
    }
    case 'PUT merge': {
      if (b.sha !== undefined && b.sha !== mr.headSha) return fail(409, 'SHA does not match HEAD of source branch: ' + mr.headSha);
      const status = mergeStatus(repo, remote, mr, c.now);
      const opts = { squash: bool(b.squash), removeSource: bool(b.should_remove_source_branch) };
      if ((bool(b.merge_when_pipeline_succeeds) || bool(b.auto_merge)) && canAutoMerge(repo, remote, mr, c.now)) {
        setAutoMerge(state, mr, opts);
        return json(200, mrJson(c, mr));
      }
      if (status === 'conflict' || status === 'broken_status') return fail(422, 'Branch cannot be merged');
      if (status !== 'mergeable') return notAllowed();
      const done = mergeMr(state, url, remote, mr, { by: GL_USER, ...opts, message: str(b.merge_commit_message), squashMessage: str(b.squash_commit_message) });
      return 'error' in done ? fail(422, done.error) : json(200, mrJson(c, mr));
    }
    case 'POST cancel_merge_when_pipeline_succeeds':
      if (!mr.autoMerge) return fail(406, "Can't cancel the automatic merge");
      cancelAutoMerge(state, mr);
      return json(201, mrJson(c, mr));
    case 'POST approve':
      if (mr.state !== 'open' || hasApproved(mr, GL_USER)) return fail(401, '401 Unauthorized');
      approveMr(state, mr, GL_USER);
      return approvals(c, mr, 201);
    case 'POST unapprove':
      if (!hasApproved(mr, GL_USER)) return fail(404, '404 Not found');
      unapproveMr(state, mr, GL_USER);
      return json(201);
    case 'GET approvals':
      return approvals(c, mr, 200);
    case 'GET notes':
      return json(200, [...mr.comments].reverse().map((n) => ({ id: n.id, body: n.body, author: user(n.user), created_at: iso(n.at), system: !!n.system, noteable_iid: mr.number })));
    case 'POST notes': {
      const body = str(b.body);
      if (body === undefined) return missing('body');
      if (!body.trim()) return fail(400, { note: ["can't be blank"] });
      const id = addNote(state, mr, GL_USER, body);
      return json(201, { id, body, author: user(GL_USER), created_at: iso(c.now), system: false, noteable_iid: mr.number });
    }
    case 'GET pipelines':
      return json(200, mrPipelines(repo, mr).map((r) => pipelineJson(c, r)));
    case 'POST pipelines': {
      const run = startGitlabPipeline(state, url, remote, { source: 'merge_request_event', branch: mr.head, sha: mr.headSha, mr });
      return run ? json(201, pipelineJson(c, run, true)) : fail(400, { base: [NO_JOBS] });
    }
    case 'GET commits':
      return json(200, prCommits(remote, mr).reverse().map((sha) => {
        const cm = remote.objects.commits[sha];
        return { id: sha, short_id: sha.slice(0, 8), title: cm.message.split('\n')[0], message: cm.message, author_name: cm.author.name, created_at: iso(cm.committer.time * 1000) };
      }));
  }
  return ['GET', 'POST', 'PUT', 'DELETE'].includes(method) ? json(404, { error: '404 Not Found' }) : notAllowed();
}

function approvals(c: RepoCtx, mr: PullRequest, status: number): HttpResult {
  const by = [...latestReviews(mr).entries()].filter(([, r]) => r.state === 'APPROVED').map(([u]) => ({ user: user(u) }));
  return json(status, { iid: mr.number, project_id: projectId(c.slug), title: mr.title, state: mr.state === 'open' ? 'opened' : mr.state, approved: true, approvals_required: 0, approvals_left: 0, user_has_approved: hasApproved(mr, GL_USER), user_can_approve: mr.state === 'open' && !hasApproved(mr, GL_USER), approved_by: by });
}

// ------------------------------------------------------------------ pipelines and jobs

export const NO_JOBS = 'Pipeline will not run for the selected trigger. The rules configuration prevented any jobs from being added to the pipeline.';

function newPipeline(c: RepoCtx, b: J, source: 'web' | 'api'): HttpResult {
  const ref = str(b.ref);
  if (ref === undefined) return missing('ref');
  const branch = c.remote.heads[ref] ? ref : undefined;
  const sha = c.remote.heads[ref] ?? c.remote.tags[ref];
  if (!sha) return fail(400, { base: ['Reference not found'] });
  const vars: Record<string, string> = {};
  for (const v of Array.isArray(b.variables) ? (b.variables as J[]) : []) if (v?.key) vars[String(v.key)] = String(v.value ?? '');
  const run = startGitlabPipeline(c.state, c.url, c.remote, { source, branch, tag: branch ? undefined : ref, sha, variables: Object.keys(vars).length ? vars : undefined });
  if (!run) return fail(400, { base: [c.repo.runs.length || c.remote.heads[ref] ? NO_JOBS : 'Missing CI config file'] });
  return json(201, pipelineJson(c, run, true));
}

function pipelines(c: RepoCtx, method: string, rest: string[], b: J): HttpResult {
  if (!rest.length) {
    if (method !== 'GET') return notAllowed();
    const list = [...c.repo.runs].sort(byNewest).filter((r) => (!b.ref || runRef(r) === b.ref) && (!b.status || pipelineWord(r, c.now) === b.status) && (!b.sha || r.sha === b.sha) && (!b.source || r.event === b.source));
    return json(200, list.slice(0, Number(b.per_page ?? 20)).map((r) => pipelineJson(c, r)));
  }
  const run = rest[0] === 'latest' ? [...c.repo.runs].sort(byNewest).find((r) => r.branch === (str(b.ref) ?? defaultBranch(c.remote)) && !r.pr) : c.repo.runs.find((r) => String(r.id) === rest[0]);
  if (!run) return fail(404, '404 Not found');
  switch (`${method} ${rest.slice(1).join('/')}`) {
    case 'GET ':
      return json(200, pipelineJson(c, run, true));
    case 'GET jobs':
      return json(200, run.jobs.map((j) => jobJson(c, run, j)));
    case 'POST retry': {
      // Every failed job gets a new try; what they made the pipeline skip runs after them.
      for (const j of run.jobs.filter((x) => ['failed', 'canceled'].includes(jobWord(x, c.now)))) if (retryable(j)) retryGitlabJob(c.state, c.url, c.remote, run, j);
      return json(201, pipelineJson(c, run, true));
    }
    case 'POST cancel':
      return notSimulated('cancelling a pipeline');
    case 'DELETE ':
      return notSimulated('deleting a pipeline');
  }
  return json(404, { error: '404 Not Found' });
}

function jobs(c: RepoCtx, method: string, rest: string[]): HttpResult {
  const all = [...c.repo.runs].sort(byNewest).flatMap((run) => run.jobs.map((job) => ({ run, job })));
  if (!rest.length) return method === 'GET' ? json(200, all.map(({ run, job }) => jobJson(c, run, job))) : notAllowed();
  const hit = all.find(({ job }) => String(job.id) === rest[0]);
  if (!hit) return fail(404, '404 Not found');
  const { run, job } = hit;
  switch (`${method} ${rest.slice(1).join('/')}`) {
    case 'GET ':
      return json(200, jobJson(c, run, job));
    case 'GET trace':
      return text(200, visibleLog(job, c.now).map((l) => l + '\n').join(''));
    case 'POST play':
      if (job.status !== 'manual') return fail(400, '400 Bad request - Unplayable Job');
      playGitlabJob(c.state, c.url, c.remote, run, job);
      return json(200, jobJson(c, run, job));
    case 'POST retry':
      if (!retryable(job) || (job.completedAt ?? 0) > c.now) return fail(403, '403 Forbidden - Job is not retryable');
      retryGitlabJob(c.state, c.url, c.remote, run, job);
      return json(201, jobJson(c, run, job));
    case 'POST cancel':
      return notSimulated('cancelling a job');
  }
  return json(404, { error: '404 Not Found' });
}

/** The part of a job's log the clock has reached. */
export function visibleLog(job: CiJob, now: number): string[] {
  const log = job.steps.flatMap((s) => s.log);
  if (job.startedAt === undefined || now < job.startedAt) return [];
  if (job.completedAt === undefined || now >= job.completedAt) return log;
  return log.slice(0, Math.ceil((log.length * (now - job.startedAt)) / (job.completedAt - job.startedAt)));
}

// ------------------------------------------------------------------ repository and environments

function protectedBranches(c: RepoCtx, method: string, name: string | undefined, b: J): HttpResult {
  const list = protectedRefs(c.repo, c.remote);
  const row = (n: string) => ({ id: projectId(n), name: n, push_access_levels: [{ access_level: 40, access_level_description: 'Maintainers' }], merge_access_levels: [{ access_level: 40, access_level_description: 'Maintainers' }], allow_force_push: false });
  if (!name) {
    if (method === 'GET') return json(200, list.map(row));
    if (method !== 'POST') return notAllowed();
    const n = str(b.name)?.trim();
    if (!n) return missing('name');
    if (list.includes(n)) return fail(409, `Protected branch '${n}' already exists`);
    c.repo.protectedBranches = [...list, n];
    return json(201, row(n));
  }
  if (!list.includes(name)) return fail(404, '404 Not found');
  if (method === 'GET') return json(200, row(name));
  if (method !== 'DELETE') return notAllowed();
  c.repo.protectedBranches = list.filter((x) => x !== name);
  return json(204);
}

function branches(c: RepoCtx, method: string, name: string | undefined): HttpResult {
  const row = (n: string) => {
    const sha = c.remote.heads[n];
    return { name: n, default: n === defaultBranch(c.remote), protected: isProtectedRef(c.repo, c.remote, n), commit: { id: sha, short_id: sha.slice(0, 8), title: c.remote.objects.commits[sha]?.message.split('\n')[0] ?? '' }, web_url: web(c, `tree/${n}`) };
  };
  if (!name) return method === 'GET' ? json(200, Object.keys(c.remote.heads).sort().map(row)) : notAllowed();
  if (!c.remote.heads[name]) return notFound('Branch');
  if (method === 'GET') return json(200, row(name));
  if (method !== 'DELETE') return notAllowed();
  if (name === defaultBranch(c.remote)) return fail(405, 'Cannot remove HEAD branch');
  if (isProtectedRef(c.repo, c.remote, name)) return fail(405, 'Protected branch cannot be removed');
  delete c.remote.heads[name];
  return json(204);
}

function runners(c: RepoCtx): HttpResult {
  const shared = { id: 12_270_807, description: 'green-4.saas-linux-small-amd64.runners-manager.gitlab.com/default', active: true, is_shared: true, runner_type: 'instance_type', online: true, status: 'online', tag_list: SHARED_RUNNER_TAGS };
  const own = c.repo.runnerTags?.length ? [{ id: 41_000_000, description: `${c.name}-runner`, active: true, is_shared: false, runner_type: 'project_type', online: true, status: 'online', tag_list: c.repo.runnerTags }] : [];
  return json(200, [...own, shared]);
}

function projectRoute(c: RepoCtx, req: Request, rest: string[], b: J, source: 'web' | 'api'): HttpResult {
  const { method } = req;
  const [a, ...more] = rest;
  switch (a) {
    case undefined: {
      if (method === 'GET') return json(200, projectJson(c));
      if (method !== 'PUT') return method === 'DELETE' ? notSimulated('deleting a project') : notAllowed();
      const s = { ...(c.repo.mergeSettings ?? {}) };
      if (b.only_allow_merge_if_pipeline_succeeds !== undefined) s.pipelinesMustSucceed = bool(b.only_allow_merge_if_pipeline_succeeds);
      if (b.remove_source_branch_after_merge !== undefined) s.removeSourceBranch = bool(b.remove_source_branch_after_merge);
      c.repo.mergeSettings = s;
      return json(200, projectJson(c));
    }
    case 'merge_requests':
      return mergeRequests(c, method, more, b);
    case 'pipeline':
      return method === 'POST' && !more.length ? newPipeline(c, b, source) : notAllowed();
    case 'pipelines':
      return pipelines(c, method, more, b);
    case 'jobs':
      return jobs(c, method, more);
    case 'variables':
      return variables(c, method, more[0], b);
    case 'protected_branches':
      return protectedBranches(c, method, more.length ? more.join('/') : undefined, b);
    case 'repository':
      if (more[0] === 'branches') return branches(c, method, more.length > 1 ? more.slice(1).join('/') : undefined);
      return notSimulated(`the repository API's /${more.join('/')}`);
    case 'runners':
      return method === 'GET' ? runners(c) : notSimulated('changing runners');
    case 'environments': {
      if (method !== 'GET') return notSimulated('changing environments through the API');
      const list = environmentsOf(c).map((e) => {
        const last = latestDeployment(c, e.name);
        return { id: e.id, name: e.name, slug: e.name, state: 'available', external_url: last?.url ?? null, last_deployment: last ? deploymentJson(c, last) : null };
      });
      if (!more[0]) return json(200, list);
      const one = list.find((e) => String(e.id) === more[0]);
      return one ? json(200, one) : fail(404, '404 Not found');
    }
    case 'deployments': {
      if (method !== 'GET') return notSimulated('creating deployments through the API');
      const list = (c.repo.deployments ?? []).filter((d) => d.startedAt <= c.now && (!b.environment || d.environment === b.environment) && (!b.status || deploymentJson(c, d).status === b.status));
      return json(200, (b.sort === 'desc' ? [...list].reverse() : list).map((d) => deploymentJson(c, d)));
    }
  }
  return json(404, { error: '404 Not Found' });
}

/** What an environment runs now: its last successful deployment. */
export function latestDeployment(c: RepoCtx, env: string): Deployment | undefined {
  return [...(c.repo.deployments ?? [])].sort((x, y) => x.finishedAt - y.finishedAt || x.iid - y.iid).filter((d) => d.environment === env && d.status === 'success' && d.finishedAt <= c.now).pop();
}

/** One request to https://gitlab.com/api/v4/… */
export function gitlabApi(state: SimState, req: Request): HttpResult {
  const u = new URL(req.key);
  const token = req.headers?.['private-token'] ?? /^bearer\s+(\S+)$/i.exec(req.headers?.authorization ?? '')?.[1];
  const parts = u.pathname.replace(/^\/api\/v4\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  if (!token) return parts[0] === 'projects' && parts[1] && req.method === 'GET' ? notFound('Project') : fail(401, '401 Unauthorized');
  const b = params(req, u.searchParams);
  if (!b) return json(400, { error: 'The request body could not be parsed as JSON' });
  settleMrs(state);
  if (parts[0] === 'user') return json(200, { id: 21_000_001, ...user(GL_USER) });
  if (parts[0] === 'version') return json(200, { version: '17.5.0-ee', revision: '9d1b2e3f4a5' });
  if (parts[0] !== 'projects') return json(404, { error: '404 Not Found' });
  if (!parts[1]) return json(200, gitlabProjects(state).map((url) => projectJson(projectCtx(state, slugOf(url))!)));
  const byId = /^\d+$/.test(parts[1]) ? gitlabProjects(state).map(slugOf).find((s) => projectId(s) === Number(parts[1])) : parts[1];
  const c = byId ? projectCtx(state, byId) : null;
  if (!c) return notFound('Project');
  const out = projectRoute(c, req, parts.slice(2), b, token === GL_WEB_TOKEN ? 'web' : 'api');
  settleMrs(state);
  return out;
}


