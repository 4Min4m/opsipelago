/**
 * An OpenShift 4.22 cluster on the kube core: three control-plane nodes and two workers, the platform's
 * namespaces and operators, the default roles and security context constraints. `installOpenShift` makes it the
 * workstation's cluster and leaves the installer's `auth/` directory.
 */
import { createKubeState, getObj, iso, listObjs, newMeta, putObj, removeObj } from '../kube/cluster';
import type { ClusterSpec, J, KObj, KubeState } from '../kube/types';
import type { SimState } from '../state';
import { Vfs } from '../vfs/vfs';
import { knowRelease, release, PUBLIC_IMAGES } from './images';
import { annotateProject, projectsOf, syncProjects } from './projects';
import { DEFAULT_SCCS, defaultScc } from './sccdefs';
import { apiServer, appsDomain, OCP_VERSION, type OpenShiftState } from './types';
import { installMachineConfigs, MCO_CRDS } from './admin/machineconfig';
import { machineConfigController } from './admin/pools';
import { installOlm, OLM_CRDS, olmController, seedOperator, type OperatorSeed } from './admin/olm';
import { finishControlPlane, releaseEntry } from './admin/upgrade';
import { minorOf, releaseImage, releaseOf } from './admin/versions';
import { CRDS } from './kinds';
import { BUILD_CRDS, syncTags } from './build/kinds';
import { TEKTON_CRDS } from './tekton/kinds';
import { installPipelines, PIPELINE_IMAGES } from './tekton/platform';
import { BUILDER_IMAGES, installSamples } from './build/samples';
import { hashPassword } from './htpasswd';
import { issueToken, loadProviders, signIn, userOfToken } from './auth';
import { contextName, writeFile } from './kubeconfig';
import { QUOTA_CRDS } from './selfservice/clusterquota';
import { TEMPLATE_CRDS } from './selfservice/templates';
import { installProjectConfig, PROJECT_CONFIG_CRDS } from './selfservice/projectrequest';

const node = (name: string, n: number, controlPlane: boolean) => ({ name, ip: `192.168.50.${n}`, cidr: `10.${n < 25 ? 128 + n - 20 : 131 + n - 30}.0.0/23`, controlPlane });

export const OCP_NODES: ClusterSpec = {
  name: 'ocp4',
  flavor: 'openshift',
  nodes: [node('master-0', 20, true), node('master-1', 21, true), node('master-2', 22, true), node('worker-0', 30, false), node('worker-1', 31, false)],
};

export const isOpenShift = (ks: KubeState | undefined): ks is KubeState & { openshift: OpenShiftState } => !!ks?.openshift;

// ------------------------------------------------------------------ platform workloads

interface Platform {
  ns: string;
  name: string;
  image: string;
  replicas?: number;
  /** On the control plane, on the workers, or everywhere (a DaemonSet). */
  on: 'masters' | 'workers' | 'all';
  labels?: Record<string, string>;
  /** Never two on one node (they use the node's own ports), and never all away at once. */
  spread?: boolean;
}

const PLATFORM: Platform[] = [
  { ns: 'openshift-apiserver', name: 'apiserver', image: 'openshift-apiserver', on: 'masters' },
  { ns: 'openshift-authentication', name: 'oauth-openshift', image: 'oauth-server', replicas: 2, on: 'masters', spread: true },
  { ns: 'openshift-authentication-operator', name: 'authentication-operator', image: 'operator', on: 'masters' },
  { ns: 'openshift-cluster-version', name: 'cluster-version-operator', image: 'operator', on: 'masters' },
  { ns: 'openshift-console', name: 'console', image: 'console', replicas: 2, on: 'masters', spread: true },
  { ns: 'openshift-console', name: 'downloads', image: 'cli-artifacts', on: 'masters' },
  { ns: 'openshift-console-operator', name: 'console-operator', image: 'operator', on: 'masters' },
  { ns: 'openshift-image-registry', name: 'image-registry', image: 'docker-registry', on: 'workers' },
  { ns: 'openshift-ingress', name: 'router-default', image: 'haproxy-router', replicas: 2, on: 'workers', spread: true, labels: { 'ingresscontroller.operator.openshift.io/deployment-ingresscontroller': 'default' } },
  { ns: 'openshift-ingress-operator', name: 'ingress-operator', image: 'operator', on: 'masters' },
  { ns: 'openshift-machine-config-operator', name: 'machine-config-operator', image: 'operator', on: 'masters' },
  { ns: 'openshift-machine-config-operator', name: 'machine-config-controller', image: 'operator', on: 'masters' },
  { ns: 'openshift-machine-config-operator', name: 'machine-config-daemon', image: 'operator', on: 'all' },
  { ns: 'openshift-marketplace', name: 'marketplace-operator', image: 'operator', on: 'masters' },
  { ns: 'openshift-monitoring', name: 'metrics-server', image: 'metrics-server', on: 'workers' },
  { ns: 'openshift-monitoring', name: 'prometheus-k8s', image: 'prometheus', on: 'workers' },
  { ns: 'openshift-ovn-kubernetes', name: 'ovnkube-node', image: 'ovn-kubernetes', on: 'all' },
  { ns: 'nfs-client-provisioner', name: 'nfs-client-provisioner', image: 'nfs-provisioner', on: 'workers' },
];

