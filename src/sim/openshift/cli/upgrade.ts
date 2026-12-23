/** `oc adm upgrade` (what is on offer, starting and cancelling an update, the channel, its status) and `oc adm wait-for-stable-cluster`. */
import { authorize, KubectlError, parseFlags, type Flags, type KCtx } from '../../kube/cli/common';
import { goDuration } from '../../kube/chaos';
import { bump, getObj, infoOf, iso, listObjs, parseIso } from '../../kube/cluster';
import { advance } from '../../kube/controllers';
import type { J, KObj, KubeState } from '../../kube/types';
import { condition, isTrue } from '../admin/operators';
import { nodeReady, nodesOfPool, note } from '../admin/pools';
import { versionOf } from '../admin/machineconfig';
import { clusterVersion, operatorVersion, versionController } from '../admin/upgrade';
import { newest } from '../admin/versions';

const indent = (s: string) => s.replace(/\n/g, '\n  ');

/** Columns padded to the widest cell plus `pad` (Go's tabwriter with spaces). */
function columns(rows: string[][], pad = 3, min = 0): string {
  const w = rows[0].map((_, i) => Math.max(min, ...rows.map((r) => r[i].length + pad)));
  return rows.map((r) => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(w[i]))).join('')).map((l) => l + '\n').join('');
}

export function upgrade(k: KCtx, argv: string[]): number {
  if (argv[0] === 'channel') return channel(k, argv.slice(1));
  if (argv[0] === 'status') return status(k, argv.slice(1));
  if (['recommend', 'rollback', 'accept'].includes(argv[0])) throw new KubectlError(`opsipelago: 'oc adm upgrade ${argv[0]}' is real, but not simulated yet (oc adm upgrade, oc adm upgrade channel and oc adm upgrade status are)`);
  const f = parseFlags('upgrade', argv, { bool: ['to-latest', 'clear', 'force', 'allow-explicit-upgrade', 'allow-upgrade-with-warnings', 'allow-not-recommended', 'include-not-recommended'], value: ['to', 'to-image', 'to-multi-arch'] });
  const to = f.flags.to as string | undefined;
  const image = f.flags['to-image'] as string | undefined;
  if (f.args.length) throw new KubectlError(`error: unknown command "${f.args[0]}" for "oc adm upgrade"`);
  if ([f.flags.clear, to || image, f.flags['to-latest']].filter(Boolean).length > 1 || (to && image)) throw new KubectlError('error: only one of --to, --to-image, --to-latest or --clear may be provided');
  authorize(k, 'get', infoOf('ClusterVersion'), undefined, 'version');
  const cv = clusterVersion(k.ks);
  if (!cv) throw new KubectlError('error: no cluster version information available - you must be connected to an OpenShift version 4 server to fetch the current version');
  const patch = (want: J | null) => {
    authorize(k, 'patch', infoOf('ClusterVersion'), undefined, 'version');
    if (want) cv.spec.desiredUpdate = want;
    else delete cv.spec.desiredUpdate;
    cv.metadata.generation = (cv.metadata.generation ?? 1) + 1;
    bump(k.ks, cv);
    versionController(k.ks, k.now);
  };
  if (f.flags.clear) {
    const want = cv.spec.desiredUpdate;
    if (!want) {
      k.out('info: No update in progress\n');
      return 0;
    }
    const now = cv.status.desired.version;
    patch(null);
    k.out(want.version && want.version !== now ? `Cancelled requested upgrade to ${want.version}\n` : `Cleared the update field, still at ${now}\n`);
    return 0;
  }
  if (!to && !image && !f.flags['to-latest']) return view(k, cv, !!f.flags['include-not-recommended'] || !!f.flags['allow-not-recommended']);
  return start(k, cv, f, to, image, patch);
}

