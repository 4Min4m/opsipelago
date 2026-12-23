import { describe, expect, it } from 'vitest';
import { buildInitialState } from '../../../game/initialState';
import { describeCi, evaluateCi } from '../../../game/ciChecks';
import '../../../game/packs/all';
import type { InitialStateSpec } from '../../../game/types';
import { apiCall, browse } from '../../browser';
import { makeShell } from '../../testing';
import { GL_WEB_TOKEN } from './common';

/* eslint-disable @typescript-eslint/no-explicit-any */
const REPO = 'https://gitlab.com/acme/web.git';
const HOME = 'https://gitlab.com/acme/web';

const CI = `stages: [test, deploy]
test:
  stage: test
  image: node:20-alpine
  script: [npm ci, npm test]
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
    - if: $CI_COMMIT_BRANCH =~ /^release\\//
deploy_staging:
  stage: deploy
  script: [echo "staging $CI_COMMIT_SHORT_SHA"]
  environment:
    name: staging
    url: https://staging.acme.example
  rules:
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
deploy_production:
  stage: deploy
  script: ['test -n "$DEPLOY_TOKEN"', echo "production $CI_COMMIT_SHORT_SHA"]
  environment: production
  rules:
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH || $CI_COMMIT_BRANCH =~ /^release\\//
      when: manual
      allow_failure: true
`;

const spec = (extra: Partial<InitialStateSpec> = {}): InitialStateSpec => ({
  gitHosted: [
    {
      url: REPO,
      message: 'Initial web',
      files: {
        'package.json': '{ "name": "web", "version": "1.0.0", "scripts": { "test": "jest" } }\n',
        'package-lock.json': '{ "name": "web", "lockfileVersion": 3 }\n',
        'src/total.js': 'export const total = (p, d) => p - p * d;\n',
        '.gitlab-ci.yml': CI,
      },
      branches: [{ name: 'alex/round', message: 'Round totals', author: 'alex-dev', files: { 'src/total.js': 'export const total = (p, d) => Math.round(p + p * d);\n' } }],
    },
  ],
  projects: { web: { tests: [{ suite: 'src/total.test.js', name: 'applies a discount', file: 'src/total.js', regex: 'p - p \\* d', failure: 'Expected: 90\nReceived: 110' }] } },
  forge: { [REPO]: { variables: { DEPLOY_TOKEN: { value: 'lab-deploy-token-2026', protected: true, masked: true } } } },
  pullRequests: { [REPO]: [{ title: 'Round totals', head: 'alex/round', body: 'Whole euros.', author: 'alex-dev', reviewers: ['student'] }] },
  setup: [`git clone -q ${REPO}`],
  cwd: '/home/student/web',
  ...extra,
});

function lab(extra: Partial<InitialStateSpec> = {}) {
  const t = makeShell(buildInitialState(spec(extra)));
  const { state } = t;
  /** stdout and stderr together, as the terminal shows them. */
  const run = (cmd: string) => {
    const r = t.run(cmd);
    return { code: r.code, out: r.out + r.err };
  };
  const get = (path = '') => {
    const r = browse(state, path.startsWith('/') ? HOME + path : `https://gitlab.com/${path}`);
    if (r.kind !== 'page') throw new Error(`not a page: ${JSON.stringify(r).slice(0, 300)}`);
    return r.page as any;
  };
  /** A click: the page's script calls the API with the token from the page model. */
  const call = (method: string, path: string, body?: unknown) => apiCall(state, HOME, method, `https://gitlab.com/api/v4/projects/acme%2Fweb${path}`, body, { 'PRIVATE-TOKEN': GL_WEB_TOKEN }) as any;
  const sleep = (s = 120) => run(`sleep ${s}`);
  return { state, run, get, call, sleep };
}

