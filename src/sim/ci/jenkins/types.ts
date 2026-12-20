/** A simulated Jenkins controller: plain data on `state.jenkins`, like every other simulator. */

export type BuildResult = 'SUCCESS' | 'UNSTABLE' | 'FAILURE' | 'ABORTED' | 'NOT_BUILT';
export type StageStatus = 'SUCCESS' | 'UNSTABLE' | 'FAILED' | 'ABORTED' | 'SKIPPED' | 'NOT_EXECUTED';

export interface JenkinsUser {
  password: string;
  fullName?: string;
  /** API tokens (name → value); a token needs no crumb. */
  tokens: Record<string, string>;
  admin: boolean;
}

/** Credentials in the system store (domain `_`). */
export type JenkinsCredential =
  | { kind: 'secretText'; id: string; description?: string; secret: string }
  | { kind: 'usernamePassword'; id: string; description?: string; username: string; password: string }
  | { kind: 'sshKey'; id: string; description?: string; username: string; privateKey: string }
  | { kind: 'file'; id: string; description?: string; fileName: string; content: string };

export interface JenkinsNode {
  name: string;
  labels: string[];
  executors: number;
  online: boolean;
  /** Why it is offline ("Disconnected by admin", …). */
  offlineReason?: string;
  remoteFS: string;
  /** The Node.js an agent has installed (major version), used by `npm`/`node` in its builds. */
  node?: string;
  /** Can it run `agent { docker { … } }`? */
  docker?: boolean;
  /** Does its kubectl reach the cluster? */
  kube?: boolean;
  /** Workspaces kept between builds (path → files, without .git): agents are long-lived machines. */
  workspaces: Record<string, Record<string, string>>;
}

export interface JenkinsParam {
  type: 'string' | 'boolean' | 'choice' | 'text' | 'password';
  name: string;
  default: string;
  choices?: string[];
  description?: string;
}

export interface JenkinsStage {
  name: string;
  status: StageStatus;
  startedAt: number;
  durationMs: number;
  /** Index range of this stage's lines in the build log. */
  logFrom: number;
  logTo: number;
  /** Set for stages inside `parallel`. */
  parent?: string;
}

export interface JenkinsBuild {
  number: number;
  /** "Started by user admin", "Started by GitHub push by alex-dev", … */
  cause: string;
  queuedAt: number;
  startedAt: number;
  durationMs: number;
  /** null while it waits for an agent (it then runs again from the start once one is free). */
  result: BuildResult | null;
  /** Why it waits ("There are no nodes with the label ‘docker’"). */
  waiting?: string;
  params: Record<string, string>;
  log: string[];
  stages: JenkinsStage[];
  node?: string;
  sha?: string;
  branch?: string;
  /** Archived artifacts (relative path → content). */
  artifacts: Record<string, string>;
}

export interface QueueItem {
  id: number;
  job: string;
  queuedAt: number;
  cause: string;
  params: Record<string, string>;
  /** Commit and branch to build (SCM jobs). */
  sha?: string;
  branch?: string;
  /** Earliest time the build may start (a quiet period after a push). */
  notBefore: number;
  /** Set once the item became a build. */
  build?: number;
  cancelled?: boolean;
  /** Why it waits ("There are no nodes with the label ‘docker’"). */
  why?: string;
}

export type JobDefinition =
  | { kind: 'script'; script: string; sandbox?: boolean }
  | { kind: 'scm'; repo: string; branch: string; scriptPath: string; credentialsId?: string };

export interface JenkinsJob {
  name: string;
  type: 'pipeline' | 'multibranch';
  description?: string;
  disabled?: boolean;
  /** Pipeline jobs. */
  definition?: JobDefinition;
  /** "GitHub hook trigger for GITScm polling". */
  pushTrigger?: boolean;
  /** Parameters as of the last build that read the Jenkinsfile (they appear after the first build). */
  params: JenkinsParam[];
  /** Triggers the last Jenkinsfile declared (`pollSCM`, `githubPush`). */
  declaredTriggers?: string[];
  builds: JenkinsBuild[];
  nextBuild: number;
  /** A multibranch child: the branch it builds, or the pull request (`PR-1`). */
  source?: { branch: string; pr?: { number: number; head: string; base: string; title: string } };
  /** Multibranch: the repository, the Jenkinsfile path and the branch jobs found by the last scan. */
  repo?: string;
  scriptPath?: string;
  branches?: Record<string, JenkinsJob>;
  /** Multibranch: when the last branch indexing ran, and its log. */
  indexedAt?: number;
  indexLog?: string[];
}

export interface JenkinsState {
  /** Base URL, e.g. http://jenkins.lab:8080/ (always ends with a slash, as Jenkins writes it). */
  url: string;
  version: string;
  users: Record<string, JenkinsUser>;
  /** Anonymous users may read (jobs, builds)? */
  anonymousRead: boolean;
  jobs: Record<string, JenkinsJob>;
  nodes: JenkinsNode[];
  credentials: Record<string, JenkinsCredential>;
  /** Global Tool Configuration: Node.js installations by name → major version. */
  tools: Record<string, string>;
  queue: QueueItem[];
  nextQueueId: number;
  /** Crumbs handed out per user (valid until the user signs out). */
  crumbs: Record<string, string>;
  /** Browser sessions of the web UI: session id → user. */
  sessions?: Record<string, string>;
}