const NAMESPACES = ['openshift', 'openshift-config', 'openshift-config-managed', 'openshift-etcd', 'openshift-infra', 'openshift-kube-apiserver', 'openshift-node', 'openshift-operators', 'openshift-pipelines', ...new Set(PLATFORM.map((p) => p.ns))];

const OPERATORS = ['authentication', 'baremetal', 'cloud-controller-manager', 'cloud-credential', 'cluster-autoscaler', 'config-operator', 'console', 'control-plane-machine-set', 'csi-snapshot-controller', 'dns', 'etcd', 'image-registry', 'ingress', 'insights', 'kube-apiserver', 'kube-controller-manager', 'kube-scheduler', 'kube-storage-version-migrator', 'machine-api', 'machine-approver', 'machine-config', 'marketplace', 'monitoring', 'network', 'node-tuning', 'olm', 'openshift-apiserver', 'openshift-controller-manager', 'openshift-samples', 'operator-lifecycle-manager', 'operator-lifecycle-manager-catalog', 'operator-lifecycle-manager-packageserver', 'service-ca', 'storage'];

const MASTER_TAINT = 'node-role.kubernetes.io/master';

const container = (name: string, image: string): J => ({ name, image, imagePullPolicy: 'IfNotPresent', resources: { requests: { cpu: '10m', memory: '50Mi' } }, terminationMessagePath: '/dev/termination-log', terminationMessagePolicy: 'FallbackToLogsOnError' });

/** A budget for the two pods of a spread workload: a drain takes one, and waits for its replacement before the other. */
const budget = (ks: KubeState, t0: number, p: Platform): KObj => ({ apiVersion: 'policy/v1', kind: 'PodDisruptionBudget', metadata: newMeta(ks, t0, p.name, p.ns, {}), spec: { maxUnavailable: 1, selector: { matchLabels: p.labels ?? { app: p.name } } } });

function workload(ks: KubeState, t0: number, p: Platform, version: string): KObj {
  const labels = p.labels ?? { app: p.name };
  const all = p.on === 'all';
  return {
    apiVersion: 'apps/v1',
    kind: all ? 'DaemonSet' : 'Deployment',
    metadata: newMeta(ks, t0, p.name, p.ns, { labels, generation: 1, ...(all ? {} : { annotations: { 'deployment.kubernetes.io/revision': '1' } }) }),
    spec: {
      ...(all ? { updateStrategy: { type: 'RollingUpdate', rollingUpdate: { maxUnavailable: 1 } } } : { replicas: p.replicas ?? 1, progressDeadlineSeconds: 600, strategy: { type: 'RollingUpdate', rollingUpdate: p.spread ? { maxSurge: 0, maxUnavailable: 1 } : { maxSurge: '25%', maxUnavailable: '25%' } } }),
      revisionHistoryLimit: 10,
      selector: { matchLabels: labels },
      template: {
        metadata: { labels },
        spec: {
          containers: [container(p.name === 'router-default' ? 'router' : p.name, p.name === 'nfs-client-provisioner' ? release(p.image) : release(p.image, version))],
          ...(p.spread ? { affinity: { podAntiAffinity: { requiredDuringSchedulingIgnoredDuringExecution: [{ labelSelector: { matchLabels: labels }, topologyKey: 'kubernetes.io/hostname' }] } } } : {}),
          dnsPolicy: 'ClusterFirst',
          restartPolicy: 'Always',
          schedulerName: 'default-scheduler',
          securityContext: {},
          terminationGracePeriodSeconds: 30,
          ...(p.on === 'masters' ? { nodeSelector: { [MASTER_TAINT]: '' } } : p.on === 'workers' ? { nodeSelector: { 'node-role.kubernetes.io/worker': '' } } : {}),
          ...(p.on === 'workers' ? {} : { tolerations: [{ operator: 'Exists', effect: 'NoSchedule' }] }),
          priorityClassName: 'system-cluster-critical',
        },
      },
    },
    status: {},
  };
}

