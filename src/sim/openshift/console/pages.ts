/**
 * The web console's page models: what each page shows, read from the cluster as the signed-in user may see it
 * (their own token's rights, like the real console, which has none of its own).
 */
import { can, check, eventRows, listAs, StatusError } from '../../headlamp/api';
import { containersOf, decode, fieldsOf, podTone, tableOf } from '../../headlamp/pages';
import { getObj, infoOf, iso, listObjs, matches, parseIso, RESOURCES, type ResourceInfo } from '../../kube/cluster';
import { isTerminating } from '../../kube/controllers';
import { clean, kyaml, podReadyText, podRestarts, podStatusText } from '../../kube/printers';
import { humanDuration } from '../../kube/quantity';
import { amount } from '../../kube/quota';
import { groupOf, type Identity } from '../../kube/rbac';
import type { J, KObj, KubeState } from '../../kube/types';
import { DISPLAY, projectsOf, REQUESTER } from '../projects';
import { backendsOf } from '../router';
import { OCP_VERSION } from '../types';
import { updateModel } from './adminPages';
import { condition } from '../admin/operators';
import { buildColumns, buildDetail, buildFields, buildsFor, byNewest, importPage, NEWEST_FIRST, working } from './buildPages';

export type Tone = 'ok' | 'warn' | 'error' | 'info';
/** A table cell: plain text, or text with a link inside the console (`link`), outside it (`href`) or a status tone. */
export type Cell = string | { text: string; link?: string; href?: string; tone?: Tone };
export interface Row {
  name: string;
  namespace?: string;
  link?: string;
  tone?: Tone;
  cells: Cell[];
}

interface NavItem {
  label: string;
  to: string;
}

const PLATFORM = /^(default|openshift|kube-.*|openshift-.*|nfs-client-provisioner)$/;
export const isPlatform = (ns: string) => PLATFORM.test(ns);

/** Resource pages: plural → [kind, title]. */
const KINDS: Record<string, [string, string]> = {
  projects: ['Project', 'Projects'], pods: ['Pod', 'Pods'], deployments: ['Deployment', 'Deployments'], statefulsets: ['StatefulSet', 'StatefulSets'], secrets: ['Secret', 'Secrets'], configmaps: ['ConfigMap', 'ConfigMaps'],
  cronjobs: ['CronJob', 'CronJobs'], jobs: ['Job', 'Jobs'], daemonsets: ['DaemonSet', 'DaemonSets'], replicasets: ['ReplicaSet', 'ReplicaSets'], horizontalpodautoscalers: ['HorizontalPodAutoscaler', 'HorizontalPodAutoscalers'], poddisruptionbudgets: ['PodDisruptionBudget', 'PodDisruptionBudgets'],
  services: ['Service', 'Services'], routes: ['Route', 'Routes'], ingresses: ['Ingress', 'Ingresses'], networkpolicies: ['NetworkPolicy', 'NetworkPolicies'],
  persistentvolumes: ['PersistentVolume', 'PersistentVolumes'], persistentvolumeclaims: ['PersistentVolumeClaim', 'PersistentVolumeClaims'], storageclasses: ['StorageClass', 'StorageClasses'], imagestreams: ['ImageStream', 'ImageStreams'],
  nodes: ['Node', 'Nodes'], users: ['User', 'Users'], groups: ['Group', 'Groups'], serviceaccounts: ['ServiceAccount', 'ServiceAccounts'], roles: ['Role', 'Roles'], clusterroles: ['ClusterRole', 'Roles'], rolebindings: ['RoleBinding', 'RoleBindings'], clusterrolebindings: ['ClusterRoleBinding', 'RoleBindings'],
  namespaces: ['Namespace', 'Namespaces'], resourcequotas: ['ResourceQuota', 'ResourceQuotas'], clusterresourcequotas: ['ClusterResourceQuota', 'ClusterResourceQuotas'], appliedclusterresourcequotas: ['AppliedClusterResourceQuota', 'AppliedClusterResourceQuotas'], templates: ['Template', 'Templates'], limitranges: ['LimitRange', 'LimitRanges'], buildconfigs: ['BuildConfig', 'BuildConfigs'], builds: ['Build', 'Builds'], pipelines: ['Pipeline', 'Pipelines'], pipelineruns: ['PipelineRun', 'PipelineRuns'], tasks: ['Task', 'Tasks'], taskruns: ['TaskRun', 'TaskRuns'],
  clusteroperators: ['ClusterOperator', 'ClusterOperators'], machineconfigs: ['MachineConfig', 'MachineConfigs'], machineconfigpools: ['MachineConfigPool', 'MachineConfigPools'], fileintegrities: ['FileIntegrity', 'FileIntegrities'], fileintegritynodestatuses: ['FileIntegrityNodeStatus', 'FileIntegrityNodeStatuses'], securitycontextconstraints: ['SecurityContextConstraints', 'SecurityContextConstraints'],
};
export const resourceOf = (plural: string): ResourceInfo | undefined => (KINDS[plural] ? RESOURCES.find((r) => r.kind === KINDS[plural][0]) : undefined);
const pluralOf = (kind: string) => Object.keys(KINDS).find((p) => KINDS[p][0] === kind);

export function linkTo(kind: string, ns: string | undefined, name: string): string | undefined {
  const plural = pluralOf(kind);
  if (!plural) return undefined;
  return resourceOf(plural)!.namespaced ? `/k8s/ns/${ns}/${plural}/${name}` : `/k8s/cluster/${plural}/${name}`;
}

/** Where the page's buttons send their API calls. */
export function apiPath(res: ResourceInfo, ns: string | undefined, name = ''): string {
  return `/api/kubernetes/${res.apiVersion.includes('/') ? 'apis' : 'api'}/${res.apiVersion}${res.namespaced && ns ? `/namespaces/${ns}` : ''}/${res.plural}${name ? `/${name}` : ''}`;
}

