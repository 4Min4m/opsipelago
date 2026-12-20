/** `gh pr`: pull requests on the simulated GitHub (create, list, view, checks, diff, review, merge...). */
import { treeDiff } from '../git/cli/history';
import { treeStats } from '../git/ops';
import { currentBranch, findRepo } from '../git/repo';
import type { Repo } from '../git/types';
import { ago, elapsed, iso, nextId, webUrl } from '../forge';
import type { ForgeRepo, PullRequest } from '../forge/types';
import type { CommandContext } from '../shell/types';
import { GhError, parse, Parsed, printJsonFields, table, target } from './ghcore';
import {
  addReview,
  checksEnd,
  checksFor,
  closePull,
  findPull,
  latestReviews,
  mergeability,
  MergeMethod,
  mergePull,
  openPull,
  PrCheck,
  prCommits,
  protectionFor,
  prTrees,
  pullForBranch,
  pullsOf,
  reopenPull,
  reviewDecision,
  settleAutoMerges,
} from './pulls';

/** Who `gh` is logged in as. */
export const GH_USER = 'student';

interface Target {
  url: string;
  remote: Repo;
  repo: ForgeRepo;
}

const ref = (t: Target, pr: PullRequest) => `${t.repo.slug}#${pr.number}`;
const prUrl = (t: Target, pr: PullRequest) => `${webUrl(t.repo)}/pull/${pr.number}`;

function localBranch(ctx: CommandContext): string | null {
  const local = findRepo(ctx.state, ctx.vfs, ctx.state.cwd);
  return local ? currentBranch(local) : null;
}

/** A pull request from an argument (number, #number, URL or branch) or the current branch. */
function selectPull(ctx: CommandContext, t: Target, p: Parsed): PullRequest {
  const arg = p.args[0];
  if (arg === undefined) {
    if (typeof p.flags.repo === 'string') throw new GhError('argument required when using the --repo flag');
    const branch = localBranch(ctx);
    if (!branch) throw new GhError('could not determine current branch: failed to run git: not on any branch');
    const pr = pullsOf(t.repo).find((x) => x.head === branch && x.state === 'open');
    if (!pr) throw new GhError(`no pull requests found for branch "${branch}"`);
    return pr;
  }
  const num = /^#?(\d+)$/.exec(arg)?.[1] ?? /\/pull\/(\d+)/.exec(arg)?.[1];
  if (num) {
    const pr = findPull(t.repo, Number(num));
    if (!pr) throw new GhError(`GraphQL: Could not resolve to a PullRequest with the number of ${num}. (repository.pullRequest)`);
    return pr;
  }
  const pr = pullForBranch(t.repo, arg);
  if (!pr) throw new GhError(`no pull requests found for branch "${arg}"`);
  return pr;
}

// ------------------------------------------------------------------ JSON output

const STATE: Record<PullRequest['state'], string> = { open: 'OPEN', closed: 'CLOSED', merged: 'MERGED' };

function jsonFields(t: Target, pr: PullRequest, now: number): Record<string, () => unknown> {
  const stats = () => {
    const { from, to } = prTrees(t.remote, pr);
    return treeStats(t.remote, from, to);
  };
  return {
    number: () => pr.number,
    title: () => pr.title,
    body: () => pr.body,
    state: () => STATE[pr.state],
    url: () => prUrl(t, pr),
    author: () => ({ login: pr.author }),
    headRefName: () => pr.head,
    baseRefName: () => pr.base,
    headRefOid: () => pr.headSha,
    isDraft: () => !!pr.draft,
    createdAt: () => iso(pr.createdAt),
    updatedAt: () => iso(pr.updatedAt),
    closedAt: () => (pr.closedAt ? iso(pr.closedAt) : null),
    mergedAt: () => (pr.mergedAt ? iso(pr.mergedAt) : null),
    mergedBy: () => (pr.mergedBy ? { login: pr.mergedBy } : null),
    mergeCommit: () => (pr.mergeCommit ? { oid: pr.mergeCommit } : null),
    labels: () => pr.labels.map((name) => ({ name })),
    reviewDecision: () => reviewDecision(t.repo, pr),
    reviewRequests: () => pr.requestedReviewers.map((login) => ({ login })),
    reviews: () => pr.reviews.map((r) => ({ author: { login: r.user }, state: r.state, body: r.body, submittedAt: iso(r.at), commit: { oid: r.sha } })),
    comments: () => pr.comments.map((c) => ({ author: { login: c.user }, body: c.body, createdAt: iso(c.at) })),
    commits: () => prCommits(t.remote, pr).map((sha) => ({ oid: sha, messageHeadline: t.remote.objects.commits[sha].message.split('\n')[0] })),
    files: () => stats().map((s) => ({ path: s.path, additions: s.ins, deletions: s.del })),
    additions: () => stats().reduce((n, s) => n + s.ins, 0),
    deletions: () => stats().reduce((n, s) => n + s.del, 0),
    changedFiles: () => stats().length,
    mergeable: () => {
      const m = mergeability(t.repo, t.remote, pr, now);
      return m.status === 'DIRTY' ? 'CONFLICTING' : pr.state === 'open' ? 'MERGEABLE' : 'UNKNOWN';
    },
    mergeStateStatus: () => mergeability(t.repo, t.remote, pr, now).status,
    autoMergeRequest: () => (pr.autoMerge ? { mergeMethod: pr.autoMerge.toUpperCase() } : null),
    statusCheckRollup: () =>
      checksFor(t.repo, pr.headSha, now).map((c) => ({
        __typename: 'CheckRun',
        name: c.name,
        workflowName: c.workflow,
        status: c.bucket === 'pending' ? 'IN_PROGRESS' : 'COMPLETED',
        conclusion: { pass: 'SUCCESS', fail: 'FAILURE', skipping: 'SKIPPED', cancel: 'CANCELLED', pending: '' }[c.bucket],
        detailsUrl: `${webUrl(t.repo)}/actions/runs/${c.runId}/job/${c.jobId}`,
      })),
  };
}

