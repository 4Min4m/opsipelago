import { describe, expect, it } from 'vitest';
import '../../../game/packs/all';
import { buildInitialState } from '../../../game/initialState';
import { findPreset } from '../../../game/sandboxPresets';
import { apiCall, bookmarks, browse } from '../../browser';
import { createShell } from '../../index';

const UI = 'http://jenkins.lab:8080/';

/* eslint-disable @typescript-eslint/no-explicit-any */
function lab() {
  const state = buildInitialState(findPreset('jenkins').spec);
  const sh = createShell(state);
  const page = (url: string) => {
    const r = browse(state, new URL(url, UI).toString());
    if (r.kind !== 'page') throw new Error(`not a page: ${JSON.stringify(r).slice(0, 300)}`);
    return { ...(r.page as Record<string, any>), at: new URL(r.url).pathname + new URL(r.url).search } as Record<string, any>;
  };
  let crumb: string | undefined;
  const call = (method: string, path: string, body?: unknown, withCrumb = true) =>
    apiCall(state, UI, method, path, body, withCrumb && crumb ? { 'Jenkins-Crumb': crumb } : undefined) as { ok: boolean; status: number; data: any; error?: string };
  const signIn = (user = 'admin', password = 'lab-password') => {
    const r = call('POST', '/j_spring_security_check', { j_username: user, j_password: password, from: '/' });
    if (r.ok) crumb = page('/').crumb;
    return r;
  };
  return { state, sh, page, call, signIn };
}

