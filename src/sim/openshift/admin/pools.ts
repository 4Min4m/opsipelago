/**
 * The Machine Config Operator at work: nodes take their pool's rendered config one at a time (cordon, drain with respect for
 * PodDisruptionBudgets, write, restart, uncordon), pools report where they are, and a file somebody changed by hand is found.
 */
import { blockingPdbs } from '../../kube/chaos';
import { bump, emit, getObj, iso, listObjs, matches } from '../../kube/cluster';
import { deletePod, isTerminating, killContainer } from '../../kube/controllers';
import { coreosRelease, nodeRoot } from '../../kube/nodefs';
import type { J, KObj, KubeState } from '../../kube/types';
import { intOrPercent } from '../../kube/quantity';
import type { SimState } from '../../state';
import { Vfs } from '../../vfs/vfs';
import type { DirNode } from '../../vfs/types';
import type { NodeUpdate } from '../types';
import { filesOf, render, sshKeys, versionOf } from './machineconfig';
import { klog, operatorStatus, podLog, setCondition } from './operators';
import { releaseOf } from './versions';

const SEC = 1000;
const HOUR = 3600 * SEC;
/** Writing the files, laying out another operating system, the restart, and the kubelet's first minute. */
const TIMES = { quick: 6 * SEC, files: 30 * SEC, os: 110 * SEC, reboot: 125 * SEC, start: 12 * SEC };

const A = 'machineconfiguration.openshift.io/';
const NS = 'openshift-machine-config-operator';
const DAEMON = 'machineconfigdaemon';
const ROOT = { name: 'root', groups: ['root'] };

export const note = (n: KObj, key: string): string => n.metadata.annotations?.[A + key] ?? '';
const setNote = (n: KObj, key: string, v: string) => void ((n.metadata.annotations ??= {})[A + key] = v);

export const nodeReady = (n: KObj) => (n.status.conditions ?? []).some((c: J) => c.type === 'Ready' && c.status === 'True');
const configOf = (ks: KubeState, name: string) => getObj(ks, 'MachineConfig', undefined, name);

/** The nodes of a pool: a node of a custom pool leaves `worker`, control-plane nodes stay in `master`. */
export function nodesOfPool(ks: KubeState, pool: KObj): KObj[] {
  const pools = listObjs(ks, 'MachineConfigPool');
  return listObjs(ks, 'Node').filter((n) => {
    const mine = pools.filter((p) => matches(n.metadata.labels, p.spec.nodeSelector)).map((p) => p.metadata.name);
    const pick = mine.includes('master') ? 'master' : mine.find((x) => x !== 'worker') ?? mine[0];
    return pick === pool.metadata.name;
  });
}

function cordon(ks: KubeState, n: KObj, on: boolean, now: number): void {
  const key = 'node.kubernetes.io/unschedulable';
  const rest = (n.spec.taints ?? []).filter((t: J) => t.key !== key);
  if (on) {
    n.spec.unschedulable = true;
    n.spec.taints = [...rest, { effect: 'NoSchedule', key, timeAdded: iso(now) }];
  } else {
    delete n.spec.unschedulable;
    if (rest.length) n.spec.taints = rest;
    else delete n.spec.taints;
  }
  bump(ks, n);
}

const quoted = (s: string) => JSON.stringify(s);
const mcc = (ks: KubeState, now: number, level: 'I' | 'E', where: string, text: string) => podLog(ks, NS, 'machine-config-controller', now, klog(now, level, where, text));
const mcd = (ks: KubeState, now: number, node: string, where: string, text: string) => podLog(ks, NS, 'machine-config-daemon', now, klog(now, 'I', where, text), node);

// ------------------------------------------------------------------ the files on a node

const vfsOf = (fs: DirNode, now: number) => new Vfs(fs, ROOT, () => now);

function read(v: Vfs, path: string): string | null {
  try {
    return v.readFile(path);
  } catch {
    return null;
  }
}

