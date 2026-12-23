/**
 * Headlamp's page models: what the in-cluster UI shows at `/c/main/...`, built from the cluster as the
 * signed-in ServiceAccount may see it. A list the token may not read shows the API server's Forbidden message
 * instead of rows (as Headlamp does); buttons carry whether the account may use them (SelfSubjectAccessReview).
 */
import { infoOf, iso, listObjs, matches, parseIso, RESOURCES, type ResourceInfo } from '../kube/cluster';
import { isTerminating } from '../kube/controllers';
import { syncKinds } from '../kube/extensions';
import { clean, columns, kyaml, podReadyText, podRestarts, podStatusText } from '../kube/printers';
import { humanDuration } from '../kube/quantity';
import type { Identity } from '../kube/rbac';
import type { J, KObj, KubeState } from '../kube/types';
import { can, check, eventRows, listAs, StatusError } from './api';

/** The sidebar: sections of list pages, as Headlamp groups them. */
export const NAV: { section: string; items: { plural: string; label: string }[] }[] = [
  { section: 'Cluster', items: [{ plural: 'namespaces', label: 'Namespaces' }, { plural: 'nodes', label: 'Nodes' }, { plural: 'events', label: 'Events' }] },
  {
    section: 'Workloads',
    items: [
      { plural: 'pods', label: 'Pods' },
      { plural: 'deployments', label: 'Deployments' },
      { plural: 'statefulsets', label: 'Stateful Sets' },
      { plural: 'daemonsets', label: 'Daemon Sets' },
      { plural: 'replicasets', label: 'Replica Sets' },
      { plural: 'jobs', label: 'Jobs' },
      { plural: 'cronjobs', label: 'CronJobs' },
    ],
  },
  { section: 'Storage', items: [{ plural: 'persistentvolumeclaims', label: 'Persistent Volume Claims' }, { plural: 'persistentvolumes', label: 'Persistent Volumes' }, { plural: 'storageclasses', label: 'Storage Classes' }] },
  { section: 'Network', items: [{ plural: 'services', label: 'Services' }, { plural: 'endpoints', label: 'Endpoints' }, { plural: 'ingresses', label: 'Ingresses' }, { plural: 'networkpolicies', label: 'Network Policies' }] },
  { section: 'Security', items: [{ plural: 'serviceaccounts', label: 'Service Accounts' }, { plural: 'roles', label: 'Roles' }, { plural: 'rolebindings', label: 'Role Bindings' }, { plural: 'clusterroles', label: 'Cluster Roles' }, { plural: 'clusterrolebindings', label: 'Cluster Role Bindings' }] },
  { section: 'Configuration', items: [{ plural: 'configmaps', label: 'Config Maps' }, { plural: 'secrets', label: 'Secrets' }, { plural: 'horizontalpodautoscalers', label: 'HPAs' }, { plural: 'resourcequotas', label: 'Resource Quotas' }, { plural: 'limitranges', label: 'Limit Ranges' }] },
];

export const labelOf = (plural: string) => NAV.flatMap((s) => s.items).find((i) => i.plural === plural)?.label;

/** Kinds whose pages watch for changes while something is on its way (pods starting, rollouts). */
const WATCHED = ['Pod', 'Deployment', 'StatefulSet', 'ReplicaSet', 'DaemonSet'];

/** The object's URL on the API proxy (what the page's buttons call). */
export function apiPathOf(res: ResourceInfo, ns: string | undefined, name: string): string {
  const base = res.apiVersion.includes('/') ? `/clusters/main/apis/${res.apiVersion}` : `/clusters/main/api/${res.apiVersion}`;
  return `${base}${res.namespaced ? `/namespaces/${ns}` : ''}/${res.plural}/${name}`;
}

const age = (o: KObj, now: number) => humanDuration(now - parseIso(o.metadata.creationTimestamp));
const errorText = (e: unknown) => (e instanceof StatusError ? e.message : String(e));

/** Namespaces the account may list (for the namespace filter); empty when it may not list them. */
export function namespaceNames(ks: KubeState, id: Identity): string[] {
  return can(ks, id, 'list', infoOf('Namespace')) ? listObjs(ks, 'Namespace').map((n) => n.metadata.name).sort() : [];
}

