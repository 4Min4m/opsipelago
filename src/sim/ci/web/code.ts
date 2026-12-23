/** Page models for a repository's code: the dashboard, files, commits, one commit, branches. */
import { blobText } from '../../git/ops';
import { commitTree, isAncestor, mergeBase, revList } from '../../git/repo';
import type { Commit, FlatTree } from '../../git/types';
import type { SimState } from '../../state';
import { forgeRepo, slugOf } from '../../forge';
import { byNewest, pipelineWord } from '../glstatus';
import { checksFor, pullsOf, reviewDecision } from '../pulls';
import { defaultBranch, GH_USER, githubRepos, repoCtx, ruleFor, type RepoCtx } from './common';
import { diffFiles } from './diff';

type J = Record<string, unknown>;

/** Overall status of a commit's checks, as the green tick / red cross / yellow dot. */
export function commitStatus(c: RepoCtx, sha: string): J | null {
  if (c.repo.kind === 'gitlab') return pipelineStatus(c, sha);
  const cs = checksFor(c.repo, sha, c.now);
  if (!cs.length) return null;
  const count = (b: string) => cs.filter((x) => x.bucket === b).length;
  const failing = count('fail') + count('cancel');
  const state = failing ? 'failure' : count('pending') ? 'pending' : 'success';
  return { state, total: cs.length, passing: count('pass'), failing, pending: count('pending'), skipped: count('skipping') };
}

/** GitLab shows the newest pipeline of a commit instead of single checks. */
function pipelineStatus(c: RepoCtx, sha: string): J | null {
  const run = c.repo.runs.filter((r) => r.sha === sha).sort(byNewest)[0];
  if (!run) return null;
  const word = pipelineWord(run, c.now);
  return { state: word === 'success' ? 'success' : word === 'failed' ? 'failure' : word === 'canceled' ? 'cancelled' : 'pending', label: `Pipeline: ${word}`, pipeline: run.id };
}

export function commitJson(c: RepoCtx, sha: string): J {
  const commit = c.remote.objects.commits[sha] as Commit | undefined;
  const [headline, ...rest] = (commit?.message ?? '').trimEnd().split('\n');
  return {
    sha,
    short: sha.slice(0, 7),
    headline,
    body: rest.join('\n').trim(),
    author: commit?.author.name ?? '',
    authorIsYou: commit ? commit.author.name === GH_USER || commit.author.name === 'Student' : false,
    at: (commit?.author.time ?? 0) * 1000,
    status: commitStatus(c, sha),
  };
}

/** The common header of every repository page. */
export function repoHeader(c: RepoCtx, tab: string): J {
  return {
    owner: c.owner,
    name: c.name,
    slug: c.slug,
    tab,
    defaultBranch: defaultBranch(c.remote),
    openPulls: pullsOf(c.repo).filter((p) => p.state === 'open').length,
    private: true,
  };
}

/** Split "<ref>/<path>" where the ref may itself contain slashes (feature/login): the longest branch or tag wins. */
export function splitRef(c: RepoCtx, parts: string[]): { ref: string; sha: string; path: string } | null {
  for (let i = parts.length; i >= 1; i--) {
    const ref = parts.slice(0, i).join('/');
    const sha = c.remote.heads[ref] ?? c.remote.tags[ref] ?? (/^[0-9a-f]{7,40}$/.test(ref) ? Object.keys(c.remote.objects.commits).find((s) => s.startsWith(ref)) : undefined);
    if (sha) return { ref, sha, path: parts.slice(i).join('/') };
  }
  return null;
}

function lastTouching(c: RepoCtx, tip: string, path: string): string {
  // The newest commit that changed something under `path` (GitHub's "last commit" column).
  const under = (t: FlatTree) => Object.entries(t).filter(([p]) => !path || p === path || p.startsWith(path + '/')).map(([p, e]) => p + e.sha).join();
  for (const sha of revList(c.remote, [tip]).slice(0, 200)) {
    const commit = c.remote.objects.commits[sha];
    const parent = commit.parents[0];
    if (!parent || under(commitTree(c.remote, sha)) !== under(commitTree(c.remote, parent))) return sha;
  }
  return tip;
}

export function dashboardPage(state: SimState): J {
  const repos = githubRepos(state).map((url) => {
    const remote = state.git!.remotes[url];
    const slug = slugOf(url);
    const fr = forgeRepo(state, url);
    const tips = Object.values(remote.heads).map((s) => remote.objects.commits[s]?.committer.time ?? 0);
    return { slug, openPulls: (fr.pulls ?? []).filter((p) => p.state === 'open').length, updated: Math.max(0, ...tips) * 1000 };
  });
  const reviews: J[] = [];
  const mine: J[] = [];
  for (const url of githubRepos(state)) {
    const [owner, name] = slugOf(url).split('/');
    const c = repoCtx(state, owner, name)!;
    for (const pr of pullsOf(c.repo)) {
      if (pr.state !== 'open') continue;
      const row = { slug: c.slug, number: pr.number, title: pr.title, author: pr.author, createdAt: pr.createdAt, status: commitStatus(c, pr.headSha), review: reviewDecision(c.repo, pr) || null };
      if (pr.requestedReviewers.includes(GH_USER)) reviews.push(row);
      if (pr.author === GH_USER) mine.push(row);
    }
  }
  return { page: 'dashboard', title: 'GitHub', repos: repos.sort((a, b) => b.updated - a.updated), reviewRequests: reviews, yourPulls: mine };
}