function staticPod(ks: KubeState, t0: number, comp: string, nodeName: string, version: string): KObj {
  return {
    apiVersion: 'v1',
    kind: 'Pod',
    metadata: newMeta(ks, t0, `${comp}-${nodeName}`, `openshift-${comp}`, { labels: { app: comp === 'kube-apiserver' ? 'openshift-kube-apiserver' : comp }, annotations: { 'kubernetes.io/config.source': 'file' } }),
    spec: { containers: [container(comp, release(comp, version))], dnsPolicy: 'ClusterFirst', restartPolicy: 'Always', schedulerName: 'default-scheduler', securityContext: {}, terminationGracePeriodSeconds: 30, hostNetwork: true, nodeName, priority: 2000001000, priorityClassName: 'system-node-critical', tolerations: [{ operator: 'Exists' }] },
    status: { phase: 'Pending' },
  };
}

function service(ks: KubeState, t0: number, ns: string, name: string, ip: string, port: number, targetPort: number, selector?: Record<string, string>): KObj {
  return { apiVersion: 'v1', kind: 'Service', metadata: newMeta(ks, t0, name, ns, {}), spec: { clusterIP: ip, clusterIPs: [ip], ports: [{ name: port === 80 ? 'http' : 'https', port, protocol: 'TCP', targetPort }], ...(selector ? { selector } : {}), sessionAffinity: 'None', type: 'ClusterIP' }, status: { loadBalancer: {} } };
}

// ------------------------------------------------------------------ roles

const R = (apiGroups: string[], resources: string[], verbs: string[]) => ({ apiGroups, resources, verbs });
const READ = ['get', 'list', 'watch'];
const WRITE = ['create', 'delete', 'deletecollection', 'get', 'list', 'patch', 'update', 'watch'];
const ROUTES = ['route.openshift.io'];
const BUILDS = ['build.openshift.io'];
const IMAGES = ['image.openshift.io'];
const PIPELINES = R(['tekton.dev'], ['tasks', 'taskruns', 'pipelines', 'pipelineruns'], []);