/** The sidebar of the one perspective a 4.22 cluster shows by default; items a user may not list are left out. */
export function navOf(ks: KubeState, id: Identity, ns: string | undefined): { section: string; items: NavItem[] }[] {
  const scope = ns ? `/k8s/ns/${ns}` : '/k8s/all-namespaces';
  const n = (...plurals: string[]) => plurals.map((p) => ({ label: KINDS[p][1], to: `${scope}/${p}` }));
  const c = (...plurals: string[]) => plurals.filter((p) => ['projects', 'storageclasses'].includes(p) || can(ks, id, 'list', resourceOf(p)!)).map((p) => ({ label: KINDS[p][1], to: `/k8s/cluster/${p}` }));
  const admin = can(ks, id, 'get', infoOf('Namespace'));
  const topo = ns ? `/topology/ns/${ns}` : '/topology/all-namespaces';
  return [
    { section: 'Home', items: [...(admin ? [{ label: 'Overview', to: '/dashboards' }] : []), ...c('projects'), { label: 'Search', to: '/search' }, { label: 'Events', to: `${scope}/events` }] },
    { section: 'Ecosystem', items: [{ label: 'Software Catalog', to: `/catalog${ns ? `/ns/${ns}` : '/all-namespaces'}` }, { label: 'Installed Operators', to: `/installed-operators${ns ? `/ns/${ns}` : '/all-namespaces'}` }] },
    { section: 'Workloads', items: [{ label: 'Topology', to: topo }, ...n('pods', 'deployments', 'statefulsets', 'secrets', 'configmaps', 'cronjobs', 'jobs', 'daemonsets', 'replicasets', 'horizontalpodautoscalers', 'poddisruptionbudgets')] },
    { section: 'Networking', items: n('services', 'routes', 'ingresses', 'networkpolicies') },
    { section: 'Storage', items: [...c('persistentvolumes'), ...n('persistentvolumeclaims'), ...c('storageclasses')] },
    { section: 'Builds', items: n('buildconfigs', 'builds', 'imagestreams') },
    { section: 'Pipelines', items: n('pipelines', 'pipelineruns', 'tasks', 'taskruns') },
    { section: 'Observe', items: [{ label: 'Metrics', to: '/monitoring/query-browser' }] },
    ...(can(ks, id, 'list', infoOf('Node')) ? [{ section: 'Compute', items: c('nodes', 'machineconfigs', 'machineconfigpools') }] : []),
    { section: 'User Management', items: [...c('users', 'groups'), ...n('serviceaccounts', 'roles', 'rolebindings')] },
    { section: 'Administration', items: [...(can(ks, id, 'get', infoOf('ClusterVersion'), undefined, 'version') ? [{ label: 'Cluster Settings', to: '/settings/cluster' }] : []), ...c('namespaces'), ...n('resourcequotas', 'limitranges')] },
  ];
}

/** Menu entries that exist in the console, but whose product isn't simulated: say so instead of drawing an empty page. */
export const NOT_HERE: Record<string, string> = {
  '/search': 'Search across resource types is not simulated. Use the lists in the menu, or `oc get TYPE -l app=NAME`.',
  '/monitoring/query-browser': 'The console’s metrics are not simulated. The Prometheus and Grafana lessons cover queries; `oc adm top pods` shows usage here.',
  '/user-preferences': 'User preferences are not simulated.',
};

const age = (o: KObj, now: number) => humanDuration(now - parseIso(o.metadata.creationTimestamp));
const errorOf = (e: unknown) => {
  if (e instanceof StatusError) return e.message;
  throw e;
};
const labelsText = (l: Record<string, string> | undefined) => Object.entries(l ?? {}).map(([k, v]) => `${k}=${v}`).join(', ');

/** Address of a route in the browser. */
export const locationOf = (r: KObj) => `${r.spec.tls ? 'https' : 'http'}://${r.spec.host}${r.spec.path ?? ''}`;

export function routeStatus(r: KObj): { text: string; tone: Tone; message?: string } {
  const c = (r.status?.ingress ?? []).flatMap((i: J) => i.conditions ?? []).find((x: J) => x.type === 'Admitted');
  if (!c) return { text: 'Pending', tone: 'warn' };
  return c.status === 'True' ? { text: 'Accepted', tone: 'ok' } : { text: 'Rejected', tone: 'error', message: c.message };
}

function scaleTone(o: KObj): Tone {
  return (o.status?.readyReplicas ?? 0) >= (o.spec.replicas ?? 1) ? 'ok' : 'warn';
}

const ofPods = (o: KObj) => `${o.status?.readyReplicas ?? 0} of ${o.spec.replicas ?? 1} pods`;

