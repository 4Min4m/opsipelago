/**
 * Kyverno policies: which rules apply to a resource (match/exclude, the default resource filters),
 * rules generated for pod controllers (autogen), variables, conditions, and each rule's result.
 */
import { getObj, matches } from '../kube/cluster';
import type { J, KObj, KubeState } from '../kube/types';
import { checkPattern, quantity, strategicMerge, wildcard } from './pattern';
import { hostOf, verifyRule } from './verify';

export type Result = 'pass' | 'fail' | 'warn' | 'error' | 'skip';

export interface RuleResult {
  policy: string;
  /** Namespace of a namespaced Policy. */
  policyNamespace?: string;
  rule: string;
  type: 'validate' | 'mutate' | 'verifyImages';
  result: Result;
  message: string;
  enforce: boolean;
  /** For mutate rules (and verifyImages pinning digests) that changed the resource. */
  patched?: J;
}

export interface EvalContext {
  operation: 'CREATE' | 'UPDATE' | 'BACKGROUND';
  old?: J;
  user?: string;
  /** Namespace labels (namespaceSelector); none outside a cluster (the CLI). */
  ks?: KubeState;
  /** The machine whose registry holds image signatures (verifyImages); else the cluster's bound host. */
  host?: import('../state').SimState;
}

/** Kyverno's default `resourceFilters` (its ConfigMap): kinds and namespaces it never looks at. */
export const FILTERED_NAMESPACES = ['kube-system', 'kube-public', 'kube-node-lease', 'kyverno'];
export const FILTERED_KINDS = ['Event', 'Node', 'APIService', 'TokenReview', 'SubjectAccessReview', 'SelfSubjectAccessReview', 'Binding', 'ReplicaSet', 'AdmissionReport', 'ClusterAdmissionReport', 'BackgroundScanReport', 'ClusterBackgroundScanReport', 'PolicyReport', 'ClusterPolicyReport', 'EphemeralReport', 'ClusterEphemeralReport', 'UpdateRequest'];

export function filtered(obj: J): boolean {
  return FILTERED_KINDS.includes(obj.kind) || FILTERED_NAMESPACES.includes(obj.metadata?.namespace ?? '');
}

export const POD_CONTROLLERS = ['DaemonSet', 'Deployment', 'Job', 'ReplicaSet', 'ReplicationController', 'StatefulSet'];

const isObj = (v: unknown): v is Record<string, J> => !!v && typeof v === 'object' && !Array.isArray(v);

// ------------------------------------------------------------------ match / exclude

function filters(block: J | undefined): { list: J[]; all: boolean } {
  if (!block) return { list: [], all: false };
  if (block.any) return { list: block.any, all: false };
  if (block.all) return { list: block.all, all: true };
  if (block.resources) return { list: [block], all: true };
  return { list: [], all: false };
}

export function kindsOf(block: J | undefined): string[] {
  return filters(block).list.flatMap((f) => f.resources?.kinds ?? []);
}

const kindName = (k: string) => k.split('/').pop()!.split('.')[0];

function filterMatches(f: J, obj: J, ctx: EvalContext): boolean {
  const r = f.resources ?? {};
  const name = obj.metadata?.name ?? '';
  const ns = obj.kind === 'Namespace' ? name : obj.metadata?.namespace;
  if (r.kinds && !r.kinds.some((k: string) => k === '*' || kindName(k) === obj.kind)) return false;
  const names: string[] = [...(r.names ?? []), ...(r.name ? [r.name] : [])];
  if (names.length && !names.some((n) => wildcard(n, name))) return false;
  if (r.namespaces?.length && !(ns && r.namespaces.some((n: string) => wildcard(n, ns)))) return false;
  if (r.operations?.length && ctx.operation !== 'BACKGROUND' && !r.operations.includes(ctx.operation)) return false;
  if (r.selector && !matches(obj.metadata?.labels, r.selector)) return false;
  if (r.annotations && !Object.entries(r.annotations).every(([k, v]) => wildcard(String(v), obj.metadata?.annotations?.[k] ?? '\u0000'))) return false;
  if (r.namespaceSelector) {
    const nsObj = ctx.ks && ns ? getObj(ctx.ks, 'Namespace', undefined, ns) : undefined;
    if (!matches(nsObj?.metadata.labels, r.namespaceSelector)) return false;
  }
  return true;
}

function blockMatches(block: J | undefined, obj: J, ctx: EvalContext): boolean {
  const { list, all } = filters(block);
  if (!list.length) return false;
  return all ? list.every((f) => filterMatches(f, obj, ctx)) : list.some((f) => filterMatches(f, obj, ctx));
}

