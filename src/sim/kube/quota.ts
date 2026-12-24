/**
 * ResourceQuota and LimitRange. LimitRanger is a mutating admission plugin: it fills in default
 * requests and limits for containers and refuses values outside min/max. ResourceQuota is
 * validating: it counts what a namespace uses (objects, CPU, memory, storage) and refuses a new
 * object that would go over a hard limit — or a pod that does not say what it needs.
 */
import { listObjs } from './cluster';
import { registerAdmission, registerController, registerKind, type AdmissionVerdict } from './extensions';
import { cpuMilli, memBytes, validQuantity } from './quantity';
import type { J, KObj, KubeState } from './types';

const COMPUTE = ['requests.cpu', 'requests.memory', 'limits.cpu', 'limits.memory'];
const ALIAS: Record<string, string> = { cpu: 'requests.cpu', memory: 'requests.memory', storage: 'requests.storage' };
const COUNTED: Record<string, string[]> = {
  Pod: ['pods', 'count/pods'],
  Service: ['services', 'count/services'],
  ConfigMap: ['configmaps', 'count/configmaps'],
  Secret: ['secrets', 'count/secrets'],
  PersistentVolumeClaim: ['persistentvolumeclaims', 'count/persistentvolumeclaims'],
  ResourceQuota: ['resourcequotas', 'count/resourcequotas'],
  Deployment: ['count/deployments.apps'],
  ReplicaSet: ['count/replicasets.apps'],
  StatefulSet: ['count/statefulsets.apps'],
  DaemonSet: ['count/daemonsets.apps'],
  Job: ['count/jobs.batch'],
  CronJob: ['count/cronjobs.batch'],
  Ingress: ['count/ingresses.networking.k8s.io'],
  Route: ['count/routes.route.openshift.io'],
  ImageStream: ['openshift.io/imagestreams', 'count/imagestreams.image.openshift.io'],
  BuildConfig: ['count/buildconfigs.build.openshift.io'],
};
const STANDARD = new Set(['pods', 'services', 'configmaps', 'secrets', 'persistentvolumeclaims', 'resourcequotas', 'replicationcontrollers', 'services.nodeports', 'services.loadbalancers', 'cpu', 'memory', 'storage', 'requests.storage', 'requests.ephemeral-storage', 'limits.ephemeral-storage', 'openshift.io/imagestreams', ...COMPUTE]);

const isCpu = (key: string) => key.endsWith('cpu');
const isMem = (key: string) => key.endsWith('memory') || key.endsWith('storage');

/** A quantity in the base unit of its resource (millicores, bytes, or a count). */
export function amount(key: string, q: unknown): number {
  if (isCpu(key)) return cpuMilli(q as string);
  if (isMem(key)) return memBytes(q as string);
  return Number(q);
}

/** Canonical form as the API server prints it: 1500m, 2, 512Mi, 1Gi. */
function fmt(key: string, n: number): string {
  if (isCpu(key)) return n % 1000 === 0 ? String(n / 1000) : `${n}m`;
  if (isMem(key)) {
    if (n === 0) return '0';
    for (const [u, f] of [['Gi', 1024 ** 3], ['Mi', 1024 ** 2], ['Ki', 1024]] as const) if (n % f === 0) return `${n / f}${u}`;
    for (const [u, f] of [['G', 1e9], ['M', 1e6], ['k', 1e3]] as const) if (n % f === 0) return `${n / f}${u}`;
    return String(n);
  }
  return String(n);
}

const containersOf = (spec: J): J[] => [...(spec?.containers ?? [])];
const terminal = (p: KObj) => ['Succeeded', 'Failed'].includes(p.status?.phase) || !!p.metadata.deletionTimestamp;

/** What a pod costs against the compute quota keys (init containers count when larger). */
function podCompute(spec: J): Record<string, number> {
  const out: Record<string, number> = {};
  for (const key of COMPUTE) {
    const [kind, res] = key.split('.');
    const sum = containersOf(spec).reduce((s, c) => s + amount(key, c.resources?.[kind]?.[res]), 0);
    const init = Math.max(0, ...(spec?.initContainers ?? []).map((c: J) => amount(key, c.resources?.[kind]?.[res])));
    out[key] = Math.max(sum, init);
  }
  return out;
}