function start(k: KCtx, cv: KObj, f: Flags, to: string | undefined, image: string | undefined, patch: (want: J) => void): number {
  const at = cv.status.desired;
  if (to && to === at.version) return (k.out(`info: Cluster is already at version ${to}\n`), 0);
  if (image && image === at.image) return (k.out(`info: Cluster is already at ${image}\n`), 0);
  const match = (r: J) => (to ? r.version === to : image ? r.image === image : false);
  const available: J[] = cv.status.availableUpdates ?? [];
  const conditional: J[] = cv.status.conditionalUpdates ?? [];
  const lax = !!f.flags['allow-not-recommended'];
  let update: J | undefined = f.flags['to-latest'] ? undefined : available.find(match);
  const accepted = (c: J) => k.err(`warning: with --allow-not-recommended you have accepted the risks with ${c.release.version} and bypassed Recommended=False ${c.conditions[0].reason}: ${c.conditions[0].message}\n`);
  if (!update && !f.flags['to-latest']) {
    const c = conditional.find((x) => match(x.release));
    if (c && !lax) throw new KubectlError(`error: the update ${c.release.version} is not one of the recommended updates, but is available as a conditional update. To accept the Recommended=False risk and to proceed with update use --allow-not-recommended.\n  Reason: ${c.conditions[0].reason}\n  Message: ${indent(c.conditions[0].message)}\n`);
    if (c) {
      update = c.release;
      accepted(c);
    }
  }
  const targets = [...available, ...(lax ? conditional.map((c) => c.release) : [])].sort((a, b) => newest(a.version, b.version));
  if (f.flags['to-latest'] && targets.length) {
    update = targets[0];
    const c = conditional.find((x) => x.release.version === update!.version);
    if (c) accepted(c);
  }
  if (!update) {
    if (image && f.flags['allow-explicit-upgrade']) throw new KubectlError('opsipelago: release images outside the channel are not simulated; use --to with a version oc adm upgrade lists');
    const r = condition(cv, 'RetrievedUpdates');
    const next = `${image ? '--allow-explicit-upgrade' : '--to-image'} to continue with ${f.flags['to-latest'] ? 'an' : 'the'} update`;
    if (r?.status !== 'True') throw new KubectlError(`error: cannot refresh available updates:\n  Reason: ${r?.reason}\n  Message: ${indent(r?.message ?? '')}\n\nspecify ${next}.`);
    if (!targets.length && lax) throw new KubectlError(`error: no recommended or conditional updates, specify ${next} or wait for new updates to be available.`);
    if (!targets.length && f.flags['to-latest']) return (k.out(`info: Cluster is already at the latest available version ${at.version}\n`), 0);
    if (!targets.length) throw new KubectlError(`error: no recommended updates, specify ${next} or wait for new updates to be available.`);
    throw new KubectlError(`error: the update is not one of the possible targets: ${targets.map((t) => t.version).join(', ')}. specify ${next}.`);
  }
  if (f.flags.force) k.err('warning: --force overrides cluster verification of your supplied release image and waives any update precondition failures. Only use this if you are testing unsigned release images or you are working around a known bug in the cluster-version operator and you have verified the authenticity of the provided image yourself.\n');
  const why = trouble(cv);
  if (why) {
    if (!f.flags['allow-upgrade-with-warnings']) throw new KubectlError(`error: ${why}\n\nIf you want to upgrade anyway, use --allow-upgrade-with-warnings.`);
    k.err(`warning: --allow-upgrade-with-warnings is bypassing: ${why}\n`);
  }
  if (k.ks.openshift!.update) throw new KubectlError(`opsipelago: changing the target of a running update is not simulated; the cluster is on its way to ${at.version}`);
  patch({ architecture: '', force: !!f.flags.force, image: update.image, version: update.version });
  k.out(`Requested update to ${update.version}\n`);
  return 0;
}

/** Why an update should not start now: the cluster fails, or it is updating. */
function trouble(cv: KObj): string | undefined {
  const all: string[] = [];
  const failing = condition(cv, 'Failing');
  const progressing = condition(cv, 'Progressing');
  if (failing?.status === 'True') all.push(`the cluster is experiencing an error reconciling "${cv.status.desired.version}":\n\n  Reason: ${failing.reason}\n  Message: ${indent(failing.message)}`);
  if (progressing?.status === 'True') all.push(`the cluster is already upgrading:\n\n  Reason: ${progressing.reason}\n  Message: ${indent(progressing.message)}`);
  return all.join('\n\n') || undefined;
}

