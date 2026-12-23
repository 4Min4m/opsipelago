/**
 * The storage model: devices and their sizes, resolving names (UUID=, LABEL=, /dev/vg/lv), LVM
 * allocation, mounting (a filesystem's files replace the mount point's while mounted) and /dev nodes.
 */
import type { Disk, SimState } from '../state';
import { dirname, basename, isWithin } from '../vfs/path';
import type { DirNode, FsNode } from '../vfs/types';
import type { BlockDisk, Filesystem, FsType, Held, MdArray, Partition, StorageState } from './types';

export const EXTENT_MiB = 4;

export class StorageError extends Error {
  constructor(message: string, public code = 1) {
    super(message);
  }
}

export function storageOf(state: SimState): StorageState {
  return (state.storage ??= { disks: [], fs: {}, pvs: {}, vgs: {}, mounts: [], swaps: [], hidden: {}, serial: 1 });
}

// ------------------------------------------------------------------ ids and sizes

function fnv(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h;
}

export function hexOf(seed: string, n: number): string {
  let out = '';
  for (let i = 0; out.length < n; i++) out += fnv(`${seed}#${i}`).toString(16).padStart(8, '0');
  return out.slice(0, n);
}

/** A deterministic UUID (8-4-4-4-12). */
export function newUuid(st: StorageState, what: string): string {
  const h = hexOf(`${what}:${st.serial++}`, 32);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** An LVM-style UUID (6-4-4-4-4-4-6, letters and digits). */
export function newLvmUuid(st: StorageState, what: string): string {
  const abc = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ0123456789';
  const seed = `${what}:${st.serial++}`;
  let s = '';
  for (let i = 0; i < 32; i++) s += abc[fnv(`${seed}/${i}`) % abc.length];
  return [6, 4, 4, 4, 4, 4, 6].reduce<string[]>((acc, len) => {
    const used = acc.join('').length;
    acc.push(s.slice(used, used + len));
    return acc;
  }, []).join('-');
}

/** "5G", "512M", "1.5g", "+2G" → MiB (unit letters as LVM reads them; plain numbers in `defUnit`). */
export function parseSize(text: string, defUnit: 'm' | 'b' = 'm'): number | undefined {
  const m = /^\+?(\d+(?:\.\d+)?)([bskmgtp]?)(?:i?b)?$/i.exec(text.trim());
  if (!m) return undefined;
  const v = Number(m[1]);
  const u = (m[2] || defUnit).toLowerCase();
  const mul: Record<string, number> = { b: 1 / 1048576, s: 512 / 1048576, k: 1 / 1024, m: 1, g: 1024, t: 1048576, p: 1073741824 };
  return v * mul[u];
}

/** lsblk-style size: 5G, 1020M, 4.9G. */
export function blkSize(mib: number): string {
  const units = ['M', 'G', 'T'];
  let v = mib;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  const r = Math.round(v * 10) / 10;
  return `${Number.isInteger(r) ? r : r.toFixed(1)}${units[i]}`;
}

/** LVM-style size: <5.00g, 2.00g, 512.00m (with "GiB" and a space for the display commands). */
export function lvmSize(mib: number, long = false): string {
  if (mib === 0) return long ? "0   " : "0 ";
  const big = mib >= 1024;
  const v = big ? mib / 1024 : mib;
  const shown = v.toFixed(2);
  const lt = Number(shown) > v + 1e-9 ? '<' : '';
  return `${lt}${shown}${long ? (big ? ' GiB' : ' MiB') : big ? 'g' : 'm'}`;
}

// ------------------------------------------------------------------ devices

export const partDev = (disk: string, num: number) => `/dev/${disk}${/\d$/.test(disk) ? 'p' : ''}${num}`;
const esc = (s: string) => s.replace(/-/g, '--');
export const lvDev = (vg: string, lv: string) => `/dev/mapper/${esc(vg)}-${esc(lv)}`;

export interface Device {
  dev: string;
  kind: 'disk' | 'part' | 'lvm' | 'raid' | 'crypt';
  sizeMiB: number;
  disk?: BlockDisk;
  part?: Partition;
  vg?: string;
  lv?: string;
  md?: MdArray;
  /** For an open LUKS mapping: the encrypted device below it. */
  below?: string;
}

/** LUKS2 keeps its headers in the first 16 MiB of the device. */
export const LUKS_HEADER_MiB = 16;

export function devices(st: StorageState): Device[] {
  const out: Device[] = [];
  for (const d of st.disks) {
    out.push({ dev: `/dev/${d.name}`, kind: 'disk', sizeMiB: d.sizeMiB, disk: d });
    for (const p of d.parts) out.push({ dev: partDev(d.name, p.num), kind: 'part', sizeMiB: p.sizeMiB, disk: d, part: p });
  }
  for (const [name, a] of Object.entries(st.md ?? {})) if (a.running) out.push({ dev: `/dev/${name}`, kind: 'raid', sizeMiB: a.sizeMiB, md: a });
  for (const [vg, g] of Object.entries(st.vgs)) for (const [lv, l] of Object.entries(g.lvs)) out.push({ dev: lvDev(vg, lv), kind: 'lvm', sizeMiB: l.extents * EXTENT_MiB, vg, lv });
  for (const [name, below] of Object.entries(st.crypt ?? {})) out.push({ dev: `/dev/mapper/${name}`, kind: 'crypt', sizeMiB: (out.find((d) => d.dev === below)?.sizeMiB ?? 0) - LUKS_HEADER_MiB, below });
  return out;
}

export function device(st: StorageState, dev: string): Device | undefined {
  return devices(st).find((d) => d.dev === dev);
}

/**
 * The canonical name of a device: /dev/vg/lv and /dev/mapper/... become /dev/mapper/vg-lv,
 * UUID=/LABEL= (and /dev/disk/by-uuid/...) are looked up. Undefined when nothing matches.
 */
export function canonical(st: StorageState, spec: string): string | undefined {
  const tag = /^(UUID|LABEL|PARTUUID)=("?)(.*)\2$/.exec(spec);
  const byId = /^\/dev\/disk\/by-(uuid|label|partuuid)\/(.+)$/.exec(spec);
  if (tag || byId) {
    const kind = (tag ? tag[1] : byId![1]).toUpperCase();
    const value = tag ? tag[3] : byId![2];
    if (kind === 'PARTUUID') return devices(st).find((d) => d.part?.uuid === value)?.dev;
    for (const [dev, f] of Object.entries(st.fs)) if ((kind === 'UUID' ? f.uuid : f.label) === value) return dev;
    if (kind === 'UUID') for (const [dev, p] of Object.entries(st.pvs)) if (p.uuid === value) return dev;
    for (const [dev, l] of Object.entries(st.luks ?? {})) if ((kind === 'UUID' ? l.uuid : l.label) === value) return dev;
    return undefined;
  }
  const vglv = /^\/dev\/([^/]+)\/([^/]+)$/.exec(spec);
  if (vglv && st.vgs[vglv[1]]?.lvs[vglv[2]]) return lvDev(vglv[1], vglv[2]);
  if (device(st, spec)) return spec;
  return undefined;
}

/** "data/app", "/dev/data/app", "/dev/mapper/data-app" → [vg, lv]. */
export function lvByName(st: StorageState, spec: string): [string, string] | undefined {
  const m = /^(?:\/dev\/)?([^/]+)\/([^/]+)$/.exec(spec);
  if (m && st.vgs[m[1]]?.lvs[m[2]]) return [m[1], m[2]];
  const d = device(st, spec);
  return d?.kind === 'lvm' ? [d.vg!, d.lv!] : undefined;
}

/** What a device holds or is part of, for "in use" errors. */
export function inUse(state: SimState, dev: string): string | undefined {
  const st = storageOf(state);
  if (st.mounts.some((m) => m.source === dev) || state.disks.some((d) => d.filesystem === dev)) return 'mounted';
  if (st.swaps.includes(dev)) return 'swap';
  if (st.pvs[dev]?.vg) return 'pv';
  if (mdOf(st, dev)?.array.running) return 'raid';
  if (Object.values(st.crypt ?? {}).includes(dev)) return 'crypt';
  const d = device(st, dev);
  if (d?.kind === 'disk') for (const p of d.disk!.parts) if (inUse(state, partDev(d.disk!.name, p.num))) return 'partition';
  return undefined;
}

/** The array a device is a member of. */
export function mdOf(st: StorageState, dev: string): { name: string; array: MdArray } | undefined {
  for (const [name, array] of Object.entries(st.md ?? {})) if (array.members.some((m) => m.dev === dev)) return { name, array };
  return undefined;
}

/** The type blkid reports for whatever is on a device: ext4, LVM2_member, crypto_LUKS, linux_raid_member... */
export function signature(st: StorageState, dev: string): string | undefined {
  if (st.fs[dev]) return st.fs[dev].type;
  if (st.pvs[dev]) return 'LVM2_member';
  if (st.luks?.[dev]) return 'crypto_LUKS';
  if (mdOf(st, dev) || st.mdStale?.[dev]) return 'linux_raid_member';
  return undefined;
}

/** Take what a device holds away with it (an array stopped, a LUKS device closed). */
export function takeHeld(st: StorageState, dev: string): Held {
  const h: Held = { ...(st.fs[dev] ? { fs: st.fs[dev] } : {}), ...(st.pvs[dev] ? { pv: st.pvs[dev] } : {}), ...(st.luks?.[dev] ? { luks: st.luks[dev] } : {}) };
  delete st.fs[dev];
  delete st.pvs[dev];
  delete st.luks?.[dev];
  return h;
}

/** ... and put it back when the device returns (perhaps under another name). */
export function putHeld(st: StorageState, dev: string, h: Held | undefined): void {
  if (h?.fs) st.fs[dev] = h.fs;
  if (h?.pv) st.pvs[dev] = h.pv;
  if (h?.luks) (st.luks ??= {})[dev] = h.luks;
}

// ------------------------------------------------------------------ LVM

export const pvExtents = (st: StorageState, dev: string) => Math.max(0, Math.floor(((device(st, dev)?.sizeMiB ?? 0) - 1) / EXTENT_MiB));

/** Greedy allocation of every LV over the VG's PVs, in creation order: PV → used extents, LV → PVs. */
export function allocation(st: StorageState, vg: string): { used: Record<string, number>; on: Record<string, string[]> } {
  const g = st.vgs[vg];
  const used: Record<string, number> = Object.fromEntries(g.pvs.map((p) => [p, 0]));
  const on: Record<string, string[]> = {};
  for (const [name, lv] of Object.entries(g.lvs).sort((a, b) => a[1].seq - b[1].seq)) {
    let need = lv.extents;
    on[name] = [];
    for (const pv of g.pvs) {
      const free = pvExtents(st, pv) - used[pv];
      if (need <= 0) break;
      if (free <= 0) continue;
      const take = Math.min(free, need);
      used[pv] += take;
      need -= take;
      on[name].push(pv);
    }
  }
  return { used, on };
}

export function vgExtents(st: StorageState, vg: string): { total: number; alloc: number; free: number } {
  const g = st.vgs[vg];
  const total = g.pvs.reduce((s, p) => s + pvExtents(st, p), 0);
  const alloc = Object.values(g.lvs).reduce((s, l) => s + l.extents, 0);
  return { total, alloc, free: total - alloc };
}

// ------------------------------------------------------------------ filesystems

export function freshRoot(state: SimState, type: FsType): DirNode {
  const meta = { owner: 'root', group: 'root', mtime: state.clock };
  const children: Record<string, FsNode> = {};
  if (type === 'ext4') children['lost+found'] = { type: 'dir', mode: 0o700, children: {}, ...meta };
  return { type: 'dir', mode: 0o755, children, ...meta };
}

export function newFs(state: SimState, dev: string, type: FsType, sizeMiB: number, label?: string): Filesystem {
  const st = storageOf(state);
  const f: Filesystem = { type, uuid: newUuid(st, `fs:${dev}`), sizeMiB, ...(label ? { label } : {}) };
  if (type !== 'swap') f.root = freshRoot(state, type);
  st.fs[dev] = f;
  return f;
}

/** Forget whatever was on a device (and on its partitions) when it is overwritten or deleted. */
export function forgetDevice(st: StorageState, dev: string): void {
  delete st.fs[dev];
  delete st.pvs[dev];
  delete st.luks?.[dev];
  delete st.mdStale?.[dev];
  // A member of a stopped array: the array loses this disk.
  const md = mdOf(st, dev);
  if (md && !md.array.running) md.array.members = md.array.members.filter((m) => m.dev !== dev);
}

/** df's view of a mounted filesystem: size and the space its own metadata takes. */
function diskFigures(f: Filesystem): Pick<Disk, 'size' | 'used' | 'inodes' | 'inodesUsed'> {
  const kb = f.sizeMiB * 1024;
  if (f.type === 'xfs') return { size: Math.round(kb * 0.985), used: Math.round(kb * 0.012) + 1024, inodes: Math.round(f.sizeMiB * 512), inodesUsed: 3 };
  return { size: Math.round(kb * 0.951), used: 24, inodes: f.sizeMiB * 64, inodesUsed: 11 };
}

export function parentAndName(state: SimState, target: string): { parent: DirNode; name: string } | undefined {
  let node: FsNode = state.fs;
  for (const seg of dirname(target).split('/').filter(Boolean)) {
    if (node.type !== 'dir') return undefined;
    node = node.children[seg];
    if (!node) return undefined;
  }
  return node.type === 'dir' ? { parent: node, name: basename(target) } : undefined;
}

/** Mount `dev` (canonical) on `target`: its files replace what the directory held. */
export function attach(state: SimState, dev: string, target: string, fstype: string, options: string): void {
  const st = storageOf(state);
  const f = st.fs[dev];
  const pn = parentAndName(state, target)!;
  st.hidden[target] = pn.parent.children[pn.name];
  pn.parent.children[pn.name] = f.root ?? freshRoot(state, f.type);
  delete f.root;
  st.mounts.push({ source: dev, target, fstype, options });
  state.disks.push({ filesystem: dev, mount: target, fstype, ...diskFigures(f) });
}

/** Unmount: the filesystem keeps its files, the directory gets its old contents back. */
export function detach(state: SimState, target: string): void {
  const st = storageOf(state);
  const i = st.mounts.findIndex((m) => m.target === target);
  const m = st.mounts[i];
  const pn = parentAndName(state, target)!;
  const node = pn.parent.children[pn.name];
  const f = st.fs[m.source];
  if (f && node?.type === 'dir') f.root = node;
  pn.parent.children[pn.name] = st.hidden[target];
  delete st.hidden[target];
  st.mounts.splice(i, 1);
  state.disks = state.disks.filter((d) => d.mount !== target);
}

/** After a resize: df shows the new size of a mounted filesystem. */
export function refreshDisk(state: SimState, dev: string): void {
  const f = storageOf(state).fs[dev];
  for (const d of state.disks) if (d.filesystem === dev && f) Object.assign(d, diskFigures(f), { used: d.used });
}

export const mountOf = (state: SimState, dev: string) => storageOf(state).mounts.find((m) => m.source === dev);

/** Something mounted under `target` (other than itself), or the shell's working directory inside it. */
export function busy(state: SimState, target: string): boolean {
  return storageOf(state).mounts.some((m) => m.target !== target && isWithin(m.target, target)) || isWithin(state.cwd, target);
}

// ------------------------------------------------------------------ /dev

/** Rebuild the device nodes under /dev (disks, partitions, /dev/mapper, /dev/VG/LV, /dev/disk/by-uuid). */
export function syncDev(state: SimState): void {
  const st = storageOf(state);
  const meta = (mode: number, group = 'disk') => ({ mode, owner: 'root', group, mtime: state.clock });
  const dir = (children: Record<string, FsNode> = {}): DirNode => ({ type: 'dir', children, ...meta(0o755, 'root') });
  const devDir = (state.fs.children.dev as DirNode | undefined) ?? dir();
  state.fs.children.dev = devDir;
  for (const name of Object.keys(devDir.children)) if (/^(sd[a-z]+|vd[a-z]+|nvme\d+n\d+)(p?\d+)?$|^md\d+$/.test(name) || name === 'mapper' || st.vgs[name] || name === 'disk') delete devDir.children[name];
  for (const name of ['null', 'zero']) devDir.children[name] ??= { type: 'file', content: '', ...meta(0o666, 'root') };
  const mapper = dir();
  const byUuid = dir();
  for (const d of devices(st)) {
    const node: FsNode = { type: 'file', content: '', ...meta(0o660) };
    if (d.kind === 'lvm') {
      const name = d.dev.slice('/dev/mapper/'.length);
      mapper.children[name] = node;
      const vgDir = (devDir.children[d.vg!] as DirNode | undefined) ?? dir();
      vgDir.children[d.lv!] = { type: 'link', target: `../mapper/${name}`, ...meta(0o777, 'root') };
      devDir.children[d.vg!] = vgDir;
    } else if (d.kind === 'crypt') mapper.children[d.dev.slice('/dev/mapper/'.length)] = node;
    else devDir.children[d.dev.slice(5)] = node;
    const f = st.fs[d.dev] ?? st.luks?.[d.dev];
    if (f) byUuid.children[f.uuid] = { type: 'link', target: d.dev.startsWith('/dev/mapper/') ? `../../mapper/${d.dev.slice(12)}` : `../../${d.dev.slice(5)}`, ...meta(0o777, 'root') };
  }
  mapper.children.control = { type: 'file', content: '', ...meta(0o600, 'root') };
  devDir.children.mapper = mapper;
  devDir.children.disk = dir({ 'by-uuid': byUuid });
}

// ------------------------------------------------------------------ fstab

export interface FstabEntry {
  line: number;
  source: string;
  target: string;
  fstype: string;
  options: string;
}

export function parseFstab(text: string): { entries: FstabEntry[]; errors: number[] } {
  const entries: FstabEntry[] = [];
  const errors: number[] = [];
  text.split('\n').forEach((raw, i) => {
    const t = raw.trim();
    if (!t || t.startsWith('#')) return;
    const f = t.split(/\s+/);
    if (f.length < 3 || (f.length >= 5 && !/^\d+$/.test(f[4])) || (f.length >= 6 && !/^\d+$/.test(f[5]))) {
      errors.push(i + 1);
      return;
    }
    entries.push({ line: i + 1, source: f[0], target: f[1], fstype: f[2], options: f[3] ?? 'defaults' });
  });
  return { entries, errors };
}

export const hasOption = (options: string, opt: string) => options.split(',').includes(opt);
export const SUPPORTED_FS = ['ext4', 'xfs', 'swap', 'auto', 'tmpfs', 'ext3', 'ext2', 'vfat', 'nfs', 'nfs4', 'none', 'proc'];
