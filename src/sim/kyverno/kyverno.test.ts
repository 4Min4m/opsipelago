import { describe, expect, it } from 'vitest';
import { buildInitialState } from '../../game/initialState';
import '../../game/packs/kube';
import { makeShell } from '../testing';
import { checkPattern, strategicMerge, valueMatches } from './pattern';
import { autogenRules, evaluatePolicy } from './policy';

const write = (path: string, text: string) => `cat > ${path} <<'EOF'\n${text}EOF`;

const REQUIRE_TEAM = (action: string) => `apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata:
  name: require-team-label
spec:
  validationFailureAction: ${action}
  background: true
  rules:
  - name: check-team
    match:
      any:
      - resources:
          kinds: [Pod]
    validate:
      message: "label 'team' is required"
      pattern:
        metadata:
          labels:
            team: "?*"
`;

const NO_LATEST = `apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata:
  name: disallow-latest-tag
spec:
  validationFailureAction: Enforce
  rules:
  - name: require-image-tag
    match:
      any:
      - resources:
          kinds: [Pod]
    validate:
      message: "An image tag is required and must not be latest"
      pattern:
        spec:
          containers:
          - image: "*:* & !*:latest"
`;

const ADD_LIMITS = `apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata:
  name: add-default-resources
spec:
  rules:
  - name: add-memory-request
    match:
      any:
      - resources:
          kinds: [Pod]
    mutate:
      patchStrategicMerge:
        spec:
          containers:
          - (name): "*"
            resources:
              requests:
                +(memory): "64Mi"
`;

const WEB = (labels = 'app: web', image = 'nginx:1.27') => `apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  namespace: shop
spec:
  replicas: 2
  selector:
    matchLabels: {app: web}
  template:
    metadata:
      labels: {${labels}}
    spec:
      containers:
      - name: web
        image: ${image}
`;

function cluster(manifests = 'apiVersion: v1\nkind: Namespace\nmetadata:\n  name: shop\n') {
  const t = makeShell(buildInitialState({ kyverno: true, kubeManifests: manifests } as never));
  t.setup('kubectl rollout status deployment/kyverno-admission-controller -n kyverno');
  return t;
}

