/** `glab mr`: merge requests from the terminal. Wording follows glab 1.48. */
import { currentBranch, findRepo } from '../git/repo';
import { ago } from '../forge';
import type { PullRequest } from '../forge/types';
import type { CommandContext } from '../shell/types';
import { treeStats } from '../git/ops';
import { defaultBranch, type RepoCtx } from './web/common';
import { projectCtx } from './gitlab-web/common';
import { mrJson } from './gitlab-web/rest';
import { apiError, GlabError, localBranch, parse, target, type Parsed } from './glabcore';
import { headPipeline, pipelineWord } from './glstatus';
import { addNote, approveMr, canAutoMerge, closeMr, GL_USER, hasApproved, mergeMr, mergeStatus, openMr, reopenMr, setAutoMerge, setTitle, settleMrs, unapproveMr, withoutDraft } from './mrs';
import { pullsOf, prTrees } from './pulls';

const webUrl = (c: RepoCtx, mr: PullRequest) => `https://gitlab.com/${c.slug}/-/merge_requests/${mr.number}`;
const display = (c: RepoCtx, mr: PullRequest) => `!${mr.number} ${mr.title} (${mr.head})\n ${webUrl(c, mr)}\n\n`;
const table = (rows: string[][]) => {
  const w: number[] = [];
  for (const r of rows) r.forEach((x, i) => (w[i] = Math.max(w[i] ?? 0, [...x].length)));
  return rows.map((r) => r.map((x, i) => x + ' '.repeat(w[i] - [...x].length)).join('\t').trimEnd() + '\n').join('');
};

function project(ctx: CommandContext, p: Parsed): RepoCtx {
  const t = target(ctx, p);
  settleMrs(ctx.state);
  return projectCtx(ctx.state, t.repo.slug)!;
}

/** The merge request named by id or branch, or the open one of the current branch. */
function find(ctx: CommandContext, c: RepoCtx, ref: string | undefined): PullRequest {
  const all = pullsOf(c.repo);
  const id = ref && /^!?\d+$/.test(ref) ? Number(ref.replace('!', '')) : null;
  if (id !== null) {
    const hit = all.find((m) => m.number === id);
    if (!hit) throw new GlabError(`ERROR: failed to get merge request ${id}: GET https://gitlab.com/api/v4/projects/${encodeURIComponent(c.slug)}/merge_requests/${id}: 404 {message: 404 Not found}`);
    return hit;
  }
  const branch = ref ?? localBranch(ctx);
  const hit = all.find((m) => m.state === 'open' && m.head === branch);
  if (!hit) throw new GlabError(`ERROR: no open merge request available for "${branch}"`);
  return hit;
}

function list(ctx: CommandContext, argv: string[]): number {
  const p = parse(argv, ['all', 'closed', 'merged', 'draft'], ['source-branch', 'target-branch', 'author', 'label', 'search', 'per-page', 'output'], { A: 'all', c: 'closed', M: 'merged', d: 'draft', s: 'source-branch', t: 'target-branch', l: 'label', P: 'per-page', F: 'output' });
  const c = project(ctx, p);
  const state = p.flags.all ? null : p.flags.closed ? 'closed' : p.flags.merged ? 'merged' : 'open';
  const f = p.flags;
  const rows = pullsOf(c.repo)
    .filter((m) => (!state || m.state === state) && (!f['source-branch'] || m.head === f['source-branch']) && (!f['target-branch'] || m.base === f['target-branch']) && (!f.author || m.author === f.author) && (!f.label || m.labels.includes(String(f.label))) && (!f.draft || m.draft) && (!f.search || `${m.title} ${m.body}`.toLowerCase().includes(String(f.search).toLowerCase())))
    .sort((a, b) => b.number - a.number)
    .slice(0, Number(f['per-page'] ?? 30));
  if (f.output === 'json') {
    ctx.out(JSON.stringify(rows.map((m) => mrJson(c, m))) + '\n');
    return 0;
  }
  const search = !!(f['source-branch'] || f['target-branch'] || f.author || f.label || f.draft || f.search);
  const name = `${state ? `${state} ` : ''}merge request${rows.length === 1 ? '' : 's'}`;
  if (!rows.length) ctx.out(search ? `No ${name} match your search in ${c.slug}.\n\n\n` : `No ${name} available on ${c.slug}.\n\n`);
  else ctx.out(`Showing ${rows.length} ${name} ${search ? `in ${c.slug} that match your search.` : `on ${c.slug}.`} (Page 1)\n\n${table(rows.map((m) => [`!${m.number}`, `${c.slug}!${m.number}`, m.title, `(${m.base}) ← (${m.head})`]))}\n`);
  return 0;
}

