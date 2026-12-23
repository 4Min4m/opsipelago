/** Task, Pipeline, TaskRun and PipelineRun as the API server keeps them: validation and `oc get` columns. */
import { parseIso } from '../../kube/cluster';
import { registerKind } from '../../kube/extensions';
import type { J, KObj } from '../../kube/types';
import { humanDuration } from '../../kube/quantity';
import { kind } from '../kinds';
import { condition, dependencies, resultRefs, TEKTON } from './model';

const INFOS = [kind('Task', 'tasks', TEKTON, true), kind('Pipeline', 'pipelines', TEKTON, true), kind('TaskRun', 'taskruns', TEKTON, true, ['tr', 'trs']), kind('PipelineRun', 'pipelineruns', TEKTON, true, ['pr', 'prs'])];
export const TEKTON_CRDS = INFOS.map((i) => i.crd);

let now = 0;
export const setTektonClock = (t: number) => {
  now = t;
};

const NOT_HERE = (what: string) => `opsipelago: ${what} are not simulated`;
const NAME = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;

/** `embedded`: written inside a pipeline, whose parameters, results and workspaces it also sees. */
function taskSpecErrors(s: J | undefined, at: string, embedded = false): string[] {
  if (!s) return [`missing field(s): ${at}`];
  const errs: string[] = [];
  if (!Array.isArray(s.steps) || !s.steps.length) return [`missing field(s): ${at}.steps`];
  if (s.sidecars?.length) errs.push(NOT_HERE('sidecars of a task'));
  const params = new Set(((s.params ?? []) as J[]).map((p) => p.name));
  const spaces = new Set(((s.workspaces ?? []) as J[]).map((w) => w.name));
  const results = new Set(((s.results ?? []) as J[]).map((r) => r.name));
  for (const [i, st] of (s.steps as J[]).entries()) {
    const p = `${at}.steps[${i}]`;
    if (st.ref) errs.push(NOT_HERE('step actions (`ref` in a step)'));
    else if (!st.image && !s.stepTemplate?.image) errs.push(`missing field(s): ${p}.image`);
    if (st.script && st.command?.length) errs.push(`script cannot be used with command: ${p}.script`);
    if (st.name && !NAME.test(st.name)) errs.push(`invalid value "${st.name}": ${p}.name\nTask step name must be a valid DNS Label, For more info refer to https://kubernetes.io/docs/concepts/overview/working-with-objects/names/#names`);
    const text = JSON.stringify([st.script, st.args, st.command, st.env, st.image, st.workingDir]);
    if (!embedded) for (const m of text.matchAll(/\$\((params|workspaces|results)\.([\w-]+)[^)]*\)/g)) {
      const known = m[1] === 'params' ? params : m[1] === 'workspaces' ? spaces : results;
      if (!known.has(m[2])) errs.push(`non-existent variable in ${JSON.stringify(m[0])}: ${p}.${String(st.script ?? '').includes(m[0]) ? 'script' : 'args'}`);
    }
  }
  return errs;
}

