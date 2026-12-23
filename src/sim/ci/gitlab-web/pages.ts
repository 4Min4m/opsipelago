/** Page models for the simulated gitlab.com: pipelines, jobs, merge requests, environments and settings. Only what the clock has revealed. */
import { runEnd } from '../../forge';
import type { CiJob, CiRun, Deployment, PullRequest } from '../../forge/types';
import { commitTree, mergeBase, revList } from '../../git/repo';
import type { SimState } from '../../state';
import { slugOf } from '../../forge';
import { isProtectedRef, parseGitlab, protectedRefs, retryable, SHARED_RUNNER_TAGS } from '../gitlab';
import { byNewest, headPipeline, jobWord, mrPipelines, pipelineWord, stillMoving, type GlStatus } from '../glstatus';
import { canAutoMerge, hasApproved, mergeStatus, mrCommitsAhead } from '../mrs';
import { latestReviews, prCommits, prTrees, pullsOf } from '../pulls';
import { commitJson, commitStatus, repoHeader } from '../web/code';
import { defaultBranch, type RepoCtx } from '../web/common';
import { diffFiles } from '../web/diff';
import { blobText } from '../../git/ops';
import { environmentsOf, GL_USER, gitlabProjects, projectCtx } from './common';
import { latestDeployment, runRef, visibleLog } from './rest';

type J = Record<string, unknown>;

// ------------------------------------------------------------------ pipelines and jobs

export function jobModel(c: RepoCtx, job: CiJob): J {
  const status = jobWord(job, c.now);
  const started = job.startedAt !== undefined && job.startedAt <= c.now;
  const done = started && job.completedAt! <= c.now;
  return {
    id: job.id,
    name: job.name,
    stage: job.stage ?? 'test',
    status,
    warning: status === 'failed' && !!job.allowFailure,
    startedAt: started ? job.startedAt : null,
    finishedAt: done ? job.completedAt : null,
    durationMs: started ? Math.min(c.now, job.completedAt!) - job.startedAt! : null,
    tags: job.labels ?? [],
    environment: job.environment ?? null,
    playable: status === 'manual',
    retryable: retryable(job) && !!done,
    stuck: job.status === 'stuck',
  };
}

/** The pipeline's status as its badge says it: passed, passed with warnings, blocked... */
function badge(run: CiRun, word: GlStatus, now: number): string {
  if (word === 'success') return run.jobs.some((j) => j.allowFailure && jobWord(j, now) === 'failed') ? 'warning' : 'passed';
  return word === 'manual' ? 'blocked' : word;
}

function stagesOf(c: RepoCtx, run: CiRun): J[] {
  const out: { name: string; jobs: CiJob[] }[] = [];
  for (const j of run.jobs) {
    const name = j.stage ?? 'test';
    const last = out.find((s) => s.name === name);
    if (last) last.jobs.push(j);
    else out.push({ name, jobs: [j] });
  }
  const order: GlStatus[] = ['failed', 'running', 'pending', 'canceled', 'created', 'manual', 'success', 'skipped'];
  return out.map((s) => {
    const words = s.jobs.map((j) => (j.allowFailure && jobWord(j, c.now) === 'failed' ? 'success' : jobWord(j, c.now)));
    return { name: s.name, status: order.find((w) => words.includes(w)) ?? 'created', jobs: s.jobs.map((j) => jobModel(c, j)) };
  });
}

