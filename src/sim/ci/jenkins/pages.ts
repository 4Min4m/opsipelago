/**
 * Page models of the Jenkins web UI (plain data the 🌐 Browser draws): the dashboard, a job (stage view and build
 * history, or a multibranch project's branches and pull requests), a build, its console, the build-with-parameters
 * form, configure, new item, nodes and credentials. Built from the same state the CLI and the REST API read.
 */
import { isBuilding } from './jobs';
import { color } from './json';
import { BUILT_IN, nodeLabels } from './nodes';
import type { Target } from './run';
import type { JenkinsBuild, JenkinsCredential, JenkinsJob, JenkinsNode, JenkinsState } from './types';
import { CRED_TYPE_NAME } from './xml';

export interface Crumb {
  label: string;
  href: string;
}

/** A build as the lists show it. */
export interface BuildRow {
  number: number;
  result: string | null;
  building: boolean;
  waiting?: string;
  startedAt: number;
  durationMs: number;
  cause: string;
  href: string;
}

const RESULT_OF = (b: JenkinsBuild, now: number) => (isBuilding(b, now) ? null : b.result);

export function buildRow(t: Target, b: JenkinsBuild, now: number): BuildRow {
  const building = isBuilding(b, now);
  return {
    number: b.number,
    result: RESULT_OF(b, now),
    building,
    waiting: b.waiting,
    startedAt: b.startedAt,
    durationMs: building ? Math.max(0, now - b.startedAt) : b.durationMs,
    cause: b.cause,
    href: `/${t.urlPath}${b.number}/`,
  };
}

/** Last success / failure / duration of a job, for the dashboard and the branch tables. */
function summary(t: Target, now: number) {
  const done = t.job.builds.filter((b) => !isBuilding(b, now));
  const last = (pred: (b: JenkinsBuild) => boolean) => {
    const b = [...done].reverse().find(pred);
    return b ? { number: b.number, at: b.startedAt + b.durationMs, href: `/${t.urlPath}${b.number}/` } : null;
  };
  const lastDone = done[done.length - 1];
  return {
    color: color(t.job, now),
    lastSuccess: last((b) => b.result === 'SUCCESS'),
    lastFailure: last((b) => b.result === 'FAILURE' || b.result === 'UNSTABLE'),
    lastDurationMs: lastDone ? lastDone.durationMs : null,
    building: t.job.builds.some((b) => isBuilding(b, now)),
  };
}

const childTarget = (parent: JenkinsJob, name: string): Target => ({
  job: parent.branches![name],
  fullName: `${parent.name}/${name}`,
  urlPath: `job/${encodeURIComponent(parent.name)}/job/${encodeURIComponent(name)}/`,
  parent,
});

/** Side panels of the dashboard and the job pages: what waits in the queue, what each executor runs. */
export function sidePanels(j: JenkinsState, now: number) {
  const queue: { job: string; number: number; why: string; since: number; href: string }[] = [];
  const busy: Record<string, { job: string; number: number; href: string }[]> = {};
  const visit = (t: Target) => {
    for (const b of t.job.builds) {
      if (b.result === null && b.waiting) queue.push({ job: t.fullName, number: b.number, why: b.waiting, since: b.queuedAt, href: `/${t.urlPath}` });
      else if (isBuilding(b, now) && b.node && now >= b.startedAt) (busy[b.node] ??= []).push({ job: t.fullName, number: b.number, href: `/${t.urlPath}${b.number}/console` });
    }
  };
  for (const job of Object.values(j.jobs)) {
    if (job.type === 'multibranch') for (const k of Object.keys(job.branches ?? {})) visit(childTarget(job, k));
    else visit({ job, fullName: job.name, urlPath: `job/${encodeURIComponent(job.name)}/` });
  }
  const executors = [...j.nodes].sort((a, b) => Number(b.name === BUILT_IN) - Number(a.name === BUILT_IN)).map((n) => {
    const name = n.name === BUILT_IN ? 'Built-In Node' : n.name;
    const running = busy[n.name] ?? [];
    return { name, href: `/computer/${encodeURIComponent(n.name === BUILT_IN ? '(built-in)' : n.name)}/`, online: n.online, offlineReason: n.offlineReason, executors: n.executors, running };
  });
  return { queue, executors };
}