function view(ctx: CommandContext, argv: string[]): number {
  const p = parse(argv, ['comments', 'system-logs', 'web'], ['output'], { c: 'comments', s: 'system-logs', w: 'web', F: 'output' });
  const c = project(ctx, p);
  const mr = find(ctx, c, p.args[0]);
  if (p.flags.web) throw new GlabError(`opsipelago: open ${webUrl(c, mr)} in the 🌐 Browser above`);
  if (p.flags.output === 'json') {
    ctx.out(JSON.stringify(mrJson(c, mr)) + '\n');
    return 0;
  }
  const now = ctx.state.clock;
  const run = headPipeline(c.repo, mr);
  const { from, to } = prTrees(c.remote, mr);
  let o = `${mr.state} • opened by ${mr.author} ${ago(now, mr.createdAt)}\n${mr.title} !${mr.number}\n`;
  if (mr.body) o += `\n${mr.body.trimEnd()}\n\n`;
  o += `\n0 upvotes • 0 downvotes • ${mr.comments.filter((n) => !n.system).length} comments\n`;
  if (mr.labels.length) o += `Labels: ${mr.labels.join(', ')}\n`;
  if (mr.requestedReviewers.length) o += `Reviewers: ${mr.requestedReviewers.join(', ')}\n`;
  if (run) {
    const word = pipelineWord(run, now);
    o += `Pipeline status: ${word} (View pipeline with \`glab ci view ${mr.head}\`)\n`;
    if (mr.autoMerge && word !== 'success') o += '! Requires pipeline to succeed before merging.\n';
  }
  o += `✓ This merge request has ${treeStats(c.remote, from, to).length} changes.\n`;
  if (mr.state === 'merged') o += `✓ The changes were merged into ${mr.base} by ${mr.mergedBy} ${ago(now, mr.mergedAt!)}.\n`;
  if (mergeStatus(c.repo, c.remote, mr, now) === 'conflict') o += '✗ This branch has conflicts that must be resolved.\n';
  if (p.flags.comments) {
    const notes = mr.comments.filter((n) => !n.system || p.flags['system-logs']);
    o += '--------------------------------------------\nComments / Notes\n--------------------------------------------\n\n';
    o += notes.length ? notes.map((n) => (n.system ? `${n.user} ${n.body} ${ago(now, n.at)}\n\n` : `${n.user} commented ${ago(now, n.at)}\n ${n.body}\n\n`)).join('') : 'This merge request has no comments.\n';
  }
  ctx.out(`${o}\nView this merge request on GitLab: ${webUrl(c, mr)}\n`);
  return 0;
}

