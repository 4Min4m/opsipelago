/**
 * Pull requests on the simulated GitHub: opening them (pull_request runs), their checks, reviews,
 * branch protection, and merging on the remote (merge commit, squash, rebase). Shared by `gh pr`
 * and, later, the forge web UI.
 */
import { firePush } from '../git/hooks';
import { treeFromFlat, writeCommit } from '../git/objects';
import { mergeTrees } from '../git/ops';
import { commitTree, isAncestor, mergeBase, revList } from '../git/repo';
import type { Commit, Person, Repo } from '../git/types';
import { forgeRepo, forgeState, jobState, nextId, runState } from '../forge';
import type { BranchProtection, CiRun, ForgeRepo, PullRequest } from '../forge/types';
import type { SimState } from '../state';
import { githubOnPullRequest } from './github';

export type MergeMethod = 'merge' | 'squash' | 'rebase';

export function pullsOf(repo: ForgeRepo): PullRequest[] {
  return (repo.pulls ??= []);
}

export function findPull(repo: ForgeRepo, n: number): PullRequest | undefined {
  return pullsOf(repo).find((p) => p.number === n);
}

/** The open pull request whose head is this branch (the newest one if several were closed). */
export function pullForBranch(repo: ForgeRepo, branch: string): PullRequest | undefined {
  const all = pullsOf(repo).filter((p) => p.head === branch);
  return all.find((p) => p.state === 'open') ?? all[all.length - 1];
}

