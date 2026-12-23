/**
 * The account database: `state.users` / `state.groups` are the truth (permissions use them);
 * `/etc/passwd` and `/etc/group` are rewritten from them after every change, so `cat`, `grep` and
 * `getent` agree with what `id` says.
 */
import type { GroupEntry, SimState, UserEntry } from '../state';
import { Vfs } from '../vfs/vfs';

const rootVfs = (state: SimState) => new Vfs(state.fs, { name: 'root', groups: ['root'] }, () => state.clock);

const DEFAULT_GECOS: Record<string, string> = { root: 'root', student: 'Student', 'www-data': 'www-data' };

export const passwdLine = (u: UserEntry): string => `${u.name}:x:${u.uid}:${u.gid}:${u.gecos ?? DEFAULT_GECOS[u.name] ?? ''}:${u.home}:${u.shell}`;
export const groupLine = (g: GroupEntry): string => `${g.name}:x:${g.gid}:${g.members.join(',')}`;

/** Write `/etc/passwd` and `/etc/group` from the state. */
export function syncAccountFiles(state: SimState): void {
  const vfs = rootVfs(state);
  vfs.writeFile('/etc/passwd', state.users.map(passwdLine).join('\n') + '\n');
  vfs.writeFile('/etc/group', state.groups.map(groupLine).join('\n') + '\n');
}

/** The next free id at or above `from` (1000 for people, 100 for system accounts). */
export function nextId(taken: number[], from: number): number {
  let id = from;
  while (taken.includes(id)) id++;
  return id;
}

export interface NewUser {
  name: string;
  uid?: number;
  /** Primary group name; a group named after the user is created when absent. */
  group?: string;
  groups?: string[];
  home?: string;
  shell?: string;
  comment?: string;
  system?: boolean;
  createHome?: boolean;
}

/** Create an account (and its own group and home directory when asked). Callers validate first. */
export function addUser(state: SimState, u: NewUser): UserEntry {
  let primary = u.group ? state.groups.find((g) => g.name === u.group || String(g.gid) === u.group) : state.groups.find((g) => g.name === u.name);
  const uid = u.uid ?? nextId(state.users.map((x) => x.uid), u.system ? 100 : 1000);
  if (!primary) {
    // System accounts of packages may name a group of their own (nobody:nogroup).
    primary = { name: u.system && u.group && !/^\d+$/.test(u.group) ? u.group : u.name, gid: nextId(state.groups.map((g) => g.gid), state.groups.some((g) => g.gid === uid) ? (u.system ? 100 : 1000) : uid), members: [] };
    state.groups.push(primary);
  }
  const entry: UserEntry = { name: u.name, uid, gid: primary.gid, home: u.home ?? `/home/${u.name}`, shell: u.shell ?? '/bin/sh', ...(u.comment ? { gecos: u.comment } : {}) };
  state.users.push(entry);
  for (const g of u.groups ?? []) {
    const group = state.groups.find((x) => x.name === g);
    if (group && !group.members.includes(u.name)) group.members.push(u.name);
  }
  if (u.createHome) {
    const vfs = rootVfs(state);
    if (!vfs.exists(entry.home)) {
      vfs.mkdir(entry.home, { parents: true });
      vfs.chown(entry.home, entry.name, primary.name);
      vfs.chmod(entry.home, 0o750);
    }
  }
  syncAccountFiles(state);
  return entry;
}

export function removeUser(state: SimState, name: string, removeHome: boolean): void {
  const user = state.users.find((u) => u.name === name);
  if (!user) return;
  state.users = state.users.filter((u) => u.name !== name);
  for (const g of state.groups) g.members = g.members.filter((m) => m !== name);
  // The user's own group goes with them when nobody else uses it.
  state.groups = state.groups.filter((g) => !(g.name === name && g.gid === user.gid && !g.members.length && !state.users.some((u) => u.gid === g.gid)));
  if (removeHome) {
    const vfs = rootVfs(state);
    if (vfs.exists(user.home)) vfs.remove(user.home, { recursive: true });
  }
  syncAccountFiles(state);
}

export function setMembership(state: SimState, user: string, groups: string[], append: boolean): void {
  for (const g of state.groups) {
    const wanted = groups.includes(g.name);
    if (wanted && !g.members.includes(user)) g.members.push(user);
    else if (!wanted && !append) g.members = g.members.filter((m) => m !== user);
  }
  syncAccountFiles(state);
}
