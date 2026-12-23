/** mdadm (create, detail, fail/remove/add, stop, assemble, examine, wait) and update-initramfs. */
import type { CommandContext, CommandDef } from '../shell/types';
import type { SimState } from '../state';
import { canonical, device, forgetDevice, hexOf, inUse, mdOf, partDev, putHeld, signature, storageOf, syncDev, takeHeld } from './model';
import { activeCount, arraySize, arrayState, confArrays, degraded, inSlot, MD_OFFSET_MiB, MDADM_CONF, MIN_DEVICES, progress, refreshMdstat, rootRead, startRecovery, syncMs, tolerance } from './raid';
import type { MdArray, MdMember, RaidLevel, StorageState } from './types';

class MdError extends Error {
  constructor(message: string, public code = 1) {
    super(message);
  }
}

const VERSION = 'mdadm - v4.3 - 2024-02-15 - Ubuntu 4.3-1ubuntu2.1';
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function ctime(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${DAYS[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2)} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} ${d.getUTCFullYear()}`;
}

/** 5237760 (5.00 GiB 5.36 GB) */
function human(mib: number): string {
  const b = mib * 1048576;
  const big = b >= 2 ** 30;
  return `${mib * 1024} (${(b / (big ? 2 ** 30 : 2 ** 20)).toFixed(2)} ${big ? 'GiB' : 'MiB'} ${(b / (big ? 1e9 : 1e6)).toFixed(2)} ${big ? 'GB' : 'MB'})`;
}

const LEVELS: Record<string, RaidLevel> = { '0': 0, raid0: 0, stripe: 0, '1': 1, raid1: 1, mirror: 1, '5': 5, raid5: 5, '6': 6, raid6: 6, '10': 10, raid10: 10 };

const mdName = (spec: string) => spec.replace(/^\/dev\/(md\/)?/, '').replace(/^(\d+)$/, 'md$1');

function arrayAt(st: StorageState, spec: string): MdArray {
  const a = st.md?.[mdName(spec)];
  if (a?.running) return a;
  if (device(st, spec)) throw new MdError(`mdadm: ${spec} does not appear to be an md device`);
  throw new MdError(`mdadm: cannot open ${spec}: No such file or directory`);
}

const majMin = (st: StorageState, dev: string): [string, string] => {
  const d = device(st, dev);
  if (!d?.disk) return ['252', '0'];
  return ['8', String(st.disks.indexOf(d.disk) * 16 + (d.part?.num ?? 0))];
};

// ------------------------------------------------------------------ create

interface Opts {
  level?: string;
  devices?: string;
  spares?: string;
  run: boolean;
  assumeClean: boolean;
  name?: string;
}

function create(ctx: CommandContext, st: StorageState, target: string, devs: string[], o: Opts): number {
  const name = mdName(target);
  if (!/^md\d+$/.test(name)) throw new MdError(`opsipelago: name arrays /dev/md0, /dev/md1... (got ${target})`);
  if (o.level === undefined) throw new MdError('mdadm: a RAID level is needed to create an array.');
  const level = LEVELS[o.level.toLowerCase()];
  if (level === undefined) throw new MdError(/^(4|raid4|linear|multipath|faulty|container)$/.test(o.level) ? `opsipelago: RAID level ${o.level} is not simulated (0, 1, 5, 6 and 10 are)` : `mdadm: invalid raid level: ${o.level}`, 2);
  const n = Number(o.devices);
  if (!o.devices || !Number.isInteger(n) || n < 1) throw new MdError(o.devices ? `mdadm: invalid number of raid devices: ${o.devices}` : 'mdadm: number of devices to be used must be specified (--raid-devices=)', 2);
  const spares = Number(o.spares ?? 0);
  if (n < MIN_DEVICES[level]) throw new MdError(`mdadm: at least ${MIN_DEVICES[level]} raid-devices needed for level ${level}`, 2);
  if (n === 1) throw new MdError(`mdadm: '1' is an unusual number of drives for an array, so it is probably\n     a mistake.  If you really mean it you will need to specify --force before\n     setting the number of drives.`, 2);
  if (devs.length < n + spares) throw new MdError(`mdadm: You haven't given enough devices (real or missing) to create this array`, 2);
  if (devs.length > n + spares) throw new MdError(`mdadm: You have listed more devices (${devs.length}) than are in the array(${n})!`, 2);
  if (st.md?.[name]?.running) throw new MdError(`mdadm: cannot create ${target}: Device or resource busy`);
  const real: (string | null)[] = devs.map((spec) => {
    if (spec === 'missing') return null;
    const dev = canonical(st, spec);
    if (!dev) throw new MdError(`mdadm: cannot open ${spec}: No such file or directory`);
    if (inUse(ctx.state, dev) || device(st, dev)!.disk?.system) throw new MdError(`mdadm: super1.x cannot open ${spec}: Device or resource busy\nmdadm: ${spec} is not suitable for this array.\nmdadm: create aborted`, 2);
    return dev;
  });
  if (new Set(real.filter(Boolean)).size !== real.filter(Boolean).length) throw new MdError('mdadm: the same device is listed twice\nmdadm: create aborted', 2);
  if (real.filter((d) => d === null).length > tolerance({ level, raidDevices: n })) throw new MdError(`mdadm: too many missing devices for a raid${level} array\nmdadm: create aborted`);
  // Things worth asking about: old signatures, and RAID1's boot note.
  let ask = false;
  for (const [i, dev] of real.entries()) {
    const sig = dev && signature(st, dev);
    const d = dev && device(st, dev);
    if (sig === 'linux_raid_member') ctx.note(`mdadm: ${devs[i]} appears to be part of a raid array:\n       level=raid${mdOf(st, dev!)?.array.level ?? level} devices=${n} ctime=${ctime(ctx.state.clock)}\n`);
    else if (sig) ctx.note(`mdadm: ${devs[i]} appears to contain ${sig === 'ext4' ? 'an ext2fs file system' : `a ${sig} signature`}\n       size=${device(st, dev!)!.sizeMiB * 1024}K  mtime=Thu Jan  1 00:00:00 1970\n`);
    else if (d && d.kind === 'disk' && d.disk!.table) ctx.note(`mdadm: partition table exists on ${devs[i]}\n`);
    else continue;
    ask = true;
  }
  if (level === 1) {
    ctx.note(`mdadm: Note: this array has metadata at the start and\n    may not be suitable as a boot device.  If you plan to\n    store '/boot' on this device please ensure that\n    your boot-loader understands md/v1.x metadata, or use\n    --metadata=0.90\n`);
    ask = true;
  }
  if (ask && !o.run) {
    ctx.note('Continue creating array? ');
    if (!/^y/i.test(ctx.stdin.trim())) {
      ctx.err(`\nmdadm: create aborted.\nopsipelago: mdadm cannot ask here: answer with "echo y | sudo mdadm ...", or skip the question with --run\n`);
      return 1;
    }
    ctx.note('y\n');
  }
  for (const dev of real) {
    if (!dev) continue;
    const d = device(st, dev)!;
    if (d.kind === 'disk') {
      d.disk!.parts = [];
      delete d.disk!.table;
    }
    forgetDevice(st, dev);
  }
  const usedMiB = Math.floor(Math.min(...real.filter((d): d is string => !!d).map((d) => device(st, d)!.sizeMiB)) - MD_OFFSET_MiB);
  const members: MdMember[] = real.flatMap((dev, i) => (dev ? [{ dev, num: i, ...(i < n ? { slot: i } : {}), role: i < n ? ('active' as const) : ('spare' as const) }] : []));
  const now = ctx.state.clock;
  const h = hexOf(`md:${name}:${st.serial++}`, 32);
  const a: MdArray = { level, raidDevices: n, uuid: h.match(/.{8}/g)!.join(':'), name: `${ctx.state.hostname}:${o.name ?? name.slice(2)}`, members, sizeMiB: arraySize(level, n, usedMiB), usedMiB, created: now, updated: now, events: 1, running: true };
  const full = members.filter((m) => m.slot !== undefined).length === n;
  if (level !== 0 && !o.assumeClean && full) {
    // RAID 5 builds its parity by "recovering" the last disk; the others compare all copies.
    if (level === 5) Object.assign(members[n - 1], { role: 'rebuilding', num: n });
    a.sync = { kind: level === 5 ? 'recovery' : 'resync', start: now, ms: syncMs(a) };
  }
  // A stopped array with this name is forgotten: its disks were reused, or it comes back under another name.
  delete st.md?.[name];
  (st.md ??= {})[name] = a;
  startRecovery(a, now);
  ctx.note(`mdadm: Defaulting to version 1.2 metadata\nmdadm: array ${target} started.\n`);
  return 0;
}

