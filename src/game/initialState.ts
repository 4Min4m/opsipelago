import { configureRouted } from '../sim/netsim/lab';
import { createShell } from '../sim/core';
import { createMachine } from '../sim/machines';
import { isPackLoaded, PACK_IDS, PackId } from '../sim/registry';
import { keyPem, makeCert, pem } from '../sim/security/tls';
import { blobSha } from '../sim/git/objects';
import { identityOf } from '../sim/shell/identity';
import { createInitialState, Process, refreshProc, SimState } from '../sim/state';
import { dirname, isWithin, normalize, splitPath } from '../sim/vfs/path';
import { makeDir, Vfs } from '../sim/vfs/vfs';
import { SEED_KEYS } from './packTable';
import type { FileSpec, InitialStateSpec } from './types';

/** How a pack prepares its part of a mission's starting state. */
export interface Seeder {
  /** The `initialState` fields this pack reads: a mission using one needs the pack. */
  keys: (keyof InitialStateSpec)[];
  /** Runs before the mission's setup commands. */
  before?(state: SimState, spec: InitialStateSpec): void;
  /** Runs after the setup commands. */
  after?(state: SimState, spec: InitialStateSpec): void;
}

const seeders = new Map<PackId, Seeder>();

/** Called by a pack when it loads (see `src/game/packs/`). */
export function registerSeeder(pack: PackId, seeder: Seeder): void {
  seeders.set(pack, seeder);
}

/** Run the loaded packs' seeders; a mission that needs a pack which is not loaded is a bug in the loader. */
function seed(phase: 'before' | 'after', packs: PackId[], state: SimState, spec: InitialStateSpec): void {
  for (const id of packs) {
    const seeder = seeders.get(id);
    if (seeder && isPackLoaded(id)) seeder[phase]?.(state, spec);
    else if (SEED_KEYS[id].some((k) => spec[k] !== undefined)) throw new Error(`initialState: this mission needs the '${id}' pack, which is not loaded`);
  }
}

/** Seed more of the world later, with the machines already running (a capstone stage's `postgres`); `between` is that stage's setup. */
export function seedPostgres(state: SimState, postgres: NonNullable<InitialStateSpec['postgres']>, between: () => void): void {
  seed('before', ['platform'], state, { postgres });
  between();
  seed('after', ['platform'], state, { postgres });
}

function defaultOwner(state: SimState, path: string): { owner: string; group: string } {
  for (const u of state.users) {
    if (u.name !== 'root' && isWithin(path, u.home)) {
      const group = state.groups.find((g) => g.gid === u.gid)?.name ?? u.name;
      return { owner: u.name, group };
    }
  }
  return { owner: 'root', group: 'root' };
}