function writeConfig(host: SimState, ks: KubeState, node: string, from: J | undefined, to: J | undefined, now: number): void {
  const v = vfsOf(nodeRoot(host, ks, node, now), now);
  const orig = (ks.openshift!.mco!.orig[node] ??= {});
  const next = filesOf(to);
  const put = (path: string, text: string, mode: number) => {
    v.mkdir(path.replace(/\/[^/]+$/, '') || '/', { parents: true });
    v.writeFile(path, text);
    v.chmod(path, mode & 0o7777);
  };
  for (const f of next) {
    if (!(f.path in orig)) orig[f.path] = read(v, f.path);
    put(f.path, f.content, f.mode);
  }
  // A file no config names any more goes back to what the image had, or away.
  for (const f of filesOf(from)) {
    if (next.some((x) => x.path === f.path)) continue;
    const before = orig[f.path];
    delete orig[f.path];
    if (typeof before === 'string') put(f.path, before, 0o644);
    else if (v.exists(f.path)) v.remove(f.path);
  }
}

/** The first managed file whose content is not the config's any more. */
function drifted(ks: KubeState, node: string, config: J | undefined, now: number): string | undefined {
  const fs = ks.nodeFs?.[node];
  if (!fs) return undefined;
  const v = vfsOf(fs, now);
  // Only what the config really wrote here is compared: a node nobody opened has the image's files.
  const known = ks.openshift!.mco!.orig[node];
  for (const f of filesOf(config)) {
    const have = read(v, f.path);
    if (have === f.content || (have === null && !(known && f.path in known))) continue;
    return have === null ? `could not stat file ${quoted(f.path)}: lstat ${f.path}: no such file or directory` : `content mismatch for file ${quoted(f.path)}`;
  }
  return undefined;
}

// ------------------------------------------------------------------ one node

/** Pods a drain leaves alone: DaemonSets, static pods, finished ones. */
export function toEvict(ks: KubeState, node: string): KObj[] {
  return listObjs(ks, 'Pod').filter((p) => p.spec.nodeName === node && !['Succeeded', 'Failed'].includes(p.status?.phase) && p.metadata.annotations?.['kubernetes.io/config.source'] !== 'file' && !p.metadata.ownerReferences?.some((r) => r.kind === 'DaemonSet'));
}

function begin(ks: KubeState, pool: KObj, n: KObj, target: string, now: number): void {
  const mco = ks.openshift!.mco!;
  const from = configOf(ks, note(n, 'currentConfig'));
  const to = configOf(ks, target);
  const bare = (c: KObj | undefined) => JSON.stringify([filesOf(c?.spec?.config), c?.spec?.kernelArguments, c?.spec?.extensions, c?.spec?.kernelType, c?.spec?.osImageURL]);
  const quick = bare(from) === bare(to);
  const name = n.metadata.name;
  setNote(n, 'desiredConfig', target);
  setNote(n, 'state', 'Working');
  setNote(n, 'reason', '');
  emit(ks, now, pool, 'Normal', 'SetDesiredConfig', `Targeted node ${name} to MachineConfig: ${target}`, 'machineconfigcontroller-nodecontroller');
  mcc(ks, now, 'I', 'node_controller.go:566', `Pool ${pool.metadata.name}: node ${name}: changed annotation machineconfiguration.openshift.io/desiredConfig = ${target}`);
  mcd(ks, now, name, 'update.go:1053', `Starting update from ${note(n, 'currentConfig')} to ${target}: &{osUpdate:${from?.spec?.osImageURL !== to?.spec?.osImageURL} kargs:false fips:false passwd:${JSON.stringify(sshKeys(from?.spec?.config)) !== JSON.stringify(sshKeys(to?.spec?.config))} files:${!quick} units:false kernelType:false extensions:false}`);
  mco.nodes[name] = { phase: quick ? 'apply' : 'drain', since: now, drain: now, target, ...(quick ? { quick } : {}) };
  if (quick) return;
  setNote(n, 'desiredDrain', `drain-${target}`);
  if (!n.spec.unschedulable) cordon(ks, n, true, now);
  emit(ks, now, n, 'Normal', 'Cordon', 'Cordoned node to apply update', DAEMON);
  emit(ks, now, n, 'Normal', 'Drain', 'Draining node to update config.', DAEMON);
  mcc(ks, now, 'I', 'drain_controller.go:190', `node ${name}: cordoning`);
  mcc(ks, now, 'I', 'drain_controller.go:190', `node ${name}: initiating drain`);
}

