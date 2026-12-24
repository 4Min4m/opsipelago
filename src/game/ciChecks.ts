/** Validator checks for CI/CD missions: pipeline runs, pull requests and branch protection on the simulated forges, and the container registry. */
import { fullImageRef, jobState, registryHas, runState } from '../sim/forge';
import type { SimState } from '../sim/state';
import { checksFor, latestReviews, protectionFor, pullsOf, reviewDecision } from '../sim/ci/pulls';
import { blobText } from '../sim/git/ops';
import { commitTree } from '../sim/git/repo';
import { isProtectedRef } from '../sim/ci/gitlab';
import { headPipeline, pipelineWord } from '../sim/ci/glstatus';
import type { Check } from './types';
import { CI_CHECK_TYPES } from './checkTypes';
import { describeJenkins, evaluateJenkins, type JenkinsCheck } from './jenkinsChecks';

export { CI_CHECK_TYPES };

export type CiCheck = Extract<Check, { type: 'ciRun' | 'registryImage' | 'pullRequest' | 'branchProtection' | 'gitlabProject' }> | JenkinsCheck;


function headOf(state: SimState, repo: string, branch: string): string | undefined {
  return state.git?.remotes[repo]?.heads[branch];
}

export function evaluateCi(check: CiCheck, state: SimState): boolean {
  switch (check.type) {
    case 'jenkinsBuild':
    case 'jenkinsJob':
    case 'jenkinsCredential':
    case 'jenkinsNode':
      return evaluateJenkins(check, state);
    case 'ciRun': {
      const repo = state.forge?.repos[check.repo];
      if (!repo) return false;
      let runs = [...repo.runs].sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);
      if (check.workflow) runs = runs.filter((r) => r.workflow === check.workflow || r.file === check.workflow || r.file.endsWith(`/${check.workflow}`));
      if (check.branch) runs = runs.filter((r) => r.branch === check.branch);
      if (check.event) runs = runs.filter((r) => r.event === check.event);
      if (check.minRuns !== undefined && runs.length < check.minRuns) return false;
      const want = check.status ?? 'success';
      const fits = (run: (typeof runs)[number]): boolean => {
        const s = runState(run, state.clock);
        if (want === 'manual') {
          if (!run.jobs.some((j) => j.status === 'manual')) return false;
        } else if (s.status !== 'completed' || s.conclusion !== want) return false;
        if (!check.job) return true;
        const job = run.jobs.find((j) => j.name === check.job || j.key === check.job);
        if (check.jobStatus === 'absent') return !job;
        if (!job) return false;
        const js = jobState(job, state.clock);
        const got = job.status === 'manual' ? 'manual' : js.status === 'completed' ? js.conclusion : js.status;
        return got === (check.jobStatus ?? 'success');
      };
      if (check.ever) return runs.some(fits);
      const run = runs[0];
      if (!run) return false;
      if (!check.anyCommit && check.branch && run.sha !== headOf(state, check.repo, check.branch)) return false;
      return fits(run);
    }
    case 'registryImage': {
      let ref = check.ref;
      if (/\{(sha|short|short8)\}/.test(ref)) {
        const sha = check.repo ? headOf(state, check.repo, check.branch ?? 'main') : undefined;
        if (!sha) return false;
        ref = ref.replace('{sha}', sha).replace('{short8}', sha.slice(0, 8)).replace('{short}', sha.slice(0, 7));
      }
      return registryHas(state, ref) === (check.exists ?? true);
    }
    case 'pullRequest': {
      const repo = state.forge?.repos[check.repo];
      if (!repo) return false;
      return pullsOf(repo).some((pr) => {
        if (check.number !== undefined && pr.number !== check.number) return false;
        if (check.head && pr.head !== check.head) return false;
        if (check.base && pr.base !== check.base) return false;
        if (check.author && pr.author !== check.author) return false;
        if (check.title && !pr.title.toLowerCase().includes(check.title.toLowerCase())) return false;
        if (pr.state !== (check.state ?? 'open')) return false;
        if (check.method && pr.mergeMethod !== check.method) return false;
        if (check.draft !== undefined && !!pr.draft !== check.draft) return false;
        if (check.label && !pr.labels.includes(check.label)) return false;
        if (check.checks && repo.kind === 'gitlab') {
          const run = headPipeline(repo, pr);
          const word = run && pipelineWord(run, state.clock);
          if ((word === 'success' ? 'pass' : word === 'failed' ? 'fail' : word ? 'pending' : 'none') !== check.checks) return false;
        } else if (check.checks) {
          const cs = checksFor(repo, pr.headSha, state.clock);
          const got = !cs.length ? 'none' : cs.some((c) => c.bucket === 'fail' || c.bucket === 'cancel') ? 'fail' : cs.some((c) => c.bucket === 'pending') ? 'pending' : 'pass';
          if (got !== check.checks) return false;
        }
        if (check.review && (reviewDecision(repo, pr) || 'NONE') !== check.review) return false;
        if (check.reviewedBy && latestReviews(pr).get(check.reviewedBy)?.state !== (check.reviewState ?? 'APPROVED')) return false;
        return true;
      });
    }
    case 'gitlabProject': {
      const repo = state.forge?.repos[check.repo];
      const remote = state.git?.remotes[check.repo];
      if (!repo || !remote) return false;
      if (check.variable) {
        const v = repo.variables[check.variable.key];
        if (!!v !== (check.variable.exists ?? true)) return false;
        for (const k of ['protected', 'masked', 'file'] as const) if (check.variable[k] !== undefined && !!v?.[k] !== check.variable[k]) return false;
      }
      if (check.protectedBranches?.some((b) => !isProtectedRef(repo, remote, b)) || check.unprotectedBranches?.some((b) => isProtectedRef(repo, remote, b))) return false;
      if (check.pipelinesMustSucceed !== undefined && !!repo.mergeSettings?.pipelinesMustSucceed !== check.pipelinesMustSucceed) return false;
      if (check.deletedBranch && remote.heads[check.deletedBranch]) return false;
      if (check.environment) {
        const { name, file, regex, minDeployments } = check.environment;
        const done = (repo.deployments ?? []).filter((d) => d.environment === name && d.status === 'success' && d.finishedAt <= state.clock);
        const last = done[done.length - 1];
        if (!last || done.length < (minDeployments ?? 1)) return false;
        if (file) {
          const e = commitTree(remote, last.sha)[file];
          if (!e || !new RegExp(regex ?? '', 'm').test(blobText(remote, e.sha))) return false;
        }
      }
      return true;
    }
    case 'branchProtection': {
      const repo = state.forge?.repos[check.repo];
      const rule = repo && protectionFor(repo, check.branch);
      if (!rule) return false;
      if (check.requirePullRequest !== undefined && (rule.requirePullRequest !== false) !== check.requirePullRequest) return false;
      if (check.requiredApprovals !== undefined && (rule.requiredApprovals ?? 0) < check.requiredApprovals) return false;
      if (check.requiredChecks && !check.requiredChecks.every((c) => rule.requiredChecks?.includes(c))) return false;
      if (check.notRequiredChecks?.some((c) => rule.requiredChecks?.includes(c))) return false;
      for (const k of ['dismissStaleReviews', 'strict', 'enforceAdmins'] as const) if (check[k] !== undefined && !!rule[k] !== check[k]) return false;
      return true;
    }
  }
}

