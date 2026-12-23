/**
 * Merge requests on the simulated GitLab: opening them (merge request pipelines when the rules ask for them,
 * otherwise the branch pipeline counts), approvals, notes, "Pipelines must succeed", merging on the remote and
 * auto-merge. Shared by `glab mr`, the REST API and the web pages. Records are `PullRequest`s, as on GitHub.
 */
import { firePush } from '../git/hooks';
import { treeFromFlat, writeCommit } from '../git/objects';
import { mergeTrees } from '../git/ops';
import { commitTree, isAncestor, mergeBase } from '../git/repo';
import type { Person, Repo } from '../git/types';
import { forgeRepo, forgeState, nextId, runEnd } from '../forge';
import type { CiRun, ForgeRepo, PullRequest } from '../forge/types';
import type { SimState } from '../state';
import { startGitlabPipeline } from './gitlab';
import { headPipeline, pipelineWord } from './glstatus';
import { addReview, cleanMerge, latestReviews, prCommits, pullsOf } from './pulls';

export const GL_USER = 'student';

const DRAFT = /^\s*(\[draft\]|\(draft\)|draft:)\s*/i;

/** A draft is a merge request whose title says so. */
export const isDraftTitle = (title: string): boolean => DRAFT.test(title);
export const withoutDraft = (title: string): string => title.replace(DRAFT, '');

export function setTitle(host: SimState, mr: PullRequest, title: string): void {
  const draft = isDraftTitle(title);
  if (!!mr.draft !== draft) systemNote(host, mr, GL_USER, draft ? 'marked this merge request as **draft**' : 'marked this merge request as **ready**');
  mr.title = title;
  mr.draft = draft || undefined;
  mr.updatedAt = host.clock;
}

export function addNote(host: SimState, mr: PullRequest, user: string, body: string): number {
  const id = nextId(host, 2_400_000_000);
  mr.comments.push({ id, user, body, at: host.clock });
  mr.updatedAt = host.clock;
  return id;
}

function systemNote(host: SimState, mr: PullRequest, user: string, body: string): void {
  mr.comments.push({ id: nextId(host, 2_400_000_000), user, body, at: host.clock, system: true });
}

// ------------------------------------------------------------------ opening and updating

export interface NewMr {
  title: string;
  body: string;
  head: string;
  base: string;
  author: string;
  reviewers?: string[];
  labels?: string[];
  squash?: boolean;
  removeSource?: boolean;
  /** Starting states: the branch was never pushed through CI, so give its commit the pipeline a push would have. */
  seeded?: boolean;
}

function startMrPipeline(host: SimState, url: string, remote: Repo, mr: PullRequest, actor: string): CiRun | null {
  return startGitlabPipeline(host, url, remote, { source: 'merge_request_event', branch: mr.head, sha: mr.headSha, mr, actor });
}

/** Open a merge request. Returns GitLab's error text, or the merge request. */
export function openMr(host: SimState, url: string, remote: Repo, spec: NewMr): string | PullRequest {
  const repo = forgeRepo(host, url);
  const head = remote.heads[spec.head];
  if (!head) return `Source branch "${spec.head}" does not exist`;
  if (!remote.heads[spec.base]) return `Target branch "${spec.base}" does not exist`;
  if (spec.head === spec.base) return "You can't use same project/branch for source and target";
  const existing = pullsOf(repo).find((p) => p.state === 'open' && p.head === spec.head && p.base === spec.base);
  if (existing) return `Another open merge request already exists for this source branch: !${existing.number}`;
  if (spec.seeded && !repo.runs.some((r) => r.sha === head)) startGitlabPipeline(host, url, remote, { source: 'push', branch: spec.head, sha: head, actor: spec.author });
  const mr: PullRequest = {
    number: pullsOf(repo).reduce((m, p) => Math.max(m, p.number), 0) + 1,
    title: spec.title,
    body: spec.body,
    head: spec.head,
    base: spec.base,
    author: spec.author,
    state: 'open',
    draft: isDraftTitle(spec.title) || undefined,
    headSha: head,
    createdAt: host.clock,
    updatedAt: host.clock,
    reviews: [],
    comments: [],
    requestedReviewers: [...new Set(spec.reviewers ?? [])],
    labels: [...new Set(spec.labels ?? [])],
    squash: spec.squash || undefined,
    removeSource: (spec.removeSource ?? repo.mergeSettings?.removeSourceBranch ?? true) || undefined,
  };
  pullsOf(repo).push(mr);
  startMrPipeline(host, url, remote, mr, spec.author);
  return mr;
}