export function ruleApplies(rule: J, obj: J, ctx: EvalContext): boolean {
  return blockMatches(rule.match, obj, ctx) && !blockMatches(rule.exclude, obj, ctx);
}

// ------------------------------------------------------------------ autogen

function swapKinds(block: J | undefined, kinds: string[]): J | undefined {
  if (!block) return block;
  const copy = structuredClone(block);
  for (const f of filters(copy).list) if (f.resources?.kinds) f.resources.kinds = kinds;
  return copy;
}

function nest(v: J, path: string[]): J {
  return path.reduceRight((acc, key) => ({ [key]: acc }), v);
}

function retarget(rule: J, name: string, kinds: string[], path: string[], expr: string): J {
  const out: J = { ...structuredClone(rule), name, match: swapKinds(rule.match, kinds) };
  if (rule.exclude) out.exclude = swapKinds(rule.exclude, kinds);
  const fix = (v: J) => JSON.parse(JSON.stringify(v).replace(/request\.object\.spec\b/g, `request.object.${expr}`));
  if (rule.validate) {
    out.validate = { ...structuredClone(rule.validate) };
    if (rule.validate.pattern) out.validate.pattern = nest(rule.validate.pattern, path);
    if (rule.validate.anyPattern) out.validate.anyPattern = rule.validate.anyPattern.map((p: J) => nest(p, path));
    if (rule.validate.deny) out.validate.deny = fix(rule.validate.deny);
    if (rule.validate.message) out.validate.message = fix(rule.validate.message);
  }
  if (rule.mutate?.patchStrategicMerge) out.mutate = { ...structuredClone(rule.mutate), patchStrategicMerge: nest(rule.mutate.patchStrategicMerge, path) };
  if (rule.preconditions) out.preconditions = fix(rule.preconditions);
  return out;
}

/** Rules Kyverno writes for pod controllers from a rule that matches Pods only. */
export function autogenRules(policy: J): J[] {
  const ann = policy.metadata?.annotations?.['pod-policies.kyverno.io/autogen-controllers'];
  if (ann === 'none') return [];
  const want = ann ? ann.split(',').map((s: string) => s.trim()) : [...POD_CONTROLLERS, 'CronJob'];
  const out: J[] = [];
  for (const rule of policy.spec?.rules ?? []) {
    const kinds = kindsOf(rule.match);
    if (!kinds.length || !kinds.every((k) => kindName(k) === 'Pod')) continue;
    if (filters(rule.match).list.some((f) => f.resources?.names || f.resources?.name)) continue;
    if (!rule.validate && !rule.mutate?.patchStrategicMerge && !rule.verifyImages) continue;
    const ctrl = POD_CONTROLLERS.filter((k) => want.includes(k));
    if (ctrl.length) out.push(retarget(rule, `autogen-${rule.name}`, ctrl, ['spec', 'template'], 'spec.template.spec'));
    if (want.includes('CronJob')) out.push(retarget(rule, `autogen-cronjob-${rule.name}`, ['CronJob'], ['spec', 'jobTemplate', 'spec', 'template'], 'spec.jobTemplate.spec.template.spec'));
  }
  return out;
}

export function allRules(policy: J): J[] {
  return [...(policy.spec?.rules ?? []), ...autogenRules(policy)];
}

// ------------------------------------------------------------------ variables and conditions

export class VariableError extends Error {}

function lookup(expr: string, vars: J): unknown {
  const e = expr.trim();
  if (!/^[A-Za-z_][\w]*(\.[A-Za-z_][\w-]*|\."[^"]+")*$/.test(e)) throw new VariableError(`opsipelago: the JMESPath expression "${e}" is not simulated (use a plain path such as request.object.metadata.name)`);
  let cur: unknown = vars;
  for (const part of e.match(/"[^"]+"|[^.]+/g) ?? []) {
    const key = part.startsWith('"') ? part.slice(1, -1) : part;
    cur = isObj(cur) ? cur[key] : undefined;
  }
  return cur;
}

function varsFor(obj: J, ctx: EvalContext): J {
  const user = ctx.user ?? 'kubernetes-admin';
  const sa = /^system:serviceaccount:[^:]+:(.+)$/.exec(user)?.[1] ?? '';
  return {
    request: { object: obj, oldObject: ctx.old ?? null, operation: ctx.operation === 'BACKGROUND' ? 'CREATE' : ctx.operation, namespace: obj.metadata?.namespace ?? '', userInfo: { username: user } },
    serviceAccountName: sa,
  };
}

/** `{{ path }}` in a string; a string that is only one variable gives the value itself. */
export function substitute(v: unknown, vars: J): unknown {
  if (typeof v === 'string') {
    const whole = /^\{\{(.+?)\}\}$/.exec(v.trim());
    if (whole) return lookup(whole[1], vars) ?? null;
    return v.replace(/\{\{(.+?)\}\}/g, (_, e) => {
      const x = lookup(e, vars);
      return x === undefined || x === null ? '' : typeof x === 'object' ? JSON.stringify(x) : String(x);
    });
  }
  if (Array.isArray(v)) return v.map((x) => substitute(x, vars));
  if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, substitute(x, vars)]));
  return v;
}