/** The console's own columns; kinds without them get kubectl's. */
const COLUMNS: Record<string, { head: string[]; row: (o: KObj, now: number, ks: KubeState) => Cell[]; tone?: (o: KObj) => Tone | undefined }> = {
  Project: { head: ['Display name', 'Status', 'Requester', 'Created'], row: (o, now) => [o.metadata.annotations?.[DISPLAY] || 'No display name', { text: o.status?.phase ?? 'Active', tone: o.status?.phase === 'Terminating' ? 'warn' : 'ok' }, o.metadata.annotations?.[REQUESTER] || 'No requester', age(o, now)] },
  Pod: {
    head: ['Status', 'Ready', 'Restarts', 'Owner', 'Created'],
    row: (o, now) => {
      const own = o.metadata.ownerReferences?.[0];
      return [{ text: podStatusText(o), tone: podTone(o) }, podReadyText(o), podRestarts(o, now), own ? { text: own.name, link: linkTo(own.kind, o.metadata.namespace, own.name) } : 'No owner', age(o, now)];
    },
    tone: podTone,
  },
  Deployment: { head: ['Status', 'Labels', 'Pod selector'], row: (o) => [{ text: ofPods(o), tone: scaleTone(o) }, labelsText(o.metadata.labels) || 'No labels', labelsText(o.spec.selector?.matchLabels)], tone: scaleTone },
  StatefulSet: { head: ['Status', 'Labels', 'Pod selector'], row: (o) => [{ text: ofPods(o), tone: scaleTone(o) }, labelsText(o.metadata.labels) || 'No labels', labelsText(o.spec.selector?.matchLabels)], tone: scaleTone },
  Service: { head: ['Labels', 'Pod selector', 'Location'], row: (o) => [labelsText(o.metadata.labels) || 'No labels', labelsText(o.spec.selector) || 'No selector', (o.spec.ports ?? []).map((p: J) => `${o.spec.clusterIP}:${p.port}`).join(', ')] },
  Route: {
    head: ['Status', 'Location', 'Service'],
    row: (o) => {
      const s = routeStatus(o);
      return [{ text: s.text, tone: s.tone }, { text: locationOf(o), ...(s.tone === 'ok' ? { href: locationOf(o) } : {}) }, { text: o.spec.to.name, link: linkTo('Service', o.metadata.namespace, o.spec.to.name) }];
    },
    tone: (o) => routeStatus(o).tone,
  },
  Secret: { head: ['Type', 'Size', 'Created'], row: (o, now) => [o.type ?? 'Opaque', String(Object.keys(o.data ?? {}).length), age(o, now)] },
  ConfigMap: { head: ['Size', 'Created'], row: (o, now) => [String(Object.keys(o.data ?? {}).length), age(o, now)] },
  User: { head: ['Full name', 'Identities'], row: (o) => [o.fullName || '-', (o.identities ?? []).join(', ')] },
  Group: { head: ['Users', 'Created'], row: (o, now) => [String((o.users ?? []).length), age(o, now)] },
  Node: {
    head: ['Status', 'Roles', 'Pods', 'Machine config', 'Version', 'Created'],
    row: (o, now, ks) => {
      const s = nodeState(o, ks);
      return [s, Object.keys(o.metadata.labels ?? {}).filter((k) => k.startsWith('node-role.kubernetes.io/')).map((k) => k.split('/')[1]).sort().join(', '), String(listObjs(ks, 'Pod').filter((p) => p.spec.nodeName === o.metadata.name).length), o.metadata.annotations?.['machineconfiguration.openshift.io/state'] ?? '-', o.status.nodeInfo.kubeletVersion, age(o, now)];
    },
    tone: (o) => nodeState(o).tone,
  },
  MachineConfigPool: {
    head: ['Configuration', 'Update status', 'Machines', 'Updated', 'Degraded'],
    row: (o) => [o.status?.configuration?.name ?? '-', poolState(o), String(o.status?.machineCount ?? 0), String(o.status?.updatedMachineCount ?? 0), String(o.status?.degradedMachineCount ?? 0)],
    tone: (o) => poolState(o).tone,
  },
  MachineConfig: { head: ['Generated by controller', 'Ignition version', 'Created'], row: (o, now) => [(o.metadata.annotations?.['machineconfiguration.openshift.io/generated-by-controller-version'] ?? '-').slice(0, 12), o.spec?.config?.ignition?.version ?? '-', age(o, now)] },
  ResourceQuota: { head: ['Labels', 'Project annotations', 'Status'], row: quotaRow, tone: quotaTone },
  ClusterResourceQuota: { head: ['Labels', 'Project annotations', 'Status'], row: quotaRow, tone: quotaTone },
  AppliedClusterResourceQuota: { head: ['Labels', 'Project annotations', 'Status'], row: quotaRow, tone: quotaTone },
  RoleBinding: { head: ['Role ref', 'Subject kind', 'Subject name'], row: bindingRow },
  ClusterRoleBinding: { head: ['Role ref', 'Subject kind', 'Subject name'], row: bindingRow },
  ClusterOperator: { head: ['Status', 'Version', 'Message'], row: (o) => [operatorState(o), o.status?.versions?.[0]?.version ?? 'Unknown', (o.status?.conditions ?? []).find((c: J) => (c.type === 'Degraded' && c.status === 'True') || (c.type === 'Progressing' && c.status === 'True'))?.message ?? '-'] },
};

/** How many of a quota's resources are used up. */
function atQuota(o: KObj): number {
  const s: J = o.status?.total ?? o.status ?? {};
  return Object.keys(s.hard ?? {}).filter((k) => amount(k, s.used?.[k] ?? 0) >= amount(k, s.hard[k])).length;
}

function quotaTone(o: KObj): Tone | undefined {
  return atQuota(o) ? 'warn' : undefined;
}

function quotaRow(o: KObj): Cell[] {
  const total = Object.keys(o.spec.hard ?? o.spec.quota?.hard ?? {}).length;
  const full = atQuota(o);
  return [labelsText(o.metadata.labels) || 'No labels', labelsText(o.spec.selector?.annotations) || '-', full ? { text: `${full} ${full === 1 ? 'resource' : 'resources'} reached quota`, tone: 'warn' } : `none are at quota (${total})`];
}

function bindingRow(o: KObj): Cell[] {
  const s: J[] = o.subjects ?? [];
  return [{ text: o.roleRef.name, link: linkTo(o.roleRef.kind, o.metadata.namespace, o.roleRef.name) }, s.map((x) => x.kind).join(', '), s.map((x) => x.name).join(', ')];
}

/** A node as the console words it: its readiness, whether it takes pods, and what the Machine Config Operator does to it. */
function nodeState(o: KObj, ks?: KubeState): { text: string; tone: Tone } {
  const ready = (o.status.conditions ?? []).some((c: J) => c.type === 'Ready' && c.status === 'True');
  const updating = !!ks?.openshift?.mco?.nodes[o.metadata.name];
  return { text: [ready ? 'Ready' : 'Not Ready', ...(o.spec.unschedulable ? ['Scheduling disabled'] : []), ...(updating ? ['Updating'] : [])].join(', '), tone: updating ? 'warn' : !ready ? 'error' : o.spec.unschedulable ? 'warn' : 'ok' };
}

function poolState(o: KObj): { text: string; tone: Tone } {
  const is = (t: string) => condition(o, t)?.status === 'True';
  if (is('Degraded')) return { text: 'Degraded', tone: 'error' };
  if (o.spec.paused) return { text: 'Paused', tone: is('Updated') ? 'ok' : 'error' };
  return is('Updated') ? { text: 'Up to date', tone: 'ok' } : { text: 'Updating', tone: 'warn' };
}

