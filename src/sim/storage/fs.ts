/** Filesystems and swap: mkfs.ext4/xfs, mkswap, swapon/off, blkid, resize2fs, e2fsck, xfs_growfs, e2label, fallocate, dd. */
import { diskUsage, mountFor } from '../disk';
import type { SimState } from '../state';
import type { CommandContext, CommandDef } from '../shell/types';
import type { FileNode } from '../vfs/types';
import { nodeSize } from '../vfs/vfs';
import { canonical, device, devices, forgetDevice, hexOf, inUse, mdOf, mountOf, newFs, parseSize, partDev, refreshDisk, signature, storageOf, syncDev } from './model';
import { fstabText } from './mount';
import { parseFstab } from './model';
import { mdUuid } from './raid';
import type { FsType } from './types';

const E2 = 'mke2fs 1.47.0 (5-Feb-2023)';

/** Superblock backup locations for an ext4 of `blocks` 4k blocks. */
function backups(blocks: number): number[] {
  const out = new Set<number>();
  for (const base of [3, 5, 7]) for (let p = 1; p * 32768 < blocks; p *= base) if (p * 32768 < blocks) out.add(p * 32768);
  return [...out].sort((a, b) => a - b).slice(0, 12);
}

function xfsGeometry(dev: string, blocks: number): string {
  const ag = Math.ceil(blocks / 4);
  return `meta-data=${dev.padEnd(22)} isize=512    agcount=4, agsize=${ag} blks\n         =                       sectsz=512   attr=2, projid32bit=1\n         =                       crc=1        finobt=1, sparse=1, rmapbt=1\n         =                       reflink=1    bigtime=1 inobtcount=1 nrext64=0\ndata     =                       bsize=4096   blocks=${blocks}, imaxpct=25\n         =                       sunit=0      swidth=0 blks\nnaming   =version 2              bsize=4096   ascii-ci=0, ftype=1\nlog      =internal log           bsize=4096   blocks=16384, version=2\n         =                       sectsz=512   sunit=0 blks, lazy-count=1\nrealtime =none                   extsz=4096   blocks=0, rtextents=0\n`;
}

/** The signature already on a device (for "contains a ... file system" prompts). */
function existingSig(state: SimState, dev: string): string | undefined {
  const st = storageOf(state);
  const sig = signature(st, dev);
  if (sig) return sig;
  const d = device(st, dev);
  if (d?.kind === 'disk' && d.disk!.table) return d.disk!.table === 'gpt' ? 'gpt partition table' : 'dos partition table';
  return undefined;
}