const OPERATORS = ['Equals', 'NotEquals', 'AnyIn', 'AllIn', 'AnyNotIn', 'AllNotIn', 'GreaterThan', 'GreaterThanOrEquals', 'LessThan', 'LessThanOrEquals'];

function condition(c: J, vars: J): boolean {
  const key = substitute(c.key, vars);
  const value = substitute(c.value, vars);
  const eq = (a: unknown, b: unknown) => (typeof b === 'string' && typeof a === 'string' ? wildcard(b, a) : JSON.stringify(a) === JSON.stringify(b));
  const keys = Array.isArray(key) ? key : [key];
  const vals = Array.isArray(value) ? value : [value];
  const inVals = (k: unknown) => vals.some((v) => eq(k, v));
  const num = (a: unknown, b: unknown, f: (x: number, y: number) => boolean) => {
    const x = quantity(a);
    const y = quantity(b);
    return x !== undefined && y !== undefined && f(x, y);
  };
  switch (c.operator) {
    case 'Equals':
      return eq(key, value);
    case 'NotEquals':
      return !eq(key, value);
    case 'AnyIn':
      return keys.some(inVals);
    case 'AllIn':
      return keys.every(inVals);
    case 'AnyNotIn':
      return keys.some((k) => !inVals(k));
    case 'AllNotIn':
      return keys.every((k) => !inVals(k));
    case 'GreaterThan':
      return num(key, value, (x, y) => x > y);
    case 'GreaterThanOrEquals':
      return num(key, value, (x, y) => x >= y);
    case 'LessThan':
      return num(key, value, (x, y) => x < y);
    case 'LessThanOrEquals':
      return num(key, value, (x, y) => x <= y);
  }
  throw new VariableError(`unknown operator "${c.operator}"`);
}

/** `{any: [...], all: [...]}` or a plain list (all). */
export function conditionsHold(block: J, vars: J): boolean {
  if (Array.isArray(block)) return block.every((c) => condition(c, vars));
  const any: J[] | undefined = block?.any;
  const all: J[] | undefined = block?.all;
  return (!any || !any.length || any.some((c) => condition(c, vars))) && (!all || all.every((c) => condition(c, vars)));
}

export function conditionProblems(block: J, at: string): string[] {
  const list: { c: J; f: string }[] = Array.isArray(block) ? block.map((c, i) => ({ c, f: `${at}[${i}]` })) : [...(block?.any ?? []).map((c: J, i: number) => ({ c, f: `${at}.any[${i}]` })), ...(block?.all ?? []).map((c: J, i: number) => ({ c, f: `${at}.all[${i}]` }))];
  return list.filter(({ c }) => !OPERATORS.includes(c.operator)).map(({ c, f }) => `${f}.operator: Unsupported value: "${c.operator ?? ''}": supported values: ${OPERATORS.map((o) => `"${o}"`).join(', ')}`);
}

// ------------------------------------------------------------------ evaluation

export function failureAction(policy: J, rule: J, ns: string | undefined): 'Enforce' | 'Audit' {
  let a: string = rule.validate?.failureAction ?? policy.spec?.validationFailureAction ?? 'Audit';
  for (const o of policy.spec?.validationFailureActionOverrides ?? []) if (ns && (o.namespaces ?? []).some((n: string) => wildcard(n, ns))) a = o.action;
  return /^enforce$/i.test(a) ? 'Enforce' : 'Audit';
}