function roles(ks: KubeState, t0: number): void {
  const add = (name: string, rules: J[]) => {
    const o = getObj(ks, 'ClusterRole', undefined, name);
    if (o) o.rules = [...(o.rules as unknown as J[]), ...rules];
    else putObj(ks, { apiVersion: 'rbac.authorization.k8s.io/v1', kind: 'ClusterRole', metadata: newMeta(ks, t0, name, undefined, {}), rules: rules as unknown as J[] });
  };
  const builder = [
    { ...PIPELINES, verbs: WRITE },
    R(IMAGES, ['imagestreams', 'imagestreamtags', 'imagestreamimages', 'imagestreamimports', 'imagetags', 'imagestreammappings', 'imagestreams/secrets'], WRITE),
    R(IMAGES, ['imagestreams/layers'], ['get', 'update']),
    R(BUILDS, ['buildconfigs', 'buildconfigs/webhooks', 'builds'], WRITE),
    R(BUILDS, ['builds/log'], READ),
    R(BUILDS, ['buildconfigs/instantiate', 'buildconfigs/instantiatebinary', 'builds/clone'], ['create']),
  ];
  const TEMPLATES = ['template.openshift.io'];
  builder.push(R(TEMPLATES, ['templates', 'templateinstances', 'processedtemplates', 'templateconfigs'], WRITE));
  const selfService = [R(TEMPLATES, ['templates', 'templateinstances', 'processedtemplates', 'templateconfigs'], READ), R(['quota.openshift.io'], ['appliedclusterresourcequotas'], READ)];
  add('system:image-puller', [R(IMAGES, ['imagestreams/layers'], ['get'])]);
  add('system:image-pusher', [R(IMAGES, ['imagestreams/layers'], ['get', 'update'])]);
  add('system:image-builder', [R(IMAGES, ['imagestreams/layers'], ['get', 'update']), R(IMAGES, ['imagestreams'], ['create']), R(BUILDS, ['builds/details'], ['update']), R(BUILDS, ['builds'], ['get'])]);
  add('system:deployer', [R([''], ['replicationcontrollers', 'pods'], READ)]);
  add('system:webhook', [R(BUILDS, ['buildconfigs/webhooks'], ['create', 'get'])]);
  add('shared-resource-viewer', [R(IMAGES, ['imagestreams', 'imagestreamtags', 'imagestreamimages'], READ), R(IMAGES, ['imagestreams/layers'], ['get'])]);
  putObj(ks, { apiVersion: 'rbac.authorization.k8s.io/v1', kind: 'RoleBinding', metadata: newMeta(ks, t0, 'shared-resource-viewers', 'openshift', {}), roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'ClusterRole', name: 'shared-resource-viewer' }, subjects: [{ apiGroup: 'rbac.authorization.k8s.io', kind: 'Group', name: 'system:authenticated' }] } as KObj);
  // Everybody may use the tasks OpenShift Pipelines brings (through the cluster resolver) and look at them.
  add('openshift-pipelines-read', [{ ...PIPELINES, resources: ['tasks', 'pipelines'], verbs: READ }]);
  putObj(ks, { apiVersion: 'rbac.authorization.k8s.io/v1', kind: 'RoleBinding', metadata: newMeta(ks, t0, 'openshift-pipelines-read', 'openshift-pipelines', {}), roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'ClusterRole', name: 'openshift-pipelines-read' }, subjects: [{ apiGroup: 'rbac.authorization.k8s.io', kind: 'Group', name: 'system:authenticated' }] } as KObj);
  const OLM = ['operators.coreos.com', 'packages.operators.coreos.com'];
  const olmRead = R(OLM, ['clusterserviceversions', 'catalogsources', 'installplans', 'subscriptions', 'operatorgroups', 'packagemanifests'], READ);
  const olmWrite = R(['operators.coreos.com'], ['subscriptions', 'clusterserviceversions', 'installplans'], ['delete']);
  add('admin', [selfService[1], olmRead, R(['operators.coreos.com'], ['subscriptions'], WRITE), olmWrite, R(ROUTES, ['routes', 'routes/custom-host'], WRITE), ...builder, R(['project.openshift.io'], ['projects'], ['delete', 'get', 'patch', 'update']), R([''], ['serviceaccounts/token'], ['create'])]);
  add('edit', [selfService[1], olmRead, R(ROUTES, ['routes', 'routes/custom-host'], WRITE), ...builder, R(['project.openshift.io'], ['projects'], ['get']), R([''], ['serviceaccounts/token'], ['create'])]);
  add('view', [...selfService, olmRead, { ...PIPELINES, verbs: READ }, R(ROUTES, ['routes'], READ), R(IMAGES, ['imagestreams', 'imagestreamtags', 'imagestreamimages'], READ), R(BUILDS, ['buildconfigs', 'buildconfigs/webhooks', 'builds', 'builds/log'], READ), R(['project.openshift.io'], ['projects'], ['get'])]);
  add('basic-user', [R(['user.openshift.io'], ['users'], ['get']), R(['project.openshift.io'], ['projects'], ['list', 'watch']), R(['storage.k8s.io'], ['storageclasses'], ['get', 'list'])]);
  add('self-provisioner', [R(['project.openshift.io'], ['projectrequests'], ['create'])]);
  add('cluster-status', [{ nonResourceURLs: ['/healthz', '/healthz/', '/readyz', '/version', '/version/*'], verbs: ['get'] }]);
  add('cluster-reader', [R(['*'], ['*'], READ)]);
  for (const s of DEFAULT_SCCS) add(`system:openshift:scc:${s}`, [{ ...R(['security.openshift.io'], ['securitycontextconstraints'], ['use']), resourceNames: [s] }]);
  const bind = (name: string, role: string, groups: string[], users: string[] = [], annotations?: Record<string, string>) =>
    putObj(ks, {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind: 'ClusterRoleBinding',
      metadata: newMeta(ks, t0, name, undefined, annotations ? { annotations } : {}),
      roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'ClusterRole', name: role },
      subjects: [...groups.map((g) => ({ apiGroup: 'rbac.authorization.k8s.io', kind: 'Group', name: g })), ...users.map((u) => ({ apiGroup: 'rbac.authorization.k8s.io', kind: 'User', name: u }))],
    });
  bind('basic-users', 'basic-user', ['system:authenticated']);
  bind('cluster-admins', 'cluster-admin', ['system:cluster-admins'], ['system:admin']);
  bind('cluster-status-binding', 'cluster-status', ['system:authenticated', 'system:unauthenticated']);
  bind('self-provisioners', 'self-provisioner', ['system:authenticated:oauth'], [], { 'rbac.authorization.kubernetes.io/autoupdate': 'true' });
  for (const s of ['restricted-v2', 'restricted-v3']) bind(`system:openshift:scc:${s}`, `system:openshift:scc:${s}`, ['system:authenticated']);
}

