/** The Tekton controllers: a PipelineRun starts TaskRuns in the order of the graph, a TaskRun runs its steps in one pod. */
import { emit, getObj, iso, listObjs, newMeta, parseIso, putObj, removeObj, suffix, qualified, resourceFor } from '../../kube/cluster';
import { deletePod } from '../../kube/controllers';
import { collectWaits, registerContainerProgram, type StepWait } from '../../kube/extensions';
import { resolveImage } from '../../kube/images';
import { waitTest } from '../../kube/cli/wait';
import { rolloutState } from '../../kube/cli/workloads';
import type { J, KObj, KubeState } from '../../kube/types';
import { makeDir, Vfs } from '../../vfs/vfs';
import type { SimState } from '../../state';
import { digestOf } from '../build/streams';
import { finished } from '../build/controller';
import { Log, readFiles, runIn, writeFiles, type Place } from '../build/plan';
import { condition, dependencies, durationMs, ended, goLong, params, prefixed, resolveRef, resultRefs, setCondition, stepName, subst, succeeded, TEKTON, type Values } from './model';
import { NATIVE } from './platform';

const HOUR = 3_600_000;
export const taskRunsOf = (ks: KubeState, pr: KObj): KObj[] => listObjs(ks, 'TaskRun', pr.metadata.namespace).filter((t) => t.metadata.ownerReferences?.[0]?.uid === pr.metadata.uid);
export const taskNameOf = (tr: KObj) => tr.metadata.labels?.[`${TEKTON}/pipelineTask`] ?? tr.metadata.name;
const owner = (o: KObj) => [{ apiVersion: `${TEKTON}/v1`, kind: o.kind, name: o.metadata.name, uid: o.metadata.uid, controller: true, blockOwnerDeletion: true }] as never;
const event = (ks: KubeState, now: number, o: KObj, type: 'Normal' | 'Warning', reason: string, message: string) => emit(ks, now, o, type, reason, message, o.kind);

/** `PARENT-CHILD`, shortened with a hash when it is too long for a name. */
function childName(parent: string, child: string): string {
  const full = `${parent}-${child}`;
  if (full.length <= 63) return full;
  const hash = digestOf(full).slice(0, 32);
  return `${parent.slice(0, 63 - hash.length - 1).replace(/-$/, '')}${hash}`.slice(0, 63);
}

function end(ks: KubeState, now: number, o: KObj, ok: boolean, reason: string, message: string): void {
  setCondition(o, now, ok ? 'True' : 'False', reason, message);
  event(ks, now, o, ok ? 'Normal' : 'Warning', ok ? reason : reason === 'Cancelled' || /Cancelled/.test(reason) ? 'Cancelled' : 'Failed', message);
}

// ------------------------------------------------------------------ PipelineRun

/** The runs of the pipeline's tasks, and what can start now. */
export function pipelineSpecOf(ks: KubeState, pr: KObj): ReturnType<typeof resolveRef> {
  return pr.spec.pipelineSpec ? { name: pr.metadata.name, spec: pr.spec.pipelineSpec } : resolveRef(ks, pr.metadata.namespace!, 'Pipeline', pr.spec.pipelineRef);
}

function startPipeline(ks: KubeState, now: number, pr: KObj): void {
  const ns = pr.metadata.namespace!;
  const me = `${ns}/${pr.metadata.name}`;
  const found = pipelineSpecOf(ks, pr);
  if ('error' in found) return end(ks, now, pr, false, 'CouldntGetPipeline', `Error retrieving pipeline for pipelinerun ${me}: error when listing pipelines for pipelineRun ${pr.metadata.name}: ${found.error}`);
  const { name, spec } = found;
  pr.metadata.labels = { ...(pr.metadata.labels ?? {}), [`${TEKTON}/pipeline`]: name };
  const ps = params(spec.params, pr.spec.params);
  if (ps.missing.length) return end(ks, now, pr, false, 'ParameterMissing', `PipelineRun ${me} is missing some parameters required by Pipeline ${ns}/${name}: pipelineRun missing parameters: [${ps.missing.join(' ')}]`);
  const bound = new Set(((pr.spec.workspaces ?? []) as J[]).map((w) => w.name));
  const lacks = ((spec.workspaces ?? []) as J[]).find((w) => !w.optional && !bound.has(w.name));
  if (lacks) return end(ks, now, pr, false, 'InvalidWorkspaceBindings', `PipelineRun ${me} doesn't bind Pipeline ${ns}/${name}'s Workspaces correctly: pipeline requires workspace with name "${lacks.name}" be provided by pipelinerun`);
  for (const t of [...(spec.tasks ?? []), ...(spec.finally ?? [])] as J[]) {
    if (t.taskSpec) continue;
    const r = resolveRef(ks, ns, 'Task', subst(t.taskRef, prefixed('params', ps.values)));
    if ('error' in r) return end(ks, now, pr, false, 'CouldntGetTask', `Pipeline ${ns}/${name} can't be Run; it contains Tasks that don't exist: Couldn't retrieve Task "${t.taskRef?.name ?? ''}": ${r.error}`);
  }
  for (const w of (pr.spec.workspaces ?? []) as J[]) {
    if (!w.volumeClaimTemplate) continue;
    const claim = claimName(pr, w);
    if (!getObj(ks, 'PersistentVolumeClaim', ns, claim))
      putObj(ks, { apiVersion: 'v1', kind: 'PersistentVolumeClaim', metadata: newMeta(ks, now, claim, ns, { ownerReferences: owner(pr) }), spec: { accessModes: ['ReadWriteOnce'], volumeMode: 'Filesystem', resources: { requests: { storage: '1Gi' } }, storageClassName: defaultClass(ks), ...w.volumeClaimTemplate.spec }, status: { phase: 'Pending' } });
  }
  pr.status = { ...(pr.status ?? {}), pipelineSpec: structuredClone(spec), childReferences: [] };
}

