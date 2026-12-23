/**
 * Several clusters on one workstation, as in the CKA/CKAD/CKS exams: the active cluster is
 * `state.kube` (everything reads it), the others wait in `state.kubeClusters` by context name.
 * `kubectl config use-context` swaps them; `kubectl --context X` swaps for one command.
 */
import type { SimState } from '../state';
import { KubectlError } from './cli/common';
import { clusterOf } from './cluster';
import type { KubeState } from './types';
import { swapContext } from '../kubeContext';
import { provisionNodes } from './nodes/provision';

const hostOf = (state: SimState) => state.context?.host ?? state;

/** Every context name, sorted (the active one included). */
export function contextNames(state: SimState): string[] {
  const host = hostOf(state);
  const active = clusterOf(host).currentContext;
  return [active, ...Object.keys(host.kubeClusters ?? {})].sort();
}

/** The cluster behind a context (active or parked), or undefined. */
export function clusterFor(state: SimState, name: string): KubeState | undefined {
  const host = hostOf(state);
  const ks = clusterOf(host);
  return ks.currentContext === name ? ks : host.kubeClusters?.[name];
}

/** Make `name` the active context; throws kubectl's error for an unknown one. */
export function useContext(state: SimState, name: string): void {
  clusterOf(hostOf(state));
  if (!swapContext(state, name)) throw new KubectlError(`error: no context exists with the name: "${name}"`);
}

/** Run `fn` with `name` active, then switch back (kubectl --context, checks on one cluster). */
export function withContext<T>(state: SimState, name: string | undefined, fn: () => T): T {
  if (!name) return fn();
  const before = clusterOf(hostOf(state)).currentContext;
  useContext(state, name);
  try {
    return fn();
  } finally {
    useContext(state, before);
  }
}

/** Add a cluster under a context name (it becomes active when there is no cluster yet). */
export function addCluster(state: SimState, ks: KubeState): void {
  const host = hostOf(state);
  provisionNodes(host, ks);
  // Images already in the registry are pullable from every cluster.
  const pushed = Object.keys(host.registry?.images ?? {});
  if (pushed.length) ks.pushed = [...new Set([...(ks.pushed ?? []), ...pushed])];
  if (!host.kube) {
    host.kube = ks;
    return;
  }
  if (host.kube.currentContext === ks.currentContext) throw new Error(`context ${ks.currentContext} exists`);
  host.kubeClusters = { ...(host.kubeClusters ?? {}), [ks.currentContext]: ks };
}