// ------------------------------------------------------------------ manage: --fail, --remove, --add

function manage(ctx: CommandContext, st: StorageState, target: string, actions: { op: string; dev: string }[]): number {
  const a = arrayAt(st, target);
  for (const { op, dev: spec } of actions) {
    const now = ctx.state.clock;
    if (op === 'remove' && (spec === 'failed' || spec === 'detached')) {
      for (const m of a.members.filter((x) => x.role === 'faulty')) {
        a.members = a.members.filter((x) => x !== m);
        (st.mdStale ??= {})[m.dev] = a.uuid;
        ctx.note(`mdadm: hot removed ${m.dev} from ${target}\n`);
      }
      continue;
    }
    const dev = canonical(st, spec);
    if (!dev) throw new MdError(`mdadm: Cannot find ${spec}: No such file or directory`);
    const m = a.members.find((x) => x.dev === dev);
    if (op === 'add') {
      if (m) throw new MdError(`mdadm: Cannot open ${spec}: Device or resource busy`);
      if (inUse(ctx.state, dev) || device(st, dev)!.disk?.system) throw new MdError(`mdadm: Cannot open ${spec}: Device or resource busy`);
      if (a.level === 0) throw new MdError(`mdadm: add new device failed for ${spec} as ${a.raidDevices}: Invalid argument`);
      if (device(st, dev)!.sizeMiB - MD_OFFSET_MiB < a.usedMiB) throw new MdError(`mdadm: ${spec} not large enough to join array`);
      const d = device(st, dev)!;
      if (d.kind === 'disk') {
        for (const p of d.disk!.parts) forgetDevice(st, partDev(d.disk!.name, p.num));
        d.disk!.parts = [];
        delete d.disk!.table;
      }
      forgetDevice(st, dev);
      a.members.push({ dev, num: Math.max(a.raidDevices - 1, ...a.members.map((x) => x.num)) + 1, role: 'spare' });
      startRecovery(a, now);
      ctx.note(`mdadm: added ${spec}\n`);
    } else if (!m) {
      throw new MdError(op === 'fail' ? `mdadm: set device faulty failed for ${spec}:  No such device` : `mdadm: hot remove failed for ${spec}: No such device or address`);
    } else if (op === 'fail') {
      // The kernel refuses to fail a disk the array cannot live without.
      if (m.role === 'active' && activeCount(a) - 1 < a.raidDevices - tolerance(a)) throw new MdError(`mdadm: set device faulty failed for ${spec}:  Device or resource busy`);
      const wasRebuilding = m.role === 'rebuilding';
      m.role = 'faulty';
      delete m.slot;
      // A first sync needs every disk; a rebuild needs the disk it fills.
      if (wasRebuilding || a.sync?.kind === 'resync') delete a.sync;
      startRecovery(a, now);
      ctx.note(`mdadm: set ${spec} faulty in ${target}\n`);
    } else {
      if (m.role === 'active' || m.role === 'rebuilding') throw new MdError(`mdadm: hot remove failed for ${spec}: Device or resource busy`);
      a.members = a.members.filter((x) => x !== m);
      (st.mdStale ??= {})[dev] = a.uuid;
      ctx.note(`mdadm: hot removed ${spec} from ${target}\n`);
    }
    a.updated = now;
    a.events += 2;
  }
  return 0;
}