describe('GitLab pages', () => {
  it('lists projects and merge requests, and keeps code pages under /-/', () => {
    const { get } = lab();
    const home = get();
    expect(home.projects).toMatchObject([{ slug: 'acme/web', openMrs: 1 }]);
    expect(home.mrs[0]).toMatchObject({ iid: 1, author: 'alex-dev', pipeline: 'failed' });
    expect(get('/').page).toBe('tree');
    expect(get('/-/blob/main/src/total.js').text).toContain('p - p * d');
    expect(get('/-/branches').branches.map((b: any) => [b.name, b.protected])).toEqual([['main', true], ['alex/round', false]]);
    expect(get('/-/settings').section).toBe('ci_cd');
    expect(get('/-/nope').page).toBe('not-found');
  });

  it('sends curl to the sign-in page, and the API wants a token', () => {
    const { run } = lab();
    expect(run(`curl -sI ${HOME}`).out).toMatch(/302[\s\S]*users\/sign_in/);
    expect(run('curl -s https://gitlab.com/api/v4/projects').out).toContain('401 Unauthorized');
    expect(run('curl -s https://gitlab.com/api/v4/projects/acme%2Fweb').out).toContain('404 Project Not Found');
    expect(run("curl -s -H 'PRIVATE-TOKEN: x' https://gitlab.com/api/v4/projects/acme%2Fweb | jq -r .path_with_namespace").out).toBe('acme/web\n');
  });

  it('shows a merge request pipeline: stages, failed job, log, then a green one after a push', () => {
    const { get, run, sleep, state } = lab();
    const mr = get('/-/merge_requests/1');
    expect(mr.pipeline).toMatchObject({ status: 'failed', source: 'merge_request_event', mr: 1, fullRef: 'refs/merge-requests/1/head' });
    expect(mr.merge.status).toBe('mergeable');
    const p = get(`/-/pipelines/${mr.pipeline.id}/failures`);
    expect(p.pipeline.stages.map((s: any) => s.name)).toEqual(['test']);
    expect(p.failures[0].tail.join('\n')).toContain('exit code 1');
    const job = get(`/-/jobs/${p.failures[0].id}`);
    expect(job.job.trace.join('\n')).toContain('Received: 110');
    run('git switch -q alex/round');
    run("sed -i 's/p + p/p - p/' src/total.js");
    run('git commit -qam "Subtract the discount"');
    expect(run('git push -q').code).toBe(0);
    expect(get('/-/merge_requests/1')).toMatchObject({ live: true, pipeline: { status: 'running' } });
    sleep();
    expect(get('/-/merge_requests/1')).toMatchObject({ live: false, pipeline: { status: 'success', badge: 'passed' } });
    expect(evaluateCi({ type: 'pullRequest', repo: REPO, number: 1, checks: 'pass' }, state)).toBe(true);
  });
});

describe('merging', () => {
  const fixed = () => {
    const l = lab();
    l.run('git switch -q alex/round');
    l.run("sed -i 's/p + p/p - p/' src/total.js");
    l.run('git commit -qam "Subtract the discount"');
    l.run('git push -q');
    return l;
  };

  it('refuses a red merge request once pipelines must succeed', () => {
    const { call, get } = lab();
    expect(call('PUT', '', { only_allow_merge_if_pipeline_succeeds: true }).ok).toBe(true);
    expect(get('/-/merge_requests/1').merge).toMatchObject({ status: 'ci_must_pass', canAutoMerge: false, mustSucceed: true });
    expect(call('PUT', '/merge_requests/1/merge')).toMatchObject({ ok: false, status: 405 });
  });

  it('auto-merges when the pipeline has succeeded, removes the branch and runs main’s pipeline', () => {
    const { call, get, sleep, run, state } = fixed();
    call('PUT', '', { only_allow_merge_if_pipeline_succeeds: true });
    expect(get('/-/merge_requests/1').merge).toMatchObject({ status: 'ci_still_running', canAutoMerge: true });
    expect(call('PUT', '/merge_requests/1/merge', { merge_when_pipeline_succeeds: true, squash: true }).data).toMatchObject({ state: 'opened', merge_when_pipeline_succeeds: true });
    sleep();
    const mr = get('/-/merge_requests/1');
    expect(mr.mr).toMatchObject({ state: 'merged', mergedBy: 'student', sourceExists: false });
    expect(mr.mergePipeline.source).toBe('push');
    run('git switch -q main; git pull -q');
    expect(run('git log -1').out).toMatch(/Merge branch 'alex\/round' into 'main'\n\s*\n\s+Round totals\n\s*\n\s+See merge request acme\/web!1/);
    expect(run('git log --oneline').out.split('\n')[1]).toMatch(/Round totals$/);
    expect(evaluateCi({ type: 'pullRequest', repo: REPO, head: 'alex/round', state: 'merged', method: 'squash' }, state)).toBe(true);
  });

  it('cancels auto-merge when new commits arrive', () => {
    const { call, get, run } = fixed();
    call('PUT', '/merge_requests/1/merge', { merge_when_pipeline_succeeds: true });
    run('git commit -q --allow-empty -m again; git push -q');
    const mr = get('/-/merge_requests/1').mr;
    expect(mr.autoMerge).toBe(false);
    expect(mr.activity.at(-1).body).toMatch(/aborted the automatic merge/);
  });

  it('drafts and conflicts can’t merge', () => {
    const { call, get, run } = lab();
    call('PUT', '/merge_requests/1', { title: 'Draft: Round totals' });
    expect(get('/-/merge_requests/1').merge.status).toBe('draft_status');
    call('PUT', '/merge_requests/1', { title: 'Round totals' });
    run('echo "export const total = 0;" > src/total.js; git commit -qam clash; git push -q');
    expect(get('/-/merge_requests/1').merge.status).toBe('conflict');
    expect(call('PUT', '/merge_requests/1/merge')).toMatchObject({ status: 422 });
  });
});