function glob(pattern: string): RegExp {
  return new RegExp('^' + pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\0').replace(/\*/g, '[^/]*').replace(/\0/g, '.*') + '$');
}

/** The protection rule for a branch (exact name first, then patterns like release/*). */
export function protectionFor(repo: ForgeRepo, branch: string): BranchProtection | undefined {
  const rules = repo.protection ?? {};
  if (rules[branch]) return rules[branch];
  const hit = Object.keys(rules).find((k) => k.includes('*') && glob(k).test(branch));
  return hit ? rules[hit] : undefined;
}

// ------------------------------------------------------------------ commits and changes

/** The pull request's commits, oldest first. */
export function prCommits(remote: Repo, pr: PullRequest): string[] {
  const base = pr.state === 'merged' ? pr.baseSha : remote.heads[pr.base];
  if (!remote.objects.commits[pr.headSha]) return [];
  return revList(remote, [pr.headSha], base && remote.objects.commits[base] ? [base] : []).reverse();
}

/** The trees the pull request's diff is taken between (merge base → head). */
export function prTrees(remote: Repo, pr: PullRequest): { from: ReturnType<typeof commitTree>; to: ReturnType<typeof commitTree> } {
  const base = pr.state === 'merged' ? pr.baseSha : remote.heads[pr.base];
  const mb = base && remote.objects.commits[base] ? mergeBase(remote, base, pr.headSha) : null;
  return { from: mb ? commitTree(remote, mb) : {}, to: commitTree(remote, pr.headSha) };
}

// ------------------------------------------------------------------ checks

export type CheckBucket = 'pass' | 'fail' | 'pending' | 'skipping' | 'cancel';

export interface PrCheck {
  /** Job name (what branch protection's required checks refer to). */
  name: string;
  workflow: string;
  event: string;
  bucket: CheckBucket;
  startedAt?: number;
  completedAt?: number;
  runId: number;
  jobId: number;
  /** Commit statuses from outside CI: where the check links to, and its description. */
  targetUrl?: string;
  description?: string;
}

/** The latest run of each workflow on a commit. */
export function latestRuns(repo: ForgeRepo, sha: string): CiRun[] {
  const latest = new Map<string, CiRun>();
  for (const r of repo.runs) {
    if (r.sha !== sha) continue;
    const key = `${r.file}|${r.event}`;
    const prev = latest.get(key);
    if (!prev || r.createdAt > prev.createdAt || (r.createdAt === prev.createdAt && r.id > prev.id)) latest.set(key, r);
  }
  return [...latest.values()];
}

/** Check runs on a commit as the clock shows them. */
export function checksFor(repo: ForgeRepo, sha: string, now: number): PrCheck[] {
  const out: PrCheck[] = [];
  for (const run of latestRuns(repo, sha)) {
    if (run.error) {
      out.push({ name: run.file, workflow: run.workflow, event: run.event, bucket: 'fail', startedAt: run.createdAt, completedAt: run.createdAt, runId: run.id, jobId: 0 });
      continue;
    }
    for (const j of run.jobs) {
      const s = jobState(j, now);
      const bucket: CheckBucket =
        s.status !== 'completed' ? 'pending' : s.conclusion === 'success' ? 'pass' : s.conclusion === 'skipped' ? 'skipping' : s.conclusion === 'cancelled' ? 'cancel' : 'fail';
      out.push({ name: j.name, workflow: run.workflow, event: run.event, bucket, startedAt: s.status === 'queued' ? undefined : j.startedAt, completedAt: s.status === 'completed' ? j.completedAt : undefined, runId: run.id, jobId: j.id });
    }
  }
  // Commit statuses: the latest per context (one set when time has reached it).
  const latest = new Map<string, NonNullable<ForgeRepo['statuses']>[number]>();
  const first = new Map<string, number>();
  for (const st of repo.statuses ?? []) {
    if (st.sha !== sha || st.at > now) continue;
    latest.set(st.context, st);
    if (!first.has(st.context)) first.set(st.context, st.at);
  }
  for (const st of latest.values()) {
    const bucket: CheckBucket = st.state === 'pending' ? 'pending' : st.state === 'success' ? 'pass' : 'fail';
    out.push({ name: st.context, workflow: '', event: 'status', bucket, startedAt: first.get(st.context), completedAt: bucket === 'pending' ? undefined : st.at, runId: 0, jobId: 0, targetUrl: st.targetUrl, description: st.description });
  }
  return out;
}

/** When every check started for this commit will have finished (for `gh pr checks --watch`). */
export function checksEnd(repo: ForgeRepo, sha: string): number {
  let end = 0;
  for (const r of latestRuns(repo, sha)) for (const j of r.jobs) if (j.completedAt) end = Math.max(end, j.completedAt);
  for (const st of repo.statuses ?? []) if (st.sha === sha) end = Math.max(end, st.at);
  return end;
}

export function runsSettled(repo: ForgeRepo, sha: string, now: number): boolean {
  return latestRuns(repo, sha).every((r) => runState(r, now).status === 'completed') && !checksFor(repo, sha, now).some((c) => c.runId === 0 && c.bucket === 'pending');
}

// ------------------------------------------------------------------ reviews

/** Each reviewer's latest review that counts (comments don't change a decision). */
export function latestReviews(pr: PullRequest): Map<string, PullRequest['reviews'][number]> {
  const out = new Map<string, PullRequest['reviews'][number]>();
  for (const r of pr.reviews) {
    if (r.state === 'COMMENTED' && out.has(r.user)) continue;
    out.set(r.user, r);
  }
  return out;
}

export function approvals(pr: PullRequest): number {
  return [...latestReviews(pr).values()].filter((r) => r.state === 'APPROVED').length;
}

/** GitHub's reviewDecision: APPROVED, CHANGES_REQUESTED, REVIEW_REQUIRED or '' (no rule, no reviews). */
export function reviewDecision(repo: ForgeRepo, pr: PullRequest): '' | 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' {
  const latest = [...latestReviews(pr).values()];
  if (latest.some((r) => r.state === 'CHANGES_REQUESTED')) return 'CHANGES_REQUESTED';
  const need = protectionFor(repo, pr.base)?.requiredApprovals ?? 0;
  const got = latest.filter((r) => r.state === 'APPROVED').length;
  if (need > 0) return got >= need ? 'APPROVED' : 'REVIEW_REQUIRED';
  return got ? 'APPROVED' : '';
}