function validateRule(rule: J, obj: J, vars: J): { result: Result; message: string } {
  const v = rule.validate;
  const msg = () => String(substitute(v.message ?? '', vars)).replace(/\.$/, '');
  const head = () => (v.message ? `validation error: ${msg()}. ` : 'validation error: ');
  if (v.pattern !== undefined) {
    const r = checkPattern(v.pattern, obj);
    if ('ok' in r) return { result: 'pass', message: `validation rule '${rule.name}' passed.` };
    if ('skip' in r) return { result: 'skip', message: 'conditional anchor mismatch' };
    return { result: 'fail', message: `${head()}rule ${rule.name} failed at path ${r.fail}` };
  }
  if (v.anyPattern !== undefined) {
    const rs = (v.anyPattern as J[]).map((p) => checkPattern(p, obj));
    if (rs.some((r) => 'ok' in r)) return { result: 'pass', message: `validation rule '${rule.name}' anyPattern[${rs.findIndex((r) => 'ok' in r)}] passed.` };
    if (rs.every((r) => 'skip' in r)) return { result: 'skip', message: 'conditional anchor mismatch' };
    return { result: 'fail', message: `${head()}${rs.map((r, i) => ('fail' in r ? `rule ${rule.name}[${i}] failed at path ${r.fail}` : '')).filter(Boolean).join(' ')}` };
  }
  if (v.deny !== undefined) {
    if (!conditionsHold(v.deny.conditions ?? {}, vars)) return { result: 'pass', message: `validation rule '${rule.name}' passed.` };
    return { result: 'fail', message: v.message ? String(substitute(v.message, vars)) : `validation error: rule ${rule.name} failed` };
  }
  return { result: 'error', message: `opsipelago: this kind of validate rule is not simulated` };
}

/** Every applicable rule of one policy on one resource (mutate rules get the patched object). */
export function evaluatePolicy(policy: J, obj: J, ctx: EvalContext, only?: 'validate' | 'mutate' | 'verifyImages'): RuleResult[] {
  if (policy.kind === 'Policy' && obj.metadata?.namespace !== policy.metadata?.namespace) return [];
  const out: RuleResult[] = [];
  let cur = obj;
  for (const rule of allRules(policy)) {
    const type = rule.validate ? 'validate' : rule.mutate ? 'mutate' : rule.verifyImages ? 'verifyImages' : undefined;
    if (!type || (only && type !== only) || !ruleApplies(rule, cur, ctx)) continue;
    const base = { policy: policy.metadata.name, ...(policy.kind === 'Policy' ? { policyNamespace: policy.metadata.namespace } : {}), rule: rule.name, type, enforce: type === 'validate' && failureAction(policy, rule, cur.metadata?.namespace) === 'Enforce' } as const;
    try {
      const vars = varsFor(cur, ctx);
      if (rule.preconditions && !conditionsHold(rule.preconditions, vars)) {
        out.push({ ...base, result: 'skip', message: 'preconditions not met' });
        continue;
      }
      if (type === 'validate') {
        out.push({ ...base, ...validateRule(rule, cur, vars) });
        continue;
      }
      if (type === 'verifyImages') {
        const action = /^enforce$/i.test(policy.spec?.validationFailureAction ?? '') ? 'Enforce' : 'Audit';
        const v = verifyRule(rule, cur, ctx.host ?? hostOf(ctx.ks), action);
        if (v.result === 'skip') continue;
        if (v.patched) cur = v.patched;
        out.push({ ...base, result: v.result, message: v.message, enforce: v.enforce, ...(v.patched ? { patched: v.patched } : {}) });
        continue;
      }
      const patch = rule.mutate.patchStrategicMerge;
      if (patch === undefined) {
        out.push({ ...base, result: 'error', message: 'opsipelago: only patchStrategicMerge mutations are simulated' });
        continue;
      }
      const next = strategicMerge(substitute(patch, vars) as J, cur);
      if (next === undefined) {
        out.push({ ...base, result: 'skip', message: 'conditional anchor mismatch' });
        continue;
      }
      const changed = JSON.stringify(next) !== JSON.stringify(cur);
      cur = next;
      const where = cur.metadata?.namespace ? ` in namespace ${cur.metadata.namespace}` : '';
      out.push({ ...base, result: 'pass', message: changed ? `mutated ${cur.kind}/${cur.metadata?.name}${where}` : 'mutation resulted in no changes', ...(changed ? { patched: cur } : {}) });
    } catch (e) {
      if (!(e instanceof VariableError)) throw e;
      out.push({ ...base, result: 'error', message: e.message });
    }
  }
  return out;
}

export function resourceId(obj: J): string {
  return `${obj.metadata?.namespace ?? ''}/${obj.kind}/${obj.metadata?.name ?? ''}`;
}

export type { KObj };
