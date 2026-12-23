import { describe, expect, it } from 'vitest';
import { makeShell } from '../testing';
import { clusterSpec, createKubeState } from './cluster';
import { addCluster } from './contexts';
import { violations } from './podsecurity';

const ETCD = '--endpoints=https://127.0.0.1:2379 --cacert=/etc/kubernetes/pki/etcd/ca.crt --cert=/etc/kubernetes/pki/etcd/server.crt --key=/etc/kubernetes/pki/etcd/server.key';
const M = '/etc/kubernetes/manifests/kube-apiserver.yaml';

function cluster() {
  const t = makeShell();
  addCluster(t.state, createKubeState(t.state.clock, clusterSpec('cluster1', 1, 100)));
  t.setup('ssh cluster1-controlplane true 2>/dev/null', 'ssh cluster1-node1 true 2>/dev/null');
  return t;
}
const cp = (c: string) => `ssh cluster1-controlplane '${c}'`;
const node = (c: string) => `ssh cluster1-node1 '${c}'`;

const SAFE = `apiVersion: v1
kind: Pod
metadata: {name: safe, namespace: secure}
spec:
  securityContext: {runAsNonRoot: true, runAsUser: 1000, seccompProfile: {type: RuntimeDefault}}
  containers:
  - name: app
    image: nginx:1.27
    securityContext: {allowPrivilegeEscalation: false, capabilities: {drop: [ALL]}}`;

describe('Pod Security Admission', () => {
  it('the standards', () => {
    expect(violations({ containers: [{ name: 'a' }] }, 'baseline')).toEqual([]);
    expect(violations({ hostPID: true, containers: [{ name: 'a', securityContext: { capabilities: { add: ['NET_ADMIN'] } }, ports: [{ containerPort: 80, hostPort: 8080 }] }] }, 'baseline')).toEqual([
      'host namespaces (hostPID=true)',
      'non-default capabilities (container "a" must not include "NET_ADMIN" in securityContext.capabilities.add)',
      'hostPort (container "a" uses hostPort 8080)',
    ]);
    const r = violations({ containers: [{ name: 'a' }, { name: 'b' }], volumes: [{ name: 'd', hostPath: { path: '/' } }] }, 'restricted');
    expect(r[0]).toBe('hostPath volumes (volume "d")');
    expect(r).toContain('restricted volume types (volume "d" uses restricted volume type "hostPath")');
    expect(r).toContain('allowPrivilegeEscalation != false (containers "a", "b" must set securityContext.allowPrivilegeEscalation=false)');
    expect(r).toContain('runAsNonRoot != true (pod or containers "a", "b" must set securityContext.runAsNonRoot=true)');
  });

  it('enforce rejects pods, warns on workloads, and their pods fail to be created', () => {
    const t = makeShell();
    t.setup('kubectl create ns secure', 'kubectl label ns secure pod-security.kubernetes.io/enforce=restricted');
    const run = t.run('kubectl -n secure run web --image=nginx:1.27');
    expect(run.code).toBe(1);
    expect(run.err).toMatch(/^Error from server \(Forbidden\): pods "web" is forbidden: violates PodSecurity "restricted:latest": allowPrivilegeEscalation != false/);
    const dep = t.run('kubectl -n secure create deployment api --image=nginx:1.27');
    expect(dep.out).toBe('deployment.apps/api created\n');
    expect(dep.err).toContain('Warning: would violate PodSecurity "restricted:latest"');
    t.setup('sleep 5');
    expect(t.run('kubectl -n secure describe rs').out).toContain('FailedCreate');
    expect(t.run(`kubectl apply -f - <<'EOF'\n${SAFE}\nEOF`).out).toBe('pod/safe created\n');
  });

  it('warn admits the pod with a warning; baseline catches privileged pods', () => {
    const t = makeShell();
    t.setup('kubectl create ns legacy', 'kubectl label ns legacy pod-security.kubernetes.io/enforce=baseline pod-security.kubernetes.io/warn=restricted');
    const r = t.run('kubectl -n legacy run plain --image=nginx:1.27');
    expect(r.out).toBe('pod/plain created\n');
    expect(r.err).toContain('Warning: would violate PodSecurity "restricted:latest"');
    const doc = 'apiVersion: v1\nkind: Pod\nmetadata: {name: priv, namespace: legacy}\nspec:\n  containers:\n  - {name: a, image: "nginx:1.27", securityContext: {privileged: true}}';
    expect(t.run(`kubectl apply -f - <<'EOF'\n${doc}\nEOF`).err).toContain('violates PodSecurity "baseline:latest": privileged (container "a" must not set securityContext.privileged=true)');
  });

  it('labelling a namespace warns about existing pods; --dry-run=server changes nothing', () => {
    const t = makeShell();
    t.setup('kubectl create ns prod', 'kubectl -n prod create deployment web --image=nginx:1.27 --replicas=2', `kubectl apply -f - <<'EOF'\n${SAFE.replace('namespace: secure', 'namespace: prod')}\nEOF`, 'sleep 5');
    const dry = t.run('kubectl label --dry-run=server ns prod pod-security.kubernetes.io/enforce=restricted');
    expect(dry.out).toBe('namespace/prod labeled (server dry run)\n');
    expect(dry.err).toMatch(/^Warning: existing pods in namespace "prod" violate the new PodSecurity enforce level "restricted:latest"\nWarning: web-\S+ \(and 1 other pod\): allowPrivilegeEscalation != false, unrestricted capabilities, runAsNonRoot != true, seccompProfile\n$/);
    expect(t.run('kubectl get ns prod --show-labels').out).not.toContain('enforce');
    // Baseline: the plain pods are fine, so no warning.
    expect(t.run('kubectl label ns prod pod-security.kubernetes.io/enforce=baseline')).toMatchObject({ out: 'namespace/prod labeled\n', err: '' });
    expect(t.run('kubectl label ns prod pod-security.kubernetes.io/enforce=restricted --overwrite').err).toContain('violate the new PodSecurity enforce level');
    // The pods keep running: enforcement applies when a pod is created.
    expect(t.run('kubectl -n prod get pods').out.match(/Running/g)).toHaveLength(3);
    expect(t.run('kubectl label --dry-run=maybe ns prod a=b')).toMatchObject({ code: 1, err: expect.stringContaining('Invalid dry-run value (maybe)') });
  });
});

