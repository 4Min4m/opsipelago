/** The build controllers: a BuildConfig makes numbered Builds, a Build runs in a pod and pushes its image to a tag. */
import { emit, getObj, iso, listObjs, newMeta, parseIso, putObj, removeObj } from '../../kube/cluster';
import { deletePod } from '../../kube/controllers';
import { registerContainerProgram } from '../../kube/extensions';
import { allowed } from '../../kube/rbac';
import type { J, KObj, KubeState } from '../../kube/types';
import type { SimState } from '../../state';
import { release } from '../images';
import { planBuild, setPushCheck, type CommitInfo } from './plan';
import type { Files } from './source';
import { digestOf, latestImage, moveTag, REGISTRY, repoOf, splitTag, storeImage } from './streams';

export const BUILD_CONFIG = 'openshift.io/build-config.name';
const BUILD_NUMBER = 'openshift.io/build.number';
export const POD_NAME = 'openshift.io/build.pod-name';
const BUILD_NAME = 'openshift.io/build.name';

export const strategyOf = (s: J | undefined): 'Source' | 'Docker' | 'Custom' | 'JenkinsPipeline' => (s?.sourceStrategy ? 'Source' : s?.customStrategy ? 'Custom' : s?.jenkinsPipelineStrategy ? 'JenkinsPipeline' : 'Docker');
export const fromOf = (s: J | undefined): J | undefined => s?.sourceStrategy?.from ?? s?.dockerStrategy?.from;

export const buildsOf = (ks: KubeState, bc: KObj): KObj[] =>
  listObjs(ks, 'Build', bc.metadata.namespace)
    .filter((b) => b.metadata.labels?.[BUILD_CONFIG] === bc.metadata.name)
    .sort((a, b) => numberOf(b) - numberOf(a));
export const numberOf = (b: KObj) => Number(b.metadata.annotations?.[BUILD_NUMBER] ?? 0);
export const podOf = (ks: KubeState, b: KObj) => getObj(ks, 'Pod', b.metadata.namespace, `${b.metadata.name}-build`);
export const finished = (b: KObj) => ['Complete', 'Failed', 'Error', 'Cancelled'].includes(b.status?.phase);

export interface StartOptions {
  causes: J[];
  env?: { name: string; value: string }[];
  args?: { name: string; value: string }[];
  commit?: string;
  upload?: Files;
  asFile?: string;
}

/** A new Build from a BuildConfig (or from an earlier build of it). */
export function instantiate(ks: KubeState, now: number, bc: KObj, o: StartOptions, clone?: KObj): KObj {
  const ns = bc.metadata.namespace!;
  bc.status = { ...(bc.status ?? {}), lastVersion: (bc.status?.lastVersion ?? 0) + 1 };
  const n = bc.status.lastVersion as number;
  const name = `${bc.metadata.name}-${n}`;
  const src = structuredClone((clone ?? bc).spec) as J;
  for (const k of ['triggers', 'runPolicy', 'successfulBuildsHistoryLimit', 'failedBuildsHistoryLimit', 'triggeredBy']) delete src[k];
  const strategy = (src.strategy?.sourceStrategy ?? src.strategy?.dockerStrategy) as J | undefined;
  if (strategy && o.env?.length) strategy.env = [...(strategy.env ?? []).filter((e: J) => !o.env!.some((x) => x.name === e.name)), ...o.env];
  if (src.strategy?.dockerStrategy && o.args?.length) src.strategy.dockerStrategy.buildArgs = [...(src.strategy.dockerStrategy.buildArgs ?? []).filter((e: J) => !o.args!.some((x) => x.name === e.name)), ...o.args];
  if (o.upload) {
    src.source = { ...src.source, type: 'Binary', binary: o.asFile ? { asFile: o.asFile } : {} };
    delete src.source.git;
  }
  if (o.commit) src.revision = { type: 'Git', git: { commit: o.commit } };
  const from = strategy?.from as J | undefined;
  // The builder image is fixed when the build is made: the tag's image of this moment.
  const item = from?.kind === 'ImageStreamTag' ? latestImage(ks, from.namespace ?? ns, from.name) : undefined;
  const missing = from?.kind === 'ImageStreamTag' && !item;
  if (strategy && item) {
    const f = from!;
    const stream = getObj(ks, 'ImageStream', f.namespace ?? ns, splitTag(f.name)[0])!;
    strategy.from = { kind: 'DockerImage', name: `${repoOf(stream.metadata.namespace!, stream.metadata.name)}@${item.image}` };
  }
  const b: KObj = {
    apiVersion: 'build.openshift.io/v1',
    kind: 'Build',
    metadata: newMeta(ks, now, name, ns, {
      annotations: { [BUILD_CONFIG]: bc.metadata.name, [BUILD_NUMBER]: String(n), [POD_NAME]: `${name}-build` },
      labels: { ...(bc.metadata.labels ?? {}), buildconfig: bc.metadata.name, [BUILD_CONFIG]: bc.metadata.name, 'openshift.io/build.start-policy': (bc.spec.runPolicy as string) ?? 'Serial' },
      ownerReferences: [{ apiVersion: 'build.openshift.io/v1', kind: 'BuildConfig', name: bc.metadata.name, uid: bc.metadata.uid, controller: true }] as never,
    }),
    spec: { serviceAccount: 'builder', ...src, triggeredBy: o.causes },
    status: { phase: 'New', config: { kind: 'BuildConfig', name: bc.metadata.name, namespace: ns }, output: {}, ...(missing ? { reason: 'InvalidImageReference', message: 'Referenced image could not be resolved.' } : {}) },
  };
  if (src.output?.to) b.status!.outputDockerImageReference = src.output.to.kind === 'DockerImage' ? src.output.to.name : `${repoOf(src.output.to.namespace ?? ns, splitTag(src.output.to.name)[0])}:${splitTag(src.output.to.name)[1]}`;
  putObj(ks, b);
  if (o.upload) (ks.openshift!.uploads ??= {})[b.metadata.uid] = o.upload;
  return b;
}