/** `--json a,b` (and `--jq expr`): returns true when it printed. */
function printJson(ctx: CommandContext, p: Parsed, objects: Record<string, () => unknown>[], single: boolean): boolean {
  return printJsonFields(ctx, p, objects, single, Object.keys(objects[0] ?? jsonFields({} as Target, {} as PullRequest, 0)).sort());
}

// ------------------------------------------------------------------ create

function humanize(branch: string): string {
  return branch.replace(/[-_]/g, ' ');
}

function defaultBranch(remote: Repo): string {
  if ('branch' in remote.head && remote.heads[remote.head.branch]) return remote.head.branch;
  return remote.heads.main ? 'main' : Object.keys(remote.heads)[0] ?? 'main';
}

function create(ctx: CommandContext, rest: string[]): number {
  const p = parse(rest, ['draft', 'fill', 'fill-first', 'fill-verbose', 'web', 'no-maintainer-edit'], ['title', 'body', 'body-file', 'base', 'head', 'reviewer', 'label', 'assignee', 'milestone', 'project'], {
    t: 'title',
    b: 'body',
    F: 'body-file',
    B: 'base',
    H: 'head',
    r: 'reviewer',
    l: 'label',
    a: 'assignee',
    d: 'draft',
    f: 'fill',
    w: 'web',
  });
  if (p.flags.web) throw new GhError('opsipelago: there is no browser here; open the pull request with `gh pr create --title ... --body ...`');
  const t = target(ctx, p);
  let head = typeof p.flags.head === 'string' ? p.flags.head : null;
  if (!head) {
    head = localBranch(ctx);
    if (!head) throw new GhError('could not determine the current branch: not on any branch');
    if (!t.remote.heads[head]) throw new GhError('aborted: you must first push the current branch to a remote, or use the --head flag');
  }
  const base = typeof p.flags.base === 'string' ? p.flags.base : defaultBranch(t.remote);
  let title = typeof p.flags.title === 'string' ? p.flags.title : undefined;
  let body = typeof p.flags.body === 'string' ? p.flags.body : undefined;
  if (typeof p.flags['body-file'] === 'string') {
    const path = p.flags['body-file'];
    if (path === '-') body = ctx.stdin;
    else {
      try {
        body = ctx.vfs.readFile(ctx.resolve(path));
      } catch {
        throw new GhError(`open ${path}: no such file or directory`);
      }
    }
  }
  const fill = p.flags.fill || p.flags['fill-first'] || p.flags['fill-verbose'];
  if (fill && t.remote.heads[head] && t.remote.heads[base]) {
    const shas = prCommits(t.remote, { headSha: t.remote.heads[head], base, state: 'open' } as PullRequest);
    const msgs = shas.map((s) => t.remote.objects.commits[s].message.trimEnd());
    if (p.flags['fill-first'] || msgs.length === 1) {
      const first = msgs[0] ?? '';
      title ??= first.split('\n')[0];
      body ??= first.split('\n').slice(1).join('\n').trim();
    } else {
      title ??= humanize(head);
      body ??= p.flags['fill-verbose'] ? msgs.map((m) => `- **${m.split('\n')[0]}**\n${m.split('\n').slice(1).join('\n').trim()}`).join('\n\n') : msgs.map((m) => `- ${m.split('\n')[0]}`).join('\n');
    }
  }
  if (title === undefined || body === undefined) {
    throw new GhError('must provide `--title` and `--body` (or `--fill` or `fill-first` or `--fillverbose`) when not running interactively');
  }
  if (!title.trim()) throw new GhError('pull request create failed: GraphQL: Title can\'t be blank (createPullRequest)');
  const reviewers = (p.multi.reviewer ?? []).flatMap((r) => r.split(',')).map((r) => r.trim()).filter(Boolean);
  if (reviewers.includes(GH_USER)) throw new GhError('pull request create failed: GraphQL: Review cannot be requested from pull request author. (requestReviewsByLogin)');
  const labels = (p.multi.label ?? []).flatMap((r) => r.split(',')).map((r) => r.trim()).filter(Boolean);
  const res = openPull(ctx.state, t.url, t.remote, { title, body, head, base, author: GH_USER, draft: !!p.flags.draft, reviewers, labels });
  if (typeof res === 'string') throw new GhError(res);
  ctx.note(`\nCreating ${p.flags.draft ? 'draft ' : ''}pull request for ${head} into ${base} in ${t.repo.slug}\n\n`);
  ctx.out(prUrl(t, res) + '\n');
  return 0;
}

