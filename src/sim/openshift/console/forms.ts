/**
 * What the console's forms send: pure functions from the form's fields to API objects, with the labels and
 * annotations the real console adds. The pages post each object to the Kubernetes API themselves.
 */
type J = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface RouteTls {
  secure: boolean;
  termination: '' | 'edge' | 'passthrough' | 'reencrypt';
  insecure: '' | 'None' | 'Allow' | 'Redirect';
}

export interface DeployForm {
  namespace: string;
  image: string;
  tag: string;
  ports: number[];
  application: string;
  name: string;
  targetPort: string;
  createRoute: boolean;
  hostname: string;
  path: string;
  tls: RouteTls;
  replicas: number;
  env: { name: string; value: string }[];
}

export const GENERATED = { 'openshift.io/generated-by': 'OpenShiftWebConsole' };

/** Name and tag of an image reference: `quay.io/acme/shop:1.0` → shop, 1.0. */
export function imageParts(ref: string): { name: string; tag: string } {
  const last = ref.trim().replace(/@sha256:.*$/, '').split('/').pop() ?? '';
  const [name, tag] = last.split(':');
  return { name: name.toLowerCase().replace(/[^a-z0-9-]+/g, '-'), tag: tag || 'latest' };
}

const tlsSpec = (t: RouteTls): J | undefined => (t.secure ? { termination: t.termination, ...(t.insecure ? { insecureEdgeTerminationPolicy: t.insecure } : {}) } : undefined);

/** "Deploy Image": an ImageStream, a Deployment, a Service and (when ticked) a Route, in the order they are sent. */
export function deployImageObjects(f: DeployForm): J[] {
  const { name, namespace } = f;
  const labels = {
    app: name,
    'app.kubernetes.io/instance': name,
    'app.kubernetes.io/component': name,
    'app.kubernetes.io/name': name,
    'app.openshift.io/runtime': name,
    'app.openshift.io/runtime-version': f.tag,
    ...(f.application ? { 'app.kubernetes.io/part-of': f.application } : {}),
  };
  const ports = f.ports.length ? f.ports : [Number(f.targetPort) || 8080];
  const target = Number(f.targetPort) || ports[0];
  if (!ports.includes(target)) ports.push(target);
  const out: J[] = [
    { apiVersion: 'image.openshift.io/v1', kind: 'ImageStream', metadata: { name, namespace, labels, annotations: GENERATED }, spec: { lookupPolicy: { local: false }, tags: [{ name: f.tag, annotations: { ...GENERATED, 'openshift.io/imported-from': f.image }, from: { kind: 'DockerImage', name: f.image }, importPolicy: { importMode: 'Legacy' }, referencePolicy: { type: 'Local' } }] } },
    {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: { name, namespace, labels, annotations: { ...GENERATED, 'app.openshift.io/route-disabled': 'false', 'alpha.image.policy.openshift.io/resolve-names': '*', 'image.openshift.io/triggers': JSON.stringify([{ from: { kind: 'ImageStreamTag', name: `${name}:${f.tag}`, namespace }, fieldPath: `spec.template.spec.containers[?(@.name=="${name}")].image`, pause: 'false' }]) } },
      spec: {
        replicas: f.replicas,
        selector: { matchLabels: { app: name } },
        template: {
          metadata: { labels: { app: name, deployment: name }, annotations: GENERATED },
          spec: { containers: [{ name, image: f.image, ports: ports.map((p) => ({ containerPort: p, protocol: 'TCP' })), env: f.env.filter((e) => e.name), resources: {} }] },
        },
      },
    },
    { apiVersion: 'v1', kind: 'Service', metadata: { name, namespace, labels, annotations: GENERATED }, spec: { selector: { app: name, deployment: name }, ports: ports.map((p) => ({ port: p, targetPort: p, protocol: 'TCP', name: `${p}-tcp` })) } },
  ];
  if (f.createRoute) out.push(routeObject({ namespace, name, hostname: f.hostname, path: f.path, tls: f.tls, targetPort: `${target}-tcp`, services: [{ name, weight: 100 }], labels, annotations: GENERATED }));
  return out;
}

export interface RouteForm {
  namespace: string;
  name: string;
  hostname: string;
  path: string;
  targetPort: string | number;
  /** The Service first, then the alternate ones. */
  services: { name: string; weight: number }[];
  tls: RouteTls;
  labels?: Record<string, string>;
  annotations?: Record<string, string>;
}

