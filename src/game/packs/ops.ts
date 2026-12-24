/** Operations pack: Prometheus, Alertmanager, Loki and the security tools, their checks and the monitoring stack. */
import './cloud';
import './kube';
import '../../sim/packs/ops';
import { backdateRules, installStack } from '../../sim/obs/install';
import { observeExport } from '../../sim/obs/traces';
import { registerSeeder } from '../initialState';
import { parse as parseYaml, parseAllDocuments } from 'yaml';
import { clusterOf, putObj } from '../../sim/kube/cluster';
import { advance, reconcile, settle } from '../../sim/kube/controllers';
import { admit } from '../../sim/kube/manifest';
import { installCrossplane, installPlatformBasics, PROVIDER_CONFIG } from '../../sim/crossplane/controller';
import { SEED_KEYS } from '../packTable';
import { describeOps, evaluateOps, OpsCheck } from '../opsChecks';
import { registerChecks } from '../validators';
import { describeGrafana, evaluateGrafana, type GrafanaCheck } from '../grafanaChecks';
import { installKeda } from '../../sim/keda';
import { seedTraffic } from '../../sim/llm/kube';
import { seedGrafana } from '../../sim/grafana/seed';

const isGrafana = (c: { type: string }) => c.type.startsWith('grafana');
registerChecks('ops', {
  describe: (c) => (isGrafana(c) ? describeGrafana(c as GrafanaCheck) : describeOps(c as OpsCheck)),
  evaluate: (c, state) => (isGrafana(c) ? evaluateGrafana(c as GrafanaCheck, state) : evaluateOps(c as OpsCheck, state)),
});

registerSeeder('ops', {
  keys: SEED_KEYS.ops,
  before(state, spec) {
    if (spec.observability) installStack(state, spec.observability);
    if (spec.llmTraffic) seedTraffic(clusterOf(state), spec.llmTraffic, state.clock);
    if (spec.keda) {
      const ks = clusterOf(state);
      reconcile(state);
      installKeda(ks, state.clock);
      advance(state, 40_000);
      for (const doc of parseAllDocuments(spec.keda === true ? '' : spec.keda).map((d) => d.toJS()).filter(Boolean)) {
        const r = admit(ks, doc, state.clock, { source: 'mission', mode: 'apply', lastApplied: true });
        if (r.action === 'created') putObj(ks, r.obj);
      }
      settle(state);
    }
    if (spec.crossplane) {
      const cp = spec.crossplane === true ? {} : spec.crossplane;
      const ks = clusterOf(state);
      reconcile(state);
      installCrossplane(ks, state.clock);
      advance(state, 30_000);
      if (cp.provider) {
        installPlatformBasics(ks, state.clock);
        advance(state, 40_000);
        if (cp.providerConfig) {
          const r = admit(ks, parseYaml(PROVIDER_CONFIG), state.clock, { source: 'mission', mode: 'apply' });
          putObj(ks, r.obj);
        }
      }
      for (const doc of parseAllDocuments(cp.manifests ?? '').map((d) => d.toJS()).filter(Boolean)) {
        const r = admit(ks, doc, state.clock, { source: 'mission', mode: 'apply', lastApplied: true });
        if (r.action === 'created') putObj(ks, r.obj);
        settle(state);
      }
      advance(state, 60_000);
    }
  },
  after(state, spec) {
    if (spec.observability) {
      // The mission starts now: models are relative to this moment.
      if (!state.obs) installStack(state, spec.observability);
      state.obs!.epoch = state.clock;
      state.obs!.predLog = {};
      state.obs!.otelLog = undefined;
      // Alertmanager starts watching with the mission (silences made by the setup stay).
      state.obs!.am = undefined;
      observeExport(state);
      if (spec.observability.firingSince !== undefined) backdateRules(state, spec.observability.firingSince);
    }
    if (spec.grafana) seedGrafana(state, spec.grafana);
  },
});