// ------------------------------------------------------------------ list / status

function list(ctx: CommandContext, rest: string[]): number {
  const p = parse(rest, ['draft', 'web'], ['state', 'author', 'base', 'head', 'label', 'limit', 'json', 'jq', 'search', 'assignee'], { s: 'state', A: 'author', B: 'base', H: 'head', l: 'label', L: 'limit', S: 'search', q: 'jq', a: 'assignee', d: 'draft' });
  if (p.flags.search) throw new GhError('opsipelago: `gh pr list --search` is real, but not simulated here (filter with --state, --author, --base, --head, --label)');
  if (p.flags.web) throw new GhError('opsipelago: there is no browser here; use `gh pr list`');
  const t = target(ctx, p);
  const state = String(p.flags.state ?? 'open');
  if (!['open', 'closed', 'merged', 'all'].includes(state)) throw new GhError(`invalid argument "${state}" for "-s, --state" flag: valid values are {open|closed|merged|all}`);
  const now = ctx.state.clock;
  let prs = [...pullsOf(t.repo)].sort((a, b) => b.number - a.number);
  if (state !== 'all') prs = prs.filter((x) => (state === 'closed' ? x.state !== 'open' : x.state === state));
  const filtered = !!(p.flags.author || p.flags.base || p.flags.head || p.flags.label || p.flags.draft);
  if (p.flags.author) prs = prs.filter((x) => x.author === (p.flags.author === '@me' ? GH_USER : p.flags.author));
  if (p.flags.base) prs = prs.filter((x) => x.base === p.flags.base);
  if (p.flags.head) prs = prs.filter((x) => x.head === p.flags.head);
  if (p.flags.draft) prs = prs.filter((x) => x.draft);
  for (const l of p.multi.label ?? []) prs = prs.filter((x) => x.labels.includes(l));
  const total = prs.length;
  prs = prs.slice(0, Number(p.flags.limit ?? 30));
  if (printJson(ctx, p, prs.map((x) => jsonFields(t, x, now)), false)) return 0;
  if (!prs.length) {
    ctx.err(filtered ? `no pull requests match your search in ${t.repo.slug}\n` : `no ${state === 'all' ? '' : state + ' '}pull requests in ${t.repo.slug}\n`);
    return 0;
  }
  if (!ctx.stdoutIsTTY) {
    ctx.out(prs.map((x) => [String(x.number), x.title, x.head, x.draft && x.state === 'open' ? 'DRAFT' : STATE[x.state], iso(x.createdAt)].join('\t') + '\n').join(''));
    return 0;
  }
  const what = `${state === 'all' ? '' : state + ' '}pull request${total === 1 ? '' : 's'}`;
  ctx.out(`\nShowing ${prs.length} of ${total} ${what} in ${t.repo.slug}${filtered ? ' that match your search' : ''}\n\n`);
  ctx.out(table([['ID', 'TITLE', 'BRANCH', 'CREATED AT'], ...prs.map((x) => [`#${x.number}`, x.title, x.head, ago(now, x.createdAt)])]));
  return 0;
}

function checkSummary(checks: PrCheck[]): string {
  if (!checks.length) return '';
  const fail = checks.filter((c) => c.bucket === 'fail' || c.bucket === 'cancel').length;
  if (fail) return fail === checks.length ? '× All checks failing' : `× ${fail}/${checks.length} checks failing`;
  if (checks.some((c) => c.bucket === 'pending')) return '- Checks pending';
  return '✓ Checks passing';
}

function reviewWord(t: Target, pr: PullRequest): string {
  return { APPROVED: '✓ Approved', CHANGES_REQUESTED: '+ Changes requested', REVIEW_REQUIRED: '- Review required', '': '' }[reviewDecision(t.repo, pr)];
}

function status(ctx: CommandContext, rest: string[]): number {
  const p = parse(rest, [], []);
  const t = target(ctx, p);
  const now = ctx.state.clock;
  const line = (pr: PullRequest) => {
    const bits = [checkSummary(checksFor(t.repo, pr.headSha, now)), reviewWord(t, pr)].filter(Boolean);
    const state = pr.state === 'merged' ? ' - Merged' : pr.state === 'closed' ? ' - Closed' : pr.draft ? ' - Draft' : '';
    return `  #${pr.number}  ${pr.title} [${pr.head}]${state}\n${bits.length ? `  ${bits.join(' ')}\n` : ''}`;
  };
  const branch = localBranch(ctx);
  const current = branch ? pullForBranch(t.repo, branch) : undefined;
  const open = pullsOf(t.repo).filter((x) => x.state === 'open');
  const mine = open.filter((x) => x.author === GH_USER);
  const asked = open.filter((x) => x.requestedReviewers.includes(GH_USER));
  let out = `\nRelevant pull requests in ${t.repo.slug}\n\nCurrent branch\n`;
  out += current ? line(current) : `  There is no pull request associated with [${branch ?? 'HEAD'}]\n`;
  out += '\nCreated by you\n' + (mine.length ? mine.map(line).join('') : '  You have no open pull requests\n');
  out += '\nRequesting a code review from you\n' + (asked.length ? asked.map(line).join('') : '  You have no pull requests to review\n');
  ctx.out(out + '\n');
  return 0;
}