function operatorState(o: KObj): { text: string; tone: Tone } {
  const is = (t: string) => (o.status?.conditions ?? []).some((c: J) => c.type === t && c.status === 'True');
  if (is('Degraded')) return { text: 'Degraded', tone: 'error' };
  if (!is('Available')) return { text: 'Unavailable', tone: 'error' };
  if (is('Progressing')) return { text: 'Progressing', tone: 'warn' };
  return { text: 'Available', tone: 'ok' };
}

function rowsOf(ks: KubeState, res: ResourceInfo, objs: KObj[], now: number): { head: string[]; rows: Row[] } {
  const own = COLUMNS[res.kind] ?? buildColumns(res.kind);
  const nsHead = res.namespaced ? ['Namespace'] : [];
  if (own) return { head: ['Name', ...nsHead, ...own.head], rows: objs.map((o) => ({ name: o.metadata.name, namespace: o.metadata.namespace, link: linkTo(o.kind, o.metadata.namespace, o.metadata.name), tone: own.tone?.(o), cells: own.row(o, now, ks) })) };
  const t = tableOf(ks, res, objs, now);
  return { head: t.head, rows: t.rows.map((r) => ({ name: r.name, namespace: r.namespace, link: linkTo(res.kind, r.namespace, r.name), tone: r.status, cells: r.cells })) };
}

const denied = (title: string, details: string): J => ({ page: 'restricted', title, details });
const notFound: J = { page: 'not-found', title: 'Page Not Found (404)' };
const WATCHED = ['Pod', 'Deployment', 'StatefulSet', 'ReplicaSet', 'DaemonSet', 'Route', 'MachineConfigPool'];
/** Pages about nodes that restart: more simulated time per look, or nobody would wait for the end. */
const SLOW = ['MachineConfigPool', 'Node'];
const nodesMoving = (ks: KubeState) => Object.values(ks.openshift?.mco?.nodes ?? {}).some((u) => !u.refused);
/** Kinds with a form behind their Create button; the others open the YAML editor. */
const FORMS: Record<string, string> = { Project: 'project', Route: 'route', RoleBinding: 'rolebinding' };

export function listPage(ks: KubeState, id: Identity, plural: string, ns: string | undefined, showAll: boolean, now: number): J {
  const res = resourceOf(plural);
  if (!res) return notFound;
  const title = KINDS[plural][1];
  try {
    let objs = res.kind === 'Project' ? projectsOf(ks, id) : listAs(ks, id, res, ns);
    // Role bindings of every project come with the cluster-wide ones; one project shows its own.
    if (res.kind === 'RoleBinding' && !ns) objs = [...listAs(ks, id, infoOf('ClusterRoleBinding')), ...objs];
    // Quotas over several projects are in the same list; a project shows the ones that count it.
    if (res.kind === 'ResourceQuota') {
      const wide = infoOf(ns ? 'AppliedClusterResourceQuota' : 'ClusterResourceQuota');
      if (can(ks, id, 'list', wide, ns)) objs = [...listAs(ks, id, wide, ns), ...objs];
    }
    if (NEWEST_FIRST.includes(res.kind)) objs = [...objs].sort(byNewest);
    const platform = res.kind === 'Project' || res.kind === 'Namespace' ? objs.filter((o) => isPlatform(o.metadata.name)) : [];
    if (!showAll) objs = objs.filter((o) => !platform.includes(o));
    const t = rowsOf(ks, res, objs, now);
    return {
      page: 'list', title, plural, kind: res.kind, namespaced: !!res.namespaced, ...t,
      hidden: platform.length, showAll,
      create: res.kind === 'Project' ? can(ks, id, 'create', { ...res, plural: 'projectrequests' }) : can(ks, id, 'create', res, ns) && !['ClusterOperator', 'Node', 'User', 'Build', 'FileIntegrityNodeStatus'].includes(res.kind),
      form: FORMS[res.kind],
      progressing: SLOW.includes(res.kind) ? nodesMoving(ks) : WATCHED.includes(res.kind) && t.rows.some((r) => r.tone === 'warn'),
      pace: SLOW.includes(res.kind) ? 15 : undefined,
    };
  } catch (e) {
    return denied(title, errorOf(e));
  }
}

export function eventsPage(ks: KubeState, id: Identity, ns: string | undefined, now: number): J {
  try {
    check(ks, id, 'list', infoOf('Event'), ns);
  } catch (e) {
    return denied('Events', errorOf(e));
  }
  const evs = ks.events.filter((e) => !ns || e.namespace === ns).sort((a, b) => b.last - a.last).slice(0, 150);
  return { page: 'events', title: 'Events', events: evs.map((e) => ({ type: e.type, reason: e.reason, message: e.message, count: e.count, age: humanDuration(now - e.last), source: e.source, kind: e.involved.kind, name: e.involved.name, namespace: e.namespace, link: linkTo(e.involved.kind, e.namespace, e.involved.name) })) };
}

// ------------------------------------------------------------------ overview and cluster settings