export function pipelineModel(c: RepoCtx, run: CiRun): J {
  const word = pipelineWord(run, c.now);
  const done = !stillMoving(run, c.now) && word !== 'pending' && word !== 'running';
  return {
    id: run.id,
    iid: run.number,
    status: word,
    badge: badge(run, word, c.now),
    title: run.title,
    ref: run.tag ?? run.branch,
    fullRef: runRef(run),
    tag: !!run.tag,
    mr: run.pr?.number ?? null,
    sha: run.sha,
    actor: run.actor,
    source: run.event,
    latest: !run.tag && c.remote.heads[run.branch] === run.sha && headOfRef(c, run) === run.id,
    createdAt: run.createdAt,
    finishedAt: done ? runEnd(run) : null,
    durationMs: Math.max(0, Math.min(c.now, runEnd(run)) - run.createdAt),
    error: run.error ?? null,
    variables: Object.entries(run.inputs ?? {}).map(([key, value]) => ({ key, value })),
    stages: stagesOf(c, run),
    canRetry: run.jobs.some((j) => ['failed', 'canceled'].includes(jobWord(j, c.now))) && done,
  };
}

const headOfRef = (c: RepoCtx, run: CiRun) => [...c.repo.runs].filter((r) => r.branch === run.branch && !!r.pr === !!run.pr).sort(byNewest)[0]?.id;

export function pipelinesPage(c: RepoCtx, q: URLSearchParams): J {
  const scope = q.get('scope');
  const ref = q.get('ref');
  const all = [...c.repo.runs].sort(byNewest);
  const done = (r: CiRun) => ['success', 'failed', 'canceled'].includes(pipelineWord(r, c.now));
  const list = all.filter((r) => (!ref || r.branch === ref || r.tag === ref) && (scope === 'finished' ? done(r) : scope === 'branches' ? !r.tag && !r.pr : scope === 'tags' ? !!r.tag : true)).filter((r) => !q.get('status') || pipelineWord(r, c.now) === q.get('status'));
  return {
    page: 'pipelines',
    title: `Pipelines · ${c.slug}`,
    repo: repoHeader(c, 'pipelines'),
    scope,
    ref,
    status: q.get('status'),
    branches: Object.keys(c.remote.heads).sort(),
    total: list.length,
    pipelines: list.slice(0, 30).map((r) => pipelineModel(c, r)),
    live: list.some((r) => stillMoving(r, c.now)),
  };
}

export function pipelinePage(c: RepoCtx, run: CiRun, tab: string): J {
  const failed = run.jobs.filter((j) => jobWord(j, c.now) === 'failed');
  return {
    page: 'pipeline',
    tab,
    title: `Pipeline (#${run.id}) · ${c.slug}`,
    repo: repoHeader(c, 'pipelines'),
    pipeline: pipelineModel(c, run),
    failures: failed.map((j) => ({ id: j.id, name: j.name, stage: j.stage ?? 'test', tail: visibleLog(j, c.now).slice(-14) })),
    live: stillMoving(run, c.now),
  };
}

export function newPipelinePage(c: RepoCtx, q: URLSearchParams): J {
  return { page: 'pipeline-new', title: `New pipeline · ${c.slug}`, repo: repoHeader(c, 'pipelines'), branches: Object.keys(c.remote.heads).sort(), tags: Object.keys(c.remote.tags).sort(), ref: q.get('ref') ?? defaultBranch(c.remote) };
}

export function jobsPage(c: RepoCtx, q: URLSearchParams): J {
  const want = q.get('statuses')?.toLowerCase();
  const rows = [...c.repo.runs].sort(byNewest).flatMap((run) => run.jobs.map((job) => ({ ...jobModel(c, job), pipeline: run.id, ref: run.tag ?? run.branch, sha: run.sha })));
  const list = want ? rows.filter((r) => (r as J).status === want) : rows;
  return { page: 'jobs', title: `Jobs · ${c.slug}`, repo: repoHeader(c, 'jobs'), status: want ?? null, jobs: list.slice(0, 60), total: list.length, live: c.repo.runs.some((r) => stillMoving(r, c.now)) };
}

