/** Account management: useradd, usermod, userdel, groupadd, groupdel, gpasswd, groups, getent, passwd, su. */
import { findUser, groupsOf } from '../shell/identity';
import type { CommandContext, CommandDef } from '../shell/types';
import { asUser } from '../commands/linux/sudo';
import { addUser, groupLine, nextId, passwdLine, removeUser, setMembership, syncAccountFiles } from './db';

const NAME_RE = /^[a-z_][a-z0-9_-]*\$?$/;

/** Only root may change accounts; the real tools fail on the lock file. */
function needRoot(ctx: CommandContext, lock = '/etc/passwd'): boolean {
  if (ctx.state.user === 'root') return true;
  ctx.err(`${ctx.name}: Permission denied.\n${ctx.name}: cannot lock ${lock}; try again later.\n`);
  return false;
}

/** Split `-G a,b -m name` into options and operands; returns null after printing a usage error. */
function options(ctx: CommandContext, valued: string, flags: string, long: Record<string, string> = {}): { opts: Record<string, string>; flags: Set<string>; operands: string[] } | null {
  const opts: Record<string, string> = {};
  const set = new Set<string>();
  const operands: string[] = [];
  for (let i = 0; i < ctx.args.length; i++) {
    let a = ctx.args[i];
    if (a.startsWith('--') && long[a.slice(2)]) a = `-${long[a.slice(2)]}`;
    if (!a.startsWith('-') || a === '-') {
      operands.push(a);
      continue;
    }
    for (let k = 1; k < a.length; k++) {
      const f = a[k];
      if (valued.includes(f)) {
        const value = a.slice(k + 1) || ctx.args[++i];
        if (value === undefined) {
          ctx.err(`${ctx.name}: option requires an argument -- '${f}'\n`);
          return null;
        }
        opts[f] = value;
        break;
      }
      if (!flags.includes(f)) {
        ctx.err(`${ctx.name}: invalid option -- '${f}'\n(opsipelago supports: ${[...valued].map((v) => `-${v} VALUE`).concat([...flags].map((x) => `-${x}`)).join(' ')})\n`);
        return null;
      }
      set.add(f);
    }
  }
  return { opts, flags: set, operands };
}

export const useradd: CommandDef = {
  name: 'useradd',
  summary: 'create a user account (-m home, -s shell, -G groups, -u uid, -c comment, -r system)',
  run(ctx) {
    const p = options(ctx, 'sGgudc', 'mrMU', { 'create-home': 'm', shell: 's', groups: 'G', gid: 'g', uid: 'u', 'home-dir': 'd', comment: 'c', system: 'r' });
    if (!p) return 2;
    const name = p.operands[0];
    if (!name) {
      ctx.err('Usage: useradd [options] LOGIN\n');
      return 2;
    }
    if (!needRoot(ctx)) return 1;
    if (!NAME_RE.test(name)) {
      ctx.err(`useradd: invalid user name '${name}': use --badname to ignore\n`);
      return 3;
    }
    if (findUser(ctx.state, name)) {
      ctx.err(`useradd: user '${name}' already exists\n`);
      return 9;
    }
    const groups = p.opts.G ? p.opts.G.split(',').filter(Boolean) : [];
    for (const g of [...groups, ...(p.opts.g ? [p.opts.g] : [])]) {
      if (!ctx.state.groups.some((x) => x.name === g || String(x.gid) === g)) {
        ctx.err(`useradd: group '${g}' does not exist\n`);
        return 6;
      }
    }
    if (p.opts.u !== undefined) {
      if (!/^\d+$/.test(p.opts.u)) {
        ctx.err(`useradd: invalid user ID '${p.opts.u}'\n`);
        return 3;
      }
      if (ctx.state.users.some((u) => u.uid === Number(p.opts.u))) {
        ctx.err(`useradd: UID ${p.opts.u} is not unique\n`);
        return 4;
      }
    }
    addUser(ctx.state, {
      name,
      uid: p.opts.u !== undefined ? Number(p.opts.u) : undefined,
      group: p.opts.g,
      groups,
      home: p.opts.d,
      shell: p.opts.s,
      comment: p.opts.c,
      system: p.flags.has('r'),
      createHome: p.flags.has('m'),
    });
    return 0;
  },
};

export const usermod: CommandDef = {
  name: 'usermod',
  summary: 'modify a user account (-aG groups, -G groups, -s shell, -d home, -L lock, -U unlock)',
  run(ctx) {
    const p = options(ctx, 'Gsdcg', 'aLU', { append: 'a', groups: 'G', shell: 's', home: 'd', lock: 'L', unlock: 'U', comment: 'c' });
    if (!p) return 2;
    const name = p.operands[0];
    if (!name) {
      ctx.err('Usage: usermod [options] LOGIN\n');
      return 2;
    }
    if (!needRoot(ctx)) return 1;
    const user = findUser(ctx.state, name);
    if (!user) {
      ctx.err(`usermod: user '${name}' does not exist\n`);
      return 6;
    }
    if (p.flags.has('a') && p.opts.G === undefined) {
      ctx.err('usermod: -a flag is ONLY allowed with the -G flag\n');
      return 2;
    }
    if (p.opts.G !== undefined) {
      const groups = p.opts.G.split(',').filter(Boolean);
      const missing = groups.find((g) => !ctx.state.groups.some((x) => x.name === g));
      if (missing) {
        ctx.err(`usermod: group '${missing}' does not exist\n`);
        return 6;
      }
      setMembership(ctx.state, name, groups, p.flags.has('a'));
    }
    if (p.opts.s !== undefined) user.shell = p.opts.s;
    if (p.opts.d !== undefined) user.home = p.opts.d;
    if (p.opts.c !== undefined) user.gecos = p.opts.c;
    if (p.flags.has('L')) user.locked = true;
    if (p.flags.has('U')) delete user.locked;
    syncAccountFiles(ctx.state);
    return 0;
  },
};