describe('Kyverno patterns', () => {
  it('matches values with wildcards, operators and alternatives', () => {
    expect(valueMatches('?*', 'x')).toBe(true);
    expect(valueMatches('?*', '')).toBe(false);
    expect(valueMatches('*:* & !*:latest', 'nginx:1.27')).toBe(true);
    expect(valueMatches('*:* & !*:latest', 'nginx:latest')).toBe(false);
    expect(valueMatches('*:* & !*:latest', 'nginx')).toBe(false);
    expect(valueMatches('<=512Mi', '256Mi')).toBe(true);
    expect(valueMatches('<=512Mi', '1Gi')).toBe(false);
    expect(valueMatches('>0', 2)).toBe(true);
    expect(valueMatches('Always | IfNotPresent', 'IfNotPresent')).toBe(true);
    expect(valueMatches(false, false)).toBe(true);
  });

  it('reports the path of the first mismatch and honours anchors', () => {
    expect(checkPattern({ metadata: { labels: { team: '?*' } } }, { metadata: { name: 'x' } })).toEqual({ fail: '/metadata/labels/team/' });
    const pods = { spec: { containers: [{ name: 'a', image: 'a:1' }, { name: 'b', image: 'b:latest' }] } };
    expect(checkPattern({ spec: { containers: [{ image: '!*:latest' }] } }, pods)).toEqual({ fail: '/spec/containers/1/image/' });
    // =(key): only when present.
    expect(checkPattern({ spec: { '=(hostNetwork)': false } }, { spec: {} })).toEqual({ ok: true });
    expect(checkPattern({ spec: { '=(hostNetwork)': false } }, { spec: { hostNetwork: true } })).toEqual({ fail: '/spec/hostNetwork/' });
    // (key): a condition that skips when it does not hold.
    expect(checkPattern({ metadata: { '(name)': 'db-*', labels: { tier: 'data' } } }, { metadata: { name: 'web' } })).toEqual({ skip: true, global: false });
    // X(key): must be absent.
    expect(checkPattern({ spec: { 'X(hostPID)': 'null' } }, { spec: { hostPID: true } })).toEqual({ fail: '/spec/hostPID/' });
    // ^(key): at least one element.
    expect(checkPattern({ spec: { '^(containers)': [{ name: 'sidecar' }] } }, pods)).toEqual({ fail: '/spec/containers/' });
  });

  it('merges patches with add-if-absent anchors and conditions on list elements', () => {
    const pod = { spec: { containers: [{ name: 'a' }, { name: 'b', resources: { requests: { memory: '1Gi' } } }] } };
    const out = strategicMerge({ spec: { containers: [{ '(name)': '*', resources: { requests: { '+(memory)': '64Mi' } } }] } }, pod);
    expect(out.spec.containers.map((c: { resources: { requests: { memory: string } } }) => c.resources.requests.memory)).toEqual(['64Mi', '1Gi']);
    expect(strategicMerge({ metadata: { labels: { '+(team)': 'unknown' } } }, { metadata: { labels: { team: 'shop' } } }).metadata.labels.team).toBe('shop');
    expect(strategicMerge({ metadata: { '(name)': 'db', labels: { x: '1' } } }, { metadata: { name: 'web' } })).toBeUndefined();
  });

  it('writes autogen rules for pod controllers and CronJobs', () => {
    const p = { metadata: { name: 'p' }, spec: { rules: [{ name: 'r', match: { any: [{ resources: { kinds: ['Pod'] } }] }, validate: { pattern: { metadata: { labels: { team: '?*' } } } } }] } };
    const rules = autogenRules(p);
    expect(rules.map((r) => r.name)).toEqual(['autogen-r', 'autogen-cronjob-r']);
    expect(rules[0].match.any[0].resources.kinds).toEqual(['DaemonSet', 'Deployment', 'Job', 'ReplicaSet', 'ReplicationController', 'StatefulSet']);
    expect(rules[1].validate.pattern).toEqual({ spec: { jobTemplate: { spec: { template: { metadata: { labels: { team: '?*' } } } } } } });
    expect(autogenRules({ ...p, metadata: { name: 'p', annotations: { 'pod-policies.kyverno.io/autogen-controllers': 'none' } } })).toEqual([]);
  });

  it('evaluates deny conditions with request variables and excludes', () => {
    const p = {
      kind: 'ClusterPolicy',
      metadata: { name: 'no-default' },
      spec: { rules: [{ name: 'ns', match: { any: [{ resources: { kinds: ['Deployment'] } }] }, exclude: { any: [{ resources: { namespaces: ['dev-*'] } }] }, validate: { message: 'Use a namespace of your own, not {{request.object.metadata.namespace}}', deny: { conditions: { any: [{ key: '{{request.object.metadata.namespace}}', operator: 'Equals', value: 'default' }] } } } }] },
    };
    const dep = (ns: string) => ({ kind: 'Deployment', metadata: { name: 'x', namespace: ns } });
    expect(evaluatePolicy(p, dep('default'), { operation: 'CREATE' })[0]).toMatchObject({ result: 'fail', message: 'Use a namespace of your own, not default' });
    expect(evaluatePolicy(p, dep('shop'), { operation: 'CREATE' })[0]).toMatchObject({ result: 'pass' });
    expect(evaluatePolicy(p, dep('dev-amy'), { operation: 'CREATE' })).toEqual([]);
  });
});