// ------------------------------------------------------------------ detail, examine, scan

const scanLine = (name: string, a: MdArray) => `ARRAY /dev/${name} metadata=1.2 name=${a.name} UUID=${a.uuid}\n`;

function detail(state: SimState, st: StorageState, target: string): string {
  const a = arrayAt(st, target);
  const f = (k: string, v: string | number) => `${k.padStart(18)} : ${v}\n`;
  const spare = a.members.filter((m) => m.role === 'spare' || m.role === 'rebuilding').length;
  const failed = a.members.filter((m) => m.role === 'faulty').length;
  let out = `${target}:\n` + f('Version', '1.2') + f('Creation Time', ctime(a.created)) + f('Raid Level', `raid${a.level}`) + f('Array Size', human(a.sizeMiB));
  if (a.level !== 0) out += f('Used Dev Size', human(a.usedMiB));
  out += f('Raid Devices', a.raidDevices) + f('Total Devices', a.members.length) + f('Persistence', 'Superblock is persistent') + '\n';
  out += f('Update Time', ctime(a.sync ? state.clock : a.updated)) + f('State', arrayState(a) + ' ') + f('Active Devices', activeCount(a)) + f('Working Devices', a.members.length - failed) + f('Failed Devices', failed) + f('Spare Devices', spare) + '\n';
  if (a.level === 5 || a.level === 6) out += f('Layout', 'left-symmetric');
  if (a.level === 10) out += f('Layout', 'near=2');
  if (a.level !== 1) out += f('Chunk Size', '512K') + '\n';
  out += `Consistency Policy : ${a.level === 0 ? 'none' : 'resync'}\n\n`;
  if (a.sync) out += f(a.sync.kind === 'resync' ? 'Resync Status' : 'Rebuild Status', `${Math.floor(progress(a, state.clock) * 100)}% complete`) + '\n';
  const host = a.name.split(':')[0];
  out += f('Name', `${a.name}  ${host === state.hostname ? `(local to host ${state.hostname})` : ''}`.trimEnd()) + f('UUID', a.uuid) + f('Events', a.events) + '\n';
  out += '    Number   Major   Minor   RaidDevice State\n';
  const row = (num: string, maj: string, min: string, slot: string, what: string) => `${num.padStart(8)}${maj.padStart(9)}${min.padStart(9)}${slot.padStart(9)}      ${what}\n`;
  for (let i = 0; i < a.raidDevices; i++) {
    const m = inSlot(a, i);
    out += m ? row(String(m.num), ...majMin(st, m.dev), String(i), `${m.role === 'active' ? 'active sync' : 'spare rebuilding'}   ${m.dev}`) : row('-', '0', '0', String(i), 'removed');
  }
  const rest = a.members.filter((m) => m.slot === undefined);
  if (rest.length) out += '\n' + rest.map((m) => row(String(m.num), ...majMin(st, m.dev), '-', `${m.role}   ${m.dev}`)).join('');
  return out;
}

