/** Validator checks for Jenkins missions: builds, jobs, credentials and nodes on `state.jenkins`. */
import type { SimState } from '../sim/state';
import { findTarget, isBuilding, settleJenkins } from '../sim/ci/jenkins/jobs';
import { displayName, nodeLabels } from '../sim/ci/jenkins/nodes';
import type { Check } from './types';

export type JenkinsCheck = Extract<Check, { type: 'jenkinsBuild' | 'jenkinsJob' | 'jenkinsCredential' | 'jenkinsNode' }>;

export function evaluateJenkins(check: JenkinsCheck, state: SimState): boolean {
  const j = state.jenkins;
  if (!j) return check.type === 'jenkinsJob' || check.type === 'jenkinsCredential' ? check.exists === false : false;
  switch (check.type) {
    case 'jenkinsBuild': {
      settleJenkins(state);
      const t = findTarget(j, check.job);
      if (!t) return false;
      const done = t.job.builds.filter((b) => !isBuilding(b, state.clock));
      if (check.minBuilds !== undefined && t.job.builds.length < check.minBuilds) return false;
      const b = done[done.length - 1];
      if (!b || b.result !== (check.result ?? 'SUCCESS')) return false;
      if (check.atHead) {
        const def = t.job.definition;
        if (def?.kind !== 'scm' || !b.branch || state.git?.remotes[def.repo]?.heads[b.branch] !== b.sha) {
          if (!t.job.source?.pr) return false;
        }
      }
      if (check.stage) {
        const st = b.stages.find((s) => s.name === check.stage);
        if (!st || st.status !== (check.stageStatus ?? 'SUCCESS')) return false;
      }
      if (check.logContains && !b.log.some((l) => l.includes(check.logContains!))) return false;
      if (check.logLacks && b.log.some((l) => l.includes(check.logLacks!))) return false;
      return true;
    }
    case 'jenkinsJob': {
      const t = findTarget(j, check.job);
      if (!t) return check.exists === false;
      if (check.exists === false) return false;
      if (check.disabled !== undefined && !!t.job.disabled !== check.disabled) return false;
      if (check.jobType && t.job.type !== check.jobType) return false;
      if (check.scriptPath) {
        const path = t.job.type === 'multibranch' ? t.job.scriptPath : t.job.definition?.kind === 'scm' ? t.job.definition.scriptPath : undefined;
        if (path !== check.scriptPath) return false;
      }
      if (check.pushTrigger !== undefined && !!t.job.pushTrigger !== check.pushTrigger) return false;
      if (check.param && !t.job.params.some((p) => p.name === check.param)) return false;
      return true;
    }
    case 'jenkinsCredential': {
      const c = j.credentials[check.id];
      if (!c) return check.exists === false;
      if (check.exists === false) return false;
      return !check.kind || c.kind === check.kind;
    }
    case 'jenkinsNode': {
      const n = j.nodes.find((x) => x.name === check.name || displayName(x) === check.name);
      if (!n) return false;
      if (check.online !== undefined && n.online !== check.online) return false;
      if (check.label && !nodeLabels(n).includes(check.label)) return false;
      if (check.executors !== undefined && n.executors !== check.executors) return false;
      return true;
    }
  }
}

const KIND: Record<string, string> = { secretText: 'secret text', usernamePassword: 'username with password', sshKey: 'SSH private key', file: 'secret file' };

export function describeJenkins(check: JenkinsCheck): string {
  switch (check.type) {
    case 'jenkinsBuild': {
      const bits = [
        check.stage ? `stage \`${check.stage}\` ${(check.stageStatus ?? 'SUCCESS').toLowerCase().replace('_', ' ')}` : '',
        check.logContains ? `its log shows \`${check.logContains}\`` : '',
        check.logLacks ? `its log no longer shows \`${check.logLacks}\`` : '',
        check.atHead ? 'built from the latest commit' : '',
      ].filter(Boolean);
      return `the latest Jenkins build of \`${check.job}\` should finish ${check.result ?? 'SUCCESS'}${bits.length ? ` (${bits.join(', ')})` : ''}`;
    }
    case 'jenkinsJob': {
      if (check.exists === false) return `the Jenkins job \`${check.job}\` should be gone`;
      const bits = [
        check.jobType ? (check.jobType === 'multibranch' ? 'a multibranch pipeline' : 'a pipeline') : '',
        check.disabled !== undefined ? (check.disabled ? 'disabled' : 'enabled') : '',
        check.scriptPath ? `reading \`${check.scriptPath}\`` : '',
        check.pushTrigger ? 'built on every push' : '',
        check.param ? `with the parameter \`${check.param}\`` : '',
      ].filter(Boolean);
      return `the Jenkins job \`${check.job}\` should exist${bits.length ? `: ${bits.join(', ')}` : ''}`;
    }
    case 'jenkinsCredential':
      return check.exists === false ? `the Jenkins credential \`${check.id}\` should be removed` : `Jenkins should hold the credential \`${check.id}\`${check.kind ? ` (${KIND[check.kind]})` : ''}`;
    case 'jenkinsNode': {
      const bits = [check.online !== undefined ? (check.online ? 'online' : 'offline') : '', check.label ? `labelled \`${check.label}\`` : '', check.executors !== undefined ? `${check.executors} executor${check.executors === 1 ? '' : 's'}` : ''].filter(Boolean);
      return `the Jenkins node \`${check.name}\` should be ${bits.join(', ') || 'there'}`;
    }
  }
}