const gitRevision = (c: CommitInfo): J => ({ type: 'Git', git: { commit: c.sha, author: c.author, committer: c.committer, message: c.message } });

function buildPod(ks: KubeState, now: number, b: KObj): KObj {
  const docker = strategyOf(b.spec.strategy) === 'Docker';
  return {
    apiVersion: 'v1',
    kind: 'Pod',
    metadata: newMeta(ks, now, `${b.metadata.name}-build`, b.metadata.namespace, {
      annotations: { [BUILD_NAME]: b.metadata.name, 'openshift.io/scc': 'privileged' },
      labels: { [BUILD_NAME]: b.metadata.name },
      ownerReferences: [{ apiVersion: 'build.openshift.io/v1', kind: 'Build', name: b.metadata.name, uid: b.metadata.uid, controller: true }] as never,
    }),
    spec: {
      serviceAccountName: 'builder',
      serviceAccount: 'builder',
      restartPolicy: 'Never',
      schedulerName: 'default-scheduler',
      dnsPolicy: 'ClusterFirst',
      securityContext: {},
      terminationGracePeriodSeconds: 30,
      containers: [{ name: docker ? 'docker-build' : 'sti-build', image: release('docker-builder'), imagePullPolicy: 'IfNotPresent', command: [docker ? 'openshift-docker-build' : 'openshift-sti-build'], env: [{ name: 'BUILD_LOGLEVEL', value: '0' }], resources: b.spec.resources ?? {}, securityContext: { privileged: true } }],
    },
    status: { phase: 'Pending', qosClass: 'BestEffort' },
  };
}

/** The builder's container: the whole build is played when it starts. */
function builderProgram(host: SimState, ks: KubeState, pod: KObj, c: J, now: number) {
  const name = pod.metadata.annotations?.[BUILD_NAME];
  const b = name && ks.openshift ? getObj(ks, 'Build', pod.metadata.namespace, name) : undefined;
  if (!b) return undefined;
  const { log, exitCode, ...plan } = planBuild({ host, ks, pod, container: c.name, now }, b, ks.openshift!.uploads?.[b.metadata.uid]);
  (ks.openshift!.plans ??= {})[b.metadata.uid] = plan;
  return { logs: log.lines, exitAt: now + Math.max(1000, log.t), exitCode };
}

export function fail(ks: KubeState, now: number, b: KObj, reason: string, message: string, phase = 'Failed'): void {
  Object.assign(b.status!, { phase, reason, message, completionTimestamp: iso(now) });
  if (b.status!.startTimestamp) b.status!.duration = (now - parseIso(b.status!.startTimestamp)) * 1e6;
  const what = `${b.metadata.namespace}/${b.metadata.name}`;
  if (phase === 'Cancelled') emit(ks, now, b, 'Normal', 'BuildCancelled', `Build ${what} has been cancelled`, 'build-controller');
  else emit(ks, now, b, 'Normal', 'BuildFailed', `Build ${what} failed`, 'build-controller');
  drop(ks, b);
}