function examine(ctx: CommandContext, st: StorageState, spec: string): number {
  const dev = canonical(st, spec);
  if (!dev) throw new MdError(`mdadm: cannot open ${spec}: No such file or directory`);
  const md = mdOf(st, dev);
  if (!md) {
    if (st.mdStale?.[dev]) {
      ctx.out(`${spec}:\n          Magic : a92b4efc\n        Version : 1.2\n     Array UUID : ${st.mdStale[dev]}\n`);
      return 0;
    }
    throw new MdError(`mdadm: No md superblock detected on ${spec}.`);
  }
  const { array: a } = md;
  const m = a.members.find((x) => x.dev === dev)!;
  const f = (k: string, v: string | number) => `${k.padStart(15)} : ${v}\n`;
  ctx.out(`${spec}:\n` + f('Magic', 'a92b4efc') + f('Version', '1.2') + f('Array UUID', a.uuid) + f('Name', a.name) + f('Creation Time', ctime(a.created)) + f('Raid Level', `raid${a.level}`) + f('Raid Devices', a.raidDevices) + '\n'
    + f('Array Size', `${a.sizeMiB * 1024} KiB`) + f('State', 'clean') + f('Events', a.events) + '\n' + f('Device Role', m.role === 'active' || m.role === 'rebuilding' ? `Active device ${m.slot}` : 'spare')
    + f('Array State', `${Array.from({ length: a.raidDevices }, (_, i) => (inSlot(a, i) ? 'A' : '.')).join('')} ('A' == active, '.' == missing, 'R' == replacing)`));
  return 0;
}

