import { describe, expect, it } from 'vitest';
import { buildInitialState } from '../../game/initialState';
import { apiCall, bookmarks, browse } from '../browser';
import { createShell } from '../index';

const HOME = 'http://localhost:8080/';
const INSTALL = ['helm repo add headlamp https://kubernetes-sigs.github.io/headlamp/', 'helm install my-headlamp headlamp/headlamp --namespace kube-system', 'sleep 30'];

function headlamp(extra: string[] = []) {
  const state = buildInitialState({
    kubeManifests: `apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  namespace: default
spec:
  replicas: 2
  selector:
    matchLabels: {app: web}
  template:
    metadata:
      labels: {app: web}
    spec:
      containers:
      - name: web
        image: nginx:1.27
`,
    setup: [...INSTALL, ...extra],
  });
  const sh = createShell(state);
  const run = (line: string) => {
    const r = sh.run(line);
    return { out: r.output.filter((o) => o.stream === 'stdout').map((o) => o.text).join(''), err: r.output.filter((o) => o.stream === 'stderr').map((o) => o.text).join(''), code: r.exitCode };
  };
  const call = (method: string, path: string, body?: unknown) => apiCall(state, HOME, method, path, body) as { ok: boolean; status: number; data: unknown; error?: string };
  const page = (url: string) => {
    const r = browse(state, url);
    if (r.kind !== 'page') throw new Error(`not a page: ${JSON.stringify(r).slice(0, 300)}`);
    return r.page as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  };
  return { state, run, call, page };
}

describe('kubectl create token and --token', () => {
  it('issues tokens for ServiceAccounts that authenticate as them', () => {
    const t = headlamp();
    expect(t.run('kubectl create token nobody').err).toBe('error: failed to create token: serviceaccounts "nobody" not found\n');
    expect(t.run('kubectl create token').err).toContain('error: accepts 1 arg(s), received 0');
    expect(t.run('kubectl create token my-headlamp -n kube-system --duration=5m').err).toContain('may not specify a duration less than 10 minutes');
    expect(t.run('kubectl create token my-headlamp -n kube-system --duration=soon').err).toBe('error: invalid argument "soon" for "--duration" flag: time: invalid duration "soon"\n');
    const token = t.run('kubectl create token my-headlamp -n kube-system').out.trim();
    expect(token.split('.')).toHaveLength(3);
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    expect(payload.sub).toBe('system:serviceaccount:kube-system:my-headlamp');
    expect(payload.exp - payload.iat).toBe(3600);
    expect(t.run('kubectl --token=bogus get pods').err).toBe('error: You must be logged in to the server (Unauthorized)\n');
    expect(t.run(`kubectl --token=${token} get deploy web`).out).toContain('web');
    // A ServiceAccount with no RBAC can do nothing; a deleted one's tokens stop working.
    t.run('kubectl create sa bare');
    const bare = t.run('kubectl create token bare').out.trim();
    expect(t.run(`kubectl --token ${bare} get pods`).err).toContain('pods is forbidden: User "system:serviceaccount:default:bare" cannot list resource "pods"');
    t.run('kubectl delete sa bare');
    expect(t.run(`kubectl --token ${bare} get pods`).err).toBe('error: You must be logged in to the server (Unauthorized)\n');
    // Tokens expire.
    t.run('sleep 3601');
    expect(t.run(`kubectl --token=${token} get pods`).err).toBe('error: You must be logged in to the server (Unauthorized)\n');
  });

  it('mounts the ServiceAccount token, namespace and CA in containers, unless the pod opts out', () => {
    const t = headlamp(['kubectl create sa bare']);
    const DIR = '/var/run/secrets/kubernetes.io/serviceaccount';
    expect(t.run(`kubectl exec deploy/web -- ls ${DIR}`).out.split(/\s+/).filter(Boolean)).toEqual(['ca.crt', 'namespace', 'token']);
    expect(t.run(`kubectl exec deploy/web -- cat ${DIR}/namespace`).out).toBe('default');
    const token = t.run(`kubectl exec deploy/web -- cat ${DIR}/token`).out.trim();
    expect(t.run(`kubectl exec deploy/web -- cat ${DIR}/token`).out.trim()).toBe(token);
    expect(t.run(`kubectl --token=${token} get pods`).err).toContain('User "system:serviceaccount:default:default" cannot list resource "pods"');
    // The kubelet renews it before it runs out.
    t.run('sleep 3700');
    expect(t.run(`kubectl exec deploy/web -- cat ${DIR}/token`).out.trim()).not.toBe(token);
    t.run(`kubectl patch deployment web -p '{"spec":{"template":{"spec":{"automountServiceAccountToken":false}}}}'`);
    t.run('kubectl rollout status deployment/web');
    expect(t.run(`kubectl exec deploy/web -- cat ${DIR}/token`).err).toContain('No such file or directory');
  });

  it('checks delete on every object of kubectl delete --all', () => {
    const t = headlamp(['kubectl create sa viewer', 'kubectl create rolebinding viewer --clusterrole=view --serviceaccount=default:viewer']);
    const r = t.run('kubectl --as=system:serviceaccount:default:viewer delete pod --all');
    expect(r.code).toBe(1);
    expect(r.err).toContain('cannot delete resource "pods"');
    expect(t.run('kubectl get pods --no-headers | wc -l').out.trim()).toBe('2');
  });
});

