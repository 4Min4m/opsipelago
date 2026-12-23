/** mount, umount, findmnt (incl. --verify) and the boot-time view of /etc/fstab used by the checks. */
import type { SimState } from '../state';
import type { CommandContext, CommandDef } from '../shell/types';
import { Vfs } from '../vfs/vfs';
import { isInstalled } from '../machines';
import { crypttab, unlockProblem } from './luks';
import { attach, busy, canonical, detach, hasOption, inUse, lvDev, mountOf, parseFstab, partDev, signature, storageOf, SUPPORTED_FS, type FstabEntry } from './model';
import { askServer, attachNfs, exportsWithin, isNfsOption, isNfsType, nfsSource, NO_HELPER } from './nfs';
import { activeCount, bootMdNames, tolerance } from './raid';
import type { Filesystem, Held } from './types';

export const FSTAB = '/etc/fstab';
const PSEUDO = ['proc', 'tmpfs', 'none'];
const KNOWN_OPTS = /^(defaults|rw|ro|noatime|atime|relatime|strictatime|nodiratime|noexec|exec|nosuid|suid|nodev|dev|auto|noauto|nofail|user|nouser|users|owner|sync|async|discard|nodiscard|errors=(remount-ro|continue|panic)|x-systemd\.[\w.-]+(=.*)?|x-[\w.-]+(=.*)?|_netdev|usrquota|grpquota|prjquota|quota|uquota|gquota|pquota|noquota|uid=\d+|gid=\d+|umask=\d+|mode=\d+|size=\w+%?|pri=-?\d+|commit=\d+|data=\w+|barrier|nobarrier|inode64|lazytime|nolazytime|remount|bind|loop|comment=.*)$/;

export function fstabText(state: SimState): string {
  try {
    return new Vfs(state.fs, { name: 'root', groups: ['root'] }).readFile(FSTAB);
  } catch {
    return '';
  }
}

const fail = (target: string, dev: string) => `mount: ${target}: wrong fs type, bad option, bad superblock on ${dev}, missing codepage or helper program, or other error.\n       dmesg(1) may have more information after failed mount system call.`;

/** Why `source` cannot be mounted on `target` (or the canonical device and type when it can). */
export function checkMount(state: SimState, source: string, target: string, fstype: string | undefined, options: string): { error: string } | { dev: string; type: string } {
  const st = storageOf(state);
  const vfs = new Vfs(state.fs, { name: 'root', groups: ['root'] });
  if (!vfs.exists(target)) return { error: `mount: ${target}: mount point does not exist.` };
  if (!vfs.isDir(target)) return { error: `mount: ${target}: mount point is not a directory.` };
  const dev = canonical(st, source);
  if (!dev) return { error: /^(UUID|LABEL|PARTUUID)=/.test(source) ? `mount: ${target}: can't find ${source}.` : `mount: ${target}: special device ${source} does not exist.` };
  const f = st.fs[dev];
  const sig = signature(st, dev);
  if (sig && ['LVM2_member', 'crypto_LUKS', 'linux_raid_member', 'swap'].includes(sig)) return { error: `mount: ${target}: unknown filesystem type '${sig}'.` };
  if (fstype && fstype !== 'auto' && !SUPPORTED_FS.includes(fstype)) return { error: `mount: ${target}: unknown filesystem type '${fstype}'.` };
  if (!f || (fstype && fstype !== 'auto' && fstype !== f.type)) return { error: fail(target, dev) };
  if (options.split(',').some((o) => o && !KNOWN_OPTS.test(o))) return { error: fail(target, dev) };
  if (mountOf(state, dev) || st.mounts.some((m) => m.target === target) || state.disks.some((d) => d.mount === target)) return { error: `mount: ${target}: ${dev} already mounted or mount point busy.` };
  if (inUse(state, dev) && inUse(state, dev) !== 'mounted') return { error: `mount: ${target}: ${dev} already mounted or mount point busy.` };
  return { dev, type: f.type };
}

/** Mount an NFS export: undefined when it worked, or mount.nfs's error. */
function mountNfs(state: SimState, source: string, target: string, options: string): string | undefined {
  const st = storageOf(state);
  const vfs = new Vfs(state.fs, { name: 'root', groups: ['root'] });
  const helper = isInstalled(state, 'nfs-common');
  if (!vfs.exists(target)) return helper ? `mount.nfs: mount point ${target} does not exist` : `mount: ${target}: mount point does not exist.`;
  if (!helper) return NO_HELPER(target);
  if (!vfs.isDir(target)) return `mount.nfs: mount point ${target} is not a directory`;
  if (!nfsSource(source)) return `mount.nfs: remote share not in 'host:dir' format`;
  if (options.split(',').some((o) => o && !KNOWN_OPTS.test(o) && !isNfsOption(o))) return 'mount.nfs: an incorrect mount option was specified';
  if (st.mounts.some((m) => m.target === target)) return `mount.nfs: ${target} is busy or already mounted`;
  const f = askServer(state, source);
  if ('error' in f) return f.error;
  attachNfs(state, source, target, f, shownOptions(options));
  return undefined;
}