function mkfs(ctx: CommandContext, type: FsType, args: string[]): number {
  let label: string | undefined;
  let force = false;
  let quiet = false;
  const ops: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-L') label = args[++i];
    else if (a === '-F' || a === '-f') force = true;
    else if (a === '-q') quiet = true;
    else if (a === '-t') i++;
    else if (/^-[mbiNOEn]$/.test(a)) i++;
    else ops.push(a);
  }
  const dev0 = ops[0];
  const ext = type === 'ext4';
  if (!dev0) {
    ctx.err(ext ? `Usage: mkfs.ext4 [-c|-l filename] [-b block-size] [-L volume-label] device [blocks-count]\n` : 'mkfs.xfs: no device name given in argument list\n');
    return 1;
  }
  const st = storageOf(ctx.state);
  const dev = canonical(st, dev0);
  if (ext && !quiet) ctx.out(E2 + '\n');
  if (!dev) {
    ctx.err(ext ? `The file ${dev0} does not exist and no size was specified.\n` : `mkfs.xfs: Error accessing specified device ${dev0}: No such file or directory\n`);
    return 1;
  }
  if (ctx.state.user !== 'root') {
    ctx.err(ext ? `mkfs.ext4: Permission denied while trying to determine filesystem size\n` : `mkfs.xfs: cannot open ${dev0}: Permission denied\n`);
    return 1;
  }
  const use = inUse(ctx.state, dev);
  if (use === 'mounted' || use === 'swap') {
    ctx.err(ext ? `${dev0} is mounted; will not make a filesystem here!\n` : `mkfs.xfs: ${dev0} contains a mounted filesystem\n`);
    return 1;
  }
  if (use) {
    ctx.err(ext ? `${dev0} is apparently in use by the system; will not make a filesystem here!\n` : `mkfs.xfs: cannot open ${dev0}: Device or resource busy\n`);
    return 1;
  }
  const sig = existingSig(ctx.state, dev);
  if (sig && !force) {
    if (!ext) {
      ctx.err(sig.includes('partition table') ? `mkfs.xfs: ${dev0} appears to contain a partition table (${sig.split(' ')[0]}).\nmkfs.xfs: Use the -f option to force overwrite.\n` : `mkfs.xfs: ${dev0} appears to contain an existing filesystem (${sig}).\nmkfs.xfs: Use the -f option to force overwrite.\n`);
      return 1;
    }
    ctx.out(sig.includes('partition table') ? `Found a ${sig} in ${dev0}\nProceed anyway? (y,N) ` : `${dev0} contains a ${sig} file system${st.fs[dev]?.label ? ` labelled '${st.fs[dev].label}'` : ''}\nProceed anyway? (y,N) `);
    if (!/^y/i.test(ctx.stdin.trim())) {
      ctx.out('\n');
      return 1;
    }
    ctx.out('\n');
  }
  const size = device(st, dev)!.sizeMiB;
  if (!ext && size < 300) {
    ctx.err('Filesystem must be larger than 300MB.\n');
    return 1;
  }
  const d = device(st, dev)!;
  if (d.kind === 'disk') {
    for (const p of d.disk!.parts) forgetDevice(st, partDev(d.disk!.name, p.num));
    d.disk!.parts = [];
    delete d.disk!.table;
  }
  forgetDevice(st, dev);
  const f = newFs(ctx.state, dev, type, size, label);
  const blocks = size * 256;
  if (quiet) {
    // -q: no report, like the real tools.
  } else if (ext) {
    const b = backups(blocks);
    ctx.out(`${d.kind === 'lvm' || d.kind === 'crypt' ? '' : 'Discarding device blocks: done                            \n'}Creating filesystem with ${blocks} 4k blocks and ${size * 64} inodes\nFilesystem UUID: ${f.uuid}\n${b.length ? `Superblock backups stored on blocks: \n\t${b.join(', ')}\n\n` : '\n'}Allocating group tables: done                            \nWriting inode tables: done                            \nCreating journal (${Math.min(262144, Math.max(1024, blocks >> 6))} blocks): done\nWriting superblocks and filesystem accounting information: done\n\n`);
  } else ctx.out(xfsGeometry(dev0, blocks) + 'Discarding blocks...Done.\n');
  syncDev(ctx.state);
  return 0;
}

const mkfsDef = (name: string, type: FsType): CommandDef => ({ name, summary: `make an ${type} filesystem (-L label, ${type === 'xfs' ? '-f' : '-F'} to overwrite)`, run: (ctx) => mkfs(ctx, type, ctx.args) });

export const mkfsExt4 = mkfsDef('mkfs.ext4', 'ext4');
export const mkfsXfs = mkfsDef('mkfs.xfs', 'xfs');
export const mke2fs: CommandDef = {
  name: 'mke2fs',
  summary: 'make an ext2/3/4 filesystem (-t ext4)',
  run(ctx) {
    const t = ctx.args.indexOf('-t');
    const type = t >= 0 ? ctx.args[t + 1] : 'ext4';
    if (type !== 'ext4') {
      ctx.err(`opsipelago: only ext4 and xfs filesystems are simulated (mke2fs -t ${type})\n`);
      return 1;
    }
    return mkfs(ctx, 'ext4', ctx.args);
  },
};
export const mkfsCmd: CommandDef = {
  name: 'mkfs',
  summary: 'make a filesystem (-t ext4|xfs)',
  run(ctx) {
    const t = ctx.args.indexOf('-t');
    const type = t >= 0 ? ctx.args[t + 1] : undefined;
    if (type !== 'ext4' && type !== 'xfs') {
      ctx.err(`opsipelago: give the type: mkfs -t ext4 DEVICE or mkfs -t xfs DEVICE (only ext4 and xfs are simulated)\n`);
      return 1;
    }
    return mkfs(ctx, type, ctx.args);
  },
};
export const mkfsOther = ['mkfs.ext2', 'mkfs.ext3', 'mkfs.btrfs', 'mkfs.vfat'].map(
  (name): CommandDef => ({
    name,
    summary: 'not simulated (use mkfs.ext4 or mkfs.xfs)',
    run(ctx) {
      ctx.err(`opsipelago: ${name} is not simulated; use mkfs.ext4 or mkfs.xfs\n`);
      return 1;
    },
  }),
);