export const userdel: CommandDef = {
  name: 'userdel',
  summary: 'delete a user account (-r also removes the home directory)',
  run(ctx) {
    const p = options(ctx, '', 'rf', { remove: 'r', force: 'f' });
    if (!p) return 2;
    const name = p.operands[0];
    if (!name) {
      ctx.err('Usage: userdel [options] LOGIN\n');
      return 2;
    }
    if (!needRoot(ctx)) return 1;
    if (!findUser(ctx.state, name)) {
      ctx.err(`userdel: user '${name}' does not exist\n`);
      return 6;
    }
    if (name === ctx.state.vars.SUDO_USER || name === 'root') {
      ctx.err(`userdel: user ${name} is currently used by process 1001\n`);
      return 8;
    }
    removeUser(ctx.state, name, p.flags.has('r'));
    return 0;
  },
};

export const groupadd: CommandDef = {
  name: 'groupadd',
  summary: 'create a group (-g gid, -r system)',
  run(ctx) {
    const p = options(ctx, 'g', 'rf', { gid: 'g', system: 'r' });
    if (!p) return 2;
    const name = p.operands[0];
    if (!name) {
      ctx.err('Usage: groupadd [options] GROUP\n');
      return 2;
    }
    if (!needRoot(ctx, '/etc/group')) return 1;
    if (ctx.state.groups.some((g) => g.name === name)) {
      if (p.flags.has('f')) return 0;
      ctx.err(`groupadd: group '${name}' already exists\n`);
      return 9;
    }
    if (p.opts.g !== undefined && ctx.state.groups.some((g) => String(g.gid) === p.opts.g)) {
      ctx.err(`groupadd: GID '${p.opts.g}' already exists\n`);
      return 4;
    }
    ctx.state.groups.push({ name, gid: p.opts.g !== undefined ? Number(p.opts.g) : nextId(ctx.state.groups.map((g) => g.gid), p.flags.has('r') ? 100 : 1000), members: [] });
    syncAccountFiles(ctx.state);
    return 0;
  },
};

export const groupdel: CommandDef = {
  name: 'groupdel',
  summary: 'delete a group',
  run(ctx) {
    const name = ctx.args.find((a) => !a.startsWith('-'));
    if (!name) {
      ctx.err('Usage: groupdel [options] GROUP\n');
      return 2;
    }
    if (!needRoot(ctx, '/etc/group')) return 1;
    const group = ctx.state.groups.find((g) => g.name === name);
    if (!group) {
      ctx.err(`groupdel: group '${name}' does not exist\n`);
      return 6;
    }
    const owner = ctx.state.users.find((u) => u.gid === group.gid);
    if (owner) {
      ctx.err(`groupdel: cannot remove the primary group of user '${owner.name}'\n`);
      return 8;
    }
    ctx.state.groups = ctx.state.groups.filter((g) => g !== group);
    syncAccountFiles(ctx.state);
    return 0;
  },
};

export const gpasswd: CommandDef = {
  name: 'gpasswd',
  summary: 'add or remove a group member (-a USER GROUP, -d USER GROUP)',
  run(ctx) {
    const [flag, user, groupName] = ctx.args;
    if ((flag !== '-a' && flag !== '-d') || !user || !groupName) {
      ctx.err('Usage: gpasswd [option] GROUP\n(opsipelago supports: -a USER GROUP, -d USER GROUP)\n');
      return 2;
    }
    if (ctx.state.user !== 'root') {
      ctx.err('gpasswd: Permission denied.\n');
      return 1;
    }
    const group = ctx.state.groups.find((g) => g.name === groupName);
    if (!group) {
      ctx.err(`gpasswd: group '${groupName}' does not exist in /etc/group\n`);
      return 3;
    }
    if (!findUser(ctx.state, user)) {
      ctx.err(`gpasswd: user '${user}' does not exist\n`);
      return 3;
    }
    if (flag === '-a') {
      ctx.out(`Adding user ${user} to group ${groupName}\n`);
      if (!group.members.includes(user)) group.members.push(user);
    } else {
      if (!group.members.includes(user)) {
        ctx.err(`gpasswd: user '${user}' is not a member of '${groupName}'\n`);
        return 3;
      }
      ctx.out(`Removing user ${user} from group ${groupName}\n`);
      group.members = group.members.filter((m) => m !== user);
    }
    syncAccountFiles(ctx.state);
    return 0;
  },
};

