import { describe, expect, it } from 'vitest';
import { makeShell } from '../testing';
import { Vfs } from '../vfs/vfs';
import { nodeRoot } from './nodefs';

const API = `apiVersion: v1
kind: Pod
metadata:
  name: api
  labels: {app: api}
spec:
  containers:
  - name: api
    image: registry.local/api:1.4
`;

function cluster() {
  const t = makeShell();
  t.setup('kubectl get nodes');
  Object.assign(t.state.kube!.images, {
    'registry.local/api:1.4': { listen: [8080], http: { '/healthz': { body: 'ok\n' } }, noShell: true, process: '/app/api --config /etc/api/config.json', files: { '/etc/api/config.json': '{"db_host": "db-primary.prod.svc"}\n' } },
  });
  t.vfs().writeFile('/home/student/api.yaml', API);
  t.setup('kubectl apply -f api.yaml', 'kubectl wait --for=condition=Ready pod/api');
  return t;
}

describe('distroless images', () => {
  it('kubectl exec finds no shell', () => {
    const t = cluster();
    const r = t.run('kubectl exec -it api -- sh');
    expect(r.code).toBe(1);
    expect(r.err).toContain('exec: "sh": executable file not found in $PATH');
    expect(t.run('kubectl exec api -- cat /etc/api/config.json').err).toContain('exec: "cat": executable file not found');
  });
});