// ------------------------------------------------------------------ the cluster

const cond = (type: string, status: string, at: number, message = '', reason = 'AsExpected') => ({ type, status, reason, message, lastTransitionTime: iso(at) });

export function createOpenShift(now: number, version = OCP_VERSION, channel = `stable-${minorOf(version)}`): KubeState {
  const rel = releaseOf(version);
  if (!rel) throw new Error(`openshift.version: ${version} is not a release the simulator knows (admin/versions.ts)`);
  knowRelease(version);
  const ks = createKubeState(now, OCP_NODES, 'ocp4');
  const t0 = ks.lastTick;
  // Take away what only a kind/kubeadm cluster has.
  for (const kind of ['Deployment', 'DaemonSet', 'Pod', 'Service', 'IngressClass', 'StorageClass', 'ConfigMap']) for (const o of listObjs(ks, kind)) removeObj(ks, o);
  for (const n of ['local-path-storage', 'ingress-nginx']) {
    const o = getObj(ks, 'Namespace', undefined, n);
    if (o) removeObj(ks, o);
  }
  for (const n of ['kubeadm:cluster-admins']) {
    const o = getObj(ks, 'ClusterRoleBinding', undefined, n);
    if (o) removeObj(ks, o);
  }
  ks.crds = [...CRDS, ...BUILD_CRDS, ...TEKTON_CRDS, ...MCO_CRDS, ...OLM_CRDS, ...QUOTA_CRDS, ...TEMPLATE_CRDS, ...PROJECT_CONFIG_CRDS];
  ks.openshift = { name: 'ocp4', base: 'example.com', kubeconfig: { contexts: {}, tokens: {} }, tokens: {}, uidBlock: 0, oauth: { providers: [], hash: '' }, mco: { version, rendered: {}, nodes: {}, orig: {} }, components: Object.fromEntries(PLATFORM.filter((p) => p.name !== 'nfs-client-provisioner').map((p) => [`${p.ns}/${p.name}`, p.image])) };
  Object.assign(ks.images, structuredClone({ ...PUBLIC_IMAGES, ...BUILDER_IMAGES, ...PIPELINE_IMAGES }));
  for (const n of listObjs(ks, 'Node')) {
    const spec = OCP_NODES.nodes.find((x) => x.name === n.metadata.name)!;
    const labels = n.metadata.labels!;
    delete labels['ingress-ready'];
    labels['node.openshift.io/os_id'] = 'rhel';
    if (spec.controlPlane) labels[MASTER_TAINT] = '';
    else labels['node-role.kubernetes.io/worker'] = '';
    n.metadata.annotations = { 'machineconfiguration.openshift.io/controlPlaneTopology': 'HighlyAvailable' };
    delete n.spec.providerID;
    delete n.spec.podCIDR;
    delete n.spec.podCIDRs;
    if (spec.controlPlane) n.spec.taints = [{ effect: 'NoSchedule', key: MASTER_TAINT }];
    n.status.capacity = { cpu: '4', 'ephemeral-storage': '104266732Ki', memory: '16374536Ki', pods: '250' };
    n.status.allocatable = { cpu: '3500m', 'ephemeral-storage': '95069439022', memory: '15223560Ki', pods: '250' };
    Object.assign(n.status.nodeInfo, { containerRuntimeVersion: rel.crio, kernelVersion: rel.kernel, kubeProxyVersion: rel.k8s, kubeletVersion: rel.k8s, osImage: `Red Hat Enterprise Linux CoreOS ${rel.coreos} (Plow)` });
  }
  for (const n of NAMESPACES) putObj(ks, { apiVersion: 'v1', kind: 'Namespace', metadata: newMeta(ks, t0, n, undefined, { labels: { 'kubernetes.io/metadata.name': n, 'pod-security.kubernetes.io/enforce': 'privileged' } }), spec: { finalizers: ['kubernetes'] }, status: { phase: 'Active' } });
  for (const n of listObjs(ks, 'Namespace')) annotateProject(ks, n);
  for (const m of OCP_NODES.nodes.filter((x) => x.controlPlane)) for (const c of ['etcd', 'kube-apiserver']) putObj(ks, staticPod(ks, t0, c, m.name, version));
  for (const p of PLATFORM) putObj(ks, workload(ks, t0, p, version));
  for (const p of PLATFORM) if (p.spread) putObj(ks, budget(ks, t0, p));
  for (const n of Object.keys(ks.nodeImages)) ks.nodeImages[n] = [...new Set([...PLATFORM.flatMap((p) => [release(p.image), release(p.image, version)]), release('etcd', version), release('kube-apiserver', version), release('tools'), release('docker-builder')])];
  putObj(ks, service(ks, t0, 'default', 'kubernetes', '172.30.0.1', 443, 6443));
  putObj(ks, { ...service(ks, t0, 'default', 'openshift', '', 80, 80), spec: { externalName: 'kubernetes.default.svc.cluster.local', sessionAffinity: 'None', type: 'ExternalName' } });
  putObj(ks, service(ks, t0, 'openshift-console', 'console', '172.30.118.21', 443, 8443, { app: 'console' }));
  putObj(ks, service(ks, t0, 'openshift-console', 'downloads', '172.30.118.22', 80, 8080, { app: 'downloads' }));
  putObj(ks, service(ks, t0, 'openshift-authentication', 'oauth-openshift', '172.30.7.90', 443, 6443, { app: 'oauth-openshift' }));
  putObj(ks, service(ks, t0, 'openshift-image-registry', 'image-registry', '172.30.41.55', 5000, 5000, { app: 'image-registry' }));
  putObj(ks, {
    apiVersion: 'storage.k8s.io/v1',
    kind: 'StorageClass',
    metadata: newMeta(ks, t0, 'nfs-storage', undefined, { annotations: { 'storageclass.kubernetes.io/is-default-class': 'true' } }),
    parameters: { archiveOnDelete: 'false' },
    provisioner: 'k8s-sigs.io/nfs-subdir-external-provisioner',
    reclaimPolicy: 'Delete',
    volumeBindingMode: 'Immediate',
  } as KObj);
  roles(ks, t0);
  for (const s of DEFAULT_SCCS) {
    const d = defaultScc(s);
    putObj(ks, { ...d, metadata: newMeta(ks, t0, s, undefined, d.metadata) } as KObj);
  }
  putObj(ks, { apiVersion: 'config.openshift.io/v1', kind: 'OAuth', metadata: newMeta(ks, t0, 'cluster', undefined, {}), spec: {} });
  const done = t0 + 38 * 60_000;
  putObj(ks, {
    apiVersion: 'config.openshift.io/v1',
    kind: 'ClusterVersion',
    metadata: newMeta(ks, t0, 'version', undefined, {}),
    spec: { channel, clusterID: '6f0a2c3e-52a7-4d0c-9d3e-0f6b1f0c7a11' },
    status: {
      conditions: [cond('Available', 'True', done, `Done applying ${version}`, ''), cond('Failing', 'False', done, '', ''), cond('Progressing', 'False', done, `Cluster version is ${version}`, ''), cond('ReleaseAccepted', 'True', done, `Payload loaded version="${version}" image="${releaseImage(version)}" architecture="amd64"`, 'PayloadLoaded')],
      desired: releaseEntry(version),
      history: [{ state: 'Completed', startedTime: iso(t0), completionTime: iso(done), version, image: releaseImage(version), verified: false }],
    },
  });
  for (const o of OPERATORS) {
    putObj(ks, {
      apiVersion: 'config.openshift.io/v1',
      kind: 'ClusterOperator',
      metadata: newMeta(ks, t0, o, undefined, {}),
      spec: {},
      status: { conditions: [cond('Available', 'True', done), cond('Progressing', 'False', done), cond('Degraded', 'False', done)], versions: [{ name: 'operator', version }] },
    });
  }
  const route = (ns: string, name: string, svc: string, termination: string, targetPort: string | number): KObj => ({
    apiVersion: 'route.openshift.io/v1',
    kind: 'Route',
    metadata: newMeta(ks, t0, name, ns, { labels: { app: svc } }),
    spec: { host: `${name}-${ns}.${appsDomain(ks.openshift!)}`, port: { targetPort }, tls: { termination, insecureEdgeTerminationPolicy: 'Redirect' }, to: { kind: 'Service', name: svc, weight: 100 }, wildcardPolicy: 'None' },
    status: {},
  });
  putObj(ks, route('openshift-console', 'console', 'console', 'reencrypt', 'https'));
  putObj(ks, route('openshift-console', 'downloads', 'downloads', 'edge', 'http'));
  const oauth = route('openshift-authentication', 'oauth-openshift', 'oauth-openshift', 'passthrough', 6443);
  oauth.spec.host = `oauth-openshift.${appsDomain(ks.openshift)}`;
  putObj(ks, oauth);
  putObj(ks, { apiVersion: 'v1', kind: 'ConfigMap', metadata: newMeta(ks, t0, 'console-public', 'openshift-config-managed', {}), data: { consoleURL: `https://console-openshift-console.${appsDomain(ks.openshift)}` } } as KObj);
  installMachineConfigs(ks, t0, version);
  installOlm(ks, t0);
  installProjectConfig(ks, t0);
  installSamples(ks, t0);
  installPipelines(ks, t0);
  syncTags(ks, t0);
  syncProjects(ks);
  return ks;
}