// ------------------------------------------------------------------ view

const REVIEW_WORD: Record<string, string> = { APPROVED: 'Approved', CHANGES_REQUESTED: 'Changes requested', COMMENTED: 'Commented', DISMISSED: 'Dismissed' };

function indent(text: string): string {
  return text
    .trim()
    .split('\n')
    .map((l) => (l ? `  ${l}` : ''))
    .join('\n');
}

function view(ctx: CommandContext, rest: string[]): number {
  const p = parse(rest, ['comments', 'web'], ['json', 'jq'], { c: 'comments', w: 'web', q: 'jq' });
  if (p.flags.web) throw new GhError('opsipelago: there is no browser here; use `gh pr view`');
  const t = target(ctx, p);
  const pr = selectPull(ctx, t, p);
  const now = ctx.state.clock;
  if (printJson(ctx, p, [jsonFields(t, pr, now)], true)) return 0;
  const commits = prCommits(t.remote, pr).length;
  const { from, to } = prTrees(t.remote, pr);
  const stats = treeStats(t.remote, from, to);
  const state = pr.state === 'open' ? (pr.draft ? 'Draft' : 'Open') : pr.state === 'merged' ? 'Merged' : 'Closed';
  if (!ctx.stdoutIsTTY) {
    const rv = [...latestReviews(pr).values()].map((r) => `${r.user} (${REVIEW_WORD[r.state]})`);
    ctx.out(
      `title:\t${pr.title}\nstate:\t${STATE[pr.state]}\nauthor:\t${pr.author}\nlabels:\t${pr.labels.join(', ')}\nassignees:\t\nreviewers:\t${[...rv, ...pr.requestedReviewers.map((r) => `${r} (Requested)`)].join(', ')}\nprojects:\t\nmilestone:\t\nnumber:\t${pr.number}\nurl:\t${prUrl(t, pr)}\nadditions:\t${stats.reduce((n, s) => n + s.ins, 0)}\ndeletions:\t${stats.reduce((n, s) => n + s.del, 0)}\nauto-merge:\t${pr.autoMerge ? `enabled\t${pr.author}\t${pr.autoMerge}` : 'disabled'}\n--\n${pr.body}\n`,
    );
    return 0;
  }
  let out = `${pr.title} ${ref(t, pr)}\n`;
  out += `${state} • ${pr.author} wants to merge ${commits} commit${commits === 1 ? '' : 's'} into ${pr.base} from ${pr.head} • ${ago(now, pr.createdAt)}\n`;
  const checks = checkSummary(checksFor(t.repo, pr.headSha, now));
  out += `+${stats.reduce((n, s) => n + s.ins, 0)} -${stats.reduce((n, s) => n + s.del, 0)}${checks ? ` • ${checks}` : ''}\n`;
  const reviewers = [...[...latestReviews(pr).values()].map((r) => `${r.user} (${REVIEW_WORD[r.state]})`), ...pr.requestedReviewers.map((r) => `${r} (Requested)`)];
  if (reviewers.length) out += `Reviewers: ${reviewers.join(', ')}\n`;
  if (pr.labels.length) out += `Labels: ${pr.labels.join(', ')}\n`;
  if (pr.autoMerge) out += `Auto-merge: Enabled by ${pr.author}, using ${pr.autoMerge === 'merge' ? 'merge commit' : pr.autoMerge}\n`;
  out += `\n${pr.body.trim() ? indent(pr.body) : '  No description provided'}\n\n`;
  const thread = [
    ...pr.reviews.filter((r) => r.body || r.state !== 'COMMENTED').map((r) => ({ at: r.at, head: `${r.user} ${REVIEW_WORD[r.state].toLowerCase()} • ${ago(now, r.at)}`, body: r.body })),
    ...pr.comments.map((c) => ({ at: c.at, head: `${c.user} • ${ago(now, c.at)}`, body: c.body })),
  ].sort((a, b) => a.at - b.at);
  if (thread.length) {
    const shown = p.flags.comments ? thread : thread.slice(-1);
    if (!p.flags.comments && thread.length > 1) out += `———————— Not showing ${thread.length - 1} comment${thread.length === 2 ? '' : 's'} ————————\n\n`;
    for (const c of shown) out += `${c.head}${c === thread[thread.length - 1] ? ' • Newest comment' : ''}\n\n${c.body.trim() ? indent(c.body) + '\n' : ''}\n`;
    if (!p.flags.comments) out += 'Use --comments to view the full conversation\n';
  }
  out += `View this pull request on GitHub: ${prUrl(t, pr)}\n`;
  ctx.out(out);
  return 0;
}

// ------------------------------------------------------------------ checks

const BUCKET_ORDER = ['fail', 'cancel', 'pending', 'pass', 'skipping'];
const MARK: Record<string, string> = { fail: 'X', cancel: '-', pending: '*', pass: '✓', skipping: '-' };