// ------------------------------------------------------------------ swap

/** A swap file or device: the canonical device, or the absolute path of a regular file. */
function swapTarget(ctx: CommandContext, spec: string): { key: string; sizeMiB: number; file?: FileNode } | undefined {
  const st = storageOf(ctx.state);
  const dev = canonical(st, spec);
  if (dev) return { key: dev, sizeMiB: device(st, dev)!.sizeMiB };
  if (spec.startsWith('/dev/') || /^(UUID|LABEL)=/.test(spec)) return undefined;
  const abs = ctx.resolve(spec);
  try {
    const node = ctx.vfs.lookup(abs);
    if (node.type !== 'file') return undefined;
    return { key: abs, sizeMiB: Math.floor(nodeSize(node) / 1048576), file: node };
  } catch {
    return undefined;
  }
}

export const mkswap: CommandDef = {
  name: 'mkswap',
  summary: 'set up a swap area on a device or file (-L label)',
  run(ctx) {
    const li = ctx.args.indexOf('-L');
    const label = li >= 0 ? ctx.args[li + 1] : undefined;
    const spec = ctx.args.filter((a, i) => !a.startsWith('-') && !(li >= 0 && i === li + 1))[0];
    if (!spec) {
      ctx.err('mkswap: error: Nowhere to set up swap on?\nTry \'mkswap --help\' for more information.\n');
      return 1;
    }
    const t = swapTarget(ctx, spec);
    if (!t) {
      ctx.err(`mkswap: cannot open ${spec}: No such file or directory\n`);
      return 1;
    }
    if (ctx.state.user !== 'root') {
      ctx.err(`mkswap: cannot open ${spec}: Permission denied\n`);
      return 1;
    }
    const use = inUse(ctx.state, t.key);
    if (use) {
      ctx.err(`mkswap: error: ${spec} is mounted; will not make swapspace\n`);
      return 1;
    }
    if (t.sizeMiB < 1) {
      ctx.err('mkswap: error: swap area needs to be at least 40 KiB\n');
      return 1;
    }
    if (t.file && t.file.mode & 0o077) ctx.note(`mkswap: ${t.key}: insecure permissions 0${(t.file.mode & 0o777).toString(8)}, fix with: chmod 0600 ${t.key}\n`);
    const st = storageOf(ctx.state);
    forgetDevice(st, t.key);
    const f = newFs(ctx.state, t.key, 'swap', t.sizeMiB, label);
    ctx.out(`Setting up swapspace version 1, size = ${t.sizeMiB} MiB (${t.sizeMiB * 1048576 - 4096} bytes)\n${label ? `LABEL=${label}` : 'no label'}, UUID=${f.uuid}\n`);
    syncDev(ctx.state);
    return 0;
  },
};

function activate(ctx: CommandContext, spec: string, quietBusy = false): number {
  const st = storageOf(ctx.state);
  const t = swapTarget(ctx, spec);
  if (!t) {
    ctx.err(/^(UUID|LABEL)=/.test(spec) ? `swapon: cannot find the device for ${spec}\n` : `swapon: cannot open ${spec}: No such file or directory\n`);
    return 1;
  }
  if (ctx.state.user !== 'root') {
    ctx.err(`swapon: ${spec}: swapon failed: Operation not permitted\n`);
    return 1;
  }
  if (st.fs[t.key]?.type !== 'swap') {
    ctx.err(`swapon: ${t.key}: read swap header failed\n`);
    return 1;
  }
  if (st.swaps.includes(t.key)) {
    if (quietBusy) return 0;
    ctx.err(`swapon: ${t.key}: swapon failed: Device or resource busy\n`);
    return 1;
  }
  if (t.file && t.file.mode & 0o077) ctx.note(`swapon: ${t.key}: insecure permissions 0${(t.file.mode & 0o777).toString(8)}, 0600 suggested.\n`);
  st.swaps.push(t.key);
  return 0;
}