function pipelineSpecErrors(s: J | undefined, at: string): string[] {
  if (!s) return [`missing field(s): ${at}`];
  if (!Array.isArray(s.tasks) || !s.tasks.length) return [`missing field(s): ${at}.tasks`];
  const errs: string[] = [];
  const tasks = s.tasks as J[];
  const names = new Set<string>();
  const params = new Set(((s.params ?? []) as J[]).map((p) => p.name));
  const spaces = new Set(((s.workspaces ?? []) as J[]).map((w) => w.name));
  const each = (t: J, p: string, last: boolean) => {
    if (!t.name) errs.push(`missing field(s): ${p}.name`);
    else if (!NAME.test(t.name)) errs.push(`invalid value "${t.name}": ${p}.name\nPipeline Task name must be a valid DNS Label.For more info refer to https://kubernetes.io/docs/concepts/overview/working-with-objects/names/#names`);
    if (names.has(t.name)) errs.push(`expected exactly one, got both: ${p}.name`);
    names.add(t.name);
    if (t.matrix) errs.push(NOT_HERE('matrix tasks'));
    if (((t.when ?? []) as J[]).some((w) => w.cel)) errs.push(NOT_HERE('CEL expressions in `when`'));
    if (!t.taskRef && !t.taskSpec) errs.push(`expected exactly one, got neither: ${p}.taskRef, ${p}.taskSpec`);
    if (t.taskRef && t.taskSpec) errs.push(`expected exactly one, got both: ${p}.taskRef, ${p}.taskSpec`);
    if (t.taskSpec) errs.push(...taskSpecErrors(t.taskSpec, `${p}.taskSpec`, true));
    if (last && t.runAfter?.length) errs.push(`invalid value: no runAfter allowed under spec.finally, final task ${t.name} has runAfter specified: ${p}`);
    for (const [i, w] of ((t.when ?? []) as J[]).entries()) if (!['in', 'notin'].includes(w.operator)) errs.push(`invalid value: operator "${w.operator ?? ''}" is not recognized. valid operators: in,notin: ${p}.when[${i}]`);
    for (const w of (t.workspaces ?? []) as J[]) if (!spaces.has(w.workspace ?? w.name)) errs.push(`invalid value: pipeline task "${t.name}" expects workspace with name "${w.workspace ?? w.name}" but none exists in pipeline spec: ${p}.workspaces[0]`);
    for (const m of JSON.stringify([t.params, t.when]).matchAll(/\$\(params\.([\w-]+)[^)]*\)/g)) if (!params.has(m[1])) errs.push(`non-existent variable in ${JSON.stringify(m[0])}: ${p}.params`);
  };
  tasks.forEach((t, i) => each(t, `${at}.tasks[${i}]`, false));
  ((s.finally ?? []) as J[]).forEach((t, i) => each(t, `${at}.finally[${i}]`, true));
  const main = new Map(tasks.map((t) => [t.name as string, t]));
  for (const t of tasks) {
    const d = dependencies(t);
    for (const n of [...d.order, ...d.data]) if (!main.has(n)) errs.push(`invalid value: couldn't add link between ${t.name} and ${n}: task ${t.name} depends on ${n} but ${n} wasn't present in Pipeline: ${at}.tasks`);
  }
  // A circle in runAfter never starts.
  const seen = new Map<string, number>();
  const visit = (n: string): boolean => {
    if (seen.get(n) === 1) return true;
    if (seen.get(n) === 2 || !main.has(n)) return false;
    seen.set(n, 1);
    const d = dependencies(main.get(n)!);
    const hit = [...d.order, ...d.data].some(visit);
    seen.set(n, 2);
    return hit;
  };
  if (tasks.some((t) => visit(t.name))) errs.push(`invalid value: cycle detected; task "${tasks.find((t) => dependencies(t).order.length)?.name}" depends on "${dependencies(tasks.find((t) => dependencies(t).order.length)!).order[0]}": ${at}.tasks`);
  for (const r of resultRefs(s.finally)) if (!main.has(r.task)) errs.push(`invalid value: invalid task result reference, final task has task result reference from a task ${r.task} which is not defined in the pipeline: ${at}.finally`);
  return errs;
}

function runErrors(o: J, what: 'pipeline' | 'task'): string[] {
  const s = (o.spec ??= {}) as J;
  const errs: string[] = [];
  const ref = s[`${what}Ref`];
  const own = s[`${what}Spec`];
  if (!ref && !own) errs.push(`expected exactly one, got neither: spec.${what}Ref, spec.${what}Spec`);
  if (ref && !ref.name && !ref.resolver) errs.push(`missing field(s): spec.${what}Ref.name`);
  if (own) errs.push(...(what === 'pipeline' ? pipelineSpecErrors(own, 'spec.pipelineSpec') : taskSpecErrors(own, 'spec.taskSpec')));
  if (what === 'pipeline' && s.serviceAccountName) errs.push('strict decoding error: unknown field "spec.serviceAccountName"');
  for (const [i, w] of ((s.workspaces ?? []) as J[]).entries()) {
    const kinds = ['persistentVolumeClaim', 'volumeClaimTemplate', 'emptyDir', 'configMap', 'secret', 'projected', 'csi'].filter((k) => w[k] !== undefined);
    if (kinds.length !== 1) errs.push(`expected exactly one, got ${kinds.length ? 'both' : 'neither'}: spec.workspaces[${i}].configmap, spec.workspaces[${i}].emptydir, spec.workspaces[${i}].persistentvolumeclaim, spec.workspaces[${i}].secret, spec.workspaces[${i}].volumeclaimtemplate`);
  }
  return errs;
}

const typed = (o: J) => {
  for (const p of (o.spec?.params ?? []) as J[]) if (p.type === undefined && !('value' in p)) p.type = Array.isArray(p.default) ? 'array' : 'string';
};
const age = (t: string | undefined) => (t ? humanDuration(now - parseIso(t)) : '');
const runRow = (o: KObj) => {
  const c = condition(o);
  return { obj: o, cells: [o.metadata.name, c?.status ?? '', c?.reason ?? '', age(o.status?.startTime), age(o.status?.completionTime)] };
};

const webhook = { name: 'validation.webhook.pipeline.tekton.dev', prefix: 'validation failed: ' };

let registered = false;
export function registerTektonKinds(): void {
  if (registered) return;
  registered = true;
  const info = (k: string) => INFOS.find((i) => i.kind === k)!;
  registerKind({ info: info('Task'), webhook, validate: (o) => (typed(o), taskSpecErrors(o.spec, 'spec')) });
  registerKind({ info: info('Pipeline'), webhook, validate: (o) => (typed(o), pipelineSpecErrors(o.spec, 'spec')) });
  for (const [k, what] of [['PipelineRun', 'pipeline'], ['TaskRun', 'task']] as const)
    registerKind({ info: info(k), webhook, validate: (o) => runErrors(o, what), columns: (objs) => ({ head: ['NAME', 'SUCCEEDED', 'REASON', 'STARTTIME', 'COMPLETIONTIME'], rows: objs.map(runRow) }) });
}