export const groups: CommandDef = {
  name: 'groups',
  summary: 'print the groups a user is in',
  run(ctx) {
    const names = ctx.args.length ? ctx.args : [ctx.state.user];
    let code = 0;
    for (const name of names) {
      if (!findUser(ctx.state, name)) {
        ctx.err(`groups: '${name}': no such user\n`);
        code = 1;
        continue;
      }
      ctx.out(`${ctx.args.length ? `${name} : ` : ''}${groupsOf(ctx.state, name).join(' ')}\n`);
    }
    return code;
  },
};

export const getent: CommandDef = {
  name: 'getent',
  summary: 'look up entries in the account databases (getent passwd|group [KEY])',
  run(ctx) {
    const [db, ...keys] = ctx.args;
    if (db !== 'passwd' && db !== 'group') {
      ctx.err(db ? `Unknown database: ${db}\nTry \`getent --help' or \`getent --usage' for more information.\n(opsipelago supports: passwd, group)\n` : 'getent: wrong number of arguments\n');
      return 1;
    }
    const lines = db === 'passwd' ? ctx.state.users.map((u) => ({ keys: [u.name, String(u.uid)], line: passwdLine(u) })) : ctx.state.groups.map((g) => ({ keys: [g.name, String(g.gid)], line: groupLine(g) }));
    if (!keys.length) {
      ctx.out(lines.map((l) => l.line).join('\n') + '\n');
      return 0;
    }
    let code = 0;
    for (const key of keys) {
      const hit = lines.find((l) => l.keys.includes(key));
      if (hit) ctx.out(hit.line + '\n');
      else code = 2;
    }
    return code;
  },
};

export const passwd: CommandDef = {
  name: 'passwd',
  summary: 'lock, unlock or show an account (-l USER, -u USER, -S USER); passwords themselves are not simulated',
  run(ctx) {
    const [flag, name] = ctx.args;
    if (flag === '-S') {
      // passwd -S: login, L (locked) or P (usable password), last change, min, max, warn, inactive days.
      const who = name ?? ctx.state.user;
      if (who !== ctx.state.user && ctx.state.user !== 'root') {
        ctx.err('passwd: You may not view or modify password information for ' + who + '.\n');
        return 1;
      }
      const user = findUser(ctx.state, who);
      if (!user) {
        ctx.err(`passwd: user '${who}' does not exist\n`);
        return 1;
      }
      const d = new Date(ctx.state.clock);
      const date = `${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}/${d.getUTCFullYear()}`;
      ctx.out(`${who} ${user.locked ? 'L' : 'P'} ${date} 0 99999 7 -1\n`);
      return 0;
    }
    if ((flag === '-l' || flag === '-u') && name) {
      if (ctx.state.user !== 'root') {
        ctx.err('passwd: Permission denied.\n');
        return 1;
      }
      const user = findUser(ctx.state, name);
      if (!user) {
        ctx.err(`passwd: user '${name}' does not exist\n`);
        return 1;
      }
      if (flag === '-l') user.locked = true;
      else delete user.locked;
      ctx.out('passwd: password changed.\n');
      return 0;
    }
    ctx.err('opsipelago: passwords are not simulated (accounts here log in with SSH keys or sudo). passwd supports -l USER, -u USER and -S [USER].\n');
    return 1;
  },
};

export const su: CommandDef = {
  name: 'su',
  summary: 'switch user (as root: su - USER); other users would need a password, use sudo -iu USER',
  run(ctx) {
    const args = ctx.args.filter((a) => a !== '-' && a !== '-l' && a !== '--login');
    const login = args.length !== ctx.args.length;
    const cFlag = args.indexOf('-c');
    const command = cFlag >= 0 ? args[cFlag + 1] : undefined;
    const name = args.find((a, i) => !a.startsWith('-') && (cFlag < 0 || i !== cFlag + 1)) ?? 'root';
    const user = findUser(ctx.state, name);
    if (!user) {
      ctx.err(`su: user ${name} does not exist or the user entry does not contain all the required fields\n`);
      return 1;
    }
    if (ctx.state.user !== 'root') {
      ctx.err('Password: \nsu: Authentication failure\n');
      ctx.note('opsipelago: passwords are not simulated; use `sudo -iu USER` (or `sudo su - USER`) instead\n');
      return 1;
    }
    if (user.locked || /nologin|false$/.test(user.shell)) {
      ctx.out('This account is currently not available.\n');
      return 1;
    }
    const other = asUser(ctx.state, name);
    if (login) other.cwd = user.home;
    if (command !== undefined) {
      const r = ctx.shell.spawn(other).run(command, ctx.stdin);
      for (const chunk of r.output) (chunk.stream === 'stdout' ? ctx.out : chunk.note ? ctx.note : ctx.err)(chunk.text);
      return r.exitCode;
    }
    ctx.shell.attach(other, () => {});
    return 0;
  },
};

export const userCommands: CommandDef[] = [useradd, usermod, userdel, groupadd, groupdel, gpasswd, groups, getent, passwd, su];