function create(ctx: CommandContext, argv: string[]): number {
  const p = parse(argv, ['fill', 'draft', 'wip', 'push', 'yes', 'remove-source-branch', 'squash-before-merge', 'no-editor'], ['title', 'description', 'source-branch', 'target-branch', 'label', 'reviewer', 'assignee'], { f: 'fill', y: 'yes', t: 'title', d: 'description', s: 'source-branch', b: 'target-branch', l: 'label', a: 'assignee' });
  const c = project(ctx, p);
  const fill = !!p.flags.fill;
  if (p.flags.title !== undefined && p.flags.description !== undefined && fill) throw new GlabError('ERROR: usage of --title and --description overrides --fill.');
  if (!fill && (p.flags.title === undefined || p.flags.description === undefined)) throw new GlabError("opsipelago: glab asks for the title and description here; give them with --title and --description, or use --fill (the commit's text)");
  if (!p.flags.yes) throw new GlabError('opsipelago: glab asks "What\'s next?" here; add --yes to submit the merge request');
  const local = findRepo(ctx.state, ctx.vfs, ctx.state.cwd);
  const head = (p.flags['source-branch'] as string | undefined) ?? (local ? currentBranch(local) : null) ?? '';
  const base = (p.flags['target-branch'] as string | undefined) ?? defaultBranch(c.remote);
  if (head === base) throw new GlabError(`You must be on a different branch other than "${base}"`);
  if (fill && !c.remote.heads[base]) throw new GlabError(`ERROR: target branch ${base} does not exist on remote. Specify target branch with the --target-branch flag`);
  if ((fill || p.flags.push) && local && local.heads[head] && local.heads[head] !== c.remote.heads[head]) {
    const code = ctx.shell.exec(['git', 'push', '-u', Object.keys(local.remotes)[0] ?? 'origin', head]);
    if (code !== 0) return code;
  }
  const tip = c.remote.heads[head] ? c.remote.objects.commits[c.remote.heads[head]] : undefined;
  const [subject = '', ...body] = (tip?.message ?? '').trimEnd().split('\n');
  let title = (p.flags.title as string | undefined) ?? subject;
  if (p.flags.draft || p.flags.wip) title = `Draft: ${title}`;
  ctx.err(`\nCreating ${p.flags.draft || p.flags.wip ? 'draft ' : ''}merge request for ${head} into ${base} in ${c.slug}\n\n`);
  const mr = openMr(ctx.state, c.url, c.remote, { title, body: (p.flags.description as string | undefined) ?? body.join('\n').trim(), head, base, author: GL_USER, labels: (p.multi.label ?? []).flatMap((l) => l.split(',')), reviewers: (p.multi.reviewer ?? []).flatMap((l) => l.split(',')), squash: !!p.flags['squash-before-merge'], removeSource: p.flags['remove-source-branch'] ? true : undefined });
  if (typeof mr === 'string') throw apiError(c.url, c.slug, 'POST', '/merge_requests', mr.startsWith('Another') ? 409 : 400, `[${mr}]`);
  ctx.out(display(c, mr));
  return 0;
}

function merge(ctx: CommandContext, argv: string[]): number {
  // `--auto-merge` is on by default; `--auto-merge=false` turns it off.
  const off = argv.some((a) => /^--(auto-merge|when-pipeline-succeeds)=false$/.test(a));
  const p = parse(argv.map((a) => a.replace(/^(--(?:auto-merge|when-pipeline-succeeds))=(?:true|false)$/, '$1')), ['yes', 'squash', 'rebase', 'remove-source-branch', 'auto-merge', 'when-pipeline-succeeds'], ['sha', 'message', 'squash-message'], { y: 'yes', s: 'squash', r: 'rebase', d: 'remove-source-branch', m: 'message' });
  if (p.flags.squash && p.flags.rebase) throw new GlabError('ERROR: only one of --rebase or --squash can be enabled');
  if (p.flags['squash-message'] && !p.flags.squash) throw new GlabError('ERROR: --squash-message can only be used with --squash.');
  if (p.flags.rebase) throw new GlabError('opsipelago: glab mr merge --rebase is real, but not simulated here; rebase the branch with git and push it');
  const c = project(ctx, p);
  const mr = find(ctx, c, p.args[0]);
  const now = ctx.state.clock;
  const status = mergeStatus(c.repo, c.remote, mr, now);
  const run = headPipeline(c.repo, mr);
  const word = run && pipelineWord(run, now);
  if (mr.draft && mr.state === 'open') throw new GlabError(`ERROR: this merge request is still a draft. Run \`glab mr update ${mr.number} --ready\` to mark it as ready for review.`);
  if (mr.autoMerge && word !== 'success') throw new GlabError('ERROR: the pipeline for this merge request has failed. The pipeline must succeed before merging.');
  if (mr.state === 'merged') throw new GlabError('ERROR: this merge request has already been merged.');
  if (mr.state === 'closed') throw new GlabError('ERROR: this merge request has been closed.');
  if (status === 'conflict') throw new GlabError('ERROR: merge conflicts exist. Resolve the conflicts and try again, or merge locally.');
  if (!p.flags.yes) throw new GlabError('opsipelago: glab asks how to merge here; answer with flags: --yes merges (add --squash or --remove-source-branch)');
  if (!off && run && (word === 'failed' || word === 'canceled')) {
    ctx.out(`✗ Pipeline status: ${word}\n✗ Cannot perform merge action\n`);
    return 1;
  }
  const opts = { squash: p.flags.squash ? true : undefined, removeSource: p.flags['remove-source-branch'] ? true : undefined };
  const path = `/merge_requests/${mr.number}/merge`;
  if (p.flags.sha && p.flags.sha !== mr.headSha) throw apiError(c.url, c.slug, 'PUT', path, 409, `SHA does not match HEAD of source branch: ${mr.headSha}`);
  let out = '';
  let merged = true;
  if (!off && canAutoMerge(c.repo, c.remote, mr, now)) {
    setAutoMerge(ctx.state, mr, opts);
    merged = false;
  } else {
    if (status !== 'mergeable') throw apiError(c.url, c.slug, 'PUT', path, 405, '405 Method Not Allowed');
    const r = mergeMr(ctx.state, c.url, c.remote, mr, { by: GL_USER, ...opts, message: p.flags.message as string | undefined, squashMessage: p.flags['squash-message'] as string | undefined });
    if ('error' in r) throw apiError(c.url, c.slug, 'PUT', path, 422, r.error);
  }
  if (!off) out += !run ? `! No pipeline running on ${mr.head}\n` : word === 'success' ? '✓ Pipeline succeeded.\n' : `! Pipeline status: ${word}\n${merged ? '' : '✓ Will auto-merge\n'}`;
  if (merged) out += '✓ Merged!\n';
  ctx.out(out + display(c, mr));
  return 0;
}