const defaultClass = (ks: KubeState) => listObjs(ks, 'StorageClass').find((c) => c.metadata.annotations?.['storageclass.kubernetes.io/is-default-class'] === 'true')?.metadata.name;
const claimName = (o: KObj, w: J) => `pvc-${digestOf(`${o.metadata.uid}/${w.name}`).slice(0, 10)}`;

/** $(params…), $(context…), $(workspaces…) of a run, and the results of its finished tasks. */
function pipelineVars(ks: KubeState, pr: KObj): Values {
  const spec = pr.status!.pipelineSpec as J;
  const v: Values = { ...prefixed('params', params(spec.params, pr.spec.params).values), 'context.pipelineRun.name': pr.metadata.name, 'context.pipelineRun.namespace': pr.metadata.namespace!, 'context.pipelineRun.uid': pr.metadata.uid, 'context.pipeline.name': pr.metadata.labels?.[`${TEKTON}/pipeline`] ?? '' };
  for (const w of (spec.workspaces ?? []) as J[]) v[`workspaces.${w.name}.bound`] = String(((pr.spec.workspaces ?? []) as J[]).some((x) => x.name === w.name));
  for (const tr of taskRunsOf(ks, pr)) if (succeeded(tr)) for (const r of (tr.status?.results ?? []) as J[]) v[`tasks.${taskNameOf(tr)}.results.${r.name}`] = r.value;
  return v;
}

const whenHolds = (w: J) => (w.operator === 'notin') !== ((w.values ?? []) as string[]).includes(w.input ?? '');

