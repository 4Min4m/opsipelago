/**
 * The File Integrity Operator: an AIDE pod on every node remembers checksums of the node's files, compares them every
 * `gracePeriod` seconds, and one FileIntegrityNodeStatus per node says what it found.
 */
import { emit, getObj, iso, listObjs, matches, newMeta, ownerRef, putObj, removeObj, uid } from '../../kube/cluster';
import { registerKind } from '../../kube/extensions';
import { nodeRoot } from '../../kube/nodefs';
import type { J, KObj, KubeState } from '../../kube/types';
import type { SimState } from '../../state';
import type { DirNode, FsNode } from '../../vfs/types';
import { kind } from '../kinds';
import { podLog } from './operators';
import { note } from './pools';

const GROUP = 'fileintegrity.openshift.io';
const FI = kind('FileIntegrity', 'fileintegrities', GROUP, true, [], 'fileintegrity', 'v1alpha1');
const STATUS = kind('FileIntegrityNodeStatus', 'fileintegritynodestatuses', GROUP, true, [], 'fileintegritynodestatus', 'v1alpha1');
const REINIT = 'file-integrity.openshift.io/re-init';
const IMAGE = 'registry.redhat.io/compliance/openshift-file-integrity-rhel8-operator:v1.4.0';

/** What the default AIDE configuration looks at, and what it leaves out because it changes by itself. */
const WATCHED = ['/etc', '/root', '/usr/local/bin'];
const IGNORED = [/^\/etc\/kubernetes\/(static-pod-resources|manifests)/, /^\/etc\/(mtab|\.updated|resolv\.conf)$/, /^\/etc\/cni\/multus/, /^\/etc\/machine-config-daemon/];

function sums(root: DirNode): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (path: string, node: FsNode) => {
    if (IGNORED.some((r) => r.test(path))) return;
    if (node.type === 'dir') for (const [n, c] of Object.entries(node.children)) walk(`${path}/${n}`, c);
    else if (node.type === 'file') out[path] = uid(`${node.mode} ${node.content}`);
  };
  for (const w of WATCHED) {
    const node = w.split('/').slice(1).reduce<FsNode | undefined>((d, k) => (d?.type === 'dir' ? d.children[k] : undefined), root);
    if (node) walk(w, node);
  }
  return out;
}

const compare = (was: Record<string, string>, is: Record<string, string>) => ({
  added: Object.keys(is).filter((p) => !(p in was)).sort(),
  removed: Object.keys(was).filter((p) => !(p in is)).sort(),
  changed: Object.keys(is).filter((p) => p in was && was[p] !== is[p]).sort(),
});

function report(now: number, total: number, d: ReturnType<typeof compare>): string {
  const at = iso(now).replace('T', ' ').replace('Z', ' +0000');
  const part = (title: string, word: string, files: string[]) => (files.length ? `\n---------------------------------------------------\n${title}:\n---------------------------------------------------\n\n${files.map((f) => `${word}: /hostroot${f}`).join('\n')}\n` : '');
  return `Start timestamp: ${at} (AIDE 0.16)\nAIDE found differences between database and filesystem!!\n\nSummary:\n  Total number of entries:\t${total}\n  Added entries:\t\t${d.added.length}\n  Removed entries:\t\t${d.removed.length}\n  Changed entries:\t\t${d.changed.length}\n${part('Added entries', 'added', d.added)}${part('Removed entries', 'removed', d.removed)}${part('Changed entries', 'changed', d.changed)}`;
}

function daemonSet(ks: KubeState, fi: KObj, now: number): void {
  const name = `aide-${fi.metadata.name}`;
  const ds: KObj = {
    apiVersion: 'apps/v1',
    kind: 'DaemonSet',
    metadata: newMeta(ks, now, name, fi.metadata.namespace, { generation: 1, labels: { app: name }, ownerReferences: [ownerRef(fi)] }),
    spec: {
      revisionHistoryLimit: 10,
      selector: { matchLabels: { app: name } },
      updateStrategy: { type: 'RollingUpdate', rollingUpdate: { maxUnavailable: 1 } },
      template: {
        metadata: { labels: { app: name, 'file-integrity.openshift.io/pod': '' } },
        spec: { nodeSelector: fi.spec?.nodeSelector ?? {}, tolerations: fi.spec?.tolerations ?? [{ effect: 'NoSchedule', key: 'node-role.kubernetes.io/master', operator: 'Exists' }], restartPolicy: 'Always', terminationGracePeriodSeconds: 10, dnsPolicy: 'ClusterFirst', schedulerName: 'default-scheduler', securityContext: {}, serviceAccountName: 'default', serviceAccount: 'default', containers: [{ name: 'daemon', image: IMAGE, imagePullPolicy: 'IfNotPresent', args: ['daemon'], resources: { requests: { cpu: '10m', memory: '20Mi' } }, terminationMessagePath: '/dev/termination-log', terminationMessagePolicy: 'File' }] },
      },
    },
    status: {},
  };
  // The operator's own account may run privileged pods; the scan's pods are made with it.
  ks.images[IMAGE] ??= { process: '/usr/local/bin/file-integrity-operator', logs: [], memMi: 30, cpuM: 4 };
  ks.images[`${IMAGE}-daemon`] = { process: '/usr/local/bin/file-integrity-operator daemon', logs: [], memMi: 60, cpuM: 8 };
  ds.spec.template.spec.containers[0].image = `${IMAGE}-daemon`;
  putObj(ks, ds);
}