const shownOptions = (options: string) => {
  const o = options.split(',').filter((x) => x && x !== 'defaults' && x !== 'auto' && x !== 'nofail' && !x.startsWith('x-') && x !== '_netdev');
  if (!o.includes('ro')) o.unshift('rw');
  if (!o.some((x) => /atime$/.test(x))) o.splice(1, 0, 'relatime');
  return [...new Set(o)].join(',');
};

function doMount(state: SimState, source: string, target: string, fstype: string | undefined, options: string): string | undefined {
  if (isNfsType(fstype) || ((!fstype || fstype === 'auto') && nfsSource(source))) return mountNfs(state, source, target, options);
  const r = checkMount(state, source, target, fstype, options);
  if ('error' in r) return r.error;
  attach(state, r.dev, target, r.type, shownOptions(options));
  return undefined;
}

function needRoot(ctx: CommandContext, what: string): boolean {
  if (ctx.state.user === 'root') return false;
  ctx.err(what);
  return true;
}

/** The storage pack's `mount` (the core one lists mounts; this one also mounts). */
export function mountCommand(ctx: CommandContext): number {
  let type: string | undefined;
  let options = 'defaults';
  let all = false;
  const ops: string[] = [];
  for (let i = 0; i < ctx.args.length; i++) {
    const a = ctx.args[i];
    if (a === '-t' || a === '--types') type = ctx.args[++i];
    else if (a === '-o' || a === '--options') options = ctx.args[++i] ?? '';
    else if (a.startsWith('-o') && a.length > 2) options = a.slice(2);
    else if (a === '-a' || a === '--all') all = true;
    else if (a === '-v' || a === '--verbose') continue;
    else if (a === '--bind' || a === '-B' || a === '--move' || a === '-M') {
      ctx.err(`opsipelago: mount ${a} is not simulated\n`);
      return 1;
    } else ops.push(a);
  }
  if (!all && !ops.length) return -1; // list: the core command does it
  const target0 = ops[ops.length - 1];
  if (needRoot(ctx, `mount: ${target0 ? ctx.resolve(target0) : '/'}: must be superuser to use mount.\n`)) return 1;
  const { entries, errors } = parseFstab(fstabText(ctx.state));
  for (const line of errors) ctx.err(`mount: ${FSTAB}: parse error at line ${line} -- ignored\n`);
  if (all) {
    let code = 0;
    for (const e of entries) {
      if (e.fstype === 'swap' || e.target === '/' || hasOption(e.options, 'noauto') || PSEUDO.includes(e.fstype)) continue;
      if (storageOf(ctx.state).mounts.some((m) => m.target === e.target)) continue;
      const err = doMount(ctx.state, e.source, e.target, e.fstype, e.options);
      if (err) {
        ctx.err(err + '\n');
        code = 32;
      }
    }
    return code;
  }
  if (options.split(',').includes('remount')) {
    const target = ctx.resolve(ops[0]);
    const m = storageOf(ctx.state).mounts.find((x) => x.target === target);
    if (!m) {
      ctx.err(`mount: ${target}: mount point not mounted or bad option.\n`);
      return 32;
    }
    const asked = options.split(',').filter((o) => o !== 'remount');
    // An NFS mount keeps its transport options; only ro/rw change.
    m.options = m.fstype === 'nfs4' ? m.options.replace(/^r[ow]/, asked.includes('ro') ? 'ro' : 'rw') : shownOptions(asked.join(',') || 'defaults');
    return 0;
  }
  let source: string;
  let target: string;
  if (ops.length === 1) {
    // One operand: look it up in /etc/fstab (by mount point or by device).
    const op = ops[0].startsWith('/') && !ops[0].startsWith('/dev/') ? ctx.resolve(ops[0]) : ops[0];
    const e = entries.find((x) => x.target === op || x.source === op);
    if (!e) {
      ctx.err(`mount: ${op}: can't find in ${FSTAB}.\n`);
      return 1;
    }
    source = e.source;
    target = e.target;
    type ??= e.fstype;
    if (options === 'defaults') options = e.options;
  } else {
    source = ops[0];
    target = ctx.resolve(ops[1]);
  }
  const err = doMount(ctx.state, source, target, type, options);
  if (err) {
    ctx.err(err + '\n');
    return 32;
  }
  return 0;
}