function drop(ks: KubeState, b: KObj): void {
  delete ks.openshift!.plans?.[b.metadata.uid];
  delete ks.openshift!.uploads?.[b.metadata.uid];
}

export function cancel(ks: KubeState, now: number, b: KObj): void {
  b.status!.cancelled = true;
  fail(ks, now, b, 'CancelledBuild', 'The build was cancelled by the user.', 'Cancelled');
  const pod = podOf(ks, b);
  if (pod) deletePod(ks, now, pod);
}

function step(ks: KubeState, now: number, b: KObj, queue: KObj[]): void {
  const st = b.status as J;
  const ns = b.metadata.namespace!;
  if (st.phase === 'New') {
    const serial = b.metadata.labels?.['openshift.io/build.start-policy'] !== 'Parallel';
    if (serial && queue.some((x) => numberOf(x) < numberOf(b) && !finished(x))) return;
    const from = fromOf(b.spec.strategy);
    if (from?.kind === 'ImageStreamTag') {
      const item = latestImage(ks, from.namespace ?? ns, from.name);
      if (!item) return;
      from.name = `${repoOf(from.namespace ?? ns, splitTag(from.name)[0])}@${item.image}`;
      from.kind = 'DockerImage';
      delete from.namespace;
    }
    const to = b.spec.output?.to as J | undefined;
    if (to?.kind === 'ImageStreamTag' && !getObj(ks, 'ImageStream', to.namespace ?? ns, splitTag(to.name)[0])) {
      Object.assign(st, { reason: 'InvalidOutputReference', message: 'Output image could not be resolved.' });
      return;
    }
    delete st.reason;
    delete st.message;
    putObj(ks, buildPod(ks, now, b));
    st.phase = 'Pending';
    return;
  }
  const pod = podOf(ks, b);
  if (!pod || pod.metadata.deletionTimestamp) return fail(ks, now, b, 'BuildPodDeleted', 'The pod for this build was deleted before the build completed.', 'Error');
  const run = ks.runtime[pod.metadata.uid]?.containers[pod.spec.containers[0].name]?.runs[0];
  if (st.phase === 'Pending') {
    if (!run) return;
    st.phase = 'Running';
    st.startTimestamp = iso(run.startedAt);
    emit(ks, now, b, 'Normal', 'BuildStarted', `Build ${ns}/${b.metadata.name} is now running`, 'build-controller');
    return;
  }
  const plan = ks.openshift!.plans?.[b.metadata.uid];
  if (plan?.commit && !b.spec.revision?.git?.message && run && now >= run.startedAt + 3000) b.spec.revision = gitRevision(plan.commit);
  if (!run?.finishedAt || !plan) return;
  st.stages = plan.stages.map((s) => ({ name: s.name, startTime: iso(run.startedAt + s.at), durationMilliseconds: s.ms }));
  if (!plan.ok) {
    st.logSnippet = run.logs.slice(-5).map((l) => l.text).join('\n');
    return fail(ks, now, b, plan.reason!, plan.message!);
  }
  const to = b.spec.output?.to as J | undefined;
  if (to && plan.digest && to.kind === 'ImageStreamTag') {
    const [name, tag] = splitTag(to.name);
    const is = getObj(ks, 'ImageStream', to.namespace ?? ns, name);
    if (is) moveTag(is, now, tag, storeImage(ks, to.namespace ?? ns, name, plan.digest, plan.app!), plan.digest);
    st.output = { to: { imageDigest: plan.digest } };
  }
  Object.assign(st, { phase: 'Complete', completionTimestamp: iso(now), duration: (now - parseIso(st.startTimestamp)) * 1e6 });
  emit(ks, now, b, 'Normal', 'BuildCompleted', `Build ${ns}/${b.metadata.name} completed successfully`, 'build-controller');
  drop(ks, b);
}

