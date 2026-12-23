/**
 * The cluster version operator: which updates the channel offers, whether a requested one is accepted, and the update itself,
 * operator after operator, with the machine configuration (and so the restart of every control-plane node) last.
 */
import { bump, emit, getObj, iso, listObjs, parseIso } from '../../kube/cluster';
import type { J, KObj, KubeState } from '../../kube/types';
import type { SimState } from '../../state';
import { knowRelease, release } from '../images';
import type { ClusterUpdate } from '../types';
import { regenerate, versionOf } from './machineconfig';
import { condition, dropCondition, isTrue, operatorStatus, setCondition } from './operators';
import { count, nodesOfPool, setNodeRelease } from './pools';
import { channelsOf, minorOf, releaseImage, updatesFrom } from './versions';

const MIN = 60_000;
/** Manifests in a release payload (for "120 of 977 done"). */
const MANIFESTS = 977;

/** The payload's order: the operators of a step update together, and the step ends after so many minutes. */
export const STAGES: { ops: string[]; minutes: number }[] = [
  { ops: ['config-operator'], minutes: 1 },
  { ops: ['etcd', 'kube-apiserver'], minutes: 12 },
  { ops: ['kube-controller-manager', 'kube-scheduler', 'cluster-autoscaler', 'machine-api', 'machine-approver', 'cloud-controller-manager', 'cloud-credential', 'openshift-apiserver', 'baremetal', 'control-plane-machine-set'], minutes: 6 },
  { ops: ['authentication', 'console', 'csi-snapshot-controller', 'image-registry', 'ingress', 'insights', 'kube-storage-version-migrator', 'marketplace', 'monitoring', 'node-tuning', 'olm', 'openshift-controller-manager', 'openshift-samples', 'operator-lifecycle-manager', 'operator-lifecycle-manager-catalog', 'operator-lifecycle-manager-packageserver', 'service-ca', 'storage'], minutes: 9 },
  { ops: ['dns', 'network'], minutes: 4 },
  // Ends when every control-plane node runs the new release.
  { ops: ['machine-config'], minutes: 0 },
];

/** The operator behind each platform namespace, for the images it rolls out. */
const OPERATOR_OF: Record<string, string> = {
  'openshift-apiserver': 'openshift-apiserver', 'openshift-authentication': 'authentication', 'openshift-authentication-operator': 'authentication', 'openshift-cluster-version': 'config-operator', 'openshift-console': 'console', 'openshift-console-operator': 'console',
  'openshift-image-registry': 'image-registry', 'openshift-ingress': 'ingress', 'openshift-ingress-operator': 'ingress', 'openshift-machine-config-operator': 'machine-config', 'openshift-marketplace': 'marketplace', 'openshift-monitoring': 'monitoring', 'openshift-ovn-kubernetes': 'network', 'openshift-operator-lifecycle-manager': 'operator-lifecycle-manager',
};

export const clusterVersion = (ks: KubeState): KObj | undefined => getObj(ks, 'ClusterVersion', undefined, 'version');
/** The release the cluster runs or updates to. */
export const versionNow = (ks: KubeState): string => clusterVersion(ks)?.status?.desired?.version ?? '';
/** The last release that was applied completely. */
export const completed = (ks: KubeState): string => (clusterVersion(ks)?.status?.history ?? []).find((h: J) => h.state === 'Completed')?.version ?? '';

const operators = (ks: KubeState) => listObjs(ks, 'ClusterOperator');
export const operatorVersion = (o: KObj): string => (o.status?.versions ?? []).find((v: J) => v.name === 'operator')?.version ?? '';

// ------------------------------------------------------------------ what is on offer

export const releaseEntry = (version: string): J => ({ channels: channelsOf(version), image: releaseImage(version), url: `https://access.redhat.com/errata/RHBA-2026:${1000 + Number(version.replace(/\D/g, '')) * 7}`, version });

