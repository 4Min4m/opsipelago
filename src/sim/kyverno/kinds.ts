/** Kyverno's resource kinds (policies, policy reports), policy validation and the installation. */
import { parse as parseYaml } from 'yaml';
import { putObj } from '../kube/cluster';
import { registerKind, type KindExt } from '../kube/extensions';
import { admit } from '../kube/manifest';
import type { J, KObj, KubeState } from '../kube/types';
import { conditionProblems, kindsOf } from './policy';
import { verifyImagesProblems } from './verify';

export const KYVERNO_VERSION = 'v1.13.2';
export const KYVERNO_NS = 'kyverno';
export const GROUP = 'kyverno.io';
export const REPORT_GROUP = 'wgpolicyk8s.io';
export const CRDS = [`clusterpolicies.${GROUP}`, `policies.${GROUP}`, `policyreports.${REPORT_GROUP}`, `clusterpolicyreports.${REPORT_GROUP}`];

const ready = (o: KObj) => (o.status?.conditions ?? []).find((c: J) => c.type === 'Ready');

const policyColumns: KindExt['columns'] = (objs, age) => ({
  head: ['NAME', 'ADMISSION', 'BACKGROUND', 'READY', 'AGE', 'MESSAGE'],
  rows: objs.map((o) => ({ obj: o, cells: [o.metadata.name, String(o.spec?.admission !== false), String(o.spec?.background !== false), ready(o)?.status ?? '', age(o), ready(o)?.message ?? ''] })),
});

const reportColumns: KindExt['columns'] = (objs, age) => ({
  head: ['NAME', 'KIND', 'NAME', 'PASS', 'FAIL', 'WARN', 'ERROR', 'SKIP', 'AGE'],
  rows: objs.map((o) => {
    const s = o.summary ?? {};
    return { obj: o, cells: [o.metadata.name, o.scope?.kind ?? '', o.scope?.name ?? '', String(s.pass ?? 0), String(s.fail ?? 0), String(s.warn ?? 0), String(s.error ?? 0), String(s.skip ?? 0), age(o)] };
  }),
});

const ACTIONS = ['audit', 'enforce', 'Audit', 'Enforce'];
const notSim = (field: string, what: string) => `${field}: opsipelago: ${what} is not simulated`;

function validateFilter(block: J | undefined, at: string): string[] {
  if (!block) return [];
  const list: { f: J; at: string }[] = block.any ? block.any.map((f: J, i: number) => ({ f, at: `${at}.any[${i}]` })) : block.all ? block.all.map((f: J, i: number) => ({ f, at: `${at}.all[${i}]` })) : [{ f: block, at }];
  const errs: string[] = [];
  for (const { f, at: a } of list) {
    for (const k of ['subjects', 'roles', 'clusterRoles']) if (f[k]) errs.push(notSim(`${a}.${k}`, `matching by ${k}`));
    if (f.resources && !Array.isArray(f.resources.kinds ?? [])) errs.push(`${a}.resources.kinds: Invalid value: "string": must be a list`);
  }
  return errs;
}

export function validatePolicy(o: J): string[] {
  const errs: string[] = [];
  const spec = o.spec ?? {};
  const rules: J[] = spec.rules ?? [];
  if (!rules.length) errs.push('spec.rules: Required value: a policy must have at least one rule');
  if (spec.validationFailureAction !== undefined && !ACTIONS.includes(spec.validationFailureAction)) errs.push(`spec.validationFailureAction: Unsupported value: "${spec.validationFailureAction}": supported values: "audit", "enforce", "Audit", "Enforce"`);
  if (spec.failurePolicy !== undefined && !['Fail', 'Ignore'].includes(spec.failurePolicy)) errs.push(`spec.failurePolicy: Unsupported value: "${spec.failurePolicy}": supported values: "Fail", "Ignore"`);
  const names = new Set<string>();
  rules.forEach((r, i) => {
    const at = `spec.rules[${i}]`;
    if (!r.name) errs.push(`${at}.name: Required value: a rule must have a name`);
    else if (names.has(r.name)) errs.push(`${at}.name: Invalid value: "${r.name}": duplicate rule name`);
    names.add(r.name);
    const types = ['validate', 'mutate', 'generate', 'verifyImages'].filter((t) => r[t] !== undefined);
    if (types.length !== 1) errs.push(`${at}: Invalid value: "${r.name ?? ''}": a rule must have exactly one of validate, mutate, generate or verifyImages`);
    if (r.generate) errs.push(notSim(`${at}.generate`, 'generate'));
    if (r.verifyImages) errs.push(...verifyImagesProblems(r.verifyImages, `${at}.verifyImages`));
    if (!r.match) errs.push(`${at}.match: Required value: a rule must have a match block`);
    else if (!kindsOf(r.match).length) errs.push(`${at}.match.resources.kinds: Required value: at least one kind is required`);
    errs.push(...validateFilter(r.match, `${at}.match`), ...validateFilter(r.exclude, `${at}.exclude`));
    if (r.context) errs.push(notSim(`${at}.context`, 'context (API calls, ConfigMaps)'));
    if (r.preconditions) errs.push(...conditionProblems(r.preconditions, `${at}.preconditions`));
    const v = r.validate;
    if (v) {
      const kinds = ['pattern', 'anyPattern', 'deny', 'foreach', 'podSecurity', 'cel', 'manifests'].filter((k) => v[k] !== undefined);
      if (kinds.length !== 1) errs.push(`${at}.validate: Invalid value: "": exactly one of pattern, anyPattern, deny, foreach, podSecurity, cel or manifests is required`);
      for (const k of ['foreach', 'podSecurity', 'cel', 'manifests']) if (v[k] !== undefined) errs.push(notSim(`${at}.validate.${k}`, `validate.${k}`));
      if (v.failureAction !== undefined && !['Audit', 'Enforce'].includes(v.failureAction)) errs.push(`${at}.validate.failureAction: Unsupported value: "${v.failureAction}": supported values: "Audit", "Enforce"`);
      if (v.deny?.conditions) errs.push(...conditionProblems(v.deny.conditions, `${at}.validate.deny.conditions`));
    }
    const m = r.mutate;
    if (m) {
      for (const k of ['patchesJson6902', 'foreach', 'targets', 'mutateExistingOnPolicyUpdate']) if (m[k] !== undefined) errs.push(notSim(`${at}.mutate.${k}`, `mutate.${k}`));
      if (m.patchStrategicMerge === undefined && !m.patchesJson6902 && !m.foreach) errs.push(`${at}.mutate: Required value: patchStrategicMerge is required`);
    }
  });
  return errs;
}

