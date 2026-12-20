/**
 * Jenkins jobs over time: the build queue (a quiet period, builds that wait for an agent), triggers
 * (GitHub push webhooks, `pollSCM`), multibranch branch indexing, and the commit statuses that
 * multibranch builds report back to GitHub.
 */
import type { SimState } from '../../state';
import { forgeRepo, isHosted, kindOf } from '../../forge';
import { pullsOf } from '../pulls';
import { branchMatches } from './declarative';
import { runBuild, Target } from './run';
import type { JenkinsBuild, JenkinsJob, JenkinsState, QueueItem } from './types';

export function jenkinsOf(state: SimState): JenkinsState | undefined {
  return state.jenkins;
}

/** `shop` or `shop/main` → the job and how to address it. */
export function findTarget(j: JenkinsState, fullName: string): Target | null {
  const [top, child, ...rest] = fullName.replace(/^\/+|\/+$/g, '').split('/');
  if (rest.length) return null;
  const job = j.jobs[top];
  if (!job) return null;
  if (child === undefined) return { job, fullName: top, urlPath: `job/${encodeURIComponent(top)}/` };
  const leaf = job.branches?.[child];
  if (!leaf) return null;
  return { job: leaf, parent: job, fullName: `${top}/${child}`, urlPath: `job/${encodeURIComponent(top)}/job/${encodeURIComponent(child)}/` };
}

/** Every buildable job (pipelines, and multibranch children), with its full name. */
export function allTargets(j: JenkinsState): Target[] {
  const out: Target[] = [];
  for (const name of Object.keys(j.jobs).sort()) {
    const job = j.jobs[name];
    if (job.type === 'multibranch') for (const b of Object.keys(job.branches ?? {}).sort()) out.push(findTarget(j, `${name}/${b}`)!);
    else out.push(findTarget(j, name)!);
  }
  return out;
}

export interface ScheduleOptions {
  cause: string;
  params?: Record<string, string>;
  /** Quiet period in seconds (5 for webhooks and the REST API, 0 for the CLI). */
  quiet?: number;
}

