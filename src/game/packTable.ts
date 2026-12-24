/** Which pack owns which `initialState` fields. Names only, so it can be read before a pack is loaded. */
import type { PackId } from '../sim/registry';
import type { InitialStateSpec } from './types';

export const SEED_KEYS: Record<PackId, (keyof InitialStateSpec)[]> = {
  git: ['gitHosted'],
  docker: ['forge', 'registryImages'],
  kube: ['projects', 'pullRequests', 'branchProtection', 'kubeClusters', 'kubeImages', 'kubeManifests', 'kubeLoad', 'kubeRegistries', 'kubeNodeFiles', 'kubeVolumes', 'argocd', 'argoApps', 'chaosMesh', 'istio', 'certManager', 'gatewayApi', 'kyverno', 'openshift', 'jenkins'],
  cloud: ['aws'],
  // The nodes' graphics cards are put in by the kube seeder; the ops pack has the model servers that use them.
  ops: ['observability', 'crossplane', 'grafana', 'kubeGpus', 'keda', 'llmTraffic'],
  ml: ['mlflow', 'datasets'],
  platform: ['vault', 'postgres', 'kafka', 'pgadmin', 'redis'],
  storage: ['storage'],
};
