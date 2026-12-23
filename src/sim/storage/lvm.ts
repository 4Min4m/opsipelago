/** LVM: pvcreate/pvs/pvdisplay/pvremove, vgcreate/vgextend/vgs/vgdisplay/vgremove, lvcreate/lvextend/lvs/lvdisplay/lvremove. */
import type { CommandContext, CommandDef } from '../shell/types';
import { growFs } from './fs';
import { allocation, canonical, device, EXTENT_MiB, forgetDevice, inUse, lvByName, lvDev, lvmSize, mountOf, newLvmUuid, parseSize, pvExtents, signature, storageOf, syncDev, vgExtents } from './model';
import type { StorageState } from './types';

class LvmError extends Error {
  constructor(message: string, public code = 5) {
    super(message);
  }
}

type Run = (ctx: CommandContext, st: StorageState, args: Args) => number;

interface Args {
  ops: string[];
  opts: Record<string, string>;
  flags: Set<string>;
}

/** Options that take a value (short and long), the rest are flags. */
const VALUE_OPTS = new Set(['-n', '--name', '-L', '--size', '-l', '--extents', '-s', '--physicalextentsize', '-o', '--options', '--units', '-t', '--type']);

function parse(argv: string[]): Args {
  const a: Args = { ops: [], opts: {}, flags: new Set() };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    const eq = x.indexOf('=');
    if (x.startsWith('--') && eq > 0) a.opts[x.slice(0, eq)] = x.slice(eq + 1);
    else if (VALUE_OPTS.has(x)) a.opts[x] = argv[++i] ?? '';
    else if (/^-[nLl].+/.test(x)) a.opts[x.slice(0, 2)] = x.slice(2);
    else if (x.startsWith('-') && x.length > 1) {
      if (/^-[a-zA-Z]+$/.test(x) && !x.startsWith('--')) for (const c of x.slice(1)) a.flags.add(`-${c}`);
      else a.flags.add(x);
    } else a.ops.push(x);
  }
  return a;
}

const opt = (a: Args, s: string, l: string) => a.opts[s] ?? a.opts[l];
const yes = (ctx: CommandContext, a: Args) => a.flags.has('-y') || a.flags.has('--yes') || a.flags.has('-f') || a.flags.has('--force') || /^y/i.test(ctx.stdin.trim());

function lvm(name: string, summary: string, run: Run): CommandDef {
  return {
    name,
    summary,
    run(ctx) {
      if (ctx.state.user !== 'root') {
        ctx.err('  WARNING: Running as a non-root user. Functionality may be unavailable.\n  /run/lock/lvm/P_global:aux: open failed: Permission denied\n');
        return 5;
      }
      const st = storageOf(ctx.state);
      try {
        return run(ctx, st, parse(ctx.args));
      } catch (e) {
        if (!(e instanceof LvmError)) throw e;
        ctx.err(e.message + '\n');
        return e.code;
      } finally {
        syncDev(ctx.state);
      }
    },
  };
}

function makePv(ctx: CommandContext, st: StorageState, spec: string, force: boolean): string {
  const dev = canonical(st, spec);
  if (!dev) throw new LvmError(`  No device found for ${spec}.`);
  const d = device(st, dev)!;
  if (st.pvs[dev]) throw new LvmError(`  Can't initialize physical volume "${spec}" of volume group "${st.pvs[dev].vg}" without -ff\n  ${spec}: physical volume not initialized.`);
  const use = inUse(ctx.state, dev);
  if (use === 'mounted' || use === 'swap' || use === 'raid' || use === 'crypt') throw new LvmError(`  Can't open ${spec} exclusively.  Mounted filesystem?\n  Can't open ${spec} exclusively.  Mounted filesystem?`);
  if (d.kind === 'disk' && d.disk!.parts.length) throw new LvmError(`  Cannot use ${spec}: device is partitioned`);
  if (d.disk?.system) throw new LvmError(`  Cannot use ${spec}: device is partitioned`);
  const sig = signature(st, dev);
  if (sig && !force) {
    ctx.out(`WARNING: ${sig} signature detected on ${spec} at offset ${sig === 'ext4' ? 1080 : sig === 'swap' ? 4086 : sig === 'linux_raid_member' ? 4096 : 0}. Wipe it? [y/n]: `);
    if (!/^y/i.test(ctx.stdin.trim())) throw new LvmError(`[n]\n  Aborted wiping of ${sig}.\n  1 existing signature left on the device.`);
    ctx.out(`[y]\n  Wiping ${sig} signature on ${spec}.\n`);
  } else if (sig) ctx.out(`  Wiping ${sig} signature on ${spec}.\n`);
  forgetDevice(st, dev);
  st.pvs[dev] = { uuid: newLvmUuid(st, `pv:${dev}`) };
  if (pvExtents(st, dev) < 1) throw new LvmError(`  ${spec}: device is too small`);
  return dev;
}

