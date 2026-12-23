import { describe, expect, it } from 'vitest';
import '../../../game/packs/all';
import { buildInitialState } from '../../../game/initialState';
import type { InitialStateSpec } from '../../../game/types';
import { apiCall, bookmarks, browse } from '../../browser';
import { makeShell } from '../../testing';
import { WEB_TOKEN } from './common';

/* eslint-disable @typescript-eslint/no-explicit-any */
const SHOP = 'https://github.com/acme/shop.git';
const WEB = 'https://github.com/';
const CI = `name: CI
on:
  pull_request:
  push:
    branches: [main]
  workflow_dispatch:
    inputs:
      level:
        type: choice
        options: [info, debug]
        default: info
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
      - run: grep -q ok status.txt
`;

function forge(extra: InitialStateSpec = {}) {
  const t = makeShell(
    buildInitialState({
      gitHosted: [
        {
          url: SHOP,
          files: { 'status.txt': 'ok\n', 'README.md': '# Shop\n\nThe shop.\n', 'src/app.js': 'console.log(1)\n', '.github/workflows/ci.yml': CI },
          branches: [{ name: 'alex/feature', files: { 'src/app.js': 'console.log(2)\n', 'status.txt': 'bad\n' }, message: 'Log two', author: 'alex-dev' }],
        },
      ],
      setup: [`git clone -q ${SHOP}`],
      cwd: '/home/student/shop',
      pullRequests: { [SHOP]: [{ title: 'Log two', head: 'alex/feature', author: 'alex-dev', reviewers: ['student'], ageMinutes: 20 }] },
      ...extra,
    }),
  );
  const page = (url: string, status = 200) => {
    const r = browse(t.state, new URL(url, WEB).toString());
    if (r.kind !== 'page') throw new Error(`not a page: ${JSON.stringify(r).slice(0, 300)}`);
    if (r.status !== status) throw new Error(`${url}: status ${r.status}`);
    return r.page as Record<string, any>;
  };
  /** A click: the page's script calls api.github.com with the token from the page model. */
  const call = (method: string, path: string, body?: unknown) => apiCall(t.state, WEB, method, `https://api.github.com${path}`, body, { Authorization: `token ${WEB_TOKEN}` }) as { ok: boolean; status: number; data: any; error?: string };
  return { t, page, call, repo: () => t.state.forge!.repos[SHOP], remote: () => t.state.git!.remotes[SHOP] };
}

