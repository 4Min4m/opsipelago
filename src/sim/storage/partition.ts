/** Partition tables: parted (scripted), fdisk -l and fdisk driven from stdin, wipefs, partprobe. */
import type { CommandContext, CommandDef } from '../shell/types';
import { device, devices, forgetDevice, inUse, mdOf, newUuid, partDev, signature, storageOf, syncDev } from './model';
import { mdUuid } from './raid';
import type { BlockDisk, Partition, StorageState } from './types';

const TYPE_NAMES = {
  gpt: { linux: 'Linux filesystem', lvm: 'Linux LVM', swap: 'Linux swap' },
  dos: { linux: 'Linux', lvm: 'Linux LVM', swap: 'Linux swap / Solaris' },
} as const;

function diskFor(ctx: CommandContext, dev: string, prog: string): BlockDisk | number {
  const st = storageOf(ctx.state);
  const d = st.disks.find((x) => `/dev/${x.name}` === dev);
  if (!d) {
    if (device(st, dev)) {
      ctx.err(prog === 'parted' ? `Error: ${dev} is a partition, not a whole disk.\n` : `fdisk: cannot use ${dev}: not a whole disk\n`);
      return 1;
    }
    ctx.err(prog === 'parted' ? `Error: Could not stat device ${dev} - No such file or directory.\n` : `fdisk: cannot open ${dev}: No such file or directory\n`);
    return 1;
  }
  if (ctx.state.user !== 'root') {
    ctx.err(prog === 'parted' ? `Error: Error opening ${dev}: Permission denied\n` : `fdisk: cannot open ${dev}: Permission denied\n`);
    return 1;
  }
  return d;
}

const usableEnd = (d: BlockDisk) => d.sizeMiB - (d.table === 'gpt' ? 1 : 0);
const nextNum = (d: BlockDisk) => {
  for (let n = 1; ; n++) if (!d.parts.some((p) => p.num === n)) return n;
};
const overlaps = (d: BlockDisk, start: number, size: number) => d.parts.some((p) => start < p.startMiB + p.sizeMiB && p.startMiB < start + size);
const partsBusy = (ctx: CommandContext, d: BlockDisk) => d.system || !!inUse(ctx.state, `/dev/${d.name}`) || d.parts.some((p) => inUse(ctx.state, partDev(d.name, p.num)));

function newTable(st: StorageState, d: BlockDisk, table: 'gpt' | 'dos'): void {
  for (const p of d.parts) forgetDevice(st, partDev(d.name, p.num));
  forgetDevice(st, `/dev/${d.name}`);
  d.parts = [];
  d.table = table;
  d.tableId = newUuid(st, `table:${d.name}`).toUpperCase();
}

function addPart(st: StorageState, d: BlockDisk, num: number, startMiB: number, sizeMiB: number, type: Partition['type'], name?: string): void {
  d.parts.push({ num, startMiB, sizeMiB, type, uuid: newUuid(st, `part:${d.name}${num}`), ...(name ? { name } : {}) });
  d.parts.sort((a, b) => a.num - b.num);
  forgetDevice(st, partDev(d.name, num));
}

// ------------------------------------------------------------------ parted

/** "1MiB", "50%", "2GB", "2048s", "100" (MB) → MiB on this disk. */
function partedPos(text: string, d: BlockDisk): number | undefined {
  const m = /^(-?\d+(?:\.\d+)?)(%|s|B|kB|KiB|MB|MiB|GB|GiB|TB|TiB)?$/i.exec(text);
  if (!m) return undefined;
  const v = Number(m[1]);
  const unit = (m[2] ?? 'MB').toLowerCase();
  if (unit === '%') return Math.round((v / 100) * usableEnd(d) * 1000) / 1000;
  const bytes: Record<string, number> = { s: 512, b: 1, kb: 1e3, kib: 1024, mb: 1e6, mib: 1048576, gb: 1e9, gib: 1073741824, tb: 1e12, tib: 1099511627776 };
  const mib = (v * bytes[unit]) / 1048576;
  return v < 0 ? usableEnd(d) + mib : mib;
}

