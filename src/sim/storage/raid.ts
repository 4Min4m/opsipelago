/**
 * Linux software RAID: the state of md arrays (members, spares, failures, a resync or recovery that takes
 * simulated time), /proc/mdstat, and the names arrays get at the next boot.
 */
import type { SimState } from '../state';
import { Vfs } from '../vfs/vfs';
import { mdOf, storageOf } from './model';
import type { MdArray, MdMember, RaidLevel, StorageState } from './types';

export const MDADM_CONF = '/etc/mdadm/mdadm.conf';
/** A rebuild copies about this much per simulated second. */
const SPEED_MiB = 200;
/** What the superblock and the data offset take from each member. */
export const MD_OFFSET_MiB = 5;

export const DEFAULT_MDADM_CONF = `# mdadm.conf: which arrays exist and what they are called (see mdadm.conf(5)).
# Run update-initramfs -u after changing this file: the boot reads the copy in the initramfs.
HOMEHOST <system>
MAILADDR root

# definitions of existing MD arrays
`;

/** The array UUID as blkid prints it (8-4-4-4-12); '' without one. */
export function mdUuid(uuid: string | undefined): string {
  const h = (uuid ?? '').replace(/:/g, '');
  return h ? `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}` : '';
}

export const MIN_DEVICES: Record<RaidLevel, number> = { 0: 1, 1: 1, 5: 2, 6: 4, 10: 2 };
/** How many members an array can lose for certain. */
export const tolerance = (a: Pick<MdArray, 'level' | 'raidDevices'>): number => (a.level === 0 ? 0 : a.level === 1 ? a.raidDevices - 1 : a.level === 6 ? 2 : 1);

export function arraySize(level: RaidLevel, n: number, member: number): number {
  if (level === 0) return member * n;
  if (level === 1) return member;
  if (level === 5) return member * (n - 1);
  if (level === 6) return member * (n - 2);
  return Math.floor((member * n) / 2);
}

export const inSlot = (a: MdArray, slot: number): MdMember | undefined => a.members.find((m) => m.slot === slot);
export const activeCount = (a: MdArray): number => a.members.filter((m) => m.role === 'active').length;
export const degraded = (a: MdArray): boolean => activeCount(a) < a.raidDevices;
export const syncMs = (a: MdArray): number => Math.round((a.usedMiB / SPEED_MiB) * 1000);

/** Slots nobody fills: a spare takes the first one and starts to rebuild. */
export function startRecovery(a: MdArray, clock: number): void {
  if (!a.running || a.level === 0 || a.members.some((m) => m.role === 'rebuilding')) return;
  for (let slot = 0; slot < a.raidDevices; slot++) {
    if (inSlot(a, slot)) continue;
    const spare = a.members.find((m) => m.role === 'spare');
    if (!spare) return;
    spare.role = 'rebuilding';
    spare.slot = slot;
    a.sync = { kind: 'recovery', start: clock, ms: syncMs(a) };
    return;
  }
}

/** Let time pass: rebuilds that are over make their disk active (and the next one starts). */
export function settleRaid(state: SimState): void {
  for (const a of Object.values(state.storage?.md ?? {})) {
    while (a.running && a.sync && state.clock >= a.sync.start + a.sync.ms) {
      const end = a.sync.start + a.sync.ms;
      for (const m of a.members) if (m.role === 'rebuilding') m.role = 'active';
      delete a.sync;
      a.updated = end;
      a.events += 17;
      startRecovery(a, end);
    }
  }
}

export function progress(a: MdArray, clock: number): number {
  return a.sync ? Math.min(1, Math.max(0, (clock - a.sync.start) / a.sync.ms)) : 1;
}

/** "clean", "clean, degraded, recovering", "active, resyncing". */
export function arrayState(a: MdArray): string {
  return ['clean', ...(degraded(a) ? ['degraded'] : []), ...(a.sync ? [a.sync.kind === 'resync' ? 'resyncing' : 'recovering'] : [])].join(', ');
}

