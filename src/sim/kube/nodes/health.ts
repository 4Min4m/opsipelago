/** Is a control-plane component of a kubeadm cluster running? (kind clusters are always healthy.) */
import { getObj, nodesOf } from '../cluster';
import type { KObj, KubeState } from '../types';
import type { SimState } from '../../state';

export type Component = 'etcd' | 'kube-apiserver' | 'kube-controller-manager' | 'kube-scheduler';

export const isKubeadm = (ks: KubeState) => ks.cluster?.flavor === 'kubeadm';
export const controlPlaneNode = (ks: KubeState) => nodesOf(ks).find((n) => n.controlPlane) ?? nodesOf(ks)[0];

export function componentPod(ks: KubeState, c: Component): KObj | undefined {
  return getObj(ks, 'Pod', 'kube-system', `${c}-${controlPlaneNode(ks).name}`);
}

export function componentUp(ks: KubeState, c: Component): boolean {
  if (!isKubeadm(ks)) return true;
  const pod = componentPod(ks, c);
  if (!pod || pod.metadata.deletionTimestamp) return false;
  return (pod.status?.containerStatuses ?? []).some((s: { state?: { running?: unknown } }) => !!s.state?.running);
}

/** The API server answers only while it and etcd run. */
export const apiUp = (ks: KubeState) => componentUp(ks, 'kube-apiserver') && componentUp(ks, 'etcd');

/** Is the kubelet of this node running? (Pods on a node without a kubelet don't change.) */
export function kubeletUp(host: SimState, ks: KubeState, node: string): boolean {
  // An OpenShift node that restarts into a new configuration.
  if (ks.openshift) return ks.openshift.mco?.nodes[node]?.phase !== 'reboot';
  if (!isKubeadm(ks)) return true;
  const m = host.machines?.[node];
  return !m || m.systemd?.units['kubelet.service']?.active === 'active';
}