/** parted's compact units: 1049kB, 5369MB, 21.5GB. */
function compact(bytes: number): string {
  const units: [string, number][] = [['TB', 1e12], ['GB', 1e9], ['MB', 1e6], ['kB', 1e3]];
  for (const [u, f] of units) {
    const v = bytes / f;
    if (v >= 10) return `${v >= 100 ? Math.round(v) : Math.round(v * 10) / 10}${u}`;
  }
  return `${bytes}B`;
}

function partedPrint(ctx: CommandContext, d: BlockDisk): string {
  const st = storageOf(ctx.state);
  const B = 1048576;
  let out = `Model: ${d.model} (scsi)\nDisk /dev/${d.name}: ${compact(d.sizeMiB * B)}\nSector size (logical/physical): 512B/512B\nPartition Table: ${d.table === 'dos' ? 'msdos' : d.table ?? 'unknown'}\nDisk Flags: \n\n`;
  if (!d.table) return out;
  const head = d.table === 'gpt' ? ['Number', 'Start', 'End', 'Size', 'File system', 'Name', 'Flags'] : ['Number', 'Start', 'End', 'Size', 'Type', 'File system', 'Flags'];
  const rows = d.parts.map((p) => {
    const f = st.fs[partDev(d.name, p.num)];
    const fsName = f ? (f.type === 'swap' ? 'linux-swap(v1)' : f.type) : '';
    const flag = p.type === 'lvm' ? 'lvm' : p.type === 'swap' ? 'swap' : '';
    const pos = [` ${p.num}`, compact(p.startMiB * B), compact((p.startMiB + p.sizeMiB) * B - 1), compact(p.sizeMiB * B)];
    return d.table === 'gpt' ? [...pos, fsName, p.name ?? '', flag] : [...pos, 'primary', fsName, flag];
  });
  const all = [head, ...rows];
  const w = head.map((_, i) => Math.max(...all.map((r) => r[i].length)));
  out += all.map((r) => r.map((c, i) => c.padEnd(w[i])).join('  ').trimEnd() + '\n').join('');
  return out + '\n';
}