export function mdstatText(state: SimState): string {
  let out = 'Personalities : [raid0] [raid1] [raid6] [raid5] [raid4] [raid10] \n';
  const list = Object.entries(state.storage?.md ?? {}).filter(([, a]) => a.running);
  for (const [name, a] of list.sort((x, y) => (x[0] < y[0] ? 1 : -1))) {
    const members = [...a.members].sort((x, y) => y.num - x.num).map((m) => ` ${m.dev.replace(/^\/dev\/(mapper\/)?/, '')}[${m.num}]${m.role === 'faulty' ? '(F)' : m.role === 'spare' ? '(S)' : ''}`);
    const kb = a.sizeMiB * 1024;
    const up = Array.from({ length: a.raidDevices }, (_, i) => (inSlot(a, i)?.role === 'active' ? 'U' : '_')).join('');
    const layout = a.level === 5 || a.level === 6 ? ` level ${a.level}, 512k chunk, algorithm 2` : a.level === 10 ? ' 512K chunks 2 near-copies' : a.level === 0 ? ' 512k chunks' : '';
    out += `${name} : active raid${a.level}${members.join('')}\n      ${kb} blocks super 1.2${layout}${a.level === 0 ? '' : ` [${a.raidDevices}/${activeCount(a)}] [${up}]`}\n`;
    if (a.sync) {
      const p = progress(a, state.clock);
      const total = a.usedMiB * 1024;
      const bar = Math.floor(p * 20);
      const left = ((1 - p) * a.sync.ms) / 60000;
      out += `      [${'='.repeat(bar)}>${'.'.repeat(20 - bar)}]  ${a.sync.kind} = ${(p * 100).toFixed(1).padStart(4)}% (${Math.floor(total * p)}/${total}) finish=${left.toFixed(1)}min speed=${SPEED_MiB * 1024}K/sec\n`;
    }
    out += '      \n';
  }
  return out + 'unused devices: <none>\n';
}

/** Keep /proc/mdstat current (after storage commands and as time passes). */
export function refreshMdstat(state: SimState): void {
  if (!state.storage || state.context) return;
  settleRaid(state);
  const proc = (state.fs.children.proc ??= { type: 'dir', mode: 0o555, owner: 'root', group: 'root', mtime: state.clock, children: {} });
  if (proc.type !== 'dir') return;
  proc.children.mdstat = { type: 'file', mode: 0o444, owner: 'root', group: 'root', mtime: state.clock, content: mdstatText(state) };
}

// ------------------------------------------------------------------ mdadm.conf and the next boot

export function rootRead(state: SimState, path: string): string | undefined {
  try {
    return new Vfs(state.fs, { name: 'root', groups: ['root'] }).readFile(path);
  } catch {
    return undefined;
  }
}

/** ARRAY lines of an mdadm.conf: array UUID → device name (md0). */
export function confArrays(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const m = /^ARRAY\s+\/dev\/(?:md\/)?(\S+)\s+(.*)$/i.exec(line.trim());
    const uuid = m && /\bUUID=([0-9a-f:]+)/i.exec(m[2]);
    if (m && uuid) out[uuid[1].toLowerCase()] = /^\d+$/.test(m[1]) ? `md${m[1]}` : m[1];
  }
  return out;
}

/** What the arrays will be called after a reboot: by the initramfs' ARRAY lines, otherwise md127, md126... */
export function bootMdNames(st: StorageState): Record<string, string> {
  const conf = confArrays(st.initramfs ?? '');
  const names: Record<string, string> = {};
  let next = 127;
  for (const [name, a] of Object.entries(st.md ?? {})) names[name] = conf[a.uuid] ?? `md${next--}`;
  return names;
}

export const memberOf = (state: SimState, dev: string) => mdOf(storageOf(state), dev);