/** Evict what may go; true once the node is empty. */
function drain(ks: KubeState, n: KObj, u: NodeUpdate, now: number): boolean {
  const name = n.metadata.name;
  const pods = toEvict(ks, name);
  let refused: KObj | undefined;
  for (const p of pods) {
    if (isTerminating(p)) continue;
    if (blockingPdbs(ks, p).length) {
      refused ??= p;
      if (u.refused === undefined || now - u.refused >= 60 * SEC) mcc(ks, now, 'E', 'drain_controller.go:160', `error when evicting pods/${quoted(p.metadata.name)} -n ${quoted(p.metadata.namespace!)} (will retry after 5s): Cannot evict pod as it would violate the pod's disruption budget.`);
      continue;
    }
    mcc(ks, now, 'I', 'drain_controller.go:160', `evicting pod ${p.metadata.namespace}/${p.metadata.name}`);
    deletePod(ks, now, p);
  }
  if (refused && (u.refused === undefined || now - u.refused >= 60 * SEC)) {
    u.refused = now;
    const long = now - u.drain >= 10 * 60 * SEC;
    const text = `Drain failed. ${long ? 'Drain has been failing for more than 10 minutes. Waiting 5 minutes' : 'Waiting 1 minute'} then retrying. Error message from drain: error when evicting pods/${quoted(refused.metadata.name)} -n ${quoted(refused.metadata.namespace!)}: global timeout reached: 1m30s`;
    mcc(ks, now, 'I', 'drain_controller.go:190', `node ${name}: ${text}`);
    if (long) emit(ks, now, n, 'Warning', 'DrainThresholdExceeded', text, 'machineconfigcontroller-draincontroller');
  }
  if (refused && !u.failed && now - u.drain >= HOUR) {
    u.failed = true;
    const why = `failed to drain node: ${name} after 1 hour. Please see machine-config-controller logs for more information`;
    setNote(n, 'reason', why);
    setNote(n, 'state', 'Degraded');
    emit(ks, now, n, 'Warning', 'FailedToDrain', why, DAEMON);
  }
  return !pods.length;
}

const conditionOf = (n: KObj, type: string): J => n.status.conditions.find((c: J) => c.type === type);

function shutDown(ks: KubeState, n: KObj, now: number): void {
  Object.assign(conditionOf(n, 'Ready'), { status: 'False', reason: 'KubeletNotReady', message: 'node is shutting down', lastTransitionTime: iso(now), lastHeartbeatTime: iso(now) });
  for (const p of listObjs(ks, 'Pod').filter((x) => x.spec.nodeName === n.metadata.name)) {
    for (const c of p.spec.containers ?? []) killContainer(ks, p, c.name, now);
    for (const c of (p.status?.conditions ?? []) as J[]) if (c.type === 'Ready' || c.type === 'ContainersReady') Object.assign(c, { status: 'False', lastTransitionTime: iso(now) });
  }
  emit(ks, now, n, 'Normal', 'NodeNotReady', `Node ${n.metadata.name} status is now: NodeNotReady`, 'kubelet');
}