function startTask(ks: KubeState, now: number, pr: KObj, t: J, vars: Values): void {
  const ns = pr.metadata.namespace!;
  // A task written inside the pipeline sees the pipeline's parameters too, unless it declares its own of that name.
  const own = new Set(((t.taskSpec?.params ?? []) as J[]).map((p) => p.name as string));
  const inner = Object.fromEntries(Object.entries(vars).filter(([k]) => !own.has(k.replace(/^params\./, ''))));
  const x = { ...subst({ ...t, taskSpec: undefined }, vars), ...(t.taskSpec ? { taskSpec: subst(t.taskSpec, inner) } : {}) } as J;
  // ...and its workspaces.
  if (t.taskSpec)
    for (const m of new Set([...JSON.stringify(t.taskSpec).matchAll(/\$\(workspaces\.([\w-]+)\.path\)/g)].map((y) => y[1])))
      if (!((t.taskSpec.workspaces ?? []) as J[]).some((w) => w.name === m) && !((t.workspaces ?? []) as J[]).some((w) => w.name === m)) {
        x.taskSpec.workspaces = [...(x.taskSpec.workspaces ?? []), { name: m }];
        x.workspaces = [...(x.workspaces ?? []), { name: m, workspace: m }];
      }
  const name = childName(pr.metadata.name, t.name);
  const workspaces = ((x.workspaces ?? []) as J[]).flatMap((w) => {
    const from = ((pr.spec.workspaces ?? []) as J[]).find((b) => b.name === (w.workspace ?? w.name));
    if (!from) return [];
    const { volumeClaimTemplate, ...rest } = from;
    const sub = [rest.subPath, w.subPath].filter(Boolean).join('/');
    return [{ ...rest, name: w.name, ...(sub ? { subPath: sub } : {}), ...(volumeClaimTemplate ? { persistentVolumeClaim: { claimName: claimName(pr, from) } } : {}) }];
  });
  const ref = x.taskRef as J | undefined;
  const task = ref?.resolver ? ((ref.params ?? []) as J[]).find((p) => p.name === 'name')?.value : ref?.name;
  putObj(ks, {
    apiVersion: `${TEKTON}/v1`,
    kind: 'TaskRun',
    metadata: newMeta(ks, now, name, ns, {
      labels: { ...(pr.metadata.labels ?? {}), 'app.kubernetes.io/managed-by': 'tekton-pipelines', [`${TEKTON}/memberOf`]: ((pr.status!.pipelineSpec as J).finally ?? []).some((f: J) => f.name === t.name) ? 'finally' : 'tasks', [`${TEKTON}/pipelineRun`]: pr.metadata.name, [`${TEKTON}/pipelineTask`]: t.name, ...(task ? { [`${TEKTON}/task`]: task } : {}) },
      ownerReferences: owner(pr),
    }),
    spec: { ...(x.params?.length ? { params: x.params } : {}), serviceAccountName: pr.spec.taskRunTemplate?.serviceAccountName ?? 'pipeline', ...(x.taskSpec ? { taskSpec: x.taskSpec } : { taskRef: ref }), timeout: x.timeout ?? '1h0m0s', ...(x.retries ? { retries: x.retries } : {}), ...(workspaces.length ? { workspaces } : {}) },
    status: {},
  });
  (pr.status!.childReferences as J[]).push({ apiVersion: `${TEKTON}/v1`, kind: 'TaskRun', name, pipelineTaskName: t.name });
}