/** Config changes and new builder images start builds by themselves. */
function triggers(ks: KubeState, now: number, bc: KObj): void {
  const ns = bc.metadata.namespace!;
  bc.status ??= { lastVersion: 0 };
  bc.status.lastVersion ??= 0;
  const all = (bc.spec.triggers ?? []) as J[];
  const from = fromOf(bc.spec.strategy);
  const image = all.filter((t) => t.type === 'ImageChange');
  const seen = (bc.status.imageChangeTriggers ??= []) as J[];
  for (const t of image) {
    const ref = (t.imageChange?.from ?? from) as J | undefined;
    if (ref?.kind !== 'ImageStreamTag' || t.imageChange?.paused) continue;
    const at = ref.namespace ?? ns;
    const item = latestImage(ks, at, ref.name);
    if (!item) continue;
    const id = `${repoOf(at, splitTag(ref.name)[0])}@${item.image}`;
    let s = seen.find((x) => x.from.name === ref.name && x.from.namespace === at);
    if (s?.lastTriggeredImageID === id) continue;
    if (!s) seen.push((s = { from: { name: ref.name, namespace: at } }));
    const first = !s.lastTriggeredImageID;
    Object.assign(s, { lastTriggeredImageID: id, lastTriggerTime: iso(now) });
    // The first image and the config change are one build.
    if (first && (bc.status.lastVersion || all.some((x) => x.type === 'ConfigChange'))) continue;
    if (!bc.spec.source?.binary) instantiate(ks, now, bc, { causes: [{ message: 'Image change', imageChangeBuild: { imageID: id, fromRef: { kind: 'ImageStreamTag', name: ref.name, namespace: at } } }] });
  }
  if (!bc.status.lastVersion && all.some((t) => t.type === 'ConfigChange') && !bc.spec.source?.binary && (bc.spec.source?.git || bc.spec.source?.dockerfile)) {
    instantiate(ks, now, bc, { causes: [{ message: 'Build configuration change' }] });
  }
}

export function buildController(ks: KubeState, now: number): void {
  for (const bc of listObjs(ks, 'BuildConfig')) triggers(ks, now, bc);
  for (const b of listObjs(ks, 'Build')) {
    const owner = b.metadata.ownerReferences?.[0];
    if (owner && getObj(ks, 'BuildConfig', b.metadata.namespace, owner.name)?.metadata.uid !== owner.uid) {
      removeObj(ks, b);
      drop(ks, b);
      continue;
    }
    if (!b.status?.phase) b.status = { phase: 'New' };
    if (finished(b)) continue;
    const bc = b.metadata.labels?.[BUILD_CONFIG];
    step(ks, now, b, bc ? listObjs(ks, 'Build', b.metadata.namespace).filter((x) => x.metadata.labels?.[BUILD_CONFIG] === bc) : []);
  }
  for (const p of listObjs(ks, 'Pod')) {
    const name = p.metadata.annotations?.[BUILD_NAME];
    if (name && !p.metadata.deletionTimestamp && !getObj(ks, 'Build', p.metadata.namespace, name)) deletePod(ks, now, p);
  }
  // Old builds go: five successful and five failed ones are kept.
  for (const bc of listObjs(ks, 'BuildConfig')) {
    const all = buildsOf(ks, bc);
    for (const [list, limit] of [[all.filter((b) => b.status?.phase === 'Complete'), bc.spec.successfulBuildsHistoryLimit ?? 5], [all.filter((b) => ['Failed', 'Error', 'Cancelled'].includes(b.status?.phase)), bc.spec.failedBuildsHistoryLimit ?? 5]] as [KObj[], number][]) for (const b of list.slice(limit)) removeObj(ks, b);
  }
}

let wired = false;
export function wireBuilds(): void {
  if (wired) return;
  wired = true;
  registerContainerProgram(builderProgram);
  setPushCheck((ks, b, ref) => {
    if (!ref.startsWith(`${REGISTRY}/`)) return `trying to reuse blob sha256:${digestOf(ref)} at destination: checking whether a blob exists in ${ref.replace(/:[^:/]+$/, '')}: authentication required`;
    const [ns, name] = ref.slice(REGISTRY.length + 1).split(/[/:]/);
    const sa = (b.spec.serviceAccount as string) ?? 'builder';
    const from = b.metadata.namespace!;
    const ok = allowed(ks, { user: `system:serviceaccount:${from}:${sa}`, groups: ['system:serviceaccounts', `system:serviceaccounts:${from}`, 'system:authenticated'] }, { verb: 'update', resource: 'imagestreams/layers', group: 'image.openshift.io', namespace: ns, name });
    return ok ? undefined : `writing blob: initiating layer upload to /v2/${ns}/${name}/blobs/uploads/ in ${REGISTRY}: authentication required`;
  });
}