/** Put a build in the queue; it starts at once (or after its quiet period) unless it waits for an agent. */
export function schedule(host: SimState, t: Target, o: ScheduleOptions): { item: QueueItem; build: JenkinsBuild } {
  const j = host.jenkins!;
  const now = host.clock;
  const def = t.job.definition;
  let sha: string | undefined;
  let branch: string | undefined;
  if (def?.kind === 'scm') {
    const remote = host.git?.remotes[def.repo];
    branch = t.job.source?.pr ? t.job.source.pr.head : t.job.source?.branch ?? def.branch.replace(/^\*\//, '').replace(/^refs\/heads\//, '');
    if (t.job.source?.pr) sha = pullsOf(forgeRepo(host, def.repo)).find((p) => p.number === t.job.source!.pr!.number)?.headSha;
    else sha = remote?.heads[branch];
  }
  const item: QueueItem = { id: j.nextQueueId++, job: t.fullName, queuedAt: now, cause: o.cause, params: o.params ?? {}, sha, branch, notBefore: now + (o.quiet ?? 0) * 1000 };
  j.queue.push(item);
  if (j.queue.length > 200) j.queue.splice(0, j.queue.length - 200);
  const n = t.job.nextBuild++;
  item.build = n;
  const build = runBuild(host, j, t, item, n);
  t.job.builds.push(build);
  report(host, t, build);
  return { item, build };
}

/** A multibranch build tells GitHub how the commit fared (`continuous-integration/jenkins/branch`). */
function report(host: SimState, t: Target, b: JenkinsBuild): void {
  if (!t.parent || !b.sha || !t.parent.repo || !isHosted(t.parent.repo) || kindOf(t.parent.repo) !== 'github') return;
  const repo = forgeRepo(host, t.parent.repo);
  const context = t.job.source?.pr ? 'continuous-integration/jenkins/pr-head' : 'continuous-integration/jenkins/branch';
  const url = `${host.jenkins!.url}${t.urlPath}${b.number}/display/redirect`;
  repo.statuses ??= [];
  if (!repo.statuses.some((s) => s.sha === b.sha && s.context === context && s.targetUrl === url && s.state === 'pending')) repo.statuses.push({ sha: b.sha, context, state: 'pending', description: 'This commit is being built', targetUrl: url, at: b.startedAt });
  if (b.result) {
    const state = b.result === 'SUCCESS' ? 'success' : b.result === 'ABORTED' ? 'error' : 'failure';
    const description = b.result === 'SUCCESS' ? 'This commit looks good' : b.result === 'UNSTABLE' ? 'This commit has test failures' : b.result === 'ABORTED' ? 'This commit build was aborted' : 'This commit cannot be built';
    repo.statuses.push({ sha: b.sha, context, state, description, targetUrl: url, at: b.startedAt + b.durationMs });
  }
  if (repo.statuses.length > 500) repo.statuses.splice(0, repo.statuses.length - 500);
}

/** When is this build done (or still running) as the clock shows it? */
export function isBuilding(b: JenkinsBuild, now: number): boolean {
  return b.result === null || now < b.startedAt + b.durationMs;
}

/** The result as seen now (null while it runs). */
export function resultAt(b: JenkinsBuild, now: number): JenkinsBuild['result'] {
  return isBuilding(b, now) ? null : b.result;
}

function nodesSignature(j: JenkinsState): string {
  return j.nodes.map((n) => `${n.name}:${n.online}:${n.executors}:${n.labels.join(',')}`).join('|') + `|${Object.keys(j.credentials).length}`;
}

const lastSig = new WeakMap<JenkinsState, string>();

/**
 * Move Jenkins forward: builds that waited for an agent run once one is there, multibranch jobs notice
 * new branches, pushes and pull requests (GitHub's webhook).
 */
export function settleJenkins(host: SimState): void {
  const j = host.jenkins;
  if (!j || host.context) return;
  const sig = nodesSignature(j);
  if (lastSig.get(j) !== sig) {
    lastSig.set(j, sig);
    for (const t of allTargets(j)) {
      for (const [i, b] of t.job.builds.entries()) {
        if (b.result !== null || !b.waiting) continue;
        const item: QueueItem = { id: 0, job: t.fullName, queuedAt: b.queuedAt, cause: b.cause, params: b.params, sha: b.sha, branch: b.branch, notBefore: Math.max(b.startedAt, host.clock) };
        const again = runBuild(host, j, t, item, b.number);
        if (again.result === null) continue;
        again.startedAt = b.startedAt;
        again.durationMs += Math.max(0, host.clock - b.startedAt);
        t.job.builds[i] = again;
        report(host, t, again);
      }
    }
  }
  for (const job of Object.values(j.jobs)) if (job.type === 'multibranch' && job.indexedAt !== undefined) scan(host, job, 'event');
}

/**
 * Branch indexing: one child job per branch (and pull request) whose tree has the Jenkinsfile; a build for
 * each new head. `cause` = "Branch indexing" for a scan, or the webhook event's text.
 */
export function scan(host: SimState, job: JenkinsJob, mode: 'index' | 'event'): string[] {
  const remote = job.repo ? host.git?.remotes[job.repo] : undefined;
  const lines: string[] = [];
  if (!remote || !job.repo) {
    lines.push(`ERROR: [${new Date(host.clock).toUTCString()}] Could not fetch branches from source`, 'hudson.plugins.git.GitException: repository not found');
    job.indexLog = lines;
    return lines;
  }
  const path = job.scriptPath ?? 'Jenkinsfile';
  const now = host.clock;
  if (mode === 'index') lines.push(`Started [${new Date(now).toUTCString()}]`, `Examining ${job.repo.replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, '')}`, '', 'Checking branches...');
  const pulls = isHosted(job.repo) && kindOf(job.repo) === 'github' ? pullsOf(forgeRepo(host, job.repo)).filter((p) => p.state === 'open') : [];
  const prHeads = new Set(pulls.map((p) => p.head));
  const seen = new Set<string>();
  job.branches ??= {};
  const has = (sha: string) => {
    const tree = remote.objects.commits[sha];
    if (!tree) return false;
    return !!flatHas(remote, sha, path);
  };
  const want: { name: string; sha: string; source: JenkinsJob['source'] }[] = [];
  for (const [b, sha] of Object.entries(remote.heads).sort()) {
    // Default strategy: branches that are also filed as pull requests are built as pull requests.
    if (prHeads.has(b)) continue;
    if (mode === 'index') lines.push('', `  Checking branch ${b}`);
    if (!has(sha)) {
      if (mode === 'index') lines.push(`      ‘${path}’ not found`, '    Does not meet criteria');
      continue;
    }
    if (mode === 'index') lines.push(`      ‘${path}’ found`, '    Met criteria');
    want.push({ name: b, sha, source: { branch: b } });
  }
  if (mode === 'index') lines.push('', 'Checking pull-requests...');
  for (const p of pulls) {
    if (mode === 'index') lines.push('', `  Checking pull request #${p.number}`);
    if (!has(p.headSha)) {
      if (mode === 'index') lines.push(`      ‘${path}’ not found`, '    Does not meet criteria');
      continue;
    }
    if (mode === 'index') lines.push(`      ‘${path}’ found`, '    Met criteria');
    want.push({ name: `PR-${p.number}`, sha: p.headSha, source: { branch: p.head, pr: { number: p.number, head: p.head, base: p.base, title: p.title } } });
  }
  for (const w of want) {
    seen.add(w.name);
    let child = job.branches[w.name];
    const isNew = !child;
    if (!child) {
      child = { name: w.name, type: 'pipeline', definition: { kind: 'scm', repo: job.repo, branch: w.source!.branch, scriptPath: path }, params: [], builds: [], nextBuild: 1, source: w.source };
      job.branches[w.name] = child;
    }
    child.source = w.source;
    const last = child.builds[child.builds.length - 1];
    if (last?.sha === w.sha) continue;
    const t = findTarget(host.jenkins!, `${job.name}/${w.name}`)!;
    const cause = mode === 'index' ? 'Branch indexing' : w.source?.pr ? `Pull request #${w.source.pr.number} ${isNew ? 'opened' : 'updated'} event` : `Push event to branch ${w.name}`;
    if (mode === 'index') lines.push(`Scheduled build for branch: ${w.name}`);
    schedule(host, t, { cause, quiet: mode === 'index' ? 0 : 5 });
  }
  for (const name of Object.keys(job.branches)) {
    if (seen.has(name)) continue;
    delete job.branches[name];
    if (mode === 'index') lines.push(`Will remove ${name}`);
  }
  if (mode === 'index') {
    const nb = want.filter((w) => !w.source?.pr).length;
    lines.push('', `  ${nb} branch${nb === 1 ? ' was' : 'es were'} processed`, `  ${pulls.length} pull request${pulls.length === 1 ? ' was' : 's were'} processed`, '', `Finished examining ${job.repo.replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, '')}`, '', 'Finished: SUCCESS');
    job.indexLog = lines;
    job.indexedAt = now;
  }
  return lines;
}

function flatHas(remote: NonNullable<SimState['git']>['remotes'][string], sha: string, path: string): boolean {
  const parts = path.split('/');
  let tree = remote.objects.trees[remote.objects.commits[sha].tree];
  for (const [i, p] of parts.entries()) {
    const e = tree?.find((x) => x.name === p);
    if (!e) return false;
    if (i === parts.length - 1) return e.mode !== '040000';
    tree = remote.objects.trees[e.sha];
  }
  return false;
}

/** A push reached a hosted repository: pipeline jobs that listen for it (webhook or `pollSCM`) build. */
export function jenkinsOnPush(host: SimState, url: string, update: { branch?: string; after: string }, pusher: string): void {
  const j = host.jenkins;
  if (!j || !update.branch || /^0+$/.test(update.after)) return;
  for (const name of Object.keys(j.jobs).sort()) {
    const job = j.jobs[name];
    if (job.type !== 'pipeline' || job.disabled || job.definition?.kind !== 'scm' || job.definition.repo !== url) continue;
    const spec = job.definition.branch.replace(/^\*\//, '').replace(/^refs\/heads\//, '');
    if (!branchMatches(spec, update.branch)) continue;
    const hook = job.pushTrigger || job.declaredTriggers?.includes('githubPush');
    const poll = job.declaredTriggers?.includes('pollSCM');
    if (!hook && !poll) continue;
    schedule(host, findTarget(j, name)!, hook ? { cause: `Started by GitHub push by ${pusher}`, quiet: 5 } : { cause: 'Started by an SCM change', quiet: 60 });
  }
}
