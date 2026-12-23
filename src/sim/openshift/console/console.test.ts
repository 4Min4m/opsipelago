import { beforeEach, describe, expect, it } from 'vitest';
import '../../index';
import '../../../game/packs/kube';
import { buildInitialState } from '../../../game/initialState';
import { apiCall, bookmarks, browse, type WebPage } from '../../browser';
import { createShell, type Shell } from '../../core';
import type { InitialStateSpec } from '../../../game/types';
import { deployImageObjects, roleBindingObject, routeObject, type DeployForm } from './forms';

/* eslint-disable @typescript-eslint/no-explicit-any */
const CONSOLE = 'https://console-openshift-console.apps.ocp4.example.com';
const OAUTH = 'https://oauth-openshift.apps.ocp4.example.com';
let sh: Shell;
let at = '';
const start = (spec: InitialStateSpec['openshift'] = {}) => (sh = createShell(buildInitialState({ openshift: spec })));
const run = (cmd: string) => sh.run(cmd).output.map((o) => o.text).join('');
function open(url: string): WebPage & Record<string, any> {
  const r = browse(sh.state, url.startsWith('/') ? CONSOLE + url : url);
  at = r.url;
  if (r.kind !== 'page') throw new Error(`${url}: ${r.kind} ${JSON.stringify(r).slice(0, 300)}`);
  return r.page as WebPage & Record<string, any>;
}
const call = (method: string, path: string, body?: unknown) => apiCall(sh.state, CONSOLE, method, path, body);
function login(user: string, password: string, provider = 'htpasswd_provider') {
  const p = open('/');
  const r = apiCall(sh.state, OAUTH, 'POST', `/login/${encodeURIComponent(provider)}?then=${encodeURIComponent(p.then)}`, { username: user, password });
  return r.ok ? open(OAUTH + (r.data as { then: string }).then) : r;
}
const form = (over: Partial<DeployForm> = {}): DeployForm => ({ namespace: 'shop', image: 'quay.io/redhattraining/hello-world-nginx:v1.0', tag: 'v1.0', ports: [8080], application: 'shop-app', name: 'web', targetPort: '', createRoute: true, hostname: '', path: '', tls: { secure: true, termination: 'edge', insecure: 'Redirect' }, replicas: 1, env: [], ...over });
const post = (objs: any[]) => objs.map((o) => call('POST', `/api/kubernetes/${o.apiVersion.includes('/') ? 'apis' : 'api'}/${o.apiVersion}/namespaces/${o.metadata.namespace}/${o.kind.toLowerCase()}s`, o));
const project = (name: string) => call('POST', '/api/kubernetes/apis/project.openshift.io/v1/projectrequests', { metadata: { name }, displayName: 'The shop' });

beforeEach(() => start());

describe('signing in', () => {
  it('goes to the OAuth server, asks which provider, and comes back with a session', () => {
    expect(bookmarks(sh.state).map((b) => b.url)).toEqual([`${CONSOLE}/`]);
    const p = open('/k8s/cluster/projects');
    expect(p).toMatchObject({ page: 'login', providers: ['kube:admin', 'htpasswd_provider'] });
    expect(at).toContain(`${OAUTH}/login`);
    expect(login('developer', 'nope')).toMatchObject({ ok: false, status: 401, error: 'Invalid login or password. Please try again.' });
    expect(login('developer', 'developer')).toMatchObject({ page: 'list', user: 'developer', projects: [] });
    // A second visit needs no password.
    expect(open('/')).toMatchObject({ user: 'developer' });
  });

  it('keeps kubeadmin apart, warns about it, and forgets it once its secret is gone', () => {
    expect(login('kubeadmin', 'gWmEL-3tkPs-n8XvR-Yd5hC')).toMatchObject({ ok: false });
    expect(login('kubeadmin', 'gWmEL-3tkPs-n8XvR-Yd5hC', 'kube:admin')).toMatchObject({ page: 'overview', temporary: true });
    run('oc login -u admin -p redhatocp https://api.ocp4.example.com:6443');
    run('oc delete secret kubeadmin -n kube-system');
    expect(open('/')).toMatchObject({ page: 'login', providers: ['htpasswd_provider'], provider: 'htpasswd_provider' });
  });

  it('logs out of both servers', () => {
    login('developer', 'developer');
    const r = call('POST', '/api/console/logout');
    expect(open((r.data as { next: string }).next)).toMatchObject({ page: 'login' });
    expect(call('GET', '/api/kubernetes/api/v1/nodes')).toMatchObject({ status: 401 });
  });

  it('hands out a token for the terminal ("Copy login command")', () => {
    login('developer', 'developer');
    expect(open(`${OAUTH}/oauth/token/request`)).toMatchObject({ page: 'token', user: 'developer' });
    const { token, server } = apiCall(sh.state, OAUTH, 'POST', '/oauth/token/display').data as { token: string; server: string };
    expect(run(`oc login --token=${token} --server=${server}`)).toContain('as "developer" using the token provided');
  });

  it('needs its pods: without them the router answers', () => {
    run('oc login -u admin -p redhatocp https://api.ocp4.example.com:6443');
    run('oc scale deployment/console -n openshift-console --replicas=0 && sleep 30');
    expect(browse(sh.state, CONSOLE)).toMatchObject({ kind: 'html', status: 503 });
  });

  it('sends the sign-in code nowhere else', () => {
    login('developer', 'developer');
    expect(browse(sh.state, `${OAUTH}/oauth/authorize?client_id=console&redirect_uri=https://evil.example.com/&response_type=code`)).toMatchObject({ status: 400 });
  });
});