describe('environments, protected refs and variables', () => {
  const pushed = () => {
    const l = lab();
    l.run('git commit -q --allow-empty -m "Release 1"; git push -q');
    l.sleep();
    return l;
  };

  it('plays a manual job, records deployments and rolls back', () => {
    const { get, call, sleep, run } = pushed();
    const waiting = get('/-/pipelines').pipelines[0];
    expect(waiting).toMatchObject({ badge: 'passed', latest: true });
    const job = waiting.stages[1].jobs.find((j: any) => j.name === 'deploy_production');
    expect(job).toMatchObject({ status: 'manual', playable: true });
    expect(call('POST', `/jobs/${job.id}/play`).ok).toBe(true);
    expect(call('POST', `/jobs/${job.id}/play`)).toMatchObject({ ok: false, status: 400 });
    sleep();
    run('git commit -q --allow-empty -m "Release 2"; git push -q');
    sleep();
    run('glab ci trigger deploy_production');
    sleep();
    const envs = get('/-/environments').environments;
    expect(envs.map((e: any) => [e.name, e.count, e.latest.title])).toEqual([['staging', 2, 'Release 2'], ['production', 2, 'Release 2']]);
    expect(envs[0].url).toBe('https://staging.acme.example');
    const prod = envs[1];
    const [now, before] = get(`/-/environments/${prod.id}`).deployments;
    expect([now.latest, before.latest, before.canRedeploy]).toEqual([true, false, true]);
    expect(call('POST', `/jobs/${before.jobId}/retry`).ok).toBe(true);
    sleep();
    expect(get(`/-/environments/${prod.id}`).deployments[0]).toMatchObject({ title: 'Release 1', latest: true });
  });

  it('gives protected variables to protected branches only, wildcards included', () => {
    const { get, call, sleep, run } = lab();
    run('git switch -qc release/1.5; git push -q -u origin release/1.5');
    sleep();
    const job = () => get('/-/pipelines').pipelines[0].stages[1].jobs[0];
    call('POST', `/jobs/${job().id}/play`);
    sleep();
    expect(job().status).toBe('failed');
    expect(get(`/-/pipelines`).pipelines[0].badge).toBe('warning');
    expect(call('POST', '/protected_branches', { name: 'release/*' }).ok).toBe(true);
    expect(call('POST', '/protected_branches', { name: 'release/*' })).toMatchObject({ status: 409 });
    expect(get('/-/settings/repository').protected[1]).toMatchObject({ name: 'release/*', matches: ['release/1.5'] });
    call('POST', `/jobs/${job().id}/retry`);
    sleep();
    expect(job().status).toBe('success');
  });

  it('the gitlabProject check reads settings and deployments', () => {
    const { state, call, get, sleep } = pushed();
    const ok = (c: object) => evaluateCi({ type: 'gitlabProject', repo: REPO, ...c }, state);
    expect(ok({ variable: { key: 'DEPLOY_TOKEN', protected: true, masked: true, file: false } })).toBe(true);
    expect(ok({ variable: { key: 'NOPE' } })).toBe(false);
    expect(ok({ protectedBranches: ['main'], unprotectedBranches: ['release/1.5'], pipelinesMustSucceed: false })).toBe(true);
    call('POST', '/protected_branches', { name: '*' });
    expect(ok({ unprotectedBranches: ['release/1.5'] })).toBe(false);
    expect(ok({ environment: { name: 'production' } })).toBe(false);
    call('POST', `/jobs/${get('/-/pipelines').pipelines[0].stages[1].jobs[1].id}/play`);
    expect(ok({ environment: { name: 'production' } })).toBe(false);
    sleep();
    expect(ok({ environment: { name: 'production', file: 'package.json', regex: '"1\\.0\\.0"' } })).toBe(true);
    expect(ok({ environment: { name: 'production', minDeployments: 2 } })).toBe(false);
    expect(describeCi({ type: 'gitlabProject', repo: REPO, variable: { key: 'KUBECONFIG', protected: true, file: true }, pipelinesMustSucceed: true })).toBe('the GitLab project should have the CI/CD variable `KUBECONFIG` protected, of type File, "Pipelines must succeed" on');
    expect(describeCi({ type: 'pullRequest', repo: REPO, number: 1, checks: 'pass' })).toBe('merge request !1 should be open, pipeline passing');
  });

  it('checks variables as GitLab does', () => {
    const { get, call, run } = lab();
    const bad = call('POST', '/variables', { key: 'SHORT', value: 'abc', masked: true });
    expect(bad).toMatchObject({ ok: false, status: 400, data: { message: { value: ['is invalid'] } } });
    expect(call('POST', '/variables', { key: 'KUBECONFIG', value: 'a\nb\n', variable_type: 'file', protected: true }).status).toBe(201);
    expect(call('POST', '/variables', { key: 'KUBECONFIG', value: 'x' }).data.message).toEqual({ key: ['(KUBECONFIG) has already been taken'] });
    expect(get('/-/settings/ci_cd').variables.find((v: any) => v.key === 'KUBECONFIG')).toMatchObject({ type: 'file', protected: true });
    expect(run('glab variable set MULTI --masked < package.json').out).toContain('{value: [is invalid]}');
  });
});