export const umount: CommandDef = {
  name: 'umount',
  summary: 'unmount a filesystem (by mount point or device)',
  run(ctx) {
    const ops = ctx.args.filter((a) => !a.startsWith('-'));
    if (ctx.args.includes('-a')) {
      ctx.err('opsipelago: umount -a is not simulated; unmount the filesystems one by one\n');
      return 1;
    }
    if (!ops.length) {
      ctx.err('Usage:\n umount [-hV]\n umount -a [options]\n umount [options] <source> | <directory>\n');
      return 1;
    }
    let code = 0;
    for (const op of ops) {
      const st = storageOf(ctx.state);
      const asDev = canonical(st, op);
      const target = asDev ? st.mounts.find((m) => m.source === asDev)?.target : (st.mounts.find((m) => m.source === op)?.target ?? ctx.resolve(op));
      if (needRoot(ctx, `umount: ${target ?? op}: must be superuser to unmount.\n`)) return 1;
      if (target === '/') {
        ctx.err('umount: /: target is busy.\n');
        code = 32;
        continue;
      }
      if (!target || !st.mounts.some((m) => m.target === target)) {
        if (!asDev && !ctx.vfs.exists(ctx.resolve(op))) ctx.err(`umount: ${op}: no mount point specified.\n`);
        else ctx.err(`umount: ${asDev ?? target}: not mounted.\n`);
        code = 32;
        continue;
      }
      if ((busy(ctx.state, target) || exportsWithin(ctx.state, target)) && !ctx.args.includes('-l')) {
        ctx.err(`umount: ${target}: target is busy.\n`);
        code = 32;
        continue;
      }
      detach(ctx.state, target);
    }
    return code;
  },
};

// ------------------------------------------------------------------ boot

export interface BootResult {
  entry: FstabEntry;
  ok: boolean;
  /** The device under its current name, and the name it has after the reboot. */
  dev?: string;
  name?: string;
  fs?: Filesystem;
  reason?: string;
}

interface BootDevice {
  dev: string;
  name: string;
  holds: Held;
}

/**
 * The block devices that exist early in the next boot, by the names they get then: arrays follow the
 * initramfs' copy of mdadm.conf, LUKS devices open only as /etc/crypttab says, and LVs need all their PVs.
 */
function bootDevices(state: SimState): { list: BootDevice[]; problems: string[] } {
  const st = storageOf(state);
  const live = (dev: string): Held => ({ fs: st.fs[dev], pv: st.pvs[dev], luks: st.luks?.[dev] });
  const list: BootDevice[] = [];
  const problems: string[] = [];
  const add = (dev: string, name: string, holds: Held) => list.push({ dev, name, holds });
  const has = (dev: string) => list.some((d) => d.dev === dev);
  for (const d of st.disks) {
    add(`/dev/${d.name}`, `/dev/${d.name}`, live(`/dev/${d.name}`));
    for (const p of d.parts) {
      const dev = partDev(d.name, p.num);
      add(dev, dev, live(dev));
    }
  }
  const mdNames = bootMdNames(st);
  const entries = crypttab(state).filter((e) => !e.options.includes('noauto'));
  const opened = new Set<string>();
  // Layers sit on each other in any order (LVM on LUKS on RAID): repeat until nothing new appears.
  for (let before = -1; before !== list.length; ) {
    before = list.length;
    for (const [name, a] of Object.entries(st.md ?? {})) {
      if (has(`/dev/${name}`) || activeCount(a) < a.raidDevices - tolerance(a) || !a.members.filter((m) => m.role === 'active').every((m) => has(m.dev))) continue;
      add(`/dev/${name}`, `/dev/${mdNames[name]}`, a.running ? live(`/dev/${name}`) : (a.held ?? {}));
    }
    for (const e of entries) {
      if (opened.has(e.name)) continue;
      const src = bootFind(list, e.source);
      const h = src?.holds.luks;
      if (!src || !h) continue;
      const problem = unlockProblem(state, e, h);
      opened.add(e.name);
      if (problem) {
        problems.push(problem);
        continue;
      }
      const now = Object.keys(st.crypt ?? {}).find((n) => st.crypt![n] === src.dev);
      add(`/dev/mapper/${now ?? e.name}`, `/dev/mapper/${e.name}`, now ? live(`/dev/mapper/${now}`) : (h.held ?? {}));
    }
    for (const [vg, g] of Object.entries(st.vgs)) {
      if (!g.pvs.every(has)) continue;
      for (const lv of Object.keys(g.lvs)) if (!has(lvDev(vg, lv))) add(lvDev(vg, lv), lvDev(vg, lv), live(lvDev(vg, lv)));
    }
  }
  for (const e of entries) if (!opened.has(e.name)) problems.push(`the source device ${e.source} of ${e.name} is missing or not LUKS`);
  return { list, problems };
}