export const swapKb = (state: SimState) => {
  const st = state.storage;
  return st ? st.swaps.reduce((s, k) => s + (st.fs[k]?.sizeMiB ?? 0) * 1024 - 4, 0) : 0;
};

export const swapon: CommandDef = {
  name: 'swapon',
  summary: 'enable swap (a device, a file, or -a from /etc/fstab); --show lists it',
  run(ctx) {
    const st = storageOf(ctx.state);
    const ops = ctx.args.filter((a) => !a.startsWith('-'));
    if (ctx.args.includes('-s') || ctx.args.includes('--summary')) {
      ctx.out('Filename\t\t\t\tType\t\tSize\t\tUsed\t\tPriority\n' + st.swaps.map((k, i) => `${k.padEnd(40)}${k.startsWith('/dev/') ? 'partition' : 'file     '}\t${st.fs[k].sizeMiB * 1024 - 4}\t\t0\t\t-${i + 2}\n`).join(''));
      return 0;
    }
    if (ctx.args.includes('-a') || ctx.args.includes('--all')) {
      let code = 0;
      for (const e of parseFstab(fstabText(ctx.state)).entries) if (e.fstype === 'swap' && !e.options.split(',').includes('noauto')) code = activate(ctx, e.source, true) || code;
      return code;
    }
    if (!ops.length) {
      if (!st.swaps.length) return 0;
      const rows = [['NAME', 'TYPE', 'SIZE', 'USED', 'PRIO'], ...st.swaps.map((k, i) => [k, k.startsWith('/dev/') ? 'partition' : 'file', `${Math.round((st.fs[k].sizeMiB / 1024) * 10) / 10}G`.replace(/^0\.(\d)G$/, (_, d) => `${Number(d) * 102}M`).replace('.0G', 'G'), '0B', `-${i + 2}`])];
      const w = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
      ctx.out(rows.map((r) => r.map((c, i) => (i === 0 || i === 1 ? c.padEnd(w[i]) : c.padStart(w[i]))).join(' ') + '\n').join(''));
      return 0;
    }
    let code = 0;
    for (const op of ops) code = activate(ctx, op) || code;
    return code;
  },
};

export const swapoff: CommandDef = {
  name: 'swapoff',
  summary: 'disable swap (a device, a file, or -a)',
  run(ctx) {
    const st = storageOf(ctx.state);
    if (ctx.state.user !== 'root') {
      ctx.err(`swapoff: ${ctx.args.find((a) => !a.startsWith('-')) ?? ''}: swapoff failed: Operation not permitted\n`);
      return 1;
    }
    if (ctx.args.includes('-a')) {
      st.swaps = [];
      return 0;
    }
    let code = 0;
    for (const op of ctx.args.filter((a) => !a.startsWith('-'))) {
      const t = swapTarget(ctx, op);
      if (!t || !st.swaps.includes(t.key)) {
        ctx.err(t ? `swapoff: ${t.key}: swapoff failed: Invalid argument\n` : `swapoff: cannot find the device for ${op}\n`);
        code = 1;
        continue;
      }
      st.swaps = st.swaps.filter((k) => k !== t.key);
    }
    return code;
  },
};

// ------------------------------------------------------------------ blkid