function pipelineRun(ks: KubeState, now: number, pr: KObj): void {
  if (ended(pr)) return;
  if (!pr.status?.startTime) {
    if (pr.spec.status === 'PipelineRunPending') return setCondition(pr, now, 'Unknown', 'PipelineRunPending', `PipelineRun "${pr.metadata.name}" is pending`);
    pr.spec = { taskRunTemplate: { serviceAccountName: 'pipeline' }, timeouts: { pipeline: '1h0m0s' }, ...pr.spec };
    pr.status = { startTime: iso(now) };
    setCondition(pr, now, 'Unknown', 'Started', '');
    event(ks, now, pr, 'Normal', 'Started', '');
    startPipeline(ks, now, pr);
    if (ended(pr)) return;
  }
  const spec = pr.status.pipelineSpec as J;
  const tasks = (spec.tasks ?? []) as J[];
  const last = (spec.finally ?? []) as J[];
  const runs = new Map(taskRunsOf(ks, pr).map((t) => [taskNameOf(t), t]));
  const all = [...runs.values()];
  if (['Cancelled', 'CancelledRunFinally', 'StoppedRunFinally'].includes(pr.spec.status)) {
    for (const t of all) if (!ended(t)) stopTask(ks, now, t, 'TaskRunCancelled', `TaskRun "${t.metadata.name}" was cancelled. TaskRun cancelled as the PipelineRun it belongs to has been cancelled.`);
    return end(ks, now, pr, false, 'Cancelled', `PipelineRun "${pr.metadata.name}" was cancelled`);
  }
  const limit = durationMs(pr.spec.timeouts?.pipeline, HOUR);
  if (now - parseIso(pr.status.startTime) >= limit) {
    for (const t of all) if (!ended(t)) stopTask(ks, now, t, 'TaskRunCancelled', `TaskRun "${t.metadata.name}" was cancelled. TaskRun cancelled as the PipelineRun it belongs to has timed out.`);
    return end(ks, now, pr, false, 'PipelineRunTimeout', `PipelineRun "${pr.metadata.name}" failed to finish within "${goLong(limit)}"`);
  }
  const skipped = (pr.status.skippedTasks ?? []) as J[];
  const isSkipped = (n: string) => skipped.find((s) => s.name === n);
  const skip = (t: J, reason: string, whenExpressions?: J[]) => {
    skipped.push({ name: t.name, reason, ...(whenExpressions ? { whenExpressions } : {}) });
    pr.status!.skippedTasks = skipped;
  };
  const failed = (n: string) => {
    const r = runs.get(n);
    return !!r && ended(r) && !succeeded(r) && tasks.find((t) => t.name === n)?.onError !== 'continue';
  };
  const stopping = tasks.some((t) => failed(t.name));
  const settled = (n: string) => !!isSkipped(n) || (runs.has(n) && ended(runs.get(n)!));
  const vars = pipelineVars(ks, pr);
  let started = false;
  const launch = (t: J, v: Values): void => {
    const miss = resultRefs([t.params, t.when, t.taskSpec?.steps]).find((r) => v[`tasks.${r.task}.results.${r.result}`] === undefined);
    if (miss) return skip(t, 'Results were missing');
    const when = subst((t.when ?? []) as J[], v);
    if (when.some((w) => !whenHolds(w))) return skip(t, 'When Expressions evaluated to false', when);
    startTask(ks, now, pr, t, v);
    started = true;
  };
  // Again after each round: a skipped task can free the next one in the same moment.
  if (!stopping)
    for (let again = true; again; ) {
      again = false;
      for (const t of tasks) {
        if (runs.has(t.name) || isSkipped(t.name) || (pr.status.childReferences as J[]).some((c) => c.pipelineTaskName === t.name)) continue;
        const need = dependencies(t);
        if (![...need.order, ...need.data].every(settled)) continue;
        const parent = need.order.map(isSkipped).find((s) => s && s.reason !== 'When Expressions evaluated to false');
        if (parent) skip(t, 'Parent Tasks were skipped');
        else launch(t, vars);
        again = true;
      }
    }
  const busy = started || all.some((t) => !ended(t));
  const mainDone = !busy && (stopping || tasks.every((t) => settled(t.name)));
  if (mainDone && stopping) for (const t of tasks) if (!runs.has(t.name) && !isSkipped(t.name)) skip(t, 'PipelineRun was stopping');
  if (mainDone && last.length && !pr.status.finallyStartTime) {
    pr.status.finallyStartTime = iso(now);
    const v: Values = { ...vars };
    for (const t of tasks) v[`tasks.${t.name}.status`] = !runs.has(t.name) ? 'None' : succeeded(runs.get(t.name)!) ? 'Succeeded' : 'Failed';
    v['tasks.status'] = stopping ? 'Failed' : skipped.length ? 'Completed' : 'Succeeded';
    for (const t of last) launch(t, v);
  }
  const done = [...taskRunsOf(ks, pr)].filter(ended);
  const bad = done.filter((t) => !succeeded(t));
  const cancelled = bad.filter((t) => condition(t)?.reason === 'TaskRunCancelled').length;
  const total = tasks.length + (pr.status.finallyStartTime ? last.length : 0);
  if (mainDone && !started && taskRunsOf(ks, pr).every(ended)) {
    const failedAny = bad.some((t) => [...tasks, ...last].find((x) => x.name === taskNameOf(t))?.onError !== 'continue');
    const v = pipelineVars(ks, pr);
    const results = ((spec.results ?? []) as J[]).map((r) => ({ name: r.name, value: subst(r.value, v) })).filter((r) => !/\$\(tasks\./.test(String(r.value)));
    if (results.length) pr.status.results = results;
    end(ks, now, pr, !failedAny, failedAny ? 'Failed' : skipped.length ? 'Completed' : 'Succeeded', `Tasks Completed: ${done.length} (Failed: ${bad.length - cancelled}, Cancelled ${cancelled}), Skipped: ${skipped.length}`);
    return;
  }
  setCondition(pr, now, 'Unknown', stopping ? 'PipelineRunStopping' : 'Running', `Tasks Completed: ${done.length} (Failed: ${bad.length - cancelled}, Cancelled ${cancelled}), Incomplete: ${Math.max(0, total - done.length - skipped.length)}, Skipped: ${skipped.length}`);
}

// ------------------------------------------------------------------ TaskRun

export function stopTask(ks: KubeState, now: number, tr: KObj, reason: string, message: string): void {
  const pod = tr.status?.podName ? getObj(ks, 'Pod', tr.metadata.namespace, tr.status.podName) : undefined;
  if (pod) deletePod(ks, now, pod);
  delete ks.openshift!.steps?.[tr.metadata.uid];
  tr.status ??= {};
  end(ks, now, tr, false, reason, message);
}

const workspacePath = (w: J) => (w.mountPath as string | undefined) ?? `/workspace/${w.name}`;

function taskVars(tr: KObj, spec: J): Values {
  const v: Values = { ...prefixed('params', params(spec.params, tr.spec.params).values), ...prefixed('inputs.params', params(spec.params, tr.spec.params).values), 'context.taskRun.name': tr.metadata.name, 'context.taskRun.namespace': tr.metadata.namespace!, 'context.taskRun.uid': tr.metadata.uid, 'context.task.name': tr.metadata.labels?.[`${TEKTON}/task`] ?? '' };
  for (const w of (spec.workspaces ?? []) as J[]) {
    const b = ((tr.spec.workspaces ?? []) as J[]).find((x) => x.name === w.name);
    v[`workspaces.${w.name}.path`] = b ? workspacePath(w) : '';
    v[`workspaces.${w.name}.bound`] = String(!!b);
    v[`workspaces.${w.name}.claim`] = b?.persistentVolumeClaim?.claimName ?? '';
  }
  for (const r of (spec.results ?? []) as J[]) v[`results.${r.name}.path`] = `/tekton/results/${r.name}`;
  return v;
}

function startTaskRun(ks: KubeState, now: number, tr: KObj): void {
  const ns = tr.metadata.namespace!;
  const found = tr.spec.taskSpec ? { name: '', spec: tr.spec.taskSpec as J } : resolveRef(ks, ns, 'Task', tr.spec.taskRef);
  if ('error' in found) return end(ks, now, tr, false, 'TaskRunResolutionFailed', `failed to get task spec from the taskref: ${found.error}`);
  const { spec } = found;
  if (found.name) tr.metadata.labels = { ...(tr.metadata.labels ?? {}), 'app.kubernetes.io/managed-by': 'tekton-pipelines', [`${TEKTON}/task`]: found.name };
  const ps = params(spec.params, tr.spec.params);
  if (ps.missing.length) return end(ks, now, tr, false, 'TaskRunValidationFailed', `invalid input params for task ${found.name}: missing values for these params which have no default values: [${ps.missing.join(' ')}]`);
  const lacks = ((spec.workspaces ?? []) as J[]).filter((w) => !w.optional && !((tr.spec.workspaces ?? []) as J[]).some((x) => x.name === w.name)).map((w) => w.name);
  if (lacks.length) return end(ks, now, tr, false, 'TaskRunValidationFailed', `declared workspace "${lacks[0]}" is required but has not been bound`);
  tr.status!.taskSpec = structuredClone(spec);
  makePod(ks, now, tr);
}

function makePod(ks: KubeState, now: number, tr: KObj): void {
  const ns = tr.metadata.namespace!;
  const spec = tr.status!.taskSpec as J;
  const vars = taskVars(tr, spec);
  const tries = ((tr.status!.retriesStatus ?? []) as J[]).length;
  const name = childName(tr.metadata.name, tries ? `pod-retry${tries}` : 'pod');
  const volumes: J[] = [{ name: 'tekton-internal-results', emptyDir: {} }];
  const mounts: J[] = [];
  for (const w of (spec.workspaces ?? []) as J[]) {
    const b = ((tr.spec.workspaces ?? []) as J[]).find((x) => x.name === w.name);
    if (!b) continue;
    const vol = `ws-${suffix(`${tr.metadata.uid}/${b.persistentVolumeClaim?.claimName ?? w.name}`, 5)}`;
    const { name: _n, subPath, ...src } = b;
    void _n;
    if (!volumes.some((v) => v.name === vol)) volumes.push({ name: vol, ...src });
    mounts.push({ name: vol, mountPath: workspacePath(w), ...(subPath ? { subPath } : {}) });
  }
  for (const v of subst((spec.volumes ?? []) as J[], vars)) volumes.push(v);
  const steps = (spec.steps ?? []) as J[];
  const env = (spec.stepTemplate?.env ?? []) as J[];
  putObj(ks, {
    apiVersion: 'v1',
    kind: 'Pod',
    metadata: newMeta(ks, now, name, ns, { labels: { ...(tr.metadata.labels ?? {}), 'app.kubernetes.io/managed-by': 'tekton-pipelines', [`${TEKTON}/taskRun`]: tr.metadata.name }, annotations: { 'openshift.io/scc': 'pipelines-scc', [`${TEKTON}/ready`]: 'READY' }, ownerReferences: owner(tr) }),
    spec: {
      serviceAccountName: tr.spec.serviceAccountName ?? 'pipeline',
      serviceAccount: tr.spec.serviceAccountName ?? 'pipeline',
      restartPolicy: 'Never',
      schedulerName: 'default-scheduler',
      dnsPolicy: 'ClusterFirst',
      terminationGracePeriodSeconds: 30,
      securityContext: {},
      volumes,
      containers: steps.map((s, i) => ({ name: `step-${stepName(s, i)}`, image: subst(s.image ?? spec.stepTemplate?.image, vars), imagePullPolicy: 'IfNotPresent', command: ['/tekton/bin/entrypoint'], env: subst([...env, ...((s.env ?? []) as J[])], vars), ...(s.envFrom ? { envFrom: s.envFrom } : {}), resources: {}, volumeMounts: [...mounts, ...subst((s.volumeMounts ?? []) as J[], vars)] })),
    },
    status: { phase: 'Pending', qosClass: 'BestEffort' },
  });
  tr.status!.podName = name;
  setCondition(tr, now, 'Unknown', 'Pending', 'Pending');
}

/** Is what a step waits for so? The lines the waiting command prints then, and its exit code. */
function waited(ks: KubeState, w: StepWait, now: number): { code: number; lines: string[] } | undefined {
  if (w.kind === 'rollout') {
    const d = getObj(ks, 'Deployment', w.namespace, w.name);
    if (!d) return { code: 1, lines: ['error: watch closed before UntilWithSync timeout'] };
    const r = rolloutState(d);
    if (r.failed) return { code: 1, lines: [r.msg] };
    return r.done ? { code: 0, lines: [`deployment "${w.name}" successfully rolled out`] } : undefined;
  }
  if (w.kind === 'wait') {
    const o = getObj(ks, w.resource!, w.namespace, w.name);
    if (waitTest(w.for!)(o)) return { code: 0, lines: [`${qualified(w.resource!, w.name)} condition met`] };
    return now < w.until! ? undefined : { code: 1, lines: [`error: timed out waiting for the condition on ${resourceFor(w.resource!)?.plural}/${w.name}`] };
  }
  const b = getObj(ks, 'Build', w.namespace, w.name);
  if (!b) return { code: 1, lines: [`Error from server (NotFound): builds.build.openshift.io "${w.name}" not found`] };
  if (!finished(b)) return undefined;
  const pod = getObj(ks, 'Pod', w.namespace, `${w.name}-build`);
  const run = pod && Object.values(ks.runtime[pod.metadata.uid]?.containers ?? {})[0]?.runs[0];
  const lines = w.kind === 'build-logs' ? (run?.logs ?? []).map((l) => l.text) : [];
  return b.status!.phase === 'Complete' ? { code: 0, lines } : { code: 1, lines: [...lines, `error: the build ${w.namespace}/${w.name} status is "${b.status!.phase}"`] };
}

const quote = (a: string) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`);

/** Run one step in the pod's file tree. */
function runStep(host: SimState, ks: KubeState, now: number, tr: KObj, pod: KObj, s: J, i: number): { log: Log; code: number; waits: StepWait[] } {
  const spec = tr.status!.taskSpec as J;
  const vars = taskVars(tr, spec);
  const c = pod.spec.containers[i] as J;
  const rt = ks.runtime[pod.metadata.uid];
  const fs = (rt.fs ??= makeDir('root', 'root', now));
  const place: Place = { host, ks, pod, container: c.name, now };
  const log = new Log();
  const x = subst(s, vars);
  writeFiles(fs, '/tekton', { 'results/.keep': '', 'home/.keep': '' }, now);
  const native = Object.entries(NATIVE).find(([k]) => String(s.script ?? '').includes(k))?.[1];
  let code = 0;
  let waits: StepWait[] = [];
  const paths = Object.fromEntries(((spec.workspaces ?? []) as J[]).map((w) => [w.name, String(vars[`workspaces.${w.name}.path`])]));
  if (native) {
    const values = params(spec.params, tr.spec.params).values;
    const r = native({ place, fs, params: values, workspaces: paths, log, ns: tr.metadata.namespace!, sa: pod.spec.serviceAccountName });
    code = r.code;
    writeFiles(fs, '/tekton/results', r.results ?? {}, now);
  } else {
    const image = resolveImage(ks, c.image);
    const isOc = String(s.script ?? '').includes('/scripts/oc-client.sh');
    // A script is a file the step runs; without its own first line it gets sh with `set -e`.
    const file = `/tekton/scripts/script-${i}-${suffix(`${pod.metadata.uid}/${i}`, 5)}`;
    if (x.script && !isOc) {
      writeFiles(fs, '/tekton/scripts', { [file.split('/').pop()!]: /^#!/.test(x.script) ? x.script : `#!/bin/sh\nset -e\n${x.script}` }, now);
      new Vfs(fs, { name: 'root', groups: ['root'] }).chmod(file, 0o755);
    }
    const own = x.script ? file : [...(x.command ?? []), ...(x.args ?? [])].map(quote).join(' ');
    const script = isOc ? file : own;
    if (isOc) {
      writeFiles(fs, '/tekton/scripts', { [file.split('/').pop()!]: `#!/bin/bash\nset -eu -o pipefail\n${paths.manifest_dir ? `cd ${paths.manifest_dir}\n` : ''}${String(vars['params.SCRIPT'])}\n` }, now);
      new Vfs(fs, { name: 'root', groups: ['root'] }).chmod(file, 0o755);
    }
    if (image.ok && script.trim()) {
      const cli = /(^|\/)(cli|ose-cli|origin-cli|openshift-cli)(-rhel\d+)?([:@]|$)/.test(c.image);
      const env = rt.containers[c.name]?.env ?? {};
      const before = ks.namespace;
      let r: ReturnType<typeof runIn> | undefined;
      waits = collectWaits(() => {
        r = runIn(place, fs, image.image, script, { env: { ...env, HOME: '/tekton/home' }, cwd: x.workingDir ?? image.image.spec.env?.HOME ?? '/', adds: cli ? ['kubectl', 'oc'] : [], lacks: cli ? ['tkn'] : ['oc', 'tkn'] });
      });
      ks.namespace = before;
      log.pause(r!.seconds);
      log.out(r!.text);
      code = r!.code;
      const args = x.script && x.args?.length;
      if (args) log.say('opsipelago: args given to a script step are not simulated; use params in the script');
    }
  }
  log.pause(1);
  return { log, code, waits };
}