/** The node is back: with the operating system and the kubelet of its new config. */
export function setNodeRelease(host: SimState, ks: KubeState, n: KObj, version: string, now: number): void {
  const r = releaseOf(version);
  if (!r) return;
  Object.assign(n.status.nodeInfo, { containerRuntimeVersion: r.crio, kernelVersion: r.kernel, kubeProxyVersion: r.k8s, kubeletVersion: r.k8s, osImage: `Red Hat Enterprise Linux CoreOS ${r.coreos} (Plow)` });
  if (!ks.nodeFs?.[n.metadata.name]) return;
  const v = vfsOf(nodeRoot(host, ks, n.metadata.name, now), now);
  for (const [f, text] of Object.entries(coreosRelease(ks, n.metadata.name))) v.writeFile(`/etc/${f}`, text);
}

function step(host: SimState, ks: KubeState, n: KObj, now: number): void {
  const mco = ks.openshift!.mco!;
  const name = n.metadata.name;
  // Several phases can end between two looks at the cluster (a long sleep).
  for (let u = mco.nodes[name]; u; u = mco.nodes[name]) {
    const from = configOf(ks, note(n, 'currentConfig'));
    const to = configOf(ks, u.target);
    if (u.phase === 'drain') {
      if (!drain(ks, n, u, now)) return;
      setNote(n, 'lastAppliedDrain', `drain-${u.target}`);
      setNote(n, 'state', 'Working');
      setNote(n, 'reason', '');
      if (versionOf(from) !== versionOf(to)) emit(ks, now, n, 'Normal', 'InClusterUpgrade', `Updating from oscontainer ${to?.spec?.osImageURL}`, DAEMON);
      mcc(ks, now, 'I', 'drain_controller.go:190', `node ${name}: operation successful; applying completion annotation`);
      Object.assign(u, { phase: 'apply', since: now });
      delete u.failed;
      delete u.refused;
      return;
    }
    if (u.phase === 'apply') {
      const end = u.since + (u.quick ? TIMES.quick : versionOf(from) !== versionOf(to) ? TIMES.os : TIMES.files);
      if (now < end) return;
      writeConfig(host, ks, name, from?.spec?.config, to?.spec?.config, end);
      if (u.quick) {
        emit(ks, end, n, 'Normal', 'SkipReboot', 'Config changes do not require reboot.', DAEMON);
        finish(ks, n, u, end);
        continue;
      }
      if (versionOf(from) !== versionOf(to)) emit(ks, end, n, 'Normal', 'OSUpgradeApplied', `OS upgrade applied; new MachineConfig (${u.target}) has new OS image (${to?.spec?.osImageURL})`, DAEMON);
      emit(ks, end, n, 'Normal', 'Reboot', `Node will reboot into config ${u.target}`, DAEMON);
      mcd(ks, end, name, 'update.go:3408', `initiating reboot: Node will reboot into config ${u.target}`);
      shutDown(ks, n, end);
      Object.assign(u, { phase: 'reboot', since: end });
      continue;
    }
    if (u.phase === 'reboot') {
      const end = u.since + TIMES.reboot;
      if (now < end) return;
      setNodeRelease(host, ks, n, versionOf(to), end);
      emit(ks, end, n, 'Normal', 'Starting', 'Starting kubelet.', 'kubelet');
      emit(ks, end, n, 'Warning', 'Rebooted', `Node ${name} has been rebooted, boot id: ${n.metadata.uid.slice(0, 24)}${String(end).slice(-12)}`, 'kubelet');
      Object.assign(conditionOf(n, 'Ready'), { status: 'True', reason: 'KubeletReady', message: 'kubelet is posting ready status', lastTransitionTime: iso(end), lastHeartbeatTime: iso(end) });
      emit(ks, end, n, 'Normal', 'NodeReady', `Node ${name} status is now: NodeReady`, 'kubelet');
      Object.assign(u, { phase: 'start', since: end });
      continue;
    }
    if (now < u.since + TIMES.start) return;
    finish(ks, n, u, u.since + TIMES.start);
  }
}