function view(k: KCtx, cv: KObj, all: boolean): number {
  const failing = condition(cv, 'Failing');
  const progressing = condition(cv, 'Progressing')!;
  if (failing?.status === 'True') k.out(`Failing=True:\n\n  Reason: ${failing.reason}\n  Message: ${indent(failing.message)}\n\n`);
  k.out(progressing.status === 'True' ? `info: An upgrade is in progress. ${progressing.message}\n` : `${progressing.message}\n`);
  k.out('\n');
  const up = condition(cv, 'Upgradeable');
  if (up?.status === 'False') k.out(`Upgradeable=False\n\n  Reason: ${up.reason}\n  Message: ${indent(up.message)}\n\n`);
  const accepted = condition(cv, 'ReleaseAccepted');
  if (accepted && accepted.status !== 'True') k.out(`ReleaseAccepted=${accepted.status}\n\n  Reason: ${accepted.reason}\n  Message: ${indent(accepted.message)}\n\n`);
  k.out('Upstream is unset, so the cluster will use an appropriate default.\n');
  const channels: string[] = cv.status.desired.channels ?? [];
  if (cv.spec.channel) k.out(`Channel: ${cv.spec.channel}${channels.length ? ` (available channels: ${channels.join(', ')})` : ''}\n`);
  const r = condition(cv, 'RetrievedUpdates');
  if (r?.status === 'False') {
    k.err(`warning: Cannot display available updates:\n  Reason: ${r.reason}\n  Message: ${indent(r.message)}\n\n`);
    return 0;
  }
  const updates: J[] = [...(cv.status.availableUpdates ?? [])].sort((a, b) => newest(a.version, b.version));
  if (updates.length) k.out(`\nRecommended updates:\n\n${columns([['  VERSION', 'IMAGE'], ...updates.map((u) => [`  ${u.version}`, u.image])], 1, 14)}`);
  else k.out('No updates available. You may still upgrade to a specific release image with --to-image or wait for new updates to be available.\n');
  const conditional: J[] = cv.status.conditionalUpdates ?? [];
  if (all) {
    if (!conditional.length) k.out('\nNo updates which are not recommended based on your cluster configuration are available.\n');
    else k.out('\nUpdates with known issues:\n' + conditional.map((c) => `\n  Version: ${c.release.version}\n  Image: ${c.release.image}\n  Reason: ${c.conditions[0].reason}\n  Message: ${indent(c.conditions[0].message)}\n`).join(''));
  } else if (conditional.length) k.out('\nAdditional updates which are not recommended for your cluster configuration are available, to view those re-run the command with --include-not-recommended.\n');
  return 0;
}

function channel(k: KCtx, argv: string[]): number {
  const f = parseFlags('upgrade channel', argv, { bool: ['allow-explicit-channel'] });
  if (f.args.length > 1) throw new KubectlError(`error: multiple positional arguments given\nSee 'oc adm upgrade channel -h' for help and examples`);
  authorize(k, 'get', infoOf('ClusterVersion'), undefined, 'version');
  const cv = clusterVersion(k.ks)!;
  const want = f.args[0] ?? '';
  const has: string = cv.spec.channel ?? '';
  if (want === has) {
    k.out(want ? `info: Cluster is already in ${want} (no change)\n` : 'info: Cluster channel is already clear (no change)\n');
    return 0;
  }
  const known: string[] = cv.status.desired.channels ?? [];
  if (!f.flags['allow-explicit-channel']) {
    if (want && known.length && !known.includes(want)) throw new KubectlError(`error: the requested channel "${want}" is not one of the available channels (${known.join(', ')}), you must pass --allow-explicit-channel to continue`);
    if (!want && known.length) k.err(`warning: Clearing channel "${has}"; cluster will no longer request available update recommendations.\n`);
  }
  authorize(k, 'patch', infoOf('ClusterVersion'), undefined, 'version');
  if (want) cv.spec.channel = want;
  else delete cv.spec.channel;
  bump(k.ks, cv);
  versionController(k.ks, k.now);
  return 0;
}

// ------------------------------------------------------------------ status

/** "1h12m", "6s", "43m": how `status` writes a duration (seconds only under ten minutes). */
function short(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(s / 60);
  if (s < 60) return `${s}s`;
  if (m < 10) return s % 60 ? `${m}m${s % 60}s` : `${m}m`;
  return m < 60 ? `${m}m` : m % 60 ? `${Math.floor(m / 60)}h${m % 60}m` : `${m / 60}h`;
}

interface NodeLine {
  name: string;
  assessment: string;
  phase: string;
  version: string;
  est: string;
  message: string;
}

const ORDER = ['Degraded', 'Unavailable', 'Progressing', 'Excluded', 'Outdated', 'Completed'];
const PHASES = ['Draining', 'Updating', 'Rebooting', 'Paused', 'Pending', 'Updated'];