describe('the kubelet before a container starts', () => {
  it('runAsNonRoot with an image that runs as root', () => {
    const t = makeShell();
    const doc = (user: string) => `apiVersion: v1\nkind: Pod\nmetadata: {name: p${user.length}}\nspec:\n  securityContext: {runAsNonRoot: true${user}}\n  containers: [{name: app, image: "nginx:1.27"}]`;
    t.setup(`kubectl apply -f - <<'EOF'\n${doc('')}\nEOF`, `kubectl apply -f - <<'EOF'\n${doc(', runAsUser: 101')}\nEOF`, 'sleep 10');
    expect(t.run('kubectl get pod p0').out).toContain('CreateContainerConfigError');
    expect(t.run('kubectl describe pod p0').out).toContain('Error: container has runAsNonRoot and image will run as root');
    expect(t.run('kubectl get pod p16').out).toContain('Running');
    // exec runs as the effective user: runAsUser, else the image's user, else root
    expect(t.run('kubectl exec p16 -- id').out).toBe('uid=101 gid=0(root) groups=0(root)\n');
    expect(t.run('kubectl exec p16 -- whoami')).toMatchObject({ err: 'whoami: cannot find name for user ID 101\ncommand terminated with exit code 1\n', code: 1 });
    t.setup('kubectl run b --image=docker.io/bitnami/nginx:1.27.2-debian-12-r2', 'kubectl run r --image=nginx:1.27', 'sleep 10');
    expect(t.run('kubectl exec b -- id').out).toBe('uid=1001 gid=0(root) groups=0(root)\n');
    expect(t.run('kubectl exec r -- id').out).toBe('uid=0(root) gid=0(root) groups=0(root)\n');
  });

  it('AppArmor: a Localhost profile must be loaded on the node', () => {
    const t = cluster();
    const pod = 'apiVersion: v1\nkind: Pod\nmetadata: {name: guarded}\nspec:\n  nodeName: cluster1-node1\n  securityContext: {appArmorProfile: {type: Localhost, localhostProfile: k8s-deny-write}}\n  containers: [{name: app, image: "nginx:1.27"}]';
    t.setup(`kubectl apply -f - <<'EOF'\n${pod}\nEOF`, 'sleep 10');
    expect(t.run('kubectl get pod guarded').out).toContain('CreateContainerError');
    expect(t.run('kubectl describe pod guarded').out).toContain('apparmor profile not found k8s-deny-write');
    t.setup(node(`printf "#include <tunables/global>\\nprofile k8s-deny-write flags=(attach_disconnected) {\\n  file,\\n  deny /** w,\\n}\\n" | sudo tee /etc/apparmor.d/k8s-deny-write > /dev/null`));
    expect(t.run(node('apparmor_parser /etc/apparmor.d/k8s-deny-write')).err).toContain('Permission denied');
    t.setup(node('sudo apparmor_parser -q /etc/apparmor.d/k8s-deny-write'));
    expect(t.run(node('sudo aa-status')).out).toContain('   k8s-deny-write\n');
    t.setup('sleep 40');
    expect(t.run('kubectl get pod guarded').out).toContain('Running');
  });
});

