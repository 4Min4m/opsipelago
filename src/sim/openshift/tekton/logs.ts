/** The logs of runs, as `tkn` prints them and the console shows them. */
import { getObj, listObjs, parseIso } from '../../kube/cluster';
import type { J, KObj, KubeState } from '../../kube/types';
import { condition, ended, stepName, succeeded } from './model';
import { taskNameOf, taskRunsOf } from './engine';

export interface StepLog {
  task: string;
  step: string;
  lines: { time: number; text: string }[];
  /** The step has finished (or was skipped). */
  done: boolean;
}

export function stepLogs(ks: KubeState, tr: KObj, now: number): StepLog[] {
  const pod = tr.status?.podName ? getObj(ks, 'Pod', tr.metadata.namespace, tr.status.podName) : undefined;
  const steps = (tr.status?.taskSpec?.steps ?? []) as J[];
  if (!pod) return [];
  return steps.map((s, i) => {
    const name = stepName(s, i);
    const run = ks.runtime[pod.metadata.uid]?.containers[`step-${name}`]?.runs[0];
    const st = ((tr.status?.steps ?? []) as J[])[i];
    return { task: taskNameOf(tr), step: name, lines: (run?.logs ?? []).filter((l) => l.time <= now).map((l) => ({ time: l.time, text: l.text })), done: !!st?.terminated || ended(tr) };
  });
}

/** Runs in the order they started; ones of the same moment in the pipeline's order. */
export function orderedTaskRuns(ks: KubeState, pr: KObj): KObj[] {
  const spec = pr.status?.pipelineSpec as J | undefined;
  const order = [...((spec?.tasks ?? []) as J[]), ...((spec?.finally ?? []) as J[])].map((t) => t.name as string);
  const at = (t: KObj) => parseIso(t.status?.startTime ?? t.metadata.creationTimestamp);
  return taskRunsOf(ks, pr).sort((a, b) => at(a) - at(b) || order.indexOf(taskNameOf(a)) - order.indexOf(taskNameOf(b)));
}

/** "task X has failed: …", which `tkn` prints after a failed task's logs. */
export const failure = (tr: KObj): string | undefined => (ended(tr) && !succeeded(tr) ? `task ${taskNameOf(tr)} has failed: ${condition(tr)!.message}` : undefined);

export const runsOf = (ks: KubeState, ns: string, kind: 'PipelineRun' | 'TaskRun', of?: string): KObj[] =>
  listObjs(ks, kind, ns)
    .filter((r) => !of || r.metadata.labels?.[`tekton.dev/${kind === 'PipelineRun' ? 'pipeline' : 'task'}`] === of || (kind === 'PipelineRun' ? r.spec.pipelineRef?.name : r.spec.taskRef?.name) === of)
    .sort((a, b) => parseIso(b.metadata.creationTimestamp) - parseIso(a.metadata.creationTimestamp) || b.metadata.name.localeCompare(a.metadata.name));