function nodeLines(ks: KubeState, pool: KObj): NodeLine[] {
  const target = pool.spec.configuration?.name;
  return nodesOfPool(ks, pool)
    .map((n): NodeLine => {
      const u = ks.openshift!.mco?.nodes[n.metadata.name];
      const updated = note(n, 'currentConfig') === target;
      const degraded = note(n, 'state') === 'Degraded';
      const out = !nodeReady(n) || !!n.spec.unschedulable;
      const phase = u ? ({ drain: 'Draining', apply: 'Updating', reboot: 'Rebooting', start: 'Rebooting' } as const)[u.phase] : updated ? 'Updated' : pool.spec.paused ? 'Paused' : 'Pending';
      const assessment = degraded ? 'Degraded' : u ? 'Progressing' : out ? 'Unavailable' : updated ? 'Completed' : pool.spec.paused ? 'Excluded' : 'Outdated';
      const est = degraded ? '?' : assessment === 'Progressing' ? (phase === 'Draining' ? '+10m' : '+5m') : updated || pool.spec.paused ? '-' : '?';
      return { name: n.metadata.name, assessment, phase, version: versionOf(getObj(ks, 'MachineConfig', undefined, note(n, 'currentConfig'))) || '?', est, message: degraded ? note(n, 'reason').replace(n.metadata.name, '<node>') : assessment === 'Unavailable' ? (nodeReady(n) ? 'Node is marked unschedulable' : 'Not ready') : '' };
    })
    .sort((a, b) => ORDER.indexOf(a.assessment) - ORDER.indexOf(b.assessment) || PHASES.indexOf(a.phase) - PHASES.indexOf(b.phase) || (a.name < b.name ? -1 : 1));
}

const nodeTable = (rows: NodeLine[]) => columns([['NAME', 'ASSESSMENT', 'PHASE', 'VERSION', 'EST', 'MESSAGE'], ...rows.map((n) => [n.name, n.assessment, n.phase, n.version, n.est, n.message])]);

const DOCS = 'https://docs.redhat.com/en/documentation/openshift_container_platform/4.22/html/updating_clusters/';

