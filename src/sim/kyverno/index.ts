/**
 * Kyverno on the simulated cluster: its mutating and validating admission webhooks on the kube core's
 * admission hook, policy status, and the reports controller's background scan (PolicyReports).
 */
import { emit, getObj, infoOf, iso, listObjs, newMeta, putObj, removeObj } from '../kube/cluster';
import { reconcile } from '../kube/controllers';
import { registerAdmission, registerController, type AdmissionRequest } from '../kube/extensions';
import type { J, KObj, KubeState } from '../kube/types';
import { registerTick } from '../registry';
import type { SimState } from '../state';
import { KYVERNO_NS, kyvernoInstalled, registerKyvernoKinds, REPORT_GROUP } from './kinds';
import { allRules, autogenRules, evaluatePolicy, filtered, kindsOf, type RuleResult } from './policy';
import { bindHost } from './verify';

export function kyvernoUp(ks: KubeState): boolean {
  return kyvernoInstalled(ks) && (getObj(ks, 'Deployment', KYVERNO_NS, 'kyverno-admission-controller')?.status?.readyReplicas ?? 0) > 0;
}

/** Cluster policies by name, then the namespace's policies (the order Kyverno applies them). */
export function policiesFor(ks: KubeState, ns: string | undefined): KObj[] {
  return [...listObjs(ks, 'ClusterPolicy'), ...(ns ? listObjs(ks, 'Policy', ns) : [])];
}

function replaceInPlace(target: J, src: J): void {
  for (const k of Object.keys(target)) delete target[k];
  Object.assign(target, src);
}

const userOf = (req: AdmissionRequest) => req.user;

function mutateHook(ks: KubeState, req: AdmissionRequest) {
  if (!ks.objects || !kyvernoUp(ks) || filtered(req.obj)) return undefined;
  const failures: RuleResult[] = [];
  const warnings: string[] = [];
  for (const p of policiesFor(ks, req.obj.metadata?.namespace)) {
    if (p.spec?.admission === false) continue;
    const ctx = { operation: req.operation, old: req.old, user: userOf(req), ks };
    for (const only of ['mutate', 'verifyImages'] as const) {
      const results = evaluatePolicy(p, req.obj, ctx, only);
      for (const r of results.filter((x) => x.result === 'fail' || x.result === 'error')) {
        if (r.enforce) failures.push(r);
        else if (p.spec?.emitWarning) warnings.push(`policy ${p.metadata.name}.${r.rule}: ${r.message}`);
      }
      const last = [...results].reverse().find((r) => r.patched);
      if (last) replaceInPlace(req.obj, last.patched);
    }
  }
  // Image verification runs in Kyverno's mutating webhook, so that is the webhook that refuses.
  if (failures.length) return { deny: { message: blockedMessage(req.obj, failures, 'mutate.kyverno.svc-fail'), reason: 'Webhook' as const }, warnings };
  return warnings.length ? { warnings } : undefined;
}

