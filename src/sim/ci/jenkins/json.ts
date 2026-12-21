/** Jenkins' REST API JSON (`/api/json`, `/job/x/api/json`, `/job/x/N/api/json`, `/computer/api/json`, `/queue/api/json`, `wfapi`). */
import { isBuilding, resultAt } from './jobs';
import { BUILT_IN, displayName, nodeLabels } from './nodes';
import type { Target } from './run';
import type { JenkinsBuild, JenkinsJob, JenkinsState } from './types';

/* eslint-disable @typescript-eslint/no-explicit-any */
type J = any;

/** Ball colour: blue, red, yellow, aborted, notbuilt, disabled; `_anime` while a build runs. */
export function color(job: JenkinsJob, now: number): string {
  if (job.disabled) return 'disabled';
  if (job.type === 'multibranch') return 'notbuilt';
  const last = job.builds[job.builds.length - 1];
  if (!last) return 'notbuilt';
  const done = [...job.builds].reverse().find((b) => resultAt(b, now) !== null);
  const base = !done ? 'notbuilt' : { SUCCESS: 'blue', UNSTABLE: 'yellow', FAILURE: 'red', ABORTED: 'aborted', NOT_BUILT: 'notbuilt' }[done.result!];
  return isBuilding(last, now) ? `${base}_anime` : base;
}

const CLASS = { pipeline: 'org.jenkinsci.plugins.workflow.job.WorkflowJob', multibranch: 'org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject' };

export function rootJson(j: JenkinsState, now: number): J {
  return {
    _class: 'hudson.model.Hudson',
    assignedLabels: [{ name: 'built-in' }],
    mode: 'NORMAL',
    nodeDescription: 'the Jenkins controller\'s built-in node',
    nodeName: '',
    numExecutors: j.nodes.find((n) => n.name === 'built-in')?.executors ?? 0,
    description: null,
    jobs: Object.keys(j.jobs)
      .sort()
      .map((n) => ({ _class: CLASS[j.jobs[n].type], name: n, url: `${j.url}job/${encodeURIComponent(n)}/`, color: color(j.jobs[n], now) })),
    quietingDown: false,
    slaveAgentPort: 50000,
    useCrumbs: true,
    useSecurity: true,
    views: [{ _class: 'hudson.model.AllView', name: 'all', url: j.url }],
  };
}

function buildRef(j: JenkinsState, t: Target, b: JenkinsBuild | undefined): J {
  return b ? { _class: 'org.jenkinsci.plugins.workflow.job.WorkflowRun', number: b.number, url: `${j.url}${t.urlPath}${b.number}/` } : null;
}