export const parted: CommandDef = {
  name: 'parted',
  summary: 'partition a disk (scripted: parted -s /dev/sdb mklabel gpt mkpart data 1MiB 100%)',
  run(ctx) {
    const args = [...ctx.args];
    let script = false;
    const words: string[] = [];
    for (const a of args) {
      if (a === '-s' || a === '--script') script = true;
      else if (a === '-a' || a === '--align') continue;
      else if (/^(optimal|minimal|none|cylinder)$/.test(a) && words.length === 1) continue;
      else if (a === '-l' || a === '--list') {
        if (ctx.state.user !== 'root') {
          ctx.err('Error: Error opening /dev/sda: Permission denied\n');
          return 1;
        }
        ctx.out(storageOf(ctx.state).disks.map((d) => partedPrint(ctx, d)).join(''));
        return 0;
      } else words.push(a);
    }
    const [dev, ...cmds] = words;
    if (!dev) {
      ctx.err('opsipelago: interactive parted is not simulated; give the device and commands: parted -s /dev/sdb print\n');
      return 1;
    }
    const d = diskFor(ctx, dev, 'parted');
    if (typeof d === 'number') return d;
    if (!cmds.length) {
      ctx.err(`opsipelago: interactive parted is not simulated; give the commands after the device: parted -s ${dev} print\n`);
      return 1;
    }
    const st = storageOf(ctx.state);
    const answers = ctx.stdin.split('\n').map((l) => l.trim().toLowerCase());
    try {
      while (cmds.length) {
        const c = cmds.shift()!;
        if (c === 'print' || c === 'p') {
          if (cmds[0] === 'free' || cmds[0] === 'all') cmds.shift();
          if (!d.table) {
            ctx.err(`Error: ${dev}: unrecognised disk label\n`);
            ctx.out(partedPrint(ctx, d));
            return 1;
          }
          ctx.out(partedPrint(ctx, d));
        } else if (c === 'mklabel' || c === 'mktable') {
          const label = cmds.shift();
          if (label !== 'gpt' && label !== 'msdos') throw new Error(label ? `Error: Invalid token: ${label}` : 'Error: Expecting a disk label type.');
          if (partsBusy(ctx, d)) throw new Error(`Error: Partition(s) on ${dev} are being used.`);
          if (d.table && d.parts.length && !script) {
            ctx.out(`Warning: The existing disk label on ${dev} will be destroyed and all data on this disk will be lost. Do you want to continue?\nYes/No? `);
            if (!['yes', 'y'].includes(answers.shift() ?? '')) {
              ctx.out('\n');
              return 1;
            }
          }
          newTable(st, d, label === 'gpt' ? 'gpt' : 'dos');
        } else if (c === 'mkpart') {
          if (!d.table) throw new Error(`Error: ${dev}: unrecognised disk label`);
          const rest: string[] = [];
          while (cmds.length && !/^(mkpart|set|rm|print|p|mklabel|mktable|name|unit|quit)$/.test(cmds[0])) rest.push(cmds.shift()!);
          const pos = rest.filter((x) => partedPos(x, d) !== undefined).slice(-2);
          const words2 = rest.filter((x) => !pos.includes(x));
          if (pos.length < 2) throw new Error('Error: Expecting a start and an end (for example 1MiB 100%).');
          let name: string | undefined;
          let fsHint: string | undefined;
          if (d.table === 'dos') {
            if (!/^(primary|logical|extended)$/.test(words2[0] ?? '')) throw new Error(`Error: Expecting a partition type.`);
            if (words2[0] !== 'primary') throw new Error('opsipelago: only primary partitions are simulated on msdos tables');
            if (d.parts.length >= 4) throw new Error('Error: Too many primary partitions.');
            fsHint = words2[1];
          } else {
            name = words2[0];
            fsHint = words2[1];
            if (name && /^(ext[234]|xfs|linux-swap|fat32|btrfs)$/.test(name) && !fsHint) [name, fsHint] = [undefined, name];
          }
          const start = Math.max(1, Math.round(partedPos(pos[0], d)!));
          const endRaw = partedPos(pos[1], d)!;
          if (endRaw > d.sizeMiB + 0.001 || start >= d.sizeMiB) throw new Error(`Error: The location ${endRaw > d.sizeMiB ? pos[1] : pos[0]} is outside of the device ${dev}.`);
          const end = Math.min(usableEnd(d), Math.round(endRaw));
          if (end <= start) throw new Error('Error: Invalid partition: the end must be after the start.');
          if (overlaps(d, start, end - start)) throw new Error("Error: Can't have overlapping partitions.");
          addPart(st, d, nextNum(d), start, end - start, fsHint === 'linux-swap' ? 'swap' : 'linux', name);
        } else if (c === 'set') {
          const [num, flag, state] = [cmds.shift(), cmds.shift(), cmds.shift()];
          const p = d.parts.find((x) => String(x.num) === num);
          if (!p) throw new Error("Error: Partition doesn't exist.");
          if (!/^(lvm|swap|boot|esp|raid|bios_grub)$/.test(flag ?? '')) throw new Error(`Error: Invalid token: ${flag}`);
          if (state !== 'on' && state !== 'off') throw new Error(`Error: Invalid token: ${state}`);
          if (flag === 'lvm' || flag === 'swap') p.type = state === 'on' ? flag : 'linux';
        } else if (c === 'rm') {
          const num = cmds.shift();
          const p = d.parts.find((x) => String(x.num) === num);
          if (!p) throw new Error("Error: Partition doesn't exist.");
          const pd = partDev(d.name, p.num);
          if (inUse(ctx.state, pd)) throw new Error(`Error: Partition ${pd} is being used. You must unmount it before you modify it with Parted.`);
          forgetDevice(st, pd);
          d.parts = d.parts.filter((x) => x !== p);
        } else if (c === 'name') {
          const [num, name] = [cmds.shift(), cmds.shift()];
          const p = d.parts.find((x) => String(x.num) === num);
          if (!p) throw new Error("Error: Partition doesn't exist.");
          p.name = name;
        } else if (c === 'unit') cmds.shift();
        else if (c === 'quit') break;
        else throw new Error(`Error: Invalid token: ${c}`);
      }
    } catch (e) {
      ctx.err((e as Error).message + '\n');
      syncDev(ctx.state);
      return 1;
    } finally {
      syncDev(ctx.state);
    }
    return 0;
  },
};