const vgOf = (st: StorageState, name: string | undefined, cmd: string) => {
  if (!name) throw new LvmError(`  Please provide a volume group name\n  Run \`${cmd} --help' for more information.`, 3);
  const g = st.vgs[name];
  if (!g) throw new LvmError(`  Volume group "${name}" not found\n  Cannot process volume group ${name}`);
  return g;
};

// ------------------------------------------------------------------ physical volumes

export const pvcreate = lvm('pvcreate', 'initialize a disk or partition as an LVM physical volume', (ctx, st, a) => {
  if (!a.ops.length) throw new LvmError('  Please enter a physical volume path.\n  Run `pvcreate --help\' for more information.', 3);
  for (const spec of a.ops) {
    makePv(ctx, st, spec, a.flags.has('-f') || a.flags.has('-y') || a.flags.has('--yes') || a.flags.has('--force'));
    ctx.out(`  Physical volume "${spec}" successfully created.\n`);
  }
  return 0;
});

function table(ctx: CommandContext, head: string[], rows: string[][], right: number[]): void {
  const all = [head, ...rows];
  const w = head.map((_, i) => Math.max(...all.map((r) => r[i].length)));
  if (head[0] === 'PV') w[0] = Math.max(w[0], 10);
  ctx.out(all.map((r) => '  ' + r.map((c, i) => (r !== head && right.includes(i) ? c.padStart(w[i]) : c.padEnd(w[i]))).join(' ') + '\n').join(''));
}

export const pvs = lvm('pvs', 'list physical volumes', (ctx, st) => {
  const list = Object.keys(st.pvs).sort();
  if (!list.length) return 0;
  const rows = list.map((dev) => {
    const vg = st.pvs[dev].vg;
    const ext = pvExtents(st, dev);
    const used = vg ? allocation(st, vg).used[dev] ?? 0 : 0;
    const psize = vg ? ext * EXTENT_MiB : device(st, dev)!.sizeMiB;
    return [dev, vg ?? '', 'lvm2', vg ? 'a--' : '---', lvmSize(psize), lvmSize(vg ? (ext - used) * EXTENT_MiB : psize)];
  });
  table(ctx, ['PV', 'VG', 'Fmt', 'Attr', 'PSize', 'PFree'], rows, [4, 5]);
  return 0;
});

export const pvdisplay = lvm('pvdisplay', 'show physical volumes in detail', (ctx, st, a) => {
  const list = a.ops.length ? a.ops.map((o) => canonical(st, o) ?? o) : Object.keys(st.pvs).sort();
  for (const dev of list) {
    const pv = st.pvs[dev];
    if (!pv) throw new LvmError(`  Failed to find physical volume "${dev}".`);
    const ext = pvExtents(st, dev);
    const used = pv.vg ? allocation(st, pv.vg).used[dev] ?? 0 : 0;
    ctx.out(pv.vg
      ? `  --- Physical volume ---\n  PV Name               ${dev}\n  VG Name               ${pv.vg}\n  PV Size               ${lvmSize(device(st, dev)!.sizeMiB, true)} / not usable ${lvmSize(device(st, dev)!.sizeMiB - ext * EXTENT_MiB, true)}\n  Allocatable           yes ${used === ext ? '(but full)' : ''}\n  PE Size               4.00 MiB\n  Total PE              ${ext}\n  Free PE               ${ext - used}\n  Allocated PE          ${used}\n  PV UUID               ${pv.uuid}\n\n`
      : `  "${dev}" is a new physical volume of "${lvmSize(device(st, dev)!.sizeMiB, true)}"\n  --- NEW Physical volume ---\n  PV Name               ${dev}\n  VG Name               \n  PV Size               ${lvmSize(device(st, dev)!.sizeMiB, true)}\n  Allocatable           NO\n  PE Size               0   \n  Total PE              0\n  Free PE               0\n  Allocated PE          0\n  PV UUID               ${pv.uuid}\n\n`);
  }
  return 0;
});