// ------------------------------------------------------------------ stop and assemble

function stop(ctx: CommandContext, st: StorageState, target: string): number {
  const a = arrayAt(st, target);
  const dev = `/dev/${mdName(target)}`;
  if (inUse(ctx.state, dev)) throw new MdError(`mdadm: Cannot get exclusive access to ${target}:Perhaps a running process, mounted filesystem or active volume group?`);
  a.held = takeHeld(st, dev);
  a.running = false;
  ctx.note(`mdadm: stopped ${target}\n`);
  return 0;
}

function assemble(ctx: CommandContext, st: StorageState, target: string | undefined, devs: string[], scan: boolean): number {
  const conf = confArrays(rootRead(ctx.state, MDADM_CONF) ?? '');
  const stopped = Object.entries(st.md ?? {}).filter(([, a]) => !a.running);
  const start = (from: string, to: string) => {
    if (from !== to && st.md![to]) throw new MdError(`mdadm: ${`/dev/${to}`} is already in use.`);
    const a = st.md![from];
    delete st.md![from];
    st.md![to] = a;
    a.running = true;
    putHeld(st, `/dev/${to}`, a.held);
    delete a.held;
    if (a.sync) a.sync.start = ctx.state.clock;
    startRecovery(a, ctx.state.clock);
    const n = activeCount(a);
    ctx.note(`mdadm: /dev/${to} has been started with ${n} drive${n === 1 ? '' : 's'}${degraded(a) ? ` (out of ${a.raidDevices})` : ''}.\n`);
  };
  if (!target) {
    if (!scan) throw new MdError('mdadm: an md device must be given in this mode', 2);
    if (!stopped.length) throw new MdError('mdadm: No arrays found in config file or automatically');
    let next = 127;
    for (const [name, a] of stopped) {
      while (st.md![`md${next}`]) next--;
      start(name, conf[a.uuid] ?? `md${next}`);
    }
    return 0;
  }
  const to = mdName(target);
  if (st.md?.[to]?.running) throw new MdError(`mdadm: ${target} is already in use.`);
  if (!devs.length) {
    const hit = stopped.find(([, a]) => conf[a.uuid] === to);
    if (!hit) throw new MdError(`mdadm: ${target} not identified in config file.`);
    start(hit[0], to);
    return 0;
  }
  let array: string | undefined;
  for (const spec of devs) {
    const dev = canonical(st, spec);
    if (!dev) throw new MdError(`mdadm: cannot open device ${spec}: No such file or directory\nmdadm: ${spec} has no superblock - assembly aborted`);
    const md = mdOf(st, dev);
    if (!md) throw new MdError(`mdadm: no recogniseable superblock on ${spec}\nmdadm: ${spec} has no superblock - assembly aborted`);
    if (md.array.running) throw new MdError(`mdadm: ${spec} is busy - skipping`);
    if (array && array !== md.name) throw new MdError(`mdadm: superblock on ${spec} doesn't match others - assembly aborted`);
    array = md.name;
  }
  start(array!, to);
  return 0;
}