export function treePage(c: RepoCtx, ref: string, sha: string, path: string): J | null {
  const tree = commitTree(c.remote, sha);
  const prefix = path ? path + '/' : '';
  if (path && !Object.keys(tree).some((p) => p.startsWith(prefix))) return null;
  const dirs = new Set<string>();
  const files: string[] = [];
  for (const p of Object.keys(tree)) {
    if (!p.startsWith(prefix)) continue;
    const rest = p.slice(prefix.length);
    if (rest.includes('/')) dirs.add(rest.split('/')[0]);
    else files.push(rest);
  }
  const entry = (n: string, type: 'dir' | 'file') => {
    const full = prefix + n;
    const last = lastTouching(c, sha, full);
    const commit = c.remote.objects.commits[last];
    return { name: n, path: full, type, commit: { sha: last, headline: commit.message.split('\n')[0], at: commit.committer.time * 1000 } };
  };
  const readmeName = files.find((f) => /^readme(\.md|\.txt)?$/i.test(f));
  const def = defaultBranch(c.remote);
  // "had recent pushes": branches pushed in the last hour without an open pull request.
  const recent = Object.entries(c.remote.heads)
    .filter(([b, s]) => b !== def && c.now - (c.remote.objects.commits[s]?.committer.time ?? 0) * 1000 < 3600_000 && !pullsOf(c.repo).some((p) => p.head === b && p.state === 'open') && !isAncestor(c.remote, s, c.remote.heads[def] ?? s))
    .map(([b, s]) => ({ branch: b, at: (c.remote.objects.commits[s]?.committer.time ?? 0) * 1000 }));
  return {
    page: 'tree',
    title: path ? `${c.slug}/${path} at ${ref}` : `${c.slug}`,
    repo: repoHeader(c, 'code'),
    ref,
    path,
    branches: Object.keys(c.remote.heads).sort((a, b) => (a === def ? -1 : b === def ? 1 : a.localeCompare(b))),
    tags: Object.keys(c.remote.tags).sort(),
    latest: commitJson(c, lastTouching(c, sha, path)),
    commits: revList(c.remote, [sha]).length,
    entries: [...[...dirs].sort().map((d) => entry(d, 'dir')), ...files.sort().map((f) => entry(f, 'file'))],
    readme: readmeName ? { name: readmeName, text: blobText(c.remote, tree[prefix + readmeName].sha) } : null,
    recentPushes: path ? [] : recent,
  };
}

export function blobPage(c: RepoCtx, ref: string, sha: string, path: string): J | null {
  const e = commitTree(c.remote, sha)[path];
  if (!e) return null;
  const text = blobText(c.remote, e.sha);
  return {
    page: 'blob',
    title: `${c.slug}/${path} at ${ref}`,
    repo: repoHeader(c, 'code'),
    ref,
    path,
    branches: Object.keys(c.remote.heads).sort(),
    latest: commitJson(c, lastTouching(c, sha, path)),
    text,
    lines: text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0,
    size: text.length,
    executable: e.mode === '100755',
  };
}

export function commitsPage(c: RepoCtx, ref: string, sha: string, path: string): J {
  const all = revList(c.remote, [sha]);
  const list = path ? all.filter((s) => lastTouching(c, s, path) === s) : all;
  return { page: 'commits', title: `Commits · ${c.slug}`, repo: repoHeader(c, 'code'), ref, path, branches: Object.keys(c.remote.heads).sort(), commits: list.slice(0, 50).map((s) => commitJson(c, s)), more: Math.max(0, list.length - 50) };
}

export function commitPage(c: RepoCtx, sha: string): J {
  const commit = c.remote.objects.commits[sha];
  const parent = commit.parents[0];
  const files = diffFiles(c.remote, parent ? commitTree(c.remote, parent) : {}, commitTree(c.remote, sha));
  const branches = Object.entries(c.remote.heads).filter(([, tip]) => isAncestor(c.remote, sha, tip)).map(([b]) => b);
  return {
    page: 'commit',
    title: `${commit.message.split('\n')[0]} · ${c.slug}@${sha.slice(0, 7)}`,
    repo: repoHeader(c, 'code'),
    commit: commitJson(c, sha),
    committer: commit.committer.name,
    parents: commit.parents,
    branches,
    files,
    checks: c.repo.kind === 'gitlab' ? [] : checksFor(c.repo, sha, c.now),
  };
}

export function branchesPage(c: RepoCtx): J {
  const def = defaultBranch(c.remote);
  const base = c.remote.heads[def];
  const rows = Object.entries(c.remote.heads).map(([name, sha]) => {
    const mb = base ? mergeBase(c.remote, base, sha) : null;
    const pr = pullsOf(c.repo).filter((p) => p.head === name).pop();
    return {
      name,
      default: name === def,
      protected: !!ruleFor(c, name),
      commit: commitJson(c, sha),
      ahead: base && mb ? revList(c.remote, [sha], [base]).length : 0,
      behind: base && mb ? revList(c.remote, [base], [sha]).length : 0,
      pull: pr ? { number: pr.number, state: pr.state, draft: !!pr.draft } : null,
    };
  });
  rows.sort((a, b) => (a.default ? -1 : b.default ? 1 : (b.commit.at as number) - (a.commit.at as number)));
  return { page: 'branches', title: `Branches · ${c.slug}`, repo: repoHeader(c, 'code'), branches: rows };
}