export const pvremove = lvm('pvremove', 'remove the LVM label from a physical volume', (ctx, st, a) => {
  for (const spec of a.ops) {
    const dev = canonical(st, spec);
    const pv = dev ? st.pvs[dev] : undefined;
    if (!dev || !pv) throw new LvmError(`  No PV found on device ${spec}.`);
    if (pv.vg) throw new LvmError(`  PV ${spec} is used by VG ${pv.vg} so please use vgreduce first.\n  (If you are certain you need pvremove, then confirm by using --force twice.)`);
    delete st.pvs[dev];
    ctx.out(`  Labels on physical volume "${spec}" successfully wiped.\n`);
  }
  return 0;
});

// ------------------------------------------------------------------ volume groups

function addPvs(ctx: CommandContext, st: StorageState, vg: string, specs: string[], force: boolean): void {
  for (const spec of specs) {
    let dev = canonical(st, spec);
    if (!dev) throw new LvmError(`  No device found for ${spec}.`);
    if (st.pvs[dev]?.vg) throw new LvmError(`  Physical volume '${spec}' is already in volume group '${st.pvs[dev].vg}'\n  Unable to add physical volume '${spec}' to volume group '${st.pvs[dev].vg}'\n  /dev/${vg}: physical volume not initialized.`);
    if (!st.pvs[dev]) {
      dev = makePv(ctx, st, spec, force);
      ctx.out(`  Physical volume "${spec}" successfully created.\n`);
    }
    st.pvs[dev].vg = vg;
    if (!st.vgs[vg].pvs.includes(dev)) st.vgs[vg].pvs.push(dev);
  }
}

export const vgcreate = lvm('vgcreate', 'create a volume group from physical volumes', (ctx, st, a) => {
  const [name, ...pvList] = a.ops;
  if (!name) throw new LvmError('  Please provide volume group name and physical volumes\n  Run `vgcreate --help\' for more information.', 3);
  if (!pvList.length) throw new LvmError('  Please enter physical volume name(s)\n  Run `vgcreate --help\' for more information.', 3);
  if (!/^[A-Za-z0-9+_.][A-Za-z0-9+_.-]*$/.test(name)) throw new LvmError(`  Volume group name "${name}" has invalid characters.\n  Run \`vgcreate --help' for more information.`, 3);
  if (st.vgs[name]) throw new LvmError(`  /dev/${name}: already exists in filesystem\n  A volume group called ${name} already exists.`);
  st.vgs[name] = { uuid: newLvmUuid(st, `vg:${name}`), pvs: [], lvs: {} };
  try {
    addPvs(ctx, st, name, pvList, a.flags.has('-f') || a.flags.has('-y'));
  } catch (e) {
    for (const p of st.vgs[name].pvs) delete st.pvs[p].vg;
    delete st.vgs[name];
    throw e;
  }
  ctx.out(`  Volume group "${name}" successfully created\n`);
  return 0;
});

export const vgextend = lvm('vgextend', 'add physical volumes to a volume group', (ctx, st, a) => {
  const [name, ...pvList] = a.ops;
  vgOf(st, name, 'vgextend');
  if (!pvList.length) throw new LvmError('  Please enter physical volume(s)\n  Run `vgextend --help\' for more information.', 3);
  addPvs(ctx, st, name, pvList, a.flags.has('-f') || a.flags.has('-y'));
  ctx.out(`  Volume group "${name}" successfully extended\n`);
  return 0;
});

export const vgs = lvm('vgs', 'list volume groups', (ctx, st) => {
  const names = Object.keys(st.vgs).sort();
  if (!names.length) return 0;
  table(ctx, ['VG', '#PV', '#LV', '#SN', 'Attr', 'VSize', 'VFree'], names.map((n) => {
    const e = vgExtents(st, n);
    return [n, String(st.vgs[n].pvs.length), String(Object.keys(st.vgs[n].lvs).length), '0', 'wz--n-', lvmSize(e.total * EXTENT_MiB), lvmSize(e.free * EXTENT_MiB)];
  }), [1, 2, 3, 5, 6]);
  return 0;
});