describe('Kyverno on the cluster', () => {
  it('needs its CRDs: no ClusterPolicy kind without Kyverno', () => {
    const t = makeShell(buildInitialState({ kubeManifests: 'apiVersion: v1\nkind: Namespace\nmetadata:\n  name: shop\n' } as never));
    t.setup(write('p.yaml', REQUIRE_TEAM('Audit')));
    const r = t.run('kubectl apply -f p.yaml');
    expect(r.code).toBe(1);
    expect(r.err).toContain('no matches for kind "ClusterPolicy" in version "kyverno.io/v1"');
  });

  it('runs its controllers and lists policies as Ready', () => {
    const t = cluster();
    expect(t.run('kubectl get deploy -n kyverno').out).toMatch(/kyverno-admission-controller\s+1\/1/);
    t.setup(write('p.yaml', REQUIRE_TEAM('Audit')));
    expect(t.run('kubectl apply -f p.yaml').out).toBe('clusterpolicy.kyverno.io/require-team-label created\n');
    const get = t.run('kubectl get cpol').out;
    expect(get).toMatch(/^NAME\s+ADMISSION\s+BACKGROUND\s+READY\s+AGE\s+MESSAGE\n/);
    expect(get).toMatch(/require-team-label\s+true\s+true\s+True\s+\S+\s+Ready/);
    expect(t.run('kubectl get cpol require-team-label -o jsonpath={.status.autogen.rules[0].name}').out).toBe('autogen-check-team');
  });

  it('Audit admits a violation and records it in a PolicyReport with an event', () => {
    const t = cluster(`apiVersion: v1\nkind: Namespace\nmetadata:\n  name: shop\n---\n${WEB()}`);
    t.setup(write('p.yaml', REQUIRE_TEAM('Audit')), 'kubectl apply -f p.yaml', 'sleep 5');
    const polr = t.run('kubectl get polr -n shop').out;
    expect(polr).toMatch(/^NAME\s+KIND\s+NAME\s+PASS\s+FAIL\s+WARN\s+ERROR\s+SKIP\s+AGE\n/);
    expect(polr).toMatch(/Deployment\s+web\s+0\s+1\s+0\s+0\s+0/);
    expect(polr).toMatch(/Pod\s+web-\S+\s+0\s+1/);
    expect(polr).not.toContain('ReplicaSet');
    const msg = t.run(`kubectl get polr -n shop -o jsonpath='{.items[?(@.scope.kind=="Deployment")].results[0].message}'`).out;
    expect(msg).toBe("validation error: label 'team' is required. rule autogen-check-team failed at path /spec/template/metadata/labels/team/");
    expect(t.run('kubectl get events -n shop').out).toContain('policy require-team-label/autogen-check-team fail: validation error');
    // Audit never blocks.
    expect(t.run('kubectl run tmp -n shop --image=nginx:1.27').code).toBe(0);
  });

  it('Enforce blocks a new violation with the webhook message, and a fixed object passes', () => {
    const t = cluster();
    t.setup(write('p.yaml', REQUIRE_TEAM('Enforce')), 'kubectl apply -f p.yaml', write('web.yaml', WEB()));
    const r = t.run('kubectl apply -f web.yaml');
    expect(r.code).toBe(1);
    expect(r.err).toBe(
      'Error from server: error when creating "web.yaml": admission webhook "validate.kyverno.svc-fail" denied the request: \n\nresource Deployment/shop/web was blocked due to the following policies \n\nrequire-team-label:\n  autogen-check-team: \'validation error: label \'\'team\'\' is required. rule autogen-check-team failed at path /spec/template/metadata/labels/team/\'\n',
    );
    t.setup(write('web.yaml', WEB('app: web, team: shop')));
    expect(t.run('kubectl apply -f web.yaml').code).toBe(0);
    expect(t.run('kubectl rollout status deploy/web -n shop').code).toBe(0);
  });

  it('Enforce on a policy added later: existing objects are reported, their new pods are refused', () => {
    const t = cluster(`apiVersion: v1\nkind: Namespace\nmetadata:\n  name: shop\n---\n${WEB()}`);
    t.setup(write('p.yaml', REQUIRE_TEAM('Enforce')), 'kubectl apply -f p.yaml');
    expect(t.run('kubectl get polr -n shop').out).toMatch(/Deployment\s+web\s+0\s+1/);
    // An update that keeps the old violation is allowed (allowExistingViolations).
    expect(t.run('kubectl scale deploy/web -n shop --replicas=3').code).toBe(0);
    t.run('sleep 20');
    const ev = t.run('kubectl get events -n shop').out;
    expect(ev).toContain('FailedCreate');
    expect(ev).toContain('Error creating: admission webhook "validate.kyverno.svc-fail" denied the request');
    // kube-system is in Kyverno's default resource filters.
    expect(t.run('kubectl run probe -n kube-system --image=busybox:1.36 -- sleep 3600').code).toBe(0);
  });

  it('mutates new pods (add-if-absent) before validation', () => {
    const t = cluster();
    t.setup(write('m.yaml', ADD_LIMITS), 'kubectl apply -f m.yaml', write('web.yaml', WEB()), 'kubectl apply -f web.yaml');
    expect(t.run('kubectl get deploy web -n shop -o jsonpath={.spec.template.spec.containers[0].resources.requests.memory}').out).toBe('64Mi');
    t.setup(write('big.yaml', 'apiVersion: v1\nkind: Pod\nmetadata:\n  name: big\n  namespace: shop\nspec:\n  containers:\n  - name: big\n    image: nginx:1.27\n    resources:\n      requests:\n        memory: 1Gi\n'), 'kubectl apply -f big.yaml');
    expect(t.run('kubectl get pod big -n shop -o jsonpath={.spec.containers[0].resources.requests.memory}').out).toBe('1Gi');
  });

  it('kubectl set image is checked too', () => {
    const t = cluster(`apiVersion: v1\nkind: Namespace\nmetadata:\n  name: shop\n---\n${WEB()}`);
    t.setup(write('p.yaml', NO_LATEST), 'kubectl apply -f p.yaml');
    const r = t.run('kubectl set image deploy/web web=nginx:latest -n shop');
    expect(r.code).toBe(1);
    expect(r.err).toContain('error: failed to patch image update to pod template: admission webhook "validate.kyverno.svc-fail" denied the request');
    expect(r.err).toContain('rule autogen-require-image-tag failed at path /spec/template/spec/containers/0/image/');
  });

  it('refuses invalid policies and says what is not simulated', () => {
    const t = cluster();
    t.setup(write('bad.yaml', 'apiVersion: kyverno.io/v1\nkind: ClusterPolicy\nmetadata:\n  name: bad\nspec:\n  validationFailureAction: Block\n  rules:\n  - name: r\n    match:\n      any:\n      - resources:\n          kinds: [Pod]\n    generate:\n      kind: ConfigMap\n'));
    const r = t.run('kubectl apply -f bad.yaml');
    expect(r.code).toBe(1);
    expect(r.err).toContain('spec.validationFailureAction: Unsupported value: "Block"');
    expect(r.err).toContain('spec.rules[0].generate: opsipelago: generate is not simulated');
  });

  it('a namespaced Policy only applies in its namespace', () => {
    const t = cluster('apiVersion: v1\nkind: Namespace\nmetadata:\n  name: shop\n---\napiVersion: v1\nkind: Namespace\nmetadata:\n  name: blog\n');
    t.setup(write('p.yaml', REQUIRE_TEAM('Enforce').replace('kind: ClusterPolicy', 'kind: Policy').replace('name: require-team-label', 'name: require-team-label\n  namespace: shop')), 'kubectl apply -f p.yaml');
    expect(t.run('kubectl get pol -n shop').out).toContain('require-team-label');
    expect(t.run('kubectl run a -n shop --image=nginx:1.27').code).toBe(1);
    expect(t.run('kubectl run a -n blog --image=nginx:1.27').code).toBe(0);
  });
});