function finishTask(ks: KubeState, now: number, tr: KObj, pod: KObj): void {
  const spec = tr.status!.taskSpec as J;
  const rt = ks.runtime[pod.metadata.uid];
  const files = rt?.fs ? readFiles(rt.fs, '/tekton/results', now) : {};
  const results = ((spec.results ?? []) as J[]).filter((r) => files[r.name] !== undefined).map((r) => ({ name: r.name, type: 'string', value: files[r.name] }));
  if (results.length) tr.status!.results = results;
  const bad = ((tr.status!.steps ?? []) as J[]).find((s) => s.terminated?.exitCode && s.terminated.reason === 'Error');
  if (!bad) return end(ks, now, tr, true, 'Succeeded', 'All Steps have completed executing');
  const tries = (tr.status!.retriesStatus ?? []) as J[];
  if (tries.length < (tr.spec.retries ?? 0)) {
    const { retriesStatus: _r, taskSpec, ...old } = tr.status as J;
    void _r;
    const at = iso(now);
    tr.status = { startTime: at, taskSpec, retriesStatus: [...tries, { ...old, completionTime: at, conditions: [{ type: 'Succeeded', status: 'False', reason: 'Failed', message: `"step-${bad.name}" exited with code ${bad.terminated.exitCode}`, lastTransitionTime: at }] }] };
    makePod(ks, now, tr);
    return;
  }
  end(ks, now, tr, false, 'Failed', `"step-${bad.name}" exited with code ${bad.terminated.exitCode}`);
}