export const blkid: CommandDef = {
  name: 'blkid',
  summary: 'show block device attributes: UUID, LABEL, TYPE (-s TAG -o value)',
  run(ctx) {
    const st = storageOf(ctx.state);
    const tags: string[] = [];
    let format = 'full';
    const ops: string[] = [];
    for (let i = 0; i < ctx.args.length; i++) {
      const a = ctx.args[i];
      if (a === '-s') tags.push(ctx.args[++i]);
      else if (a === '-o') format = ctx.args[++i];
      else if (a === '-U' || a === '-L') {
        const dev = canonical(st, `${a === '-U' ? 'UUID' : 'LABEL'}=${ctx.args[++i]}`);
        if (!dev) return 2;
        ctx.out(dev + '\n');
        return 0;
      } else if (a === '-c' || a === '-p') {
        if (a === '-c') i++;
      } else ops.push(a);
    }
    const attrs = (dev: string): [string, string][] => {
      const d = device(st, dev);
      const f = st.fs[dev];
      const out: [string, string][] = [];
      if (f?.label) out.push(['LABEL', f.label]);
      if (f) out.push(['UUID', f.uuid]);
      else if (st.pvs[dev]) out.push(['UUID', st.pvs[dev].uuid]);
      const luks = st.luks?.[dev];
      const raid = mdOf(st, dev)?.array;
      if (luks) out.push(['UUID', luks.uuid], ...(luks.label ? [['LABEL', luks.label] as [string, string]] : []), ['TYPE', 'crypto_LUKS']);
      else if (raid || st.mdStale?.[dev]) out.push(['UUID', mdUuid(raid?.uuid ?? st.mdStale![dev])], ...(raid ? [['LABEL', raid.name] as [string, string]] : []), ['TYPE', 'linux_raid_member']);
      if (f && f.type !== 'swap') out.push(['BLOCK_SIZE', f.type === 'xfs' ? '512' : '4096']);
      if (f) out.push(['TYPE', f.type]);
      else if (st.pvs[dev]) out.push(['TYPE', 'LVM2_member']);
      else if (d?.kind === 'disk' && d.disk!.table) out.push(['PTUUID', d.disk!.tableId!.toLowerCase()], ['PTTYPE', d.disk!.table]);
      if (d?.part) {
        if (d.part.name) out.push(['PARTLABEL', d.part.name]);
        out.push(['PARTUUID', d.part.uuid]);
      }
      return out;
    };
    const list = ops.length ? ops.map((o) => canonical(st, o) ?? o) : devices(st).map((d) => d.dev).filter((d) => attrs(d).length);
    let code = 0;
    for (const dev of list) {
      let a = device(st, dev) ? attrs(dev) : [];
      if (tags.length) a = a.filter(([k]) => tags.includes(k));
      if (!a.length) {
        code = 2;
        continue;
      }
      if (format === 'value') ctx.out(a.map(([, v]) => v + '\n').join(''));
      else if (format === 'export') ctx.out(`DEVNAME=${dev}\n` + a.map(([k, v]) => `${k}=${v}\n`).join('') + '\n');
      else ctx.out(`${dev}: ${a.map(([k, v]) => `${k}="${v}"`).join(' ')}\n`);
    }
    return code;
  },
};

// ------------------------------------------------------------------ resizing

/** Grow a filesystem to fill its device (resize2fs / xfs_growfs). Returns the output, or an error. */
export function growFs(state: SimState, dev: string, out: (s: string) => void, err: (s: string) => void): number {
  const st = storageOf(state);
  const f = st.fs[dev];
  const size = device(st, dev)!.sizeMiB;
  const m = mountOf(state, dev);
  if (f.type === 'xfs') {
    if (!m) {
      err(`xfs_growfs: ${dev} is not a mounted XFS filesystem\n`);
      return 1;
    }
    out(xfsGeometry(dev, f.sizeMiB * 256) + (size > f.sizeMiB ? `data blocks changed from ${f.sizeMiB * 256} to ${size * 256}\n` : ''));
    f.sizeMiB = size;
    refreshDisk(state, dev);
    return 0;
  }
  out('resize2fs 1.47.0 (5-Feb-2023)\n');
  if (size === f.sizeMiB) {
    out(`The filesystem is already ${size * 256} (4k) blocks long.  Nothing to do!\n\n`);
    return 0;
  }
  if (size < f.sizeMiB) {
    if (m) {
      err('resize2fs: On-line shrinking not supported\n');
      return 1;
    }
    err('opsipelago: shrinking a filesystem is not simulated\n');
    return 1;
  }
  if (!m) {
    if (!(f as { checked?: boolean }).checked) {
      out(`Please run 'e2fsck -f ${dev}' first.\n\n`);
      return 1;
    }
    out(`Resizing the filesystem on ${dev} to ${size * 256} (4k) blocks.\nThe filesystem on ${dev} is now ${size * 256} (4k) blocks long.\n\n`);
  } else out(`Filesystem at ${dev} is mounted on ${m.target}; on-line resizing required\nold_desc_blocks = 1, new_desc_blocks = 1\nThe filesystem on ${dev} is now ${size * 256} (4k) blocks long.\n\n`);
  f.sizeMiB = size;
  delete (f as { checked?: boolean }).checked;
  refreshDisk(state, dev);
  return 0;
}