/** A push moved a source branch: new merge request pipelines, and a pending auto-merge is cancelled. */
export function mrOnPush(host: SimState, url: string, remote: Repo, u: { branch?: string; after: string }): void {
  const repo = forgeState(host).repos[url];
  if (!repo || !u.branch || !remote.objects.commits[u.after]) return;
  for (const mr of pullsOf(repo)) {
    if (mr.state !== 'open' || mr.head !== u.branch || mr.headSha === u.after) continue;
    mr.headSha = u.after;
    mr.updatedAt = host.clock;
    if (mr.autoMerge) {
      delete mr.autoMerge;
      systemNote(host, mr, GL_USER, 'aborted the automatic merge because source branch was updated');
    }
    startMrPipeline(host, url, remote, mr, GL_USER);
  }
}

export function closeMr(host: SimState, mr: PullRequest): void {
  mr.state = 'closed';
  mr.closedAt = host.clock;
  mr.updatedAt = host.clock;
  delete mr.autoMerge;
  systemNote(host, mr, GL_USER, 'closed');
}

export function reopenMr(host: SimState, url: string, remote: Repo, mr: PullRequest): void {
  mr.state = 'open';
  delete mr.closedAt;
  mr.updatedAt = host.clock;
  systemNote(host, mr, GL_USER, 'reopened');
  const tip = remote.heads[mr.head];
  if (!tip || tip === mr.headSha) return;
  mr.headSha = tip;
  startMrPipeline(host, url, remote, mr, GL_USER);
}

export const hasApproved = (mr: PullRequest, user: string): boolean => latestReviews(mr).get(user)?.state === 'APPROVED';

export function approveMr(host: SimState, mr: PullRequest, user: string): void {
  addReview(host, mr, user, 'APPROVED', '');
  systemNote(host, mr, user, 'approved this merge request');
}

export function unapproveMr(host: SimState, mr: PullRequest, user: string): void {
  for (const r of mr.reviews) if (r.user === user && r.state === 'APPROVED') r.state = 'DISMISSED';
  mr.updatedAt = host.clock;
  systemNote(host, mr, user, 'unapproved this merge request');
}

// ------------------------------------------------------------------ can it merge?

/** `detailed_merge_status` of the REST API. */
export type MergeStatus = 'mergeable' | 'not_open' | 'draft_status' | 'conflict' | 'broken_status' | 'ci_must_pass' | 'ci_still_running';

export function mergeStatus(repo: ForgeRepo, remote: Repo, mr: PullRequest, now: number): MergeStatus {
  if (mr.state !== 'open') return 'not_open';
  if (!remote.heads[mr.base] || !remote.heads[mr.head]) return 'broken_status';
  if (mr.draft) return 'draft_status';
  if (!cleanMerge(remote, mr)) return 'conflict';
  if (repo.mergeSettings?.pipelinesMustSucceed) {
    const run = headPipeline(repo, mr);
    const word = run && pipelineWord(run, now);
    if (word === 'running' || word === 'pending' || word === 'created') return 'ci_still_running';
    if (word !== 'success') return 'ci_must_pass';
  }
  return 'mergeable';
}

/** Auto-merge can be set while the head pipeline hasn't finished and nothing else is in the way. */
export function canAutoMerge(repo: ForgeRepo, remote: Repo, mr: PullRequest, now: number): boolean {
  const run = headPipeline(repo, mr);
  const s = mergeStatus(repo, remote, mr, now);
  return !!run && ['running', 'pending', 'created', 'manual'].includes(pipelineWord(run, now)) && (s === 'mergeable' || s === 'ci_still_running' || (s === 'ci_must_pass' && pipelineWord(run, now) === 'manual'));
}

// ------------------------------------------------------------------ merging

export interface MergeOpts {
  by: string;
  squash?: boolean;
  removeSource?: boolean;
  message?: string;
  squashMessage?: string;
}