describe('a developer', () => {
  beforeEach(() => void login('developer', 'developer'));

  it('sees no cluster pages', () => {
    const p = open('/k8s/all-namespaces/pods');
    expect(p).toMatchObject({ page: 'restricted', details: 'pods is forbidden: User "developer" cannot list resource "pods" in API group "" at the cluster scope' });
    const labels = p.nav.flatMap((s: any) => s.items.map((i: any) => i.label));
    expect(labels).not.toContain('Nodes');
    expect(labels).not.toContain('Cluster Settings');
    expect(labels).toContain('Routes');
    expect(open('/settings/cluster')).toMatchObject({ page: 'restricted' });
  });

  it('creates a project and deploys an image that answers through its route', () => {
    expect(project('Shop')).toMatchObject({ ok: false, status: 422 });
    expect(project('shop')).toMatchObject({ ok: true });
    expect(project('shop')).toMatchObject({ status: 409 });
    expect(call('POST', '/api/kubernetes/apis/image.openshift.io/v1/namespaces/shop/imagestreamimports', { image: 'quay.io/redhattraining/hello-world-nginx:v1.0' }).data).toMatchObject({ status: { images: [{ ports: [8080] }] } });
    expect(call('POST', '/api/kubernetes/apis/image.openshift.io/v1/namespaces/shop/imagestreamimports', { image: 'quay.io/acme/nope:1' })).toMatchObject({ status: 404 });
    const sent = post(deployImageObjects(form()));
    expect(sent.map((r) => r.status), JSON.stringify(sent)).toEqual([201, 201, 201, 201]);
    run('sleep 30');
    const t = open('/topology/ns/shop');
    expect(t.nodes).toHaveLength(1);
    expect(t.nodes[0]).toMatchObject({ name: 'web', app: 'shop-app', desired: 1, routes: [{ location: 'https://web-shop.apps.ocp4.example.com', ok: true }], pods: [{ status: 'Running', tone: 'ok' }] });
    expect(browse(sh.state, t.nodes[0].routes[0].location)).toMatchObject({ kind: 'html', status: 200 });
    expect(open('/k8s/ns/shop/pods').rows[0].cells[0]).toMatchObject({ text: 'Running', tone: 'ok' });
    const d = open('/k8s/ns/shop/routes/web');
    expect(d.route).toMatchObject({ tls: { termination: 'edge', insecure: 'Redirect' }, status: { text: 'Accepted' }, backends: [{ name: 'web', percent: 100 }] });
  });

  it('is held to the security context constraints', () => {
    project('shop');
    const pod = (extra: object) => ({ apiVersion: 'v1', kind: 'Pod', metadata: { name: 'p', namespace: 'shop' }, spec: { containers: [{ name: 'c', image: 'quay.io/redhattraining/hello-world-nginx:v1.0', ...extra }] } });
    expect(post([pod({ securityContext: { runAsUser: 0 } })])[0]).toMatchObject({ status: 403, error: expect.stringContaining('unable to validate against any security context constraint') });
    expect(post([pod({})])[0].status).toBe(201);
    run('sleep 20');
    expect(open('/k8s/ns/shop/pods/p').fields).toContainEqual(['Security context constraint', 'restricted-v2']);
  });

  it('scales, edits, edits the route and deletes through the API', () => {
    project('shop');
    post(deployImageObjects(form()));
    post(deployImageObjects(form({ name: 'web2', createRoute: false })));
    run('sleep 30');
    const d = open('/k8s/ns/shop/deployments/web');
    expect(d.can).toMatchObject({ scale: true, edit: true, delete: true });
    expect(call('PATCH', `${d.apiPath}/scale`, { spec: { replicas: 3 } }).ok).toBe(true);
    expect(call('PATCH', `${d.apiPath}?patchType=json`, [{ op: 'add', path: '/spec/template/spec/containers/0/env', value: [{ name: 'MODE', value: 'sale' }] }]).ok).toBe(true);
    run('sleep 40');
    const env = open('/k8s/ns/shop/deployments/web/environment');
    expect(env.envs[0].env).toEqual([{ name: 'MODE', value: 'sale' }]);
    expect(env.replicas).toBe(3);
    const f = open('/k8s/ns/shop/routes/web/form');
    const edited = routeObject({ namespace: 'shop', name: 'web', hostname: f.object.spec.host, path: '', targetPort: '8080-tcp', services: [{ name: 'web', weight: 90 }, { name: 'web2', weight: 10 }], tls: { secure: true, termination: 'edge', insecure: 'Redirect' } }, f.object);
    expect(call('PUT', f.apiPath, edited)).toMatchObject({ ok: true });
    expect(open('/k8s/ns/shop/routes/web').route.backends.map((b: any) => b.percent)).toEqual([90, 10]);
    // Taking the second Service out again takes it out on the server too.
    const now = open('/k8s/ns/shop/routes/web/form');
    expect(call('PUT', f.apiPath, routeObject({ namespace: 'shop', name: 'web', hostname: now.object.spec.host, path: '', targetPort: '8080-tcp', services: [{ name: 'web', weight: 100 }], tls: { secure: false, termination: '', insecure: '' } }, now.object))).toMatchObject({ ok: true });
    expect(open('/k8s/ns/shop/routes/web').route).toMatchObject({ backends: [{ name: 'web', percent: 100 }], location: 'http://web-shop.apps.ocp4.example.com' });
    expect(call('DELETE', d.apiPath).ok).toBe(true);
    expect(open('/k8s/ns/shop/deployments/web')).toMatchObject({ page: 'not-found' });
    expect(call('DELETE', '/api/kubernetes/apis/project.openshift.io/v1/projects/shop')).toMatchObject({ ok: true });
    run('sleep 30');
    expect(open('/k8s/cluster/projects').rows).toEqual([]);
  });

  it('keeps watching a rollout from another page, and stops when only a crash is left', () => {
    project('shop');
    post(deployImageObjects(form()));
    expect(open('/k8s/ns/shop/routes').progressing).toBe(true);
    run('sleep 60');
    expect(open('/k8s/ns/shop/routes').progressing).toBe(false);
    call('PATCH', '/api/kubernetes/apis/apps/v1/namespaces/shop/deployments/web?patchType=json', [{ op: 'add', path: '/spec/template/spec/containers/0/env', value: [{ name: 'A', value: 'b' }] }]);
    expect(open('/k8s/ns/shop/secrets').progressing).toBe(true);
    run('sleep 60');
    expect(open('/k8s/ns/shop/secrets').progressing).toBe(false);
  });

  it('gives a colleague a role in the project, and no more', () => {
    project('shop');
    expect(open('/k8s/ns/shop/rolebindings/~new')).toMatchObject({ page: 'binding-form', mayCluster: false });
    const o = roleBindingObject({ name: 'admin-view', namespace: 'shop', role: 'view', roleKind: 'ClusterRole', subjectKind: 'User', subject: 'support' });
    expect(post([o])[0]).toMatchObject({ status: 201 });
    expect(run('oc login -u admin -p redhatocp https://api.ocp4.example.com:6443; oc auth can-i get pods -n shop --as=support')).toContain('yes');
  });
});

