/** A Jenkins controller in a mission's starting state (`initialState.jenkins`). */
import type { SimState } from '../../state';
import { Vfs } from '../../vfs/vfs';
import { BUILT_IN } from './nodes';
import { CLI_JAR } from './http';
import { LAB_PASSWORD } from './web';
import { findTarget, scan, schedule } from './jobs';
import type { JenkinsCredential, JenkinsJob, JenkinsState } from './types';

export interface JenkinsSeed {
  /** Default http://jenkins.lab:8080/ */
  url?: string;
  /** Users (default: `admin` with password `lab-password` and one API token). */
  users?: Record<string, { password: string; token?: string; admin?: boolean; fullName?: string }>;
  anonymousRead?: boolean;
  /** Executors on the built-in node (default 2; 0 = builds only run on agents, as recommended). */
  builtInExecutors?: number;
  agents?: { name: string; labels?: string[]; executors?: number; online?: boolean; offlineReason?: string; node?: string; docker?: boolean; kube?: boolean; remoteFS?: string }[];
  credentials?: JenkinsCredential[];
  /** Global Tool Configuration, Node.js installations (name → major version). Default node-22, node-24. */
  tools?: Record<string, string>;
  jobs?: {
    name: string;
    type?: 'pipeline' | 'multibranch';
    description?: string;
    disabled?: boolean;
    /** Pipeline script in the job (else the Jenkinsfile from `repo`). */
    script?: string;
    repo?: string;
    /** Branch spec of a pipeline job (default `*\/main`). */
    branch?: string;
    scriptPath?: string;
    credentialsId?: string;
    pushTrigger?: boolean;
    /** Builds to run before the learner arrives (pipeline jobs), each `ageMinutes` apart. */
    builds?: number;
    /** Multibranch: run branch indexing (default true). */
    index?: boolean;
  }[];
  /** Exports JENKINS_URL, JENKINS_USER_ID, JENKINS_API_TOKEN and puts jenkins-cli.jar in the home directory (default true). */
  cli?: boolean;
  /** Minutes between the seeded builds (default 20). */
  ageMinutes?: number;
}

export const DEFAULT_JENKINS_URL = 'http://jenkins.lab:8080/';
export const LAB_TOKEN = '11a4e3c9d07b5f2e8c61a90d3b7e4f5c2d';

/** The controller, users, agents and jobs (before `setup`: setup commands may use them). */
export function seedJenkins(state: SimState, spec: JenkinsSeed): JenkinsState {
  const url = (spec.url ?? DEFAULT_JENKINS_URL).replace(/\/?$/, '/');
  const users: JenkinsState['users'] = {};
  for (const [name, u] of Object.entries(spec.users ?? { admin: { password: LAB_PASSWORD, token: LAB_TOKEN, admin: true } })) {
    users[name] = { password: u.password, fullName: u.fullName, admin: u.admin ?? false, tokens: u.token ? { cli: u.token } : {} };
  }
  const j: JenkinsState = {
    url,
    version: '2.479.2',
    users,
    anonymousRead: spec.anonymousRead ?? false,
    jobs: {},
    nodes: [
      ...(spec.agents ?? []).map((a) => ({ name: a.name, labels: a.labels ?? [], executors: a.executors ?? 1, online: a.online ?? true, offlineReason: a.offlineReason, remoteFS: a.remoteFS ?? '/home/jenkins/agent', node: a.node, docker: a.docker, kube: a.kube, workspaces: {} })),
      { name: BUILT_IN, labels: [], executors: spec.builtInExecutors ?? 2, online: true, remoteFS: '/var/lib/jenkins', workspaces: {} },
    ],
    credentials: Object.fromEntries((spec.credentials ?? []).map((c) => [c.id, structuredClone(c)])),
    tools: spec.tools ?? { 'node-22': '22', 'node-24': '24' },
    queue: [],
    nextQueueId: 1,
    crumbs: {},
  };
  state.jenkins = j;
  for (const s of spec.jobs ?? []) {
    const job: JenkinsJob = { name: s.name, type: s.type ?? 'pipeline', description: s.description, disabled: s.disabled, params: [], builds: [], nextBuild: 1 };
    if (job.type === 'multibranch') {
      if (!s.repo) throw new Error(`jenkins seed: multibranch job ${s.name} needs a repo`);
      job.repo = s.repo;
      job.scriptPath = s.scriptPath ?? 'Jenkinsfile';
      job.branches = {};
    } else if (s.script !== undefined) job.definition = { kind: 'script', script: s.script };
    else if (s.repo) job.definition = { kind: 'scm', repo: s.repo, branch: s.branch ?? '*/main', scriptPath: s.scriptPath ?? 'Jenkinsfile', credentialsId: s.credentialsId };
    else throw new Error(`jenkins seed: job ${s.name} needs a script or a repo`);
    job.pushTrigger = s.pushTrigger;
    j.jobs[s.name] = job;
  }
  const host = new URL(url).hostname;
  const root = new Vfs(state.fs, { name: 'root', groups: ['root'] });
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(host) && host !== 'localhost' && !root.readFile('/etc/hosts').includes(`\t${host}\n`)) root.writeFile('/etc/hosts', root.readFile('/etc/hosts') + `10.0.4.10\t${host}\n`);
  if (spec.cli !== false) {
    const admin = Object.entries(users).find(([, u]) => u.admin && Object.keys(u.tokens).length);
    const exp = (k: string, v: string) => {
      state.vars[k] = v;
      if (!state.exported.includes(k)) state.exported.push(k);
    };
    exp('JENKINS_URL', url);
    if (admin) {
      exp('JENKINS_USER_ID', admin[0]);
      exp('JENKINS_API_TOKEN', Object.values(admin[1].tokens)[0]);
    }
    const owner = new Vfs(state.fs, { name: state.user, groups: [state.user] });
    owner.writeFile(`${state.vars.HOME ?? homeOf(state)}/jenkins-cli.jar`, CLI_JAR);
  }
  return j;
}

function homeOf(state: SimState): string {
  return state.user === 'root' ? '/root' : `/home/${state.user}`;
}

/** After `setup`: the builds a team would already have, and branch indexing. */
export function seedJenkinsBuilds(state: SimState, spec: JenkinsSeed): void {
  const j = state.jenkins;
  if (!j) return;
  const now = state.clock;
  const gap = (spec.ageMinutes ?? 20) * 60_000;
  for (const s of spec.jobs ?? []) {
    const job = j.jobs[s.name];
    if (job.type === 'multibranch') {
      if (s.index === false) continue;
      state.clock = now - gap;
      scan(state, job, 'index');
      continue;
    }
    const n = s.builds ?? 0;
    for (let i = 0; i < n; i++) {
      state.clock = now - (n - i) * gap;
      schedule(state, findTarget(j, s.name)!, { cause: 'Started by user admin' });
    }
  }
  state.clock = now;
}