// ------------------------------------------------------------------ fdisk

function fdiskList(ctx: CommandContext, dev: string): string {
  const st = storageOf(ctx.state);
  const dv = device(st, dev)!;
  const bytes = dv.sizeMiB * 1048576;
  const gib = dv.sizeMiB / 1024;
  const human = gib >= 1 ? `${Number.isInteger(gib) ? gib : gib.toFixed(2).replace(/0$/, '')} GiB` : `${dv.sizeMiB} MiB`;
  let out = `Disk ${dev}: ${human}, ${bytes} bytes, ${bytes / 512} sectors\n`;
  if (dv.disk && dv.kind === 'disk') out += `Disk model: ${dv.disk.model}\n`;
  out += 'Units: sectors of 1 * 512 = 512 bytes\nSector size (logical/physical): 512 bytes / 512 bytes\nI/O size (minimum/optimal): 512 bytes / 512 bytes\n';
  const d = dv.kind === 'disk' ? dv.disk! : undefined;
  if (d?.table) {
    out += `Disklabel type: ${d.table}\nDisk identifier: ${d.table === 'dos' ? '0x' + d.tableId!.slice(0, 8).toLowerCase() : d.tableId}\n`;
    if (d.parts.length) {
      const names = TYPE_NAMES[d.table];
      const rows = [['Device', 'Start', 'End', 'Sectors', 'Size', 'Type'], ...d.parts.map((p) => [partDev(d.name, p.num), String(p.startMiB * 2048), String((p.startMiB + p.sizeMiB) * 2048 - 1), String(p.sizeMiB * 2048), sizeShort(p.sizeMiB), names[p.type]])];
      const w = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
      out += '\n' + rows.map((r) => r.map((c, i) => (i === 0 ? c.padEnd(w[i]) : i === 5 ? c : c.padStart(w[i]))).join(' ') + '\n').join('');
    }
  }
  return out;
}

const sizeShort = (mib: number) => {
  const g = mib / 1024;
  if (g >= 1) return `${Math.round(g * 10) / 10}G`.replace('.0G', 'G');
  return `${mib}M`;
};

const GPT_CODES: Record<string, Partition['type']> = { '20': 'linux', linux: 'linux', '19': 'swap', swap: 'swap', '44': 'lvm', lvm: 'lvm' };
const DOS_CODES: Record<string, Partition['type']> = { '83': 'linux', linux: 'linux', '82': 'swap', swap: 'swap', '8e': 'lvm', lvm: 'lvm' };