/** "Create Route" (and the Route of "Deploy Image"). `base` = the route being edited: what the form doesn't show stays. */
export function routeObject(f: RouteForm, base?: J): J {
  const [to, ...others] = f.services;
  const tls = tlsSpec(f.tls);
  const spec: J = { ...(base?.spec ?? {}), to: { kind: 'Service', name: to.name, weight: to.weight }, port: { targetPort: f.targetPort } };
  if (f.hostname) spec.host = f.hostname;
  if (f.path) spec.path = f.path;
  else delete spec.path;
  if (others.length) spec.alternateBackends = others.map((o) => ({ kind: 'Service', name: o.name, weight: o.weight }));
  else delete spec.alternateBackends;
  if (tls) {
    const kept = base?.spec?.tls?.termination === f.tls.termination ? base!.spec.tls : {};
    spec.tls = { ...kept, ...tls };
    if (!f.tls.insecure) delete spec.tls.insecureEdgeTerminationPolicy;
  } else delete spec.tls;
  return { apiVersion: 'route.openshift.io/v1', kind: 'Route', metadata: base?.metadata ?? { name: f.name, namespace: f.namespace, ...(f.labels ? { labels: f.labels } : {}), ...(f.annotations ? { annotations: f.annotations } : {}) }, spec };
}

/** "Create RoleBinding". */
export function roleBindingObject(f: { name: string; namespace?: string; role: string; roleKind: string; subjectKind: string; subject: string; subjectNamespace?: string }): J {
  const rbac = 'rbac.authorization.k8s.io';
  return {
    apiVersion: `${rbac}/v1`,
    kind: f.namespace ? 'RoleBinding' : 'ClusterRoleBinding',
    metadata: { name: f.name, ...(f.namespace ? { namespace: f.namespace } : {}) },
    roleRef: { apiGroup: rbac, kind: f.roleKind, name: f.role },
    subjects: [f.subjectKind === 'ServiceAccount' ? { kind: 'ServiceAccount', name: f.subject, namespace: f.subjectNamespace } : { apiGroup: rbac, kind: f.subjectKind, name: f.subject }],
  };
}

export interface GitForm {
  namespace: string;
  url: string;
  ref: string;
  dir: string;
  /** `docker` = the repository's own Dockerfile; else a builder image stream of the `openshift` project. */
  strategy: 'source' | 'docker';
  builder: string;
  builderTag: string;
  application: string;
  name: string;
  targetPort: string;
  createRoute: boolean;
  tls: RouteTls;
  env: { name: string; value: string }[];
  /** Two random strings for the webhooks' secrets. */
  secrets: [string, string];
}

