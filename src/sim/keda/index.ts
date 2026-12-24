/**
 * KEDA 2.20: a ScaledObject becomes a HorizontalPodAutoscaler on external metrics; KEDA answers those metrics by asking the
 * trigger's source (Prometheus here), and itself scales between zero and one. Texts from kedacore/keda.
 */
import { parse as parseYaml } from 'yaml';
import { emit, getObj, iso, listObjs, newMeta, ownerRef, putObj, removeObj } from '../kube/cluster';
import { registerAdmission, registerController, registerExternalMetrics, registerKind } from '../kube/extensions';
import { admit } from '../kube/manifest';
import type { J, KObj, KubeState } from '../kube/types';
import { parseUrl } from '../net';
import { promQuery } from '../obs/prometheus';
import type { SimState } from '../state';

export const KEDA_VERSION = '2.20.2';
const NS = 'keda';
const CRDS = ['scaledobjects.keda.sh'];
const SEC = 1000;
/** The workstation as pods see it: the gateway of kind's Docker network. */
export const HOST_IP = '172.18.0.1';

export const kedaInstalled = (ks: KubeState) => (ks.crds ?? []).includes(CRDS[0]);
const up = (ks: KubeState, name: string) => (getObj(ks, 'Deployment', NS, name)?.status?.readyReplicas ?? 0) > 0;
const hpaName = (so: KObj): string => so.spec.advanced?.horizontalPodAutoscalerConfig?.name ?? `keda-hpa-${so.metadata.name}`;
const targetKind = (so: J): string => so.spec?.scaleTargetRef?.kind ?? 'Deployment';
const cond = (o: KObj, type: string) => (o.status?.conditions ?? []).find((c: J) => c.type === type)?.status ?? 'Unknown';

function setCond(so: KObj, type: string, status: string, reason: string, message: string): boolean {
  const list: J[] = ((so.status ??= {}).conditions ??= []);
  const c = list.find((x) => x.type === type);
  if (c?.status === status && c.message === message) return false;
  if (c) Object.assign(c, { status, reason, message });
  else list.push({ type, status, reason, message });
  return true;
}

function problems(o: J): string[] {
  const s = o.spec ?? {};
  const errs: string[] = [];
  if (!s.scaleTargetRef) errs.push('spec.scaleTargetRef: Required value');
  else if (!s.scaleTargetRef.name) errs.push('spec.scaleTargetRef.name: Required value');
  if (!Array.isArray(s.triggers)) errs.push('spec.triggers: Required value');
  for (const k of ['pollingInterval', 'cooldownPeriod', 'minReplicaCount', 'maxReplicaCount', 'idleReplicaCount']) if (s[k] !== undefined && typeof s[k] !== 'number') errs.push(`spec.${k}: Invalid value: "${typeof s[k]}": spec.${k} in body must be of type integer: "${typeof s[k]}"`);
  for (const k of ['fallback', 'idleReplicaCount']) if (s[k] !== undefined) errs.push(`spec.${k}: Forbidden: opsipelago: ${k} is not simulated`);
  if (s.advanced?.scalingModifiers) errs.push('spec.advanced.scalingModifiers: Forbidden: opsipelago: scalingModifiers is not simulated');
  for (const [i, t] of (Array.isArray(s.triggers) ? s.triggers : []).entries()) {
    const at = `spec.triggers[${i}]`;
    if (!t.type) errs.push(`${at}.type: Required value`);
    else if (t.type !== 'prometheus') errs.push(`${at}.type: Forbidden: opsipelago: only the prometheus trigger is simulated`);
    if (!t.metadata) errs.push(`${at}.metadata: Required value`);
    for (const [k, v] of Object.entries(t.metadata ?? {})) if (typeof v !== 'string') errs.push(`${at}.metadata.${k}: Invalid value: "${typeof v === 'number' ? (Number.isInteger(v) ? 'integer' : 'number') : typeof v}": ${at}.metadata.${k} in body must be of type string: "${typeof v === 'number' ? (Number.isInteger(v) ? 'integer' : 'number') : typeof v}"`);
  }
  return errs;
}

