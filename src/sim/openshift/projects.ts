/** Projects: OpenShift's view of namespaces, with the user-id range, SELinux level and default objects each one gets. */
import { emit, getObj, listObjs, newMeta, parseIso, putObj, removeObj } from '../kube/cluster';
import type { J, KObj, KubeState } from '../kube/types';
import { allowed, type Identity } from '../kube/rbac';
import { MCS, SUP_GROUPS, UID_RANGE } from './scc';

export const REQUESTER = 'openshift.io/requester';
export const DISPLAY = 'openshift.io/display-name';
export const DESCRIPTION = 'openshift.io/description';
export const NODE_SELECTOR = 'openshift.io/node-selector';

/** The n-th pair of SELinux categories (c1,c0; c2,c0; c2,c1; …), five apart per project. */
function mcsLevel(block: number): string {
  const n = block * 5;
  const x = Math.floor((1 + Math.sqrt(1 + 8 * n)) / 2);
  return `s0:c${x},c${n - (x * (x - 1)) / 2}`;
}

/** The namespace-security-allocation controller: every namespace has its own block of ids. */
export function annotateProject(ks: KubeState, ns: KObj): void {
  if (!ks.openshift || ns.metadata.annotations?.[UID_RANGE]) return;
  const block = (ks.openshift.uidBlock += 1);
  const range = `${1_000_000_000 + block * 10_000}/10000`;
  ns.metadata.annotations = { ...(ns.metadata.annotations ?? {}), [MCS]: mcsLevel(block), [SUP_GROUPS]: range, [UID_RANGE]: range };
}

const rbac = 'rbac.authorization.k8s.io';

/** What the platform puts into every new project besides the admin's role. */
function defaults(ks: KubeState, n: KObj): void {
  const ns = n.metadata.name;
  const at = parseIso(n.metadata.creationTimestamp);
  for (const sa of ['builder', 'deployer', 'pipeline']) if (!getObj(ks, 'ServiceAccount', ns, sa)) putObj(ks, { apiVersion: 'v1', kind: 'ServiceAccount', metadata: newMeta(ks, at, sa, ns) });
  if (!getObj(ks, 'ConfigMap', ns, 'openshift-service-ca.crt')) putObj(ks, { apiVersion: 'v1', kind: 'ConfigMap', metadata: newMeta(ks, at, 'openshift-service-ca.crt', ns, { annotations: { 'service.beta.openshift.io/inject-cabundle': 'true' } }), data: { 'service-ca.crt': '' } } as KObj);
  const bind = (name: string, subject: J, description?: string, role = name.replace(/s$/, '')) => {
    if (getObj(ks, 'RoleBinding', ns, name)) return;
    putObj(ks, { apiVersion: `${rbac}/v1`, kind: 'RoleBinding', metadata: newMeta(ks, at, name, ns, description ? { annotations: { 'openshift.io/description': description } } : {}), roleRef: { apiGroup: rbac, kind: 'ClusterRole', name: role }, subjects: [subject] } as KObj);
  };
  bind('system:deployers', { kind: 'ServiceAccount', name: 'deployer', namespace: ns }, 'Allows deploymentconfigs in this namespace to rollout pods in this namespace.');
  bind('system:image-builders', { kind: 'ServiceAccount', name: 'builder', namespace: ns }, 'Allows builds in this namespace to push images to this namespace.');
  bind('system:image-pullers', { apiGroup: rbac, kind: 'Group', name: `system:serviceaccounts:${ns}` }, 'Allows all pods in this namespace to pull images from this namespace.');
  // OpenShift Pipelines' operator: the account pipelines run as.
  bind('openshift-pipelines-edit', { kind: 'ServiceAccount', name: 'pipeline', namespace: ns }, undefined, 'edit');
}

const platform = (ns: string) => /^(default|openshift|kube-.*|openshift-.*)$/.test(ns);

/** Project objects follow the namespaces, both ways round. */
export function syncProjects(ks: KubeState): void {
  const live = new Set<string>();
  for (const n of listObjs(ks, 'Namespace')) {
    annotateProject(ks, n);
    if (!platform(n.metadata.name)) defaults(ks, n);
    live.add(n.metadata.name);
    putObj(ks, { apiVersion: 'project.openshift.io/v1', kind: 'Project', metadata: n.metadata, spec: { finalizers: ['kubernetes'] }, status: { phase: n.metadata.deletionTimestamp ? 'Terminating' : 'Active' } });
  }
  for (const p of listObjs(ks, 'Project')) if (!live.has(p.metadata.name)) removeObj(ks, p);
}

/** The projects this identity can see. */
export function projectsOf(ks: KubeState, id: Identity): KObj[] {
  return listObjs(ks, 'Project').filter((p) => mayRead(ks, id, p.metadata.name));
}

export const mayRead = (ks: KubeState, id: Identity, name: string) => allowed(ks, id, { verb: 'get', resource: 'projects', group: 'project.openshift.io', namespace: name, name });

/** A project request: the namespace, and the requester becomes its administrator. */
export function createProject(ks: KubeState, now: number, name: string, o: { requester?: string; display?: string; description?: string; admin?: string; nodeSelector?: string; privileged?: boolean } = {}): KObj {
  const ann: Record<string, string> = {};
  if (o.requester !== undefined || o.description) ann[DESCRIPTION] = o.description ?? '';
  if (o.requester !== undefined || o.display) ann[DISPLAY] = o.display ?? '';
  if (o.requester !== undefined) ann[REQUESTER] = o.requester;
  if (o.nodeSelector !== undefined) ann[NODE_SELECTOR] = o.nodeSelector;
  const level = o.privileged ? 'privileged' : 'restricted';
  const n: KObj = {
    apiVersion: 'v1',
    kind: 'Namespace',
    metadata: newMeta(ks, now, name, undefined, { annotations: ann, labels: { 'kubernetes.io/metadata.name': name, 'pod-security.kubernetes.io/audit': level, 'pod-security.kubernetes.io/audit-version': 'latest', 'pod-security.kubernetes.io/warn': level, 'pod-security.kubernetes.io/warn-version': 'latest' } }),
    spec: { finalizers: ['kubernetes'] },
    status: { phase: 'Active' },
  };
  putObj(ks, n);
  annotateProject(ks, n);
  emit(ks, now, n, 'Normal', 'CreatedSCCRanges', 'created SCC ranges', 'namespace-security-allocation-controller');
  if (o.admin) putObj(ks, { apiVersion: `${rbac}/v1`, kind: 'RoleBinding', metadata: newMeta(ks, now, 'admin', name), roleRef: { apiGroup: rbac, kind: 'ClusterRole', name: 'admin' }, subjects: [{ apiGroup: rbac, kind: 'User', name: o.admin }] } as KObj);
  putObj(ks, { apiVersion: 'v1', kind: 'ServiceAccount', metadata: newMeta(ks, now, 'default', name) });
  syncProjects(ks);
  return n;
}