function offer(cv: KObj, now: number): void {
  const version = cv.status.desired.version;
  const channel: string | undefined = cv.spec.channel || undefined;
  if (!channel) setCondition(cv, now, 'RetrievedUpdates', false, 'NoChannel', 'The update channel has not been configured.');
  else if (!channelsOf(version).includes(channel)) setCondition(cv, now, 'RetrievedUpdates', false, 'VersionNotFound', `Unable to retrieve available updates: currently reconciling cluster version ${version} not found in the "${channel}" channel`);
  else setCondition(cv, now, 'RetrievedUpdates', true);
  const u = updatesFrom(version, channel);
  cv.status.availableUpdates = u.available.length ? u.available.map(releaseEntry) : null;
  if (u.conditional.length)
    cv.status.conditionalUpdates = u.conditional.map((c) => ({
      conditions: [{ lastTransitionTime: iso(parseIso(cv.metadata.creationTimestamp)), message: `${c.issue.message} ${c.issue.url}`, reason: c.issue.reason, status: 'False', type: 'Recommended' }],
      release: releaseEntry(c.version),
      risks: [{ matchingRules: [{ type: 'Always' }], message: c.issue.message, name: c.issue.reason, url: c.issue.url }],
    }));
  else delete cv.status.conditionalUpdates;
}

/** Operators that refuse the next minor version make the whole cluster say so. */
function upgradeable(ks: KubeState, cv: KObj, now: number): void {
  const no = operators(ks).filter((o) => condition(o, 'Upgradeable')?.status === 'False');
  if (!no.length) return dropCondition(cv, 'Upgradeable');
  const text = (o: KObj) => `Cluster operator ${o.metadata.name} should not be upgraded between minor versions: ${condition(o, 'Upgradeable')!.message}`;
  if (no.length === 1) setCondition(cv, now, 'Upgradeable', false, condition(no[0], 'Upgradeable')!.reason, text(no[0]));
  else setCondition(cv, now, 'Upgradeable', false, 'ClusterOperatorsNotUpgradeable', `Multiple cluster operators should not be upgraded between minor versions:\n* ${no.map(text).join('\n* ')}`);
}

// ------------------------------------------------------------------ the update

const CVO = 'openshift-cluster-version-operator';

/** Accept or refuse the update `spec.desiredUpdate` asks for. */
function consider(ks: KubeState, cv: KObj, now: number): void {
  const want = cv.spec.desiredUpdate;
  const at = cv.status.desired.version;
  if (!want?.version || want.version === at) {
    if (condition(cv, 'ReleaseAccepted')?.status === 'False') setCondition(cv, now, 'ReleaseAccepted', true, 'PayloadLoaded', `Payload loaded version="${at}" image="${releaseImage(at)}" architecture="amd64"`);
    return;
  }
  const to: string = want.version;
  const image = releaseImage(to);
  const no = condition(cv, 'Upgradeable');
  if (no?.status === 'False' && minorOf(to) !== minorOf(at) && !want.force) {
    const text = `Preconditions failed for payload loaded version="${to}" image="${image}": Precondition "ClusterVersionUpgradeable" failed because of "${no.reason}": ${no.message}`;
    if (condition(cv, 'ReleaseAccepted')?.message !== text) emit(ks, now, cv, 'Warning', 'PreconditionsFailed', `preconditions failed for payload loaded version="${to}" image="${image}" failures=Precondition "ClusterVersionUpgradeable" failed because of "${no.reason}"`, CVO);
    setCondition(cv, now, 'ReleaseAccepted', false, 'PreconditionChecks', text);
    return;
  }
  knowRelease(to);
  setCondition(cv, now, 'ReleaseAccepted', true, 'PayloadLoaded', `Payload loaded version="${to}" image="${image}" architecture="amd64"`);
  emit(ks, now, cv, 'Normal', 'PayloadLoaded', `Payload loaded version="${to}" image="${image}"`, CVO);
  cv.status.desired = releaseEntry(to);
  cv.status.history.unshift({ completionTime: null, image, startedTime: iso(now), state: 'Partial', verified: true, version: to });
  ks.openshift!.update = { from: at, to, started: now, stage: 0, since: now };
  setCondition(cv, now, 'Progressing', true, '', `Working towards ${to}: 1 of ${MANIFESTS} done (0% complete)`);
}