describe('API server audit logging and encryption at rest', () => {
  it('audit: the policy must be mounted; then matching requests are logged', () => {
    const t = cluster();
    t.setup(
      cp('sudo mkdir -p /etc/kubernetes/audit && printf "apiVersion: audit.k8s.io/v1\\nkind: Policy\\nrules:\\n- level: Metadata\\n  resources:\\n  - group: \\"\\"\\n    resources: [secrets]\\n- level: None\\n" | sudo tee /etc/kubernetes/audit/policy.yaml >/dev/null'),
      cp(`sudo sed -i "/- --tls-private-key-file/a\\    - --audit-log-path=/var/log/kubernetes/audit/audit.log" ${M}`),
      cp(`sudo sed -i "/- --tls-private-key-file/a\\    - --audit-policy-file=/etc/kubernetes/audit/policy.yaml" ${M}`),
      'sleep 30',
    );
    expect(t.run('kubectl get nodes').err).toContain('was refused');
    t.setup(
      cp(`sudo sed -i "/^    volumeMounts:/a\\    - {mountPath: /etc/kubernetes/audit, name: audit, readOnly: true}" ${M}`),
      cp(`sudo sed -i "/^    volumeMounts:/a\\    - {mountPath: /var/log/kubernetes/audit, name: audit-log}" ${M}`),
      cp(`sudo sed -i "/^  volumes:/a\\  - {hostPath: {path: /etc/kubernetes/audit, type: DirectoryOrCreate}, name: audit}" ${M}`),
      cp(`sudo sed -i "/^  volumes:/a\\  - {hostPath: {path: /var/log/kubernetes/audit, type: DirectoryOrCreate}, name: audit-log}" ${M}`),
      'sleep 30',
      'kubectl create secret generic s1 --from-literal=a=b',
      'kubectl get pods -A',
    );
    const log = t.run(cp('sudo cat /var/log/kubernetes/audit/audit.log')).out.trim().split('\n').map((l) => JSON.parse(l));
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ kind: 'Event', level: 'Metadata', verb: 'create', requestURI: '/api/v1/namespaces/default/secrets', objectRef: { resource: 'secrets', namespace: 'default' } });
  });

  it('encryption: bad keys stop the API server; new Secrets are encrypted; replace re-encrypts old ones', () => {
    const t = cluster();
    const enc = (key: string) => cp(`printf "apiVersion: apiserver.config.k8s.io/v1\\nkind: EncryptionConfiguration\\nresources:\\n- resources: [secrets]\\n  providers:\\n  - aescbc:\\n      keys:\\n      - name: key1\\n        secret: ${key}\\n  - identity: {}\\n" | sudo tee /etc/kubernetes/pki/enc.yaml >/dev/null`);
    t.setup('kubectl create secret generic old --from-literal=k=v', enc('c2hvcnQ='), cp(`sudo sed -i "/- --tls-private-key-file/a\\    - --encryption-provider-config=/etc/kubernetes/pki/enc.yaml" ${M}`), 'sleep 30');
    expect(t.run('kubectl get secrets').err).toContain('was refused');
    const id = t.run(cp('sudo crictl ps -a --name kube-apiserver')).out.split('\n')[1].split(/\s+/)[0];
    expect(t.run(cp(`sudo crictl logs ${id}`)).out).toContain('secret is not of the expected length, got 5, expected one of [16 24 32]');
    t.setup(enc('MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY='), 'sleep 40', 'kubectl create secret generic new --from-literal=k=v');
    expect(t.run(cp(`sudo etcdctl get /registry/secrets/default/new ${ETCD}`)).out).toMatch(/^\/registry\/secrets\/default\/new\nk8s:enc:aescbc:v1:key1:/);
    expect(t.run(cp(`sudo etcdctl get /registry/secrets/default/old ${ETCD}`)).out).not.toContain('k8s:enc');
    expect(t.run('kubectl get secrets -o json | kubectl replace -f -').out).toContain('secret/old replaced');
    expect(t.run(cp(`sudo etcdctl get /registry/secrets/default/old ${ETCD}`)).out).toContain('k8s:enc:aescbc:v1:key1:');
    expect(t.run('kubectl get secret old -o jsonpath={.data.k} | base64 -d').out).toBe('v');
  });

  it('kubectl replace: needs an existing object, honours resourceVersion, --force recreates', () => {
    const t = makeShell();
    t.setup('kubectl create configmap c --from-literal=a=1', 'kubectl get cm c -o yaml > c.yaml', "sed -i 's/a: \"1\"/a: \"2\"/' c.yaml");
    expect(t.run('kubectl replace -f c.yaml').out).toBe('configmap/c replaced\n');
    expect(t.run('kubectl get cm c -o jsonpath={.data.a}').out).toBe('2');
    expect(t.run('kubectl replace -f c.yaml').err).toContain('Operation cannot be fulfilled on configmaps "c": the object has been modified');
    expect(t.run('kubectl replace --force -f c.yaml').out).toBe('configmap/c deleted\nconfigmap/c replaced\n');
    t.setup('kubectl delete cm c');
    expect(t.run('kubectl replace -f c.yaml').err).toBe('Error from server (NotFound): error when replacing "c.yaml": configmaps "c" not found\n');
  });
});