// ------------------------------------------------------------------ mergeability

export type MergeStateStatus = 'CLEAN' | 'UNSTABLE' | 'BLOCKED' | 'BEHIND' | 'DIRTY' | 'DRAFT' | 'MERGED' | 'CLOSED';

export interface Mergeability {
  status: MergeStateStatus;
  /** What the base branch's rules still want (empty when nothing). */
  reasons: string[];
  /** The rules are met (or bypassed with admin rights). */
  allowed: boolean;
}

/** Would the head merge into the base without conflicts? */
export function cleanMerge(remote: Repo, pr: Pick<PullRequest, 'base' | 'head' | 'headSha'>): boolean {
  const base = remote.heads[pr.base];
  if (!base) return false;
  const mb = mergeBase(remote, base, pr.headSha);
  const out = mergeTrees(remote, mb ? commitTree(remote, mb) : {}, commitTree(remote, base), commitTree(remote, pr.headSha), 'HEAD', pr.head);
  return !Object.keys(out.conflicts).length;
}

export function mergeability(repo: ForgeRepo, remote: Repo, pr: PullRequest, now: number, admin = false): Mergeability {
  if (pr.state === 'merged') return { status: 'MERGED', reasons: [], allowed: false };
  if (pr.state === 'closed') return { status: 'CLOSED', reasons: [], allowed: false };
  if (pr.draft) return { status: 'DRAFT', reasons: ['This pull request is still a work in progress'], allowed: false };
  if (!cleanMerge(remote, pr)) return { status: 'DIRTY', reasons: ['This branch has conflicts that must be resolved'], allowed: false };
  const rule = protectionFor(repo, pr.base);
  const checks = checksFor(repo, pr.headSha, now);
  const reasons: string[] = [];
  let behind = false;
  if (rule) {
    const need = rule.requiredApprovals ?? 0;
    const latest = [...latestReviews(pr).values()];
    if (latest.some((r) => r.state === 'CHANGES_REQUESTED')) reasons.push('Changes requested');
    else if (approvals(pr) < need) reasons.push(`At least ${need} approving review${need === 1 ? ' is' : 's are'} required by reviewers with write access.`);
    for (const name of rule.requiredChecks ?? []) {
      const c = checks.filter((x) => x.name === name);
      if (!c.length) reasons.push(`Required status check "${name}" is expected.`);
      else if (c.some((x) => x.bucket === 'pending')) reasons.push(`Required status check "${name}" is in progress.`);
      else if (!c.every((x) => x.bucket === 'pass' || x.bucket === 'skipping')) reasons.push(`Required status check "${name}" has failed.`);
    }
    const baseTip = remote.heads[pr.base];
    if (rule.strict && baseTip && !isAncestor(remote, baseTip, pr.headSha)) {
      behind = true;
      reasons.push('The head branch is not up to date with the base branch.');
    }
  }
  if (reasons.length) {
    const bypass = admin && !rule?.enforceAdmins;
    return { status: behind && reasons.length === 1 ? 'BEHIND' : 'BLOCKED', reasons, allowed: bypass };
  }
  const unstable = checks.some((c) => c.bucket === 'fail' || c.bucket === 'cancel' || c.bucket === 'pending');
  return { status: unstable ? 'UNSTABLE' : 'CLEAN', reasons: [], allowed: true };
}

// ------------------------------------------------------------------ opening and updating

function person(host: SimState, login: string): Person {
  return { name: login, email: `${login}@users.noreply.github.com`, time: Math.floor(host.clock / 1000) };
}

const githubBot = (host: SimState): Person => ({ name: 'GitHub', email: 'noreply@github.com', time: Math.floor(host.clock / 1000) });