function checks(ctx: CommandContext, rest: string[]): number {
  const p = parse(rest, ['watch', 'fail-fast', 'required', 'web'], ['interval', 'json', 'jq'], { i: 'interval', w: 'web', q: 'jq' });
  if (p.flags.web) throw new GhError('opsipelago: there is no browser here; use `gh pr checks`');
  const t = target(ctx, p);
  const pr = selectPull(ctx, t, p);
  if (p.flags.watch) {
    const end = checksEnd(t.repo, pr.headSha);
    if (end > ctx.state.clock) {
      ctx.out('Refreshing checks status every 10 seconds. Press Ctrl+C to quit.\n\n');
      ctx.state.clock = end + 1000;
    }
  }
  const now = ctx.state.clock;
  let list = checksFor(t.repo, pr.headSha, now);
  if (p.flags.required) {
    const req = protectionFor(t.repo, pr.base)?.requiredChecks ?? [];
    list = list.filter((c) => req.includes(c.name));
    if (!list.length) throw new GhError(`no required checks reported on the '${pr.head}' branch`);
  }
  if (!list.length) throw new GhError(`no checks reported on the '${pr.head}' branch`);
  list.sort((a, b) => BUCKET_ORDER.indexOf(a.bucket) - BUCKET_ORDER.indexOf(b.bucket) || a.name.localeCompare(b.name));
  const link = (c: PrCheck) => c.targetUrl ?? `${webUrl(t.repo)}/actions/runs/${c.runId}${c.jobId ? `/job/${c.jobId}` : ''}`;
  const took = (c: PrCheck) => (c.startedAt !== undefined && c.completedAt !== undefined ? elapsed(c.completedAt - c.startedAt) : c.bucket === 'pending' ? '' : '0');
  const json = list.map((c) => ({
    name: () => c.name,
    workflow: () => c.workflow,
    event: () => c.event,
    bucket: () => c.bucket,
    state: () => ({ pass: 'SUCCESS', fail: 'FAILURE', pending: 'IN_PROGRESS', skipping: 'SKIPPED', cancel: 'CANCELLED' })[c.bucket],
    link: () => link(c),
    startedAt: () => (c.startedAt ? iso(c.startedAt) : '0001-01-01T00:00:00Z'),
    completedAt: () => (c.completedAt ? iso(c.completedAt) : '0001-01-01T00:00:00Z'),
    description: () => c.description ?? '',
  }));
  const count = (b: string) => list.filter((c) => c.bucket === b).length;
  const code = count('fail') ? 1 : count('pending') ? 8 : 0;
  if (printJson(ctx, p, json, false)) return code;
  const name = (c: PrCheck) => (c.workflow ? `${c.workflow}/${c.name} (${c.event})` : c.name);
  if (!ctx.stdoutIsTTY) {
    ctx.out(list.map((c) => [name(c), c.bucket, took(c), link(c), c.description ?? ''].join('\t') + '\n').join(''));
    return code;
  }
  const headline = count('fail') ? 'Some checks were not successful' : count('pending') ? 'Some checks are still pending' : count('cancel') ? 'Some checks were cancelled' : 'All checks were successful';
  let out = `${headline}\n${count('cancel')} cancelled, ${count('fail')} failing, ${count('pass')} successful, ${count('skipping')} skipped, and ${count('pending')} pending checks\n\n`;
  out += table([['', 'NAME', 'DESCRIPTION', 'ELAPSED', 'URL'], ...list.map((c) => [MARK[c.bucket], name(c), c.description ?? '', took(c), link(c)])]);
  ctx.out(out);
  return code;
}

// ------------------------------------------------------------------ diff

function diff(ctx: CommandContext, rest: string[]): number {
  const p = parse(rest, ['name-only', 'patch', 'web'], ['color'], { w: 'web' });
  if (p.flags.patch) throw new GhError('opsipelago: `gh pr diff --patch` is real, but not simulated here (try `gh pr diff` or `--name-only`)');
  const t = target(ctx, p);
  const pr = selectPull(ctx, t, p);
  const { from, to } = prTrees(t.remote, pr);
  if (p.flags['name-only']) {
    ctx.out(treeStats(t.remote, from, to).map((s) => s.path + '\n').join(''));
    return 0;
  }
  ctx.out(treeDiff(t.remote, from, to));
  return 0;
}

// ------------------------------------------------------------------ review / comment