/** The objects of a list page: all namespaces, or each namespace of the filter (one request each, as Headlamp). */
function listFiltered(ks: KubeState, id: Identity, res: ResourceInfo, nsFilter: string[], selector?: J): KObj[] {
  if (!res.namespaced || !nsFilter.length) return listAs(ks, id, res, undefined, selector);
  return nsFilter.flatMap((ns) => listAs(ks, id, res, ns, selector));
}

export interface Row {
  name: string;
  namespace?: string;
  cells: string[];
  status?: 'ok' | 'warn' | 'error';
}

export function podTone(p: KObj): Row['status'] {
  const s = podStatusText(p);
  if (s === 'Running' && podReadyText(p).split('/')[0] === podReadyText(p).split('/')[1]) return 'ok';
  if (s === 'Completed' || s === 'Succeeded') return 'ok';
  if (/CrashLoopBackOff|Error|ImagePull|ErrImage|OOMKilled|CreateContainerConfigError|Failed|Evicted|NotReady/.test(s)) return 'error';
  return 'warn';
}

/** Table head and rows for a list page (kubectl's columns, with the namespace after the name). */
export function tableOf(ks: KubeState, res: ResourceInfo, objs: KObj[], now: number): { head: string[]; rows: Row[] } {
  if (res.kind === 'Pod') {
    return {
      head: ['Name', ...(res.namespaced ? ['Namespace'] : []), 'Restarts', 'Ready', 'Status', 'IP', 'Node', 'Age'],
      rows: objs.map((p) => ({ name: p.metadata.name, namespace: p.metadata.namespace, cells: [podRestarts(p, now), podReadyText(p), podStatusText(p), p.status?.podIP ?? '', p.spec.nodeName ?? '', age(p, now)], status: podTone(p) })),
    };
  }
  const t = columns(ks, res.kind, objs, now, false);
  const title = (h: string) => h.charAt(0) + h.slice(1).toLowerCase().replace(/-/g, ' ');
  return {
    head: ['Name', ...(res.namespaced ? ['Namespace'] : []), ...t.head.slice(1).map(title)],
    rows: t.rows.map((r) => {
      const o = r.obj as KObj;
      let status: Row['status'];
      if (o.kind === 'Deployment' || o.kind === 'StatefulSet' || o.kind === 'ReplicaSet') status = (o.status?.readyReplicas ?? 0) >= (o.spec.replicas ?? 1) ? 'ok' : 'warn';
      if (o.kind === 'Node') status = String(r.cells[1]).startsWith('Ready') ? 'ok' : 'error';
      return { name: o.metadata.name, namespace: o.metadata.namespace, cells: r.cells.slice(1).map(String), status };
    }),
  };
}

export function listPage(ks: KubeState, id: Identity, plural: string, nsFilter: string[], now: number): J {
  const label = labelOf(plural) ?? plural;
  if (plural === 'events') return eventsPage(ks, id, nsFilter, now);
  const res = infoOfPlural(ks, plural);
  if (!res) return { page: 'not-found', title: 'Headlamp', what: plural };
  const base = { page: 'list', title: `${label} - Headlamp`, plural, label, namespaced: res.namespaced };
  try {
    const t = tableOf(ks, res, listFiltered(ks, id, res, nsFilter), now);
    return { ...base, ...t, progressing: WATCHED.includes(res.kind) && t.rows.some((r) => r.status === 'warn') };
  } catch (e) {
    return { ...base, head: [], rows: [], error: errorText(e) };
  }
}

function eventsPage(ks: KubeState, id: Identity, nsFilter: string[], now: number): J {
  const res = infoOf('Event');
  const base = { page: 'list', title: 'Events - Headlamp', plural: 'events', label: 'Events', namespaced: true, head: ['Type', 'Reason', 'Involved object', 'Namespace', 'Message', 'Count', 'Last seen'] };
  try {
    const namespaces = nsFilter.length ? nsFilter : [undefined];
    for (const ns of namespaces) check(ks, id, 'list', res, ns);
    const evs = ks.events.filter((e) => !nsFilter.length || nsFilter.includes(e.namespace)).sort((a, b) => b.last - a.last).slice(0, 200);
    return { ...base, rows: evs.map((e) => ({ name: `${e.involved.kind}/${e.involved.name}`, namespace: e.namespace, cells: [e.type, e.reason, `${e.involved.kind}/${e.involved.name}`, e.namespace, e.message, String(e.count), humanDuration(now - e.last)], status: e.type === 'Warning' ? 'warn' : undefined, link: linkTo(ks, e.involved.kind, e.namespace, e.involved.name) })) };
  } catch (e) {
    return { ...base, rows: [], error: errorText(e) };
  }
}