/** What one object adds to each quota key. */
function usageOf(o: J): Record<string, number> {
  const out: Record<string, number> = {};
  for (const k of COUNTED[o.kind] ?? []) out[k] = 1;
  if (o.kind === 'Pod') Object.assign(out, podCompute(o.spec));
  if (o.kind === 'Service') {
    if (o.spec?.type === 'NodePort') out['services.nodeports'] = (o.spec.ports ?? []).length || 1;
    if (o.spec?.type === 'LoadBalancer') out['services.loadbalancers'] = 1;
  }
  if (o.kind === 'PersistentVolumeClaim') out['requests.storage'] = memBytes(o.spec?.resources?.requests?.storage);
  return out;
}

/** Current usage in a namespace, for the keys a quota tracks. */
export function quotaUsed(ks: KubeState, ns: string, keys: string[]): Record<string, number> {
  const used: Record<string, number> = Object.fromEntries(keys.map((k) => [k, 0]));
  for (const kind of Object.keys(ks.objects)) {
    for (const o of listObjs(ks, kind, ns)) {
      if (o.kind === 'Pod' && terminal(o)) continue;
      const u = usageOf(o);
      for (const k of keys) used[k] += u[ALIAS[k] ?? k] ?? u[k] ?? 0;
    }
  }
  return used;
}

// ------------------------------------------------------------------ kinds

export function hardErrors(hard: J | undefined, at = 'spec.hard'): string[] {
  const errs: string[] = [];
  for (const [k, v] of Object.entries(hard ?? {})) {
    if (!STANDARD.has(k) && !/^count\/[a-z0-9-]+(\.[a-z0-9.-]+)?$/.test(k)) errs.push(`${at}[${k}]: Invalid value: "${k}": must be a standard resource type or fully qualified`);
    else if (!validQuantity(v)) errs.push(`${at}[${k}]: Invalid value: "${String(v)}": quantities must match the regular expression '^([+-]?[0-9.]+)([eEinumkKMGTP]*[-+]?[0-9]*)$'`);
  }
  return errs;
}

function validateQuota(o: J): string[] {
  const errs = hardErrors(o.spec?.hard);
  if (o.spec?.scopes || o.spec?.scopeSelector) errs.push('opsipelago: quota scopes (BestEffort, NotTerminating, PriorityClass) are not simulated');
  return errs;
}

function validateLimitRange(o: J): string[] {
  const errs: string[] = [];
  (o.spec?.limits ?? []).forEach((l: J, i: number) => {
    if (!['Container', 'Pod', 'PersistentVolumeClaim'].includes(l.type)) errs.push(`spec.limits[${i}].type: Unsupported value: "${l.type}": supported values: "Container", "Pod", "PersistentVolumeClaim"`);
    for (const res of ['cpu', 'memory', 'storage']) {
      const key = res === 'cpu' ? 'cpu' : 'memory';
      const v = (f: string) => (l[f]?.[res] !== undefined ? amount(key, l[f][res]) : undefined);
      const [min, max, def, defReq] = [v('min'), v('max'), v('default'), v('defaultRequest')];
      if (def !== undefined && max !== undefined && def > max) errs.push(`spec.limits[${i}].default[${res}]: Invalid value: "${l.default[res]}": default value ${l.default[res]} is greater than max value ${l.max[res]}`);
      if (defReq !== undefined && min !== undefined && defReq < min) errs.push(`spec.limits[${i}].defaultRequest[${res}]: Invalid value: "${l.defaultRequest[res]}": min value ${l.min[res]} is greater than default request value ${l.defaultRequest[res]}`);
      if (defReq !== undefined && def !== undefined && defReq > def) errs.push(`spec.limits[${i}].defaultRequest[${res}]: Invalid value: "${l.defaultRequest[res]}": default request value ${l.defaultRequest[res]} is greater than default limit value ${l.default[res]}`);
      if (min !== undefined && max !== undefined && min > max) errs.push(`spec.limits[${i}].min[${res}]: Invalid value: "${l.min[res]}": min value ${l.min[res]} is greater than max value ${l.max[res]}`);
    }
  });
  return errs;
}