// ------------------------------------------------------------------ installation on a workstation

export interface OpenShiftSeed {
  /** Users in the htpasswd identity provider `htpasswd_provider` (default: `developer`/`developer` and `admin`/`redhatocp`). `[]` = no provider, only kubeadmin. */
  users?: { name: string; password: string; clusterAdmin?: boolean }[];
  /** Groups and their members. */
  groups?: Record<string, string[]>;
  /** Log the workstation in as this user (`kubeadmin` works too). */
  login?: string;
  /** The release the cluster runs (default 4.22.3; the known ones are in `admin/versions.ts`) and its update channel. */
  version?: string;
  channel?: string;
  /** The control plane was updated to this release some hours ago; the workers still run `version`. */
  updatedTo?: string;
  /** Operators installed besides OpenShift Pipelines, from the catalogue (`admin/catalog.ts`). */
  operators?: OperatorSeed[];
  /** Machine config pools somebody paused. */
  paused?: string[];
}

/** The generated password of kubeadmin (the installer's four groups of five). */
export const KUBEADMIN_PASSWORD = 'gWmEL-3tkPs-n8XvR-Yd5hC';
export const DEFAULT_USERS = [
  { name: 'admin', password: 'redhatocp', clusterAdmin: true },
  { name: 'developer', password: 'developer' },
];