export const vgdisplay = lvm('vgdisplay', 'show volume groups in detail', (ctx, st, a) => {
  const names = a.ops.length ? a.ops : Object.keys(st.vgs).sort();
  for (const n of names) {
    const g = vgOf(st, n, 'vgdisplay');
    const e = vgExtents(st, n);
    const lvCount = Object.keys(g.lvs).length;
    const open = Object.keys(g.lvs).filter((lv) => inUse(ctx.state, lvDev(n, lv))).length;
    ctx.out(`  --- Volume group ---\n  VG Name               ${n}\n  System ID             \n  Format                lvm2\n  Metadata Areas        ${g.pvs.length}\n  Metadata Sequence No  ${lvCount + g.pvs.length}\n  VG Access             read/write\n  VG Status             resizable\n  MAX LV                0\n  Cur LV                ${lvCount}\n  Open LV               ${open}\n  Max PV                0\n  Cur PV                ${g.pvs.length}\n  Act PV                ${g.pvs.length}\n  VG Size               ${lvmSize(e.total * EXTENT_MiB, true)}\n  PE Size               4.00 MiB\n  Total PE              ${e.total}\n  Alloc PE / Size       ${e.alloc} / ${lvmSize(e.alloc * EXTENT_MiB, true)}\n  Free  PE / Size       ${e.free} / ${lvmSize(e.free * EXTENT_MiB, true)}\n  VG UUID               ${g.uuid}\n\n`);
  }
  return 0;
});

export const vgremove = lvm('vgremove', 'remove a volume group', (ctx, st, a) => {
  for (const n of a.ops) {
    const g = vgOf(st, n, 'vgremove');
    const lvNames = Object.keys(g.lvs);
    for (const lv of lvNames) if (inUse(ctx.state, lvDev(n, lv))) throw new LvmError(`  Logical volume ${n}/${lv} contains a filesystem in use.`);
    if (lvNames.length) {
      if (!yes(ctx, a)) {
        ctx.out(`Do you really want to remove volume group "${n}" containing ${lvNames.length} logical volumes? [y/n]: `);
        throw new LvmError(`[n]\n  Volume group "${n}" not removed`);
      }
      for (const lv of lvNames) {
        forgetDevice(st, lvDev(n, lv));
        ctx.out(`  Logical volume "${lv}" successfully removed.\n`);
      }
    }
    for (const p of g.pvs) delete st.pvs[p].vg;
    delete st.vgs[n];
    ctx.out(`  Volume group "${n}" successfully removed\n`);
  }
  return 0;
});

// ------------------------------------------------------------------ logical volumes

/** -L/-l → extents for a new or resized LV (relative values add to `current`). */
function wantedExtents(st: StorageState, vg: string, a: Args, current: number, cmd: string): number {
  const L = opt(a, '-L', '--size');
  const l = opt(a, '-l', '--extents');
  if (L === undefined && l === undefined) throw new LvmError(cmd === 'lvcreate' ? '  Please specify either size or extents\n  Run `lvcreate --help\' for more information.' : '  Please specify either size or extents\n  Run `lvextend --help\' for more information.', 3);
  const plus = (L ?? l)!.startsWith('+');
  if ((L ?? l)!.startsWith('-')) throw new LvmError(`  opsipelago: shrinking logical volumes (${cmd} ${L ? '-L' : '-l'} -...) is not simulated`, 3);
  let ext: number;
  if (L !== undefined) {
    const mib = parseSize(L);
    if (mib === undefined) throw new LvmError(`  Invalid argument for --size: ${L}\n  Error during parsing of command line.`, 3);
    ext = Math.ceil(mib / EXTENT_MiB);
    if (mib % EXTENT_MiB) ext = Math.ceil(mib / EXTENT_MiB);
  } else {
    const m = /^\+?(\d+)(?:%(FREE|VG|PVS))?$/i.exec(l!);
    if (!m) throw new LvmError(`  Invalid argument for --extents: ${l}\n  Error during parsing of command line.`, 3);
    const e = vgExtents(st, vg);
    const n = Number(m[1]);
    ext = m[2] ? Math.floor((n / 100) * (m[2].toUpperCase() === 'FREE' ? e.free : e.total)) : n;
    if (m[2] && m[2].toUpperCase() !== 'FREE' && plus) ext = Math.floor((n / 100) * e.total);
  }
  return plus ? current + ext : ext;
}