function quotaColumns(o: KObj): [string, string] {
  const hard: Record<string, string> = o.spec?.hard ?? {};
  const used: Record<string, string> = o.status?.used ?? {};
  const keys = Object.keys(hard).sort();
  const cell = (k: string) => `${k}: ${used[k] ?? '0'}/${hard[k]}`;
  return [keys.filter((k) => !k.startsWith('limits.')).map(cell).join(', '), keys.filter((k) => k.startsWith('limits.')).map(cell).join(', ')];
}

function describeQuota(o: KObj, ks: KubeState): string {
  const hard: Record<string, string> = o.spec?.hard ?? {};
  const keys = Object.keys(hard).sort();
  const used = quotaUsed(ks, o.metadata.namespace!, keys);
  const rows = [['Resource', 'Used', 'Hard'], ['--------', '----', '----'], ...keys.map((k) => [k, fmt(ALIAS[k] ?? k, used[k]), String(hard[k])])];
  const w = [0, 1].map((i) => Math.max(...rows.map((r) => r[i].length)));
  return `Name:            ${o.metadata.name}\nNamespace:       ${o.metadata.namespace}\n` + rows.map((r) => `${r[0].padEnd(w[0])}  ${r[1].padEnd(w[1])}  ${r[2]}`.trimEnd() + '\n').join('');
}

function describeLimitRange(o: KObj): string {
  const rows = [['Type', 'Resource', 'Min', 'Max', 'Default Request', 'Default Limit', 'Max Limit/Request Ratio'], ['----', '--------', '---', '---', '---------------', '-------------', '-----------------------']];
  for (const l of o.spec?.limits ?? []) {
    const res = new Set<string>(['min', 'max', 'default', 'defaultRequest', 'maxLimitRequestRatio'].flatMap((f) => Object.keys(l[f] ?? {})));
    for (const r of [...res].sort()) rows.push([l.type, r, l.min?.[r] ?? '-', l.max?.[r] ?? '-', l.defaultRequest?.[r] ?? '-', l.default?.[r] ?? '-', l.maxLimitRequestRatio?.[r] ?? '-']);
  }
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return `Name:       ${o.metadata.name}\nNamespace:  ${o.metadata.namespace}\n` + rows.map((r) => r.map((c, i) => c.padEnd(w[i])).join('  ').trimEnd() + '\n').join('');
}

registerKind({
  info: { kind: 'ResourceQuota', plural: 'resourcequotas', singular: 'resourcequota', short: ['quota'], apiVersion: 'v1', namespaced: true },
  columns: (objs, age) => ({ head: ['NAME', 'AGE', 'REQUEST', 'LIMIT'], rows: objs.map((o) => ({ obj: o, cells: [o.metadata.name, age(o), ...quotaColumns(o)] })) }),
  validate: validateQuota,
  describe: (o, ks) => describeQuota(o, ks),
});

registerKind({
  info: { kind: 'LimitRange', plural: 'limitranges', singular: 'limitrange', short: ['limits'], apiVersion: 'v1', namespaced: true },
  columns: (objs) => ({ head: ['NAME', 'CREATED AT'], rows: objs.map((o) => ({ obj: o, cells: [o.metadata.name, o.metadata.creationTimestamp ?? ''] })) }),
  validate: validateLimitRange,
  describe: (o) => describeLimitRange(o),
});

/** A quota's status over the namespaces it counts: what is allowed and what is used. */
export function quotaStatus(ks: KubeState, namespaces: string[], hard: Record<string, string>): { hard: Record<string, string>; used: Record<string, string> } {
  const keys = Object.keys(hard);
  const all = namespaces.map((ns) => quotaUsed(ks, ns, keys));
  return { hard: { ...hard }, used: Object.fromEntries(keys.map((k) => [k, fmt(ALIAS[k] ?? k, all.reduce((n, u) => n + u[k], 0))])) };
}

/** Keep status.hard / status.used (and the get columns) current. */
registerController((_host, ks) => {
  for (const q of Object.values(ks.objects.ResourceQuota ?? {})) {
    const hard: Record<string, string> = q.spec?.hard ?? {};
    q.status = quotaStatus(ks, [q.metadata.namespace!], hard);
  }
});