describe('the Jenkins web console', () => {
  it('is bookmarked, sends a visitor to sign in and shows the lab login until the password changes', () => {
    const l = lab();
    expect(bookmarks(l.state).find((b) => b.app === 'jenkins')?.url).toBe(UI);
    const login = l.page('/job/deploy/');
    expect(login).toMatchObject({ app: 'jenkins', page: 'login', at: '/login?from=%2Fjob%2Fdeploy', labLogin: { user: 'admin', password: 'lab-password' } });
    expect(l.signIn('admin', 'nope')).toMatchObject({ ok: false, status: 401, error: 'Invalid username or password' });
    expect(l.signIn().ok).toBe(true);
    const d = l.page('/');
    expect(d).toMatchObject({ page: 'dashboard', user: { name: 'admin', admin: true } });
    expect(d.crumb).toMatch(/^[0-9a-f]{20,}/);
    expect(d.jobs.map((j: any) => [j.name, j.type])).toEqual([
      ['deploy', 'pipeline'],
      ['shop', 'multibranch'],
    ]);
    expect(d.executors).toEqual([expect.objectContaining({ name: 'Built-In Node', executors: 0 }), expect.objectContaining({ name: 'agent-1', executors: 2, online: true })]);
    // curl still gets HTML and the REST API is unchanged.
    expect(l.sh.run(`curl -s -o /dev/null -w '%{http_code}' ${UI}`).output.map((o) => o.text).join('')).toBe('403');
  });

  it('runs a parameterised build: crumb required, stage view, console with the secret masked', () => {
    const l = lab();
    l.signIn();
    const params = l.page('/job/deploy/build?delay=0sec');
    expect(params.page).toBe('build-params');
    expect(params.params.map((p: any) => p.name)).toEqual(['ENV', 'VERSION']);
    expect(l.call('POST', '/job/deploy/buildWithParameters?ENV=prod&VERSION=1.4.2', undefined, false)).toMatchObject({ ok: false, status: 403, error: 'No valid crumb was included in the request' });
    const r = l.call('POST', '/job/deploy/buildWithParameters?ENV=prod&VERSION=1.4.2');
    expect(r).toMatchObject({ ok: true, status: 201 });
    l.sh.run('sleep 120');
    const job = l.page('/job/deploy/');
    expect(job.page).toBe('job');
    expect(job.stageView.stages).toEqual(['Deploy']);
    expect(job.stageView.rows[0].cells[0].status).toBe('SUCCESS');
    const n = job.builds[0].number;
    const build = l.page(`/job/deploy/${n}/`);
    expect(build).toMatchObject({ page: 'build', build: { number: n, result: 'SUCCESS' } });
    const con = l.page(`/job/deploy/${n}/console`);
    const text = con.lines.join('\n');
    expect(text).toContain('Deploying shop:1.4.2 to prod with token ****');
    expect(text).not.toContain('dpl_7f3a9c2e5b81d046');
    expect(l.page('/job/deploy/lastBuild/').at).toBe(`/job/deploy/${n}/`);
  });

  it('shows the multibranch project, its scan log and a branch job', () => {
    const l = lab();
    l.signIn();
    const mb = l.page('/job/shop/');
    expect(mb.page).toBe('multibranch');
    expect(mb.branches.map((b: any) => b.name)).toContain('main');
    expect(l.page('/job/shop/indexing/').page).toBe('indexing');
    const main = l.page('/job/shop/job/main/');
    expect(main).toMatchObject({ page: 'job', job: { branchOf: 'shop' } });
    expect(main.crumbs.map((c: any) => c.label)).toEqual(['shop', 'main']);
  });

  it('creates and configures a pipeline, disables it and deletes it', () => {
    const l = lab();
    l.signIn();
    expect(l.call('POST', '/createItem', { name: 'nightly', mode: 'pipeline' })).toMatchObject({ ok: true, data: { redirect: expect.stringContaining('/job/nightly/configure') } });
    expect(l.call('POST', '/createItem', { name: 'nightly', mode: 'pipeline' })).toMatchObject({ ok: false, error: expect.stringContaining('already exists') });
    const script = "pipeline {\n  agent any\n  stages {\n    stage('Hi') { steps { echo 'hi' } }\n  }\n}\n";
    expect(l.call('POST', '/job/nightly/configSubmit', { description: 'Nightly', disabled: false, pushTrigger: false, definition: { kind: 'script', script } }).ok).toBe(true);
    expect(l.page('/job/nightly/configure')).toMatchObject({ page: 'configure', job: { description: 'Nightly', definition: { kind: 'script', script } } });
    expect(l.call('POST', '/job/nightly/disable').ok).toBe(true);
    expect(l.page('/job/nightly/').job.disabled).toBe(true);
    expect(l.call('POST', '/job/nightly/doDelete').ok).toBe(true);
    expect(l.page('/').jobs.map((j: any) => j.name)).not.toContain('nightly');
  });

  it('takes an agent offline, relabels it and manages credentials without showing secrets', () => {
    const l = lab();
    l.signIn();
    expect(l.call('POST', '/computer/agent-1/toggleOffline', { offlineMessage: 'disk full' }).ok).toBe(true);
    expect(l.page('/computer/agent-1/').node).toMatchObject({ online: false, offlineReason: 'Disconnected by admin : disk full' });
    expect(l.call('POST', '/computer/agent-1/configSubmit', { labels: 'linux node docker', executors: 3 }).ok).toBe(true);
    expect(l.page('/computer/agent-1/').node).toMatchObject({ labels: ['linux', 'node', 'docker'], executors: 3 });
    const base = '/manage/credentials/store/system/domain/_/';
    expect(l.page(base).credentials.map((c: any) => c.id)).toEqual(['deploy-token']);
    expect(JSON.stringify(l.page(base))).not.toContain('dpl_7f3a9c2e5b81d046');
    expect(l.call('POST', `${base}createCredentials`, { kind: 'usernamePassword', id: 'registry', username: 'ci', password: 'pw-1', description: 'Registry' }).ok).toBe(true);
    expect(l.call('POST', `${base}credential/registry/updateSubmit`, { kind: 'usernamePassword', id: 'registry', username: 'ci-bot', password: '', description: 'Registry' }).ok).toBe(true);
    expect(l.state.jenkins!.credentials.registry).toMatchObject({ username: 'ci-bot', password: 'pw-1' });
    expect(l.call('POST', `${base}credential/registry/doDelete`).ok).toBe(true);
    expect(l.state.jenkins!.credentials.registry).toBeUndefined();
  });

  it('keeps Manage Jenkins for admins and ends the session on log out', () => {
    const l = lab();
    l.state.jenkins!.users.dev = { password: 'dev-pass', admin: false, tokens: {} };
    l.signIn('dev', 'dev-pass');
    expect(l.page('/').user).toMatchObject({ name: 'dev', admin: false });
    expect(l.page('/manage/').page).toBe('denied');
    expect(l.call('POST', '/createItem', { name: 'x', mode: 'pipeline' })).toMatchObject({ ok: false, status: 403 });
    expect(l.page('/logout').page).toBe('login');
  });
});