function taskRun(host: SimState, ks: KubeState, now: number, tr: KObj): void {
  if (ended(tr)) return;
  if (!tr.status?.startTime) {
    tr.spec = { serviceAccountName: 'pipeline', timeout: '1h0m0s', ...tr.spec };
    tr.status = { startTime: iso(now) };
    setCondition(tr, now, 'Unknown', 'Started', '');
    event(ks, now, tr, 'Normal', 'Started', '');
    startTaskRun(ks, now, tr);
    return;
  }
  if (tr.spec.status === 'TaskRunCancelled') return stopTask(ks, now, tr, 'TaskRunCancelled', `TaskRun "${tr.metadata.name}" was cancelled. `);
  const limit = durationMs(tr.spec.timeout, HOUR);
  if (now - parseIso(tr.status.startTime) >= limit) return stopTask(ks, now, tr, 'TaskRunTimeout', `TaskRun "${tr.metadata.name}" failed to finish within "${goLong(limit)}"`);
  const pod = getObj(ks, 'Pod', tr.metadata.namespace, tr.status.podName);
  if (!pod || pod.metadata.deletionTimestamp) return end(ks, now, tr, false, 'TaskRunPodDeleted', `pods "${tr.status.podName}" not found`);
  const rt = ks.runtime[pod.metadata.uid];
  const spec = tr.status.taskSpec as J;
  const steps = (spec.steps ?? []) as J[];
  const names = pod.spec.containers.map((c: J) => c.name as string) as string[];
  const cs = names.map((n) => rt?.containers[n]);
  const stuck = names.findIndex((_, i) => ['ImagePullBackOff', 'ErrImagePull', 'InvalidImageName'].includes(cs[i]?.reason ?? ''));
  if (stuck >= 0) return stopTask(ks, now, tr, 'TaskRunImagePullFailed', `the step "${stepName(steps[stuck], stuck)}" in TaskRun "${tr.metadata.name}" failed to pull the image "${pod.spec.containers[stuck].image}". The pod errored with the message: "Back-off pulling image \\"${pod.spec.containers[stuck].image}\\"."`);
  if (cs.some((c) => c?.reason === 'CreateContainerConfigError')) return stopTask(ks, now, tr, 'CreateContainerConfigError', `Failed to create pod due to config error`);
  if (!cs.length || cs.some((c) => !c?.runs.length)) return;
  setCondition(tr, now, 'Unknown', 'Running', 'Not all Steps in the Task have finished executing');
  const store = (ks.openshift!.steps ??= {});
  const at = (store[tr.metadata.uid] ??= { i: 0, waits: [] });
  if (at.pod !== pod.metadata.name) Object.assign(at, { i: 0, waits: [], pod: pod.metadata.name, until: undefined });
  const done = (tr.status.steps ??= []) as J[];
  const run = cs[at.i]!.runs[0] as J;
  if (at.until === undefined) {
    const r = runStep(host, ks, now, tr, pod, steps[at.i], at.i);
    run.logs = r.log.lines.map((l) => ({ time: now + l.at, text: l.text }));
    Object.assign(at, { until: now + Math.max(1000, r.log.t), code: r.code, waits: r.waits, from: now });
    done[at.i] = { name: stepName(steps[at.i], at.i), container: names[at.i], running: { startedAt: iso(now) } };
    return;
  }
  if (now < at.until) return;
  while (at.waits.length) {
    const w = waited(ks, at.waits[0], now);
    if (!w) return;
    at.waits.shift();
    for (const l of w.lines) run.logs.push({ time: now, text: l });
    if (w.code) {
      at.code = w.code;
      at.waits = [];
    }
  }
  const code = at.code ?? 0;
  const pass = code && steps[at.i].onError === 'continue';
  Object.assign(run, { _exitAt: now, _exitCode: code });
  done[at.i] = { name: stepName(steps[at.i], at.i), container: names[at.i], terminated: { exitCode: code, reason: code ? (pass ? 'Continued' : 'Error') : 'Completed', startedAt: iso(at.from!), finishedAt: iso(now) } };
  if ((code && !pass) || at.i === steps.length - 1) {
    // The steps after a failed one are skipped: their containers end with it.
    for (let i = at.i + 1; i < steps.length; i++) {
      Object.assign(cs[i]!.runs[0], { _exitAt: now, _exitCode: 1 });
      done[i] = { name: stepName(steps[i], i), container: names[i], terminated: { exitCode: 1, reason: 'Skipped', startedAt: iso(now), finishedAt: iso(now) } };
    }
    delete store[tr.metadata.uid];
    finishTask(ks, now, tr, pod);
    return;
  }
  Object.assign(at, { i: at.i + 1, until: undefined, waits: [] });
}