export function jobPage(c: RepoCtx, run: CiRun, job: CiJob): J {
  const m = jobModel(c, job);
  const waitsFor = job.status === 'created' ? run.jobs.filter((j) => job.needs.includes(j.name) && !['success', 'skipped'].includes(jobWord(j, c.now))).map((j) => j.name) : [];
  return {
    page: 'job',
    title: `${job.name} (#${job.id}) · Jobs · ${c.slug}`,
    repo: repoHeader(c, 'jobs'),
    pipeline: pipelineModel(c, run),
    job: { ...m, waitsFor, coverage: null, trace: visibleLog(job, c.now), last: job.environment ? deployNote(c, job) : null },
    live: (job.completedAt ?? 0) > c.now,
  };
}

function deployNote(c: RepoCtx, job: CiJob): string | null {
  const last = latestDeployment(c, job.environment!);
  if (!last) return `This job deploys to ${job.environment}.`;
  return last.jobId === job.id ? `This job is deployed to ${job.environment}.` : `This job is an out-of-date deployment to ${job.environment}.`;
}

// ------------------------------------------------------------------ merge requests

function mrRow(c: RepoCtx, mr: PullRequest): J {
  const run = headPipeline(c.repo, mr);
  return {
    slug: c.slug,
    iid: mr.number,
    title: mr.title,
    author: mr.author,
    state: mr.state,
    draft: !!mr.draft,
    createdAt: mr.createdAt,
    mergedAt: mr.mergedAt ?? null,
    source: mr.head,
    target: mr.base,
    labels: mr.labels,
    notes: mr.comments.filter((n) => !n.system).length,
    approved: [...latestReviews(mr).values()].some((r) => r.state === 'APPROVED'),
    pipeline: run ? pipelineWord(run, c.now) : null,
    autoMerge: !!mr.autoMerge,
  };
}

export function mrsPage(c: RepoCtx, q: URLSearchParams): J {
  const state = q.get('state') ?? 'opened';
  const all = pullsOf(c.repo);
  const count = (s: string) => all.filter((m) => m.state === s).length;
  const rows = all.filter((m) => state === 'all' || m.state === (state === 'opened' ? 'open' : state)).sort((a, b) => b.number - a.number);
  return { page: 'mrs', title: `Merge requests · ${c.slug}`, repo: repoHeader(c, 'mrs'), state, counts: { opened: count('open'), merged: count('merged'), closed: count('closed'), all: all.length }, mrs: rows.map((m) => mrRow(c, m)) };
}

export const MR_TABS = ['overview', 'commits', 'pipelines', 'diffs'] as const;

export function mrPage(c: RepoCtx, mr: PullRequest, tab: string): J {
  const { from, to } = prTrees(c.remote, mr);
  const files = diffFiles(c.remote, from, to);
  const head = headPipeline(c.repo, mr);
  const commits = prCommits(c.remote, mr);
  const status = mergeStatus(c.repo, c.remote, mr, c.now);
  const tip = c.remote.heads[mr.base];
  const mergePipeline = mr.mergeCommit ? [...c.repo.runs].sort(byNewest).find((r) => r.sha === mr.mergeCommit && !r.pr) : undefined;
  return {
    page: 'mr',
    tab,
    title: `${mr.title} (!${mr.number}) · ${c.slug}`,
    repo: repoHeader(c, 'mrs'),
    mr: {
      ...mrRow(c, mr),
      body: mr.body,
      sha: mr.headSha,
      closedAt: mr.closedAt ?? null,
      mergedBy: mr.mergedBy ?? null,
      mergeCommit: mr.mergeCommit ?? null,
      reviewers: mr.requestedReviewers,
      approvedBy: [...latestReviews(mr).entries()].filter(([, r]) => r.state === 'APPROVED').map(([u]) => u),
      youApproved: hasApproved(mr, GL_USER),
      activity: [...mr.comments].sort((a, b) => a.at - b.at || a.id - b.id),
      sourceExists: !!c.remote.heads[mr.head],
      behind: tip && mr.state === 'open' ? revList(c.remote, [tip], [mr.headSha]).length : 0,
      squash: !!mr.squash,
      removeSource: !!mr.removeSource,
    },
    merge: { status, canAutoMerge: canAutoMerge(c.repo, c.remote, mr, c.now), mustSucceed: !!c.repo.mergeSettings?.pipelinesMustSucceed },
    pipeline: head ? pipelineModel(c, head) : null,
    mergePipeline: mergePipeline ? pipelineModel(c, mergePipeline) : null,
    pipelines: mrPipelines(c.repo, mr).map((r) => pipelineModel(c, r)),
    commits: [...commits].reverse().map((s) => commitJson(c, s)),
    files,
    live: (mr.state === 'open' && !!head && stillMoving(head, c.now)) || (!!mergePipeline && stillMoving(mergePipeline, c.now)),
  };
}