/** Status text for `kubectl describe namespace`. */
export function namespaceQuotaText(ks: KubeState, ns: string): string {
  const qs = listObjs(ks, 'ResourceQuota', ns);
  const lrs = listObjs(ks, 'LimitRange', ns);
  let out = qs.length ? 'Resource Quotas\n' + qs.map((q) => `  Name:${' '.repeat(10)}${q.metadata.name}\n` + describeQuota(q, ks).split('\n').slice(2).filter(Boolean).map((l) => `  ${l}`).join('\n') + '\n').join('\n') : 'No resource quota.\n';
  out += '\n' + (lrs.length ? 'Resource Limits\n' + lrs.map((l) => describeLimitRange(l).split('\n').slice(2).filter(Boolean).map((x) => ` ${x}`).join('\n') + '\n').join('') : 'No LimitRange resource.\n');
  return out;
}

// ------------------------------------------------------------------ admission

/** LimitRanger: defaults first (mutating), then min/max/ratio. */
registerAdmission((ks, req) => {
  const o = req.obj;
  const ns = o.metadata?.namespace;
  if (!ns || req.operation !== 'CREATE' || (o.kind !== 'Pod' && o.kind !== 'PersistentVolumeClaim')) return undefined;
  const ranges = listObjs(ks, 'LimitRange', ns);
  if (!ranges.length) return undefined;
  const errors: string[] = [];
  if (o.kind === 'PersistentVolumeClaim') {
    const req_ = memBytes(o.spec?.resources?.requests?.storage);
    for (const lr of ranges) for (const l of lr.spec?.limits ?? []) {
      if (l.type !== 'PersistentVolumeClaim') continue;
      if (l.max?.storage && req_ > memBytes(l.max.storage)) errors.push(`maximum storage usage per PersistentVolumeClaim is ${l.max.storage}, but request is ${o.spec.resources.requests.storage}`);
      if (l.min?.storage && req_ < memBytes(l.min.storage)) errors.push(`minimum storage usage per PersistentVolumeClaim is ${l.min.storage}, but request is ${o.spec.resources.requests.storage}`);
    }
  } else {
    const set: string[] = [];
    for (const lr of ranges) for (const l of lr.spec?.limits ?? []) {
      if (l.type !== 'Container') continue;
      for (const c of [...(o.spec.containers ?? []), ...(o.spec.initContainers ?? [])]) {
        const r = (c.resources ??= {});
        const setReq: string[] = [];
        const setLim: string[] = [];
        for (const res of ['cpu', 'memory']) {
          if (l.default?.[res] !== undefined && r.limits?.[res] === undefined) {
            (r.limits ??= {})[res] = String(l.default[res]);
            setLim.push(res);
          }
          if (r.requests?.[res] === undefined) {
            const dflt = l.defaultRequest?.[res] ?? r.limits?.[res];
            if (dflt !== undefined) {
              (r.requests ??= {})[res] = String(dflt);
              setReq.push(res);
            }
          }
        }
        if (setReq.length) set.push(`${setReq.join(', ')} request for ${c === o.spec.initContainers?.find((x: J) => x === c) ? 'init container' : 'container'} ${c.name}`);
        if (setLim.length) set.push(`${setLim.join(', ')} limit for ${c === o.spec.initContainers?.find((x: J) => x === c) ? 'init container' : 'container'} ${c.name}`);
      }
    }
    if (set.length) o.metadata.annotations = { ...(o.metadata.annotations ?? {}), 'kubernetes.io/limit-ranger': `LimitRanger plugin set: ${set.join('; ')}` };
    for (const lr of ranges) for (const l of lr.spec?.limits ?? []) {
      const per = l.type === 'Pod' ? [{ resources: { requests: Object.fromEntries(['cpu', 'memory'].map((res) => [res, String(containersOf(o.spec).reduce((s, c) => s + amount(res, c.resources?.requests?.[res]), 0))])), limits: Object.fromEntries(['cpu', 'memory'].map((res) => [res, String(containersOf(o.spec).reduce((s, c) => s + amount(res, c.resources?.limits?.[res]), 0))])) }, raw: true }] : l.type === 'Container' ? containersOf(o.spec) : [];
      for (const c of per) {
        for (const res of ['cpu', 'memory']) {
          const lim = c.resources?.limits?.[res];
          const rq = c.resources?.requests?.[res];
          const n = (x: unknown) => ((c as J).raw ? Number(x) : amount(res, x));
          const show = (x: unknown) => ((c as J).raw ? fmt(res, Number(x)) : String(x));
          if (l.max?.[res] !== undefined) {
            if (lim === undefined) errors.push(`maximum ${res} usage per ${l.type} is ${l.max[res]}.  No limit is specified`);
            else if (n(lim) > amount(res, l.max[res])) errors.push(`maximum ${res} usage per ${l.type} is ${l.max[res]}, but limit is ${show(lim)}`);
          }
          if (l.min?.[res] !== undefined) {
            if (rq === undefined) errors.push(`minimum ${res} usage per ${l.type} is ${l.min[res]}.  No request is specified`);
            else if (n(rq) < amount(res, l.min[res])) errors.push(`minimum ${res} usage per ${l.type} is ${l.min[res]}, but request is ${show(rq)}`);
          }
          const ratio = l.maxLimitRequestRatio?.[res];
          if (ratio !== undefined && lim !== undefined && rq !== undefined && n(rq) > 0 && n(lim) / n(rq) > Number(ratio)) errors.push(`${res} max limit to request ratio per ${l.type} is ${ratio}, but provided ratio is ${(n(lim) / n(rq)).toFixed(6)}`);
        }
      }
    }
  }
  if (!errors.length) return undefined;
  return { deny: { message: errors.length === 1 ? errors[0] : `[${errors.join(', ')}]`, reason: 'Forbidden' } };
}, 'mutating');