function fdiskScript(ctx: CommandContext, d: BlockDisk): number {
  const st = storageOf(ctx.state);
  const lines = ctx.stdin.split('\n');
  const work: BlockDisk = JSON.parse(JSON.stringify(d));
  const removed: number[] = [];
  let out = `\nWelcome to fdisk (util-linux 2.39.3).\nChanges will remain in memory only, until you decide to write them.\nBe careful before using the write command.\n\n`;
  if (!work.table) out += `Device does not contain a recognized partition table.\nCreated a new DOS (MBR) disklabel with disk identifier 0x${newUuid(st, 'fdisk').slice(0, 8)}.\n\n`;
  work.table ??= 'dos';
  const next = () => (lines.length ? lines.shift()!.trim() : undefined);
  const pick = (what: string): Partition | undefined => {
    if (work.parts.length === 1) {
      out += `Selected partition ${work.parts[0].num}\n`;
      return work.parts[0];
    }
    const n = next();
    const p = work.parts.find((x) => String(x.num) === n);
    if (!p) out += `Value out of range.\n`;
    else if (what) out += '';
    return p;
  };
  for (;;) {
    out += 'Command (m for help): ';
    const c = next();
    if (c === undefined) {
      out += '\n';
      ctx.out(out);
      ctx.err('fdisk: end of input; the changes were not written (end the script with w)\n');
      return 1;
    }
    out += '\n';
    if (c === 'w') break;
    if (c === 'q') {
      ctx.out(out);
      return 0;
    }
    if (c === 'g' || c === 'o') {
      const busyNow = d.parts.some((p) => inUse(ctx.state, partDev(d.name, p.num)));
      if (busyNow || d.system) {
        ctx.out(out);
        ctx.err(`fdisk: ${'/dev/' + d.name} is in use: its partitions are mounted or part of a volume group\n`);
        return 1;
      }
      removed.push(...work.parts.map((p) => p.num));
      work.parts = [];
      work.table = c === 'g' ? 'gpt' : 'dos';
      work.tableId = newUuid(st, `table:${d.name}`).toUpperCase();
      out += c === 'g' ? `Created a new GPT disklabel (GUID: ${work.tableId}).\n\n` : `Created a new DOS (MBR) disklabel with disk identifier 0x${work.tableId.slice(0, 8).toLowerCase()}.\n\n`;
    } else if (c === 'n') {
      if (work.table === 'dos') {
        if (work.parts.length >= 4) {
          out += 'The maximum number of partitions has been created.\n\n';
          continue;
        }
        const t = next();
        if (t && t !== 'p') {
          ctx.out(out);
          ctx.err('opsipelago: only primary partitions are simulated in fdisk\n');
          return 1;
        }
      }
      const numText = next();
      const num = numText ? Number(numText) : nextNum(work);
      const free = (() => {
        let s = 1;
        for (const p of [...work.parts].sort((a, b) => a.startMiB - b.startMiB)) {
          if (p.startMiB > s) break;
          s = Math.max(s, p.startMiB + p.sizeMiB);
        }
        return s;
      })();
      const firstText = next();
      const start = firstText ? Math.round(Number(firstText) / 2048) : free;
      const lastText = next();
      let end = usableEnd(work);
      for (const p of work.parts) if (p.startMiB >= start) end = Math.min(end, p.startMiB);
      if (lastText) {
        const m = /^\+(\d+(?:\.\d+)?)([KMGT])$/i.exec(lastText);
        if (m) end = start + Math.round(Number(m[1]) * { k: 1 / 1024, m: 1, g: 1024, t: 1048576 }[m[2].toLowerCase() as 'k']);
        else if (/^\d+$/.test(lastText)) end = Math.round((Number(lastText) + 1) / 2048);
        else {
          out += `Value out of range.\n`;
          ctx.out(out);
          return 1;
        }
      }
      if (end > usableEnd(work) || overlaps(work, start, end - start) || end <= start || work.parts.some((p) => p.num === num)) {
        out += 'Value out of range.\n';
        ctx.out(out);
        ctx.err('fdisk: the partition does not fit (it overlaps another or runs past the end of the disk)\n');
        return 1;
      }
      work.parts.push({ num, startMiB: start, sizeMiB: end - start, type: 'linux', uuid: newUuid(st, `part:${d.name}${num}`) });
      work.parts.sort((a, b) => a.num - b.num);
      out += `\nCreated a new partition ${num} of type '${TYPE_NAMES[work.table].linux}' and of size ${sizeLong(end - start)}.\n\n`;
    } else if (c === 'd') {
      const p = pick('delete');
      if (!p) continue;
      if (inUse(ctx.state, partDev(d.name, p.num)) && d.parts.some((x) => x.num === p.num)) {
        ctx.out(out);
        ctx.err(`fdisk: partition ${partDev(d.name, p.num)} is in use (mounted, swap or a volume group member)\n`);
        return 1;
      }
      work.parts = work.parts.filter((x) => x !== p);
      removed.push(p.num);
      out += `Partition ${p.num} has been deleted.\n\n`;
    } else if (c === 't') {
      const p = pick('type');
      if (!p) continue;
      const code = (next() ?? '').toLowerCase();
      const t = (work.table === 'gpt' ? GPT_CODES : DOS_CODES)[code];
      if (!t) {
        out += `Type of partition ${p.num} is unchanged.\n\n`;
        continue;
      }
      out += `Changed type of partition '${TYPE_NAMES[work.table][p.type]}' to '${TYPE_NAMES[work.table][t]}'.\n\n`;
      p.type = t;
    } else if (c === 'p') {
      const saved = { ...d };
      Object.assign(d, work);
      out += fdiskList(ctx, `/dev/${d.name}`) + '\n';
      Object.assign(d, saved);
    } else if (c === 'm' || c === '') {
      out += c === 'm' ? 'Help:\n  d   delete a partition\n  n   add a new partition\n  p   print the partition table\n  t   change a partition type\n  g   create a new empty GPT partition table\n  o   create a new empty DOS partition table\n  w   write table to disk and exit\n  q   quit without saving changes\n\n' : '';
    } else out += `${c}: unknown command\n`;
  }
  // w: write it.
  for (const n of removed) forgetDevice(st, partDev(d.name, n));
  for (const p of work.parts) {
    const old = d.parts.find((x) => x.num === p.num);
    if (!old || old.startMiB !== p.startMiB || old.sizeMiB !== p.sizeMiB) forgetDevice(st, partDev(d.name, p.num));
  }
  Object.assign(d, work);
  syncDev(ctx.state);
  ctx.out(out + 'The partition table has been altered.\nCalling ioctl() to re-read partition table.\nSyncing disks.\n\n');
  return 0;
}