const installedIn = (ks: KubeState, ns: string) => listObjs(ks, 'ClusterServiceVersion', ns).some((c) => c.metadata.name.startsWith('file-integrity-operator.') && ['Succeeded', 'Replacing'].includes(c.status?.phase));

function setPhase(ks: KubeState, fi: KObj, phase: string, now: number): void {
  if (fi.status?.phase === phase) return;
  fi.status = { phase };
  emit(ks, now, fi, 'Normal', 'FileIntegrityStatus', phase, 'statusctrl');
}

export function integrityController(host: SimState, ks: KubeState, now: number): void {
  if (!(ks.crds ?? []).includes(FI.crd)) return;
  const all = (ks.openshift!.integrity ??= {});
  const scans = listObjs(ks, 'FileIntegrity');
  for (const name of Object.keys(all)) if (!scans.some((s) => s.metadata.uid === name)) delete all[name];
  for (const s of listObjs(ks, 'FileIntegrityNodeStatus')) if (!scans.some((x) => x.metadata.name === s.metadata.ownerReferences?.[0]?.name && x.metadata.namespace === s.metadata.namespace)) removeObj(ks, s);
  for (const d of listObjs(ks, 'DaemonSet')) if (d.metadata.ownerReferences?.[0]?.kind === 'FileIntegrity' && !scans.some((x) => x.metadata.uid === d.metadata.ownerReferences![0].uid)) removeObj(ks, d);
  for (const fi of scans) {
    const ns = fi.metadata.namespace!;
    if (!installedIn(ks, ns)) continue;
    const st = (all[fi.metadata.uid] ??= { since: now, nodes: {} });
    const dsName = `aide-${fi.metadata.name}`;
    if (!getObj(ks, 'DaemonSet', ns, dsName)) {
      setPhase(ks, fi, 'Pending', now);
      daemonSet(ks, fi, now);
      continue;
    }
    if (fi.metadata.annotations?.[REINIT] !== undefined) {
      delete fi.metadata.annotations[REINIT];
      st.nodes = {};
      st.since = now;
      for (const p of listObjs(ks, 'Pod', ns)) if (p.metadata.labels?.app === dsName) say(ks, fi, p.spec.nodeName, now, 'initializing AIDE db');
    }
    const pods = listObjs(ks, 'Pod', ns).filter((p) => matches(p.metadata.labels, { matchLabels: { app: dsName } }) && p.status?.phase === 'Running');
    const nodes = pods.map((p) => p.spec.nodeName as string);
    for (const n of Object.keys(st.nodes)) if (!getObj(ks, 'Node', undefined, n)) delete st.nodes[n];
    const grace = Math.max(10, Number(fi.spec?.config?.gracePeriod ?? 900)) * 1000;
    for (const pod of pods) {
      const node = pod.spec.nodeName as string;
      const config = note(getObj(ks, 'Node', undefined, node)!, 'currentConfig');
      // A node the Machine Config Operator changes is left alone, then recorded anew.
      if (ks.openshift!.mco?.nodes[node]) continue;
      const have = st.nodes[node];
      if (!have || have.config !== config) {
        const started = Math.max(st.since, parseTime(pod));
        if (!have && now - started < 20_000) continue;
        st.nodes[node] = { base: sums(nodeRoot(host, ks, node, now)), config, last: now - grace + 15_000 };
        if (!have) say(ks, fi, node, started, 'Starting the AIDE runner daemon');
        say(ks, fi, node, have ? now : started, 'initializing AIDE db');
        say(ks, fi, node, now, 'initialization finished');
        continue;
      }
      if (now - have.last < grace) continue;
      have.last = now;
      check(ks, fi, node, have.base, sums(nodeRoot(host, ks, node, now)), now);
    }
    setPhase(ks, fi, nodes.length && nodes.every((n) => st.nodes[n]) ? 'Active' : 'Initializing', now);
  }
}

