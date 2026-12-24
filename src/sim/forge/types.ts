/**
 * The simulated code-hosting platforms (GitHub, GitLab) around the hosted Git remotes:
 * repository settings (secrets, variables, environments), CI runs, caches and artifacts,
 * plus a container registry. Plain JSON, so it lives inside SimState.
 */

export type ForgeKind = 'github' | 'gitlab';

export type JobStatus =
  /** Not started yet (waiting for earlier jobs). */
  | 'created'
  /** Waiting for someone to start it (GitLab `when: manual`). */
  | 'manual'
  /** No runner matches its labels / tags. */
  | 'stuck'
  | 'success'
  | 'failure'
  | 'skipped'
  | 'cancelled';

export interface CiStep {
  name: string;
  status: 'success' | 'failure' | 'skipped';
  startedAt: number;
  completedAt: number;
  log: string[];
}

export interface CiJob {
  id: number;
  name: string;
  /** Key in the config (before matrix expansion). */
  key: string;
  /** GitLab stage. */
  stage?: string;
  status: JobStatus;
  /** Manual GitLab job / allow_failure. */
  when?: string;
  allowFailure?: boolean;
  needs: string[];
  startedAt?: number;
  completedAt?: number;
  steps: CiStep[];
  outputs: Record<string, string>;
  environment?: string;
  /** Matrix values for this copy of the job. */
  matrix?: Record<string, unknown>;
  /** Runner labels / tags it asked for. */
  labels?: string[];
}

export interface CiRun {
  id: number;
  /** Per-workflow counter (GitHub #N) or pipeline iid (GitLab). */
  number: number;
  attempt: number;
  /** Workflow name (GitHub) or "pipeline" (GitLab). */
  workflow: string;
  file: string;
  event: string;
  branch: string;
  /** Set for tag pushes. */
  tag?: string;
  sha: string;
  /** Commit subject (or the workflow name for dispatches). */
  title: string;
  actor: string;
  createdAt: number;
  jobs: CiJob[];
  /** Invalid workflow / pipeline configuration: the run fails without jobs. */
  error?: string;
  /** workflow_dispatch inputs. */
  inputs?: Record<string, string>;
  /** Artifacts uploaded by jobs: name → files. */
  artifacts: Record<string, Record<string, string>>;
  /** pull_request runs: the pull request (the run tests its head commit). */
  pr?: { number: number; base: string; head: string };
}

export type ReviewState = 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'DISMISSED';

export interface PrReview {
  id: number;
  user: string;
  state: ReviewState;
  body: string;
  /** The head commit the review was given on (stale once the branch moves). */
  sha: string;
  at: number;
}

export interface PrComment {
  id: number;
  user: string;
  body: string;
  at: number;
  /** GitLab system note ("enabled an automatic merge ..."). */
  system?: boolean;
}

/** A GitHub pull request, or a GitLab merge request (`ci/mrs.ts`). */
export interface PullRequest {
  number: number;
  title: string;
  body: string;
  /** Branch names on the same repository. */
  head: string;
  base: string;
  author: string;
  state: 'open' | 'closed' | 'merged';
  draft?: boolean;
  /** Tip of the head branch (kept after the branch is deleted). */
  headSha: string;
  createdAt: number;
  updatedAt: number;
  closedAt?: number;
  mergedAt?: number;
  mergedBy?: string;
  mergeCommit?: string;
  /** Tip of the base branch just before the merge (to list the PR's commits afterwards). */
  baseSha?: string;
  mergeMethod?: 'merge' | 'squash' | 'rebase';
  /** `gh pr merge --auto`: merge as soon as the base branch's rules are met. */
  autoMerge?: 'merge' | 'squash' | 'rebase';
  reviews: PrReview[];
  comments: PrComment[];
  /** Reviewers asked for a review who haven't answered yet. */
  requestedReviewers: string[];
  labels: string[];
  /** GitLab: "Squash commits" and "Delete source branch" ticked on the merge request. */
  squash?: boolean;
  removeSource?: boolean;
}

/** One deployment of a GitLab job with `environment:`, oldest first in `ForgeRepo.deployments`. */
export interface Deployment {
  iid: number;
  environment: string;
  /** `environment:url`, with its variables expanded. */
  url?: string;
  runId: number;
  job: string;
  jobId: number;
  ref: string;
  sha: string;
  startedAt: number;
  finishedAt: number;
  status: 'success' | 'failed';
}

