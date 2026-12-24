/**
 * ClusterResourceQuota: one quota over every project its selector picks (by annotation, such as who asked for the
 * project, or by label). Its projects' administrators see it as an AppliedClusterResourceQuota.
 */
import { listObjs, putObj, removeObj } from '../../kube/cluster';
import { registerAdmission, registerKind } from '../../kube/extensions';
import { hardErrors, quotaStatus, quotaVerdict } from '../../kube/quota';
import { KubectlError, parseFlags, selectorMatches, type KCtx } from '../../kube/cli/common';
import { dumpOrCreate } from '../../kube/cli/workloads';
import type { J, KObj, KubeState } from '../../kube/types';
import { kind, meta } from '../kinds';
import { tabbed } from '../tabwriter';

const INFO = kind('ClusterResourceQuota', 'clusterresourcequotas', 'quota.openshift.io', false, ['clusterquota']);
const APPLIED = kind('AppliedClusterResourceQuota', 'appliedclusterresourcequotas', 'quota.openshift.io', true);
export const QUOTA_CRDS = [INFO.crd, APPLIED.crd];

/** The projects a cluster quota counts together. */
export function selected(ks: KubeState, q: KObj): string[] {
  const { annotations, labels } = (q.spec.selector ?? {}) as J;
  const has = (all: Record<string, string> | undefined, want: Record<string, string>) => Object.entries(want).every(([k, v]) => all?.[k] === v);
  const expressions = ((labels?.matchExpressions ?? []) as J[]).map((e) => {
    const vals = `(${(e.values ?? []).join(',')})`;
    return { In: `${e.key} in ${vals}`, NotIn: `${e.key} notin ${vals}`, Exists: e.key, DoesNotExist: `!${e.key}` }[e.operator as string] ?? '';
  });
  return listObjs(ks, 'Namespace')
    .filter((n) => has(n.metadata.annotations, annotations ?? {}) && has(n.metadata.labels, labels?.matchLabels ?? {}) && expressions.every((e) => selectorMatches(n.metadata.labels, e)))
    .map((n) => n.metadata.name);
}

function validate(o: J): string[] {
  const errs: string[] = [];
  const s = o.spec?.selector ?? {};
  const labels = s.labels ?? {};
  if (!Object.keys(s.annotations ?? {}).length && !Object.keys(labels.matchLabels ?? {}).length && !(labels.matchExpressions ?? []).length) errs.push('spec.selector.labels: Invalid value: "null": must restrict the selected projects');
  if (!o.spec?.quota) errs.push('spec.quota: Required value');
  else errs.push(...hardErrors(o.spec.quota.hard, 'spec.quota.hard'));
  return errs;
}

const goMap = (m: Record<string, string> | undefined) => `map[${Object.entries(m ?? {}).map(([k, v]) => `${k}:${v}`).join(' ')}]`;

function describe(q: KObj, _ks: KubeState, now: number): string {
  const total: J = q.status?.total ?? {};
  const hard: Record<string, string> = total.hard ?? q.spec.quota?.hard ?? {};
  const labels = q.spec.selector?.labels?.matchLabels as Record<string, string> | undefined;
  return tabbed(
    meta(q, now) +
      `Namespace Selector: ${JSON.stringify(((q.status?.namespaces ?? []) as J[]).map((n) => n.namespace)).replace(/,/g, ' ')}\n` +
      `Label Selector: ${Object.entries(labels ?? {}).map(([k, v]) => `${k}=${v}`).join(',')}\n` +
      `AnnotationSelector: ${goMap(q.spec.selector?.annotations)}\n` +
      `Resource\tUsed\tHard\n--------\t----\t----\n` +
      Object.keys(hard).sort().map((k) => `${k}\t${total.used?.[k] ?? '0'}\t${hard[k]}\n`).join(''),
  );
}