export function overviewPage(ks: KubeState, id: Identity, now: number): J {
  const pods = listAs(ks, id, infoOf('Pod')).map(podTone);
  const nodes = listAs(ks, id, infoOf('Node'));
  const ops = listAs(ks, id, infoOf('ClusterOperator'));
  const bad = ops.filter((o) => operatorState(o).tone !== 'ok');
  const version = getObj(ks, 'ClusterVersion', undefined, 'version');
  const kubeadmin = !!getObj(ks, 'Secret', 'kube-system', 'kubeadmin');
  return {
    page: 'overview',
    title: 'Overview',
    details: [['Cluster API address', id && ks.openshift ? `https://api.${ks.openshift.name}.${ks.openshift.base}:6443` : ''], ['Cluster ID', version?.spec.clusterID ?? ''], ['Infrastructure provider', 'None'], ['OpenShift version', version?.status?.desired?.version ?? OCP_VERSION], ['Update channel', version?.spec.channel ?? '']],
    status: [
      { label: 'Cluster', tone: bad.length ? 'warn' : 'ok', text: bad.length ? 'Degraded' : '' },
      { label: 'Control Plane', tone: 'ok', text: ks.openshift?.update ? `Updating to ${ks.openshift.update.to}` : '', link: ks.openshift?.update ? '/settings/cluster' : undefined },
      { label: 'Operators', tone: bad.length ? 'error' : 'ok', text: bad.length ? `${bad.length} ${bad.length === 1 ? 'operator' : 'operators'}: ${bad.map((o) => o.metadata.name).join(', ')}` : '', link: '/settings/cluster/clusteroperators' },
    ],
    alerts: [...(kubeadmin ? ['The kubeadmin user still exists. Remove it once another cluster administrator can log in.'] : [])],
    inventory: [
      { label: 'Nodes', count: nodes.length, bad: nodes.filter((n) => !(n.status.conditions ?? []).some((c: J) => c.type === 'Ready' && c.status === 'True')).length, link: '/k8s/cluster/nodes' },
      { label: 'Pods', count: pods.length, bad: pods.filter((t) => t === 'error').length, waiting: pods.filter((t) => t === 'warn').length, link: '/k8s/all-namespaces/pods' },
      { label: 'StorageClasses', count: listObjs(ks, 'StorageClass').length, bad: 0, link: '/k8s/cluster/storageclasses' },
      { label: 'PersistentVolumeClaims', count: listObjs(ks, 'PersistentVolumeClaim').length, bad: 0, link: '/k8s/all-namespaces/persistentvolumeclaims' },
    ],
    events: (eventsPage(ks, id, undefined, now).events as J[]).slice(0, 8),
  };
}

export function clusterSettings(ks: KubeState, id: Identity, tab: string, now: number): J {
  try {
    check(ks, id, 'get', infoOf('ClusterVersion'), undefined, 'version');
  } catch (e) {
    return denied('Cluster Settings', errorOf(e));
  }
  const v = getObj(ks, 'ClusterVersion', undefined, 'version')!;
  const base = { page: 'settings', title: 'Cluster Settings', tab };
  if (tab === 'clusteroperators') return { ...base, ...rowsOf(ks, infoOf('ClusterOperator'), listAs(ks, id, infoOf('ClusterOperator')), now) };
  if (tab === 'globalconfig') return { ...base, mayOAuth: can(ks, id, 'get', infoOf('OAuth'), undefined, 'cluster') };
  const update = updateModel(ks, id, v);
  return { ...base, update, progressing: update.moving, pace: 60, version: v.status.desired.version, channel: v.spec.channel, clusterID: v.spec.clusterID, conditions: v.status.conditions.map((c: J) => ({ type: c.type, status: c.status, message: c.message ?? '' })), history: v.status.history.map((h: J) => [h.version, h.state, h.startedTime, h.completionTime ?? '-']) };
}

// ------------------------------------------------------------------ topology

const PART_OF = 'app.kubernetes.io/part-of';
const CONNECTS = 'app.openshift.io/connects-to';
const LOADS = ['Deployment', 'StatefulSet', 'DaemonSet'];

const podRow = (p: KObj, now: number) => ({ name: p.metadata.name, status: podStatusText(p), tone: podTone(p), restarts: podRestarts(p, now), link: linkTo('Pod', p.metadata.namespace, p.metadata.name) });

/** The workloads of a project with their pods, services and routes, as Topology groups them. */
const newestHash = (ks: KubeState, d: KObj) =>
  listObjs(ks, 'ReplicaSet', d.metadata.namespace).find((r) => r.metadata.ownerReferences?.some((o) => o.uid === d.metadata.uid) && r.metadata.annotations?.['deployment.kubernetes.io/revision'] === d.metadata.annotations?.['deployment.kubernetes.io/revision'])?.metadata.labels?.['pod-template-hash'];

/** Something in the project is on its way: a pod starting or stopping, or a rollout that no failing pod of the new version holds up. */
export function moving(ks: KubeState, ns: string): boolean {
  const pods = listObjs(ks, 'Pod', ns);
  return (
    working(ks, ns) ||
    pods.some((p) => isTerminating(p) || podTone(p) === 'warn') ||
    listObjs(ks, 'Deployment', ns).some((d) => !d.spec.paused && ((d.status?.updatedReplicas ?? 0) !== (d.spec.replicas ?? 1) || (d.status?.replicas ?? 0) > (d.status?.updatedReplicas ?? 0)) && !pods.some((p) => podTone(p) === 'error' && p.metadata.labels?.['pod-template-hash'] === newestHash(ks, d)))
  );
}

