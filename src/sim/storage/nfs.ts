/**
 * NFS: /etc/exports and the server's export table (exportfs), what a client may do with an export, mounting
 * it (the client sees the server's own directory), showmount, and the mount policy the filesystem follows
 * (read-only exports, root_squash). Servers are the other machines on the network.
 */
import { diskUsage, mountFor } from '../disk';
import { findMachine, isInstalled, reach, worldOf } from '../machines';
import { isIp, resolveHost } from '../netsim/resolve';
import { inSubnet, parseCidr } from '../netsim/routing';
import type { CommandContext, CommandDef } from '../shell/types';
import type { SimState } from '../state';
import { reloadHooks, startHooks } from '../systemd/hooks';
import { isWithin, normalize } from '../vfs/path';
import type { DirNode } from '../vfs/types';
import { Vfs, type MountAccess, type MountPolicy } from '../vfs/vfs';
import { hasOption, parentAndName, storageOf } from './model';
import { rootRead } from './raid';
import type { MountEntry } from './types';

export const EXPORTS = '/etc/exports';
export const NFS_UNIT = 'nfs-server.service';
const ROOT = { name: 'root', groups: ['root'] };

export interface NfsExport {
  path: string;
  /** Host name, IP, CIDR network, *.domain or * (everyone). */
  client: string;
  /** Options as written; the defaults (ro, root_squash) apply to what is missing. */
  options: string[];
}

const OPTIONS = /^(rw|ro|sync|async|no_wdelay|wdelay|no_subtree_check|subtree_check|root_squash|no_root_squash|all_squash|no_all_squash|secure|insecure|hide|nohide|crossmnt|no_acl|acl|fsid=\S+|anonuid=\d+|anongid=\d+|sec=[\w:]+|mp|mountpoint(=\S+)?|auth_nlm|no_auth_nlm|secure_locks|insecure_locks|pnfs|no_pnfs)$/;

const rw = (e: NfsExport) => e.options.includes('rw');
export const squashes = (e: NfsExport): 'root' | 'all' | 'none' => (e.options.includes('all_squash') ? 'all' : e.options.includes('no_root_squash') ? 'none' : 'root');

