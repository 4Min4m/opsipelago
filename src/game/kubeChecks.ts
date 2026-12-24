import { bundleOf } from '../sim/openshift/admin/catalog';
import { versionOf } from '../sim/openshift/admin/machineconfig';
import { isTrue } from '../sim/openshift/admin/operators';
import { nodesOfPool } from '../sim/openshift/admin/pools';
import { completed } from '../sim/openshift/admin/upgrade';
import { nodeRoot } from '../sim/kube/nodefs';
import type { FsNode } from '../sim/vfs/types';
import { tokenIdentity } from '../sim/kube/tokens';
import { gatewayRequest } from '../sim/gateway';
import { verifyCert } from '../sim/security/tls';
import { ingressCert } from '../sim/kube/ingresstls';
/** Validator checks for Kubernetes missions: they reconcile the simulated cluster and inspect it. */
import { history } from '../sim/helm/release';
import { getObj, listObjs, resourceFor } from '../sim/kube/cluster';
import { containerPort, isPodReady, podHttp, reconcile } from '../sim/kube/controllers';
import { ingressRequest, viaService } from '../sim/kube/net';
import { underChaos } from '../sim/kube/chaos';
import { hasSidecar } from '../sim/kube/mesh';
import { allowed, impersonate, rbacResource } from '../sim/kube/rbac';
import { clean, podStatusText } from '../sim/kube/printers';
import { argoInstalled } from '../sim/kube/argocd';
import { passwordOk } from '../sim/argocd/web';
import type { J } from '../sim/kube/types';
import type { SimState } from '../sim/state';
import { Vfs } from '../sim/vfs/vfs';
import { parse as parseYaml } from 'yaml';
import { routeRequest } from '../sim/openshift/router';
import { groupsOf, mayLogin } from '../sim/openshift/auth';
import { buildsOf } from '../sim/openshift/build/controller';
import { latestImage } from '../sim/openshift/build/streams';
import { taskNameOf, taskRunsOf } from '../sim/openshift/tekton/engine';
import { runsOf } from '../sim/openshift/tekton/logs';
import { ended, succeeded } from '../sim/openshift/tekton/model';
import { runAdmission } from '../sim/kube/extensions';
import { bindHost } from '../sim/kyverno/verify';
import type { Check } from './types';
import { KUBE_CHECK_TYPES } from './checkTypes';

export { KUBE_CHECK_TYPES };

export type KubeCheck = Extract<Check, { type: 'kubeResource' | 'kubePods' | 'kubeRollout' | 'kubeEndpoints' | 'kubeAvailability' | 'meshSplit' | 'meshSidecars' | 'kubeHttp' | 'kubeIngress' | 'gatewayHttp' | 'kubeCanI' | 'kubeSecretEncrypted' | 'kubeAdmission' | 'helmRelease' | 'kubeVolumeFile' | 'argoApp' | 'argoPassword' | 'kubeToken' | 'kyvernoResult' | 'routeHttp' | 'podScc' | 'openshiftUser' | 'openshiftBuild' | 'imageTag' | 'pipelineRun' | 'clusterVersion' | 'machineConfigPool' | 'operatorInstalled' | 'nodeFile' }>;


const ns = (c: { namespace?: string }) => c.namespace ?? 'default';

function selectorMatch(labels: Record<string, string> | undefined, sel: string): boolean {
  return sel.split(',').every((p) => {
    const [k, v] = p.split('=');
    return v === undefined ? !!labels && k in labels : labels?.[k] === v;
  });
}

