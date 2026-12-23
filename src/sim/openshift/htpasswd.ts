/** Password hashes in htpasswd files and the `htpasswd` command (httpd-tools / apache2-utils). */
import { suffix } from '../kube/cluster';
import type { CommandDef } from '../shell/types';

/** A hash in the shape of bcrypt or Apache MD5, stable for one password and salt (not a real one: nothing here needs protecting). */
export function hashPassword(password: string, salt: string, cost = '05', md5 = false): string {
  if (md5) {
    const s = suffix(`salt-${salt}`, 8);
    return `$apr1$${s}$${digest(password, s, 22)}`;
  }
  const s = suffix(`salt-${salt}`, 22);
  return `$2y$${cost}$${s}${digest(password, s, 31)}`;
}

const digest = (password: string, s: string, length: number) => suffix(`${s}/${password}`, length);

export function checkPassword(password: string, hash: string | undefined): boolean {
  const b = /^\$2y\$\d\d\$(.{22})(.{31})$/.exec(hash ?? '');
  if (b) return digest(password, b[1], 31) === b[2];
  const m = /^\$apr1\$(.{8})\$(.{22})$/.exec(hash ?? '');
  return !!m && digest(password, m[1], 22) === m[2];
}

/** `user:hash` lines; a line in another format makes no user. */
export function parseHtpasswd(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const l of text.split('\n')) {
    const at = l.indexOf(':');
    if (at > 0) out[l.slice(0, at).trim()] = l.slice(at + 1).trim();
  }
  return out;
}

const USAGE = `Usage:
\thtpasswd [-cimBdpsDv] [-C cost] passwordfile username
\thtpasswd -b[cmBdpsDv] [-C cost] passwordfile username password

\thtpasswd -n[imBdps] [-C cost] username
\thtpasswd -nb[mBdps] [-C cost] username password
 -c  Create a new file.
 -n  Don't update file; display results on stdout.
 -b  Use the password from the command line rather than prompting for it.
 -i  Read password from stdin without verification (for script usage).
 -m  Force MD5 encryption of the password (default).
 -B  Force bcrypt encryption of the password (very secure).
 -C  Set the computing time used for the bcrypt algorithm
     (higher is more secure but slower, default: 5, valid: 4 to 17).
 -D  Delete the specified user.
 -v  Verify password for the specified user.
On other systems than Windows and NetWare the '-p' flag will probably not work.
The SHA algorithm does not use a salt and is less secure than the MD5 algorithm.
`;

export const htpasswd: CommandDef = {
  name: 'htpasswd',
  summary: 'manage user files for basic authentication',
  run(ctx) {
    const flags = new Set<string>();
    const args: string[] = [];
    let cost = '05';
    for (let i = 0; i < ctx.args.length; i++) {
      const a = ctx.args[i];
      if (!/^-[a-zA-Z]+$/.test(a)) {
        args.push(a);
        continue;
      }
      for (const c of a.slice(1)) {
        if (!'cnbimBdpsDvC'.includes(c)) {
          ctx.err(USAGE);
          return 2;
        }
        flags.add(c);
      }
      if (a.includes('C')) cost = String(ctx.args[++i] ?? '5').padStart(2, '0');
    }
    if (flags.has('d') || flags.has('p') || flags.has('s')) {
      ctx.err('opsipelago: htpasswd is simulated with bcrypt (-B) and MD5 (-m) hashes only\n');
      return 1;
    }
    const show = flags.has('n');
    const file = show ? undefined : args.shift();
    const [user, pw] = args;
    const wantsPw = flags.has('b');
    if (!user || (!show && !file) || args.length !== (wantsPw ? 2 : 1) || (show && flags.has('c'))) {
      ctx.err(USAGE);
      return 2;
    }
    if (user.includes(':')) {
      ctx.err("htpasswd: username contains illegal character ':'\n");
      return 5;
    }
    const password = wantsPw ? pw : flags.has('i') ? ctx.stdin.split('\n')[0] : undefined;
    if (password === undefined && !flags.has('D')) {
      ctx.err('opsipelago: this shell cannot ask for the password: give it with -b (htpasswd -b FILE USER PASSWORD) or on stdin with -i\n');
      return 3;
    }
    // Without -B the tool writes MD5 (`$apr1$`); OpenShift accepts both.
    const line = () => `${user}:${hashPassword(password!, `${user}-${ctx.state.clock}`, cost, !flags.has('B'))}`;
    if (show) {
      ctx.out(line() + '\n\n');
      return 0;
    }
    const path = ctx.resolve(file!);
    let text = '';
    const exists = ctx.vfs.exists(path);
    if (!exists && !flags.has('c')) {
      ctx.err(`htpasswd: cannot modify file ${file}; use '-c' to create it\n`);
      return 1;
    }
    if (exists && !flags.has('c')) text = ctx.vfs.readFile(path);
    const users = parseHtpasswd(text);
    if (flags.has('v')) {
      if (!(user in users)) {
        ctx.err(`User ${user} not found\n`);
        return 6;
      }
      const ok = checkPassword(password!, users[user]);
      ctx.note(ok ? `Password for user ${user} correct.\n` : 'password verification failed\n');
      return ok ? 0 : 3;
    }
    const lines = text.split('\n').filter((l) => l !== '');
    const at = lines.findIndex((l) => l.startsWith(`${user}:`));
    if (flags.has('D')) {
      if (at < 0) {
        ctx.note(`User ${user} not found\n`);
        return 0;
      }
      lines.splice(at, 1);
    } else if (at >= 0) lines[at] = line();
    else lines.push(line());
    try {
      ctx.vfs.writeFile(path, lines.map((l) => l + '\n').join(''));
    } catch {
      ctx.err(`htpasswd: cannot create file ${file}\n`);
      return 1;
    }
    ctx.note(`${flags.has('D') ? 'Deleting' : at >= 0 ? 'Updating' : 'Adding'} password for user ${user}\n`);
    return 0;
  },
};
