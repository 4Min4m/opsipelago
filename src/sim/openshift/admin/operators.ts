/** Small helpers the platform's operators share: conditions, their own status, and lines in a platform pod's log. */
import { getObj, iso, listObjs } from '../../kube/cluster';
import type { J, KObj, KubeState } from '../../kube/types';

/** Set one condition on an object's status; the transition time moves only when the status does. */
export function setCondition(o: KObj, now: number, type: string, on: boolean, reason = '', message = ''): void {
  const status = on ? 'True' : 'False';
  const all: J[] = ((o.status ??= {}).conditions ??= []);
  const c = all.find((x) => x.type === type);
  if (!c) all.push({ type, status, reason, message, lastTransitionTime: iso(now) });
  else Object.assign(c, { reason, message, ...(c.status !== status ? { status, lastTransitionTime: iso(now) } : {}) });
}

export function dropCondition(o: KObj, type: string): void {
  if (o.status?.conditions) o.status.conditions = o.status.conditions.filter((c: J) => c.type !== type);
}

export const condition = (o: KObj | undefined, type: string): J | undefined => (o?.status?.conditions ?? []).find((c: J) => c.type === type);
export const isTrue = (o: KObj | undefined, type: string) => condition(o, type)?.status === 'True';

/** A cluster operator's own condition. */
export function operatorStatus(ks: KubeState, now: number, name: string, type: string, on: boolean, reason: string, message: string): void {
  const o = getObj(ks, 'ClusterOperator', undefined, name);
  if (o) setCondition(o, now, type, on, reason, message);
}

/** A line in the log of a platform pod that runs now (the first one of `app`, or the one on `node`). */
export function podLog(ks: KubeState, ns: string, app: string, now: number, text: string, node?: string): void {
  for (const p of listObjs(ks, 'Pod', ns)) {
    if (p.metadata.labels?.app !== app || (node && p.spec.nodeName !== node)) continue;
    const run = Object.values(ks.runtime[p.metadata.uid]?.containers ?? {})[0]?.runs.at(-1);
    if (!run || run.finishedAt) continue;
    run.logs.push({ time: now, text });
    return;
  }
}

/** klog's line header: `I1103 09:12:41.000000       1 drain_controller.go:153] …`. */
export function klog(now: number, level: 'I' | 'E' | 'W', where: string, text: string): string {
  const d = new Date(now).toISOString();
  return `${level}${d.slice(5, 7)}${d.slice(8, 10)} ${d.slice(11, 19)}.000000       1 ${where}] ${text}`;
}