export function topologyPage(ks: KubeState, id: Identity, ns: string | undefined, view: string, now: number): J {
  const base = { page: 'topology', title: 'Topology', view };
  if (!ns) return { ...base, projects: projectsOf(ks, id).filter((p) => !isPlatform(p.metadata.name)).map((p) => p.metadata.name) };
  try {
    const pods = listAs(ks, id, infoOf('Pod'), ns);
    const services = listAs(ks, id, infoOf('Service'), ns);
    const routes = listAs(ks, id, infoOf('Route'), ns);
    const loads = LOADS.flatMap((k) => listAs(ks, id, infoOf(k), ns));
    const bare = pods.filter((p) => !p.metadata.ownerReferences?.length);
    const nodes = [...loads, ...bare].map((o) => {
      const mine = o.kind === 'Pod' ? [o] : pods.filter((p) => matches(p.metadata.labels, o.spec.selector));
      const labels = o.kind === 'Pod' ? o.metadata.labels : o.spec.template.metadata?.labels;
      const svcs = services.filter((s) => s.spec.selector && matches(labels, { matchLabels: s.spec.selector }));
      const rts = routes.filter((r) => backendsOf(r).some((b) => svcs.some((s) => s.metadata.name === b.name)));
      const res = infoOf(o.kind);
      const scalable = o.kind === 'Deployment' || o.kind === 'StatefulSet';
      return {
        id: `${o.kind}/${o.metadata.name}`, kind: o.kind, name: o.metadata.name, uid: o.metadata.uid,
        app: o.metadata.labels?.[PART_OF],
        link: linkTo(o.kind, ns, o.metadata.name), apiPath: apiPath(res, ns, o.metadata.name),
        desired: o.kind === 'Pod' ? 1 : o.kind === 'DaemonSet' ? o.status?.desiredNumberScheduled ?? 0 : o.spec.replicas ?? 1,
        pods: mine.map((p) => podRow(p, now)),
        services: svcs.map((s) => ({ name: s.metadata.name, link: linkTo('Service', ns, s.metadata.name), ports: (s.spec.ports ?? []).map((p: J) => `Service port: ${p.name ?? p.port} → Pod port: ${p.targetPort ?? p.port}`) })),
        routes: rts.map((r) => ({ name: r.metadata.name, link: linkTo('Route', ns, r.metadata.name), location: locationOf(r), ok: routeStatus(r).tone === 'ok' })),
        labels: o.metadata.labels ?? {},
        connects: connectsTo(o),
        builds: buildsFor(ks, id, o, now),
        can: { scale: scalable && can(ks, id, 'patch', res, ns, o.metadata.name, 'scale'), edit: can(ks, id, 'update', res, ns, o.metadata.name), delete: can(ks, id, 'delete', res, ns, o.metadata.name) },
      };
    });
    return { ...base, nodes, mayCreate: can(ks, id, 'create', infoOf('Deployment'), ns), progressing: nodes.some((n) => n.pods.some((p) => p.tone === 'warn') || (n.desired !== n.pods.length && !n.pods.some((p) => p.tone === 'error'))) };
  } catch (e) {
    return denied('Topology', errorOf(e));
  }
}

/** Visual connectors: names, or objects with a kind and a name. */
function connectsTo(o: KObj): string[] {
  const raw = o.metadata.annotations?.[CONNECTS];
  if (!raw) return [];
  try {
    const list = JSON.parse(raw) as unknown;
    return Array.isArray(list) ? list.map((x) => (typeof x === 'string' ? x : String((x as J).name))) : [];
  } catch {
    return raw.split(',').map((x) => x.trim());
  }
}

// ------------------------------------------------------------------ one object

export const TABS: Record<string, string[]> = {
  Pod: ['details', 'yaml', 'environment', 'logs', 'events', 'terminal'],
  Deployment: ['details', 'yaml', 'replicasets', 'pods', 'environment', 'events'],
  StatefulSet: ['details', 'yaml', 'pods', 'environment', 'events'],
  DaemonSet: ['details', 'yaml', 'pods', 'environment', 'events'],
  MachineConfigPool: ['details', 'yaml', 'events'],
  FileIntegrity: ['details', 'yaml', 'events'],
  ReplicaSet: ['details', 'yaml', 'pods', 'environment', 'events'],
  Job: ['details', 'yaml', 'pods', 'environment', 'events'],
  Service: ['details', 'yaml', 'pods'],
  Node: ['details', 'yaml', 'pods', 'events'],
  Project: ['details', 'yaml', 'rolebindings', 'events'],
  PersistentVolumeClaim: ['details', 'yaml', 'events'],
  BuildConfig: ['details', 'yaml', 'builds', 'environment', 'events'],
  Build: ['details', 'yaml', 'environment', 'logs', 'events'],
  ImageStream: ['details', 'yaml', 'history'],
  Pipeline: ['details', 'yaml', 'pipelineruns'],
  PipelineRun: ['details', 'yaml', 'taskruns', 'logs', 'events'],
  TaskRun: ['details', 'yaml', 'logs', 'events'],
};