/** Put an OpenShift cluster behind the workstation's `oc`, with its users and the installer's files. */
export function installOpenShift(host: SimState, seed: OpenShiftSeed = {}): KubeState {
  const now = host.clock;
  const ks = createOpenShift(now, seed.version, seed.channel);
  const t0 = ks.lastTick;
  const pushed = Object.keys(host.registry?.images ?? {});
  if (pushed.length) ks.pushed = pushed;
  host.kube = ks;
  const secret = (ns: string, name: string, data: Record<string, string>) =>
    putObj(ks, { apiVersion: 'v1', kind: 'Secret', metadata: newMeta(ks, t0, name, ns, {}), type: 'Opaque', data: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, btoa(v)])) } as KObj);
  secret('kube-system', 'kubeadmin', { kubeadmin: hashPassword(KUBEADMIN_PASSWORD, 'kubeadmin') });
  const users = seed.users ?? DEFAULT_USERS;
  if (users.length) {
    secret('openshift-config', 'htpasswd-secret', { htpasswd: users.map((u) => `${u.name}:${hashPassword(u.password, u.name)}\n`).join('') });
    getObj(ks, 'OAuth', undefined, 'cluster')!.spec = { identityProviders: [{ name: 'htpasswd_provider', mappingMethod: 'claim', type: 'HTPasswd', htpasswd: { fileData: { name: 'htpasswd-secret' } } }] };
  }
  const rbac = 'rbac.authorization.k8s.io';
  const admins = users.filter((u) => u.clusterAdmin);
  if (admins.length) {
    putObj(ks, { apiVersion: `${rbac}/v1`, kind: 'ClusterRoleBinding', metadata: newMeta(ks, t0, 'cluster-admin-0', undefined, {}), roleRef: { apiGroup: rbac, kind: 'ClusterRole', name: 'cluster-admin' }, subjects: admins.map((u) => ({ apiGroup: rbac, kind: 'User', name: u.name })) } as KObj);
  }
  for (const [name, members] of Object.entries(seed.groups ?? {})) putObj(ks, { apiVersion: 'user.openshift.io/v1', kind: 'Group', metadata: newMeta(ks, t0, name, undefined, {}), users: members } as KObj);
  loadProviders(ks);
  machineConfigController(host, ks, t0);
  for (const o of seed.operators ?? []) seedOperator(ks, t0, o);
  olmController(ks, t0);
  for (const p of seed.paused ?? []) getObj(ks, 'MachineConfigPool', undefined, p)!.spec.paused = true;
  if (seed.updatedTo) finishControlPlane(host, ks, seed.updatedTo, now - 5 * 3_600_000, now - 4 * 3_600_000, () => machineConfigController(host, ks, now - 4 * 3_600_000));
  installerFiles(host, ks);
  return ks;
}