export const resize2fs: CommandDef = {
  name: 'resize2fs',
  summary: 'grow an ext4 filesystem to the size of its device (works while mounted)',
  run(ctx) {
    const spec = ctx.args.find((a) => !a.startsWith('-'));
    if (!spec) {
      ctx.err('Usage: resize2fs [-d debug_flags] [-f] [-F] [-M] [-P] [-p] device [-b|-s|new_size] [-S RAID-stride] [-z undo_file]\n\n');
      return 1;
    }
    const st = storageOf(ctx.state);
    const dev = canonical(st, spec);
    if (!dev) {
      ctx.out('resize2fs 1.47.0 (5-Feb-2023)\n');
      ctx.err(`resize2fs: No such file or directory while trying to open ${spec}\nCouldn't find valid filesystem superblock.\n`);
      return 1;
    }
    if (ctx.state.user !== 'root') {
      ctx.out('resize2fs 1.47.0 (5-Feb-2023)\n');
      ctx.err(`resize2fs: Permission denied while trying to open ${spec}\nCouldn't find valid filesystem superblock.\n`);
      return 1;
    }
    if (st.fs[dev]?.type !== 'ext4') {
      ctx.out('resize2fs 1.47.0 (5-Feb-2023)\n');
      ctx.err(`resize2fs: Bad magic number in super-block while trying to open ${spec}\nCouldn't find valid filesystem superblock.\n`);
      return 1;
    }
    return growFs(ctx.state, dev, ctx.out, ctx.err);
  },
};

export const e2fsck: CommandDef = {
  name: 'e2fsck',
  summary: 'check an ext4 filesystem (unmounted; -f to force)',
  run(ctx) {
    const spec = ctx.args.find((a) => !a.startsWith('-'));
    const st = storageOf(ctx.state);
    const dev = spec ? canonical(st, spec) : undefined;
    ctx.out('e2fsck 1.47.0 (5-Feb-2023)\n');
    if (!dev || st.fs[dev]?.type !== 'ext4') {
      ctx.err(`e2fsck: ${dev ? 'Bad magic number in super-block' : 'No such file or directory'} while trying to open ${spec ?? ''}\n`);
      return 8;
    }
    if (ctx.state.user !== 'root') {
      ctx.err(`e2fsck: Permission denied while trying to open ${spec}\n`);
      return 8;
    }
    if (mountOf(ctx.state, dev)) {
      ctx.err(`${spec} is mounted.\ne2fsck: Cannot continue, aborting.\n\n\n`);
      return 8;
    }
    const f = st.fs[dev];
    (f as { checked?: boolean }).checked = true;
    ctx.out(`Pass 1: Checking inodes, blocks, and sizes\nPass 2: Checking directory structure\nPass 3: Checking directory connectivity\nPass 4: Checking reference counts\nPass 5: Checking group summary information\n${f.label ?? spec}: 11/${f.sizeMiB * 64} files (0.0% non-contiguous), ${Math.round(f.sizeMiB * 256 * 0.02)}/${f.sizeMiB * 256} blocks\n`);
    return 0;
  },
};

export const xfsGrowfs: CommandDef = {
  name: 'xfs_growfs',
  summary: 'grow a mounted xfs filesystem to the size of its device',
  run(ctx) {
    const spec = ctx.args.find((a) => !a.startsWith('-'));
    const st = storageOf(ctx.state);
    if (!spec) {
      ctx.err('Usage: xfs_growfs [options] mountpoint\n');
      return 1;
    }
    const dev = canonical(st, spec) ?? st.mounts.find((m) => m.target === ctx.resolve(spec))?.source;
    if (!dev || st.fs[dev]?.type !== 'xfs') {
      ctx.err(`xfs_growfs: ${spec} is not a mounted XFS filesystem\n`);
      return 1;
    }
    if (ctx.state.user !== 'root') {
      ctx.err(`xfs_growfs: cannot open ${spec}: Permission denied\n`);
      return 1;
    }
    return growFs(ctx.state, dev, ctx.out, ctx.err);
  },
};