export function detailPage(ks: KubeState, id: Identity, plural: string, ns: string | undefined, name: string, tab: string, now: number, task: string | null = null): J {
  const res = resourceOf(plural);
  if (!res) return notFound;
  const project = res.kind === 'Project';
  try {
    check(ks, id, 'get', res, project ? name : ns, name);
  } catch (e) {
    return denied(name, errorOf(e));
  }
  const o = getObj(ks, res.kind, res.namespaced ? ns : undefined, name);
  if (!o) return { page: 'not-found', title: name, missing: `${KINDS[plural][1].replace(/s$/, '')} "${name}" not found` };
  const inNs = project ? name : ns;
  const tabs = TABS[res.kind] ?? ['details', 'yaml'];
  const template: J | undefined = o.kind === 'Pod' ? o.spec : o.spec?.template?.spec;
  const scalable = ['Deployment', 'StatefulSet', 'ReplicaSet'].includes(o.kind);
  const page: J = {
    page: 'detail', title: name, plural, label: KINDS[plural][1], kind: o.kind, name, namespace: ns, tabs, tab: tabs.includes(tab) ? tab : 'details',
    created: iso(parseIso(o.metadata.creationTimestamp)), age: age(o, now), labels: o.metadata.labels ?? {},
    annotations: Object.fromEntries(Object.entries(o.metadata.annotations ?? {}).filter(([k]) => k !== 'kubectl.kubernetes.io/last-applied-configuration')),
    owner: (o.metadata.ownerReferences ?? []).map((r: J) => ({ kind: r.kind, name: r.name, link: linkTo(r.kind, ns, r.name) })),
    fields: fieldsFor(ks, o, now), apiPath: apiPath(res, ns, name), listPath: res.namespaced ? `/k8s/ns/${ns}/${plural}` : `/k8s/cluster/${plural}`,
    conditions: (o.status?.conditions ?? []).map((c: J) => ({ type: c.type, status: c.status, reason: c.reason ?? '', message: c.message ?? '' })),
    replicas: scalable ? o.spec.replicas ?? 1 : undefined,
    paused: o.kind === 'Deployment' ? !!o.spec.paused : undefined,
    can: {
      edit: can(ks, id, 'update', res, inNs, name),
      delete: can(ks, id, 'delete', res, inNs, name),
      scale: scalable && can(ks, id, 'patch', res, ns, name, 'scale'),
      logs: o.kind === 'Pod' && can(ks, id, 'get', res, ns, name, 'log'),
    },
  };
  Object.assign(page, buildDetail(ks, id, o, page.tab, task, now));
  if (page.tab === 'yaml') page.yaml = kyaml(clean(o));
  if (template?.containers) page.envs = template.containers.map((c: J, index: number) => ({ index, container: c.name, env: c.env ?? [], envFrom: c.envFrom ?? [] }));
  // A build's environment sits in its strategy; the form edits it like a container's.
  const strategy = o.spec?.strategy?.sourceStrategy ? 'sourceStrategy' : o.spec?.strategy?.dockerStrategy ? 'dockerStrategy' : undefined;
  if (['BuildConfig', 'Build'].includes(o.kind) && strategy) page.envs = [{ index: 0, container: 'build', env: o.spec.strategy[strategy].env ?? [], envFrom: [], path: `/spec/strategy/${strategy}/env` }];
  if ((template?.containers || o.kind === 'BuildConfig') && page.tab === 'environment') page.sources = ['ConfigMap', 'Secret'].flatMap((kind) => (can(ks, id, 'list', infoOf(kind), ns) ? listObjs(ks, kind, ns).filter((s) => s.type !== 'kubernetes.io/dockercfg' && !isTerminating(s)).map((s) => ({ kind, name: s.metadata.name, keys: Object.keys(s.data ?? {}) })) : []));
  if (o.kind === 'Pod') page.containers = containersOf(o);
  if (o.kind === 'ConfigMap') page.data = o.data ?? {};
  if (o.kind === 'Secret') {
    page.data = Object.fromEntries(Object.entries(o.data ?? {}).map(([k, v]) => [k, decode(String(v))]));
    page.workloads = LOADS.flatMap((k) => (can(ks, id, 'patch', infoOf(k), ns) ? listObjs(ks, k, ns).map((w) => ({ kind: k, name: w.metadata.name, apiPath: apiPath(infoOf(k), ns, w.metadata.name) })) : []));
  }
  if (o.kind === 'Node') page.unschedulable = !!o.spec.unschedulable;
  if (o.kind === 'MachineConfigPool') page.poolPaused = !!o.spec.paused;
  if (o.kind === 'Group') page.users = o.users ?? [];
  if (o.kind === 'Role' || o.kind === 'ClusterRole') page.rules = (o.rules ?? []).map((r: J) => [(r.verbs ?? []).join(', '), (r.apiGroups ?? []).map((g: string) => g || '""').join(', '), (r.resources ?? r.nonResourceURLs ?? []).join(', '), (r.resourceNames ?? []).join(', ')]);
  if (o.kind === 'Route') {
    const all = backendsOf(o);
    const total = all.reduce((n, b) => n + (b.weight ?? 100), 0);
    page.route = { location: locationOf(o), status: routeStatus(o), tls: o.spec.tls ? { termination: o.spec.tls.termination, insecure: o.spec.tls.insecureEdgeTerminationPolicy ?? '' } : null, backends: all.map((b) => ({ name: b.name, weight: b.weight ?? 100, percent: total ? Math.round(((b.weight ?? 100) * 1000) / total) / 10 : 0, link: linkTo('Service', ns, b.name) })) };
  }
  const selector = o.kind === 'Service' ? o.spec.selector && { matchLabels: o.spec.selector } : o.spec?.selector;
  const related = (kind: string, keep: (x: KObj) => boolean) => {
    try {
      return rowsOf(ks, infoOf(kind), listAs(ks, id, infoOf(kind), kind === 'Pod' && o.kind === 'Node' ? undefined : inNs).filter(keep).sort(NEWEST_FIRST.includes(kind) ? byNewest : () => 0), now);
    } catch (e) {
      return { head: [], rows: [], error: errorOf(e) };
    }
  };
  if (tabs.includes('pods')) page.pods = related('Pod', (p) => (o.kind === 'Node' ? p.spec.nodeName === name : !!selector && matches(p.metadata.labels, selector)));
  if (page.tab === 'replicasets') page.table = related('ReplicaSet', (r) => r.metadata.ownerReferences?.[0]?.uid === o.metadata.uid);
  if (page.tab === 'builds') page.table = related('Build', (b) => b.status?.config?.name === name);
  if (page.tab === 'pipelineruns') page.table = related('PipelineRun', (x) => x.spec.pipelineRef?.name === name);
  if (page.tab === 'taskruns') page.table = related('TaskRun', (x) => x.metadata.ownerReferences?.[0]?.uid === o.metadata.uid);
  if (page.tab === 'rolebindings') page.table = related('RoleBinding', () => true);
  if (page.tab === 'events') {
    if (project) page.events = eventsPage(ks, id, name, now).events ?? [];
    else page.events = can(ks, id, 'list', infoOf('Event'), ns) ? eventRows(ks, o).slice(0, 50).map((e) => ({ ...e, kind: o.kind, name, namespace: ns, age: humanDuration(now - parseIso(e.last)) })) : [];
  }
  const rows: Row[] = page.pods?.rows ?? [];
  page.progressing = WATCHED.includes(o.kind) && (isTerminating(o) || (o.kind === 'Pod' ? podTone(o) === 'warn' : o.kind === 'Route' ? routeStatus(o).tone === 'warn' : rows.some((r) => r.tone === 'warn') || (scalable && !o.spec.paused && (o.status?.readyReplicas ?? 0) !== (o.spec.replicas ?? 1) && rows.every((r) => r.tone !== 'error'))));
  if (SLOW.includes(o.kind)) Object.assign(page, { progressing: nodesMoving(ks), pace: 15 });
  return page;
}