export function describeCi(check: CiCheck): string {
  switch (check.type) {
    case 'jenkinsBuild':
    case 'jenkinsJob':
    case 'jenkinsCredential':
    case 'jenkinsNode':
      return describeJenkins(check);
    case 'ciRun': {
      const what = check.workflow ? `the \`${check.workflow}\` ${check.repo.includes('gitlab') ? 'pipeline' : 'workflow'}` : check.repo.includes('gitlab') ? 'the pipeline' : 'the CI run';
      const on = check.branch ? ` on \`${check.branch}\`${check.anyCommit || check.ever ? '' : ' (latest commit)'}` : '';
      if (check.job && check.jobStatus === 'absent') return `${what}${on} should not contain the job \`${check.job}\``;
      if (check.job) return `${what}${on}: job \`${check.job}\` should be ${check.jobStatus ?? 'success'}`;
      return `${what}${on} should finish with ${check.status ?? 'success'}`;
    }
    case 'pullRequest': {
      const gl = check.repo.includes('gitlab');
      const which = check.number !== undefined ? (gl ? `merge request !${check.number}` : `pull request #${check.number}`) : `a ${gl ? 'merge' : 'pull'} request${check.head ? ` from \`${check.head}\`` : ''}${check.base ? ` into \`${check.base}\`` : ''}`;
      const bits = [
        check.state === 'merged' ? `merged${check.method ? ` (${check.method})` : ''}` : check.state === 'closed' ? 'closed' : 'open',
        check.checks ? `${gl ? 'pipeline' : 'checks'} ${check.checks === 'pass' ? 'passing' : check.checks === 'fail' ? 'failing' : 'pending'}` : '',
        check.review ? `review decision ${check.review.toLowerCase().replace('_', ' ')}` : '',
        check.reviewedBy ? `${(check.reviewState ?? 'APPROVED').toLowerCase().replace('_', ' ')} by ${check.reviewedBy}` : '',
        check.draft !== undefined ? (check.draft ? 'a draft' : 'ready for review') : '',
        check.label ? `labelled \`${check.label}\`` : '',
      ].filter(Boolean);
      return `${which} should be ${bits.join(', ')}`;
    }
    case 'gitlabProject': {
      const v = check.variable;
      const env = check.environment;
      const bits = [
        v ? (v.exists === false ? `no CI/CD variable \`${v.key}\`` : `the CI/CD variable \`${v.key}\`${(['protected', 'masked', 'file'] as const).filter((k) => v[k] !== undefined).map((k) => ` ${v[k] ? '' : 'not '}${k === 'file' ? 'of type File' : k}`).join(',')}`) : '',
        ...(check.protectedBranches ?? []).map((b) => `\`${b}\` protected`),
        ...(check.unprotectedBranches ?? []).map((b) => `\`${b}\` not protected`),
        check.pipelinesMustSucceed !== undefined ? `"Pipelines must succeed" ${check.pipelinesMustSucceed ? 'on' : 'off'}` : '',
        check.deletedBranch ? `the branch \`${check.deletedBranch}\` deleted` : '',
        env ? `${env.name} deployed by a pipeline job${env.file ? ` from a commit whose \`${env.file}\` matches \`${env.regex}\`` : ''}` : '',
      ].filter(Boolean);
      return `the GitLab project should have ${bits.join(', ')}`;
    }
    case 'branchProtection': {
      const bits = [
        check.requirePullRequest ? 'changes through pull requests' : '',
        check.requiredApprovals ? `${check.requiredApprovals} approving review${check.requiredApprovals === 1 ? '' : 's'}` : '',
        check.requiredChecks?.length ? `required checks ${check.requiredChecks.map((c) => `\`${c}\``).join(', ')}` : '',
        check.notRequiredChecks?.length ? `not requiring ${check.notRequiredChecks.map((c) => `\`${c}\``).join(', ')}` : '',
        check.strict ? 'branches up to date' : '',
        check.dismissStaleReviews ? 'stale approvals dismissed' : '',
        check.enforceAdmins ? 'no admin bypass' : '',
      ].filter(Boolean);
      return `\`${check.branch}\` should be protected${bits.length ? `: ${bits.join(', ')}` : ''}`;
    }
    case 'registryImage':
      return `image \`${fullImageRef(check.ref.replace(/\{(sha|short8|short)\}/, '<commit>'))}\` should ${check.exists === false ? 'not ' : ''}be in the registry`;
  }
}