export function dashboardPage(j: JenkinsState, now: number) {
  const jobs = Object.keys(j.jobs)
    .sort()
    .map((name) => {
      const job = j.jobs[name];
      const t: Target = { job, fullName: name, urlPath: `job/${encodeURIComponent(name)}/` };
      if (job.type === 'multibranch') {
        const kids = Object.keys(job.branches ?? {}).map((k) => childTarget(job, k));
        const worst = kids.map((k) => color(k.job, now).replace('_anime', '')).sort((a, b) => RANK.indexOf(a) - RANK.indexOf(b))[0] ?? 'notbuilt';
        return { name, type: job.type, description: job.description ?? '', href: `/${t.urlPath}`, color: job.disabled ? 'disabled' : worst, branches: kids.length, lastSuccess: null, lastFailure: null, lastDurationMs: null, building: kids.some((k) => summary(k, now).building) };
      }
      return { name, type: job.type, description: job.description ?? '', href: `/${t.urlPath}`, ...summary(t, now) };
    });
  return { page: 'dashboard', title: 'Dashboard [Jenkins]', crumbs: [] as Crumb[], jobs, ...sidePanels(j, now), live: jobs.some((x) => x.building) };
}

/** Worst first: what a folder shows for its branches. */
const RANK = ['red', 'yellow', 'aborted', 'blue', 'notbuilt', 'disabled'];

export function jobCrumbs(t: Target): Crumb[] {
  const c: Crumb[] = [];
  if (t.parent) c.push({ label: t.parent.name, href: `/job/${encodeURIComponent(t.parent.name)}/` });
  c.push({ label: t.job.name, href: `/${t.urlPath}` });
  return c;
}

/** The stage view: the last builds' stages as a grid (top-level stages, in the order they first appeared). */
function stageView(t: Target, now: number) {
  const builds = [...t.job.builds].reverse().slice(0, 10);
  const names: string[] = [];
  for (const b of [...builds].reverse()) for (const s of b.stages) if (!s.parent && !names.includes(s.name)) names.push(s.name);
  const rows = builds.map((b) => {
    const building = isBuilding(b, now);
    return {
      number: b.number,
      startedAt: b.startedAt,
      result: RESULT_OF(b, now),
      building,
      waiting: b.waiting,
      href: `/${t.urlPath}${b.number}/`,
      cells: names.map((n) => {
        const s = b.stages.find((x) => x.name === n && !x.parent);
        if (!s) return null;
        const running = building && now < s.startedAt + s.durationMs;
        if (building && now < s.startedAt) return null;
        return { status: running ? 'IN_PROGRESS' : s.status, durationMs: running ? Math.max(0, now - s.startedAt) : s.durationMs, href: `/${t.urlPath}${b.number}/console#stage-${encodeURIComponent(n)}` };
      }),
    };
  });
  return { stages: names, rows };
}

export function jobPage(j: JenkinsState, t: Target, now: number) {
  const job = t.job;
  if (job.type === 'multibranch') {
    const kids = Object.keys(job.branches ?? {})
      .sort()
      .map((k) => {
        const c = childTarget(job, k);
        const pr = c.job.source?.pr;
        return { name: k, title: pr ? pr.title : undefined, href: `/${c.urlPath}`, pr: !!pr, ...summary(c, now) };
      });
    return {
      page: 'multibranch',
      title: `${job.name} [Jenkins]`,
      crumbs: jobCrumbs(t),
      job: { name: job.name, description: job.description ?? '', disabled: !!job.disabled, repo: job.repo, scriptPath: job.scriptPath, indexedAt: job.indexedAt ?? null },
      branches: kids.filter((k) => !k.pr),
      pulls: kids.filter((k) => k.pr),
      live: kids.some((k) => k.building),
      ...sidePanels(j, now),
    };
  }
  const builds = [...job.builds].reverse().map((b) => buildRow(t, b, now));
  const def = job.definition;
  return {
    page: 'job',
    title: `${t.fullName} [Jenkins]`,
    crumbs: jobCrumbs(t),
    job: {
      name: job.name,
      fullName: t.fullName,
      description: job.description ?? '',
      disabled: !!job.disabled,
      branchOf: t.parent ? t.parent.name : null,
      source: job.source ? { branch: job.source.branch, pr: job.source.pr ?? null } : null,
      params: job.params,
      definition: def ? (def.kind === 'script' ? { kind: 'script' as const } : { kind: 'scm' as const, repo: def.repo, branch: def.branch, scriptPath: def.scriptPath }) : null,
      pushTrigger: !!job.pushTrigger,
      ...summary(t, now),
    },
    builds,
    stageView: stageView(t, now),
    live: builds.some((b) => b.building && !b.waiting),
    ...sidePanels(j, now),
  };
}