/** Merge on the remote: a merge commit (over one squashed commit with `squash`), then a push pipeline on the target. */
export function mergeMr(host: SimState, url: string, remote: Repo, mr: PullRequest, opts: MergeOpts): { error: string } | { sha: string } {
  const repo = forgeRepo(host, url);
  const baseTip = remote.heads[mr.base];
  if (!baseTip) return { error: 'Branch cannot be merged' };
  const mb = mergeBase(remote, baseTip, mr.headSha);
  const merged = mergeTrees(remote, mb ? commitTree(remote, mb) : {}, commitTree(remote, baseTip), commitTree(remote, mr.headSha), 'HEAD', mr.head);
  if (Object.keys(merged.conflicts).length) return { error: 'Branch cannot be merged' };
  const squash = opts.squash ?? mr.squash ?? false;
  const removeSource = opts.removeSource ?? mr.removeSource ?? false;
  const who: Person = { name: opts.by, email: `${opts.by}@users.noreply.gitlab.com`, time: Math.floor(host.clock / 1000) };
  let second = mr.headSha;
  if (squash && mb && prCommits(remote, mr).length > 1) {
    const author = { ...remote.objects.commits[mr.headSha].author, time: who.time };
    second = writeCommit(remote.objects, { tree: remote.objects.commits[mr.headSha].tree, parents: [mb], author, committer: who, message: `${(opts.squashMessage ?? mr.title).trimEnd()}\n` });
  }
  const message = `${(opts.message ?? `Merge branch '${mr.head}' into '${mr.base}'\n\n${mr.title}\n\nSee merge request ${repo.slug}!${mr.number}`).trimEnd()}\n`;
  const sha = writeCommit(remote.objects, { tree: treeFromFlat(remote.objects, merged.clean), parents: [baseTip, second], author: who, committer: who, message });
  remote.heads[mr.base] = sha;
  Object.assign(mr, { state: 'merged', baseSha: baseTip, mergedAt: host.clock, closedAt: host.clock, updatedAt: host.clock, mergedBy: opts.by, mergeCommit: sha, mergeMethod: squash ? 'squash' : 'merge' });
  delete mr.autoMerge;
  systemNote(host, mr, opts.by, `merged into ${mr.base}`);
  const alsoUsed = pullsOf(repo).some((p) => p.state === 'open' && p.head === mr.head);
  const def = 'branch' in remote.head ? remote.head.branch : 'main';
  if (removeSource && !alsoUsed && mr.head !== def) delete remote.heads[mr.head];
  firePush(host, url, remote, [{ branch: mr.base, before: baseTip, after: sha }]);
  return { sha };
}

/** "Set to auto-merge": remember how, and merge as soon as the pipeline has succeeded. */
export function setAutoMerge(host: SimState, mr: PullRequest, opts: Pick<MergeOpts, 'squash' | 'removeSource'>): void {
  mr.squash = (opts.squash ?? mr.squash) || undefined;
  mr.removeSource = (opts.removeSource ?? mr.removeSource) || undefined;
  mr.autoMerge = mr.squash ? 'squash' : 'merge';
  mr.updatedAt = host.clock;
  systemNote(host, mr, GL_USER, `enabled an automatic merge when all merge checks for ${mr.headSha.slice(0, 8)} pass`);
}

export function cancelAutoMerge(host: SimState, mr: PullRequest): void {
  delete mr.autoMerge;
  mr.updatedAt = host.clock;
  systemNote(host, mr, GL_USER, 'canceled the automatic merge');
}

/** Merge what is waiting for its pipeline and has got it. The merge happens when the pipeline ended, not when someone looks. */
export function settleMrs(host: SimState): void {
  for (const [url, repo] of Object.entries(host.forge?.repos ?? {})) {
    const remote = repo.kind === 'gitlab' ? host.git?.remotes[url] : undefined;
    if (!remote) continue;
    for (const mr of repo.pulls ?? []) {
      if (mr.state !== 'open' || !mr.autoMerge) continue;
      const run = headPipeline(repo, mr);
      const now = host.clock;
      if (!run || pipelineWord(run, now) !== 'success' || mergeStatus(repo, remote, mr, now) !== 'mergeable') continue;
      host.clock = Math.min(now, Math.max(runEnd(run) + 1000, mr.updatedAt));
      try {
        mergeMr(host, url, remote, mr, { by: GL_USER });
      } finally {
        host.clock = now;
      }
    }
  }
}

export const mrCommitsAhead = (remote: Repo, head: string, base: string): boolean => {
  const h = remote.heads[head];
  const b = remote.heads[base];
  return !!h && !!b && !isAncestor(remote, h, b);
};