function startChecks(host: SimState, url: string, remote: Repo, pr: PullRequest, action: string): void {
  try {
    githubOnPullRequest(host, url, remote, { number: pr.number, base: pr.base, head: pr.head, title: pr.title, action, baseSha: remote.heads[pr.base] ?? '' }, pr.headSha, action === 'synchronize' ? undefined : pr.author);
  } catch (e) {
    console.error('opsipelago CI engine error', e);
  }
}

export interface NewPull {
  title: string;
  body: string;
  head: string;
  base: string;
  author: string;
  draft?: boolean;
  reviewers?: string[];
  labels?: string[];
}

/** Open a pull request. Returns gh's error text, or the new pull request. */
export function openPull(host: SimState, url: string, remote: Repo, spec: NewPull): string | PullRequest {
  const repo = forgeRepo(host, url);
  const head = remote.heads[spec.head];
  if (!remote.heads[spec.base]) return `pull request create failed: GraphQL: Base ref must be a branch (createPullRequest)`;
  if (!head) return `pull request create failed: GraphQL: Head sha can't be blank, Base sha can't be blank, No commits between ${spec.base} and ${spec.head}, Head ref must be a branch (createPullRequest)`;
  const existing = pullsOf(repo).find((p) => p.state === 'open' && p.head === spec.head && p.base === spec.base);
  if (existing) return `a pull request for branch "${spec.head}" into branch "${spec.base}" already exists:\nhttps://github.com/${repo.slug}/pull/${existing.number}`;
  if (spec.head === spec.base || isAncestor(remote, head, remote.heads[spec.base])) return `pull request create failed: GraphQL: No commits between ${spec.base} and ${spec.head} (createPullRequest)`;
  const pr: PullRequest = {
    number: pullsOf(repo).reduce((m, p) => Math.max(m, p.number), 0) + 1,
    title: spec.title,
    body: spec.body,
    head: spec.head,
    base: spec.base,
    author: spec.author,
    state: 'open',
    draft: spec.draft || undefined,
    headSha: head,
    createdAt: host.clock,
    updatedAt: host.clock,
    reviews: [],
    comments: [],
    requestedReviewers: [...new Set(spec.reviewers ?? [])],
    labels: [...new Set(spec.labels ?? [])],
  };
  pullsOf(repo).push(pr);
  startChecks(host, url, remote, pr, 'opened');
  return pr;
}

/** A push moved branches: open pull requests on them get new checks (and stale approvals go). */
export function prOnPush(host: SimState, url: string, remote: Repo, update: { branch?: string; after: string }): void {
  const repo = forgeState(host).repos[url];
  if (!repo || !update.branch) return;
  for (const pr of pullsOf(repo)) {
    if (pr.state !== 'open' || pr.head !== update.branch || pr.headSha === update.after) continue;
    pr.headSha = update.after;
    pr.updatedAt = host.clock;
    if (protectionFor(repo, pr.base)?.dismissStaleReviews) {
      for (const r of pr.reviews) if (r.state === 'APPROVED' && r.sha !== pr.headSha) r.state = 'DISMISSED';
    }
    startChecks(host, url, remote, pr, 'synchronize');
  }
}

export function closePull(host: SimState, pr: PullRequest): void {
  pr.state = 'closed';
  pr.closedAt = host.clock;
  pr.updatedAt = host.clock;
  delete pr.autoMerge;
}

export function reopenPull(host: SimState, url: string, remote: Repo, pr: PullRequest): void {
  pr.state = 'open';
  delete pr.closedAt;
  pr.updatedAt = host.clock;
  if (remote.heads[pr.head]) pr.headSha = remote.heads[pr.head];
  startChecks(host, url, remote, pr, 'reopened');
}

export function addReview(host: SimState, pr: PullRequest, user: string, state: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED', body: string): void {
  pr.reviews.push({ id: nextId(host, 2_000_000_000), user, state, body, sha: pr.headSha, at: host.clock });
  pr.requestedReviewers = pr.requestedReviewers.filter((r) => r !== user);
  pr.updatedAt = host.clock;
}