export function jobJson(j: JenkinsState, t: Target, now: number): J {
  const job = t.job;
  const url = `${j.url}${t.urlPath}`;
  if (job.type === 'multibranch') {
    const kids = Object.keys(job.branches ?? {}).sort();
    return {
      _class: CLASS.multibranch,
      description: job.description ?? null,
      displayName: job.name,
      fullName: job.name,
      name: job.name,
      url,
      color: 'notbuilt',
      jobs: kids.map((k) => ({ _class: CLASS.pipeline, name: k, url: `${url}job/${encodeURIComponent(k)}/`, color: color(job.branches![k], now) })),
      sources: [{ repository: job.repo }],
    };
  }
  const done = job.builds.filter((b) => resultAt(b, now) !== null);
  const last = (f: (b: JenkinsBuild) => boolean) => [...done].reverse().find(f);
  return {
    _class: CLASS.pipeline,
    actions: job.params.length ? [{ _class: 'hudson.model.ParametersDefinitionProperty', parameterDefinitions: job.params.map((p) => paramDef(p)) }] : [{}],
    description: job.description ?? null,
    displayName: job.name,
    fullDisplayName: t.fullName.replace(/\//g, ' » '),
    fullName: t.fullName,
    name: job.name,
    url,
    buildable: !job.disabled,
    builds: [...job.builds].reverse().slice(0, 100).map((b) => buildRef(j, t, b)),
    color: color(job, now),
    firstBuild: buildRef(j, t, job.builds[0]),
    healthReport: health(done),
    inQueue: false,
    keepDependencies: false,
    lastBuild: buildRef(j, t, job.builds[job.builds.length - 1]),
    lastCompletedBuild: buildRef(j, t, done[done.length - 1]),
    lastFailedBuild: buildRef(j, t, last((b) => b.result === 'FAILURE')),
    lastStableBuild: buildRef(j, t, last((b) => b.result === 'SUCCESS')),
    lastSuccessfulBuild: buildRef(j, t, last((b) => b.result === 'SUCCESS' || b.result === 'UNSTABLE')),
    lastUnstableBuild: buildRef(j, t, last((b) => b.result === 'UNSTABLE')),
    lastUnsuccessfulBuild: buildRef(j, t, last((b) => b.result !== 'SUCCESS')),
    nextBuildNumber: job.nextBuild,
    property: job.params.length ? [{ _class: 'hudson.model.ParametersDefinitionProperty', parameterDefinitions: job.params.map((p) => paramDef(p)) }] : [],
    concurrentBuild: true,
    disabled: !!job.disabled,
    resumeBlocked: false,
  };
}

function paramDef(p: JenkinsJob['params'][number]): J {
  const cls = { string: 'hudson.model.StringParameterDefinition', boolean: 'hudson.model.BooleanParameterDefinition', choice: 'hudson.model.ChoiceParameterDefinition', text: 'hudson.model.TextParameterDefinition', password: 'hudson.model.PasswordParameterDefinition' }[p.type];
  const value = p.type === 'boolean' ? p.default === 'true' : p.type === 'password' ? '' : p.default;
  return { _class: cls, defaultParameterValue: { _class: cls.replace('Definition', 'Value'), name: p.name, value }, description: p.description ?? '', name: p.name, type: cls.split('.').pop()!.replace('Definition', 'Definition'), ...(p.choices ? { choices: p.choices } : {}) };
}

function health(done: JenkinsBuild[]): J[] {
  const recent = done.slice(-5);
  if (!recent.length) return [];
  const failed = recent.filter((b) => b.result !== 'SUCCESS').length;
  const score = Math.round(((recent.length - failed) / recent.length) * 100);
  return [{ description: `Build stability: ${failed ? `${failed} out of the last ${recent.length} builds failed.` : 'No recent builds failed.'}`, iconClassName: score >= 80 ? 'icon-health-80plus' : score >= 60 ? 'icon-health-60to79' : score >= 40 ? 'icon-health-40to59' : score >= 20 ? 'icon-health-20to39' : 'icon-health-00to19', iconUrl: 'health-80plus.png', score }];
}

export function buildJson(j: JenkinsState, t: Target, b: JenkinsBuild, now: number): J {
  const building = isBuilding(b, now);
  const params = Object.entries(b.params);
  return {
    _class: 'org.jenkinsci.plugins.workflow.job.WorkflowRun',
    actions: [
      ...(params.length ? [{ _class: 'hudson.model.ParametersAction', parameters: params.map(([name, value]) => ({ _class: 'hudson.model.StringParameterValue', name, value: t.job.params.find((p) => p.name === name)?.type === 'password' ? null : value })) }] : []),
      { _class: 'hudson.model.CauseAction', causes: [{ _class: causeClass(b.cause), shortDescription: b.cause }] },
      ...(b.sha ? [{ _class: 'hudson.plugins.git.util.BuildData', lastBuiltRevision: { SHA1: b.sha, branch: [{ SHA1: b.sha, name: t.job.source ? t.job.source.branch : `refs/remotes/origin/${b.branch ?? 'main'}` }] }, remoteUrls: [t.job.definition?.kind === 'scm' ? t.job.definition.repo : ''] }] : []),
    ],
    artifacts: building ? [] : Object.keys(b.artifacts).sort().map((p) => ({ displayPath: p.split('/').pop(), fileName: p.split('/').pop(), relativePath: p })),
    building,
    description: null,
    displayName: `#${b.number}`,
    duration: building ? 0 : b.durationMs,
    estimatedDuration: b.durationMs || 10_000,
    fullDisplayName: `${t.fullName.replace(/\//g, ' » ')} #${b.number}`,
    id: String(b.number),
    keepLog: false,
    number: b.number,
    queueId: b.number + 100,
    result: building ? null : b.result,
    timestamp: b.startedAt,
    url: `${j.url}${t.urlPath}${b.number}/`,
    builtOn: building ? '' : undefined,
    inProgress: building,
  };
}

function causeClass(cause: string): string {
  if (/^Started by user/.test(cause)) return 'hudson.model.Cause$UserIdCause';
  if (/^Started from command line/.test(cause)) return 'hudson.cli.BuildCommand$CLICause';
  if (/GitHub push/.test(cause)) return 'com.cloudbees.jenkins.GitHubPushCause';
  if (/SCM change/.test(cause)) return 'hudson.triggers.SCMTrigger$SCMTriggerCause';
  if (/^Branch indexing/.test(cause)) return 'jenkins.branch.BranchIndexingCause';
  return 'jenkins.branch.BranchEventCause';
}

/** The stage view API (`wfapi/describe`). */
export function wfapiDescribe(t: Target, b: JenkinsBuild, now: number): J {
  const building = isBuilding(b, now);
  const status = building ? (b.waiting ? 'PAUSED_PENDING_INPUT' : 'IN_PROGRESS') : b.result === 'FAILURE' ? 'FAILED' : b.result;
  return {
    _links: { self: { href: `/${t.urlPath}${b.number}/wfapi/describe` } },
    id: String(b.number),
    name: `#${b.number}`,
    status,
    startTimeMillis: b.startedAt,
    endTimeMillis: building ? 0 : b.startedAt + b.durationMs,
    durationMillis: building ? Math.max(0, now - b.startedAt) : b.durationMs,
    queueDurationMillis: Math.max(0, b.startedAt - b.queuedAt),
    pauseDurationMillis: 0,
    stages: b.stages
      .filter((s) => !s.parent)
      .map((s, i) => ({
        _links: { self: { href: `/${t.urlPath}${b.number}/execution/node/${i + 6}/wfapi/describe` } },
        id: String(i + 6),
        name: s.name,
        execNode: '',
        status: building && now < s.startedAt + s.durationMs ? 'IN_PROGRESS' : s.status,
        startTimeMillis: s.startedAt,
        durationMillis: s.durationMs,
        pauseDurationMillis: 0,
      })),
  };
}

export function computersJson(j: JenkinsState): J {
  const busy = 0;
  return {
    _class: 'hudson.model.ComputerSet',
    busyExecutors: busy,
    computer: [...j.nodes].sort((a, b) => Number(b.name === BUILT_IN) - Number(a.name === BUILT_IN)).map((n) => computerJson(n)),
    displayName: 'Nodes',
    totalExecutors: j.nodes.filter((n) => n.online).reduce((a, n) => a + n.executors, 0),
  };
}

export function computerJson(n: JenkinsState['nodes'][number]): J {
  return {
    _class: n.name === 'built-in' ? 'hudson.model.Hudson$MasterComputer' : 'hudson.slaves.SlaveComputer',
    assignedLabels: nodeLabels(n).map((name) => ({ name })),
    description: n.name === 'built-in' ? "the Jenkins controller's built-in node" : '',
    displayName: displayName(n) === 'Jenkins' ? 'Built-In Node' : n.name,
    idle: true,
    jnlpAgent: false,
    numExecutors: n.executors,
    offline: !n.online,
    offlineCause: n.online ? null : { _class: 'hudson.slaves.OfflineCause$UserCause', description: n.offlineReason ?? 'Disconnected' },
    offlineCauseReason: n.online ? '' : n.offlineReason ?? 'Disconnected',
    temporarilyOffline: !n.online,
  };
}

export function queueJson(j: JenkinsState, now: number): J {
  const items: J[] = [];
  for (const job of Object.values(j.jobs)) {
    const leaves = job.type === 'multibranch' ? Object.values(job.branches ?? {}).map((b) => ({ b, name: `${job.name}/${b.name}`, url: `job/${job.name}/job/${b.name}/` })) : [{ b: job, name: job.name, url: `job/${job.name}/` }];
    for (const l of leaves) {
      for (const b of l.b.builds) {
        if (!b.waiting || b.result !== null) continue;
        items.push({ _class: 'hudson.model.Queue$BuildableItem', blocked: false, buildable: true, id: b.number + 100, inQueueSince: b.queuedAt, params: '', stuck: now - b.queuedAt > 600_000, task: { _class: 'org.jenkinsci.plugins.workflow.support.steps.ExecutorStepExecution$PlaceholderTask', name: `part of ${l.name} #${b.number}`, url: `${j.url}${l.url}` }, why: b.waiting });
      }
    }
  }
  return { _class: 'hudson.model.Queue', discoverableItems: [], items };
}