describe('Headlamp', () => {
  it('installs from the Helm repo and is reached by port-forward', () => {
    const t = headlamp();
    expect(t.run('kubectl get svc -n kube-system my-headlamp').out).toContain('80/TCP');
    expect(t.run('kubectl get clusterrolebinding my-headlamp-admin -o jsonpath={.roleRef.name}').out).toBe('cluster-admin');
    expect(bookmarks(t.state).some((b) => b.app === 'headlamp')).toBe(false);
    expect(t.run('kubectl port-forward -n kube-system svc/my-headlamp 8080:80').out).toContain('Forwarding from 127.0.0.1:8080 -> 4466');
    expect(bookmarks(t.state).find((b) => b.app === 'headlamp')?.url).toBe(HOME);
    expect(t.run('curl -s localhost:8080/').out).toContain('<title>Headlamp</title>');
    expect(t.run('curl -s localhost:8080/clusters/main/api/v1/pods').out).toContain('"reason":"Unauthorized"');
  });

  it('signs in with a token and shows what the token may see', () => {
    const t = headlamp(['kubectl create sa viewer', 'kubectl create rolebinding viewer --clusterrole=view --serviceaccount=default:viewer', 'kubectl port-forward -n kube-system svc/my-headlamp 8080:80']);
    expect(browse(t.state, HOME).url).toBe('http://localhost:8080/c/main/token');
    expect(t.page(HOME).page).toBe('token');
    expect(t.call('POST', '/clusters/main/set-token', { token: 'nope' }).status).toBe(401);
    const viewer = t.run('kubectl create token viewer').out.trim();
    expect(t.call('POST', '/clusters/main/set-token', { token: viewer }).ok).toBe(true);
    const home = t.page(HOME);
    expect(home.page).toBe('overview');
    expect(home.user).toBe('default:viewer');
    // A namespaced viewer cannot list pods across the cluster or list namespaces...
    expect(home.pods.error).toContain('cannot list resource "pods" in API group "" at the cluster scope');
    expect(home.namespaces).toEqual([]);
    // ...but can, filtered to its namespace.
    const pods = t.page(`${HOME}c/main/pods?namespace=default`);
    expect(pods.rows).toHaveLength(2);
    expect(pods.rows[0].cells[2]).toBe('Running');
    const name = pods.rows[0].name;
    const pod = t.page(`${HOME}c/main/pods/default/${name}`);
    expect(pod.page).toBe('detail');
    expect(pod.containers[0].image).toBe('nginx:1.27');
    expect(pod.can).toMatchObject({ delete: false, edit: false, logs: true });
    const dep = t.page(`${HOME}c/main/deployments/default/web`);
    expect(dep.can.scale).toBe(false);
    expect(dep.pods.rows).toHaveLength(2);
    // The buttons it cannot use are refused by the API server too.
    const del = t.call('DELETE', `/clusters/main/api/v1/namespaces/default/pods/${name}`);
    expect(del.status).toBe(403);
    expect(del.error).toContain('cannot delete resource "pods"');
    // Secrets are not in the view role.
    expect(t.page(`${HOME}c/main/secrets?namespace=default`).error).toContain('cannot list resource "secrets"');
    // Signing out clears the cookie.
    expect(t.call('POST', '/clusters/main/set-token', { token: '' }).ok).toBe(true);
    expect(t.page(HOME).page).toBe('token');
  });

  it('acts as the admin token: scale, restart, delete, edit', () => {
    const t = headlamp(['kubectl port-forward -n kube-system svc/my-headlamp 8080:80']);
    const admin = t.run('kubectl create token my-headlamp -n kube-system').out.trim();
    expect(t.call('POST', '/clusters/main/set-token', { token: admin }).ok).toBe(true);
    const home = t.page(HOME);
    expect(home.nodes).toEqual({ total: 3, ready: 3 });
    expect(home.namespaces).toContain('kube-system');
    expect(t.page(`${HOME}c/main/nodes`).rows).toHaveLength(3);
    const dep = t.page(`${HOME}c/main/deployments/default/web`);
    expect(dep.can).toMatchObject({ scale: true, restart: true, edit: true, delete: true });
    expect(t.call('PATCH', '/clusters/main/apis/apps/v1/namespaces/default/deployments/web/scale', { spec: { replicas: 4 } }).ok).toBe(true);
    t.run('sleep 20');
    expect(t.run('kubectl get deploy web -o jsonpath={.status.readyReplicas}').out).toBe('4');
    // Restart = a patch of the template's restartedAt annotation, as kubectl rollout restart does.
    const restart = t.call('PATCH', '/clusters/main/apis/apps/v1/namespaces/default/deployments/web', { spec: { template: { metadata: { annotations: { 'kubectl.kubernetes.io/restartedAt': '2026-11-03T09:10:00Z' } } } } });
    expect(restart.ok).toBe(true);
    expect(t.run('kubectl rollout history deploy/web').out).toContain('2 ');
    // Edit: PUT the whole object back.
    const obj = (t.call('GET', '/clusters/main/apis/apps/v1/namespaces/default/deployments/web').data as { metadata: { labels?: Record<string, string> } });
    obj.metadata.labels = { ...(obj.metadata.labels ?? {}), team: 'shop' };
    expect(t.call('PUT', '/clusters/main/apis/apps/v1/namespaces/default/deployments/web', obj).ok).toBe(true);
    expect(t.run('kubectl get deploy web -o jsonpath={.metadata.labels.team}').out).toBe('shop');
    // Logs come back as text.
    t.run('sleep 30');
    const pod = t.page(`${HOME}c/main/pods?namespace=default`).rows[0].name;
    const logs = t.call('GET', `/clusters/main/api/v1/namespaces/default/pods/${pod}/log?container=web&tailLines=100`);
    expect(String(logs.data)).toContain('Configuration complete; ready for start up');
    expect(t.call('DELETE', `/clusters/main/api/v1/namespaces/default/pods/${pod}`).ok).toBe(true);
    expect(t.run(`kubectl get pod ${pod} -o jsonpath={.metadata.deletionTimestamp}`).out).not.toBe('');
    // Errors from kubectl's validation come back as Status objects.
    const bad = t.call('PATCH', '/clusters/main/apis/apps/v1/namespaces/default/deployments/web/scale', { spec: { replicas: -1 } });
    expect(bad.status).toBe(422);
    expect(t.call('GET', '/clusters/main/api/v1/namespaces/default/pods/nope').status).toBe(404);
  });

  it('answers curl with a bearer token, like the API server behind it', () => {
    const t = headlamp(['kubectl port-forward -n kube-system svc/my-headlamp 8080:80']);
    t.run('T=$(kubectl create token my-headlamp -n kube-system)');
    expect(t.run('curl -s -H "Authorization: Bearer $T" localhost:8080/clusters/main/apis/apps/v1/namespaces/default/deployments | jq -r ".items[].metadata.name"').out).toBe('web\n');
    expect(t.run('curl -s -H "Authorization: Bearer $T" localhost:8080/clusters/main/api/v1/namespaces/default/frobs').out).toContain('"code":404');
    const ssar = t.run(`curl -s -X POST -H "Authorization: Bearer $T" -d '{"spec":{"resourceAttributes":{"verb":"delete","resource":"pods","namespace":"default"}}}' localhost:8080/clusters/main/apis/authorization.k8s.io/v1/selfsubjectaccessreviews | jq .status.allowed`);
    expect(ssar.out).toBe('true\n');
  });

  it('stops answering when its pod is gone', () => {
    const t = headlamp(['kubectl port-forward -n kube-system svc/my-headlamp 8080:80']);
    t.run('kubectl scale deploy my-headlamp -n kube-system --replicas=0');
    t.run('sleep 40');
    expect(browse(t.state, HOME).kind).toBe('error');
  });
});