export function buildPage(t: Target, b: JenkinsBuild, now: number) {
  const building = isBuilding(b, now);
  const idx = t.job.builds.indexOf(b);
  const prev = t.job.builds[idx - 1];
  const next = t.job.builds[idx + 1];
  return {
    page: 'build',
    title: `${t.fullName} #${b.number} [Jenkins]`,
    crumbs: [...jobCrumbs(t), { label: `#${b.number}`, href: `/${t.urlPath}${b.number}/` }],
    job: { fullName: t.fullName, href: `/${t.urlPath}` },
    build: {
      ...buildRow(t, b, now),
      params: b.params,
      paramDefs: t.job.params.map((p) => ({ name: p.name, type: p.type })),
      sha: b.sha ?? null,
      branch: b.branch ?? null,
      node: b.node ?? null,
      artifacts: building ? [] : Object.keys(b.artifacts).sort(),
      stages: b.stages
        .filter((s) => !building || now >= s.startedAt)
        .map((s) => ({ name: s.name, parent: s.parent ?? null, status: building && now < s.startedAt + s.durationMs ? 'IN_PROGRESS' : s.status, durationMs: s.durationMs })),
    },
    prev: prev ? `/${t.urlPath}${prev.number}/` : null,
    next: next ? `/${t.urlPath}${next.number}/` : null,
    live: building && !b.waiting,
  };
}

export function consolePage(t: Target, b: JenkinsBuild, lines: string[], now: number) {
  const building = isBuilding(b, now);
  return {
    page: 'console',
    title: `${t.fullName} #${b.number} Console [Jenkins]`,
    crumbs: [...jobCrumbs(t), { label: `#${b.number}`, href: `/${t.urlPath}${b.number}/` }, { label: 'Console Output', href: `/${t.urlPath}${b.number}/console` }],
    job: { fullName: t.fullName, href: `/${t.urlPath}` },
    build: buildRow(t, b, now),
    // Stage starts, so a stage cell can jump to its part of the log.
    stageLines: b.stages.filter((s) => !s.parent).map((s) => ({ name: s.name, line: Math.max(0, s.logFrom - 1) })),
    lines,
    rawHref: `/${t.urlPath}${b.number}/consoleText`,
    live: building && !b.waiting,
  };
}

export function paramsPage(t: Target) {
  return {
    page: 'build-params',
    title: `${t.fullName} [Jenkins]`,
    crumbs: [...jobCrumbs(t), { label: 'Build with Parameters', href: `/${t.urlPath}build?delay=0sec` }],
    job: { fullName: t.fullName, href: `/${t.urlPath}` },
    params: t.job.params,
  };
}

export function configurePage(j: JenkinsState, t: Target) {
  const job = t.job;
  const def = job.definition;
  return {
    page: 'configure',
    title: `${t.fullName} Config [Jenkins]`,
    crumbs: [...jobCrumbs(t), { label: 'Configuration', href: `/${t.urlPath}configure` }],
    job: {
      fullName: t.fullName,
      href: `/${t.urlPath}`,
      type: job.type,
      description: job.description ?? '',
      disabled: !!job.disabled,
      pushTrigger: !!job.pushTrigger,
      definition: def ? (def.kind === 'script' ? { kind: 'script', script: def.script } : { kind: 'scm', repo: def.repo, branch: def.branch, scriptPath: def.scriptPath, credentialsId: def.credentialsId ?? '' }) : { kind: 'script', script: '' },
      repo: job.repo ?? '',
      scriptPath: job.scriptPath ?? 'Jenkinsfile',
    },
    credentialIds: Object.keys(j.credentials).sort(),
  };
}

export function nodesPage(j: JenkinsState, now: number) {
  const { executors } = sidePanels(j, now);
  return {
    page: 'computers',
    title: 'Nodes [Jenkins]',
    crumbs: [{ label: 'Manage Jenkins', href: '/manage/' }, { label: 'Nodes', href: '/computer/' }],
    nodes: [...j.nodes].sort((a, b) => Number(b.name === BUILT_IN) - Number(a.name === BUILT_IN)).map((n) => {
      const info = nodeInfo(n);
      return { ...info, running: executors.find((e) => e.href === info.href)?.running ?? [] };
    }),
  };
}

