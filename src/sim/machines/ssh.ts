/** ssh: log in to (or run one command on) a managed machine. */
import type { CommandContext, CommandDef } from '../shell/types';
import type { SimState } from '../state';
import { resolveHost } from '../netsim/resolve';
import { findMachine, machineShell, reach } from './index';
import { sshdEffective } from '../security/hardening';

/** Whether programs run over ssh right now have a terminal: `ssh host command` gives them none (without -t). */
export const remoteSession = { tty: true };

function quote(a: string): string {
  return /^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`;
}

/** Become `user` on machine `m` (fresh login session). */
export function loginAs(m: SimState, user: string): SimState {
  const entry = m.users.find((u) => u.name === user)!;
  m.user = user;
  m.cwd = entry.home;
  m.vars = { ...m.vars, USER: user, LOGNAME: user, HOME: entry.home, PWD: entry.home };
  delete m.vars.SUDO_USER;
  return m;
}

export interface SshTarget {
  m: SimState;
  user: string;
}

/** Connect and authenticate like ssh does; returns the target or prints ssh's error. */
export function sshConnect(state: SimState, dest: string, opts: { identity?: string; err: (s: string) => void; note: (s: string) => void; vfsRead: (p: string) => { mode: number } | null; /** Connect through this jump host (`ssh -J`): the connection comes from its address. */ jump?: SimState }): SshTarget | null {
  const at = dest.lastIndexOf('@');
  const host = at >= 0 ? dest.slice(at + 1) : dest;
  const user = at >= 0 ? dest.slice(0, at) : state.user;
  const ip = resolveHost(state, host);
  if (!ip) {
    opts.err(`ssh: Could not resolve hostname ${host}: Temporary failure in name resolution\n`);
    return null;
  }
  const m = findMachine(state, host);
  if (!m) {
    const remote = state.net?.remotes.find((r) => r.ip === ip);
    if (remote?.up && remote.services[22]) opts.err(`${user}@${host}: Permission denied (publickey).\n`);
    else if (remote?.up) opts.err(`ssh: connect to host ${host} port 22: Connection refused\n`);
    else opts.err(`ssh: connect to host ${host} port 22: Connection timed out\n`);
    return null;
  }
  const r = reach(state, m, ip, 22, opts.jump?.machine?.ip);
  if (r !== 'ok') {
    if (opts.jump) opts.err(`channel 0: open failed: connect failed: ${r === 'timeout' ? 'Connection timed out' : 'Connection refused'}\nstdio forwarding failed\nConnection closed by UNKNOWN port 65535\n`);
    else opts.err(`ssh: connect to host ${host} port 22: ${r === 'timeout' ? 'Connection timed out' : 'Connection refused'}\n`);
    return null;
  }
  const knownPath = `${state.vars.HOME}/.ssh/known_hosts`;
  const denied = () => {
    opts.err(`${user}@${host}: Permission denied (publickey).\n`);
    return null;
  };
  // Host key: first connection adds it (StrictHostKeyChecking=accept-new style, as a note).
  const known = opts.vfsRead(knownPath) as unknown as { content?: string } | null;
  if (!known?.content?.includes(host)) opts.note(`Warning: Permanently added '${host}' (ED25519) to the list of known hosts.\n`);
  const key = m.machine!.keyFile;
  if (key) {
    if (!opts.identity) return denied();
    const st = opts.vfsRead(opts.identity);
    if (!st) {
      opts.note(`Warning: Identity file ${opts.identity} not accessible: No such file or directory.\n`);
      return denied();
    }
    if (st.mode & 0o077) {
      opts.err(
        `@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@\n@         WARNING: UNPROTECTED PRIVATE KEY FILE!          @\n@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@\nPermissions 0${(st.mode & 0o777).toString(8)} for '${opts.identity}' are too open.\nIt is required that your private key files are NOT accessible by others.\nThis private key will be ignored.\nLoad key "${opts.identity}": bad permissions\n`,
      );
      return denied();
    }
    const content = (st as { content?: string }).content ?? '';
    if (opts.identity.split('/').pop() !== key && !content.includes(key.replace(/-/g, ''))) return denied();
  }
  const eff = sshdEffective(m);
  if (user === 'root' && eff.permitrootlogin === 'no') return denied();
  if (eff.allowusers && !eff.allowusers.split(/\s+/).includes(user)) return denied();
  if (!m.machine!.sshUsers.includes(user) || !m.users.some((u) => u.name === user)) return denied();
  return { m, user };
}

/** Add the host's key to ~/.ssh/known_hosts (after the first connection's warning). */
export function rememberHost(ctx: CommandContext, host: string): void {
  try {
    const home = ctx.state.vars.HOME;
    ctx.vfs.mkdir(`${home}/.ssh`, { parents: true });
    const kh = `${home}/.ssh/known_hosts`;
    const cur = ctx.vfs.exists(kh) ? ctx.vfs.readFile(kh) : '';
    if (!cur.includes(host)) ctx.vfs.writeFile(kh, `${host} ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI${host.length}opsipelago\n`, { append: true });
  } catch {
    /* read-only home: ssh just warns */
  }
}

export const ssh: CommandDef = {
  name: 'ssh',
  summary: 'log in to a remote machine (ssh [-i key] user@host [command])',
  run(ctx: CommandContext) {
    const args = [...ctx.args];
    let identity: string | undefined;
    let jump: string | undefined;
    let tty = false;
    const rest: string[] = [];
    while (args.length) {
      const a = args.shift()!;
      if (rest.length) {
        rest.push(a);
        continue;
      }
      if (a === '-i') identity = args.shift();
      else if (a === '-J') jump = args.shift();
      else if (a === '-o') args.shift();
      else if (a === '-t' || a === '-tt') tty = true;
      else if ( a === '-T' || a === '-q') continue;
      else if (a === '-p') {
        const p = args.shift();
        if (p !== '22') {
          ctx.err(`opsipelago: ssh only simulates port 22\n`);
          return 255;
        }
      } else if (a.startsWith('-')) {
        ctx.err(`opsipelago: ssh supports -i, -J, -o, -p, -t (got ${a})\n`);
        return 255;
      } else rest.push(a);
    }
    if (!rest.length) {
      ctx.err('usage: ssh [-46AaCfGgKkMNnqsTtVvXxYy] [-B bind_interface] [-b bind_address]\n           [-i identity_file] [-p port] destination [command [argument ...]]\n');
      return 255;
    }
    const [dest, ...cmd] = rest;
    const vfsRead = (p: string) => {
      try {
        const path = ctx.resolve(p.replace(/^~(?=\/|$)/, ctx.state.vars.HOME ?? '~'));
        const node = ctx.vfs.lookup(path);
        return { mode: node.mode, content: node.type === 'file' ? ctx.vfs.readFile(path) : '' };
      } catch {
        return null;
      }
    };
    // ProxyJump: authenticate to the jump host, then to the target through it (both with the local key).
    let via: SimState | undefined;
    if (jump) {
      if (jump.includes(',')) {
        ctx.err('opsipelago: ssh -J simulates a single jump host\n');
        return 255;
      }
      const j = sshConnect(ctx.state, jump, { identity, err: ctx.err, note: ctx.note, vfsRead });
      if (!j) return 255;
      rememberHost(ctx, jump.slice(jump.lastIndexOf('@') + 1));
      via = j.m;
    }
    const t = sshConnect(ctx.state, dest, { identity, err: ctx.err, note: ctx.note, vfsRead, jump: via });
    if (!t) return 255;
    rememberHost(ctx, dest.slice(dest.lastIndexOf('@') + 1));
    const m = loginAs(t.m, t.user);
    if (cmd.length) {
      const line = cmd.length === 1 ? cmd[0] : cmd.map(quote).join(' ');
      const outer = remoteSession.tty;
      remoteSession.tty = outer && tty;
      let r;
      try {
        r = machineShell(m).run(line, ctx.stdin);
      } finally {
        remoteSession.tty = outer;
      }
      for (const c of r.output) (c.stream === 'stdout' ? ctx.out : c.note ? ctx.note : ctx.err)(c.text);
      return r.exitCode;
    }
    ctx.out(`Welcome to Ubuntu 24.04.1 LTS (GNU/Linux 6.8.0-1015-aws x86_64)\n\n * Documentation:  https://help.ubuntu.com\n\nLast login: Thu Nov  5 09:12:44 2026 from 10.0.1.15\n`);
    ctx.shell.attach(m, () => undefined);
    return 0;
  },
};