/** How a single-quoted YAML scalar looks when Kyverno marshals the failures. */
const yamlScalar = (s: string) => (/[:#'"{}[\],&*!|>%@`]|^\s|\s$/.test(s) ? `'${s.replace(/'/g, "''")}'` : s);

export function blockedMessage(obj: J, failures: RuleResult[], webhook: string): string {
  const byPolicy = new Map<string, RuleResult[]>();
  for (const f of failures) byPolicy.set(f.policy, [...(byPolicy.get(f.policy) ?? []), f]);
  const ns = infoOf(obj.kind).namespaced ? obj.metadata?.namespace ?? 'default' : '';
  const blocks = [...byPolicy].map(([p, rs]) => `${p}:\n${rs.map((r) => `  ${r.rule}: ${yamlScalar(r.message)}`).join('\n')}`);
  return `admission webhook "${webhook}" denied the request: \n\nresource ${obj.kind}/${ns}/${obj.metadata?.name ?? ''} was blocked due to the following policies \n\n${blocks.join('\n')}`;
}

function validateHook(ks: KubeState, req: AdmissionRequest) {
  if (!ks.objects || !kyvernoUp(ks) || filtered(req.obj)) return undefined;
  const failures: RuleResult[] = [];
  const warnings: string[] = [];
  let webhook = 'validate.kyverno.svc-fail';
  for (const p of policiesFor(ks, req.obj.metadata?.namespace)) {
    if (p.spec?.admission === false) continue;
    const ctx = { operation: req.operation, old: req.old, user: userOf(req), ks };
    const results = evaluatePolicy(p, req.obj, ctx, 'validate').filter((r) => r.result === 'fail' || r.result === 'error');
    // allowExistingViolations (default true): an update may keep a violation the object already had.
    const before = req.operation === 'UPDATE' && req.old ? evaluatePolicy(p, req.old, ctx, 'validate').filter((r) => r.result === 'fail') : [];
    for (const r of results) {
      const existing = before.some((b) => b.rule === r.rule) && r.result === 'fail' && p.spec?.allowExistingViolations !== false;
      if (r.enforce && !existing) {
        failures.push(r);
        if (p.spec?.failurePolicy === 'Ignore' && failures.length === 1) webhook = 'validate.kyverno.svc-ignore';
      } else if (p.spec?.emitWarning) warnings.push(`policy ${p.metadata.name}.${r.rule}: ${r.message}`);
    }
  }
  if (failures.length) return { deny: { message: blockedMessage(req.obj, failures, webhook), reason: 'Webhook' as const }, warnings };
  return warnings.length ? { warnings } : undefined;
}

// ------------------------------------------------------------------ policy status and background scan

function policyStatus(p: KObj, now: number): void {
  const count = (t: string) => (p.spec?.rules ?? []).filter((r: J) => r[t] !== undefined).length;
  const old = (p.status?.conditions ?? [])[0];
  p.status = {
    autogen: { rules: autogenRules(p) },
    conditions: [{ lastTransitionTime: old?.lastTransitionTime ?? iso(now), message: 'Ready', reason: 'Succeeded', status: 'True', type: 'Ready' }],
    rulecount: { generate: count('generate'), mutate: count('mutate'), validate: count('validate'), verifyimages: count('verifyImages') },
    validatingadmissionpolicy: { generated: false, message: '' },
  };
}

const resultOrder = (a: J, b: J) => (a.policy === b.policy ? (a.rule < b.rule ? -1 : 1) : a.policy < b.policy ? -1 : 1);

/** Scan every resource the background-enabled policies match and keep one report per resource. */
export function scan(ks: KubeState, now: number): void {
  const policies = [...listObjs(ks, 'ClusterPolicy'), ...listObjs(ks, 'Policy')].filter((p) => p.spec?.background !== false);
  const kinds = new Set(policies.flatMap((p) => allRules(p).filter((r) => r.validate || r.verifyImages).flatMap((r) => kindsOf(r.match).map((k) => k.split('/').pop()!))));
  const wanted = new Set<string>();
  const all = kinds.has('*') ? Object.keys(ks.objects) : [...kinds];
  for (const kind of all) {
    for (const obj of listObjs(ks, kind)) {
      if (filtered(obj) || obj.metadata.deletionTimestamp) continue;
      const results = policies.flatMap((p) => [...evaluatePolicy(p, obj, { operation: 'BACKGROUND', ks }, 'validate'), ...evaluatePolicy(p, obj, { operation: 'BACKGROUND', ks }, 'verifyImages')]);
      if (!results.length) continue;
      wanted.add(obj.metadata.uid);
      const reportKind = infoOf(obj.kind).namespaced ? 'PolicyReport' : 'ClusterPolicyReport';
      const ns = infoOf(obj.kind).namespaced ? obj.metadata.namespace : undefined;
      const existing = getObj(ks, reportKind, ns, obj.metadata.uid);
      const prev = new Map<string, J>((existing?.results ?? []).map((r: J) => [`${r.policy}/${r.rule}`, r]));
      const rows = results
        .map((r) => {
          const p = policies.find((x) => x.metadata.name === r.policy && (x.kind === 'ClusterPolicy' || x.metadata.namespace === r.policyNamespace));
          const ann = p?.metadata.annotations ?? {};
          const scored = ann['policies.kyverno.io/scored'] !== 'false';
          const result = r.result === 'fail' && !scored ? 'warn' : r.result;
          const old = prev.get(`${r.policy}/${r.rule}`);
          if (result === 'fail' && old?.result !== 'fail') emit(ks, now, obj, 'Warning', 'PolicyViolation', `policy ${r.policy}/${r.rule} fail: ${r.message}`, 'kyverno-scan');
          const row: J = {
            ...(ann['policies.kyverno.io/category'] ? { category: ann['policies.kyverno.io/category'] } : {}),
            message: r.message,
            policy: r.policyNamespace ? `${r.policyNamespace}/${r.policy}` : r.policy,
            result,
            rule: r.rule,
            scored,
            ...(ann['policies.kyverno.io/severity'] ? { severity: ann['policies.kyverno.io/severity'] } : {}),
            source: 'kyverno',
            timestamp: old && old.result === result && old.message === r.message ? old.timestamp : { nanos: 0, seconds: Math.floor(now / 1000) },
          };
          return row;
        })
        .sort(resultOrder);
      const summary = { error: 0, fail: 0, pass: 0, skip: 0, warn: 0 } as Record<string, number>;
      for (const r of rows) summary[r.result]++;
      if (existing) {
        if (JSON.stringify(existing.results) !== JSON.stringify(rows)) {
          existing.results = rows;
          existing.summary = summary;
        }
        continue;
      }
      putObj(ks, {
        apiVersion: `${REPORT_GROUP}/v1alpha2`,
        kind: reportKind,
        metadata: { ...newMeta(ks, now, obj.metadata.uid, ns), labels: { 'app.kubernetes.io/managed-by': 'kyverno' }, ownerReferences: [{ apiVersion: obj.apiVersion, kind: obj.kind, name: obj.metadata.name, uid: obj.metadata.uid, controller: false, blockOwnerDeletion: false }] },
        scope: { apiVersion: obj.apiVersion, kind: obj.kind, name: obj.metadata.name, ...(ns ? { namespace: ns } : {}), uid: obj.metadata.uid },
        results: rows,
        summary,
      } as KObj);
    }
  }
  for (const kind of ['PolicyReport', 'ClusterPolicyReport']) for (const r of listObjs(ks, kind)) if (!wanted.has(r.metadata.name)) removeObj(ks, r);
}

export function kyvernoController(host: SimState, ks: KubeState, now: number): void {
  bindHost(host);
  if (!kyvernoInstalled(ks) || !kyvernoUp(ks)) return;
  for (const p of [...listObjs(ks, 'ClusterPolicy'), ...listObjs(ks, 'Policy')]) policyStatus(p, now);
  scan(ks, now);
}

let wired = false;

export function wireKyverno(): void {
  if (wired) return;
  wired = true;
  registerKyvernoKinds();
  registerAdmission(mutateHook, 'mutating');
  registerAdmission(validateHook);
  registerController(kyvernoController);
  registerTick((state) => {
    const host = state.context?.host ?? state;
    bindHost(host);
    if (host.kube && kyvernoInstalled(host.kube)) reconcile(host);
  });
}

export { installKyverno, kyvernoInstalled, KYVERNO_VERSION } from './kinds';
export { bindHost } from './verify';