export const e2label: CommandDef = {
  name: 'e2label',
  summary: 'show or set the label of an ext4 filesystem',
  run(ctx) {
    const [spec, label] = ctx.args;
    const st = storageOf(ctx.state);
    const dev = spec ? canonical(st, spec) : undefined;
    if (!dev || st.fs[dev]?.type !== 'ext4') {
      ctx.err(`e2label: ${dev ? 'Bad magic number in super-block' : 'No such file or directory'} while trying to open ${spec ?? ''}\nCouldn't find valid filesystem superblock.\n`);
      return 1;
    }
    if (label === undefined) {
      ctx.out((st.fs[dev].label ?? '') + '\n');
      return 0;
    }
    if (ctx.state.user !== 'root') {
      ctx.err(`e2label: Permission denied while trying to open ${spec}\n`);
      return 1;
    }
    st.fs[dev].label = label;
    syncDev(ctx.state);
    return 0;
  },
};

// ------------------------------------------------------------------ files of a given size

function makeSized(ctx: CommandContext, prog: string, path: string, bytes: number, random = false): number {
  const abs = ctx.resolve(path);
  const disk = mountFor(ctx.state.disks, abs);
  if (disk && diskUsage(ctx.state, disk).availKb * 1024 < bytes) {
    ctx.err(prog === 'dd' ? `dd: error writing '${path}': No space left on device\n` : `fallocate: fallocate failed: No space left on device\n`);
    return 1;
  }
  try {
    ctx.vfs.writeFile(abs, '');
    const node = ctx.vfs.lookup(abs) as FileNode;
    // Random data (a key file) needs content of its own: two of them must differ.
    if (random) node.content = hexOf(`random:${ctx.state.clock}:${ctx.state.nextPid++}`, Math.min(bytes, 64));
    node.size = bytes;
  } catch (e) {
    ctx.err(`${prog}: ${prog === 'dd' ? `failed to open '${path}'` : path}: ${(e as Error).message.replace(/^\w+: /, '')}\n`);
    return 1;
  }
  return 0;
}

export const fallocate: CommandDef = {
  name: 'fallocate',
  summary: 'preallocate a file of a given size (-l 1G FILE)',
  run(ctx) {
    const li = ctx.args.findIndex((a) => a === '-l' || a === '--length');
    const len = li >= 0 ? parseSize(ctx.args[li + 1] ?? '', 'b') : undefined;
    const file = ctx.args.filter((a, i) => !a.startsWith('-') && !(li >= 0 && i === li + 1))[0];
    if (len === undefined || !file) {
      ctx.err(len === undefined ? 'fallocate: no length argument specified\n' : 'fallocate: no filename specified\n');
      return 1;
    }
    return makeSized(ctx, 'fallocate', file, Math.round(len * 1048576));
  },
};

/** dd's human sizes: none below 1 kB, "4.1 kB, 4.0 KiB", then MB and GB. */
function ddSize(bytes: number): string {
  if (bytes < 1000) return '';
  if (bytes >= 1e6) return ` (${bytes >= 1e9 ? (bytes / 1e9).toFixed(1) + ' GB' : (bytes / 1e6).toFixed(0) + ' MB'}, ${(bytes / 1073741824).toFixed(1)} GiB)`;
  return ` (${(bytes / 1000).toFixed(1)} kB${bytes >= 1024 ? `, ${(bytes / 1024).toFixed(1)} KiB` : ''})`;
}

export const dd: CommandDef = {
  name: 'dd',
  summary: 'copy blocks (simulated: if=/dev/zero of=FILE bs=1M count=N to make a file of zeros)',
  run(ctx) {
    const kv = Object.fromEntries(ctx.args.map((a) => a.split('=')).filter((p) => p.length === 2));
    if (!['/dev/zero', '/dev/urandom', '/dev/random'].includes(kv.if ?? '') || !kv.of) {
      ctx.err('opsipelago: only dd if=/dev/zero of=FILE bs=SIZE count=N is simulated\n');
      return 1;
    }
    const bs = parseSize(kv.bs ?? '512', 'b') ?? 0;
    const count = Number(kv.count ?? 0);
    const bytes = Math.round(bs * 1048576) * count;
    const code = makeSized(ctx, 'dd', kv.of, bytes, kv.if !== '/dev/zero');
    if (code) return code;
    if (kv.status !== 'none') {
      ctx.note(`${count}+0 records in\n${count}+0 records out\n${bytes} bytes${ddSize(bytes)} copied, ${(bytes / 9e8).toFixed(4)} s, 900 MB/s\n`);
    }
    return 0;
  },
};

