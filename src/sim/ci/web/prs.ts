/** Page models for pull requests: the list, compare (open one), and a pull request's four tabs. */
import { commitTree, mergeBase, revList } from '../../git/repo';
import type { PullRequest } from '../../forge/types';
import { checksFor, cleanMerge, latestReviews, latestRuns, mergeability, prCommits, prTrees, pullsOf, reviewDecision, type PrCheck } from '../pulls';
import { jobJson, runJson } from './actions';
import { commitJson, commitStatus, repoHeader } from './code';
import { defaultBranch, GH_USER, ruleFor, type RepoCtx } from './common';
import { diffFiles } from './diff';

type J = Record<string, unknown>;

function row(c: RepoCtx, pr: PullRequest): J {
  return {
    number: pr.number,
    title: pr.title,
    author: pr.author,
    head: pr.head,
    base: pr.base,
    state: pr.state,
    draft: !!pr.draft,
    labels: pr.labels,
    createdAt: pr.createdAt,
    closedAt: pr.closedAt ?? null,
    mergedAt: pr.mergedAt ?? null,
    comments: pr.comments.length + pr.reviews.filter((r) => r.body).length,
    status: commitStatus(c, pr.headSha),
    review: reviewDecision(c.repo, pr) || null,
  };
}

export function pullsPage(c: RepoCtx, q: URLSearchParams): J {
  const state = q.get('state') === 'closed' ? 'closed' : 'open';
  const all = pullsOf(c.repo);
  const shown = all.filter((p) => (state === 'open' ? p.state === 'open' : p.state !== 'open')).sort((a, b) => b.number - a.number);
  return {
    page: 'pulls',
    title: `Pull requests · ${c.slug}`,
    repo: repoHeader(c, 'pulls'),
    state,
    counts: { open: all.filter((p) => p.state === 'open').length, closed: all.filter((p) => p.state !== 'open').length },
    pulls: shown.map((p) => row(c, p)),
  };
}

function fillDefaults(c: RepoCtx, commits: string[], head: string): { title: string; body: string } {
  const msgs = commits.map((s) => c.remote.objects.commits[s].message.trimEnd());
  if (msgs.length === 1) return { title: msgs[0].split('\n')[0], body: msgs[0].split('\n').slice(1).join('\n').trim() };
  const words = head.replace(/[-_/]/g, ' ');
  return { title: words.charAt(0).toUpperCase() + words.slice(1), body: '' };
}

/** /compare and /compare/<base>...<head>: what a new pull request would contain. */
export function comparePage(c: RepoCtx, base: string | null, head: string | null): J {
  const branches = Object.keys(c.remote.heads).sort();
  const b = base ?? defaultBranch(c.remote);
  const common = { page: 'compare', title: `Comparing ${b}...${head ?? b} · ${c.slug}`, repo: repoHeader(c, 'pulls'), branches, base: b, head };
  if (!head) return { ...common, state: 'choose' };
  const bs = c.remote.heads[b];
  const hs = c.remote.heads[head];
  if (!bs || !hs) return { ...common, state: 'missing', missing: !bs ? b : head };
  const commits = revList(c.remote, [hs], [bs]).reverse();
  if (!commits.length) return { ...common, state: 'identical' };
  const mb = mergeBase(c.remote, bs, hs);
  const existing = pullsOf(c.repo).find((p) => p.state === 'open' && p.head === head && p.base === b);
  return {
    ...common,
    state: 'diff',
    mergeable: cleanMerge(c.remote, { base: b, head, headSha: hs }),
    existing: existing ? { number: existing.number, title: existing.title } : null,
    defaults: fillDefaults(c, commits, head),
    commits: commits.map((s) => commitJson(c, s)),
    files: diffFiles(c.remote, mb ? commitTree(c.remote, mb) : {}, commitTree(c.remote, hs)),
  };
}

function checkRow(c: RepoCtx, pr: PullRequest, ch: PrCheck): J {
  return { ...ch, required: (ruleFor(c, pr.base)?.requiredChecks ?? []).includes(ch.name), url: ch.targetUrl ?? `/${c.slug}/actions/runs/${ch.runId}${ch.jobId ? `/job/${ch.jobId}` : ''}` };
}