describe('kyverno CLI', () => {
  it('kyverno apply fails a pipeline on a violation and passes a fixed file', () => {
    const t = makeShell();
    t.setup(write('p.yaml', REQUIRE_TEAM('Enforce')), write('web.yaml', WEB()));
    const r = t.run('kyverno apply p.yaml --resource web.yaml');
    expect(r.code).toBe(1);
    expect(r.out).toBe(
      "\nApplying 3 policy rule(s) to 1 resource(s)...\n\npolicy require-team-label -> resource shop/Deployment/web failed: \n1. autogen-check-team: validation error: label 'team' is required. rule autogen-check-team failed at path /spec/template/metadata/labels/team/ \n\npass: 0, fail: 1, warn: 0, error: 0, skip: 0 \n",
    );
    t.setup(write('web.yaml', WEB('app: web, team: shop')));
    const ok = t.run('kyverno apply p.yaml --resource web.yaml');
    expect(ok.code).toBe(0);
    expect(ok.out).toContain('pass: 1, fail: 0');
  });

  it('--audit-warn turns Audit failures into warnings; mutations are printed', () => {
    const t = makeShell();
    t.setup(write('p.yaml', REQUIRE_TEAM('Audit')), write('m.yaml', ADD_LIMITS), write('web.yaml', WEB()));
    expect(t.run('kyverno apply p.yaml --resource web.yaml --audit-warn')).toMatchObject({ code: 0 });
    expect(t.run('kyverno apply p.yaml --resource web.yaml --audit-warn').out).toContain('pass: 0, fail: 0, warn: 1');
    const m = t.run('kyverno apply m.yaml --resource web.yaml');
    expect(m.out).toContain('mutate policy add-default-resources applied to shop/Deployment/web:');
    expect(m.out).toContain('memory: 64Mi');
    expect(m.out).toContain('Mutation has been applied successfully.');
  });

  it('error paths', () => {
    const t = makeShell();
    t.setup(write('p.yaml', REQUIRE_TEAM('Audit')));
    expect(t.run('kyverno apply p.yaml')).toMatchObject({ code: 1, err: 'Error: resource file(s) or cluster required\n' });
    expect(t.run('kyverno apply nope.yaml --resource p.yaml')).toMatchObject({ code: 1, err: 'Error: failed to load policies (open nope.yaml: no such file or directory)\n' });
    expect(t.run('kyverno apply')).toMatchObject({ code: 1 });
    expect(t.run('kyverno test .').err).toContain('not simulated');
    expect(t.run('kyverno frob').err).toContain('unknown command "frob"');
    expect(t.run('kyverno version').out).toBe('Version: 1.13.2\n');
  });
});