function rollImages(ks: KubeState, op: string, version: string, now: number): void {
  for (const kind of ['Deployment', 'DaemonSet']) {
    for (const o of listObjs(ks, kind)) {
      if (OPERATOR_OF[o.metadata.namespace!] !== op) continue;
      for (const c of o.spec.template.spec.containers as J[]) {
        const component = ks.openshift!.components?.[`${o.metadata.namespace}/${o.metadata.name}`];
        if (component) c.image = release(component, version);
      }
      o.metadata.generation = (o.metadata.generation ?? 1) + 1;
      bump(ks, o);
    }
  }
  // Static pods are replaced by their node's kubelet, one node after the other.
  if (op !== 'etcd' && op !== 'kube-apiserver') return;
  for (const p of listObjs(ks, 'Pod', `openshift-${op}`)) {
    if (p.metadata.annotations?.['kubernetes.io/config.source'] !== 'file') continue;
    for (const c of p.spec.containers as J[]) c.image = release(op, version);
    delete ks.runtime[p.metadata.uid];
    p.status = { phase: 'Pending' };
    p.metadata.creationTimestamp = iso(now);
    bump(ks, p);
  }
}

function updated(ks: KubeState, op: string, version: string, at: number): void {
  const o = getObj(ks, 'ClusterOperator', undefined, op);
  if (!o) return;
  o.status.versions = [{ name: 'operator', version }];
  operatorStatus(ks, at, op, 'Progressing', false, 'AsExpected', '');
  rollImages(ks, op, version, at);
}

/** The first operator of a step that keeps it from ending: not available, or degraded. */
const sickOne = (ks: KubeState, ops: string[]) => ops.map((n) => getObj(ks, 'ClusterOperator', undefined, n)).find((o) => o && (isTrue(o, 'Degraded') || condition(o, 'Available')?.status === 'False'));

const mastersDone = (ks: KubeState, version: string) => {
  const pool = getObj(ks, 'MachineConfigPool', undefined, 'master');
  if (!pool || versionOf(getObj(ks, 'MachineConfig', undefined, pool.spec.configuration?.name)) !== version) return false;
  const c = count(ks, pool);
  return c.updated === c.machines && c.ready === c.machines;
};

function advanceUpdate(ks: KubeState, cv: KObj, now: number): void {
  const os = ks.openshift!;
  for (let u = os.update; u; u = os.update) {
    const s = STAGES[u.stage];
    const last = u.stage === STAGES.length - 1;
    if (now - u.since >= 10_000 || last) for (const op of s.ops) if (operatorVersion(getObj(ks, 'ClusterOperator', undefined, op)!) !== u.to) operatorStatus(ks, u.since + 10_000, op, 'Progressing', true, 'Updating', `Working towards ${u.to}`);
    if (last && os.mco!.version !== u.to) {
      os.mco!.version = u.to;
      regenerate(ks, u.to);
      return;
    }
    const sick = sickOne(ks, s.ops);
    const due = u.since + s.minutes * MIN;
    if (sick && (now >= due || last)) {
      u.held = u.held?.name === sick.metadata.name ? u.held : { name: sick.metadata.name, since: Math.max(due, u.since) };
      return;
    }
    if (u.held) {
      // The step takes a moment more once its operator is well again.
      delete u.held;
      u.since = now - s.minutes * MIN + MIN;
    }
    if (last ? !mastersDone(ks, u.to) : now < u.since + s.minutes * MIN) return;
    const end = last ? now : u.since + s.minutes * MIN;
    for (const op of s.ops) updated(ks, op, u.to, end);
    if (last) return complete(ks, cv, u, end);
    Object.assign(u, { stage: u.stage + 1, since: end });
  }
}

function complete(ks: KubeState, cv: KObj, u: ClusterUpdate, at: number): void {
  delete ks.openshift!.update;
  Object.assign(cv.status.history[0], { state: 'Completed', completionTime: iso(at) });
  setCondition(cv, at, 'Available', true, '', `Done applying ${u.to}`);
  setCondition(cv, at, 'Progressing', false, '', `Cluster version is ${u.to}`);
  setCondition(cv, at, 'Failing', false);
  emit(ks, at, cv, 'Normal', 'UpdateSucceeded', `Update to ${u.to} completed`, CVO);
}