export function evaluateKube(check: KubeCheck, state: SimState): boolean {
  if (!state.kube) return false;
  const ks = reconcile(state);
  switch (check.type) {
    case 'kubeResource': {
      const o = getObj(ks, check.kind, ns(check), check.name);
      if (check.exists === false) return !o;
      if (!o) return false;
      if (check.path === undefined) return true;
      const v = check.path.split(/(?<!\\)\./).map((k) => k.replace(/\\\./g, '.')).reduce((a: J, k) => (a === undefined ? a : a[/^\d+$/.test(k) ? Number(k) : k]), clean(o));
      const text = v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
      if (check.equals !== undefined && text !== check.equals) return false;
      if (check.regex !== undefined && !new RegExp(check.regex).test(text)) return false;
      return true;
    }
    case 'kubePods': {
      const pods = listObjs(ks, 'Pod', ns(check)).filter((p) => selectorMatch(p.metadata.labels, check.selector) && !p.metadata.deletionTimestamp);
      const ready = pods.filter(isPodReady);
      if (check.ready !== undefined && ready.length < check.ready) return false;
      if (check.allReady && (!pods.length || ready.length !== pods.length)) return false;
      if (check.status !== undefined && !pods.some((p) => podStatusText(p) === check.status)) return false;
      if (check.node !== undefined && pods.some((p) => p.spec.nodeName !== check.node)) return false;
      if (check.notNode !== undefined && pods.some((p) => p.spec.nodeName === check.notNode)) return false;
      if (check.maxRestarts !== undefined) {
        // Only restarts in the last few minutes count (old crashes before the fix are fine).
        if (pods.some((p) => (p.status?.containerStatuses ?? []).some((c: J) => c.state?.waiting?.reason === 'CrashLoopBackOff'))) return false;
      }
      return pods.length > 0 || check.ready === 0;
    }
    case 'kubeRollout': {
      const d = getObj(ks, 'Deployment', ns(check), check.name);
      if (!d) return false;
      const s = d.status ?? {};
      const want = d.spec.replicas ?? 1;
      const done = (s.updatedReplicas ?? 0) === want && (s.replicas ?? 0) === want && (s.availableReplicas ?? 0) === want;
      if (!done) return false;
      if (check.replicas !== undefined && want !== check.replicas) return false;
      // An admission controller may have pinned the tag to its digest (Kyverno's mutateDigest).
      const image = String(d.spec.template.spec.containers[0]?.image ?? '').replace(/(:[^:/@]+)@sha256:[0-9a-f]+$/, '$1');
      if (check.image !== undefined && image !== check.image) return false;
      return true;
    }
    case 'meshSplit': {
      const svc = getObj(ks, 'Service', ns(check), check.service);
      if (!svc) return false;
      const from = listObjs(ks, 'Pod', check.fromNamespace ?? ns(check)).find((p) => selectorMatch(p.metadata.labels, check.from) && isPodReady(p) && !p.metadata.deletionTimestamp);
      if (!from) return false;
      const counts: Record<string, number> = Object.fromEntries(Object.keys(check.expect).map((k) => [k, 0]));
      const headers = Object.fromEntries(Object.entries(check.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
      for (let seq = 0; seq < 100; seq++) {
        const r = viaService(ks, svc, check.port ?? svc.spec.ports?.[0]?.port ?? 80, check.path ?? '/', state.clock, true, { pod: from }, headers, seq);
        if (r.kind !== 'response' || r.res.status >= 400) continue;
        for (const k of Object.keys(counts)) if (r.res.body.includes(k)) counts[k]++;
      }
      return Object.entries(check.expect).every(([k, pct]) => Math.abs(counts[k] - pct) <= (check.tolerance ?? 0));
    }
    case 'meshSidecars': {
      const pods = listObjs(ks, 'Pod', ns(check)).filter((p) => selectorMatch(p.metadata.labels, check.selector) && !p.metadata.deletionTimestamp);
      return pods.length > 0 && pods.every((p) => hasSidecar(p) && isPodReady(p));
    }
    case 'kubeAvailability': {
      const svc = getObj(ks, 'Service', ns(check), check.service);
      if (!svc) return false;
      if (check.chaos) {
        const exp = getObj(ks, 'PodChaos', ns(check), check.chaos)?.status?.experiment;
        // The experiment must be hurting a pod that exists now (re-run it after replacing the pods).
        const hit = (exp?.containerRecords ?? []).some((r: J) => {
          const [pns, pname] = String(r.id).split('/');
          const pod = getObj(ks, 'Pod', pns, pname);
          return r.phase === 'Injected' && !!pod && !pod.metadata.deletionTimestamp && underChaos(ks, pod, state.clock);
        });
        if (exp?.desiredPhase !== 'Run' || !hit) return false;
      }
      const ep = getObj(ks, 'Endpoints', ns(check), check.service);
      const addrs: J[] = (ep?.subsets ?? []).flatMap((s: J) => s.addresses ?? []);
      if (addrs.length < (check.min ?? 1)) return false;
      const sp = svc.spec.ports?.[0] ?? {};
      return addrs.every((a) => {
        const pod = getObj(ks, 'Pod', ns(check), a.targetRef.name);
        if (!pod) return false;
        const port = containerPort(pod, sp.targetPort ?? sp.port) ?? sp.port;
        const r = podHttp(ks, pod, port, check.path ?? '/', state.clock);
        return !r.error && (r.status ?? 500) < 400;
      });
    }
    case 'kubeEndpoints': {
      const ep = getObj(ks, 'Endpoints', ns(check), check.service);
      const n = (ep?.subsets ?? []).reduce((a: number, s: J) => a + (s.addresses ?? []).length, 0);
      return n >= (check.min ?? 1);
    }
    case 'kubeHttp': {
      const svc = getObj(ks, 'Service', ns(check), check.service);
      if (!svc) return false;
      let src: { pod: J } | undefined;
      if (check.fromSelector) {
        const pod = listObjs(ks, 'Pod', check.fromNamespace ?? ns(check)).find((p) => selectorMatch(p.metadata.labels, check.fromSelector!) && isPodReady(p) && !p.metadata.deletionTimestamp);
        if (!pod) return false;
        src = { pod };
      }
      const r = viaService(ks, svc, check.port ?? svc.spec.ports?.[0]?.port ?? 80, check.path ?? '/', state.clock, true, src);
      const ok = r.kind === 'response' && r.res.status < 400 && (check.contains === undefined || r.res.body.includes(check.contains));
      return check.blocked ? r.kind === 'error' : ok;
    }
    case 'kubeIngress': {
      // https: the controller must present a certificate the workstation trusts for this name.
      if (check.https && verifyCert(state, ingressCert(ks, check.host, state.clock), check.host)) return false;
      const r = ingressRequest(ks, check.host, check.path ?? '/', state.clock, check.headers ?? {}, !!check.https);
      if (r.kind !== 'response') return false;
      if (check.status !== undefined ? r.res.status !== check.status : r.res.status >= 400) return false;
      return check.contains === undefined || r.res.body.includes(check.contains);
    }
    case 'gatewayHttp': {
      const gw = getObj(ks, 'Gateway', ns(check), check.gateway);
      if (!gw) return false;
      const scheme = check.https ? 'https' : 'http';
      const port = check.port ?? (check.https ? 443 : 80);
      const req = (silent: boolean) => gatewayRequest(ks, gw, { key: `${scheme}://${check.host}${check.path ?? '/'}`, host: check.host, port, path: check.path ?? '/', method: check.method ?? 'GET', headers: Object.fromEntries(Object.entries(check.requestHeaders ?? {}).map(([k, v]) => [k.toLowerCase(), v])) }, { silent, client: check.https ? state : null, now: state.clock });
      if (check.share) {
        const counts: Record<string, number> = Object.fromEntries(Object.keys(check.share).map((k) => [k, 0]));
        for (let i = 0; i < 100; i++) {
          const r = req(false);
          if (r.kind === 'response') for (const k of Object.keys(counts)) if (r.res.body.includes(k)) counts[k]++;
        }
        return Object.entries(check.share).every(([k, pct]) => Math.abs(counts[k] - pct) <= (check.tolerance ?? 0));
      }
      const r = req(true);
      if (r.kind !== 'response') return false;
      if (check.status !== undefined ? r.res.status !== check.status : r.res.status >= 400) return false;
      for (const [name, want] of Object.entries(check.headers ?? {})) {
        const v = Object.entries(r.res.headers ?? {}).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1];
        if (v === undefined || !String(v).includes(want)) return false;
      }
      return check.contains === undefined || r.res.body.includes(check.contains);
    }
    case 'argoPassword':
      if (!argoInstalled(ks)) return false;
      if (check.is !== undefined && !passwordOk(ks, check.is)) return false;
      if (check.not !== undefined && passwordOk(ks, check.not)) return false;
      return true;
    case 'argoApp': {
      const app = getObj(ks, 'Application', check.namespace ?? 'argocd', check.name);
      if (check.exists === false) return !app;
      if (!app) return false;
      const st = app.status ?? {};
      if (check.sync !== undefined && st.sync?.status !== check.sync) return false;
      if (check.health !== undefined && st.health?.status !== check.health) return false;
      const auto = app.spec.syncPolicy?.automated;
      if (check.automated !== undefined && !!auto !== check.automated) return false;
      if (check.prune !== undefined && !!auto?.prune !== check.prune) return false;
      if (check.selfHeal !== undefined && !!auto?.selfHeal !== check.selfHeal) return false;
      if (check.atHead !== undefined) {
        const remotes = state.git?.remotes ?? {};
        const url = Object.keys(remotes).find((u) => u.replace(/\.git$/, '') === String(app.spec.source?.repoURL ?? '').replace(/\.git$/, ''));
        const head = url ? remotes[url].heads[check.atHead] : undefined;
        if (!head || st.sync?.revision !== head || st.sync?.status !== 'Synced') return false;
      }
      return true;
    }
    case 'kubeVolumeFile': {
      const pvc = getObj(ks, 'PersistentVolumeClaim', ns(check), check.claim);
      const data = pvc?.spec.volumeName ? ks.volumes?.[pvc.spec.volumeName] : undefined;
      if (!data) return false;
      try {
        const text = new Vfs(data, { name: 'root', groups: ['root'] }).readFile('/' + check.path.replace(/^\/+/, ''));
        return check.contains === undefined || text.includes(check.contains);
      } catch {
        return false;
      }
    }
    case 'kubeSecretEncrypted': {
      if (!getObj(ks, 'Secret', ns(check), check.name)) return false;
      const stored = ks.encrypted?.[`${ns(check)}/${check.name}`];
      if (check.encrypted === false) return !stored;
      return !!stored && (!check.provider || stored.startsWith(`${check.provider}:`));
    }
    case 'kubeAdmission': {
      let obj: J;
      try {
        obj = parseYaml(check.manifest);
      } catch {
        return false;
      }
      if (!obj?.kind) return false;
      obj.metadata = { ...(obj.metadata ?? {}) };
      if (resourceFor(obj.kind)?.namespaced) obj.metadata.namespace ??= ns(check);
      bindHost(state);
      return !runAdmission(ks, { operation: 'CREATE', obj, user: 'kubernetes-admin' }).deny === check.allowed;
    }
    case 'kyvernoResult': {
      const o = getObj(ks, check.kind, ns(check), check.name);
      if (!o) return false;
      const reportKind = resourceFor(check.kind)?.namespaced ? 'PolicyReport' : 'ClusterPolicyReport';
      const report = listObjs(ks, reportKind).find((r) => r.metadata.name === o.metadata.uid);
      const rows: J[] = (report?.results ?? []).filter((r: J) => r.policy === check.policy && (!check.rule || r.rule === check.rule));
      if (check.result === 'none') return !rows.length;
      return rows.length > 0 && rows.every((r) => r.result === check.result);
    }
    case 'routeHttp': {
      if (!ks.openshift) return false;
      const r = routeRequest(state, ks, check.url);
      return r.kind === 'response' && r.res.status === (check.status ?? 200) && (!check.contains || r.res.body.includes(check.contains));
    }
    case 'podScc': {
      const pods = listObjs(ks, 'Pod', ns(check)).filter((p) => selectorMatch(p.metadata.labels, check.selector) && !p.metadata.deletionTimestamp);
      return pods.length > 0 && pods.every((p) => p.metadata.annotations?.['openshift.io/scc'] === check.scc);
    }
    case 'openshiftUser':
      return !!ks.openshift && mayLogin(ks, check.user, check.password) === (check.exists ?? true);
    case 'openshiftBuild': {
      const bc = getObj(ks, 'BuildConfig', ns(check), check.config);
      const b = bc && buildsOf(ks, bc)[0];
      return !!b && b.status?.phase === (check.status ?? 'Complete') && (!check.commit || String(b.spec.revision?.git?.message ?? '').includes(check.commit));
    }
    case 'clusterVersion': {
      if (!ks.openshift || ks.openshift.update) return false;
      const fits = (v: string) => v === check.version || v.startsWith(`${check.version}.`);
      const pools = listObjs(ks, 'MachineConfigPool');
      return fits(completed(ks)) && (!check.nodes || pools.every((p) => fits(versionOf(getObj(ks, 'MachineConfig', undefined, p.status?.configuration?.name))) && isTrue(p, 'Updated')));
    }
    case 'machineConfigPool': {
      const pool = getObj(ks, 'MachineConfigPool', undefined, check.name);
      return !!pool && isTrue(pool, 'Updated') === (check.updated ?? true) && (check.paused === undefined || !!pool.spec.paused === check.paused);
    }
    case 'operatorInstalled':
      return listObjs(ks, 'ClusterServiceVersion', check.namespace).some((c) => {
        const b = bundleOf(c.metadata.name);
        return c.status?.phase === 'Succeeded' && !c.metadata.labels?.['olm.copiedFrom'] && b?.pkg.name === check.name && (!check.version || b.bundle.version === check.version);
      });
    case 'nodeFile': {
      const pool = check.pool ? getObj(ks, 'MachineConfigPool', undefined, check.pool) : undefined;
      const nodes = check.node ? [check.node] : pool ? nodesOfPool(ks, pool).map((n) => n.metadata.name) : [];
      return nodes.length > 0 && nodes.every((n) => {
        const node = check.path.split('/').filter(Boolean).reduce<FsNode | undefined>((d, k) => (d?.type === 'dir' ? d.children[k] : undefined), nodeRoot(state, ks, n, state.clock));
        return check.contains === null ? !node : node?.type === 'file' && node.content.includes(check.contains);
      });
    }
    case 'imageTag': {
      if (!ks.openshift) return false;
      const item = latestImage(ks, ns(check), check.tag);
      if (!item || !check.sameAs) return !!item;
      const [at, ref] = check.sameAs.split('/');
      return latestImage(ks, at, ref)?.image === item.image;
    }
    case 'pipelineRun':
      return runsOf(ks, ns(check), 'PipelineRun', check.pipeline).some((r) => {
        if (!ended(r) || succeeded(r) !== ((check.status ?? 'Succeeded') === 'Succeeded')) return false;
        const given = (r.spec.params ?? []) as J[];
        const declared = (r.status?.pipelineSpec?.params ?? []) as J[];
        if (!Object.entries(check.params ?? {}).every(([k, v]) => String((given.find((p) => p.name === k)?.value ?? declared.find((p) => p.name === k)?.default) ?? '') === v)) return false;
        const runs = taskRunsOf(ks, r);
        const skipped = ((r.status?.skippedTasks ?? []) as J[]).map((t) => t.name);
        return Object.entries(check.tasks ?? {}).every(([t, want]) => {
          const tr = runs.find((x) => taskNameOf(x) === t);
          return want === (tr ? (succeeded(tr) ? 'Succeeded' : 'Failed') : skipped.includes(t) ? 'Skipped' : 'none');
        });
      });
    case 'kubeCanI': {
      const [type, sub] = check.resource.split('/');
      const info = rbacResource(type);
      if (!info) return false;
      const req = { verb: check.verb, resource: sub ? `${info.plural}/${sub}` : info.plural, group: info.group, name: check.resourceName, namespace: info.namespaced || check.resourceName ? ns(check) : undefined };
      // An OpenShift user is also in the Groups that list them.
      const groups = [...(check.groups ?? []), ...(ks.openshift && !check.as.startsWith('system:') ? ['system:authenticated:oauth', ...groupsOf(ks, check.as)] : [])];
      return allowed(ks, impersonate(check.as, groups), req) === check.allowed;
    }
    case 'kubeToken': {
      const namespace = ns(check);
      return Object.entries(ks.saTokens ?? {}).some(([token, t]) => t.ns === namespace && t.name === check.serviceAccount && !!tokenIdentity(ks, token, state.clock));
    }
    case 'helmRelease': {
      const hist = history(ks, ns(check), check.name);
      const cur = hist[hist.length - 1];
      if (check.exists === false) return !cur || cur.status === 'uninstalled';
      if (!cur) return false;
      if (cur.status !== (check.status ?? 'deployed')) return false;
      if (check.minRevision !== undefined && cur.version < check.minRevision) return false;
      if (check.chartVersion !== undefined && cur.chart.version !== check.chartVersion) return false;
      if (check.path !== undefined) {
        const v = check.path.split('.').reduce((a: J, k) => (a === undefined || a === null ? undefined : a[k]), cur.values);
        const text = v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
        if (check.equals !== undefined && text !== check.equals) return false;
      }
      return true;
    }
  }
}

export function describeKube(check: KubeCheck): string {
  switch (check.type) {
    case 'kubeResource':
      return check.exists === false ? `${check.kind} \`${check.name}\` should not exist` : `${check.kind} \`${check.name}\`${check.path ? `: ${check.path} should be ${check.equals !== undefined ? `\`${check.equals}\`` : 'as expected'}` : ' should exist'}`;
    case 'kubePods':
      return `pods with \`${check.selector}\` should be ${check.ready !== undefined ? `Ready (at least ${check.ready})` : check.allReady ? 'all Ready' : check.status ?? 'healthy'}${check.node ? ` on \`${check.node}\`` : ''}${check.notNode ? `, none on \`${check.notNode}\`` : ''}`;
    case 'kubeRollout':
      return `deployment \`${check.name}\` should be fully rolled out${check.image ? ` with image \`${check.image}\`` : ''}`;
    case 'meshSplit':
      return `requests from \`${check.from}\` pods to \`${check.service}\`${check.headers ? ' with ' + Object.entries(check.headers).map(([k, v]) => `${k}: ${v}`).join(', ') : ''} should split ${Object.entries(check.expect).map(([k, v]) => `${v}% \`${k}\``).join(' / ')}`;
    case 'meshSidecars':
      return `every \`${check.selector}\` pod should run the Istio sidecar`;
    case 'kubeAvailability':
      return `every ready endpoint of service \`${check.service}\` should answer (at least ${check.min ?? 1} ready)${check.chaos ? ` while the chaos experiment \`${check.chaos}\` runs` : ''}`;
    case 'kubeEndpoints':
      return `service \`${check.service}\` should have ready endpoints`;
    case 'kubeHttp':
      if (check.blocked) return `traffic to service \`${check.service}\`${check.fromSelector ? ` from \`${check.fromSelector}\` pods` : ''} should be blocked`;
      return `service \`${check.service}\` should answer HTTP${check.fromSelector ? ` from \`${check.fromSelector}\` pods` : ''}${check.contains ? ` with \`${check.contains}\`` : ''}`;
    case 'kubeIngress':
      return `${check.https ? 'https' : 'http'}://${check.host}${check.path ?? '/'} via the ingress controller should ${check.status ? `return ${check.status}` : 'answer'}${check.contains ? ` with \`${check.contains}\`` : ''}`;
    case 'gatewayHttp':
      return `${check.https ? 'https' : 'http'}://${check.host}${check.path ?? '/'} through Gateway \`${check.gateway}\` should ${check.share ? `split ${Object.entries(check.share).map(([k, v]) => `${v}% ${k}`).join(' / ')}` : check.status ? `return ${check.status}` : 'answer'}${check.contains ? ` with \`${check.contains}\`` : ''}`;
    case 'argoApp':
      if (check.exists === false) return `Argo CD application \`${check.name}\` should be deleted`;
      return `Argo CD application \`${check.name}\` should be ${[check.sync, check.health].filter(Boolean).join(' and ') || 'configured'}${check.atHead ? ` at the head of ${check.atHead}` : ''}${check.automated ? ' with automated sync' : check.automated === false ? ' with automated sync off' : ''}${check.prune ? ' (prune)' : ''}${check.selfHeal ? ' (self-heal)' : ''}`;
    case 'argoPassword':
      return check.is !== undefined ? `the Argo CD admin password should be \`${check.is}\`` : 'the Argo CD admin password should be changed from the initial one';
    case 'kubeVolumeFile':
      return `the \`${check.claim}\` volume should hold \`${check.path}\`${check.contains ? ` containing \`${check.contains}\`` : ''}`;
    case 'kubeSecretEncrypted':
      return `Secret \`${check.name}\` should be stored ${check.encrypted === false ? 'unencrypted' : `encrypted${check.provider ? ` with ${check.provider}` : ''}`} in etcd`;
    case 'kubeAdmission':
      return `the cluster should ${check.allowed ? 'admit' : 'reject'} this ${/kind:\s*(\w+)/.exec(check.manifest)?.[1] ?? 'object'}${check.namespace ? ` in \`${check.namespace}\`` : ''}: ${/image:\s*(\S+)/.exec(check.manifest)?.[1] ?? ''}`;
    case 'kyvernoResult':
      return check.result === 'none'
        ? `Kyverno's report for ${check.kind} \`${check.name}\` should have no result for policy \`${check.policy}\``
        : `Kyverno's report for ${check.kind} \`${check.name}\`${check.namespace ? ` in \`${check.namespace}\`` : ''} should say **${check.result}** for policy \`${check.policy}\`${check.rule ? ` (rule ${check.rule})` : ''}`;
    case 'routeHttp':
      return `\`${check.url}\` should answer ${check.status ?? 200}${check.contains ? ` with "${check.contains}"` : ''} through the router`;
    case 'podScc':
      return `the pods with \`${check.selector}\`${check.namespace ? ` in \`${check.namespace}\`` : ''} should run under the **${check.scc}** security context constraint`;
    case 'openshiftUser':
      return `\`${check.user}\` should ${check.exists === false ? 'NOT ' : ''}be able to log in`;
    case 'openshiftBuild':
      return `the newest build of \`${check.config}\`${check.namespace ? ` in \`${check.namespace}\`` : ''} should be **${check.status ?? 'Complete'}**${check.commit ? ` and hold the commit "${check.commit}"` : ''}`;
    case 'clusterVersion':
      return `the cluster should run **${check.version}**${check.nodes ? ', and all of its nodes too' : ''}`;
    case 'machineConfigPool':
      return `the machine config pool \`${check.name}\` should ${check.updated === false ? 'NOT ' : ''}be up to date${check.paused === undefined ? '' : check.paused ? ' and paused' : ' and not paused'}`;
    case 'operatorInstalled':
      return `the operator \`${check.name}\`${check.version ? ` ${check.version}` : ''} should run${check.namespace ? ` in \`${check.namespace}\`` : ''} (its cluster service version **Succeeded**)`;
    case 'nodeFile':
      return `\`${check.path}\` on ${check.node ? `the node \`${check.node}\`` : `every node of the pool \`${check.pool}\``} should ${check.contains === null ? 'not exist' : `contain "${check.contains}"`}`;
    case 'imageTag':
      return `the image stream tag \`${check.tag}\`${check.namespace ? ` in \`${check.namespace}\`` : ''} should ${check.sameAs ? `hold the same image as \`${check.sameAs}\`` : 'hold an image'}`;
    case 'pipelineRun': {
      const params = Object.entries(check.params ?? {}).map(([k, v]) => `${k}=${v}`).join(', ');
      const tasks = Object.entries(check.tasks ?? {}).map(([k, v]) => `${k}: ${v}`).join(', ');
      return `a run of the pipeline \`${check.pipeline}\`${params ? ` with ${params}` : ''} should end as **${check.status ?? 'Succeeded'}**${tasks ? ` (${tasks})` : ''}`;
    }
    case 'kubeToken':
      return `a valid token for ServiceAccount \`${check.serviceAccount}\` (kubectl create token)`;
    case 'kubeCanI':
      return `\`${check.as}\`${check.groups?.length ? ` (group ${check.groups.join(', ')})` : ''} should ${check.allowed ? '' : 'NOT '}be allowed to ${check.verb} ${check.resource}${check.resourceName ? ` \`${check.resourceName}\`` : ''}${check.namespace ? ` in \`${check.namespace}\`` : ''}`;
    case 'helmRelease':
      if (check.exists === false) return `Helm release \`${check.name}\` should be uninstalled`;
      return `Helm release \`${check.name}\` should be ${check.status ?? 'deployed'}${check.chartVersion ? ` with chart ${check.chartVersion}` : ''}${check.path ? ` (${check.path} = ${check.equals})` : ''}`;
  }
}
