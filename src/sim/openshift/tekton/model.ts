/** What Pipelines, PipelineRuns, Tasks and TaskRuns have in common: conditions, variables, references. */
import { getObj, iso } from '../../kube/cluster';
import type { J, KObj, KubeState } from '../../kube/types';

export const TEKTON = 'tekton.dev';
export const PLATFORM = 'openshift-pipelines';
/** `docker.io/x@sha256` ids shown for step images. */
export type Values = Record<string, string | string[]>;

export interface Condition {
  type: string;
  status: 'True' | 'False' | 'Unknown';
  reason: string;
  message: string;
  lastTransitionTime: string;
}

export const condition = (o: KObj): Condition | undefined => (o.status?.conditions as Condition[] | undefined)?.[0];
export const ended = (o: KObj): boolean => (condition(o)?.status ?? 'Unknown') !== 'Unknown';
export const succeeded = (o: KObj): boolean => condition(o)?.status === 'True';

export function setCondition(o: KObj, now: number, status: Condition['status'], reason: string, message: string): void {
  const old = condition(o);
  if (old && old.status === status && old.reason === reason && old.message === message) return;
  o.status = { ...(o.status ?? {}), conditions: [{ type: 'Succeeded', status, reason, message, lastTransitionTime: old?.status === status ? old.lastTransitionTime : iso(now) }] };
  if (status !== 'Unknown') o.status.completionTime = iso(now);
}

/** The word `tkn` and the console show: Succeeded, Failed(Reason), Running, … */
export function statusWord(o: KObj): string {
  const c = condition(o);
  if (!c) return '---';
  const base = c.status === 'True' ? 'Succeeded' : c.status === 'False' ? (/Cancelled/.test(c.reason) ? 'Cancelled' : 'Failed') : 'Running';
  if (c.reason === 'PipelineRunPending') return 'Pending(PipelineRunPending)';
  if (c.status === 'Unknown' && c.reason === 'Pending') return 'Pending';
  return !c.reason || c.reason === base || c.reason === 'Completed' || ['Started', 'Running'].includes(c.reason) ? base : `${base}(${c.reason})`;
}

/** Replace `$(name)` with what is known; unknown variables stay. */
export function subst<T>(v: T, vars: Values): T {
  if (typeof v === 'string') {
    return v.replace(/\$\(([^()]+)\)/g, (all, raw: string) => {
      const name = raw.trim().replace(/^params\[['"](.+)['"]\]$/, 'params.$1');
      const i = /^(.+)\[(\d+|\*)\]$/.exec(name);
      const x = vars[i ? i[1] : name];
      if (x === undefined) return all;
      if (Array.isArray(x)) return i && i[2] !== '*' ? (x[Number(i[2])] ?? '') : x.join(' ');
      return x;
    }) as T;
  }
  if (Array.isArray(v)) {
    // `$(params.x[*])` alone in a list becomes the list's own items.
    return v.flatMap((x) => {
      const m = typeof x === 'string' ? /^\$\(([^()]+)\[\*\]\)$/.exec(x) : null;
      const list = m ? vars[m[1]] : undefined;
      return Array.isArray(list) ? list : [subst(x, vars)];
    }) as T;
  }
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, subst(x, vars)])) as T;
  return v;
}

/** `$(tasks.X.results.Y)` in a value: which tasks it needs. */
export function resultRefs(v: unknown): { task: string; result: string }[] {
  const text = JSON.stringify(v ?? null);
  return [...text.matchAll(/\$\(tasks\.([a-z0-9-]+)\.results\.([\w-]+)(?:\[[^\]]*\])?\)/g)].map((m) => ({ task: m[1], result: m[2] }));
}

export const paramValue = (v: unknown): string | string[] => (Array.isArray(v) ? v.map(String) : String(v ?? ''));

/** The declared parameters with the given values or their defaults; `missing` = no value at all. */
export function params(declared: J[] | undefined, given: J[] | undefined): { values: Values; missing: string[] } {
  const values: Values = {};
  const missing: string[] = [];
  for (const p of given ?? []) values[p.name] = paramValue(p.value);
  for (const d of declared ?? []) {
    if (values[d.name] !== undefined) continue;
    if (d.default !== undefined) values[d.name] = paramValue(d.default);
    else missing.push(d.name);
  }
  return { values, missing };
}

export const prefixed = (prefix: string, v: Values): Values => Object.fromEntries(Object.entries(v).map(([k, x]) => [`${prefix}.${k}`, x]));

export type Found = { name: string; spec: J } | { error: string; reason: 'missing' | 'resolver' };

/** A pipeline's or a run's reference to a Task or Pipeline: by name in the project, or through the cluster resolver. */
export function resolveRef(ks: KubeState, ns: string, kind: 'Task' | 'Pipeline', ref: J | undefined): Found {
  const plural = `${kind.toLowerCase()}s.${TEKTON}`;
  if (ref?.resolver) {
    if (ref.resolver !== 'cluster') return { reason: 'resolver', error: `opsipelago: the ${ref.resolver} resolver is not simulated (the cluster resolver is)` };
    const p = Object.fromEntries(((ref.params ?? []) as J[]).map((x) => [x.name, String(x.value)]));
    const name = p.name;
    const at = p.namespace ?? PLATFORM;
    if (!name) return { reason: 'resolver', error: 'error getting "ClusterResolver" "cluster/": invalid resource request: missing required cluster resolver params: name' };
    const o = getObj(ks, (p.kind ?? 'task').toLowerCase() === 'pipeline' ? 'Pipeline' : 'Task', at, name);
    if (!o) return { reason: 'missing', error: `error requesting remote resource: error getting "Cluster" "${ns}/cluster-${name}": ${plural} "${name}" not found` };
    return { name, spec: o.spec as J };
  }
  const o = getObj(ks, kind, ns, ref?.name ?? '');
  return o ? { name: o.metadata.name, spec: o.spec as J } : { reason: 'missing', error: `${plural} "${ref?.name ?? ''}" not found` };
}

/** Pipeline tasks with what they wait for: `runAfter` and results of other tasks. */
export function dependencies(t: J): { order: string[]; data: string[] } {
  return { order: (t.runAfter ?? []) as string[], data: [...new Set(resultRefs([t.params, t.when, t.workspaces, t.taskSpec?.steps]).map((r) => r.task))] };
}

export const stepName = (s: J, i: number) => (s.name as string | undefined) ?? `unnamed-${i}`;

export function durationMs(d: string | undefined, fallback: number): number {
  if (!d) return fallback;
  let ms = 0;
  for (const m of String(d).matchAll(/(\d+(?:\.\d+)?)(h|ms|m|s)/g)) ms += Number(m[1]) * (m[2] === 'h' ? 3_600_000 : m[2] === 'm' ? 60_000 : m[2] === 's' ? 1000 : 1);
  return ms || (d === '0' ? Infinity : fallback);
}

/** Go's duration with every unit: 1h0m0s. */
export const goLong = (ms: number) => {
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h ? `${h}h` : ''}${h || m ? `${m}m` : ''}${s % 60}s`;
};