const sizeLong = (mib: number) => (mib >= 1024 ? `${Math.round((mib / 1024) * 10) / 10} GiB` : `${mib} MiB`);

export const fdisk: CommandDef = {
  name: 'fdisk',
  summary: 'list partition tables (-l), or partition a disk from commands on stdin',
  run(ctx) {
    const st = storageOf(ctx.state);
    if (ctx.args.includes('-l') || ctx.args.includes('--list')) {
      const named = ctx.args.filter((a) => !a.startsWith('-'));
      if (ctx.state.user !== 'root') {
        ctx.err(`fdisk: cannot open ${named[0] ?? '/dev/sda'}: Permission denied\n`);
        return 1;
      }
      const list = named.length ? named : devices(st).filter((x) => x.kind !== 'part').map((x) => x.dev);
      const outs: string[] = [];
      for (const dev of list) {
        if (!device(st, dev)) {
          ctx.err(`fdisk: cannot open ${dev}: No such file or directory\n`);
          return 1;
        }
        outs.push(fdiskList(ctx, dev));
      }
      ctx.out(outs.join('\n\n'));
      return 0;
    }
    const dev = ctx.args.find((a) => !a.startsWith('-'));
    if (!dev) {
      ctx.err('Usage:\n fdisk [options] <disk>         change partition table\n fdisk [options] -l [<disk>...] list partition table(s)\n');
      return 1;
    }
    const d = diskFor(ctx, dev, 'fdisk');
    if (typeof d === 'number') return d;
    if (!ctx.stdin.trim()) {
      ctx.err(`opsipelago: fdisk's dialog is not simulated; pipe the answers in, e.g.\n  printf 'g\\nn\\n\\n\\n+2G\\nw\\n' | sudo fdisk ${dev}\nor use parted -s ${dev} ...\n`);
      return 1;
    }
    return fdiskScript(ctx, d);
  },
};

// ------------------------------------------------------------------ wipefs, partprobe

const SIGS: Record<string, { offset: string; bytes: string }> = {
  ext4: { offset: '0x438', bytes: '53 ef' },
  xfs: { offset: '0x0', bytes: '58 46 53 42' },
  swap: { offset: '0xff6', bytes: '53 57 41 50 53 50 41 43 45 32' },
  LVM2_member: { offset: '0x218', bytes: '4c 56 4d 32 20 30 30 31' },
  crypto_LUKS: { offset: '0x0', bytes: '4c 55 4b 53 ba be' },
  linux_raid_member: { offset: '0x1000', bytes: 'fc 4e 2b a9' },
};