function fieldsFor(ks: KubeState, o: KObj, now: number): [string, string][] {
  switch (o.kind) {
    case 'Project':
      return [['Display name', o.metadata.annotations?.[DISPLAY] || 'No display name'], ['Description', o.metadata.annotations?.['openshift.io/description'] || 'No description'], ['Requester', o.metadata.annotations?.[REQUESTER] || 'No requester'], ['Status', o.status?.phase ?? 'Active'], ['Pods', String(listObjs(ks, 'Pod', o.metadata.name).length)]];
    case 'User':
      return [['Full name', o.fullName || '-'], ['Identities', (o.identities ?? []).join(', ') || '-'], ['Groups', listObjs(ks, 'Group').filter((g) => (g.users ?? []).includes(o.metadata.name)).map((g) => g.metadata.name).join(', ') || '-']];
    case 'Pod':
      return [...fieldsOf(o, now), ['Security context constraint', o.metadata.annotations?.['openshift.io/scc'] ?? '-']];
    case 'MachineConfigPool':
      return [['Update status', poolState(o).text], ['Current configuration', o.status?.configuration?.name ?? '-'], ['Target configuration', o.spec.configuration?.name ?? '-'], ['Total machines', String(o.status?.machineCount ?? 0)], ['Ready machines', String(o.status?.readyMachineCount ?? 0)], ['Updated machines', String(o.status?.updatedMachineCount ?? 0)], ['Unavailable machines', String(o.status?.unavailableMachineCount ?? 0)], ['Max unavailable machines', String(o.spec.maxUnavailable ?? 1)], ['Paused', o.spec.paused ? 'True' : 'False']];
    case 'MachineConfig':
      return [['Ignition version', o.spec?.config?.ignition?.version ?? '-'], ['Files', ((o.spec?.config?.storage?.files ?? []) as J[]).map((f) => f.path).join(', ') || '-'], ['Kernel arguments', (o.spec?.kernelArguments ?? []).join(' ') || '-'], ['OS image URL', o.spec?.osImageURL || '-']];
    case 'FileIntegrity':
      return [['Phase', o.status?.phase ?? 'Pending'], ['Seconds between checks', String(o.spec?.config?.gracePeriod ?? 900)], ['Node statuses', listObjs(ks, 'FileIntegrityNodeStatus', o.metadata.namespace).filter((s) => s.metadata.ownerReferences?.[0]?.name === o.metadata.name).map((s) => `${s.nodeName}: ${s.lastResult?.condition ?? 'Pending'}`).join(', ') || '-']];
    case 'FileIntegrityNodeStatus':
      return [['Node', o.nodeName], ['Last result', o.lastResult?.condition ?? '-'], ['Last check', o.lastResult?.lastProbeTime ?? '-'], ['Files added', String(o.lastResult?.filesAdded ?? 0)], ['Files changed', String(o.lastResult?.filesChanged ?? 0)], ['Files removed', String(o.lastResult?.filesRemoved ?? 0)], ['Result log (ConfigMap)', o.lastResult?.resultConfigMapName ?? '-']];
    case 'PersistentVolumeClaim':
      return [['Status', o.status?.phase ?? ''], ['Requested capacity', o.spec.resources?.requests?.storage ?? ''], ['Capacity', o.status?.capacity?.storage ?? '-'], ['Access modes', (o.spec.accessModes ?? []).join(', ')], ['StorageClass', o.spec.storageClassName ?? '-']];
  }
  return buildFields(o, now) ?? fieldsOf(o, now);
}

// ------------------------------------------------------------------ forms

export function routeFormPage(ks: KubeState, id: Identity, ns: string, name: string | undefined): J {
  const res = infoOf('Route');
  try {
    check(ks, id, name ? 'update' : 'create', res, ns, name);
    const services = listAs(ks, id, infoOf('Service'), ns).map((s) => ({ name: s.metadata.name, labels: s.metadata.labels, ports: (s.spec.ports ?? []).map((p: J) => ({ value: p.name ?? p.targetPort ?? p.port, text: `${p.port} → ${p.targetPort ?? p.port} (${p.protocol ?? 'TCP'})` })) }));
    const route = name ? getObj(ks, 'Route', ns, name) : undefined;
    if (name && !route) return { page: 'not-found', title: name, missing: `Route "${name}" not found` };
    return { page: 'route-form', title: name ? 'Edit Route' : 'Create Route', services, object: route && clean(route), apiPath: apiPath(res, ns, name ?? '') };
  } catch (e) {
    return denied(name ? 'Edit Route' : 'Create Route', errorOf(e));
  }
}

export function bindingFormPage(ks: KubeState, id: Identity, ns: string | undefined): J {
  try {
    check(ks, id, 'create', infoOf(ns ? 'RoleBinding' : 'ClusterRoleBinding'), ns);
  } catch (e) {
    return denied('Create RoleBinding', errorOf(e));
  }
  const roles = [...(ns && can(ks, id, 'list', infoOf('Role'), ns) ? listObjs(ks, 'Role', ns).map((r) => ({ kind: 'Role', name: r.metadata.name })) : []), ...listObjs(ks, 'ClusterRole').map((r) => ({ kind: 'ClusterRole', name: r.metadata.name }))];
  return { page: 'binding-form', title: 'Create RoleBinding', roles, mayCluster: can(ks, id, 'create', infoOf('ClusterRoleBinding')), projects: projectsOf(ks, id).filter((p) => !isPlatform(p.metadata.name)).map((p) => p.metadata.name) };
}

/** Deploy Image, +Add and Import YAML: pages about one project. */
export function addPage(ks: KubeState, id: Identity, ns: string | undefined, page: 'add' | 'deploy-image' | 'import-yaml' | 'import-git'): J {
  const title = { add: '+Add', 'import-git': 'Import from Git', 'deploy-image': 'Deploy Image', 'import-yaml': 'Import YAML' }[page];
  const applications = ns ? [...new Set(LOADS.flatMap((k) => (can(ks, id, 'list', infoOf(k), ns) ? listObjs(ks, k, ns).map((o) => o.metadata.labels?.[PART_OF]) : [])).filter(Boolean))] : [];
  if (page === 'import-git')
    try {
      return importPage(ks, id, ns, applications as string[]);
    } catch (e) {
      return denied(title, errorOf(e));
    }
  return { page, title, applications, kinds: page === 'import-yaml' ? RESOURCES.map((r) => ({ kind: r.shownKind ?? r.kind, group: groupOf(r), apiVersion: r.apiVersion, plural: r.plural, namespaced: !!r.namespaced })) : undefined };
}