function finish(ks: KubeState, n: KObj, u: NodeUpdate, at: number): void {
  delete ks.openshift!.mco!.nodes[n.metadata.name];
  setNote(n, 'currentConfig', u.target);
  setNote(n, 'desiredConfig', u.target);
  setNote(n, 'state', 'Done');
  setNote(n, 'reason', '');
  emit(ks, at, n, 'Normal', 'NodeDone', `Setting node ${n.metadata.name}, currentConfig ${u.target} to Done`, DAEMON);
  if (u.quick) return bump(ks, n);
  setNote(n, 'desiredDrain', `uncordon-${u.target}`);
  setNote(n, 'lastAppliedDrain', `uncordon-${u.target}`);
  cordon(ks, n, false, at);
  emit(ks, at, n, 'Normal', 'Uncordon', `Update completed for config ${u.target} and node has been uncordoned`, DAEMON);
  mcc(ks, at, 'I', 'drain_controller.go:190', `node ${n.metadata.name}: uncordoning`);
}

function lookForDrift(ks: KubeState, n: KObj, now: number): void {
  const name = n.metadata.name;
  const current = note(n, 'currentConfig');
  const why = drifted(ks, name, configOf(ks, current)?.spec?.config, now);
  const text = why ? `unexpected on-disk state validating against ${current}: ${why}` : '';
  if (text === note(n, 'reason')) return;
  if (text) {
    emit(ks, now, n, 'Warning', 'ConfigDriftDetected', text, DAEMON);
    mcd(ks, now, name, 'config_drift_monitor.go:215', `Marking Degraded due to: ${text}`);
  }
  setNote(n, 'reason', text);
  setNote(n, 'state', text ? 'Degraded' : 'Done');
}

// ------------------------------------------------------------------ pools

const unavailable = (ks: KubeState, n: KObj) => !nodeReady(n) || !!n.spec.unschedulable || !!ks.openshift!.mco!.nodes[n.metadata.name] || note(n, 'state') !== 'Done';

export interface PoolCount {
  machines: number;
  updated: number;
  ready: number;
  unavailable: number;
  degraded: number;
}

export function count(ks: KubeState, pool: KObj): PoolCount {
  const target = pool.spec.configuration?.name;
  const nodes = nodesOfPool(ks, pool);
  const done = nodes.filter((n) => note(n, 'currentConfig') === target && note(n, 'desiredConfig') === target && note(n, 'state') === 'Done');
  return { machines: nodes.length, updated: done.length, ready: done.filter((n) => !unavailable(ks, n)).length, unavailable: nodes.filter((n) => unavailable(ks, n)).length, degraded: nodes.filter((n) => note(n, 'state') === 'Degraded').length };
}

function poolStatus(ks: KubeState, pool: KObj, now: number): void {
  const name = pool.metadata.name;
  const target = pool.spec.configuration?.name;
  const c = count(ks, pool);
  Object.assign((pool.status ??= {}), { degradedMachineCount: c.degraded, machineCount: c.machines, observedGeneration: pool.metadata.generation ?? 1, readyMachineCount: c.ready, unavailableMachineCount: c.unavailable, updatedMachineCount: c.updated });
  const updated = c.updated === c.machines && c.ready === c.updated && !c.unavailable;
  const was = (pool.status.conditions ?? []).find((x: J) => x.type === 'Updated')?.status;
  if (updated) {
    if (was !== 'True') emit(ks, now, pool, 'Normal', 'Completed', `Pool ${name} has completed update to MachineConfig ${target}`, 'machineconfigcontroller-nodecontroller');
    pool.status.configuration = structuredClone(pool.spec.configuration);
    setCondition(pool, now, 'Updated', true, '', `All nodes are updated with MachineConfig ${target}`);
    setCondition(pool, now, 'Updating', false);
  } else {
    setCondition(pool, now, 'Updated', false);
    if (pool.spec.paused) setCondition(pool, now, 'Updating', false, '', `Pool is paused; will not update to MachineConfig ${target}`);
    else {
      const old = (pool.status.conditions ?? []).find((x: J) => x.type === 'Updating');
      const text = `All nodes are updating to MachineConfig ${target}`;
      if (old?.message !== text && c.updated < c.machines) emit(ks, now, pool, 'Normal', 'Updating', `Pool ${name} now targeting MachineConfig ${target}`, 'machineconfigcontroller-nodecontroller');
      setCondition(pool, now, 'Updating', true, '', text);
    }
  }
  const sick = nodesOfPool(ks, pool).filter((n) => note(n, 'state') === 'Degraded');
  setCondition(pool, now, 'NodeDegraded', !!sick.length, sick.length ? `${sick.length} nodes are reporting degraded status on sync` : '', sick.map((n) => `Node ${n.metadata.name} is reporting: ${quoted(note(n, 'reason'))}`).join(', '));
  const render = (pool.status.conditions as J[]).find((x) => x.type === 'RenderDegraded')?.status === 'True';
  setCondition(pool, now, 'Degraded', render || !!sick.length);
}