describe('a cluster administrator', () => {
  beforeEach(() => void login('admin', 'redhatocp'));

  it('sees the cluster: overview, operators, nodes, users', () => {
    expect(open('/')).toMatchObject({ page: 'overview', status: [{ tone: 'ok' }, { tone: 'ok' }, { tone: 'ok' }] });
    expect(open('/settings/cluster')).toMatchObject({ version: '4.22.3' });
    expect(open('/settings/cluster/clusteroperators').rows.length).toBeGreaterThan(20);
    expect(open('/k8s/cluster/nodes').rows).toHaveLength(5);
    expect(open('/k8s/cluster/users').rows.map((r: any) => r.name)).toContain('admin');
    const p = open('/k8s/cluster/projects');
    expect(p.rows).toEqual([]);
    expect(p.hidden).toBeGreaterThan(10);
    expect(open('/k8s/cluster/projects?platform=1').rows.length).toBe(p.hidden);
  });

  it('opens every page of the menu, and says what is not simulated', () => {
    for (const { to } of open('/').nav.flatMap((s: any) => s.items)) expect(['not-found', 'restricted'], to).not.toContain(open(to).page);
    expect(open('/catalog').page).toBe('not-here');
    expect(open('/nonsense').page).toBe('not-found');
  });

  it('every tab of the resources opens', () => {
    for (const path of ['/k8s/ns/openshift-console/deployments/console', '/k8s/cluster/nodes/worker-0', '/k8s/cluster/projects/openshift-console']) {
      const d = open(path);
      expect(d.page, path).toBe('detail');
      for (const t of d.tabs) expect(open(`${path}/${t}`)).toMatchObject({ page: 'detail', tab: t });
    }
  });
});