describe('github.com in the browser', () => {
  it('is bookmarked, redirects http to https, gives curl the HTML shell and a 404 for unknown repositories', () => {
    const f = forge();
    expect(bookmarks(f.t.state).find((b) => b.app === 'forge')?.url).toBe(WEB);
    expect(f.t.run('curl -sI http://github.com/acme/shop').out).toMatch(/^HTTP\/1\.1 301 [\s\S]*Location: https:\/\/github\.com\/acme\/shop\r?\n/i);
    expect(f.t.run('curl -s https://github.com/acme/shop').out).toContain('<title>GitHub</title>');
    expect(f.t.run("curl -s -o /dev/null -w '%{http_code}' https://github.com/acme/nope").out).toBe('404');
    expect(f.page('/acme/nope', 404)).toMatchObject({ app: 'forge', page: 'not-found' });
    // Without hosted GitHub repositories there is no github.com.
    const bare = makeShell();
    expect(bare.run('curl -sS https://github.com/').err).toContain('Could not resolve host: github.com');
  });

  it('shows the dashboard, files, a file, commits, a commit and branches', () => {
    const f = forge();
    const d = f.page('/');
    expect(d.repos.map((r: any) => r.slug)).toEqual(['acme/shop']);
    expect(d.reviewRequests).toMatchObject([{ slug: 'acme/shop', number: 1, title: 'Log two', author: 'alex-dev' }]);
    const tree = f.page('/acme/shop');
    expect(tree).toMatchObject({ page: 'tree', ref: 'main', path: '', repo: { slug: 'acme/shop', openPulls: 1, defaultBranch: 'main' }, branches: ['main', 'alex/feature'] });
    expect(tree.entries.map((e: any) => `${e.type} ${e.name}`)).toEqual(['dir .github', 'dir src', 'file README.md', 'file status.txt']);
    expect(tree.readme).toEqual({ name: 'README.md', text: '# Shop\n\nThe shop.\n' });
    expect(f.page('/acme/shop/tree/alex/feature/src').entries).toMatchObject([{ name: 'app.js', commit: { headline: 'Log two' } }]);
    expect(f.page('/acme/shop/blob/alex/feature/src/app.js')).toMatchObject({ page: 'blob', ref: 'alex/feature', path: 'src/app.js', text: 'console.log(2)\n', lines: 1 });
    expect(f.page('/acme/shop/tree/main/src/app.js').page).toBe('blob'); // a file under /tree/ redirects to /blob/
    const commits = f.page('/acme/shop/commits/alex/feature');
    expect(commits.commits.map((c: any) => c.headline)).toEqual(['Log two', 'Initial commit']);
    expect(commits.commits[0].status).toMatchObject({ state: 'failure', failing: 1 });
    const one = f.page(`/acme/shop/commit/${commits.commits[0].sha}`);
    expect(one.files.map((x: any) => `${x.status} ${x.path} +${x.additions} -${x.deletions}`)).toEqual(['modified src/app.js +1 -1', 'modified status.txt +1 -1']);
    expect(one.files[0].hunks[0].lines).toEqual([
      { kind: '-', text: 'console.log(1)', old: 1 },
      { kind: '+', text: 'console.log(2)', new: 1 },
    ]);
    expect(f.page('/acme/shop/branches').branches).toMatchObject([
      { name: 'main', default: true, protected: false },
      { name: 'alex/feature', ahead: 1, behind: 0, pull: { number: 1, state: 'open' } },
    ]);
  });

  it('lists pull requests and shows one: conversation, commits, checks with logs, files', () => {
    const f = forge();
    expect(f.page('/acme/shop/pulls')).toMatchObject({ state: 'open', counts: { open: 1, closed: 0 }, pulls: [{ number: 1, title: 'Log two', status: { state: 'failure' } }] });
    const conv = f.page('/acme/shop/pull/1');
    expect(conv).toMatchObject({ page: 'pull', tab: 'conversation', pull: { number: 1, head: 'alex/feature', base: 'main', yours: false, reviewers: [{ user: 'student', state: 'REQUESTED' }] }, counts: { commits: 1, files: 2 } });
    expect(conv.timeline.map((e: any) => e.kind)).toEqual(['opened', 'commit']);
    expect(conv.merge).toMatchObject({ status: 'UNSTABLE', allowed: true, checks: [{ name: 'test', bucket: 'fail', required: false }] });
    expect(conv.merge.methods.squash).toEqual({ title: 'Log two (#1)', message: '' });
    expect(f.page('/acme/shop/pull/1/commits').commits.map((c: any) => c.headline)).toEqual(['Log two']);
    const checks = f.page('/acme/shop/pull/1/checks');
    expect(checks.runs[0]).toMatchObject({ workflow: 'CI', event: 'pull_request', conclusion: 'failure', jobs: [{ name: 'test', conclusion: 'failure' }] });
    const failed = checks.runs[0].jobs[0].steps.find((s: any) => s.conclusion === 'failure');
    expect(failed.log.join('\n')).toContain('##[error]Process completed with exit code 1.');
    expect(f.page('/acme/shop/pull/1/files').files.map((x: any) => x.path)).toEqual(['src/app.js', 'status.txt']);
    expect(f.page('/acme/shop/pull/9', 404).page).toBe('not-found');
  });

  it('compares a pushed branch and opens a pull request from the page (the push hint link)', () => {
    const f = forge();
    f.t.setup('git checkout -qb docs && echo "More." >> README.md && git commit -qam "Document the shop" && git push -q -u origin docs');
    const home = f.page('/acme/shop');
    expect(home.recentPushes).toMatchObject([{ branch: 'docs' }]);
    const cmp = f.page('/acme/shop/pull/new/docs');
    expect(cmp).toMatchObject({ page: 'compare', state: 'diff', base: 'main', head: 'docs', mergeable: true, existing: null, defaults: { title: 'Document the shop', body: '' } });
    expect(f.page('/acme/shop/compare/main...main').state).toBe('identical');
    const r = f.call('POST', '/repos/acme/shop/pulls', { title: 'Document the shop', body: 'Adds a line.', head: 'docs', base: 'main' });
    expect(r).toMatchObject({ ok: true, status: 201, data: { number: 2, html_url: 'https://github.com/acme/shop/pull/2', state: 'open', user: { login: 'student' } } });
    expect(f.page('/acme/shop/compare/main...docs').existing).toEqual({ number: 2, title: 'Document the shop' });
    expect(f.call('POST', '/repos/acme/shop/pulls', { title: 'Again', head: 'docs', base: 'main' })).toMatchObject({ ok: false, status: 422, data: { message: 'Validation Failed', errors: [{ message: 'A pull request already exists for acme:docs.' }] } });
    expect(f.call('POST', '/repos/acme/shop/pulls', { title: 'x', head: 'main', base: 'main' }).data.errors[0].message).toBe('No commits between main and main');
    expect(f.page('/acme/shop').recentPushes).toEqual([]);
  });

  it('reviews, comments and merges through the API, obeying branch protection', () => {
    const f = forge({ branchProtection: { [SHOP]: { main: { requiredChecks: ['test'], requiredApprovals: 1 } } } });
    let m = f.page('/acme/shop/pull/1').merge;
    expect(m).toMatchObject({ status: 'BLOCKED', allowed: false, adminBypass: true, review: 'REVIEW_REQUIRED', rule: { requiredApprovals: 1, requirePullRequest: true }, checks: [{ name: 'test', bucket: 'fail', required: true }] });
    expect(m.reasons).toEqual(['At least 1 approving review is required by reviewers with write access.', 'Required status check "test" has failed.']);
    expect(f.call('PUT', '/repos/acme/shop/pulls/1/merge', { merge_method: 'squash' })).toMatchObject({ ok: false, status: 405, error: 'At least 1 approving review is required by reviewers with write access.\nRequired status check "test" is failing.' });
    expect(f.call('POST', '/repos/acme/shop/pulls/1/reviews', { event: 'REQUEST_CHANGES' }).data.errors).toEqual(['Review Please fill out the body for a request for changes.']);
    expect(f.call('POST', '/repos/acme/shop/pulls/1/reviews', { event: 'APPROVE', body: 'Ship it' })).toMatchObject({ ok: true, data: { state: 'APPROVED', user: { login: 'student' } } });
    expect(f.call('POST', '/repos/acme/shop/issues/1/comments', { body: 'But test is red.' })).toMatchObject({ ok: true, status: 201 });
    const conv = f.page('/acme/shop/pull/1');
    expect(conv.timeline.map((e: any) => e.kind)).toEqual(['opened', 'commit', 'review', 'comment']);
    expect(conv.pull.reviewers).toEqual([{ user: 'student', state: 'APPROVED' }]);
    expect(conv.merge.reasons).toEqual(['Required status check "test" has failed.']);
    // The fix: a new commit on the branch, the check runs again and passes.
    f.t.setup('git fetch -q && git checkout -q alex/feature && printf "ok\\n" > status.txt && git commit -qam "Fix status" && git push -q');
    m = f.page('/acme/shop/pull/1').merge;
    expect(m.checks).toMatchObject([{ name: 'test', bucket: 'pending', required: true }]);
    f.t.setup('sleep 60');
    m = f.page('/acme/shop/pull/1').merge;
    expect(m).toMatchObject({ status: 'CLEAN', allowed: true });
    expect(f.call('PUT', '/repos/acme/shop/pulls/1/merge', { merge_method: 'squash', sha: 'deadbeef' })).toMatchObject({ status: 409, error: 'Head branch was modified. Review and try the merge again.' });
    const merged = f.call('PUT', '/repos/acme/shop/pulls/1/merge', { merge_method: 'squash', sha: m.headSha, commit_title: 'Log two (#1)', commit_message: '' });
    expect(merged).toMatchObject({ ok: true, data: { merged: true, message: 'Pull Request successfully merged' } });
    expect(f.remote().objects.commits[f.remote().heads.main].message).toBe('Log two (#1)\n');
    const after = f.page('/acme/shop/pull/1');
    expect(after).toMatchObject({ pull: { state: 'merged', mergeMethod: 'squash', headDeletable: true }, merge: null });
    expect(after.timeline.at(-1)).toMatchObject({ kind: 'merged', user: 'student', base: 'main' });
    expect(f.call('DELETE', '/repos/acme/shop/git/refs/heads/alex/feature')).toMatchObject({ ok: true, status: 204 });
    expect(f.remote().heads['alex/feature']).toBeUndefined();
    expect(f.call('DELETE', '/repos/acme/shop/git/refs/heads/main')).toMatchObject({ status: 422, error: 'Cannot delete this protected branch' });
    expect(f.page('/acme/shop/pulls?state=closed').pulls).toMatchObject([{ number: 1, state: 'merged' }]);
  });

  it('closes, reopens, edits and marks ready; your own pull request cannot be approved', () => {
    const f = forge();
    f.t.setup('git checkout -qb wip && echo x > x.txt && git add x.txt && git commit -qm wip && git push -q -u origin wip');
    const pr = f.call('POST', '/repos/acme/shop/pulls', { title: 'WIP', head: 'wip', base: 'main', draft: true }).data;
    expect(f.page(`/acme/shop/pull/${pr.number}`).merge.status).toBe('DRAFT');
    expect(f.call('POST', `/repos/acme/shop/pulls/${pr.number}/reviews`, { event: 'APPROVE' }).data.errors).toEqual(['Review Can not approve your own pull request']);
    expect(f.call('PATCH', `/repos/acme/shop/pulls/${pr.number}`, { draft: false, title: 'Add x' }).data).toMatchObject({ draft: false, title: 'Add x' });
    expect(f.call('PATCH', `/repos/acme/shop/pulls/${pr.number}`, { state: 'closed' }).data).toMatchObject({ state: 'closed', merged: false });
    expect(f.page('/acme/shop/pull/2').timeline.at(-1).kind).toBe('closed');
    expect(f.call('PATCH', `/repos/acme/shop/pulls/${pr.number}`, { state: 'open' }).data.state).toBe('open');
    expect(f.call('PUT', `/repos/acme/shop/pulls/${pr.number}/merge`, { merge_method: 'rebase' }).ok).toBe(true);
    expect(f.call('PATCH', `/repos/acme/shop/pulls/${pr.number}`, { state: 'open' }).data.errors[0].message).toBe('state cannot be changed. The pull request has been merged.');
  });

  it('Actions: runs, a run, a job with its logs, re-run and a manual run', () => {
    const f = forge();
    const a = f.page('/acme/shop/actions');
    expect(a.workflows).toMatchObject([{ file: '.github/workflows/ci.yml', name: 'CI', dispatch: { inputs: [{ name: 'level', type: 'choice', options: ['info', 'debug'], default: 'info' }] } }]);
    expect(a.runs).toMatchObject([{ event: 'pull_request', branch: 'alex/feature', conclusion: 'failure', title: 'Log two', pr: { number: 1 } }]);
    const run = f.page(`/acme/shop/actions/runs/${a.runs[0].id}`);
    expect(run.run).toMatchObject({ status: 'completed', conclusion: 'failure', canRerun: true, canRerunFailed: true, annotations: [{ level: 'failure', job: 'test', message: 'Process completed with exit code 1.' }] });
    const job = f.page(`/acme/shop/actions/runs/${a.runs[0].id}/job/${run.run.jobs[0].id}`);
    expect(job.job.steps.map((s: any) => s.name)).toContain('Run grep -q ok status.txt');
    expect(job.job.steps.every((s: any) => Array.isArray(s.log))).toBe(true);
    expect(f.call('POST', `/repos/acme/shop/actions/runs/${a.runs[0].id}/rerun-failed-jobs`)).toMatchObject({ ok: true, status: 201 });
    const again = f.page(`/acme/shop/actions/runs/${a.runs[0].id}`);
    expect(again).toMatchObject({ live: true, run: { attempt: 2, status: 'in_progress', canRerun: false } });
    expect(f.call('POST', `/repos/acme/shop/actions/runs/${a.runs[0].id}/rerun`)).toMatchObject({ status: 403, error: 'This workflow run is not completed.' });
    expect(f.call('POST', '/repos/acme/shop/actions/workflows/ci.yml/dispatches', { ref: 'main', inputs: { level: 'loud' } })).toMatchObject({ status: 422, error: "Provided value 'loud' for input 'level' not in the list of allowed values" });
    expect(f.call('POST', '/repos/acme/shop/actions/workflows/ci.yml/dispatches', { ref: 'main', inputs: { level: 'debug' } })).toMatchObject({ ok: true, status: 204 });
    expect(f.page('/acme/shop/actions?event=workflow_dispatch').runs).toMatchObject([{ event: 'workflow_dispatch', inputs: { level: 'debug' } }]);
    expect(f.page('/acme/shop/actions/workflows/ci.yml').workflow).toBe('.github/workflows/ci.yml');
  });

  it('settings: branch protection rules, secrets and variables; the rule then applies to git push', () => {
    const f = forge({ gitHosted: [{ url: SHOP, files: { 'status.txt': 'ok\n', '.github/workflows/ci.yml': CI }, protected: ['main'] }], pullRequests: {} });
    expect(f.page('/acme/shop/settings')).toMatchObject({ page: 'settings', section: 'general', defaultBranch: 'main' });
    expect(f.page('/acme/shop/settings/branches').rules).toEqual([{ branch: 'main', requirePullRequest: true, requiredApprovals: 0, dismissStaleReviews: false, requiredChecks: [], strict: false, enforceAdmins: false }]);
    expect(f.page('/acme/shop/settings/branch_protection_rules/new')).toMatchObject({ editing: null, knownChecks: [] });
    f.t.setup('gh workflow run ci.yml');
    expect(f.page('/acme/shop/settings/branch_protection_rules/new').knownChecks).toEqual(['test']);
    expect(f.call('PUT', '/repos/acme/shop/branches/main/protection', { required_status_checks: null })).toMatchObject({ status: 422, error: 'Invalid request.\n\n"enforce_admins" wasn\'t supplied.' });
    const put = f.call('PUT', '/repos/acme/shop/branches/main/protection', { required_status_checks: { strict: true, contexts: ['test'] }, enforce_admins: true, required_pull_request_reviews: { required_approving_review_count: 2, dismiss_stale_reviews: true }, restrictions: null });
    expect(put).toMatchObject({ ok: true, data: { required_status_checks: { strict: true, contexts: ['test'] }, required_pull_request_reviews: { required_approving_review_count: 2 }, enforce_admins: { enabled: true } } });
    expect(f.page('/acme/shop/settings/branch_protection_rules/main').rule).toEqual({ branch: 'main', requirePullRequest: true, requiredApprovals: 2, dismissStaleReviews: true, requiredChecks: ['test'], strict: true, enforceAdmins: true });
    expect(f.repo().protection!.main.requiredApprovals).toBe(2);
    expect(f.remote().protectedBranches).toEqual([]);
    f.t.run('echo x >> status.txt && git commit -qam direct');
    expect(f.t.run('git push').err).toContain('remote: error: Changes must be made through a pull request.');
    expect(f.call('GET', '/repos/acme/shop/branches/main/protection').data.required_status_checks.contexts).toEqual(['test']);
    expect(f.call('DELETE', '/repos/acme/shop/branches/main/protection')).toMatchObject({ ok: true, status: 204 });
    expect(f.t.run('git push').code).toBe(0);
    // Secrets: names only; variables: names and values.
    expect(f.call('PUT', '/repos/acme/shop/actions/secrets/DEPLOY_KEY', { value: 's3cret' })).toMatchObject({ status: 201 });
    expect(f.call('PUT', '/repos/acme/shop/actions/secrets/GITHUB_X', { value: 'x' })).toMatchObject({ status: 422 });
    expect(f.call('POST', '/repos/acme/shop/actions/variables', { name: 'REGION', value: 'eu-west-1' })).toMatchObject({ status: 201 });
    expect(f.call('POST', '/repos/acme/shop/actions/variables', { name: 'REGION', value: 'x' })).toMatchObject({ status: 409 });
    expect(f.call('PATCH', '/repos/acme/shop/actions/variables/REGION', { value: 'us-east-1' })).toMatchObject({ status: 204 });
    const secrets = f.page('/acme/shop/settings/secrets/actions');
    expect(secrets.secrets).toMatchObject([{ name: 'DEPLOY_KEY' }]);
    expect(JSON.stringify(secrets)).not.toContain('s3cret');
    expect(f.page('/acme/shop/settings/variables/actions').variables).toMatchObject([{ name: 'REGION', value: 'us-east-1' }]);
    expect(f.t.run('gh secret list').out).toContain('DEPLOY_KEY');
    expect(f.call('DELETE', '/repos/acme/shop/actions/secrets/DEPLOY_KEY')).toMatchObject({ status: 204 });
  });

  it('api.github.com wants a token and answers GitHub-style errors', () => {
    const f = forge();
    const r = f.t.run('curl -s https://api.github.com/repos/acme/shop/pulls');
    expect(JSON.parse(r.out)).toMatchObject({ message: 'Requires authentication', status: '401' });
    const ok = f.t.run('curl -s -H "Authorization: token x" https://api.github.com/repos/acme/shop/pulls');
    expect(JSON.parse(ok.out)).toMatchObject([{ number: 1, title: 'Log two', mergeable_state: 'unstable' }]);
    expect(JSON.parse(f.t.run('curl -s -H "Authorization: token x" https://api.github.com/repos/acme/nope').out).message).toBe('Not Found');
  });
});