function review(ctx: CommandContext, rest: string[]): number {
  const p = parse(rest, ['approve', 'request-changes', 'comment'], ['body', 'body-file'], { a: 'approve', r: 'request-changes', c: 'comment', b: 'body', F: 'body-file' });
  const kinds = (['approve', 'request-changes', 'comment'] as const).filter((k) => p.flags[k]);
  if (kinds.length !== 1) throw new GhError('need exactly one of --approve, --request-changes, or --comment');
  const t = target(ctx, p);
  const pr = selectPull(ctx, t, p);
  let body = typeof p.flags.body === 'string' ? p.flags.body : '';
  if (typeof p.flags['body-file'] === 'string') body = p.flags['body-file'] === '-' ? ctx.stdin : ctx.vfs.readFile(ctx.resolve(p.flags['body-file']));
  const kind = kinds[0];
  if (kind !== 'approve' && !body.trim()) throw new GhError(`body cannot be blank for ${kind} review`);
  if (pr.author === GH_USER && kind === 'approve') throw new GhError('failed to create review: GraphQL: Review Can not approve your own pull request (addPullRequestReview)');
  if (pr.author === GH_USER && kind === 'request-changes') throw new GhError('failed to create review: GraphQL: Review Can not request changes on your own pull request (addPullRequestReview)');
  if (pr.state !== 'open' && kind !== 'comment') throw new GhError(`failed to create review: GraphQL: Pull request is ${pr.state === 'merged' ? 'merged' : 'closed'} (addPullRequestReview)`);
  addReview(ctx.state, pr, GH_USER, kind === 'approve' ? 'APPROVED' : kind === 'request-changes' ? 'CHANGES_REQUESTED' : 'COMMENTED', body);
  ctx.note(kind === 'approve' ? `✓ Approved pull request ${ref(t, pr)}\n` : kind === 'request-changes' ? `+ Requested changes to pull request ${ref(t, pr)}\n` : `- Reviewed pull request ${ref(t, pr)}\n`);
  settleAutoMerges(ctx.state);
  return 0;
}

function comment(ctx: CommandContext, rest: string[]): number {
  const p = parse(rest, ['web', 'edit-last'], ['body', 'body-file'], { b: 'body', F: 'body-file', w: 'web' });
  const t = target(ctx, p);
  const pr = selectPull(ctx, t, p);
  let body = typeof p.flags.body === 'string' ? p.flags.body : undefined;
  if (typeof p.flags['body-file'] === 'string') body = p.flags['body-file'] === '-' ? ctx.stdin : ctx.vfs.readFile(ctx.resolve(p.flags['body-file']));
  if (body === undefined) throw new GhError('`--body`, `--body-file` or `--web` required when not running interactively');
  if (!body.trim()) throw new GhError('GraphQL: Body cannot be blank (addComment)');
  const id = nextId(ctx.state, 2_400_000_000);
  pr.comments.push({ id, user: GH_USER, body, at: ctx.state.clock });
  pr.updatedAt = ctx.state.clock;
  ctx.out(`${prUrl(t, pr)}#issuecomment-${id}\n`);
  return 0;
}

// ------------------------------------------------------------------ merge

const MERGED_WORD: Record<MergeMethod, string> = { merge: 'Merged', squash: 'Squashed and merged', rebase: 'Rebased and merged' };

function deleteBranches(ctx: CommandContext, t: Target, pr: PullRequest): void {
  const local = findRepo(ctx.state, ctx.vfs, ctx.state.cwd);
  if (local && local.heads[pr.head]) {
    const here = currentBranch(local) === pr.head;
    const script = `${here ? `git checkout -q ${pr.base} && git pull -q --ff-only origin ${pr.base}; ` : ''}git branch -D ${pr.head}`;
    ctx.shell.exec(['bash', '-c', `{ ${script}; } >/dev/null 2>&1`]);
    ctx.note(here ? `✓ Deleted local branch ${pr.head} and switched to branch ${pr.base}\n` : `✓ Deleted local branch ${pr.head}\n`);
  }
  if (t.remote.heads[pr.head] && !pullsOf(t.repo).some((x) => x !== pr && x.state === 'open' && x.base === pr.head)) {
    delete t.remote.heads[pr.head];
    ctx.note(`✓ Deleted remote branch ${pr.head}\n`);
  }
}