export const wipefs: CommandDef = {
  name: 'wipefs',
  summary: 'list (or with -a erase) filesystem, LVM, LUKS, RAID and partition-table signatures',
  run(ctx) {
    const st = storageOf(ctx.state);
    const all = ctx.args.includes('-a') || ctx.args.includes('--all');
    const devs = ctx.args.filter((a) => !a.startsWith('-'));
    if (!devs.length) {
      ctx.err('wipefs: no device specified\nTry \'wipefs --help\' for more information.\n');
      return 1;
    }
    let code = 0;
    let listing = '';
    for (const dev of devs) {
      const dv = device(st, dev);
      if (!dv) {
        ctx.err(`wipefs: error: ${dev}: probing initialization failed: No such file or directory\n`);
        code = 1;
        continue;
      }
      if (ctx.state.user !== 'root') {
        ctx.err(`wipefs: error: ${dev}: probing initialization failed: Permission denied\n`);
        code = 1;
        continue;
      }
      const sigs: { type: string; uuid: string; label: string }[] = [];
      const f = st.fs[dev];
      if (f) sigs.push({ type: f.type, uuid: f.uuid, label: f.label ?? '' });
      if (st.pvs[dev]) sigs.push({ type: 'LVM2_member', uuid: st.pvs[dev].uuid, label: '' });
      const other = f || st.pvs[dev] ? undefined : signature(st, dev);
      if (other) sigs.push({ type: other, uuid: st.luks?.[dev]?.uuid ?? mdUuid(mdOf(st, dev)?.array.uuid ?? st.mdStale?.[dev]), label: st.luks?.[dev]?.label ?? mdOf(st, dev)?.array.name ?? '' });
      if (dv.kind === 'disk' && dv.disk!.table) sigs.push({ type: dv.disk!.table === 'gpt' ? 'gpt' : 'dos', uuid: dv.disk!.tableId ?? '', label: '' });
      if (!all) {
        if (sigs.length) listing += sigs.map((s) => [dev.slice(5), SIGS[s.type]?.offset ?? '0x200', s.type, s.uuid, s.label]).map((r) => r.join(' ') + '\n').join('');
        continue;
      }
      if (inUse(ctx.state, dev)) {
        ctx.err(`wipefs: error: ${dev}: probing initialization failed: Device or resource busy\n`);
        code = 1;
        continue;
      }
      for (const s of sigs) {
        if (s.type === 'gpt') {
          const end = (dv.sizeMiB * 1048576 - 512).toString(16);
          ctx.out(`${dev}: 8 bytes were erased at offset 0x00000200 (gpt): 45 46 49 20 50 41 52 54\n${dev}: 8 bytes were erased at offset 0x${end.padStart(8, '0')} (gpt): 45 46 49 20 50 41 52 54\n${dev}: 2 bytes were erased at offset 0x000001fe (PMBR): 55 aa\n`);
          for (const p of dv.disk!.parts) forgetDevice(st, partDev(dv.disk!.name, p.num));
          dv.disk!.parts = [];
          delete dv.disk!.table;
        } else if (s.type === 'dos') {
          ctx.out(`${dev}: 2 bytes were erased at offset 0x000001fe (dos): 55 aa\n`);
          for (const p of dv.disk!.parts) forgetDevice(st, partDev(dv.disk!.name, p.num));
          dv.disk!.parts = [];
          delete dv.disk!.table;
        } else {
          const sig = SIGS[s.type];
          ctx.out(`${dev}: ${sig.bytes.split(' ').length} bytes were erased at offset 0x${sig.offset.slice(2).padStart(8, '0')} (${s.type}): ${sig.bytes}\n`);
        }
      }
      forgetDevice(st, dev);
    }
    if (listing) ctx.out('DEVICE OFFSET TYPE UUID LABEL\n' + listing);
    syncDev(ctx.state);
    return code;
  },
};

export const partprobe: CommandDef = {
  name: 'partprobe',
  summary: 'tell the kernel about partition table changes (nothing to do here: changes apply at once)',
  run(ctx) {
    if (ctx.state.user !== 'root') {
      ctx.err('Error: Error opening /dev/sda: Permission denied\n');
      return 1;
    }
    return 0;
  },
};