function status(k: KCtx, argv: string[]): number {
  const f = parseFlags('upgrade status', argv, { value: ['details'] });
  authorize(k, 'get', infoOf('ClusterVersion'), undefined, 'version');
  authorize(k, 'list', infoOf('MachineConfigPool'), undefined);
  const { ks, now } = k;
  const cv = clusterVersion(ks)!;
  const detail = f.flags.details as string | undefined;
  if (detail && !['none', 'nodes', 'health', 'all'].includes(detail)) throw new KubectlError(`error: invalid value for --details: "${detail}", must be one of [none nodes health all]`);
  const h: J = cv.status.history[0];
  const pools = listObjs(ks, 'MachineConfigPool');
  const outdated = pools.filter((p) => nodeLines(ks, p).some((n) => n.phase !== 'Updated'));
  if (h.state === 'Completed' && !outdated.length) {
    k.out('The cluster is not updating.\n');
    return 0;
  }
  const issues: { since: string; level: string; impact: string; message: string; more: string }[] = [];
  const master = pools.find((p) => p.metadata.name === 'master')!;
  const ops = listObjs(ks, 'ClusterOperator');
  k.out('= Control Plane =\n');
  if (h.state === 'Completed') k.out(`Update to ${h.version} successfully completed at ${h.completionTime} (duration: ${short(parseIso(h.completionTime) - parseIso(h.startedTime))})\n`);
  else {
    const done = ops.filter((o) => operatorVersion(o) === h.version).length;
    const working = ops.filter((o) => operatorVersion(o) !== h.version && isTrue(o, 'Progressing')).map((o) => o.metadata.name);
    const down = ops.filter((o) => condition(o, 'Available')?.status === 'False').length;
    const sick = ops.filter((o) => condition(o, 'Available')?.status !== 'False' && isTrue(o, 'Degraded')).length;
    const spent = now - parseIso(h.startedTime);
    const part = done / ops.length;
    const total = 64 * 60_000;
    const left = Math.max(0, total * 1.2 * (1 - part) - (part ? 0 : spent));
    const stalled = isTrue(cv, 'Failing');
    const estimate = stalled || spent > total * 1.6 ? `N/A; estimate duration was ${short(total)}` : left < 10 * 60_000 ? '<10m' : short(Math.round(left / 60_000) * 60_000);
    k.out(`Assessment:      ${stalled ? 'Stalled' : 'Progressing'}\nTarget Version:  ${h.version} (from ${cv.status.history[1]?.version})\n${working.length ? `Updating:        ${working.join(', ')}\n` : ''}Completion:      ${Math.floor(part * 100)}% (${done} operators updated, ${working.length} updating, ${ops.length - done - working.length} waiting)\nDuration:        ${short(spent)} (Est. Time Remaining: ${estimate})\nOperator Health: ${ops.length - down - sick} Healthy${down ? `, ${down} Unavailable` : ''}${sick ? `, ${sick} Available but degraded` : ''}\n`);
    for (const o of ops) {
      for (const [type, bad, word] of [['Available', 'False', 'unavailable'], ['Degraded', 'True', 'degraded']]) {
        const c = condition(o, type);
        if (c?.status === bad) issues.push({ since: short(now - parseIso(c.lastTransitionTime)), level: type === 'Available' ? 'Error' : 'Warning', impact: 'API Availability', message: `Cluster Operator ${o.metadata.name} is ${word} (${c.reason})`, more: c.message });
      }
    }
    if (stalled) issues.push({ since: 'now', level: 'Warning', impact: 'Update Stalled', message: `Cluster Version version is failing to proceed with the update (${condition(cv, 'Failing')!.reason})`, more: condition(cv, 'Failing')!.message });
  }
  const masters = nodeLines(ks, master);
  // Until the machine-config operator is reached, the pool still targets the old release.
  const behind = h.state !== 'Completed' && versionOf(getObj(ks, 'MachineConfig', undefined, master.spec.configuration?.name)) !== h.version;
  const wait = (rows: NodeLine[], paused: boolean) => (behind ? rows.map((n) => (n.assessment === 'Completed' ? { ...n, assessment: paused ? 'Excluded' : 'Outdated', phase: paused ? 'Paused' : 'Pending', est: paused ? '-' : '?' } : n)) : rows);
  if (!behind && masters.every((n) => n.phase === 'Updated')) k.out(`\nAll control plane nodes successfully updated to ${h.version}\n`);
  else k.out(`\nControl Plane Nodes\n${nodeTable(wait(masters, !!master.spec.paused))}`);
  const workers = pools.filter((p) => p !== master).map((p) => ({ p, rows: wait(nodeLines(ks, p), !!p.spec.paused) }));
  k.out('\n= Worker Upgrade =\n');
  k.out('\n' + columns([['WORKER POOL', 'ASSESSMENT', 'COMPLETION', 'STATUS'], ...workers.map(({ p, rows }) => {
    const n = (a: string) => rows.filter((r) => r.assessment === a).length;
    const done = rows.filter((r) => r.phase === 'Updated').length;
    const draining = rows.filter((r) => r.phase === 'Draining').length;
    const away = nodesOfPool(ks, p).filter((x) => !nodeReady(x) || x.spec.unschedulable).length;
    const verdict = !rows.length ? 'Empty' : n('Degraded') ? 'Degraded' : n('Excluded') ? 'Excluded' : done === rows.length ? 'Completed' : n('Progressing') || done ? 'Progressing' : 'Pending';
    return [p.metadata.name, verdict, rows.length ? `${Math.floor((done * 100) / rows.length)}% (${done}/${rows.length})` : '', rows.length ? `${rows.length - away} Available, ${n('Progressing')} Progressing, ${draining} Draining${n('Excluded') ? `, ${n('Excluded')} Excluded` : ''}${n('Degraded') ? `, ${n('Degraded')} Degraded` : ''}` : '0 Total'];
  })]));
  for (const { p, rows } of workers) if (rows.length && rows.some((r) => r.phase !== 'Updated')) k.out(`\nWorker Pool Nodes: ${p.metadata.name}\n${nodeTable(rows)}`);
  for (const { p, rows } of workers) {
    if (rows.some((r) => r.assessment === 'Excluded')) issues.push({ since: '-', level: 'Warning', impact: 'Update Stalled', message: `Outdated nodes in a paused pool '${p.metadata.name}' will not be updated`, more: 'Pool is paused, which stops all changes to the nodes in the pool, including updates. The nodes will not be updated until the pool is unpaused by the administrator.' });
  }
  for (const n of [masters, ...workers.map((w) => w.rows)].flat()) {
    if (n.assessment === 'Degraded') issues.unshift({ since: '-', level: 'Error', impact: 'Update Stalled', message: `Node ${n.name} is degraded`, more: n.message.replace('<node>', n.name) });
    if (n.assessment === 'Unavailable') issues.push({ since: '-', level: 'Warning', impact: 'Update Speed', message: `Node ${n.name} is unavailable`, more: n.message });
  }
  k.out('\n= Update Health =\n');
  const since = short(now - parseIso(h.startedTime));
  if (!issues.length) k.out(columns([['SINCE', 'LEVEL', 'IMPACT', 'MESSAGE'], [since, 'Info', 'None', 'Update is proceeding well']]));
  else if (detail === 'health' || detail === 'all') k.out(issues.map((i) => `Message: ${i.message}\n  Since:       ${i.since}\n  Level:       ${i.level}\n  Impact:      ${i.impact}\n  Reference:   ${DOCS}\n  Description: ${indent(i.more)}\n`).join('\n'));
  else k.out(columns([['SINCE', 'LEVEL', 'IMPACT', 'MESSAGE'], ...issues.map((i) => [i.since, i.level, i.impact, i.message])]) + '\nRun with --details=health for additional description and links to related online documentation\n');
  return 0;
}