/** Parse /etc/exports (or one `exportfs -o` request): the exports, and exportfs's messages. */
export function parseExports(state: SimState, text: string): { exports: NfsExport[]; warnings: string[]; errors: string[] } {
  const exports: NfsExport[] = [];
  const warnings: string[] = [];
  const errors: string[] = [];
  const vfs = new Vfs(state.fs, ROOT);
  const lines = text.replace(/\\\n/g, ' ').split('\n');
  lines.forEach((raw, i) => {
    const t = raw.replace(/#.*/, '').trim();
    if (!t) return;
    const n = i + 1;
    const [path, ...clients] = t.split(/\s+/);
    if (!path.startsWith('/')) {
      errors.push(`exportfs: ${EXPORTS}:${n}: syntax error: path must begin with a slash`);
      return;
    }
    if (!clients.length) {
      warnings.push(`exportfs: No host name given with ${path} (ro), suggest *(ro) to avoid warning`);
      clients.push('*(ro)');
    }
    if (!vfs.exists(path)) {
      errors.push(`exportfs: Failed to stat ${path}: No such file or directory`);
      return;
    }
    if (state.storage?.mounts.some((m) => m.fstype === 'nfs4' && isWithin(path, m.target))) {
      errors.push(`exportfs: ${path} does not support NFS export`);
      return;
    }
    for (const c of clients) {
      const m = /^([^()]*)(?:\(([^()]*)\))?$/.exec(c);
      if (!m) {
        errors.push(`exportfs: ${EXPORTS}:${n}: syntax error: bad option list`);
        continue;
      }
      let client = m[1];
      const options = (m[2] ?? '').split(',').filter(Boolean);
      const bad = options.find((o) => !OPTIONS.test(o));
      if (bad) {
        errors.push(`exportfs: ${EXPORTS}:${n}: unknown keyword "${bad}"`);
        continue;
      }
      if (!client) {
        warnings.push(`exportfs: No host name given with ${path} (${m[2] ?? ''}), suggest *(${m[2] ?? ''}) to avoid warning`);
        client = '*';
      } else if (m[2] === undefined) warnings.push(`exportfs: No options for ${path} ${client}: suggest ${client}(sync) to avoid warning`);
      if (!options.includes('no_subtree_check') && !options.includes('subtree_check')) warnings.push(`exportfs: ${EXPORTS} [${n}]: Neither 'subtree_check' or 'no_subtree_check' specified for export "${client}:${path}".\n  Assuming default behaviour ('no_subtree_check').\n  NOTE: this default has changed since nfs-utils version 1.0.x\n`);
      exports.push({ path: normalize(path), client, options });
    }
  });
  return { exports, warnings, errors };
}

const active = (m: SimState) => m.systemd?.units[NFS_UNIT]?.active === 'active';

/** Read /etc/exports into the kernel's table (`exportfs -r`, and each start or reload of the server). */
function reexport(m: SimState): { warnings: string[]; errors: string[] } {
  const r = parseExports(m, rootRead(m, EXPORTS) ?? '');
  m.nfs = { table: r.exports };
  return r;
}

startHooks.push((state, unit) => {
  if (unit !== NFS_UNIT) return;
  for (const msg of reexport(state).errors) state.systemd!.journal.push({ time: state.clock, ident: 'exportfs', pid: 1, unit, message: msg, priority: 3 });
});
reloadHooks.push((state, unit) => (unit === NFS_UNIT ? reexport(state).errors.map((msg) => ({ msg, prio: 3 })) : undefined));

const table = (m: SimState): NfsExport[] => (m.nfs ?? (reexport(m), m.nfs!)).table;

// ------------------------------------------------------------------ who gets what

const specificity = (c: string) => (c === '*' ? 0 : c.includes('*') || c.includes('?') ? 1 : c.includes('/') ? 2 : 3);

function matches(world: SimState, client: string, ip: string): boolean {
  if (client === '*') return true;
  if (client.includes('/')) {
    const net = parseCidr(client);
    return !!net && inSubnet(ip, net.ip, net.prefix);
  }
  if (isIp(client)) return client === ip;
  if (/[*?]/.test(client)) {
    const re = new RegExp('^' + client.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^.]*').replace(/\?/g, '[^.]') + '$');
    return (world.net?.records ?? []).some((r) => r.value === ip && re.test(r.name));
  }
  return resolveHost(world, client) === ip;
}

/** The export of `list` that applies to a client asking for `path`: deepest directory, then the most specific client. */
export function exportFor(world: SimState, list: NfsExport[], path: string, ip: string): NfsExport | 'denied' | undefined {
  const at = list.filter((e) => isWithin(path, e.path)).sort((a, b) => b.path.length - a.path.length);
  if (!at.length) return undefined;
  const same = at.filter((e) => e.path === at[0].path && matches(world, e.client, ip)).sort((a, b) => specificity(b.client) - specificity(a.client));
  return same[0] ?? 'denied';
}

export const currentExports = (m: SimState): NfsExport[] => (active(m) ? table(m) : []);

const worldFor = (state: SimState) => (state.machines ? state : (worldOf(state) ?? state));
export const clientIp = (state: SimState) => state.machine?.ip ?? state.net?.interfaces.find((i) => i.name !== 'lo')?.ip ?? '10.0.1.15';

export const nfsSource = (source: string): { host: string; path: string } | undefined => {
  const m = /^([\w.-]+):(\/.*)$/.exec(source);
  return m ? { host: m[1], path: normalize(m[2]) } : undefined;
};

type Found = { server: SimState; ip: string; exp: NfsExport; node: DirNode } | { error: string };

/** What the server answers when `state` asks to mount `source`: the export and its directory, or mount.nfs's error. */
export function askServer(state: SimState, source: string): Found {
  const src = nfsSource(source)!;
  const world = worldFor(state);
  const ip = resolveHost(state, src.host) ?? resolveHost(world, src.host);
  if (!ip) return { error: `mount.nfs: Failed to resolve server ${src.host}: Name or service not known` };
  const me = clientIp(state);
  if (ip.startsWith('127.') || ip === me) return { error: `opsipelago: mounting a machine's own NFS export is not simulated; mount it from another machine` };
  const server = findMachine(world, ip);
  const r = server ? reach(world, server, ip, 2049, state.machine?.ip) : world.net?.remotes.some((x) => x.ip === ip && x.up) ? 'refused' : 'timeout';
  if (r !== 'ok') return { error: `mount.nfs: Connection ${r === 'refused' ? 'refused' : 'timed out'}` };
  const exp = exportFor(world, table(server!), src.path, me);
  if (exp === 'denied') return { error: `mount.nfs: access denied by server while mounting ${source}` };
  let node;
  try {
    node = new Vfs(server!.fs, ROOT).lookup(src.path);
  } catch {
    node = undefined;
  }
  if (!exp || node?.type !== 'dir') return { error: `mount.nfs: mounting ${source} failed, reason given by server: No such file or directory` };
  return { server: server!, ip, exp, node };
}

const NFS_OPTION = /^(vers|nfsvers|proto|port|timeo|retrans|rsize|wsize|sec|retry|actimeo|acregmin|acregmax|acdirmin|acdirmax|lookupcache|clientaddr|nconnect|minorversion)=\S+$|^(hard|soft|softerr|bg|fg|intr|nointr|tcp|udp|lock|nolock|ac|noac|cto|nocto|sharecache|nosharecache)$/;
export const isNfsOption = (o: string) => NFS_OPTION.test(o);
export const isNfsType = (t: string | undefined) => t === 'nfs' || t === 'nfs4';

export const NO_HELPER = (target: string) => `mount: ${target}: bad option; for several filesystems (e.g. nfs, cifs) you might need a /sbin/mount.<type> helper program.\n       dmesg(1) may have more information after failed mount system call.`;

/** Mount an export: the client's directory becomes the server's. `options` are the generic ones, already checked. */
export function attachNfs(state: SimState, source: string, target: string, f: Exclude<Found, { error: string }>, options: string): void {
  const st = storageOf(state);
  const src = nfsSource(source)!;
  const pn = parentAndName(state, target)!;
  st.hidden[target] = pn.parent.children[pn.name];
  pn.parent.children[pn.name] = f.node;
  const soft = options.split(',').includes('soft');
  const generic = options.split(',').filter((o) => !isNfsOption(o)).join(',');
  st.mounts.push({ source: `${src.host}:${src.path}`, target, fstype: 'nfs4', options: `${generic},vers=4.2,rsize=262144,wsize=262144,namlen=255,${soft ? 'soft' : 'hard'},proto=tcp,timeo=600,retrans=2,sec=sys,clientaddr=${clientIp(state)},local_lock=none,addr=${f.ip}` });
  // df shows the server's filesystem; what lies under the mount point is counted on top.
  const disk = mountFor(f.server.disks, src.path)!;
  const all = diskUsage(f.server, disk);
  const below = diskUsage(f.server, { ...disk, mount: src.path, used: 0, inodesUsed: 0 });
  state.disks.push({ filesystem: `${src.host}:${src.path}`, mount: target, fstype: 'nfs4', size: disk.size, used: Math.max(0, all.usedKb - below.usedKb), inodes: disk.inodes, inodesUsed: Math.max(0, all.inodesUsed - below.inodesUsed) });
}

/** An NFS server refuses to unmount a filesystem it exports: the kernel holds it. */
export const exportsWithin = (state: SimState, target: string) => currentExports(state).some((e) => isWithin(e.path, target));

/** Read-only and NFS mounts, as the shell's filesystem layer sees them. Asked live: a changed export shows at once. */
export function mountPolicy(state: SimState): MountPolicy | undefined {
  const special = (m: MountEntry) => m.fstype === 'nfs4' || hasOption(m.options, 'ro');
  const mounts = state.storage?.mounts ?? [];
  if (!mounts.some(special)) return undefined;
  const byDepth = [...mounts].sort((a, b) => b.target.length - a.target.length);
  const answers = new Map<string, MountAccess | undefined>();
  const accessOf = (m: MountEntry): MountAccess | undefined => {
    if (!special(m)) return undefined;
    const ro = hasOption(m.options, 'ro');
    if (m.fstype !== 'nfs4') return { readOnly: ro };
    const f = askServer(state, m.source);
    // A real client with a hard mount hangs until the server is back; the simulated shell cannot, so it fails.
    if ('error' in f) return { error: /access denied|No such file/.test(f.error) ? 'ESTALE' : 'EIO' };
    const squash = squashes(f.exp);
    return { readOnly: ro || !rw(f.exp), squash: squash === 'all' || (squash === 'root' && state.user === 'root') };
  };
  return (path) => {
    const m = byDepth.find((x) => isWithin(path, x.target));
    if (!m) return undefined;
    if (!answers.has(m.target)) answers.set(m.target, accessOf(m));
    return answers.get(m.target);
  };
}

// ------------------------------------------------------------------ exportfs, showmount

function missing(ctx: CommandContext, name: string, pkg: string): boolean {
  if (isInstalled(ctx.state, pkg)) return false;
  ctx.err(`Command '${name}' not found, but can be installed with:\nsudo apt install ${pkg}\n`);
  return true;
}

function shown(e: NfsExport): string {
  const o = e.options;
  const has = (x: string) => o.includes(x);
  return [
    has('async') ? 'async' : 'sync',
    has('no_wdelay') ? 'no_wdelay' : 'wdelay',
    has('nohide') ? 'nohide' : 'hide',
    ...(has('crossmnt') ? ['crossmnt'] : []),
    ...(has('subtree_check') ? [] : ['no_subtree_check']),
    ...o.filter((x) => /^(anonuid|anongid|fsid)=/.test(x)),
    o.find((x) => x.startsWith('sec=')) ?? 'sec=sys',
    rw(e) ? 'rw' : 'ro',
    has('insecure') ? 'insecure' : 'secure',
    has('no_root_squash') ? 'no_root_squash' : 'root_squash',
    has('all_squash') ? 'all_squash' : 'no_all_squash',
  ].join(',');
}

export const exportfs: CommandDef = {
  name: 'exportfs',
  summary: 'maintain the table of exported NFS directories (-ra re-reads /etc/exports, -v lists, -o OPTIONS CLIENT:/DIR, -u)',
  run(ctx) {
    if (missing(ctx, 'exportfs', 'nfs-kernel-server')) return 127;
    const flags = new Set<string>();
    let options: string | undefined;
    const ops: string[] = [];
    for (let i = 0; i < ctx.args.length; i++) {
      const a = ctx.args[i];
      if (a === '-o') options = ctx.args[++i] ?? '';
      else if (/^-[arvuifs]+$/.test(a)) for (const c of a.slice(1)) flags.add(c);
      else if (a.startsWith('-')) {
        ctx.err(`exportfs: invalid option -- '${a.replace(/^-+/, '')}'\nusage: exportfs [-adfhioruvs] [host:/path]\n`);
        return 1;
      } else ops.push(a);
    }
    if (ctx.state.user !== 'root') {
      ctx.err('exportfs: could not open /var/lib/nfs/.etab.lock for locking: errno 13 (Permission denied)\n');
      return 1;
    }
    const { state } = ctx;
    if (!state.nfs) state.nfs = { table: [] };
    const report = (r: { warnings: string[]; errors: string[] }) => {
      for (const w of r.warnings) ctx.note(w + '\n');
      for (const e of r.errors) ctx.err(e + '\n');
      return r.errors.length ? 1 : 0;
    };
    const line = (e: NfsExport) => `exporting ${e.client}:${e.path}\n`;
    if (flags.has('u')) {
      if (flags.has('a')) state.nfs.table = [];
      for (const op of ops) {
        const [client, path] = [op.slice(0, op.indexOf(':')), op.slice(op.indexOf(':') + 1)];
        const before = state.nfs.table.length;
        state.nfs.table = state.nfs.table.filter((e) => !(e.client === client && e.path === normalize(path)));
        if (state.nfs.table.length === before) {
          ctx.err(`exportfs: Could not find '${op}' to unexport.\n`);
          return 1;
        }
      }
      return 0;
    }
    if (flags.has('r') || (flags.has('a') && !ops.length)) {
      const old = state.nfs.table;
      const r = reexport(state);
      // -a alone adds to the table, -r makes it match the file.
      if (!flags.has('r')) state.nfs.table.push(...old.filter((e) => !state.nfs!.table.some((x) => x.path === e.path && x.client === e.client)));
      if (flags.has('v')) for (const e of state.nfs.table) ctx.out(line(e));
      return report(r);
    }
    if (ops.length) {
      let code = 0;
      for (const op of ops) {
        const at = op.indexOf(':/');
        if (at < 0) {
          ctx.err(`exportfs: Invalid exporting option: ${op}\n`);
          return 1;
        }
        const r = parseExports(state, `${op.slice(at + 1)} ${op.slice(0, at)}(${options ?? ''})`);
        for (const e of r.exports) {
          state.nfs.table = [...state.nfs.table.filter((x) => !(x.path === e.path && x.client === e.client)), e];
          if (flags.has('v')) ctx.out(line(e));
        }
        code = report(r) || code;
      }
      return code;
    }
    for (const e of state.nfs.table) {
      const client = e.client === '*' ? '<world>' : e.client;
      ctx.out(`${e.path.length > 14 ? `${e.path}\n\t\t` : `${e.path.padEnd(14)}\t`}${client}${flags.has('v') || flags.has('s') ? `(${shown(e)})` : ''}\n`);
    }
    return 0;
  },
};

export const showmount: CommandDef = {
  name: 'showmount',
  summary: "list an NFS server's exports (showmount -e SERVER)",
  run(ctx) {
    if (missing(ctx, 'showmount', 'nfs-common')) return 127;
    const host = ctx.args.find((a) => !a.startsWith('-')) ?? 'localhost';
    if (!ctx.args.includes('-e') && !ctx.args.includes('--exports')) {
      ctx.err('opsipelago: only showmount -e [SERVER] is simulated\n');
      return 1;
    }
    const { state } = ctx;
    const world = worldFor(state);
    const ip = resolveHost(state, host) ?? resolveHost(world, host);
    if (!ip) {
      ctx.err('clnt_create: RPC: Unknown host\n');
      return 1;
    }
    const self = ip.startsWith('127.') || ip === clientIp(state);
    const server = self ? state : findMachine(world, ip);
    const r = self ? 'ok' : server ? reach(world, server, ip, 111, state.machine?.ip) : 'timeout';
    if (r !== 'ok' || !server) {
      ctx.err(`clnt_create: RPC: ${r === 'refused' ? 'Unable to receive' : 'Timed out'}\n`);
      return 1;
    }
    if (!active(server)) {
      ctx.err('clnt_create: RPC: Program not registered\n');
      return 1;
    }
    const byPath = new Map<string, string[]>();
    for (const e of table(server)) byPath.set(e.path, [...(byPath.get(e.path) ?? []), e.client === '*' ? '(everyone)' : e.client]);
    if (!ctx.args.includes('--no-headers')) ctx.out(`Export list for ${host}:\n`);
    const w = Math.max(0, ...[...byPath.keys()].map((p) => p.length));
    for (const [p, c] of byPath) ctx.out(`${p.padEnd(w)} ${c.includes('(everyone)') ? '(everyone)' : c.join(',')}\n`);
    return 0;
  },
};