function merge(ctx: CommandContext, rest: string[]): number {
  const p = parse(rest, ['merge', 'squash', 'rebase', 'delete-branch', 'admin', 'auto', 'disable-auto'], ['subject', 'body', 'body-file', 'match-head-commit', 'author-email'], {
    m: 'merge',
    s: 'squash',
    r: 'rebase',
    d: 'delete-branch',
    t: 'subject',
    b: 'body',
    F: 'body-file',
    A: 'author-email',
  });
  const t = target(ctx, p);
  settleAutoMerges(ctx.state);
  const pr = selectPull(ctx, t, p);
  if (p.flags['disable-auto']) {
    delete pr.autoMerge;
    ctx.note(`✓ Auto-merge disabled for pull request ${ref(t, pr)}\n`);
    return 0;
  }
  const methods = (['merge', 'squash', 'rebase'] as const).filter((m) => p.flags[m]);
  if (methods.length > 1) throw new GhError('only one of --merge, --rebase, or --squash can be enabled');
  if (!methods.length) throw new GhError('--merge, --rebase, or --squash required when not running interactively');
  if (p.flags.admin && p.flags.auto) throw new GhError('specify only one of `--auto`, `--disable-auto`, or `--admin`');
  const method = methods[0];
  if (pr.state === 'merged') throw new GhError(`X Pull request ${ref(t, pr)} (${pr.title}) was already merged`);
  if (pr.state === 'closed') throw new GhError(`X Pull request ${ref(t, pr)} (${pr.title}) can't be merged because it is closed`);
  if (typeof p.flags['match-head-commit'] === 'string' && p.flags['match-head-commit'] !== pr.headSha) {
    throw new GhError(`GraphQL: Head branch was modified. Review and try the merge again. (mergePullRequest)`);
  }
  const now = ctx.state.clock;
  const m = mergeability(t.repo, t.remote, pr, now, !!p.flags.admin);
  if (p.flags.auto && m.status !== 'CLEAN' && m.status !== 'UNSTABLE' && m.status !== 'DIRTY' && m.status !== 'DRAFT') {
    pr.autoMerge = method;
    ctx.note(`✓ Pull request ${ref(t, pr)} will be automatically merged via ${method} when all requirements are met\n`);
    return 0;
  }
  if (m.status === 'DRAFT') throw new GhError(`X Pull request ${ref(t, pr)} is still a draft`);
  if (m.status === 'DIRTY') throw new GhError(`X Pull request ${ref(t, pr)} is not mergeable: the merge commit cannot be cleanly created.`);
  if (!m.allowed) {
    const why = m.status === 'BEHIND' ? 'the head branch is not up to date with the base branch' : 'the base branch policy prohibits the merge';
    const admin = protectionFor(t.repo, pr.base)?.enforceAdmins ? '' : 'To use administrator privileges to immediately merge the pull request, add the `--admin` flag.\n';
    ctx.err(`X Pull request ${ref(t, pr)} is not mergeable: ${why}.\nTo have the pull request merged after all the requirements have been met, add the \`--auto\` flag.\n${admin}`);
    ctx.note(m.reasons.map((r) => `opsipelago: ${r}\n`).join(''));
    return 1;
  }
  let body = typeof p.flags.body === 'string' ? p.flags.body : undefined;
  if (typeof p.flags['body-file'] === 'string') body = p.flags['body-file'] === '-' ? ctx.stdin : ctx.vfs.readFile(ctx.resolve(p.flags['body-file']));
  const res = mergePull(ctx.state, t.url, t.remote, pr, { method, by: GH_USER, subject: typeof p.flags.subject === 'string' ? p.flags.subject : undefined, body });
  if ('error' in res) throw new GhError(`X Pull request ${ref(t, pr)} is not mergeable: ${res.error}.`);
  ctx.note(`✓ ${MERGED_WORD[method]} pull request ${ref(t, pr)} (${pr.title})\n`);
  if (p.flags['delete-branch']) deleteBranches(ctx, t, pr);
  return 0;
}

// ------------------------------------------------------------------ close / reopen / ready / checkout / edit

function close(ctx: CommandContext, rest: string[]): number {
  const p = parse(rest, ['delete-branch'], ['comment'], { c: 'comment', d: 'delete-branch' });
  const t = target(ctx, p);
  const pr = selectPull(ctx, t, p);
  if (pr.state === 'merged') throw new GhError(`X Pull request ${ref(t, pr)} (${pr.title}) can't be closed because it was already merged`);
  if (pr.state === 'closed') {
    ctx.note(`! Pull request ${ref(t, pr)} (${pr.title}) is already closed\n`);
    return 0;
  }
  if (typeof p.flags.comment === 'string') pr.comments.push({ id: nextId(ctx.state, 2_400_000_000), user: GH_USER, body: p.flags.comment, at: ctx.state.clock });
  closePull(ctx.state, pr);
  ctx.note(`✓ Closed pull request ${ref(t, pr)} (${pr.title})\n`);
  if (p.flags['delete-branch']) deleteBranches(ctx, t, pr);
  return 0;
}

function reopen(ctx: CommandContext, rest: string[]): number {
  const p = parse(rest, [], ['comment'], { c: 'comment' });
  const t = target(ctx, p);
  const arg = p.args[0];
  const pr = arg && !/^#?\d+$/.test(arg) && !arg.includes('/pull/') ? pullsOf(t.repo).filter((x) => x.head === arg).pop() : selectPull(ctx, t, p);
  if (!pr) throw new GhError(`no pull requests found for branch "${arg}"`);
  if (pr.state === 'merged') throw new GhError(`X Pull request ${ref(t, pr)} (${pr.title}) can't be reopened because it was already merged`);
  if (pr.state === 'open') {
    ctx.note(`! Pull request ${ref(t, pr)} (${pr.title}) is already open\n`);
    return 0;
  }
  if (!t.remote.heads[pr.head]) throw new GhError(`GraphQL: Could not open the pull request. (reopenPullRequest)`);
  reopenPull(ctx.state, t.url, t.remote, pr);
  ctx.note(`✓ Reopened pull request ${ref(t, pr)} (${pr.title})\n`);
  return 0;
}

function ready(ctx: CommandContext, rest: string[]): number {
  const p = parse(rest, ['undo'], []);
  const t = target(ctx, p);
  const pr = selectPull(ctx, t, p);
  if (pr.state !== 'open') throw new GhError(`X Pull request ${ref(t, pr)} is closed. Only draft pull requests can be marked as "ready for review"`);
  if (p.flags.undo) {
    if (pr.draft) ctx.note(`! Pull request ${ref(t, pr)} is already "in draft"\n`);
    else {
      pr.draft = true;
      ctx.note(`✓ Pull request ${ref(t, pr)} is converted to "draft"\n`);
    }
    return 0;
  }
  if (!pr.draft) {
    ctx.note(`! Pull request ${ref(t, pr)} is already "ready for review"\n`);
    return 0;
  }
  delete pr.draft;
  pr.updatedAt = ctx.state.clock;
  ctx.note(`✓ Pull request ${ref(t, pr)} is marked as "ready for review"\n`);
  settleAutoMerges(ctx.state);
  return 0;
}

