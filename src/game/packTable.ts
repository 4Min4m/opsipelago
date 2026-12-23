/** Which pack owns which `initialState` fields. Names only, so it can be read before a pack is loaded. */
import type { PackId } from '../sim/registry';
import type { InitialStateSpec } from './types';

export const SEED_KEYS: Record<PackId, (keyof InitialStateSpec)[]> = {
  git: ['gitHosted'],
  docker: ['forge', 'registryImages'],
  kube: ['projects', 'pullRequests', 'branchProtection', 'kubeClusters', 'kubeImages', 'kubeManifests', 'kubeLoad', 'kubeRegistries', 'kubeNodeFiles', 'argocd', 'argoApps', 'chaosMesh', 'istio', 'certManager', 'gatewayApi', 'kyverno', 'openshift', 'jenkins'],
  cloud: ['aws'],
  ops: ['observability', 'crossplane', 'grafana'],
  ml: ['mlflow', 'datasets'],
  platform: ['vault', 'postgres', 'kafka', 'pgadmin', 'redis'],
  storage: ['storage'],
};