export function infoOfPlural(ks: KubeState, plural: string): ResourceInfo | undefined {
  const kind = KIND_OF[plural];
  syncKinds(ks);
  const r = kind ? RESOURCES.find((x) => x.kind === kind) : undefined;
  return r && (!r.crd || (ks.crds ?? []).includes(r.crd)) ? r : undefined;
}

const KIND_OF: Record<string, string> = {
  namespaces: 'Namespace', nodes: 'Node', events: 'Event', pods: 'Pod', deployments: 'Deployment', statefulsets: 'StatefulSet', daemonsets: 'DaemonSet', replicasets: 'ReplicaSet', jobs: 'Job', cronjobs: 'CronJob',
  persistentvolumeclaims: 'PersistentVolumeClaim', persistentvolumes: 'PersistentVolume', storageclasses: 'StorageClass', services: 'Service', endpoints: 'Endpoints', ingresses: 'Ingress', networkpolicies: 'NetworkPolicy',
  serviceaccounts: 'ServiceAccount', roles: 'Role', rolebindings: 'RoleBinding', clusterroles: 'ClusterRole', clusterrolebindings: 'ClusterRoleBinding', configmaps: 'ConfigMap', secrets: 'Secret', horizontalpodautoscalers: 'HorizontalPodAutoscaler', resourcequotas: 'ResourceQuota', limitranges: 'LimitRange',
};

/** The UI path of an object's detail page, when Headlamp has one. */
export function linkTo(ks: KubeState, kind: string, ns: string | undefined, name: string): string | undefined {
  const plural = Object.entries(KIND_OF).find(([, k]) => k === kind)?.[0];
  if (!plural || plural === 'events') return undefined;
  const res = infoOfPlural(ks, plural);
  if (!res) return undefined;
  return res.namespaced ? `/c/main/${plural}/${ns}/${name}` : `/c/main/${plural}/${name}`;
}

// ------------------------------------------------------------------ overview

function tryCount<T>(fn: () => T): T | { error: string } {
  try {
    return fn();
  } catch (e) {
    return { error: errorText(e) };
  }
}

export function overviewPage(ks: KubeState, id: Identity, nsFilter: string[], now: number): J {
  const pods = tryCount(() => {
    const ps = listFiltered(ks, id, infoOf('Pod'), nsFilter);
    const tones = ps.map(podTone);
    return { total: ps.length, ok: tones.filter((t) => t === 'ok').length, warn: tones.filter((t) => t === 'warn').length, failing: tones.filter((t) => t === 'error').length };
  });
  const nodes = tryCount(() => {
    const ns = listAs(ks, id, infoOf('Node'));
    return { total: ns.length, ready: ns.filter((n) => (n.status.conditions ?? []).some((c: J) => c.type === 'Ready' && c.status === 'True')).length };
  });
  const deployments = tryCount(() => {
    const ds = listFiltered(ks, id, infoOf('Deployment'), nsFilter);
    return { total: ds.length, ready: ds.filter((d) => (d.status?.readyReplicas ?? 0) >= (d.spec.replicas ?? 1)).length };
  });
  const events = eventsPage(ks, id, nsFilter, now);
  return {
    page: 'overview',
    title: 'Cluster - Headlamp',
    pods,
    nodes,
    deployments,
    events: { error: events.error, rows: (events.rows as J[]).filter((r) => r.cells[0] === 'Warning').slice(0, 10) },
    progressing: 'warn' in pods && pods.warn > 0,
  };
}

// ------------------------------------------------------------------ detail

export function containersOf(p: KObj): J[] {
  const st: J[] = p.status?.containerStatuses ?? [];
  return (p.spec.containers ?? []).map((c: J) => {
    const s = st.find((x) => x.name === c.name) ?? {};
    const state = s.state?.running ? { state: 'running', since: s.state.running.startedAt } : s.state?.terminated ? { state: 'terminated', reason: s.state.terminated.reason, exitCode: s.state.terminated.exitCode } : { state: 'waiting', reason: s.state?.waiting?.reason ?? 'ContainerCreating', message: s.state?.waiting?.message };
    const last = s.lastState?.terminated ? { reason: s.lastState.terminated.reason, exitCode: s.lastState.terminated.exitCode, finishedAt: s.lastState.terminated.finishedAt } : undefined;
    return { name: c.name, image: c.image, ready: !!s.ready, restarts: s.restartCount ?? 0, ...state, last, ports: (c.ports ?? []).map((x: J) => `${x.containerPort}/${x.protocol ?? 'TCP'}`), env: (c.env ?? []).map((e: J) => e.name), limits: c.resources?.limits, requests: c.resources?.requests };
  });
}