describe('kubectl debug: ephemeral containers', () => {
  it('shares the target process namespace and its root under /proc/1/root', () => {
    const t = cluster();
    const r = t.run('kubectl debug -it api --image=busybox:1.37 --target=api');
    expect(r.code).toBe(0);
    expect(r.err).toMatch(/^Defaulting debug container name to debugger-[a-z0-9]{5}\.\nTargeting container "api"\. If you don't see processes from this container it may be because the container runtime doesn't support this feature\.\nIf you don't see a command prompt, try pressing enter\.\n$/);
    expect(t.run('ps aux').out).toContain('/app/api --config /etc/api/config.json');
    expect(t.run('cat /proc/1/root/etc/api/config.json').out).toBe('{"db_host": "db-primary.prod.svc"}\n');
    t.run('exit');
    const name = t.run('kubectl get pod api -o jsonpath={.spec.ephemeralContainers[0].name}').out;
    expect(name).toMatch(/^debugger-/);
    expect(t.run('kubectl get pod api -o jsonpath={.spec.ephemeralContainers[0].targetContainerName}').out).toBe('api');
    expect(t.run('kubectl get pod api -o jsonpath={.status.ephemeralContainerStatuses[0].state.terminated.reason}').out).toBe('Completed');
    // Still running and ready: an ephemeral container doesn't count.
    expect(t.run('kubectl get pod api').out).toMatch(/api\s+1\/1\s+Running\s+0/);
  });

  it('runs a command and keeps its output as the container log', () => {
    const t = cluster();
    expect(t.run('kubectl debug api --image=busybox:1.37 -c probe -- echo hello').code).toBe(0);
    expect(t.run('kubectl logs api -c probe').out).toBe('hello\n');
  });

  it('reports errors like kubectl and the API server', () => {
    const t = cluster();
    expect(t.run('kubectl debug -it api --target=api').err).toBe('error: --image is required for ephemeral containers\n');
    expect(t.run('kubectl debug -it api --image=busybox --target=web').err).toBe('The Pod "api" is invalid: spec.ephemeralContainers[0].targetContainerName: Not found: "web"\n');
    expect(t.run('kubectl debug -it nope --image=busybox').err).toBe('Error from server (NotFound): pods "nope" not found\n');
    expect(t.run('kubectl debug').err).toMatch(/^error: NAME is required for debug/);
    expect(t.run('kubectl debug -t api --image=busybox').err).toBe('error: -i/--stdin is required for containers with -t/--tty=true\n');
    expect(t.run('kubectl debug api --image=busybox --profile=root').err).toBe('error: unknown profile: root\n');
  });
});

const WORKER = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: worker
spec:
  replicas: 1
  selector:
    matchLabels: {app: worker}
  template:
    metadata:
      labels: {app: worker}
    spec:
      containers:
      - name: worker
        image: registry.local/worker:2
        livenessProbe:
          httpGet: {path: /healthz, port: 8080}
        volumeMounts:
        - name: conf
          mountPath: /etc/workers
      volumes:
      - name: conf
        configMap: {name: worker-conf}
---
apiVersion: v1
kind: ConfigMap
metadata:
  name: worker-conf
data:
  config.yaml: "queue: jobs\\n"
`;

describe('kubectl debug --copy-to', () => {
  it('copies a crashing pod with the command replaced by a shell, without probes or labels', () => {
    const t = makeShell();
    t.setup('kubectl get nodes');
    Object.assign(t.state.kube!.images, { 'registry.local/worker:2': { listen: [8080], requireFiles: ['/etc/worker/config.yaml'], http: { '/healthz': { body: 'ok' } } } });
    t.vfs().writeFile('/home/student/w.yaml', WORKER);
    t.setup('kubectl apply -f w.yaml', 'sleep 30');
    const pod = t.run('kubectl get pod -l app=worker -o name').out.trim();
    expect(t.run(`kubectl logs ${pod}`).out).toContain('no such file or directory');
    const r = t.run(`kubectl debug ${pod} -it --copy-to=worker-debug --container=worker -- sh`);
    expect(r.code).toBe(0);
    expect(r.err).toBe("If you don't see a command prompt, try pressing enter.\n");
    expect(t.run('ls /etc/workers').out).toBe('config.yaml\n');
    t.run('exit');
    expect(t.run('kubectl get pod worker-debug -o jsonpath={.spec.containers[0].command}').out).toBe('["sh"]');
    expect(t.run('kubectl get pod worker-debug -o jsonpath={.spec.containers[0].livenessProbe}').out).toBe('');
    expect(t.run('kubectl get pod worker-debug -o jsonpath={.metadata.labels}').out).toBe('');
    expect(t.run('kubectl get pod worker-debug -o jsonpath={.spec.shareProcessNamespace}').out).toBe('true');
    expect(t.run('kubectl get pod worker-debug').out).toMatch(/worker-debug\s+1\/1\s+Running/);
    // kubectl cp out of the copy.
    const cp = t.run('kubectl cp worker-debug:/etc/workers/config.yaml ./config.yaml');
    expect(cp.err).toBe("tar: removing leading '/' from member names\n");
    expect(t.read('/home/student/config.yaml')).toBe('queue: jobs\n');
    expect(t.run('kubectl debug worker-debug --copy-to=worker-debug --image=busybox').err).toBe('Error from server (AlreadyExists): pods "worker-debug" already exists\n');
  });

  it('adds a debug container that shares the processes', () => {
    const t = cluster();
    const r = t.run('kubectl debug api -it --copy-to=api-debug --image=busybox:1.37 --share-processes');
    expect(r.err).toMatch(/^Defaulting debug container name to debugger-[a-z0-9]{5}\.\nIf you don't see a command prompt, try pressing enter\.\n$/);
    t.run('exit');
    expect(t.run('kubectl get pod api-debug -o jsonpath={.spec.containers[*].name}').out).toMatch(/^api debugger-/);
    expect(t.run('kubectl get pod api-debug').out).toMatch(/api-debug\s+2\/2\s+Running/);
  });

  it('refuses kinds other than pods and nodes', () => {
    const t = cluster();
    t.setup('kubectl create deployment web --image=nginx');
    expect(t.run('kubectl debug deploy/web --image=busybox').err).toBe('error: "apps/v1, Kind=Deployment" not supported by debug\n');
  });
});

describe('kubectl debug node/…', () => {
  it("runs a pod on the node with the node's files at /host", () => {
    const t = cluster();
    const r = t.run('kubectl debug node/opsipelago-worker -it --image=busybox:1.37');
    expect(r.err).toMatch(/^Creating debugging pod node-debugger-opsipelago-worker-[a-z0-9]{5} with container debugger on node opsipelago-worker\.\nIf you don't see a command prompt, try pressing enter\.\n$/);
    expect(t.run('cat /host/etc/hostname').out).toBe('opsipelago-worker\n');
    expect(t.run('grep maxPods /host/var/lib/kubelet/config.yaml').out).toBe('maxPods: 110\n');
    expect(t.run('ps aux').out).toContain('/usr/bin/kubelet');
    t.run('echo "10.0.0.5 registry.lab" >> /host/etc/hosts');
    t.run('exit');
    const pod = t.run('kubectl get pods -o name').out.split('\n').find((l) => l.includes('node-debugger'))!;
    expect(t.run(`kubectl get ${pod} -o jsonpath={.spec.hostPID}`).out).toBe('true');
    // Written through to the node.
    const hosts = new Vfs(nodeRoot(t.state, t.state.kube!, 'opsipelago-worker', t.state.clock), { name: 'root', groups: ['root'] }).readFile('/etc/hosts');
    expect(hosts).toContain('10.0.0.5 registry.lab');
    expect(t.run('kubectl debug node/nope -it --image=busybox').err).toBe('Error from server (NotFound): nodes "nope" not found\n');
  });

  it("a private registry resolves only through the node's /etc/hosts", () => {
    const t = makeShell();
    t.setup('kubectl get nodes');
    const ks = t.state.kube!;
    ks.registryHosts = { 'registry.lab': '172.18.0.50' };
    ks.images['registry.lab/team/app:1'] = { listen: [8080] };
    new Vfs(nodeRoot(t.state, ks, 'opsipelago-worker', t.state.clock), { name: 'root', groups: ['root'] }).writeFile('/etc/hosts', '127.0.0.1 localhost\n172.18.0.50 registry.lab\n');
    const pod = (name: string, node: string) => `apiVersion: v1\nkind: Pod\nmetadata: {name: ${name}}\nspec:\n  nodeName: ${node}\n  containers:\n  - {name: app, image: registry.lab/team/app:1}\n`;
    t.vfs().writeFile('/home/student/p.yaml', pod('a', 'opsipelago-worker') + '---\n' + pod('b', 'opsipelago-worker2'));
    t.setup('kubectl apply -f p.yaml', 'sleep 20');
    expect(t.run('kubectl get pod a').out).toMatch(/a\s+1\/1\s+Running/);
    expect(t.run('kubectl get pod b').out).toMatch(/b\s+0\/1\s+(ImagePullBackOff|ErrImagePull)/);
    expect(t.run('kubectl describe pod b').out).toContain('dial tcp: lookup registry.lab on 172.18.0.1:53: no such host');
    // Fix the node, delete the pod: it pulls.
    t.setup('kubectl debug node/opsipelago-worker2 -it --image=busybox:1.37');
    t.run('echo "172.18.0.50 registry.lab" >> /host/etc/hosts');
    t.run('exit');
    t.vfs().writeFile('/home/student/b.yaml', pod('b', 'opsipelago-worker2'));
    t.setup('kubectl delete pod b', 'kubectl apply -f b.yaml', 'sleep 20');
    expect(t.run('kubectl get pod b').out).toMatch(/b\s+1\/1\s+Running/);
  });
});

describe('kubectl cp', () => {
  it('copies into a container and refuses images without tar', () => {
    const t = makeShell();
    t.setup('kubectl get nodes', 'kubectl run web --image=nginx', 'kubectl wait --for=condition=Ready pod/web');
    t.vfs().writeFile('/home/student/index.html', '<h1>hi</h1>\n');
    expect(t.run('kubectl cp index.html web:/usr/share/nginx/html/index.html').code).toBe(0);
    expect(t.run('kubectl exec web -- cat /usr/share/nginx/html/index.html').out).toBe('<h1>hi</h1>\n');
    expect(t.run('kubectl cp missing.txt web:/tmp/x').err).toBe("error: missing.txt doesn't exist in local filesystem\n");
    expect(t.run('kubectl cp web:/nope ./x').err).toBe("tar: removing leading '/' from member names\ntar: nope: Cannot stat: No such file or directory\ntar: Exiting with failure status due to previous errors\n");
    expect(t.run('kubectl cp a b').err).toMatch(/^error: one of src or dest must be a local file specification/);
    const d = cluster();
    expect(d.run('kubectl cp api:/etc/api/config.json ./c.json').err).toContain('exec: "tar": executable file not found');
  });
});

describe('kubectl explain', () => {
  it('prints a kind, a field and a recursive tree', () => {
    const t = makeShell();
    t.setup('kubectl get nodes');
    const top = t.run('kubectl explain deploy').out;
    expect(top).toMatch(/^GROUP:      apps\nKIND:       Deployment\nVERSION:    v1\n\nDESCRIPTION:\n    Deployment enables declarative updates for Pods and ReplicaSets\.\n    \nFIELDS:\n  apiVersion\t<string>\n/);
    const probe = t.run('kubectl explain pod.spec.containers.livenessProbe.httpGet').out;
    expect(probe).toContain('FIELD: httpGet <HTTPGetAction>\n');
    expect(probe).toContain('  port\t<IntOrString> -required-\n');
    const rec = t.run('kubectl explain pod.spec.containers --recursive').out;
    expect(rec).toContain('  livenessProbe\t<Probe>\n    exec\t<ExecAction>\n      command\t<[]string>\n');
    expect(t.run('kubectl explain pod.spec.terminationGracePeriodSeconds').out).toContain('FIELD: terminationGracePeriodSeconds <integer>\n');
    expect(t.run('kubectl explain pod.spec.nope').err).toBe('error: field "nope" does not exist\n');
    expect(t.run('kubectl explain nothing').err).toBe('error: the server doesn\'t have a resource type "nothing"\n');
  });
});

describe('kubectl diff', () => {
  it('shows what apply would change and exits 1, then 0', () => {
    const t = makeShell();
    t.setup('kubectl get nodes', 'kubectl create deployment web --image=nginx:1.27 --replicas=3 --dry-run=client -o yaml > web.yaml', 'kubectl apply -f web.yaml');
    expect(t.run('kubectl diff -f web.yaml')).toEqual({ out: '', err: '', code: 0 });
    t.setup("sed -i 's/replicas: 3/replicas: 5/' web.yaml");
    const r = t.run('kubectl diff -f web.yaml');
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/^diff -u -N \/tmp\/LIVE-\d+\/apps\.v1\.Deployment\.default\.web \/tmp\/MERGED-\d+\/apps\.v1\.Deployment\.default\.web\n--- /);
    expect(r.out).toContain('\n-  replicas: 3\n+  replicas: 5\n');
    // Nothing was changed.
    expect(t.run('kubectl get deploy web -o jsonpath={.spec.replicas}').out).toBe('3');
    expect(t.run('kubectl diff').err).toMatch(/^error: must specify one of -f and -k/);
  });
});