function nodeInfo(n: JenkinsNode) {
  return {
    name: n.name === BUILT_IN ? 'Built-In Node' : n.name,
    id: n.name === BUILT_IN ? '(built-in)' : n.name,
    href: `/computer/${encodeURIComponent(n.name === BUILT_IN ? '(built-in)' : n.name)}/`,
    labels: n.labels,
    allLabels: nodeLabels(n),
    executors: n.executors,
    online: n.online,
    offlineReason: n.offlineReason ?? null,
    remoteFS: n.remoteFS,
    builtIn: n.name === BUILT_IN,
    tools: [n.node ? `Node.js ${n.node}` : '', n.docker ? 'Docker' : ''].filter(Boolean),
  };
}

export function nodePage(j: JenkinsState, n: JenkinsNode, now: number) {
  const info = nodeInfo(n);
  const recent: { job: string; number: number; result: string | null; at: number; href: string }[] = [];
  const visit = (t: Target) => {
    for (const b of t.job.builds) if (b.node === n.name) recent.push({ job: t.fullName, number: b.number, result: RESULT_OF(b, now), at: b.startedAt, href: `/${t.urlPath}${b.number}/` });
  };
  for (const job of Object.values(j.jobs)) {
    if (job.type === 'multibranch') for (const k of Object.keys(job.branches ?? {})) visit(childTarget(job, k));
    else visit({ job, fullName: job.name, urlPath: `job/${encodeURIComponent(job.name)}/` });
  }
  recent.sort((a, b) => b.at - a.at);
  return {
    page: 'computer',
    title: `${info.name} [Jenkins]`,
    crumbs: [{ label: 'Manage Jenkins', href: '/manage/' }, { label: 'Nodes', href: '/computer/' }, { label: info.name, href: info.href }],
    node: info,
    builds: recent.slice(0, 20),
  };
}

function credentialRow(c: JenkinsCredential) {
  const name = c.kind === 'usernamePassword' ? `${c.username}/****** (${c.description ?? ''})` : c.kind === 'sshKey' ? `${c.username} (${c.description ?? ''})` : c.kind === 'file' ? `${c.fileName} (${c.description ?? ''})` : c.description || c.id;
  return { id: c.id, kind: c.kind, kindName: CRED_TYPE_NAME[c.kind], name, description: c.description ?? '', username: 'username' in c ? c.username : null, fileName: c.kind === 'file' ? c.fileName : null };
}

const CRED_BASE = '/manage/credentials/store/system/domain/_/';

export function credentialsPage(j: JenkinsState) {
  return {
    page: 'credentials',
    title: 'Global credentials (unrestricted) [Jenkins]',
    crumbs: [{ label: 'Manage Jenkins', href: '/manage/' }, { label: 'Credentials', href: '/manage/credentials/' }, { label: 'System', href: '/manage/credentials/store/system/' }, { label: 'Global credentials (unrestricted)', href: CRED_BASE }],
    credentials: Object.values(j.credentials)
      .sort((a, b) => a.id.localeCompare(b.id))
      .map(credentialRow),
  };
}

export function credentialFormPage(j: JenkinsState, id?: string) {
  const c = id ? j.credentials[id] : undefined;
  return {
    page: 'credential-form',
    title: `${c ? 'Update' : 'New'} credentials [Jenkins]`,
    crumbs: [...credentialsPage(j).crumbs, c ? { label: c.id, href: `${CRED_BASE}credential/${encodeURIComponent(c.id)}/` } : { label: 'New credentials', href: `${CRED_BASE}newCredentials` }],
    credential: c ? credentialRow(c) : null,
  };
}

export function managePage(j: JenkinsState) {
  return {
    page: 'manage',
    title: 'Manage Jenkins [Jenkins]',
    crumbs: [{ label: 'Manage Jenkins', href: '/manage/' }],
    version: j.version,
    tools: Object.entries(j.tools).map(([name, major]) => ({ type: 'NodeJS', name, version: `${major}` })),
    users: Object.entries(j.users).map(([name, u]) => ({ name, fullName: u.fullName ?? name, admin: u.admin })),
    anonymousRead: j.anonymousRead,
  };
}

export function newItemPage() {
  return { page: 'new-item', title: 'New Item [Jenkins]', crumbs: [{ label: 'New Item', href: '/view/all/newJob' }] };
}