/** The repository's name, as the form suggests it. */
export const repoName = (url: string) => (url.trim().replace(/\/+$/, '').replace(/\.git$/, '').split('/').pop() ?? '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^[^a-z]+|-+$/g, '');

/** "Import from Git" with the BuildConfig build option: the objects in the order the console sends them. */
export function importGitObjects(f: GitForm): J[] {
  const { name, namespace } = f;
  const source = f.strategy === 'source';
  const labels = {
    app: name,
    'app.kubernetes.io/instance': name,
    'app.kubernetes.io/component': name,
    'app.kubernetes.io/name': source ? f.builder : name,
    ...(source ? { 'app.openshift.io/runtime': f.builder, 'app.openshift.io/runtime-version': f.builderTag } : {}),
    ...(f.application ? { 'app.kubernetes.io/part-of': f.application } : {}),
  };
  const annotations = { ...GENERATED, 'app.openshift.io/vcs-uri': f.url, 'app.openshift.io/vcs-ref': f.ref };
  const port = Number(f.targetPort) || 8080;
  const env = f.env.filter((e) => e.name);
  const host = /github\.com/.test(f.url) ? 'github' : /gitlab\.com/.test(f.url) ? 'gitlab' : '';
  const hook = (type: string, i: 0 | 1): J => ({ apiVersion: 'v1', kind: 'Secret', metadata: { name: `${name}-${type}-webhook-secret`, namespace, labels, annotations }, stringData: { WebHookSecretKey: f.secrets[i] }, type: 'Opaque' });
  const out: J[] = [
    { apiVersion: 'image.openshift.io/v1', kind: 'ImageStream', metadata: { name, namespace, labels, annotations } },
    {
      apiVersion: 'build.openshift.io/v1',
      kind: 'BuildConfig',
      metadata: { name, namespace, labels, annotations },
      spec: {
        output: { to: { kind: 'ImageStreamTag', name: `${name}:latest` } },
        source: { ...(f.dir && f.dir !== '/' ? { contextDir: f.dir } : {}), git: { uri: f.url, ...(f.ref ? { ref: f.ref } : {}) }, type: 'Git' },
        strategy: source ? { type: 'Source', sourceStrategy: { env: [], from: { kind: 'ImageStreamTag', name: `${f.builder}:${f.builderTag}`, namespace: 'openshift' } } } : { type: 'Docker', dockerStrategy: { env: [], dockerfilePath: 'Dockerfile' } },
        triggers: [{ type: 'Generic', generic: { secretReference: { name: `${name}-generic-webhook-secret` } } }, ...(host ? [{ type: host === 'github' ? 'GitHub' : 'GitLab', [host]: { secretReference: { name: `${name}-${host}-webhook-secret` } } }] : []), { type: 'ImageChange', imageChange: {} }, { type: 'ConfigChange' }],
      },
    },
    hook('generic', 0),
    ...(host ? [hook(host, 1)] : []),
    {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: { name, namespace, labels, annotations: { ...annotations, 'app.openshift.io/route-disabled': 'false', 'alpha.image.policy.openshift.io/resolve-names': '*', 'image.openshift.io/triggers': JSON.stringify([{ from: { kind: 'ImageStreamTag', name: `${name}:latest`, namespace }, fieldPath: `spec.template.spec.containers[?(@.name=="${name}")].image`, paused: false }]) } },
      spec: {
        replicas: 1,
        selector: { matchLabels: { app: name } },
        template: { metadata: { labels: { app: name, deployment: name } }, spec: { containers: [{ name, image: `${name}:latest`, ports: [{ containerPort: port, protocol: 'TCP' }], env, resources: {} }] } },
      },
    },
    { apiVersion: 'v1', kind: 'Service', metadata: { name, namespace, labels, annotations }, spec: { selector: { app: name, deployment: name }, ports: [{ port, targetPort: port, protocol: 'TCP', name: `${port}-tcp` }] } },
  ];
  if (f.createRoute) out.push(routeObject({ namespace, name, hostname: '', path: '', tls: f.tls, targetPort: `${port}-tcp`, services: [{ name, weight: 100 }], labels, annotations }));
  return out;
}

export interface WorkspaceChoice {
  name: string;
  type: 'EmptyDirectory' | 'PersistentVolumeClaim' | 'VolumeClaimTemplate' | 'ConfigMap' | 'Secret';
  source: string;
}

/** "Start Pipeline". */
export function pipelineRunObject(f: { name: string; namespace: string; pipeline: string; params: { name: string; value: string; array?: boolean }[]; workspaces: WorkspaceChoice[] }): J {
  const space = (w: WorkspaceChoice): J => {
    switch (w.type) {
      case 'PersistentVolumeClaim':
        return { persistentVolumeClaim: { claimName: w.source } };
      case 'VolumeClaimTemplate':
        return { volumeClaimTemplate: { spec: { accessModes: ['ReadWriteOnce'], resources: { requests: { storage: '1Gi' } } } } };
      case 'ConfigMap':
        return { configMap: { name: w.source } };
      case 'Secret':
        return { secret: { secretName: w.source } };
    }
    return { emptyDir: {} };
  };
  return {
    apiVersion: 'tekton.dev/v1',
    kind: 'PipelineRun',
    metadata: { name: f.name, namespace: f.namespace, labels: { 'tekton.dev/pipeline': f.pipeline } },
    spec: {
      pipelineRef: { name: f.pipeline },
      ...(f.params.length ? { params: f.params.map((p) => ({ name: p.name, value: p.array ? p.value.split(',').map((x) => x.trim()) : p.value })) } : {}),
      ...(f.workspaces.length ? { workspaces: f.workspaces.map((w) => ({ name: w.name, ...space(w) })) } : {}),
    },
  };
}

// ------------------------------------------------------------------ installing an operator

export const namespaceObject = (name: string): J => ({ apiVersion: 'v1', kind: 'Namespace', metadata: { name } });

/** The operator group the install form makes: the operator watches its own namespace. */
export const groupObject = (ns: string): J => ({ apiVersion: 'operators.coreos.com/v1', kind: 'OperatorGroup', metadata: { name: `${ns}-group`, namespace: ns }, spec: { targetNamespaces: [ns] } });

/** `startingCSV` is a version of the channel to begin with (left out = the newest). */
export const subscriptionObject = (f: { pkg: string; csv: string; ns: string; channel: string; approval: string; startingCSV?: string }): J => ({
  apiVersion: 'operators.coreos.com/v1alpha1',
  kind: 'Subscription',
  metadata: { name: f.pkg, namespace: f.ns },
  spec: { channel: f.channel, installPlanApproval: f.approval, name: f.pkg, source: 'redhat-operators', sourceNamespace: 'openshift-marketplace', ...(f.startingCSV ? { startingCSV: `${f.csv}.v${f.startingCSV}` } : {}) },
});