const kv = (o: Record<string, unknown> | undefined) => Object.entries(o ?? {}).map(([k, v]) => `${k}=${v}`);

export function fieldsOf(o: KObj, now: number): [string, string][] {
  const s = o.status ?? {};
  switch (o.kind) {
    case 'Pod':
      return [['Status', podStatusText(o)], ['Node', o.spec.nodeName ?? ''], ['Host IP', s.hostIP ?? ''], ['Pod IP', s.podIP ?? ''], ['Service Account', o.spec.serviceAccountName ?? 'default'], ['QoS Class', s.qosClass ?? ''], ['Restarts', podRestarts(o, now)]];
    case 'Deployment':
    case 'StatefulSet':
    case 'ReplicaSet':
      return [['Replicas', `${s.readyReplicas ?? 0} ready / ${o.spec.replicas ?? 1} desired`], ['Updated', String(s.updatedReplicas ?? 0)], ['Available', String(s.availableReplicas ?? 0)], ['Selector', kv(o.spec.selector?.matchLabels).join(', ')], ['Images', (o.spec.template?.spec?.containers ?? []).map((c: J) => c.image).join(', ')], ...(o.kind === 'Deployment' ? ([['Strategy', o.spec.strategy?.type ?? 'RollingUpdate']] as [string, string][]) : [])];
    case 'DaemonSet':
      return [['Pods', `${s.numberReady ?? 0} ready / ${s.desiredNumberScheduled ?? 0} desired`], ['Images', (o.spec.template?.spec?.containers ?? []).map((c: J) => c.image).join(', ')]];
    case 'Service':
      return [['Type', o.spec.type ?? 'ClusterIP'], ['Cluster IP', o.spec.clusterIP ?? ''], ['Ports', (o.spec.ports ?? []).map((p: J) => `${p.name ? p.name + ' ' : ''}${p.port}→${p.targetPort ?? p.port}/${p.protocol ?? 'TCP'}${p.nodePort ? ` (node ${p.nodePort})` : ''}`).join(', ')], ['Selector', kv(o.spec.selector).join(', ') || '<none>']];
    case 'Node':
      return [['Ready', (s.conditions ?? []).some((c: J) => c.type === 'Ready' && c.status === 'True') ? 'True' : 'False'], ['Schedulable', o.spec.unschedulable ? 'No (cordoned)' : 'Yes'], ['Internal IP', s.addresses?.[0]?.address ?? ''], ['Kubelet', s.nodeInfo?.kubeletVersion ?? ''], ['OS image', s.nodeInfo?.osImage ?? ''], ['Taints', (o.spec.taints ?? []).map((t: J) => `${t.key}${t.value ? '=' + t.value : ''}:${t.effect}`).join(', ') || 'none']];
    case 'Namespace':
      return [['Status', isTerminating(o) ? 'Terminating' : 'Active']];
    case 'RoleBinding':
    case 'ClusterRoleBinding':
      return [['Role', `${o.roleRef?.kind}/${o.roleRef?.name}`], ['Subjects', (o.subjects ?? []).map((x: J) => `${x.kind} ${x.namespace ? x.namespace + '/' : ''}${x.name}`).join(', ')]];
    case 'Secret':
      return [['Type', o.type ?? 'Opaque']];
  }
  return [];
}