// ------------------------------------------------------------------ the command

export const mdadm: CommandDef = {
  name: 'mdadm',
  summary: 'manage Linux software RAID (--create, --detail [--scan], --fail/--remove/--add, --stop, --assemble, --examine, --wait)',
  run(ctx) {
    const st = storageOf(ctx.state);
    let mode: string | undefined;
    const o: Opts = { run: false, assumeClean: false };
    let scan = false;
    const ops: string[] = [];
    const actions: { op: string; dev: string }[] = [];
    let action: string | undefined;
    const args = ctx.args.flatMap((a) => (/^-[A-Za-z]{2,}$/.test(a) && !/^-[lnx]/.test(a) ? [...a.slice(1)].map((c) => `-${c}`) : /^--[\w-]+=/.test(a) ? [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)] : /^-[lnx]./.test(a) ? [a.slice(0, 2), a.slice(2).replace(/^=/, '')] : [a]));
    const MODES: Record<string, string> = { '--create': 'create', '-C': 'create', '--detail': 'detail', '-D': 'detail', '--examine': 'examine', '-E': 'examine', '--stop': 'stop', '-S': 'stop', '--assemble': 'assemble', '-A': 'assemble', '--wait': 'wait', '-W': 'wait', '--zero-superblock': 'zero', '--grow': 'grow', '-G': 'grow', '--monitor': 'monitor', '--follow': 'monitor', '-F': 'monitor', '--query': 'query', '-Q': 'query' };
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === '--version' || a === '-V') {
        ctx.out(VERSION + '\n');
        return 0;
      }
      if (!mode && ops.length === 0 && MODES[a]) mode = MODES[a];
      else if (a === '--level' || a === '-l') o.level = args[++i];
      else if (a === '--raid-devices' || a === '-n') o.devices = args[++i];
      else if (a === '--spare-devices' || a === '-x') o.spares = args[++i];
      else if (a === '--name' || a === '-N') o.name = args[++i];
      else if (['--metadata', '-e', '--chunk', '-c', '--layout', '-p', '--bitmap', '-b'].includes(a)) i++;
      else if (a === '--run' || a === '-R') o.run = true;
      else if (a === '--assume-clean') o.assumeClean = true;
      else if (a === '--scan' || a === '-s') scan = true;
      else if (['--verbose', '-v', '--quiet', '-q', '--force', '--brief'].includes(a)) continue;
      else if (['--fail', '-f', '--set-faulty', '--remove', '-r', '--add', '-a', '--add-spare', '--re-add'].includes(a)) action = /^(--fail|-f|--set-faulty)$/.test(a) ? 'fail' : /^(--remove|-r)$/.test(a) ? 'remove' : 'add';
      else if (a === '--manage') continue;
      else if (a.startsWith('-')) {
        ctx.err(`mdadm: unrecognized option '${a}'\nUsage: mdadm --help\n  for help\n`);
        return 2;
      } else if (action) actions.push({ op: action, dev: a });
      else ops.push(a);
    }
    if (!mode && !ops.length) {
      ctx.err('Usage: mdadm --help\n  for help\n');
      return 2;
    }
    if (ctx.state.user !== 'root') {
      ctx.err('mdadm: must be super-user to perform this action\n');
      return 1;
    }
    refreshMdstat(ctx.state);
    try {
      if (!mode) {
        if (!actions.length) {
          if (!action) {
            // `mdadm /dev/md0` alone is a short --query.
            mode = 'query';
          } else throw new MdError(`mdadm: Need a device to ${action === 'fail' ? 'fail' : action}`, 2);
        } else return manage(ctx, st, ops[0], actions);
      }
      switch (mode) {
        case 'create':
          if (!ops.length) throw new MdError('mdadm: an md device must be given in this mode', 2);
          return create(ctx, st, ops[0], ops.slice(1), o);
        case 'detail':
          if (scan) {
            for (const [name, a] of Object.entries(st.md ?? {})) if (a.running && (!ops.length || ops.some((x) => mdName(x) === name))) ctx.out(scanLine(name, a));
            return 0;
          }
          if (!ops.length) throw new MdError('mdadm: No devices given.', 2);
          for (const x of ops) ctx.out(detail(ctx.state, st, x));
          return 0;
        case 'examine':
          if (scan) {
            for (const [name, a] of Object.entries(st.md ?? {})) ctx.out(`ARRAY /dev/md/${name.replace(/^md/, '')} metadata=1.2 UUID=${a.uuid} name=${a.name}\n`);
            return 0;
          }
          if (!ops.length) throw new MdError('mdadm: No devices to examine', 2);
          for (const x of ops) examine(ctx, st, x);
          return 0;
        case 'query': {
          const a = arrayAt(st, ops[0]);
          ctx.out(`${ops[0]}: ${(a.sizeMiB / 1024).toFixed(2)}GiB raid${a.level} ${a.raidDevices} devices, ${a.members.filter((m) => m.role === 'spare').length} spares. Use mdadm --detail for more detail.\n`);
          return 0;
        }
        case 'stop':
          if (!ops.length && scan) for (const [name, a] of Object.entries(st.md ?? {})) a.running && stop(ctx, st, `/dev/${name}`);
          else if (!ops.length) throw new MdError('mdadm: No devices given.', 2);
          for (const x of ops) stop(ctx, st, x);
          return 0;
        case 'assemble':
          return assemble(ctx, st, ops[0], ops.slice(1), scan);
        case 'wait': {
          let waited = false;
          for (const x of ops) {
            const a = arrayAt(st, x);
            while (a.sync) {
              waited = true;
              ctx.state.clock = Math.max(ctx.state.clock, a.sync.start + a.sync.ms);
              refreshMdstat(ctx.state);
            }
          }
          return waited ? 0 : 1;
        }
        case 'zero':
          if (!ops.length) throw new MdError('mdadm: No devices given.', 2);
          for (const x of ops) {
            const dev = canonical(st, x);
            if (!dev) throw new MdError(`mdadm: Couldn't open ${x} for write - not zeroing`, 2);
            if (inUse(ctx.state, dev)) throw new MdError(`mdadm: Couldn't open ${x} for write - not zeroing`, 2);
            if (signature(st, dev) !== 'linux_raid_member') throw new MdError(`mdadm: Unrecognised md component device - ${x}`);
            forgetDevice(st, dev);
          }
          return 0;
        default:
          throw new MdError(`opsipelago: mdadm --${mode} is not simulated`);
      }
    } catch (e) {
      if (!(e instanceof MdError)) throw e;
      ctx.err(e.message + '\n');
      return e.code;
    } finally {
      syncDev(ctx.state);
      refreshMdstat(ctx.state);
    }
  },
};

export const updateInitramfs: CommandDef = {
  name: 'update-initramfs',
  summary: 'rebuild the initramfs (-u): the boot then knows the arrays in /etc/mdadm/mdadm.conf',
  run(ctx) {
    if (!ctx.args.some((a) => /^-[uck]*[uc]/.test(a))) {
      ctx.err('\nYou must specify at least one of -c, -u, or -d.\n\nUsage: update-initramfs {-c|-d|-u} [-k version] [-v] [-b directory]\n');
      return 1;
    }
    if (ctx.state.user !== 'root') {
      ctx.err(`mktemp: failed to create file via template '/boot/initrd.img-6.8.0-1015-aws.new': Permission denied\n`);
      return 1;
    }
    storageOf(ctx.state).initramfs = rootRead(ctx.state, MDADM_CONF) ?? '';
    ctx.out('update-initramfs: Generating /boot/initrd.img-6.8.0-1015-aws\n');
    return 0;
  },
};