function mergeBox(c: RepoCtx, pr: PullRequest): J {
  const m = mergeability(c.repo, c.remote, pr, c.now);
  const asAdmin = mergeability(c.repo, c.remote, pr, c.now, true);
  const commits = prCommits(c.remote, pr);
  const rule = ruleFor(c, pr.base);
  const checks = checksFor(c.repo, pr.headSha, c.now).map((ch) => checkRow(c, pr, ch));
  // Required checks that never reported show as "Expected — Waiting for status to be reported".
  for (const name of rule?.requiredChecks ?? []) if (!checks.some((x) => x.name === name)) checks.push({ name, workflow: '', event: '', bucket: 'expected', required: true, runId: 0, jobId: 0, url: null });
  const single = commits.length === 1 ? c.remote.objects.commits[commits[0]].message.split('\n').slice(1).join('\n').trim() : '';
  return {
    status: m.status,
    reasons: m.reasons,
    allowed: m.allowed,
    adminBypass: !m.allowed && asAdmin.allowed,
    rule: rule ? { ...rule, requirePullRequest: rule.requirePullRequest !== false } : null,
    review: reviewDecision(c.repo, pr) || null,
    checks,
    autoMerge: pr.autoMerge ?? null,
    methods: {
      merge: { title: `Merge pull request #${pr.number} from ${c.owner}/${pr.head}`, message: pr.title },
      squash: { title: `${pr.title} (#${pr.number})`, message: commits.length > 1 ? commits.map((s) => `* ${c.remote.objects.commits[s].message.trimEnd()}`).join('\n\n') : single },
      rebase: null,
    },
    headSha: pr.headSha,
  };
}

function timeline(c: RepoCtx, pr: PullRequest, commits: string[]): J[] {
  const ev: J[] = [{ kind: 'opened', at: pr.createdAt, user: pr.author, body: pr.body }];
  for (const s of commits) {
    const commit = c.remote.objects.commits[s];
    ev.push({ kind: 'commit', at: Math.max(pr.createdAt, commit.committer.time * 1000), user: commit.author.name, commit: commitJson(c, s) });
  }
  for (const r of pr.reviews) ev.push({ kind: 'review', at: r.at, user: r.user, state: r.state, body: r.body, sha: r.sha, stale: r.sha !== pr.headSha });
  for (const x of pr.comments) ev.push({ kind: 'comment', at: x.at, user: x.user, body: x.body, id: x.id });
  if (pr.state === 'merged') ev.push({ kind: 'merged', at: pr.mergedAt, user: pr.mergedBy, sha: pr.mergeCommit, base: pr.base, method: pr.mergeMethod });
  if (pr.state === 'closed') ev.push({ kind: 'closed', at: pr.closedAt, user: GH_USER });
  return ev.sort((a, b) => (a.at as number) - (b.at as number));
}

export type PullTab = 'conversation' | 'commits' | 'checks' | 'files';

export function pullPage(c: RepoCtx, pr: PullRequest, tab: PullTab): J {
  const commits = prCommits(c.remote, pr);
  const { from, to } = prTrees(c.remote, pr);
  const files = diffFiles(c.remote, from, to);
  const runs = latestRuns(c.repo, pr.headSha).sort((a, b) => a.workflow.localeCompare(b.workflow));
  const reviewers: { user: string; state: string }[] = [...latestReviews(pr).values()].map((r) => ({ user: r.user, state: r.state }));
  for (const u of pr.requestedReviewers) if (!reviewers.some((r) => r.user === u)) reviewers.push({ user: u, state: 'REQUESTED' });
  const base = {
    page: 'pull',
    title: `${pr.title} by ${pr.author} · Pull Request #${pr.number} · ${c.slug}`,
    repo: repoHeader(c, 'pulls'),
    tab,
    pull: {
      ...row(c, pr),
      body: pr.body,
      headSha: pr.headSha,
      headExists: !!c.remote.heads[pr.head],
      headDeletable: !!c.remote.heads[pr.head] && !ruleFor(c, pr.head) && pr.head !== defaultBranch(c.remote),
      mergeCommit: pr.mergeCommit ?? null,
      mergedBy: pr.mergedBy ?? null,
      mergeMethod: pr.mergeMethod ?? null,
      reviewers,
      yours: pr.author === GH_USER,
    },
    counts: { commits: commits.length, checks: runs.reduce((n, r) => n + Math.max(1, r.jobs.length), 0), files: files.length, additions: files.reduce((n, f) => n + f.additions, 0), deletions: files.reduce((n, f) => n + f.deletions, 0) },
  };
  if (tab === 'commits') return { ...base, commits: commits.map((s) => commitJson(c, s)) };
  if (tab === 'files') return { ...base, files };
  if (tab === 'checks') {
    return {
      ...base,
      runs: runs.map((r) => ({ ...runJson(c, r, true), jobs: r.jobs.map((j) => ({ ...jobJson(j, c.now, true), required: (ruleFor(c, pr.base)?.requiredChecks ?? []).includes(j.name) })) })),
      live: runs.some((r) => r.jobs.some((j) => j.status !== 'stuck' && j.status !== 'manual' && j.status !== 'skipped' && (j.completedAt === undefined || j.completedAt > c.now))),
    };
  }
  return { ...base, timeline: timeline(c, pr, commits), merge: pr.state === 'open' ? mergeBox(c, pr) : null };
}