function checkout(ctx: CommandContext, rest: string[]): number {
  const p = parse(rest, ['force', 'detach'], ['branch'], { f: 'force', b: 'branch' });
  const t = target(ctx, p);
  if (!p.args[0]) throw new GhError('argument required');
  const pr = selectPull(ctx, t, p);
  const local = findRepo(ctx.state, ctx.vfs, ctx.state.cwd);
  if (!local) throw new GhError('failed to run git: fatal: not a git repository (or any of the parent directories): .git');
  if (!t.remote.heads[pr.head]) throw new GhError(`failed to run git: fatal: couldn't find remote ref refs/heads/${pr.head}`);
  const name = typeof p.flags.branch === 'string' ? p.flags.branch : pr.head;
  const remoteName = Object.entries(local.remotes).find(([, r]) => r.url === t.url)?.[0] ?? 'origin';
  const script = local.heads[name]
    ? `git fetch -q ${remoteName} && git checkout ${name} && git merge --ff-only ${remoteName}/${pr.head}`
    : name === pr.head
      ? `git fetch -q ${remoteName} && git checkout ${name}`
      : `git fetch -q ${remoteName} && git checkout -b ${name} ${remoteName}/${pr.head}`;
  return ctx.shell.exec(['bash', '-c', script]);
}

function edit(ctx: CommandContext, rest: string[]): number {
  const p = parse(rest, [], ['title', 'body', 'body-file', 'base', 'add-label', 'remove-label', 'add-reviewer', 'remove-reviewer', 'add-assignee'], { t: 'title', b: 'body', F: 'body-file', B: 'base' });
  const t = target(ctx, p);
  const pr = selectPull(ctx, t, p);
  if (typeof p.flags.base === 'string') {
    if (!t.remote.heads[p.flags.base]) throw new GhError(`GraphQL: Proposed base branch '${p.flags.base}' was not found (updatePullRequest)`);
    pr.base = p.flags.base;
  }
  if (typeof p.flags.title === 'string') pr.title = p.flags.title;
  if (typeof p.flags.body === 'string') pr.body = p.flags.body;
  if (typeof p.flags['body-file'] === 'string') pr.body = p.flags['body-file'] === '-' ? ctx.stdin : ctx.vfs.readFile(ctx.resolve(p.flags['body-file']));
  const split = (k: string) => (p.multi[k] ?? []).flatMap((x) => x.split(',')).map((x) => x.trim()).filter(Boolean);
  pr.labels = [...new Set([...pr.labels, ...split('add-label')])].filter((l) => !split('remove-label').includes(l));
  const add = split('add-reviewer');
  if (add.includes(pr.author)) throw new GhError('GraphQL: Review cannot be requested from pull request author. (requestReviewsByLogin)');
  pr.requestedReviewers = [...new Set([...pr.requestedReviewers, ...add])].filter((r) => !split('remove-reviewer').includes(r));
  pr.updatedAt = ctx.state.clock;
  ctx.out(prUrl(t, pr) + '\n');
  return 0;
}

// ------------------------------------------------------------------ dispatch

export function ghPr(ctx: CommandContext, argv: string[]): number {
  const [sub, ...rest] = argv;
  if (ctx.state.forge) settleAutoMerges(ctx.state);
  switch (sub) {
    case 'create':
    case 'new':
      return create(ctx, rest);
    case 'list':
    case 'ls':
      return list(ctx, rest);
    case 'status':
      return status(ctx, rest);
    case 'view':
      return view(ctx, rest);
    case 'checks':
      return checks(ctx, rest);
    case 'diff':
      return diff(ctx, rest);
    case 'review':
      return review(ctx, rest);
    case 'comment':
      return comment(ctx, rest);
    case 'merge':
      return merge(ctx, rest);
    case 'close':
      return close(ctx, rest);
    case 'reopen':
      return reopen(ctx, rest);
    case 'ready':
      return ready(ctx, rest);
    case 'checkout':
    case 'co':
      return checkout(ctx, rest);
    case 'edit':
      return edit(ctx, rest);
    case undefined:
      ctx.out(PR_HELP);
      return 0;
    case 'lock':
    case 'unlock':
    case 'revert':
    case 'update-branch':
      throw new GhError(`opsipelago: 'gh pr ${sub}' is real, but not simulated here`);
  }
  throw new GhError(`unknown command "${sub}" for "gh pr"\n\nUsage:  gh pr <command> [flags]`);
}

const PR_HELP = `Work with GitHub pull requests.

USAGE
  gh pr <command> [flags]

GENERAL COMMANDS
  create:        Create a pull request
  list:          List pull requests in a repository
  status:        Show status of relevant pull requests

TARGETED COMMANDS
  checkout:      Check out a pull request in git
  checks:        Show CI status for a single pull request
  close:         Close a pull request
  comment:       Add a comment to a pull request
  diff:          View changes in a pull request
  edit:          Edit a pull request
  merge:         Merge a pull request
  ready:         Mark a pull request as ready for review
  reopen:        Reopen a pull request
  review:        Add a review to a pull request
  view:          View a pull request
`;