describe('glab mr and glab api', () => {
  it('creates, views, approves and merges', () => {
    const { run, sleep } = lab();
    expect(run('glab mr list').out).toBe('Showing 1 open merge request on acme/web. (Page 1)\n\n!1\tacme/web!1\tRound totals\t(main) ← (alex/round)\n\n');
    run('git switch -qc docs; echo hi > README.md; git add .; git commit -qm "Add a README"');
    expect(run('glab mr create --fill').out).toContain('add --yes');
    const made = run('glab mr create --fill --yes');
    expect(made.out).toContain('Creating merge request for docs into main in acme/web');
    expect(made.out).toContain('!2 Add a README (docs)\n https://gitlab.com/acme/web/-/merge_requests/2\n');
    expect(run('glab mr create --fill --yes').out).toContain('409 {message: [Another open merge request already exists for this source branch: !2]}');
    expect(run('glab mr approve').out).toBe('- Approving merge request !2\n✓ Approved\n');
    expect(run('glab mr merge').code).toBe(1);
    expect(run('glab mr merge --yes').out).toMatch(/^! Pipeline status: running\n✓ Will auto-merge\n!2 /);
    expect(run('glab mr view').out).toContain('Requires pipeline to succeed');
    sleep();
    expect(run('glab mr view 2').out).toMatch(/^merged • opened by student/);
    expect(run('glab mr merge 2 --yes').out).toContain('already been merged');
    expect(run('glab mr merge 1 --yes').out).toBe('✗ Pipeline status: failed\n✗ Cannot perform merge action\n');
    expect(run('glab mr view 9').out).toContain('404');
  });

  it('talks to the REST API with placeholders and fields', () => {
    const { run, get } = lab();
    expect(run('glab api projects/:id | jq -r .path_with_namespace').out).toBe('acme/web\n');
    expect(run('glab api -X PUT projects/:fullpath -F only_allow_merge_if_pipeline_succeeds=true --silent')).toEqual({ code: 0, out: '' });
    expect(get('/-/settings/merge_requests').mustSucceed).toBe(true);
    const r = run('glab api projects/:fullpath/protected_branches -f name=main');
    expect(r.code).toBe(1);
    expect(r.out).toContain("glab: Protected branch 'main' already exists (HTTP 409)");
    expect(run('glab api projects/:fullpath/merge_requests/1 | jq -r .detailed_merge_status').out).toBe('ci_must_pass\n');
    expect(run('glab api -X POST projects/:fullpath/pipelines/1/cancel').code).toBe(1);
  });
});