let registered = false;

export function registerKyvernoKinds(): void {
  if (registered) return;
  registered = true;
  registerKind({ info: { kind: 'ClusterPolicy', plural: 'clusterpolicies', singular: 'clusterpolicy', short: ['cpol'], apiVersion: `${GROUP}/v1`, namespaced: false, crd: CRDS[0] }, columns: policyColumns, validate: validatePolicy });
  registerKind({ info: { kind: 'Policy', plural: 'policies', singular: 'policy', short: ['pol'], apiVersion: `${GROUP}/v1`, namespaced: true, crd: CRDS[1] }, columns: policyColumns, validate: validatePolicy });
  registerKind({ info: { kind: 'PolicyReport', plural: 'policyreports', singular: 'policyreport', short: ['polr'], apiVersion: `${REPORT_GROUP}/v1alpha2`, namespaced: true, crd: CRDS[2] }, columns: reportColumns });
  registerKind({ info: { kind: 'ClusterPolicyReport', plural: 'clusterpolicyreports', singular: 'clusterpolicyreport', short: ['cpolr'], apiVersion: `${REPORT_GROUP}/v1alpha2`, namespaced: false, crd: CRDS[3] }, columns: reportColumns });
}

const COMPONENTS = ['admission-controller', 'background-controller', 'cleanup-controller', 'reports-controller'];
export const imageOf = (c: string) => `reg.kyverno.io/kyverno/${c === 'admission-controller' ? 'kyverno' : c}:${KYVERNO_VERSION}`;

const deployment = (c: string) => `apiVersion: apps/v1
kind: Deployment
metadata:
  name: kyverno-${c}
  namespace: ${KYVERNO_NS}
  labels: {app.kubernetes.io/component: ${c}, app.kubernetes.io/instance: kyverno, app.kubernetes.io/part-of: kyverno, app.kubernetes.io/version: 3.3.4}
spec:
  replicas: 1
  selector:
    matchLabels: {app.kubernetes.io/component: ${c}, app.kubernetes.io/instance: kyverno, app.kubernetes.io/part-of: kyverno}
  template:
    metadata:
      labels: {app.kubernetes.io/component: ${c}, app.kubernetes.io/instance: kyverno, app.kubernetes.io/part-of: kyverno}
    spec:
      containers:
      - name: ${c === 'admission-controller' ? 'kyverno' : 'controller'}
        image: ${imageOf(c)}
`;

/** `helm install kyverno kyverno/kyverno -n kyverno --create-namespace` (chart 3.3.4). */
export function installKyverno(ks: KubeState, now: number): void {
  registerKyvernoKinds();
  ks.crds = [...new Set([...(ks.crds ?? []), ...CRDS])];
  for (const c of COMPONENTS) {
    ks.images[imageOf(c)] = {
      listen: c === 'admission-controller' ? [9443, 8000] : [8000],
      logs: [`2024-12-02T09:00:00Z\tINFO\tsetup.version\tversion/version.go:33\tversion\t{"version": "${KYVERNO_VERSION}", "hash": "", "time": ""}`, `2024-12-02T09:00:01Z\tINFO\tsetup\tinternal/setup.go:118\tstarting ${c}`],
      memMi: c === 'admission-controller' ? 110 : 45,
      cpuM: 5,
    };
  }
  for (const text of [`apiVersion: v1\nkind: Namespace\nmetadata:\n  name: ${KYVERNO_NS}\n`, ...COMPONENTS.map(deployment)]) {
    const r = admit(ks, parseYaml(text), now, { source: 'kyverno', mode: 'apply' });
    if (r.action === 'created') putObj(ks, r.obj);
  }
}

export function kyvernoInstalled(ks: KubeState): boolean {
  return (ks.crds ?? []).includes(CRDS[0]);
}