export const lvcreate = lvm('lvcreate', 'create a logical volume (-n NAME -L SIZE | -l 100%FREE VG)', (ctx, st, a) => {
  const vg = a.ops[0];
  const name = opt(a, '-n', '--name');
  if (opt(a, '-s', '--snapshot') !== undefined || a.flags.has('--snapshot') || a.flags.has('-s') || a.flags.has('-T') || a.opts['--type']) throw new LvmError('  opsipelago: snapshots, thin pools and RAID logical volumes are not simulated', 3);
  const g = vgOf(st, vg, 'lvcreate');
  if (!name) throw new LvmError('  opsipelago: give the logical volume a name with -n NAME (automatic lvol0 names are not simulated)', 3);
  if (g.lvs[name]) throw new LvmError(`  Logical Volume "${name}" already exists in volume group "${vg}"`);
  const want = wantedExtents(st, vg, a, 0, 'lvcreate');
  const e = vgExtents(st, vg);
  if (want < 1) throw new LvmError(`  Unable to create LV with zero extents.`, 3);
  if (want > e.free) throw new LvmError(`  Volume group "${vg}" has insufficient free space (${e.free} extents): ${want} required.`);
  const seq = Math.max(0, ...Object.values(st.vgs).flatMap((x) => Object.values(x.lvs).map((l) => l.seq))) + 1;
  g.lvs[name] = { uuid: newLvmUuid(st, `lv:${vg}/${name}`), extents: want, seq };
  ctx.out(`  Logical volume "${name}" created.\n`);
  return 0;
});

function resize(ctx: CommandContext, st: StorageState, a: Args, cmd: 'lvextend' | 'lvresize'): number {
  const spec = a.ops[0];
  if (!spec) throw new LvmError(`  Please provide the logical volume name\n  Run \`${cmd} --help' for more information.`, 3);
  const found = lvByName(st, spec);
  if (!found) throw new LvmError(`  Failed to find logical volume "${spec.replace(/^\/dev\//, '')}"`);
  const [vg, lv] = found;
  const l = st.vgs[vg].lvs[lv];
  const want = wantedExtents(st, vg, a, l.extents, cmd);
  if (want < l.extents) throw new LvmError(`  opsipelago: shrinking logical volumes is not simulated (it needs the filesystem shrunk first; xfs cannot shrink at all)`, 3);
  if (want === l.extents) throw new LvmError(`  New size given (${want} extents) not larger than existing size (${l.extents} extents)`, 5);
  const free = vgExtents(st, vg).free;
  if (want - l.extents > free) throw new LvmError(`  Insufficient free space: ${want - l.extents} extents needed, but only ${free} available`);
  const before = l.extents;
  l.extents = want;
  ctx.out(`  Size of logical volume ${vg}/${lv} changed from ${lvmSize(before * EXTENT_MiB, true)} (${before} extents) to ${lvmSize(want * EXTENT_MiB, true)} (${want} extents).\n`);
  if (a.flags.has('-r') || a.flags.has('--resizefs')) {
    const dev = lvDev(vg, lv);
    const f = st.fs[dev];
    if (f && f.type !== 'swap') {
      if (f.type === 'ext4' && !mountOf(ctx.state, dev)) (f as { checked?: boolean }).checked = true;
      ctx.out(`  Logical volume ${vg}/${lv} successfully resized.\n`);
      const code = growFs(ctx.state, dev, ctx.out, ctx.err);
      return code;
    }
  }
  ctx.out(`  Logical volume ${vg}/${lv} successfully resized.\n`);
  return 0;
}