/** How far the payload is: manifests applied, and what it waits for. */
function say(ks: KubeState, cv: KObj, now: number): void {
  const u = ks.openshift!.update;
  if (!u) {
    const v = cv.status.desired.version;
    const sick = operators(ks).find((o) => condition(o, 'Available')?.status === 'False') ?? operators(ks).find((o) => isTrue(o, 'Degraded') && now - parseIso(condition(o, 'Degraded')!.lastTransitionTime) >= 30 * MIN);
    if (sick) fail(cv, now, sick, () => setCondition(cv, now, 'Progressing', false, reasonOf(sick), `Error while reconciling ${v}: ${sickText(sick)}`));
    else {
      setCondition(cv, now, 'Failing', false);
      setCondition(cv, now, 'Progressing', false, '', `Cluster version is ${v}`);
    }
    return;
  }
  const done = operators(ks).filter((o) => operatorVersion(o) === u.to).length;
  const n = Math.max(4, Math.round((MANIFESTS * done) / operators(ks).length));
  const head = `Working towards ${u.to}: ${n} of ${MANIFESTS} done (${Math.floor((n * 100) / MANIFESTS)}% complete)`;
  const s = STAGES[u.stage];
  const waiting = s.ops.filter((o) => operatorVersion(getObj(ks, 'ClusterOperator', undefined, o)!) !== u.to).slice(0, 4);
  const sick = u.held && now - u.held.since >= 5 * MIN ? getObj(ks, 'ClusterOperator', undefined, u.held.name) : undefined;
  if (sick) return fail(cv, now, sick, () => setCondition(cv, now, 'Progressing', true, reasonOf(sick), `Unable to apply ${u.to}: ${sickText(sick)}`));
  const slow = now - u.since > (s.ops[0] === 'machine-config' ? 90 : 30) * MIN;
  setCondition(cv, now, 'Failing', false);
  if (now - u.since < 20_000 && u.stage === 0) setCondition(cv, now, 'Progressing', true, '', head);
  else setCondition(cv, now, 'Progressing', true, 'ClusterOperatorUpdating', slow ? `Working towards ${u.to}: ${n} of ${MANIFESTS} done (${Math.floor((n * 100) / MANIFESTS)}% complete), waiting on ${s.ops[0]} over ${s.ops[0] === 'machine-config' ? 90 : 30} minutes which is longer than expected` : `${head}, waiting on ${waiting.join(', ')}`);
}

const reasonOf = (o: KObj) => (isTrue(o, 'Degraded') ? 'ClusterOperatorDegraded' : 'ClusterOperatorNotAvailable');
const sickText = (o: KObj) => `the cluster operator ${o.metadata.name} is ${isTrue(o, 'Degraded') ? 'degraded' : 'not available'}`;
function fail(cv: KObj, now: number, o: KObj, progress: () => void): void {
  setCondition(cv, now, 'Failing', true, reasonOf(o), `Cluster operator ${o.metadata.name} is ${isTrue(o, 'Degraded') ? 'degraded' : 'not available'}`);
  progress();
}

export function versionController(ks: KubeState, now: number): void {
  const cv = clusterVersion(ks);
  if (!cv) return;
  upgradeable(ks, cv, now);
  if (!ks.openshift!.update) consider(ks, cv, now);
  advanceUpdate(ks, cv, now);
  offer(cv, now);
  say(ks, cv, now);
}

/**
 * A cluster in the middle of its history: the control plane finished an update a while ago, the workers have not followed
 * (`initialState.openshift.updatedTo`).
 */
export function finishControlPlane(host: SimState, ks: KubeState, to: string, started: number, done: number, render: () => void): void {
  const cv = clusterVersion(ks)!;
  const from = cv.status.desired.version;
  knowRelease(to);
  cv.status.desired = releaseEntry(to);
  cv.spec.desiredUpdate = { architecture: '', force: false, image: releaseImage(to), version: to };
  cv.spec.channel = `stable-${minorOf(to)}`;
  cv.status.history.unshift({ completionTime: null, image: releaseImage(to), startedTime: iso(started), state: 'Partial', verified: true, version: to });
  for (const s of STAGES) for (const op of s.ops) updated(ks, op, to, done);
  ks.openshift!.mco!.version = to;
  regenerate(ks, to);
  render();
  const pool = getObj(ks, 'MachineConfigPool', undefined, 'master')!;
  for (const n of nodesOfPool(ks, pool)) {
    setNodeRelease(host, ks, n, to, done);
    for (const k of ['currentConfig', 'desiredConfig']) n.metadata.annotations![`machineconfiguration.openshift.io/${k}`] = pool.spec.configuration.name;
  }
  complete(ks, cv, { from, to, started, stage: STAGES.length - 1, since: started }, done);
}