/** Keep every quota's status, and the view of it each selected project has. */
export function clusterQuotaController(ks: KubeState): void {
  const live = new Set<KObj>();
  for (const q of listObjs(ks, 'ClusterResourceQuota')) {
    const hard: Record<string, string> = q.spec.quota?.hard ?? {};
    const names = selected(ks, q);
    q.status = { namespaces: names.map((namespace) => ({ namespace, status: quotaStatus(ks, [namespace], hard) })), total: quotaStatus(ks, names, hard) };
    for (const ns of names) {
      const o: KObj = { apiVersion: APPLIED.apiVersion, kind: 'AppliedClusterResourceQuota', metadata: { ...q.metadata, namespace: ns }, spec: q.spec, status: q.status };
      putObj(ks, o);
      live.add(o);
    }
  }
  for (const o of listObjs(ks, 'AppliedClusterResourceQuota')) if (!live.has(o)) removeObj(ks, o);
}

/** `oc create clusterresourcequota NAME --project-annotation-selector=k=v --project-label-selector=k=v --hard=…` */
export function createClusterQuota(k: KCtx, argv: string[]): number {
  const f = parseFlags('create clusterresourcequota', argv, { value: ['project-label-selector', 'project-annotation-selector', 'hard', 'dry-run', 'o', 'output'], bool: ['save-config'], alias: { o: 'output' } });
  if (f.args.length !== 1) throw new KubectlError(`error: NAME is required: ${JSON.stringify(f.args).replace(/,/g, ' ')}`);
  const pairs = (flag: string, what: string) => {
    const out: Record<string, string> = {};
    for (const p of (f.multi[flag] ?? []).flatMap((v) => v.split(',')).filter(Boolean)) {
      const eq = p.indexOf('=');
      if (eq <= 0) throw new KubectlError(`error: ${what}`.replace('%s', p));
      out[p.slice(0, eq)] = p.slice(eq + 1);
    }
    return Object.keys(out).length ? out : undefined;
  };
  const labels = pairs('project-label-selector', 'invalid label selector: %s');
  const annotations = pairs('project-annotation-selector', 'invalid annotation selector: %s');
  if (!labels && !annotations) throw new KubectlError('error: at least one of "project-label-selector" or "project-annotation-selector" is required');
  const hard = pairs('hard', 'invalid argument "%s" for --hard: must be key=value') ?? {};
  return dumpOrCreate(k, f, {
    apiVersion: INFO.apiVersion,
    kind: 'ClusterResourceQuota',
    metadata: { creationTimestamp: null, name: f.args[0] },
    spec: { quota: { hard }, selector: { annotations: annotations ?? null, labels: labels ? { matchLabels: labels } : null } },
    status: { namespaces: null, total: {} },
  });
}

export function registerClusterQuota(): void {
  registerKind({ info: INFO, columns: (objs, age) => ({ head: ['NAME', 'AGE'], rows: objs.map((o) => ({ obj: o, cells: [o.metadata.name, age(o)] })) }), validate, describe });
  registerKind({
    info: APPLIED,
    columns: (objs) => ({ head: ['NAME', 'LABEL SELECTOR', 'ANNOTATION SELECTOR'], rows: objs.map((o) => ({ obj: o, cells: [o.metadata.name, Object.entries((o.spec.selector?.labels?.matchLabels ?? {}) as Record<string, string>).map(([k, v]) => `${k}=${v}`).join(',') || '<none>', o.spec.selector?.annotations ? goMap(o.spec.selector.annotations) : '<none>'] })) }),
    validate: () => ['opsipelago: this is a project\'s view of a ClusterResourceQuota; change the ClusterResourceQuota instead'],
    describe,
  });
  registerAdmission((ks, req) => {
    const ns = req.obj.metadata?.namespace;
    if (!ns || req.operation !== 'CREATE' || !ks.objects.ClusterResourceQuota) return undefined;
    const quotas = listObjs(ks, 'ClusterResourceQuota').map((q) => ({ name: q.metadata.name, hard: (q.spec.quota?.hard ?? {}) as Record<string, string>, namespaces: selected(ks, q) }));
    return quotaVerdict(ks, req.obj, quotas.filter((q) => q.namespaces.includes(ns)));
  });
}