export const lvextend = lvm('lvextend', 'grow a logical volume (-L +1G | -l +100%FREE; -r also grows the filesystem)', (ctx, st, a) => resize(ctx, st, a, 'lvextend'));
export const lvresize = lvm('lvresize', 'resize a logical volume (growing is simulated; -r grows the filesystem)', (ctx, st, a) => resize(ctx, st, a, 'lvresize'));
export const lvreduce = lvm('lvreduce', 'not simulated', () => {
  throw new LvmError('  opsipelago: lvreduce is not simulated (shrinking needs the filesystem shrunk first; xfs cannot shrink at all)', 3);
});

export const lvs = lvm('lvs', 'list logical volumes', (ctx, st) => {
  const rows: string[][] = [];
  for (const vg of Object.keys(st.vgs).sort()) {
    for (const [lv, l] of Object.entries(st.vgs[vg].lvs).sort()) {
      const open = inUse(ctx.state, lvDev(vg, lv)) ? 'o' : '-';
      rows.push([lv, vg, `-wi-a${open}----`, lvmSize(l.extents * EXTENT_MiB), '', '', '', '', '', '', '', '']);
    }
  }
  if (!rows.length) return 0;
  table(ctx, ['LV', 'VG', 'Attr', 'LSize', 'Pool', 'Origin', 'Data%', 'Meta%', 'Move', 'Log', 'Cpy%Sync', 'Convert'], rows, [3]);
  return 0;
});

export const lvdisplay = lvm('lvdisplay', 'show logical volumes in detail', (ctx, st, a) => {
  const list: [string, string][] = a.ops.length
    ? a.ops.map((o) => {
        const f = lvByName(st, o);
        if (!f) throw new LvmError(`  Failed to find logical volume "${o.replace(/^\/dev\//, '')}"`);
        return f;
      })
    : Object.keys(st.vgs).sort().flatMap((vg) => Object.keys(st.vgs[vg].lvs).sort().map((lv): [string, string] => [vg, lv]));
  for (const [vg, lv] of list) {
    const l = st.vgs[vg].lvs[lv];
    const open = inUse(ctx.state, lvDev(vg, lv)) ? 1 : 0;
    ctx.out(`  --- Logical volume ---\n  LV Path                /dev/${vg}/${lv}\n  LV Name                ${lv}\n  VG Name                ${vg}\n  LV UUID                ${l.uuid}\n  LV Write Access        read/write\n  LV Status              available\n  # open                 ${open}\n  LV Size                ${lvmSize(l.extents * EXTENT_MiB, true)}\n  Current LE             ${l.extents}\n  Segments               ${allocation(st, vg).on[lv]?.length ?? 1}\n  Allocation             inherit\n  Read ahead sectors     auto\n  - currently set to     256\n  Block device           252:${l.seq - 1}\n\n`);
  }
  return 0;
});

export const lvremove = lvm('lvremove', 'remove a logical volume', (ctx, st, a) => {
  for (const spec of a.ops) {
    const found = lvByName(st, spec);
    if (!found) throw new LvmError(`  Failed to find logical volume "${spec.replace(/^\/dev\//, '')}"`);
    const [vg, lv] = found;
    const dev = lvDev(vg, lv);
    if (inUse(ctx.state, dev)) throw new LvmError(`  Logical volume ${vg}/${lv} contains a filesystem in use.`);
    if (!yes(ctx, a)) {
      ctx.out(`Do you really want to remove active logical volume ${vg}/${lv}? [y/n]: `);
      throw new LvmError(`[n]\n  Logical volume ${lv} not removed`);
    }
    if (!a.flags.has('-y') && !a.flags.has('-f') && !a.flags.has('--yes') && !a.flags.has('--force')) ctx.out(`Do you really want to remove active logical volume ${vg}/${lv}? [y/n]: y\n`);
    delete st.vgs[vg].lvs[lv];
    forgetDevice(st, dev);
    ctx.out(`  Logical volume "${lv}" successfully removed.\n`);
  }
  return 0;
});

export const lvmNotSimulated = ['vgreduce', 'pvmove', 'lvconvert', 'vgrename', 'lvrename', 'vgchange', 'lvchange'].map(
  (name): CommandDef => ({
    name,
    summary: 'not simulated',
    run(ctx) {
      ctx.err(`opsipelago: ${name} is not simulated\n`);
      return 1;
    },
  }),
);
