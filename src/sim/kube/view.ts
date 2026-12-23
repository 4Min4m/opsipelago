import type { SimState } from '../state';
import { section, Status, TopoEdge, TopoNode, TopologyView, TopoSection } from '../views';
import { listObjs } from './cluster';
import { isPodReady } from './controllers';
import { podStatusText } from './printers';
import type { J, KObj, KubeState } from './types';

const SYSTEM = new Set(['kube-system', 'kube-public', 'kube-node-lease', 'local-path-storage', 'ingress-nginx']);
const WORKLOADS = ['Deployment', 'StatefulSet', 'DaemonSet', 'Job', 'CronJob'];

const matches = (selector: Record<string, string> | undefined, labels: Record<string, string> = {}) =>
  !!selector && Object.keys(selector).length > 0 && Object.entries(selector).every(([k, v]) => labels[k] === v);

function podStatus(p: KObj): Status {
  const text = podStatusText(p);
  if (text === 'Completed' || text === 'Succeeded') return 'off';
  if (isPodReady(p)) return 'ok';
  return ['Pending', 'ContainerCreating', 'PodInitializing', 'Running', 'Terminating'].includes(text) ? 'warn' : 'bad';
}

/** The top-level workload that owns a pod (Pod → ReplicaSet → Deployment, Pod → Job → CronJob). */
function ownerOf(ks: KubeState, obj: KObj): KObj | undefined {
  const ref = obj.metadata.ownerReferences?.[0];
  if (!ref) return undefined;
  const owner = listObjs(ks, ref.kind, obj.metadata.namespace).find((o) => o.metadata.name === ref.name);
  return owner ? (ownerOf(ks, owner) ?? owner) : undefined;
}

function namespaceSection(ks: KubeState, ns: string): TopoSection | null {
  const nodes: TopoNode[] = [];
  const edges: TopoEdge[] = [];
  const pods = listObjs(ks, 'Pod', ns);
  for (const p of pods) {
    const id = `Pod/${p.metadata.name}`;
    const text = podStatusText(p);
    nodes.push({ id, kind: 'Pod', label: p.metadata.name, layer: 2, status: podStatus(p), detail: `${text}${p.spec?.nodeName ? ` · ${p.spec.nodeName}` : ''}` });
    const owner = ownerOf(ks, p);
    if (owner) edges.push({ from: id, to: `${owner.kind}/${owner.metadata.name}` });
  }
  for (const kind of WORKLOADS) {
    for (const w of listObjs(ks, kind, ns)) {
      const want = w.spec?.replicas;
      const ready = w.status?.readyReplicas ?? w.status?.numberReady ?? 0;
      const counted = kind === 'Deployment' || kind === 'StatefulSet';
      nodes.push({
        id: `${kind}/${w.metadata.name}`,
        kind,
        label: w.metadata.name,
        layer: 3,
        status: counted ? (ready >= (want ?? 1) ? 'ok' : ready > 0 ? 'warn' : want === 0 ? 'off' : 'bad') : undefined,
        detail: counted ? `${ready}/${want ?? 1} ready` : kind === 'CronJob' ? w.spec?.schedule : undefined,
      });
    }
  }
  for (const s of listObjs(ks, 'Service', ns)) {
    if (ns === 'default' && s.metadata.name === 'kubernetes') continue;
    const id = `Service/${s.metadata.name}`;
    const backends = pods.filter((p) => matches(s.spec?.selector, p.metadata.labels));
    const ready = backends.filter(isPodReady).length;
    const ports = (s.spec?.ports ?? []).map((p: { port: number; nodePort?: number }) => (p.nodePort ? `${p.port}:${p.nodePort}` : String(p.port))).join(',');
    nodes.push({
      id,
      kind: 'Service',
      label: s.metadata.name,
      layer: 1,
      status: ready > 0 ? 'ok' : s.spec?.selector ? 'bad' : undefined,
      detail: `${s.spec?.type ?? 'ClusterIP'} ${ports}${ready === 0 && s.spec?.selector ? ' · no endpoints' : ''}`,
    });
    for (const p of backends) edges.push({ from: id, to: `Pod/${p.metadata.name}`, dashed: !isPodReady(p) });
  }
  for (const ing of listObjs(ks, 'Ingress', ns)) {
    const id = `Ingress/${ing.metadata.name}`;
    const rules: { host?: string; http?: { paths?: { path?: string; backend?: { service?: { name?: string } } }[] } }[] = ing.spec?.rules ?? [];
    nodes.push({ id, kind: 'Ingress', label: ing.metadata.name, layer: 0, detail: rules.map((r) => r.host ?? '*').join(', ') });
    for (const r of rules) {
      for (const path of r.http?.paths ?? []) {
        const name = path.backend?.service?.name;
        if (!name) continue;
        const target = `Service/${name}`;
        if (!nodes.some((n) => n.id === target)) nodes.push({ id: target, kind: 'Service', label: name, layer: 1, status: 'bad', detail: 'not found' });
        edges.push({ from: id, to: target, dashed: nodes.find((n) => n.id === target)?.status === 'bad' });
      }
    }
  }
  for (const r of listObjs(ks, 'Route', ns)) {
    const id = `Route/${r.metadata.name}`;
    nodes.push({ id, kind: 'Route', label: r.metadata.name, layer: 0, detail: r.spec.host ?? '' });
    for (const b of [r.spec.to, ...(r.spec.alternateBackends ?? [])] as J[]) {
      const target = `Service/${b.name}`;
      if (!nodes.some((n) => n.id === target)) nodes.push({ id: target, kind: 'Service', label: b.name, layer: 1, status: 'bad', detail: 'not found' });
      edges.push({ from: id, to: target, dashed: b.weight === 0 || nodes.find((n) => n.id === target)?.status === 'bad' });
    }
  }
  if (!nodes.length) return null;
  return section(`namespace ${ns}`, ['Ingress', 'Services', 'Pods', 'Workloads'], nodes, edges);
}

/** Per namespace: ingresses → services → pods ← the workloads that own them. */
export const kubeView: TopologyView = {
  kind: 'topology',
  id: 'kube',
  title: 'Kubernetes',
  icon: '🎛️',
  available: (state: SimState) => !!state.kube && kubeView.build(state).length > 0,
  build(state) {
    const ks = state.kube;
    if (!ks) return [];
    const namespaces = listObjs(ks, 'Namespace').map((n) => n.metadata.name).filter((n) => !SYSTEM.has(n) && !/^openshift(-|$)|^kube-/.test(n) && !(ks.openshift && (n === 'nfs-client-provisioner' || (n === 'default' && !listObjs(ks, 'Pod', n).length))));
    // The current namespace first.
    namespaces.sort((a, b) => Number(b === ks.namespace) - Number(a === ks.namespace));
    return namespaces.map((ns) => namespaceSection(ks, ns)).filter((s): s is TopoSection => s !== null);
  },
};