/** What is missing in the triggers, as the operator says it when it builds the scalers. */
function triggerError(so: KObj): string | null {
  for (const t of so.spec.triggers) for (const k of ['serverAddress', 'query', 'threshold']) if (!t.metadata?.[k]) return `error parsing prometheus metadata: missing required parameter "${k}" in [triggerMetadata]`;
  return so.spec.triggers.length ? null : 'no triggers defined in the ScaledObject/ScaledJob';
}

/** Where a pod's request to this host arrives: the workstation, or an error. */
function reaches(ks: KubeState, host: string, port: number): { port: number } | { error: string } {
  if (host === HOST_IP) return { port };
  const [name, ns = NS] = host.split('.');
  const svc = getObj(ks, 'Service', ns, name);
  if (!svc) return { error: `dial tcp: lookup ${host} on 10.96.0.10:53: no such host` };
  const sp = (svc.spec.ports ?? []).find((p: J) => p.port === port);
  const ip = getObj(ks, 'Endpoints', ns, name)?.subsets?.[0]?.addresses?.[0]?.ip;
  if (!sp) return { error: `dial tcp ${svc.spec.clusterIP}:${port}: i/o timeout` };
  if (ip !== HOST_IP) return { error: `dial tcp ${svc.spec.clusterIP}:${port}: connect: connection refused` };
  return { port: Number(sp.targetPort ?? sp.port) };
}

/** Ask the trigger's Prometheus. */
export function triggerValue(host: SimState, ks: KubeState, t: J, now: number): { value: number } | { error: string } {
  const m = t.metadata as Record<string, string>;
  const url = parseUrl(m.serverAddress);
  const ask = `Get "${m.serverAddress.replace(/\/$/, '')}/api/v1/query?query=${encodeURIComponent(m.query)}&time=${new Date(now).toISOString().replace(/\.\d+/, '')}"`;
  if (!url) return { error: `${ask}: unsupported protocol scheme ""` };
  const to = reaches(ks, url.host, url.port);
  if ('error' in to) return { error: `${ask}: ${to.error}` };
  if (!host.processes.some((p) => /(^|\/)prometheus$/.test(p.command.split(/\s+/)[0]) && p.ports?.includes(to.port))) return { error: `${ask}: dial tcp ${HOST_IP}:${to.port}: connect: connection refused` };
  const zero = m.ignoreNullValues !== 'false';
  try {
    const r = promQuery(host, m.query, Math.floor(now / 1000), true);
    if (r.type === 'scalar') return { value: r.v };
    if (r.type !== 'vector') return { error: `prometheus query ${m.query} didn't return enough values` };
    // The default hides a mistyped metric: nothing found counts as 0.
    if (!r.v.length) return zero ? { value: 0 } : { error: "prometheus metrics 'prometheus' target may be lost, the result is empty" };
    if (r.v.length > 1) return { error: `prometheus query ${m.query} returned multiple elements` };
    const v = r.v[0].value;
    return Number.isFinite(v) ? { value: v } : zero ? { value: 0 } : { error: `prometheus query returns ${v}` };
  } catch {
    return { error: 'prometheus query api returned error. status: 400' };
  }
}

const metricName = (i: number) => `s${i}-prometheus`;

function wantedHpa(so: KObj): J {
  return {
    maxReplicas: so.spec.maxReplicaCount ?? 100,
    metrics: so.spec.triggers.map((t: J, i: number) => ({ type: 'External', external: { metric: { name: metricName(i), selector: { matchLabels: { 'scaledobject.keda.sh/name': so.metadata.name } } }, target: { averageValue: String(t.metadata.threshold), type: 'AverageValue' } } })),
    minReplicas: Math.max(1, so.spec.minReplicaCount ?? 0),
    scaleTargetRef: { apiVersion: so.spec.scaleTargetRef.apiVersion ?? 'apps/v1', kind: targetKind(so), name: so.spec.scaleTargetRef.name },
    ...(so.spec.advanced?.horizontalPodAutoscalerConfig?.behavior ? { behavior: so.spec.advanced.horizontalPodAutoscalerConfig.behavior } : {}),
  };
}