const say = (ks: KubeState, fi: KObj, node: string, now: number, text: string) => podLog(ks, fi.metadata.namespace!, `aide-${fi.metadata.name}`, now, `${iso(now)}: ${text}`, node);
const parseTime = (pod: KObj) => Date.parse(pod.status?.startTime ?? pod.metadata.creationTimestamp);

function check(ks: KubeState, fi: KObj, node: string, was: Record<string, string>, is: Record<string, string>, now: number): void {
  const ns = fi.metadata.namespace!;
  const name = `${fi.metadata.name}-${node}`;
  const d = compare(was, is);
  const n = d.added.length + d.changed.length + d.removed.length;
  say(ks, fi, node, now, 'running aide check');
  // AIDE's exit code: 1 added + 2 removed + 4 changed.
  if (n) say(ks, fi, node, now, `aide check returned status ${(d.added.length ? 1 : 0) + (d.removed.length ? 2 : 0) + (d.changed.length ? 4 : 0)}`);
  let s = getObj(ks, 'FileIntegrityNodeStatus', ns, name);
  if (!s) {
    s = { apiVersion: `${GROUP}/v1alpha1`, kind: 'FileIntegrityNodeStatus', metadata: newMeta(ks, now, name, ns, { labels: { 'file-integrity.openshift.io/node': node, 'file-integrity.openshift.io/owner': fi.metadata.name }, ownerReferences: [ownerRef(fi)] }), lastResult: {}, nodeName: node, results: [] };
    putObj(ks, s);
  }
  const cm = `aide-${fi.metadata.name}-${node}-failed`;
  const result: J = { condition: n ? 'Failed' : 'Succeeded', lastProbeTime: iso(now) };
  const old = s.lastResult ?? {};
  if (n) {
    Object.assign(result, { filesAdded: d.added.length || undefined, filesChanged: d.changed.length || undefined, filesRemoved: d.removed.length || undefined, resultConfigMapName: cm, resultConfigMapNamespace: ns });
    for (const k of Object.keys(result)) if (result[k] === undefined) delete result[k];
    const text = report(now, Object.keys(is).length, d);
    const have = getObj(ks, 'ConfigMap', ns, cm);
    const annotations = { 'file-integrity.openshift.io/files-added': String(d.added.length), 'file-integrity.openshift.io/files-changed': String(d.changed.length), 'file-integrity.openshift.io/files-removed': String(d.removed.length) };
    if (have) {
      have.data = { integritylog: text };
      have.metadata.annotations = annotations;
    } else putObj(ks, { apiVersion: 'v1', kind: 'ConfigMap', metadata: newMeta(ks, now, cm, ns, { annotations, labels: { 'file-integrity.openshift.io/node': node, 'file-integrity.openshift.io/owner': fi.metadata.name, 'file-integrity.openshift.io/result-log': '' } }), data: { integritylog: text } } as KObj);
  }
  const same = old.condition === result.condition && old.filesAdded === result.filesAdded && old.filesChanged === result.filesChanged && old.filesRemoved === result.filesRemoved;
  if (!same) emit(ks, now, fi, n ? 'Warning' : 'Normal', 'NodeIntegrityStatus', n ? `node ${node} has changed! a:${d.added.length},c:${d.changed.length},r:${d.removed.length} log:${ns}/${cm}` : `no changes to node ${node}`, 'configmapctrl');
  s.lastResult = result;
  s.results = [...(s.results ?? []).filter((r: J) => r.condition !== result.condition), result];
}

export function registerIntegrityKinds(): void {
  registerKind({
    info: FI,
    validate: (o) => {
      o.spec ??= {};
      const c = (o.spec.config ??= {});
      c.gracePeriod ??= 900;
      c.maxBackups ??= 5;
      return c.gracePeriod < 10 ? [`spec.config.gracePeriod: Invalid value: ${c.gracePeriod}: spec.config.gracePeriod in body should be greater than or equal to 10`] : c.name ? ['spec.config.name: opsipelago: an own AIDE configuration is not simulated'] : [];
    },
    columns: (objs, age) => ({ head: ['NAME', 'AGE'], rows: objs.map((o) => ({ obj: o, cells: [o.metadata.name, age(o)] })) }),
  });
  registerKind({ info: STATUS, columns: (objs) => ({ head: ['NAME', 'NODE', 'STATUS'], rows: objs.map((o) => ({ obj: o, cells: [o.metadata.name, o.nodeName, o.lastResult?.condition ?? ''] })) }) });
}