// ------------------------------------------------------------------ merging

export interface MergeOptions {
  method: MergeMethod;
  by: string;
  subject?: string;
  body?: string;
}

/** Merge on the remote. Returns an error text, or the new tip of the base branch. */
export function mergePull(host: SimState, url: string, remote: Repo, pr: PullRequest, opts: MergeOptions): { error: string } | { sha: string } {
  const repo = forgeRepo(host, url);
  const baseTip = remote.heads[pr.base];
  if (!baseTip) return { error: `Base branch ${pr.base} was deleted` };
  const commits = prCommits(remote, pr);
  const mb = mergeBase(remote, baseTip, pr.headSha);
  const merged = mergeTrees(remote, mb ? commitTree(remote, mb) : {}, commitTree(remote, baseTip), commitTree(remote, pr.headSha), 'HEAD', pr.head);
  if (Object.keys(merged.conflicts).length) return { error: 'the merge commit cannot be cleanly created' };
  const who = person(host, opts.by);
  let sha: string;
  if (opts.method === 'rebase') {
    sha = baseTip;
    for (const c of commits) {
      const commit = remote.objects.commits[c];
      const parent = commit.parents[0];
      const step = mergeTrees(remote, parent ? commitTree(remote, parent) : {}, commitTree(remote, sha), commitTree(remote, c), 'HEAD', c.slice(0, 7));
      if (Object.keys(step.conflicts).length) return { error: 'This branch cannot be rebased due to conflicts' };
      const next: Commit = { tree: treeFromFlat(remote.objects, step.clean), parents: [sha], author: commit.author, committer: githubBot(host), message: commit.message };
      sha = writeCommit(remote.objects, next);
    }
  } else {
    const tree = treeFromFlat(remote.objects, merged.clean);
    let message: string;
    if (opts.method === 'squash') {
      const details = commits.length > 1 ? commits.map((c) => `* ${remote.objects.commits[c].message.trimEnd()}`).join('\n\n') : (remote.objects.commits[commits[0]]?.message ?? '').split('\n').slice(1).join('\n').trim();
      message = `${opts.subject ?? `${pr.title} (#${pr.number})`}\n\n${opts.body ?? details}`.trimEnd() + '\n';
    } else {
      message = `${opts.subject ?? `Merge pull request #${pr.number} from ${repo.slug.split('/')[0]}/${pr.head}`}\n\n${opts.body ?? pr.title}`.trimEnd() + '\n';
    }
    const parents = opts.method === 'squash' ? [baseTip] : [baseTip, pr.headSha];
    sha = writeCommit(remote.objects, { tree, parents, author: who, committer: githubBot(host), message });
  }
  remote.heads[pr.base] = sha;
  pr.state = 'merged';
  pr.baseSha = baseTip;
  pr.mergedAt = host.clock;
  pr.closedAt = host.clock;
  pr.updatedAt = host.clock;
  pr.mergedBy = opts.by;
  pr.mergeCommit = sha;
  pr.mergeMethod = opts.method;
  delete pr.autoMerge;
  firePush(host, url, remote, [{ branch: pr.base, before: baseTip, after: sha }]);
  return { sha };
}

/** Merge the pull requests waiting for auto-merge whose rules are now met. */
export function settleAutoMerges(host: SimState): void {
  const remotes = host.git?.remotes ?? {};
  for (const [url, repo] of Object.entries(forgeState(host).repos)) {
    const remote = remotes[url];
    if (!remote || repo.kind === 'gitlab') continue;
    for (const pr of pullsOf(repo)) {
      if (pr.state !== 'open' || !pr.autoMerge) continue;
      const m = mergeability(repo, remote, pr, host.clock);
      if (m.status === 'CLEAN' || (m.status === 'UNSTABLE' && runsSettled(repo, pr.headSha, host.clock))) mergePull(host, url, remote, pr, { method: pr.autoMerge, by: pr.author });
    }
  }
}