export function newMrPage(c: RepoCtx, q: URLSearchParams): J {
  const def = defaultBranch(c.remote);
  const branches = Object.keys(c.remote.heads).sort();
  const source = q.get('merge_request[source_branch]') ?? '';
  const target = q.get('merge_request[target_branch]') ?? def;
  const base = { page: 'mr-new', title: `New merge request · ${c.slug}`, repo: repoHeader(c, 'mrs'), branches, source, target, removeSource: c.repo.mergeSettings?.removeSourceBranch ?? true };
  const [a, b] = [c.remote.heads[source], c.remote.heads[target]];
  if (!a || !b || source === target) return { ...base, ready: false, commits: [], files: [], problem: source && !a ? `The branch ${source} does not exist.` : null };
  const open = pullsOf(c.repo).find((p) => p.state === 'open' && p.head === source && p.base === target);
  const mb = mergeBase(c.remote, b, a);
  const list = revList(c.remote, [a], [b]);
  return {
    ...base,
    ready: true,
    commits: list.map((s) => commitJson(c, s)),
    files: diffFiles(c.remote, mb ? commitTree(c.remote, mb) : {}, commitTree(c.remote, a)),
    problem: open ? `Another open merge request already exists for this source branch: !${open.number}` : mrCommitsAhead(c.remote, source, target) ? null : `There are no commits on ${source} that aren't on ${target} yet.`,
  };
}

// ------------------------------------------------------------------ environments

function deploymentModel(c: RepoCtx, d: Deployment): J {
  const run = c.repo.runs.find((r) => r.id === d.runId);
  const job = run?.jobs.find((j) => j.name === d.job);
  const latest = latestDeployment(c, d.environment);
  return {
    iid: d.iid,
    status: d.finishedAt > c.now ? 'running' : d.status,
    latest: latest?.iid === d.iid,
    ref: d.ref,
    sha: d.sha,
    title: c.remote.objects.commits[d.sha]?.message.split('\n')[0] ?? '',
    job: d.job,
    jobId: job?.id ?? d.jobId,
    pipeline: d.runId,
    actor: run?.actor ?? GL_USER,
    at: d.startedAt,
    url: d.url ?? null,
    /** The job can run again (a rollback re-runs an earlier deployment's job). */
    canRedeploy: !!job && retryable(job) && job.completedAt! <= c.now && d.status === 'success' && d.finishedAt <= c.now,
  };
}

const started = (c: RepoCtx, env?: string) => (c.repo.deployments ?? []).filter((d) => d.startedAt <= c.now && (!env || d.environment === env));
const deploying = (c: RepoCtx) => (c.repo.deployments ?? []).some((d) => d.finishedAt > c.now);

export function environmentsPage(c: RepoCtx): J {
  const rows = environmentsOf(c).map((e) => {
    const all = started(c, e.name);
    const latest = latestDeployment(c, e.name);
    const newest = all[all.length - 1];
    // Manual jobs of the newest pipeline that would deploy here.
    const waiting = [...c.repo.runs].sort(byNewest).slice(0, 5).flatMap((r) => r.jobs.filter((j) => jobWord(j, c.now) === 'manual' && envName(c, r, j) === e.name).map((j) => ({ id: j.id, name: j.name, pipeline: r.id, sha: r.sha })))[0];
    return { ...e, url: latest?.url ?? null, latest: latest ? deploymentModel(c, latest) : null, newest: newest && newest.iid !== latest?.iid ? deploymentModel(c, newest) : null, waiting: waiting ?? null, count: all.length };
  });
  return { page: 'environments', title: `Environments · ${c.slug}`, repo: repoHeader(c, 'environments'), environments: rows, live: deploying(c) };
}