/** Log the workstation in as a user (the starting state of a mission): the token and ~/.kube/config. */
export function loginAs(host: SimState, ks: KubeState, name: string, password: string): void {
  const r = signIn(ks, name, password, host.clock);
  if ('error' in r) throw new Error(`openshift.login: ${name} can't sign in (${r.error})`);
  const os = ks.openshift!;
  const token = issueToken(ks, r.user, host.clock);
  os.kubeconfig.tokens[r.user] = token;
  const mine = projectsOf(ks, userOfToken(ks, token, host.clock)!).map((p) => p.metadata.name);
  const namespace = mine.includes('default') ? 'default' : mine[0] ?? '';
  const ctx = contextName(os, namespace, r.user);
  os.kubeconfig.contexts[ctx] = { user: r.user, namespace };
  os.kubeconfig.current = ctx;
  ks.namespace = namespace || 'default';
  const vfs = new Vfs(host.fs, { name: host.user, groups: [host.user] }, () => host.clock);
  writeFile({ vfs, env: host.vars, state: host }, ks);
}

/** The password of a seeded user (or kubeadmin). */
export const seededPassword = (seed: OpenShiftSeed, name: string) => (name === 'kubeadmin' ? KUBEADMIN_PASSWORD : (seed.users ?? DEFAULT_USERS).find((u) => u.name === name)?.password ?? '');

function installerFiles(host: SimState, ks: KubeState): void {
  const home = host.vars.HOME ?? `/home/${host.user}`;
  const v = new Vfs(host.fs, { name: host.user, groups: [host.user] }, () => host.clock);
  const dir = `${home}/ocp4/auth`;
  v.mkdir(dir, { parents: true });
  const server = apiServer(ks.openshift!);
  v.writeFile(`${dir}/kubeconfig`, `apiVersion: v1\nclusters:\n- cluster:\n    server: ${server}\n  name: ocp4\ncontexts:\n- context:\n    cluster: ocp4\n    user: admin\n  name: admin\ncurrent-context: admin\nkind: Config\npreferences: {}\nusers:\n- name: admin\n  user:\n    client-certificate: admin.crt\n    client-key: admin.key\n`);
  v.writeFile(`${dir}/kubeadmin-password`, KUBEADMIN_PASSWORD);
  v.chmod(`${dir}/kubeconfig`, 0o600);
  v.chmod(`${dir}/kubeadmin-password`, 0o600);
}