describe('Kyverno verifyImages', () => {
  const sha = (t: ReturnType<typeof makeShell>, ref: string) => t.run(`cosign triangulate ${ref}`).out.trim().replace(/.*:sha256-/, '').replace(/\.sig$/, '');
  function signed() {
    const t = makeShell(
      buildInitialState({
        kyverno: true,
        registryImages: ['ghcr.io/acme/shop:1.0', 'ghcr.io/acme/shop:1.1'],
        kubeImages: { 'ghcr.io/acme/shop:*': { listen: [8080] } },
      } as never),
    );
    t.setup('kubectl rollout status deployment/kyverno-admission-controller -n kyverno', 'export COSIGN_PASSWORD=x', 'cosign generate-key-pair');
    t.setup(`cosign sign --key cosign.key -y ghcr.io/acme/shop@sha256:${sha(t, 'ghcr.io/acme/shop:1.0')}`);
    const key = t.read('/home/student/cosign.pub').trim().split('\n').map((l) => `              ${l}`).join('\n');
    const policy = (action: string) => `apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata:
  name: verify-signed
spec:
  webhookTimeoutSeconds: 30
  rules:
  - name: check-signature
    match:
      any:
      - resources:
          kinds: [Pod]
    verifyImages:
    - imageReferences: ["ghcr.io/acme/*"]
      failureAction: ${action}
      attestors:
      - entries:
        - keys:
            publicKeys: |-
${key}
`;
    return { t, policy };
  }

  it('admits a signed image and pins it to its digest', () => {
    const { t, policy } = signed();
    t.setup(write('p.yaml', policy('Enforce')), 'kubectl apply -f p.yaml');
    expect(t.run('kubectl get cpol verify-signed -o jsonpath={.status.rulecount.verifyimages}').out).toBe('1');
    expect(t.run('kubectl create deployment shop --image=ghcr.io/acme/shop:1.0').code).toBe(0);
    expect(t.run('kubectl rollout status deploy/shop').code).toBe(0);
    const img = t.run('kubectl get deploy shop -o jsonpath={.spec.template.spec.containers[0].image}').out;
    expect(img).toBe(`ghcr.io/acme/shop:1.0@sha256:${sha(t, 'ghcr.io/acme/shop:1.0')}`);
  });

  it('Enforce refuses an unsigned image from the mutating webhook', () => {
    const { t, policy } = signed();
    t.setup(write('p.yaml', policy('Enforce')), 'kubectl apply -f p.yaml');
    const r = t.run('kubectl run x --image=ghcr.io/acme/shop:1.1');
    expect(r.code).toBe(1);
    expect(r.err).toContain('admission webhook "mutate.kyverno.svc-fail" denied the request');
    expect(r.err).toContain("check-signature: 'failed to verify image ghcr.io/acme/shop:1.1: .attestors[0].entries[0].keys: no signatures found'");
    // Pod controllers get the autogen rule: the Deployment itself is refused.
    const d = t.run('kubectl create deployment shop --image=ghcr.io/acme/shop:1.1');
    expect(d.code).toBe(1);
    expect(d.err).toContain('autogen-check-signature');
    // An image nobody pushed.
    expect(t.run('kubectl run y --image=ghcr.io/acme/shop:9.9').err).toContain('MANIFEST_UNKNOWN');
    // Images outside imageReferences are not checked.
    expect(t.run('kubectl run z --image=nginx:1.27').code).toBe(0);
  });

  it('Audit admits it and reports the failure', () => {
    const { t, policy } = signed();
    t.setup(write('p.yaml', policy('Audit')), 'kubectl apply -f p.yaml');
    expect(t.run('kubectl run x --image=ghcr.io/acme/shop:1.1').code).toBe(0);
    t.setup('sleep 5');
    expect(t.run('kubectl get polr').out).toMatch(/Pod\s+x\s+0\s+1/);
  });

  it('kyverno apply checks signatures in the registry too', () => {
    const { t, policy } = signed();
    t.setup(write('p.yaml', policy('Enforce')), write('pod.yaml', 'apiVersion: v1\nkind: Pod\nmetadata:\n  name: x\nspec:\n  containers:\n  - name: x\n    image: ghcr.io/acme/shop:1.1\n'));
    const r = t.run('kyverno apply p.yaml --resource pod.yaml');
    expect(r.code).toBe(1);
    expect(r.out).toContain('no signatures found');
  });

  it('rejects keyless attestors as not simulated', () => {
    const { t } = signed();
    t.setup(write('k.yaml', 'apiVersion: kyverno.io/v1\nkind: ClusterPolicy\nmetadata:\n  name: k\nspec:\n  rules:\n  - name: r\n    match:\n      any:\n      - resources:\n          kinds: [Pod]\n    verifyImages:\n    - imageReferences: ["*"]\n      attestors:\n      - entries:\n        - keyless:\n            subject: x\n'));
    expect(t.run('kubectl apply -f k.yaml').err).toContain('keyless attestors is not simulated');
  });
});