/** A detail page: fields, conditions, containers, related pods, events, YAML and what the account may do. */
export function detailPage(ks: KubeState, id: Identity, plural: string, ns: string | undefined, name: string, now: number): J {
  const res = infoOfPlural(ks, plural);
  if (!res || plural === 'events') return { page: 'not-found', title: 'Headlamp', what: plural };
  const base = { page: 'detail', title: `${name} - Headlamp`, plural, label: labelOf(plural) ?? plural, kind: res.kind, name, namespace: ns, namespaced: res.namespaced };
  try {
    check(ks, id, 'get', res, ns, name);
  } catch (e) {
    return { ...base, error: errorText(e) };
  }
  const o = (res.namespaced ? listObjs(ks, res.kind, ns) : listObjs(ks, res.kind)).find((x) => x.metadata.name === name);
  if (!o) return { ...base, error: `${res.plural}${res.apiVersion.includes('/') ? '.' + res.apiVersion.split('/')[0] : ''} "${name}" not found` };
  const scalable = ['Deployment', 'StatefulSet', 'ReplicaSet'].includes(o.kind);
  const restartable = ['Deployment', 'StatefulSet', 'DaemonSet'].includes(o.kind);
  const data: J = {
    ...base,
    uid: o.metadata.uid,
    created: o.metadata.creationTimestamp,
    age: age(o, now),
    labels: o.metadata.labels ?? {},
    annotations: Object.fromEntries(Object.entries(o.metadata.annotations ?? {}).filter(([k]) => k !== 'kubectl.kubernetes.io/last-applied-configuration')),
    owner: (o.metadata.ownerReferences ?? []).map((r: J) => ({ kind: r.kind, name: r.name, link: linkTo(ks, r.kind, ns, r.name) })),
    fields: fieldsOf(o, now),
    conditions: (o.status?.conditions ?? []).map((c: J) => ({ type: c.type, status: c.status, reason: c.reason, message: c.message })),
    yaml: kyaml(clean(o)),
    apiPath: apiPathOf(res, ns, name),
    replicas: scalable ? (o.spec.replicas ?? 1) : undefined,
    can: {
      edit: can(ks, id, 'update', res, ns, name),
      delete: can(ks, id, 'delete', res, ns, name),
      scale: scalable && can(ks, id, 'patch', res, ns, name, 'scale'),
      restart: restartable && can(ks, id, 'patch', res, ns, name),
      logs: o.kind === 'Pod' && can(ks, id, 'get', res, ns, name, 'log'),
    },
    events: can(ks, id, 'list', infoOf('Event'), ns) ? eventRows(ks, o).slice(0, 50) : undefined,
  };
  if (o.kind === 'Pod') data.containers = containersOf(o);
  if (o.kind === 'ConfigMap') data.data = o.data ?? {};
  if (o.kind === 'Secret') data.data = Object.fromEntries(Object.entries(o.data ?? {}).map(([k, v]) => [k, decode(String(v))]));
  if (o.kind === 'Role' || o.kind === 'ClusterRole') data.rules = (o.rules ?? []).map((r: J) => ({ apiGroups: (r.apiGroups ?? []).map((g: string) => g || '""').join(', '), resources: (r.resources ?? []).join(', '), resourceNames: (r.resourceNames ?? []).join(', '), verbs: (r.verbs ?? []).join(', ') }));
  const selector = o.kind === 'Service' ? (o.spec.selector ? { matchLabels: o.spec.selector } : undefined) : o.spec?.selector;
  if (selector && ['Deployment', 'StatefulSet', 'ReplicaSet', 'DaemonSet', 'Service', 'Job'].includes(o.kind)) {
    try {
      const pods = listAs(ks, id, infoOf('Pod'), ns).filter((p) => matches(p.metadata.labels, selector));
      data.pods = tableOf(ks, infoOf('Pod'), pods, now);
    } catch (e) {
      data.pods = { head: [], rows: [], error: errorText(e) };
    }
  }
  if (o.kind === 'Node') {
    try {
      data.pods = tableOf(ks, infoOf('Pod'), listAs(ks, id, infoOf('Pod')).filter((p) => p.spec.nodeName === name), now);
    } catch (e) {
      data.pods = { head: [], rows: [], error: errorText(e) };
    }
  }
  const rows: Row[] = data.pods?.rows ?? [];
  data.progressing = WATCHED.includes(o.kind) && (isTerminating(o) || (o.kind === 'Pod' ? podTone(o) === 'warn' : rows.some((r) => r.status === 'warn') || (scalable && (o.status?.readyReplicas ?? 0) !== (o.spec.replicas ?? 1) && rows.every((r) => r.status !== 'error'))));
  return data;
}

export function decode(v: string): string {
  try {
    return decodeURIComponent(escape(atob(v)));
  } catch {
    return v;
  }
}

export { iso };
