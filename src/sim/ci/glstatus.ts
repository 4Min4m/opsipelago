/** GitLab's status words for pipelines and jobs, as the clock shows them (shared by glab, the REST API and the pages). */
import { jobState, runEnd, runState } from '../forge';
import type { CiJob, CiRun, ForgeRepo, PullRequest } from '../forge/types';

export type GlStatus = 'created' | 'pending' | 'running' | 'success' | 'failed' | 'canceled' | 'skipped' | 'manual';

export function pipelineWord(run: CiRun, now: number): GlStatus {
  if (run.error) return 'failed';
  const s = runState(run, now);
  if (s.status === 'in_progress') return 'running';
  if (s.status === 'queued') return run.jobs.some((j) => j.status === 'stuck') ? 'pending' : 'created';
  if (s.status === 'waiting') return 'manual';
  return s.conclusion === 'success' ? 'success' : s.conclusion === 'cancelled' ? 'canceled' : 'failed';
}

export function jobWord(job: CiJob, now: number): GlStatus {
  if (job.status === 'manual') return 'manual';
  if (job.status === 'stuck') return 'pending';
  if (job.status === 'created') return 'created';
  const s = jobState(job, now);
  if (s.status === 'in_progress') return 'running';
  if (s.status === 'queued') return 'pending';
  return s.conclusion === 'success' ? 'success' : s.conclusion === 'skipped' ? 'skipped' : s.conclusion === 'cancelled' ? 'canceled' : 'failed';
}

/** Newest first. */
export const byNewest = (a: CiRun, b: CiRun) => b.createdAt - a.createdAt || b.id - a.id;

/** Will the clock still change this pipeline? (A stuck or manual one waits for a person, not for time.) */
export const stillMoving = (run: CiRun, now: number): boolean => runEnd(run) > now;

/** A merge request's pipelines: its own, and the branch's while the branch was its source. */
export function mrPipelines(repo: ForgeRepo, mr: PullRequest): CiRun[] {
  return repo.runs.filter((r) => r.pr?.number === mr.number || (!r.pr && !r.tag && r.branch === mr.head && (r.sha === mr.headSha || r.createdAt >= mr.createdAt) && !(mr.closedAt && r.createdAt > mr.closedAt))).sort(byNewest);
}

/** The pipeline that decides: the newest one for the head commit; merge request pipelines win over branch pipelines. */
export function headPipeline(repo: ForgeRepo, mr: PullRequest): CiRun | undefined {
  const at = mrPipelines(repo, mr).filter((r) => r.sha === mr.headSha);
  return at.find((r) => r.pr) ?? at[0];
}