const isDegraded = (p: KObj) => (p.status?.conditions ?? []).some((c: J) => c.type === 'Degraded' && c.status === 'True');

/** `spec.unschedulable` set by itself (the console's button, a patch) gets its taint from the node controller. */
function taints(ks: KubeState, now: number): void {
  for (const n of listObjs(ks, 'Node')) {
    const has = (n.spec.taints ?? []).some((t: J) => t.key === 'node.kubernetes.io/unschedulable');
    if (has !== !!n.spec.unschedulable) cordon(ks, n, !!n.spec.unschedulable, now);
  }
}

/** One look at the pools and their nodes. */
export function machineConfigController(host: SimState, ks: KubeState, now: number): void {
  taints(ks, now);
  const pools = listObjs(ks, 'MachineConfigPool');
  for (const pool of pools) {
    render(ks, pool, now);
    const target = pool.spec.configuration?.name;
    if (!target) continue;
    const nodes = nodesOfPool(ks, pool);
    for (const n of nodes) {
      if (!note(n, 'currentConfig')) {
        for (const k of ['currentConfig', 'desiredConfig']) setNote(n, k, target);
        setNote(n, 'state', 'Done');
        setNote(n, 'reason', '');
      }
      step(host, ks, n, now);
      if (!ks.openshift!.mco!.nodes[n.metadata.name]) lookForDrift(ks, n, now);
    }
    if (!pool.spec.paused) {
      const room = intOrPercent(pool.spec.maxUnavailable ?? 1, nodes.length, false, '1') || 1;
      let left = room - nodes.filter((n) => unavailable(ks, n)).length;
      for (const n of nodes) {
        if (left <= 0) break;
        if (note(n, 'currentConfig') === target || unavailable(ks, n)) continue;
        begin(ks, pool, n, target, now);
        left--;
      }
    }
    poolStatus(ks, pool, now);
  }
  const bad = pools.some(isDegraded);
  operatorStatus(ks, now, 'machine-config', 'Upgradeable', !bad, bad ? 'DegradedPool' : 'AsExpected', bad ? 'One or more machine config pools are degraded, please see `oc get mcp` for further details and resolve before upgrading' : '');
  const master = pools.find((p) => p.metadata.name === 'master');
  const broken = !!master && isDegraded(master);
  operatorStatus(ks, now, 'machine-config', 'Degraded', broken, broken ? 'RequiredPoolsFailed' : 'AsExpected', broken ? `Failed to resync ${ks.openshift!.mco!.version} because: error during syncRequiredMachineConfigPools: [error required MachineConfigPool master is not ready, retrying. Status: (pool degraded: true total: ${master.status.machineCount}, ready ${master.status.readyMachineCount}, updated: ${master.status.updatedMachineCount}, unavailable: ${master.status.unavailableMachineCount})]` : '');
}