/** Build the starting machine for a mission from its compact spec. */
export function buildInitialState(spec: InitialStateSpec = {}): SimState {
  const state = createInitialState();
  // Build the filesystem with root privileges, then hand the machine to the learner.
  const vfs = new Vfs(state.fs, { name: 'root', groups: ['root'] }, () => state.clock);

  for (const p of spec.remove ?? []) {
    const abs = normalize(p);
    if (vfs.exists(abs)) vfs.remove(abs, { recursive: true });
  }

  for (const [rawPath, raw] of Object.entries(spec.files ?? {})) {
    const path = normalize(rawPath);
    const file: FileSpec = typeof raw === 'string' ? { content: raw } : raw;
    const { owner, group } = defaultOwner(state, path);

    // Create missing parents owned like their location suggests (e.g. student under ~).
    let cur = '/';
    for (const seg of splitPath(dirname(path))) {
      cur = cur === '/' ? '/' + seg : cur + '/' + seg;
      if (!vfs.exists(cur)) {
        const o = defaultOwner(state, cur);
        vfs.insert(cur, makeDir(o.owner, o.group, state.clock));
      }
    }

    if (file.type === 'dir') {
      if (!vfs.exists(path)) vfs.mkdir(path);
    } else {
      vfs.writeFile(path, file.content ?? '');
      if (file.size !== undefined) {
        const node = vfs.lookup(path);
        if (node.type === 'file') node.size = file.size;
      }
    }
    vfs.chown(path, file.owner ?? owner, file.group ?? file.owner ?? group);
    vfs.chmod(path, file.mode ? parseInt(file.mode, 8) : file.type === 'dir' ? 0o755 : 0o644);
  }

  for (const b of spec.bulkFiles ?? []) {
    const dir = normalize(b.dir);
    if (!vfs.exists(dir)) vfs.mkdir(dir, { parents: true });
    const owner = b.owner ?? defaultOwner(state, dir).owner;
    for (let n = 1; n <= b.count; n++) {
      const path = `${dir}/${b.prefix}${n}`;
      vfs.writeFile(path, b.content ?? '');
      vfs.chown(path, owner, owner);
    }
  }

  if (spec.user) {
    const u = state.users.find((x) => x.name === spec.user);
    if (!u) throw new Error(`initialState: unknown user '${spec.user}'`);
    state.user = u.name;
    state.vars.HOME = u.home;
    state.vars.USER = state.vars.LOGNAME = u.name;
  }
  state.cwd = spec.cwd ? normalize(spec.cwd) : state.vars.HOME;
  state.vars.PWD = state.cwd;

  for (const [k, v] of Object.entries(spec.env ?? {})) {
    state.vars[k] = v;
    if (!state.exported.includes(k)) state.exported.push(k);
  }

  for (const p of spec.processes ?? []) {
    const proc: Process = {
      ppid: 1,
      user: state.user,
      tty: '?',
      stat: 'S',
      cpu: 0,
      mem: 0.1,
      vsz: 20000,
      rss: 8000,
      start: '09:00',
      time: '0:00',
      ...p,
    };
    state.processes.push(proc);
    state.nextPid = Math.max(state.nextPid, proc.pid + 1);
  }

  Object.assign(state.network, spec.network ?? {});

  seed('before', PACK_IDS.filter((id) => id !== 'ops' && id !== 'platform'), state, spec);

  if (spec.binaries && state.systemd) Object.assign(state.systemd.binaries, spec.binaries);
  if (spec.dns && state.net) state.net.records.push(...spec.dns);
  if (spec.publicIp && state.net) state.net.publicIp = spec.publicIp;
  if (spec.routing) configureRouted(state, spec.routing.links, spec.routing.routes ?? [], { netplan: spec.routing.netplan });
  if (spec.machines?.length) {
    const hosts: string[] = [];
    for (const m of spec.machines) {
      const ms = createMachine({ hostname: m.hostname, ip: m.ip, user: m.user, sshUsers: m.sshUsers, keyFile: m.keyFile, packages: m.packages, files: m.files, up: m.up }, state.clock);
      if (m.aptUpdated) ms.aptLists = true;
      if (m.links) configureRouted(ms, m.links, m.routes ?? [], { forwarding: m.forwarding ?? false, netplan: m.netplan });
      (state.machines ??= {})[m.hostname] = ms;
      if (m.hosts !== false) hosts.push(`${m.ip}\t${m.hostname}`);
    }
    if (hosts.length) vfs.writeFile('/etc/hosts', vfs.readFile('/etc/hosts') + hosts.join('\n') + '\n');
  }
  if (spec.pki) {
    const day = 86400000;
    const caKeyId = blobSha('ca:' + (spec.pki.ca ?? 'Opsipelago Internal CA'));
    const ca = makeCert({ subject: { CN: spec.pki.ca ?? 'Opsipelago Internal CA', O: 'Opsipelago' }, days: 3650, from: state.clock - 400 * day, keyId: caKeyId, isCA: true });
    const put = (p: string, c: string, mode = 0o644) => {
      vfs.mkdir(dirname(p), { parents: true });
      vfs.writeFile(p, c);
      vfs.chmod(p, mode);
      // Files handed to the learner in their home directory are theirs.
      if (p.startsWith('/home/student/')) {
        vfs.chown(p, 'student', 'student');
        if (dirname(p) !== '/home/student') vfs.chown(dirname(p), 'student', 'student');
      }
    };
    if (spec.pki.caCert) put(spec.pki.caCert, pem('cert', ca));
    if (spec.pki.caKey) put(spec.pki.caKey, keyPem(caKeyId), 0o600);
    if (spec.pki.trusted !== false) put('/etc/ssl/certs/opsipelago-internal-ca.pem', pem('cert', ca));
    for (const [path, c] of Object.entries(spec.pki.certs ?? {})) {
      const keyId = blobSha('leaf:' + path);
      const valid = c.validDays ?? 90;
      const notAfter = state.clock + c.daysLeft * day;
      const cert = makeCert({ subject: { CN: c.cn }, issuer: c.selfSigned ? undefined : ca.subject, sans: c.sans ?? [c.cn], days: valid, from: notAfter - valid * day, keyId, issuerKeyId: c.selfSigned ? keyId : caKeyId });
      put(path, pem('cert', cert));
      put(c.key, keyPem(keyId), 0o600);
    }
  }
  if (spec.remotes && state.net) state.net.remotes.push(...spec.remotes);
  if (spec.perf && state.perf) {
    state.perf = { ...state.perf, ...spec.perf };
    refreshProc(state);
  }
  for (const d of spec.disks ?? []) {
    const existing = state.disks.find((x) => x.mount === d.mount);
    if (existing) Object.assign(existing, d);
    else state.disks.push({ filesystem: d.filesystem ?? `/dev/sdb1`, size: d.size ?? 10485760, used: d.used ?? 0, ...d });
  }

  // These packs seed things that live on the machines created above.
  seed('before', ['storage', 'ops', 'platform'], state, spec);

  if (spec.setup?.length) {
    // When the starting directory is created by setup (e.g. a clone), setup itself starts in $HOME.
    if (!new Vfs(state.fs, { name: 'root', groups: ['root'] }).exists(state.cwd)) {
      state.cwd = state.vars.HOME;
      state.vars.PWD = state.cwd;
    }
    const shell = createShell(state);
    for (const line of spec.setup) {
      const r = shell.run(line);
      if (r.exitCode !== 0) {
        const out = r.output.map((c) => c.text).join('');
        throw new Error(`initialState: setup command failed (exit ${r.exitCode}): ${line}\n${out}`);
      }
    }
    // The learner starts with a clean slate: setup isn't part of their history.
    state.history = [];
    state.commandLog = [];
    state.lastExit = 0;
    for (const m of spec.machines ?? []) {
      const ms = state.machines?.[m.hostname];
      if (m.downAfterSetup && ms?.machine) ms.machine.up = false;
    }
    state.clock += (spec.setupAge ?? 300) * 1000;
    state.cwd = spec.cwd ? normalize(spec.cwd) : state.vars.HOME;
    state.vars.PWD = state.cwd;
    delete state.oldCwd;
  }

  seed('after', ['ops', 'git', 'kube', 'platform'], state, spec);

  // Sanity check: the learner must be able to stand in the starting directory.
  const learner = new Vfs(state.fs, identityOf(state));
  let cwdOk = false;
  try {
    const node = learner.lookup(state.cwd);
    cwdOk = node.type === 'dir' && learner.can(node, 1);
  } catch {
    cwdOk = false;
  }
  if (!cwdOk) throw new Error(`initialState: cwd '${state.cwd}' is not an accessible directory`);
  return state;
}