/** A branch protection rule (Settings → Branches). */
export interface BranchProtection {
  /** Changes must go through a pull request (direct pushes are rejected). Default true. */
  requirePullRequest?: boolean;
  /** Approving reviews needed before merging. */
  requiredApprovals?: number;
  /** A new push dismisses earlier approvals. */
  dismissStaleReviews?: boolean;
  /** Check names (job names) that must pass on the head commit. */
  requiredChecks?: string[];
  /** The branch must be up to date with the base before merging. */
  strict?: boolean;
  /** Administrators can't bypass the rule (`gh pr merge --admin`). */
  enforceAdmins?: boolean;
}

export interface ForgeVariable {
  value: string;
  /** GitLab: only exposed to pipelines on protected branches. */
  protected?: boolean;
  masked?: boolean;
  /** GitLab "file" variable: the value is written to a file and the variable holds its path. */
  file?: boolean;
  updatedAt: number;
}

export interface ForgeRepo {
  url: string;
  kind: ForgeKind;
  /** "acme/shop" */
  slug: string;
  secrets: Record<string, ForgeVariable>;
  variables: Record<string, ForgeVariable>;
  /** Deployment environments and their own secrets. */
  environments: Record<string, { secrets: Record<string, ForgeVariable> }>;
  runs: CiRun[];
  /** actions/cache and GitLab cache entries: key → files. */
  caches: Record<string, Record<string, string>>;
  /** Own runners: tags of the GitLab runners (default: the shared SaaS ones), labels of GitHub's self-hosted runner on the workstation. */
  runnerTags?: string[];
  /** Pull requests (GitHub), numbered from 1. */
  pulls?: PullRequest[];
  /** Branch protection rules by branch name. */
  protection?: Record<string, BranchProtection>;
  /** GitLab: protected branches, by name or wildcard (`release/*`). Without the list, the default branch is protected. */
  protectedBranches?: string[];
  /** GitLab: Settings → Merge requests. */
  mergeSettings?: { pipelinesMustSucceed?: boolean; removeSourceBranch?: boolean };
  /** GitLab: what jobs with an `environment:` deployed. */
  deployments?: Deployment[];
  /** Commit statuses set by outside CI servers (Jenkins), newest last. */
  statuses?: CommitStatus[];
}

/** A commit status (`POST /repos/{owner}/{repo}/statuses/{sha}`), e.g. `continuous-integration/jenkins/branch`. */
export interface CommitStatus {
  sha: string;
  context: string;
  state: 'pending' | 'success' | 'failure' | 'error';
  description: string;
  targetUrl: string;
  at: number;
}

export interface ForgeState {
  repos: Record<string, ForgeRepo>;
  nextId: number;
}

export interface RegistryImage {
  digest: string;
  pushedAt: number;
}

export interface RegistryState {
  images: Record<string, RegistryImage>;
  /** cosign signatures by "repo@sha256:digest". */
  signatures?: Record<string, { keyId: string; at: number }[]>;
  /** cosign attestations (e.g. an SBOM) by "repo@sha256:digest". */
  attestations?: Record<string, { keyId: string; type: string; predicate: unknown; at: number }[]>;
}

/** How a project's simulated toolchain behaves (`npm test`, `npm run lint`, `npm run build`). */
export interface ProjectSpec {
  tests?: TestSpec[];
  lint?: LintRule[];
  /** Files `npm run build` writes (relative to the project), default dist/index.html + dist/assets/app.js. */
  build?: Record<string, string>;
}

export interface TestSpec {
  /** Test file shown in the report, e.g. src/cart.test.js. */
  suite: string;
  /** "cart › applies a 10% discount" */
  name: string;
  /** Source file the test exercises. */
  file: string;
  /** The test passes while the file matches this regex… */
  regex?: string;
  /** …and doesn't match this one. */
  absent?: string;
  /** Jest's failure detail, e.g. "Expected: 90\nReceived: 110". */
  failure: string;
}

export interface LintRule {
  file: string;
  /** A match of this regex is a lint error. */
  pattern: string;
  /** "12:7  error  'total' is assigned a value but never used  no-unused-vars" */
  message: string;
}