export function tektonController(host: SimState, ks: KubeState, now: number): void {
  // Orphans of deleted runs go with them.
  for (const t of listObjs(ks, 'TaskRun')) {
    const o = t.metadata.ownerReferences?.[0];
    if (o && getObj(ks, 'PipelineRun', t.metadata.namespace, o.name)?.metadata.uid !== o.uid) {
      removeObj(ks, t);
      delete ks.openshift!.steps?.[t.metadata.uid];
    }
  }
  for (const p of listObjs(ks, 'Pod')) {
    const o = p.metadata.ownerReferences?.[0];
    if (o?.kind === 'TaskRun' && !p.metadata.deletionTimestamp && getObj(ks, 'TaskRun', p.metadata.namespace, o.name)?.metadata.uid !== o.uid) deletePod(ks, now, p);
  }
  for (const c of listObjs(ks, 'PersistentVolumeClaim')) {
    const o = c.metadata.ownerReferences?.[0];
    if (o?.kind === 'PipelineRun' && getObj(ks, 'PipelineRun', c.metadata.namespace, o.name)?.metadata.uid !== o.uid) removeObj(ks, c);
  }
  for (const pr of listObjs(ks, 'PipelineRun')) pipelineRun(ks, now, pr);
  for (const tr of listObjs(ks, 'TaskRun')) taskRun(host, ks, now, tr);
}

let wired = false;
export function wireTekton(): void {
  if (wired) return;
  wired = true;
  // Step containers run on until the controller has played their step.
  registerContainerProgram((_h, _ks, pod, c) => (pod.metadata.ownerReferences?.[0]?.kind === 'TaskRun' && String(c.name).startsWith('step-') ? { logs: [] } : undefined));
}