/** Refuse what does not fit a quota (or does not say what it needs); each quota counts its `namespaces` together. */
export function quotaVerdict(ks: KubeState, o: J, quotas: { name: string; hard: Record<string, string>; namespaces: string[] }[]): AdmissionVerdict | undefined {
  const add = usageOf(o);
  for (const { name, hard, namespaces } of quotas) {
    const keys = Object.keys(hard);
    if (o.kind === 'Pod') {
      const missing: string[] = [];
      for (const k of [...keys].sort()) {
        const key = ALIAS[k] ?? k;
        if (!COMPUTE.includes(key)) continue;
        const [kind, res] = key.split('.');
        const without = containersOf(o.spec).filter((c) => c.resources?.[kind]?.[res] === undefined).map((c) => c.name);
        if (without.length) missing.push(`${k} for: ${without.join(',')}`);
      }
      if (missing.length) return { deny: { message: `failed quota: ${name}: must specify ${missing.join('; ')}`, reason: 'Forbidden' } };
    }
    const all = namespaces.map((ns) => quotaUsed(ks, ns, keys));
    const used = Object.fromEntries(keys.map((k) => [k, all.reduce((n, u) => n + u[k], 0)]));
    const over = [...keys].sort().filter((k) => {
      const inc = add[ALIAS[k] ?? k] ?? add[k] ?? 0;
      return inc > 0 && used[k] + inc > amount(ALIAS[k] ?? k, hard[k]);
    });
    if (over.length) {
      const f = (pick: (k: string) => string) => over.map((k) => `${k}=${pick(k)}`).join(',');
      return {
        deny: {
          message: `exceeded quota: ${name}, requested: ${f((k) => fmt(ALIAS[k] ?? k, add[ALIAS[k] ?? k] ?? add[k]))}, used: ${f((k) => fmt(ALIAS[k] ?? k, used[k]))}, limited: ${f((k) => String(hard[k]))}`,
          reason: 'Forbidden',
        },
      };
    }
  }
  return undefined;
}

registerAdmission((ks, req) => {
  const ns = req.obj.metadata?.namespace;
  if (!ns || req.operation !== 'CREATE') return undefined;
  return quotaVerdict(ks, req.obj, listObjs(ks, 'ResourceQuota', ns).map((q) => ({ name: q.metadata.name, hard: q.spec?.hard ?? {}, namespaces: [ns] })));
});
