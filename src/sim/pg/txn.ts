/** Transaction end: listeners (locks.ts releases the backend's locks). Kept apart to avoid an import cycle. */
import type { Session } from './engine';
import type { Backend, PgCluster } from './types';

export const txnEndHooks: ((s: Session, rollback: boolean) => void)[] = [];

/** The transaction commits, or rolls back (ROLLBACK, a failed statement outside BEGIN): undo its writes. */
export function endTransaction(s: Session, rollback = false): void {
  for (const h of txnEndHooks) h(s, rollback);
}

/** Runs a seeded backend's statement once its lock is granted (set by engine.ts). */
export const backendHooks: { run?: (c: PgCluster, b: Backend, now: number) => void } = {};

/** Where a new cluster's WAL starts (pg_current_wal_lsn() on a fresh server). */
/** After each write on a server (replication ships it to the server's standbys). */
export const walHooks: ((s: Session) => void)[] = [];

export const LSN0 = 0x3000148;

/** An LSN as PostgreSQL prints it: 0/3000148. */
export function fmtLsn(n: number): string {
  return `${Math.floor(n / 2 ** 32).toString(16).toUpperCase()}/${(n % 2 ** 32).toString(16).toUpperCase()}`;
}

export function parseLsn(v: string): number | null {
  const m = /^([0-9A-Fa-f]+)\/([0-9A-Fa-f]+)$/.exec(v.trim());
  return m ? parseInt(m[1], 16) * 2 ** 32 + parseInt(m[2], 16) : null;
}
