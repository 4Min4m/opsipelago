/** Kubernetes pack: kubectl, Helm, Argo CD and CI (gh, glab, npm), their checks and the starting cluster. */
import { seedNodeFiles } from '../../sim/kube/nodefs';
import './docker';
import '../../sim/packs/kube';
import { parseAllDocuments } from 'yaml';
import { installArgo } from '../../sim/kube/argocd';
import { installChaosMesh } from '../../sim/kube/chaos';
import { installCertManager, isrgRootPem } from '../../sim/certmanager';
import { installGatewayApi } from '../../sim/gateway';
import { installOpenShift, loginAs, seededPassword } from '../../sim/openshift/cluster';
import { installKyverno } from '../../sim/kyverno';
import { Vfs } from '../../sim/vfs/vfs';
import { installIstio } from '../../sim/kube/mesh';
import { clusterOf, clusterSpec, createKubeState, putObj } from '../../sim/kube/cluster';
import { seedGpus } from '../../sim/kube/gpu';
import { buildTree } from '../../sim/state';
import { addCluster, withContext } from '../../sim/kube/contexts';
import { reconcile } from '../../sim/kube/controllers';
import { admit } from '../../sim/kube/manifest';
import { forgeRepo } from '../../sim/forge';
import { seedPulls } from '../../sim/ci/seed';
import { seedJenkins, seedJenkinsBuilds } from '../../sim/ci/jenkins/seed';
import { CiCheck, describeCi, evaluateCi } from '../ciChecks';
import { CI_CHECK_TYPES } from '../checkTypes';
import { registerSeeder } from '../initialState';
import { SEED_KEYS } from '../packTable';
import { describeKube, evaluateKube, KubeCheck } from '../kubeChecks';
import { registerChecks } from '../validators';

const isCi = (type: string) => (CI_CHECK_TYPES as readonly string[]).includes(type);

registerChecks('kube', {
  describe: (c) => (isCi(c.type) ? describeCi(c as CiCheck) : describeKube(c as KubeCheck)),
  evaluate: (c, state) => (isCi(c.type) ? evaluateCi(c as CiCheck, state) : evaluateKube(c as KubeCheck, state)),
});

registerSeeder('kube', {
  keys: SEED_KEYS.kube,
  before(state, spec) {
    if (spec.jenkins) seedJenkins(state, spec.jenkins);
    if (spec.projects) state.projects = { ...(state.projects ?? {}), ...spec.projects };
    if (spec.kubeClusters?.length) {
      spec.kubeClusters.forEach((c, i) => {
        const ks = createKubeState(state.clock, clusterSpec(c.context, c.workers ?? 2, 100 + i));
        // Mission images are in the registry every cluster pulls from.
        Object.assign(ks.images, spec.kubeImages ?? {});
        addCluster(state, ks);
      });
      reconcile(state);
      for (const c of spec.kubeClusters) {
        if (!c.manifests) continue;
        withContext(state, c.context, () => {
          const ks = clusterOf(state);
          reconcile(state);
          for (const doc of parseAllDocuments(c.manifests!).map((d) => d.toJS()).filter(Boolean)) {
            const r = admit(ks, doc, state.clock, { source: 'mission', mode: 'apply', lastApplied: true });
            if (r.action === 'created') putObj(ks, r.obj);
          }
        });
      }
      // Let every cluster run for a while (settle the workloads) before the candidate arrives.
      state.clock += 300_000;
      for (const c of spec.kubeClusters) withContext(state, c.context, () => reconcile(state));
    }
    if (spec.kubeRegistries || spec.kubeNodeFiles) {
      const ks = clusterOf(state);
      if (spec.kubeRegistries) ks.registryHosts = { ...(ks.registryHosts ?? {}), ...spec.kubeRegistries };
      if (spec.kubeNodeFiles) seedNodeFiles(state, ks, spec.kubeNodeFiles, state.clock);
    }
    if (spec.openshift) {
      installOpenShift(state, spec.openshift);
      reconcile(state);
    }
    if (spec.kubeImages || spec.kubeManifests || spec.kubeLoad || spec.argocd || spec.chaosMesh || spec.istio || spec.certManager || spec.gatewayApi || spec.kyverno || spec.kubeGpus) {
      const ks = clusterOf(state);
      if (spec.kubeGpus) seedGpus(ks, spec.kubeGpus);
      Object.assign(ks.images, spec.kubeImages ?? {});
      if (spec.argocd) installArgo(ks, state.clock);
      if (spec.chaosMesh) installChaosMesh(ks, state.clock);
      if (spec.gatewayApi) installGatewayApi(ks, state.clock);
      if (spec.kyverno) installKyverno(ks, state.clock);
      if (spec.certManager) {
        installCertManager(ks, state.clock);
        // Every distribution's trust store carries the Let's Encrypt root.
        const v = new Vfs(state.fs, { name: 'root', groups: ['root'] }, () => state.clock);
        v.mkdir('/etc/ssl/certs', { parents: true });
        v.writeFile('/etc/ssl/certs/ISRG_Root_X1.pem', isrgRootPem(state.clock));
      }
      if (spec.istio) installIstio(ks, state.clock, typeof spec.istio === 'string' ? spec.istio : 'default');
      if (spec.kubeLoad) ks.load = { ...(ks.load ?? {}), ...spec.kubeLoad };
      reconcile(state);
      for (const doc of parseAllDocuments(spec.kubeManifests ?? '').map((d) => d.toJS()).filter(Boolean)) {
        const r = admit(ks, doc, state.clock, { source: 'mission', mode: 'apply', lastApplied: true });
        if (r.action === 'created') putObj(ks, r.obj);
      }
      for (const [pv, files] of Object.entries(spec.kubeVolumes ?? {})) (ks.volumes ??= {})[pv] = buildTree(files, 'root', 'root', state.clock);
      if (spec.argoApps) {
        // Let Argo CD come up first, then create the Applications.
        state.clock += 60_000;
        reconcile(state);
        for (const doc of parseAllDocuments(spec.argoApps).map((d) => d.toJS()).filter(Boolean)) {
          const r = admit(ks, doc, state.clock, { source: 'mission', mode: 'apply', lastApplied: true });
          if (r.action === 'created') putObj(ks, r.obj);
        }
        // Let the Applications sync the starting state before setup changes anything in Git.
        state.clock += 120_000;
        reconcile(state);
      }
      // Without setup commands the cluster still runs for `setupAge` before the learner arrives.
      if ((spec.kubeManifests || spec.argocd || spec.chaosMesh || spec.istio || spec.certManager || spec.gatewayApi || spec.kyverno) && !spec.setup?.length) {
        state.clock += (spec.setupAge ?? 300) * 1000;
        reconcile(state);
      }
    }
    if (spec.openshift?.login) loginAs(state, clusterOf(state), spec.openshift.login, seededPassword(spec.openshift, spec.openshift.login));
  },
  after(state, spec) {
    // After setup: setup commands may push the branches these pull requests come from.
    for (const [url, rules] of Object.entries(spec.branchProtection ?? {})) forgeRepo(state, url).protection = structuredClone(rules);
    for (const [url, pulls] of Object.entries(spec.pullRequests ?? {})) seedPulls(state, url, pulls);
    if (spec.jenkins) seedJenkinsBuilds(state, spec.jenkins);
  },
});
