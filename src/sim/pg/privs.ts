/** Who may do what: owners, table privileges and role membership. */
import type { Session } from './engine';
import type { Database, Role, Table } from './types';

/** The role's own name and every role it is a member of, directly or through another one. */
export function rolesOf(c: Session['cluster'], role: Role): string[] {
  const out = [role.name];
  for (let i = 0; i < out.length; i++) for (const m of c.roles[out[i]]?.memberOf ?? []) if (!out.includes(m)) out.push(m);
  return out;
}

/** Superusers, the owner and the members of the owning role may do what only an owner may. */
export const ownedBy = (s: Session, owner: string): boolean => s.role.superuser || rolesOf(s.cluster, s.role).includes(owner);

export function hasTablePriv(s: Session, t: Table, priv: string): boolean {
  return ownedBy(s, t.owner) || [...rolesOf(s.cluster, s.role), 'PUBLIC'].some((r) => t.grants[r]?.includes(priv));
}

export function canConnect(c: Session['cluster'], role: Role, db: Database): boolean {
  return role.superuser || [...rolesOf(c, role), 'PUBLIC'].some((r) => r === db.owner || db.connect.includes(r));
}

/** The letters `\dp` prints for table privileges, in PostgreSQL's order (a = INSERT, r = SELECT, ...). */
const LETTERS: [string, string][] = [['INSERT', 'a'], ['SELECT', 'r'], ['UPDATE', 'w'], ['DELETE', 'd'], ['TRUNCATE', 'D']];

/** A table's "Access privileges" as `\dp` shows them: empty until somebody was granted something. */
export function aclText(t: Table): string {
  const rows = Object.entries(t.grants).filter(([, p]) => p.length);
  if (!Object.keys(t.grants).length) return '';
  const letters = (p: string[]) => LETTERS.filter(([k]) => p.includes(k)).map(([, l]) => l).join('');
  return [`${t.owner}=arwdDxt/${t.owner}`, ...rows.filter(([r]) => r !== t.owner).map(([r, p]) => `${r === 'PUBLIC' ? '' : r}=${letters(p)}/${t.owner}`)].join('\n');
}
