/**
 * GPUs on the simulated cluster: extended resources (`nvidia.com/gpu`, or any other `vendor/thing`) and NVIDIA's
 * device plugin. A card in a node is only hardware; the kubelet offers it to pods while the plugin runs there.
 */
import { addNode, listObjs } from './cluster';
import { registerContainerProgram } from './extensions';
import type { J, KObj, KubeState } from './types';

export const GPU = 'nvidia.com/gpu';
export const PLUGIN_IMAGE = 'nvcr.io/nvidia/k8s-device-plugin:v0.20.2';

export interface NodeGpus {
  count: number;
  /** As the node's label shows it ("NVIDIA-L4"). */
  product: string;
  /** Memory a program can use on one card, in GiB. */
  memoryGi: number;
}

export interface GpuNodeSpec extends NodeGpus {
  node: string;
  /** Keep other pods away with the usual taint `nvidia.com/gpu=present:NoSchedule`. */
  taint?: boolean;
  /** Size of the node, when the lab's 2 CPUs and 4 GB are too small. */
  cpu?: string;
  memory?: string;
}

/** Resource names with a domain are extended resources: whole numbers, never overcommitted. */
export const isExtended = (name: string) => name.includes('/') && !/(^|\.)kubernetes\.io\//.test(name);

/** What a pod asks for beyond CPU and memory. */
export function extendedRequests(pod: { spec?: J }): Record<string, number> {
  const out: Record<string, number> = {};
  for (const c of pod.spec.containers ?? []) {
    for (const [k, v] of Object.entries({ ...(c.resources?.limits ?? {}), ...(c.resources?.requests ?? {}) })) if (isExtended(k)) out[k] = (out[k] ?? 0) + Number(v);
  }
  return out;
}

/** The API server's rules for extended resources in one container. */
export function extendedProblems(res: J, path: string): string[] {
  const errs: string[] = [];
  for (const kind of ['limits', 'requests']) {
    for (const [k, v] of Object.entries(res[kind] ?? {})) if (isExtended(k) && !/^\d+$/.test(String(v))) errs.push(`${path}.resources.${kind}[${k}]: Invalid value: ${JSON.stringify(String(v))}: must be an integer`);
  }
  for (const [k, v] of Object.entries(res.requests ?? {})) {
    if (!isExtended(k)) continue;
    if (res.limits?.[k] === undefined) errs.push(`${path}.resources.limits: Required value: Limit must be set for non overcommitable resources`);
    else if (Number(res.limits[k]) !== Number(v)) errs.push(`${path}.resources.requests: Invalid value: "${v}": must be equal to ${k} limit of ${res.limits[k]}`);
  }
  return errs;
}

const isPlugin = (image: string) => image.startsWith('nvcr.io/nvidia/k8s-device-plugin:');

/** The kubelet's view: a node offers its cards while a device plugin runs on it, and 0 once the plugin is gone. */
export function gpuController(ks: KubeState): void {
  if (!ks.gpus) return;
  for (const n of listObjs(ks, 'Node')) {
    const have = ks.gpus[n.metadata.name];
    if (!have) continue;
    const served = listObjs(ks, 'Pod').some((p) => p.spec.nodeName === n.metadata.name && (p.spec.containers ?? []).some((c: J) => isPlugin(c.image) && ks.runtime[p.metadata.uid]?.containers[c.name]?.state === 'running'));
    if (served) {
      n.status.capacity[GPU] = String(have.count);
      n.status.allocatable[GPU] = String(have.count);
    } else if (n.status.allocatable[GPU] !== undefined) n.status.allocatable[GPU] = '0';
  }
}

/** The card a running pod was given, if it asked for one. */
export function gpuOf(ks: KubeState, pod: KObj): NodeGpus | undefined {
  return extendedRequests(pod)[GPU] ? ks.gpus?.[pod.spec.nodeName] : undefined;
}

registerContainerProgram((_host, ks, pod, c) => {
  if (!isPlugin(String(c.image))) return undefined;
  const found = ks.gpus?.[pod.spec.nodeName];
  const lines = found
    ? ['Starting FS watcher for /var/lib/kubelet/device-plugins', 'Retrieving plugins.', "Starting GRPC server for 'nvidia.com/gpu'", "Starting to serve 'nvidia.com/gpu' on /var/lib/kubelet/device-plugins/nvidia-gpu.sock", "Registered device plugin for 'nvidia.com/gpu' with Kubelet"]
    : ['Starting FS watcher for /var/lib/kubelet/device-plugins', 'Retrieving plugins.', 'No devices found. Waiting indefinitely.'];
  return { logs: lines.map((text) => ({ at: 0, text })) };
});

/** Put cards into nodes (and the plugin's image into the registry); a node the cluster doesn't have joins it. */
export function seedGpus(ks: KubeState, specs: GpuNodeSpec[]): void {
  ks.images[PLUGIN_IMAGE] = { logs: [], memMi: 18, cpuM: 1 };
  for (const s of specs) {
    const n = listObjs(ks, 'Node').find((x) => x.metadata.name === s.node) ?? addNode(ks, s.node);
    (ks.gpus ??= {})[s.node] = { count: s.count, product: s.product, memoryGi: s.memoryGi };
    n.metadata.labels = { ...n.metadata.labels, 'nvidia.com/gpu.present': 'true', 'nvidia.com/gpu.product': s.product };
    for (const k of ['cpu', 'memory'] as const) if (s[k]) n.status.capacity[k] = n.status.allocatable[k] = s[k];
    if (s.taint) n.spec.taints = [...(n.spec.taints ?? []), { effect: 'NoSchedule', key: GPU, value: 'present' }];
  }
}