// ------------------------------------------------------------------ waiting

const WANT: [string, string, string, string][] = [
  ['Available', 'True', 'unavailable', 'available'],
  ['Progressing', 'False', 'progressing', 'not progressing'],
  ['Degraded', 'False', 'degraded', 'not degraded'],
];

/** "5m0s", "1h2m0s" (Go's Duration). */
function go(ms: number): string {
  const s = Math.floor(ms / 1000);
  const [h, m] = [Math.floor(s / 3600), Math.floor(s / 60) % 60];
  return `${h ? `${h}h` : ''}${h || m ? `${m}m` : ''}${s % 60}s`;
}

export function waitForStable(k: KCtx, argv: string[]): number {
  const f = parseFlags('wait-for-stable-cluster', argv, { value: ['minimum-stable-period', 'timeout'] });
  const period = goDuration(String(f.flags['minimum-stable-period'] ?? '5m'));
  const timeout = goDuration(String(f.flags.timeout ?? '1h'));
  if (period === null || timeout === null) throw new KubectlError('error: invalid argument for a duration flag: time: invalid duration');
  authorize(k, 'list', infoOf('ClusterOperator'), undefined);
  const start = k.ctx.state.clock;
  const seen = new Map<string, string>();
  let stable: number | undefined;
  for (let t = start; ; t = k.ctx.state.clock) {
    let lines = '';
    let calm = true;
    for (const o of listObjs(k.ks, 'ClusterOperator')) {
      const bad = WANT.map(([type, ok, word]) => ({ c: condition(o, type), ok, word })).find((x) => x.c && x.c.status !== x.ok);
      const was = seen.get(o.metadata.name);
      if (bad) {
        calm = false;
        if (was !== bad.word) lines += `clusteroperators/${o.metadata.name} ${was === undefined || was === '' ? (t === start ? 'is' : 'became') : 'is now'} ${bad.word} at ${iso(t)}\n`;
        seen.set(o.metadata.name, bad.word);
      } else {
        if (was) lines += `clusteroperators/${o.metadata.name} stabilized at ${iso(t)} after ${go(t - start)}\n`;
        seen.set(o.metadata.name, '');
      }
    }
    if (calm) {
      if (stable === undefined) {
        stable = t;
        lines += t === start ? '' : `All clusteroperators became stable at ${iso(t)}\n`;
      }
      const since = Math.max(...listObjs(k.ks, 'ClusterOperator').flatMap((o) => (o.status?.conditions ?? []).map((c: J) => parseIso(c.lastTransitionTime))));
      if (t - Math.min(stable, since) >= period) {
        k.out(`${lines}All clusteroperators are stable\n`);
        return 0;
      }
      if (t !== stable) lines += `All clusteroperators are still stable after ${go(t - stable)}\n`;
    } else stable = undefined;
    if (lines) k.out(`${lines}\n`);
    if (t - start >= timeout) throw new KubectlError('error: timed out waiting for the condition');
    advance(k.ctx.state, 30_000);
  }
}