function reconcileObject(host: SimState, ks: KubeState, so: KObj, now: number): void {
  const key = `${so.metadata.namespace}/${so.metadata.name}`;
  const mem = ((ks.keda ??= {})[key] ??= { activeAt: now });
  const target = getObj(ks, targetKind(so), so.metadata.namespace, so.spec.scaleTargetRef.name);
  const st = (so.status ??= {});
  st.scaleTargetKind = `${so.spec.scaleTargetRef.apiVersion ?? 'apps/v1'}.${targetKind(so)}`;
  st.triggersTypes = [...new Set(so.spec.triggers.map((t: J) => t.type))].join(',');
  setCond(so, 'Fallback', 'False', 'NoFallbackFound', 'No fallbacks are active on this scaled object');
  setCond(so, 'Paused', 'False', 'ScaledObjectNotPaused', 'ScaledObject is not paused');
  const bad = target ? triggerError(so) : `Target resource doesn't exist: ${targetKind(so).toLowerCase()}s.apps "${so.spec.scaleTargetRef.name}" not found`;
  if (bad) {
    const msg = target ? `failed to ensure HPA is correctly created for ScaledObject: ${bad}` : `ScaledObject doesn't have correct scaleTargetRef specification: ${bad}`;
    if (setCond(so, 'Ready', 'False', 'ScaledObjectCheckFailed', msg)) emit(ks, now, so, 'Warning', 'ScaledObjectCheckFailed', msg, 'keda-operator');
    setCond(so, 'Active', 'Unknown', 'UnknownState', 'ScaledObject check failed');
    return;
  }
  const name = hpaName(so);
  const spec = wantedHpa(so);
  const hpa = getObj(ks, 'HorizontalPodAutoscaler', so.metadata.namespace, name);
  if (!hpa) {
    putObj(ks, {
      apiVersion: 'autoscaling/v2',
      kind: 'HorizontalPodAutoscaler',
      metadata: { ...newMeta(ks, now, name, so.metadata.namespace, { labels: { 'app.kubernetes.io/managed-by': 'keda-operator', 'app.kubernetes.io/name': name, 'app.kubernetes.io/part-of': so.metadata.name, 'app.kubernetes.io/version': KEDA_VERSION, 'scaledobject.keda.sh/name': so.metadata.name } }), ownerReferences: [ownerRef(so)] },
      spec,
      status: { currentReplicas: 0, desiredReplicas: 0 },
    });
    emit(ks, now, so, 'Normal', 'KEDAScalersStarted', 'Started scalers watch', 'keda-operator');
  } else if (JSON.stringify(hpa.spec) !== JSON.stringify(spec)) hpa.spec = spec;
  st.hpaName = name;
  st.externalMetricNames = so.spec.triggers.map((_t: J, i: number) => metricName(i));
  if (setCond(so, 'Ready', 'True', 'ScaledObjectReady', 'ScaledObject is ready for scaling')) emit(ks, now, so, 'Normal', 'ScaledObjectReady', 'ScaledObject is ready for scaling', 'keda-operator');

  // The scale loop: is there anything to do? It also moves the workload between 0 and 1.
  const poll = (so.spec.pollingInterval ?? 30) * SEC;
  if (st._lastPoll !== undefined && now - st._lastPoll < poll) return;
  st._lastPoll = now;
  let active = false;
  let error: string | undefined;
  for (const t of so.spec.triggers) {
    const r = triggerValue(host, ks, t, now);
    if ('error' in r) error = r.error;
    else if (r.value > Number(t.metadata.activationThreshold ?? 0)) active = true;
  }
  if (error && (mem.error !== error.replace(/time=[^"]*/, '') || now - (mem.errorAt ?? 0) >= 60 * SEC)) {
    emit(ks, now, so, 'Warning', 'KEDAScalerFailed', error, 'keda-operator');
    mem.errorAt = now;
  }
  mem.error = error?.replace(/time=[^"]*/, '');
  if (active) {
    mem.activeAt = now;
    st.lastActiveTime = iso(now);
  }
  setCond(so, 'Active', active ? 'True' : error ? 'Unknown' : 'False', active ? 'ScalerActive' : error ? 'TriggerError' : 'ScalerNotActive', active ? 'Scaling is performed because triggers are active' : error ? 'Triggers defined in ScaledObject are not working correctly' : 'Scaling is not performed because triggers are not active');
  const min = so.spec.minReplicaCount ?? 0;
  const setScale = (n: number, reason: string, text: string) => {
    const from = target!.spec.replicas ?? 1;
    target!.spec.replicas = n;
    target!.metadata.generation = (target!.metadata.generation ?? 1) + 1;
    emit(ks, now, so, 'Normal', reason, `${text} ${st.scaleTargetKind} ${so.metadata.namespace}/${target!.metadata.name} from ${from} to ${n}`, 'keda-operator');
  };
  const replicas = target!.spec.replicas ?? 1;
  if (active && replicas === 0) setScale(Math.max(1, min), 'KEDAScaleTargetActivated', 'Scaled');
  else if (!active && !error && min === 0 && replicas > 0 && now - mem.activeAt >= (so.spec.cooldownPeriod ?? 300) * SEC) setScale(0, 'KEDAScaleTargetDeactivated', 'Deactivated');
}

const deployment = (name: string, image: string) => `apiVersion: apps/v1
kind: Deployment
metadata:
  name: ${name}
  namespace: ${NS}
  labels: {app: ${name}, app.kubernetes.io/part-of: keda-operator, app.kubernetes.io/version: ${KEDA_VERSION}}
spec:
  replicas: 1
  selector:
    matchLabels: {app: ${name}}
  template:
    metadata:
      labels: {app: ${name}}
    spec:
      containers:
      - name: ${name}
        image: ghcr.io/kedacore/${image}:${KEDA_VERSION}
`;

/** `helm install keda kedacore/keda -n keda --create-namespace`, and a Service through which pods reach the workstation's Prometheus. */
export function installKeda(ks: KubeState, now: number): void {
  ks.crds = [...new Set([...(ks.crds ?? []), ...CRDS])];
  const parts = [['keda-operator', 'keda'], ['keda-operator-metrics-apiserver', 'keda-metrics-apiserver'], ['keda-admission-webhooks', 'keda-admission-webhooks']];
  for (const [, image] of parts) ks.images[`ghcr.io/kedacore/${image}:${KEDA_VERSION}`] = { listen: [8080], logs: [`{time}\tINFO\tsetup\tKEDA Version: ${KEDA_VERSION}`], memMi: 60, cpuM: 3 };
  const docs = [
    `apiVersion: v1\nkind: Namespace\nmetadata: {name: ${NS}}\n`,
    'apiVersion: v1\nkind: Namespace\nmetadata: {name: monitoring}\n',
    'apiVersion: v1\nkind: Service\nmetadata: {name: prometheus, namespace: monitoring}\nspec:\n  ports: [{name: http, port: 9090, targetPort: 9090}]\n',
    ...parts.map(([name, image]) => deployment(name, image)),
  ];
  for (const text of docs) {
    const r = admit(ks, parseYaml(text), now, { source: 'keda', mode: 'apply' });
    if (r.action === 'created') putObj(ks, r.obj);
  }
  putObj(ks, { apiVersion: 'v1', kind: 'Endpoints', metadata: newMeta(ks, now, 'prometheus', 'monitoring'), subsets: [{ addresses: [{ ip: HOST_IP }], ports: [{ name: 'http', port: 9090, protocol: 'TCP' }] }] });
}

let wired = false;

export function wireKeda(): void {
  if (wired) return;
  wired = true;
  registerKind({
    info: { kind: 'ScaledObject', plural: 'scaledobjects', singular: 'scaledobject', short: ['so'], apiVersion: 'keda.sh/v1alpha1', namespaced: true, crd: CRDS[0] },
    columns: (objs, age) => ({
      head: ['NAME', 'SCALETARGETKIND', 'SCALETARGETNAME', 'MIN', 'MAX', 'READY', 'ACTIVE', 'FALLBACK', 'PAUSED', 'TRIGGERS', 'AUTHENTICATIONS', 'AGE'],
      rows: objs.map((o) => ({ obj: o, cells: [o.metadata.name, o.status?.scaleTargetKind ?? '', o.spec.scaleTargetRef.name, String(o.spec.minReplicaCount ?? ''), String(o.spec.maxReplicaCount ?? ''), cond(o, 'Ready'), cond(o, 'Active'), cond(o, 'Fallback'), cond(o, 'Paused'), o.status?.triggersTypes ?? '', '', age(o)] })),
    }),
    validate: problems,
  });
  registerAdmission((ks, req) => {
    if (req.obj.kind !== 'ScaledObject' || !kedaInstalled(ks) || !up(ks, 'keda-admission-webhooks')) return undefined;
    const { obj } = req;
    const ns = obj.metadata.namespace ?? 'default';
    const what = `the workload '${obj.spec.scaleTargetRef.name}' of type 'apps/v1.${targetKind(obj)}' is already managed by the`;
    const deny = (message: string) => ({ deny: { reason: 'Webhook' as const, message: `admission webhook "vscaledobject.kb.io" denied the request: ${message}` } });
    const same = (ref: J) => ref?.name === obj.spec.scaleTargetRef.name && (ref.kind ?? 'Deployment') === targetKind(obj);
    const other = listObjs(ks, 'ScaledObject', ns).find((o) => o.metadata.name !== obj.metadata.name && same(o.spec.scaleTargetRef));
    if (other) return deny(`${what} ScaledObject '${other.metadata.name}'`);
    const hpa = listObjs(ks, 'HorizontalPodAutoscaler', ns).find((h) => h.metadata.name !== hpaName(obj) && same(h.spec.scaleTargetRef));
    return hpa ? deny(`${what} hpa '${hpa.metadata.name}'`) : undefined;
  });
  registerController((host, ks, now) => {
    if (!kedaInstalled(ks) || !up(ks, 'keda-operator')) return;
    for (const so of listObjs(ks, 'ScaledObject')) reconcileObject(host, ks, so, now);
    // Its HPA goes with a deleted ScaledObject.
    for (const h of listObjs(ks, 'HorizontalPodAutoscaler')) {
      const owner = h.metadata.ownerReferences?.find((o) => o.kind === 'ScaledObject');
      if (owner && !getObj(ks, 'ScaledObject', h.metadata.namespace, owner.name)) removeObj(ks, h);
    }
  });
  registerExternalMetrics((host, ks, hpa, metric, now) => {
    const name = metric.selector?.matchLabels?.['scaledobject.keda.sh/name'];
    const so = name && getObj(ks, 'ScaledObject', hpa.metadata.namespace, name);
    const i = Number(/^s(\d+)-/.exec(metric.name)?.[1]);
    if (!so || !kedaInstalled(ks) || !so.spec.triggers[i]) return undefined;
    if (!up(ks, 'keda-operator-metrics-apiserver')) return { error: 'unable to fetch metrics from external metrics API: the server is currently unable to handle the request' };
    const r = triggerValue(host, ks, so.spec.triggers[i], now);
    return 'error' in r ? { error: `unable to fetch metrics from external metrics API: rpc error: code = Unknown desc = error when getting metric values ${r.error}` } : r;
  });
}