function update(ctx: CommandContext, argv: string[]): number {
  const p = parse(argv, ['draft', 'ready', 'wip', 'remove-source-branch', 'squash-before-merge'], ['title', 'description', 'label', 'unlabel'], { r: 'ready', t: 'title', d: 'description', l: 'label', u: 'unlabel' });
  const c = project(ctx, p);
  const mr = find(ctx, c, p.args[0]);
  const did: string[] = [];
  let title = mr.title;
  if (typeof p.flags.title === 'string') {
    title = p.flags.title;
    did.push(`updated title to ${JSON.stringify(title)}`);
  }
  if (p.flags.draft || p.flags.wip) {
    title = `Draft: ${title}`;
    did.push('marked as Draft');
  } else if (p.flags.ready) {
    title = withoutDraft(title);
    did.push('marked as ready');
  }
  if (typeof p.flags.description === 'string') {
    mr.body = p.flags.description;
    did.push('updated description');
  }
  const names = (k: string) => (p.multi[k] ?? []).flatMap((l) => l.split(','));
  if (names('label').length) {
    mr.labels = [...new Set([...mr.labels, ...names('label')])];
    did.push(`added labels ${names('label').join(' ')}`);
  }
  if (names('unlabel').length) {
    mr.labels = mr.labels.filter((l) => !names('unlabel').includes(l));
    did.push(`removed labels ${names('unlabel').join(' ')}`);
  }
  for (const [flag, key, what] of [['remove-source-branch', 'removeSource', 'removal of source branch on merge.'], ['squash-before-merge', 'squash', 'squashing of commits before merge.']] as const) {
    if (!p.flags[flag]) continue;
    did.push(`${mr[key] ? 'disabled' : 'enabled'} ${what}`);
    mr[key] = mr[key] ? undefined : true;
  }
  if (title !== mr.title) setTitle(ctx.state, mr, title);
  mr.updatedAt = ctx.state.clock;
  ctx.out(`- Updating merge request !${mr.number}\n${did.map((d) => `✓ ${d}\n`).join('')}${display(c, mr)}`);
  return 0;
}