function bootFind(list: BootDevice[], source: string): BootDevice | undefined {
  const tag = /^(?:(UUID|LABEL)=("?)|\/dev\/disk\/by-(uuid|label)\/)(.*)\2$/.exec(source);
  if (tag) {
    const key = (tag[1] ?? tag[3]).toLowerCase() as 'uuid' | 'label';
    return list.find((d) => (d.holds.fs ?? d.holds.luks)?.[key] === tag[4]);
  }
  const lv = /^\/dev\/([^/]+)\/([^/]+)$/.exec(source);
  return list.find((d) => d.name === source || (lv && lv[1] !== 'mapper' && d.name === lvDev(lv[1], lv[2])));
}

/** What systemd would do with each line of /etc/fstab at the next boot. */
export function bootReport(state: SimState): BootResult[] {
  const st = storageOf(state);
  const vfs = new Vfs(state.fs, { name: 'root', groups: ['root'] });
  const { list, problems } = bootDevices(state);
  return parseFstab(fstabText(state)).entries.map((entry): BootResult => {
    if (entry.target === '/' || PSEUDO.includes(entry.fstype)) return { entry, ok: true };
    const noPoint = () => !vfs.exists(entry.target) || !vfs.isDir(entry.target);
    const missing = `mount point ${entry.target} does not exist`;
    if (isNfsType(entry.fstype)) {
      const bad = (reason: string) => ({ entry, ok: false, dev: entry.source, reason });
      if (!isInstalled(state, 'nfs-common')) return bad('nfs-common is not installed');
      if (!nfsSource(entry.source)) return bad(`${entry.source} is not host:/directory`);
      if (entry.options.split(',').some((o) => o && !KNOWN_OPTS.test(o) && !isNfsOption(o))) return bad(`bad option in "${entry.options}"`);
      if (noPoint()) return bad(missing);
      const f = askServer(state, entry.source);
      return 'error' in f ? bad(f.error) : { entry, ok: true, dev: entry.source, name: entry.source };
    }
    // A PARTUUID names the partition itself; a swap file is an ordinary path.
    const part = /^PARTUUID=|by-partuuid/.test(entry.source) ? canonical(st, entry.source) : undefined;
    const found = part ? list.find((d) => d.dev === part) : bootFind(list, entry.source);
    const file = !found && !entry.source.startsWith('/dev/') ? st.fs[entry.source] : undefined;
    if (!found && !file) return { entry, ok: false, reason: `can't find ${entry.source}${problems.length ? ` (${problems.join('; ')})` : ''}` };
    const dev = found?.dev ?? entry.source;
    const f = found ? found.holds.fs : file;
    const at = { entry, dev, name: found?.name ?? dev, fs: f };
    if (entry.fstype === 'swap') return f?.type === 'swap' ? { ...at, ok: true } : { ...at, ok: false, reason: `${dev} is not a swap area` };
    if (!f || (entry.fstype !== 'auto' && entry.fstype !== f.type)) return { ...at, ok: false, reason: `wrong fs type for ${dev}` };
    if (entry.options.split(',').some((o) => o && !KNOWN_OPTS.test(o))) return { ...at, ok: false, reason: `bad option in "${entry.options}"` };
    if (noPoint()) return { ...at, ok: false, reason: missing };
    return { ...at, ok: true };
  });
}

// ------------------------------------------------------------------ findmnt

function verify(ctx: CommandContext, verbose: boolean): number {
  const st = storageOf(ctx.state);
  const { entries, errors: parseErrors } = parseFstab(fstabText(ctx.state));
  let errs = 0;
  let warns = 0;
  let out = '';
  for (const line of parseErrors) out += `${FSTAB}:${line}: parse error\n`;
  for (const e of entries) {
    const msgs: string[] = [];
    const E = (m: string) => (errs++, msgs.push(`   [E] ${m}`));
    const W = (m: string) => (warns++, msgs.push(`   [W] ${m}`));
    if (e.fstype !== 'swap' && !PSEUDO.includes(e.fstype)) {
      if (!ctx.vfs.exists(e.target)) E('unreachable on boot required target: No such file or directory');
      else if (!ctx.vfs.isDir(e.target)) E('target is not a directory');
      else if (verbose) msgs.push('   [ ] target exists');
    }
    if (isNfsType(e.fstype)) {
      if (verbose) msgs.push(`   [ ] do not check ${e.source} source (pseudo/net)`, `   [ ] do not check ${e.fstype} FS type (pseudo/net)`);
    } else if (!PSEUDO.includes(e.fstype) && e.target !== '/') {
      const tag = /^(UUID|LABEL|PARTUUID)=/.test(e.source);
      const dev = canonical(st, e.source) ?? (st.fs[e.source] ? e.source : undefined);
      if (!dev) {
        if (tag) E(`unreachable on-disk source: ${e.source.replace(/"/g, '')}`);
        else W(`unreachable source: ${e.source}: No such file or directory`);
      } else {
        if (verbose) msgs.push(tag ? `   [ ] ${e.source} translated to ${dev}` : `   [ ] source ${dev} exists`);
        const f = st.fs[dev];
        if (!SUPPORTED_FS.includes(e.fstype)) E(`unsupported filesystem type`);
        else if (!f) W('cannot detect on-disk filesystem type');
        else if (e.fstype !== 'auto' && e.fstype !== f.type) W(`${e.fstype} does not match with on-disk ${f.type}`);
        else if (verbose) msgs.push(`   [ ] FS type is ${f.type}`);
      }
    }
    if (msgs.length) out += `${e.target}\n${msgs.join('\n')}\n`;
  }
  const n = (k: number, w: string) => `${k} ${w}${k === 1 ? '' : 's'}`;
  if (!errs && !warns && !parseErrors.length) out += 'Success, no errors or warnings detected\n';
  else out += `\n${n(parseErrors.length, 'parse error')}, ${n(errs, 'error')}, ${n(warns, 'warning')}\n`;
  ctx.out(out);
  return errs || parseErrors.length ? 1 : 0;
}

export const findmnt: CommandDef = {
  name: 'findmnt',
  summary: 'list mounted filesystems; --verify checks /etc/fstab',
  run(ctx) {
    if (ctx.args.includes('--verify') || ctx.args.includes('-x')) return verify(ctx, ctx.args.includes('--verbose'));
    const noHead = ctx.args.includes('-n') || ctx.args.includes('--noheadings');
    const fstab = ctx.args.includes('-s') || ctx.args.includes('--fstab');
    const ti = ctx.args.findIndex((a) => a === '-t' || a === '--types');
    const type = ti >= 0 ? ctx.args[ti + 1] : undefined;
    const ops = ctx.args.filter((a, i) => !a.startsWith('-') && !(ti >= 0 && i === ti + 1));
    const st = storageOf(ctx.state);
    let rows: string[][];
    if (fstab) rows = parseFstab(fstabText(ctx.state)).entries.map((e) => [e.target, e.source, e.fstype, e.options]);
    else {
      rows = [
        ...ctx.state.disks.map((d) => [d.mount, d.filesystem, d.fstype ?? (d.filesystem === 'tmpfs' ? 'tmpfs' : 'ext4'), st.mounts.find((m) => m.target === d.mount)?.options ?? (d.filesystem === 'tmpfs' ? 'rw,nosuid,nodev' : 'rw,relatime')]),
        ['/proc', 'proc', 'proc', 'rw,nosuid,nodev,noexec,relatime'],
        ['/sys', 'sysfs', 'sysfs', 'rw,nosuid,nodev,noexec,relatime'],
      ].sort((a, b) => (a[0] === '/' ? -1 : b[0] === '/' ? 1 : a[0] < b[0] ? -1 : 1));
    }
    if (type) rows = rows.filter((r) => r[2] === type);
    if (ops.length) {
      const want = ops.map((o) => canonical(st, o) ?? (o.startsWith('/') ? ctx.resolve(o) : o));
      rows = rows.filter((r) => want.includes(r[0]) || want.includes(r[1]) || want.includes(canonical(st, r[1]) ?? ''));
      if (!rows.length) return 1;
    } else if (!fstab && !type) {
      rows = rows.map((r, i) => (i === 0 ? r : [`${i === rows.length - 1 ? '└─' : '├─'}${r[0]}`, ...r.slice(1)]));
    }
    if (!rows.length) return 1;
    const all = noHead ? rows : [['TARGET', 'SOURCE', 'FSTYPE', 'OPTIONS'], ...rows];
    const w = [0, 1, 2].map((i) => Math.max(...all.map((r) => r[i].length)));
    ctx.out(all.map((r) => r.map((c, i) => (i < 3 ? c.padEnd(w[i]) : c)).join(' ') + '\n').join(''));
    return 0;
  },
};
