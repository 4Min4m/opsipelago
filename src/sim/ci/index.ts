/** CI/CD on the simulated hosting platforms: push hooks start pipelines; gh / glab / npm commands. */
import { onPreReceive, onPush } from '../git/hooks';
import { isHosted, kindOf } from '../forge';
import { githubOnPush } from './github';
import { gitlabOnPush } from './gitlab';
import { registerTick } from '../registry';
import { mrOnPush, settleMrs } from './mrs';
import { gh } from './gh';
import { glab } from './glab';
import { node, npm } from './npm';
import { checksFor, prOnPush, protectionFor, settleAutoMerges } from './pulls';
import { jenkinsCommands, jenkinsOnPush, wireJenkins } from './jenkins';

export { setRunnerShellFactory } from './runner';

onPush((state, url, remote, updates) => {
  if (!isHosted(url)) return;
  for (const u of updates) {
    try {
      if (kindOf(url) === 'gitlab') {
        gitlabOnPush(state, url, remote, u);
        mrOnPush(state, url, remote, u);
      } else {
        githubOnPush(state, url, remote, u);
        prOnPush(state, url, remote, u);
      }
      jenkinsOnPush(state, url, u, 'student');
    } catch (e) {
      // CI must never break the push itself; the failure shows up as a broken run instead.
      console.error('opsipelago CI engine error', e);
    }
  }
  settleAutoMerges(state);
  settleMrs(state);
});

wireJenkins();

/** GitLab's auto-merge follows the clock: the merge happens when the pipeline has succeeded. */
registerTick((state) => settleMrs(state));

/** GitHub branch protection: direct pushes, required checks, deleting the branch. */
onPreReceive((state, url, _remote, u) => {
  if (!isHosted(url) || kindOf(url) !== 'github' || !u.branch) return null;
  const repo = state.forge?.repos[url];
  const rule = repo && protectionFor(repo, u.branch);
  if (!repo || !rule) return null;
  const head = `remote: error: GH006: Protected branch update failed for refs/heads/${u.branch}.\n`;
  if (/^0+$/.test(u.after)) return `${head}remote: error: Cannot delete this protected branch\n`;
  if (rule.requirePullRequest !== false) return `${head}remote: error: Changes must be made through a pull request.\n`;
  const checks = checksFor(repo, u.after, state.clock);
  const missing = (rule.requiredChecks ?? []).filter((name) => !checks.some((c) => c.name === name && c.bucket === 'pass'));
  if (missing.length) return head + missing.map((n) => `remote: error: Required status check "${n}" is expected.\n`).join('');
  return null;
});

export const ciCommands = [gh, glab, npm, node, ...jenkinsCommands];