/** Which environment a job that hasn't run yet would deploy to (from the pipeline's own config). */
function envName(c: RepoCtx, run: CiRun, job: CiJob): string | null {
  if (job.environment) return job.environment;
  const e = commitTree(c.remote, run.sha)['.gitlab-ci.yml'];
  const cfg = e ? parseGitlab(blobText(c.remote, e.sha)) : null;
  const env = cfg && !('error' in cfg) ? cfg.jobs[job.name]?.environment : null;
  return env ? String(typeof env === 'object' ? env.name : env) : null;
}

export function environmentPage(c: RepoCtx, id: number): J | null {
  const env = environmentsOf(c).find((e) => e.id === id);
  if (!env) return null;
  const list = started(c, env.name).reverse();
  return { page: 'environment', title: `${env.name} · Environments · ${c.slug}`, repo: repoHeader(c, 'environments'), environment: { ...env, url: latestDeployment(c, env.name)?.url ?? null }, deployments: list.slice(0, 30).map((d) => deploymentModel(c, d)), live: deploying(c) };
}

// ------------------------------------------------------------------ settings and the dashboard

export const SETTINGS = ['ci_cd', 'repository', 'merge_requests'] as const;

export function settingsPage(c: RepoCtx, section: string): J {
  const def = defaultBranch(c.remote);
  const base = { page: 'settings', section, repo: repoHeader(c, 'settings') };
  if (section === 'repository') {
    const heads = Object.keys(c.remote.heads).sort();
    return { ...base, title: `Repository Settings · ${c.slug}`, branches: heads, protected: protectedRefs(c.repo, c.remote).map((name) => ({ name, default: name === def, wildcard: name.includes('*'), matches: heads.filter((h) => isProtectedRef({ ...c.repo, protectedBranches: [name] }, { ...c.remote, protectedBranches: undefined }, h)) })) };
  }
  if (section === 'merge_requests') return { ...base, title: `Merge requests Settings · ${c.slug}`, mustSucceed: !!c.repo.mergeSettings?.pipelinesMustSucceed, removeSource: c.repo.mergeSettings?.removeSourceBranch ?? true };
  return {
    ...base,
    title: `CI/CD Settings · ${c.slug}`,
    variables: Object.entries(c.repo.variables).map(([key, v]) => ({ key, value: v.value, type: v.file ? 'file' : 'env_var', protected: !!v.protected, masked: !!v.masked, updatedAt: v.updatedAt })),
    runners: { project: c.repo.runnerTags?.length ? [{ name: `${c.name}-runner`, tags: c.repo.runnerTags }] : [], instance: SHARED_RUNNER_TAGS },
  };
}

export function dashboardPage(state: SimState): J {
  const projects = gitlabProjects(state).map((url) => {
    const c = projectCtx(state, slugOf(url))!;
    const def = defaultBranch(c.remote);
    const tip = c.remote.heads[def];
    return { slug: c.slug, openMrs: pullsOf(c.repo).filter((p) => p.state === 'open').length, updated: tip ? (c.remote.objects.commits[tip]?.committer.time ?? 0) * 1000 : 0, status: tip ? commitStatus(c, tip) : null, mrs: pullsOf(c.repo).filter((p) => p.state === 'open').map((m) => mrRow(c, m)) };
  });
  return { page: 'dashboard', title: 'Projects · GitLab', projects: projects.map(({ mrs: _m, ...p }) => p), mrs: projects.flatMap((p) => p.mrs) };
}