export function glabMr(ctx: CommandContext, argv: string[]): number {
  const [sub, ...rest] = argv;
  const simple = (): [RepoCtx, PullRequest] => {
    const p = parse(rest, [], []);
    const c = project(ctx, p);
    return [c, find(ctx, c, p.args[0])];
  };
  switch (sub) {
    case 'list':
    case 'ls':
      return list(ctx, rest);
    case 'view':
    case 'show':
      return view(ctx, rest);
    case 'create':
    case 'new':
      return create(ctx, rest);
    case 'merge':
    case 'accept':
      return merge(ctx, rest);
    case 'update':
      return update(ctx, rest);
    case 'approve': {
      const [c, mr] = simple();
      if (mr.state === 'merged') throw new GlabError('ERROR: this merge request has already been merged.');
      if (mr.state === 'closed') throw new GlabError('ERROR: this merge request has been closed.');
      ctx.out(`- Approving merge request !${mr.number}\n`);
      if (hasApproved(mr, GL_USER)) throw apiError(c.url, c.slug, 'POST', `/merge_requests/${mr.number}/approve`, 401, '401 Unauthorized');
      approveMr(ctx.state, mr, GL_USER);
      ctx.out('✓ Approved\n');
      return 0;
    }
    case 'revoke': {
      const [c, mr] = simple();
      ctx.out(`- Revoking approval for merge request !${mr.number}...\n`);
      if (!hasApproved(mr, GL_USER)) throw apiError(c.url, c.slug, 'POST', `/merge_requests/${mr.number}/unapprove`, 404, '404 Not found');
      unapproveMr(ctx.state, mr, GL_USER);
      ctx.out('✓ Merge request approval revoked.\n');
      return 0;
    }
    case 'close': {
      const [c, mr] = simple();
      if (mr.state === 'merged') throw new GlabError('ERROR: this merge request has already been merged.');
      if (mr.state === 'closed') throw new GlabError('ERROR: this merge request has been closed.');
      closeMr(ctx.state, mr);
      ctx.out(`- Closing merge request...\n✗ Closed merge request !${mr.number}.\n${display(c, mr)}`);
      return 0;
    }
    case 'reopen':
    case 'open': {
      const [c, mr] = simple();
      if (mr.state === 'merged') throw new GlabError('ERROR: this merge request has already been merged.');
      if (mr.state === 'open') throw new GlabError('ERROR: this merge request is already open.');
      reopenMr(ctx.state, c.url, c.remote, mr);
      ctx.out(`- Reopening merge request !${mr.number}...\n✓ Reopened merge request !${mr.number}.\n${display(c, mr)}`);
      return 0;
    }
    case 'note':
    case 'comment': {
      const p = parse(rest, ['unique'], ['message'], { m: 'message' });
      const c = project(ctx, p);
      const mr = find(ctx, c, p.args[0]);
      const body = p.flags.message as string | undefined;
      if (body === undefined) throw new GlabError('opsipelago: glab opens an editor for the note here; give the text with -m "..."');
      if (!body.trim()) throw new GlabError('ERROR: aborted... Note has an empty message.');
      ctx.out(`${webUrl(c, mr)}#note_${addNote(ctx.state, mr, GL_USER, body)}\n`);
      return 0;
    }
    case 'checkout': {
      const p = parse(rest, [], []);
      const mr = find(ctx, project(ctx, p), p.args[0]);
      return ctx.shell.exec(['git', 'fetch', '-q', 'origin']) || ctx.shell.exec(['git', 'checkout', mr.head]);
    }
    case undefined:
      ctx.out('Create, view, and manage merge requests.\n\nUSAGE\n  glab mr <command> [flags]\n\nCORE COMMANDS (simulated)\n  approve:  Approve merge requests.\n  checkout: Check out an open merge request.\n  close:    Close a merge request.\n  create:   Create a new merge request.\n  list:     List merge requests.\n  merge:    Merge or accept a merge request.\n  note:     Add a comment or note to a merge request.\n  reopen:   Reopen a merge request.\n  revoke:   Revoke approval on a merge request.\n  update:   Update a merge request.\n  view:     Display the title, body, and other information about a merge request.\n');
      return 0;
    case 'delete':
    case 'diff':
    case 'rebase':
    case 'subscribe':
    case 'unsubscribe':
    case 'todo':
    case 'for':
    case 'issues':
    case 'approvers':
      throw new GlabError(`opsipelago: 'glab mr ${sub}' is real, but not simulated here`);
  }
  throw new GlabError(`ERROR: unknown command "${sub}" for "glab mr"`);
}
