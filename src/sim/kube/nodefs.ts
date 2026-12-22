/**
 * A node's own root filesystem, as `kubectl debug node/NAME` mounts it at /host.
 * kubeadm nodes are machines (their files are the machine's); kind nodes get a small node image kept in
 * `ks.nodeFs`, with the kubelet's config and the pods' log files under /var/log/pods.
 * Private registries in `ks.registryHosts` resolve only through a node's /etc/hosts (containerd uses the
 * node's resolver), so a node that misses the line can't pull from them.
 */
import { buildTree } from '../state';
import type { SimState } from '../state';
import type { DirNode } from '../vfs/types';
import { Vfs } from '../vfs/vfs';
import { listObjs, nodesOf } from './cluster';
import { fullRef } from './images';
import type { KubeState } from './types';

const ROOT = { name: 'root', groups: ['root'] };

function kubeletConfig(): string {
  return `apiVersion: kubelet.config.k8s.io/v1beta1
authentication:
  anonymous:
    enabled: false
  webhook:
    cacheTTL: 0s
    enabled: true
  x509:
    clientCAFile: /etc/kubernetes/pki/ca.crt
authorization:
  mode: Webhook
cgroupDriver: systemd
cgroupRoot: /kubelet
clusterDNS:
- 10.96.0.10
clusterDomain: cluster.local
containerRuntimeEndpoint: unix:///run/containerd/containerd.sock
evictionHard:
  imagefs.available: 0%
  nodefs.available: 0%
  nodefs.inodesFree: 0%
failSwapOn: false
imageGCHighThresholdPercent: 100
kind: KubeletConfiguration
maxPods: 110
rotateCertificates: true
staticPodPath: /etc/kubernetes/manifests
`;
}

function synthNode(ks: KubeState, node: string, now: number): DirNode {
  const ip = nodesOf(ks).find((n) => n.name === node)?.ip ?? '172.18.0.3';
  return buildTree(
    {
      etc: {
        hostname: `${node}\n`,
        hosts: `127.0.0.1\tlocalhost\n::1\tlocalhost ip6-localhost ip6-loopback\n${ip}\t${node}\n`,
        'os-release': 'PRETTY_NAME="Debian GNU/Linux 12 (bookworm)"\nNAME="Debian GNU/Linux"\nVERSION_ID="12"\nID=debian\n',
        'resolv.conf': 'nameserver 172.18.0.1\noptions ndots:0\n',
        kubernetes: { manifests: {}, pki: {} },
        containerd: { 'config.toml': 'version = 2\n\n[plugins."io.containerd.grpc.v1.cri"]\n  sandbox_image = "registry.k8s.io/pause:3.10"\n' },
      },
      var: { lib: { kubelet: { 'config.yaml': kubeletConfig() } }, log: { pods: {}, containers: {} } },
      tmp: {},
      root: {},
      usr: { bin: {} },
      bin: {},
    },
    'root',
    'root',
    now,
  );
}

/** The node's root directory (persisted), with fresh pod log files. */
export function nodeRoot(host: SimState, ks: KubeState, node: string, now: number): DirNode {
  const m = host.machines?.[node];
  const root = m ? m.fs : ((ks.nodeFs ??= {})[node] ??= synthNode(ks, node, now));
  if (!m) writePodLogs(ks, node, root, now);
  return root;
}

const criTime = (ms: number) => new Date(ms).toISOString().replace(/\.(\d+)Z$/, (_m, f: string) => `.${f.padEnd(9, '0')}Z`);

/** /var/log/pods/<ns>_<pod>_<uid>/<container>/<restarts>.log in the CRI log format, as the kubelet writes them. */
function writePodLogs(ks: KubeState, node: string, root: DirNode, now: number): void {
  const v = new Vfs(root, ROOT, () => now);
  if (v.exists('/var/log/pods')) v.remove('/var/log/pods', { recursive: true });
  v.mkdir('/var/log/pods', { parents: true });
  for (const pod of listObjs(ks, 'Pod')) {
    if (pod.spec?.nodeName !== node) continue;
    const rt = ks.runtime[pod.metadata.uid];
    for (const c of pod.spec.containers ?? []) {
      const cs = rt?.containers[c.name];
      if (!cs?.runs.length) continue;
      const dir = `/var/log/pods/${pod.metadata.namespace}_${pod.metadata.name}_${pod.metadata.uid}/${c.name}`;
      v.mkdir(dir, { parents: true });
      // The kubelet keeps the current run and the one before it.
      const first = Math.max(0, cs.runs.length - 2);
      cs.runs.slice(first).forEach((run, i) => {
        v.writeFile(`${dir}/${first + i}.log`, run.logs.map((l) => `${criTime(l.time)} stdout F ${l.text}\n`).join(''));
      });
    }
  }
}

/** Write mission files into a node (`initialState.kubeNodeFiles`). */
export function seedNodeFiles(host: SimState, ks: KubeState, files: Record<string, Record<string, string>>, now: number): void {
  for (const [node, byPath] of Object.entries(files)) {
    const v = new Vfs(nodeRoot(host, ks, node, now), ROOT, () => now);
    for (const [path, content] of Object.entries(byPath)) {
      v.mkdir(path.replace(/\/[^/]+$/, '') || '/', { parents: true });
      v.writeFile(path, content);
    }
  }
}

/**
 * Can this node pull the image? Only a registry listed in `ks.registryHosts` needs the node's /etc/hosts;
 * the answer is containerd's error when the name doesn't resolve.
 */
export function nodePullError(host: SimState, ks: KubeState, node: string, image: string, now: number): string | null {
  const full = fullRef(image.replace(/(:[^:/@]+)@sha256:[0-9a-f]+$/, '$1'));
  const registry = full.split('/')[0];
  if (!ks.registryHosts?.[registry]) return null;
  const hosts = (() => {
    try {
      return new Vfs(nodeRoot(host, ks, node, now), ROOT).readFile('/etc/hosts');
    } catch {
      return '';
    }
  })();
  const listed = hosts.split('\n').some((l) => {
    const [ip, ...names] = l.replace(/#.*/, '').trim().split(/\s+/);
    return ip === ks.registryHosts![registry] && names.includes(registry);
  });
  if (listed) return null;
  const path = full.slice(registry.length + 1).replace(/:([^:]+)$/, '/manifests/$1');
  return `failed to pull and unpack image "${full}": failed to resolve reference "${full}": failed to do request: Head "https://${registry}/v2/${path}": dial tcp: lookup ${registry} on 172.18.0.1:53: no such host`;
}
