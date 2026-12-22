/** pgAdmin 4 in server mode (`pgadmin4-web` behind Apache): its configuration database, kept as plain data on the machine. */

export const PGADMIN_VERSION = '8.14';

export interface PgAdminUser {
  email: string;
  password: string;
  role: 'Administrator' | 'User';
}

/** A registered server (Object Explorer → Servers). */
export interface PgAdminServer {
  id: number;
  name: string;
  group: string;
  host: string;
  port: number;
  /** Maintenance database: the one the Object Explorer connects to. */
  db: string;
  username: string;
  /** Kept only when "Save password?" was ticked. */
  password?: string;
  owner: string;
}

/** An open database connection: the Object Explorer's ("pgAdmin 4 - DB:...") or a Query Tool's ("pgAdmin 4 - CONN:..."). */
export interface PgAdminConn {
  id: number;
  kind: 'browser' | 'query';
  serverId: number;
  owner: string;
  /** The server machine (its hostname) and the backend's pid there. */
  machine: string;
  pid: number;
  db: string;
  user: string;
  /** Query Tool state between requests. */
  autoCommit?: boolean;
  autoRollback?: boolean;
  inTxn?: 'explicit' | 'implicit';
  aborted?: boolean;
  settings?: Record<string, string>;
  editor?: string;
  last?: QueryOutcome;
  history?: { sql: string; at: number; ok: boolean; ms: number }[];
}

export interface PlanNode {
  label: string;
  detail: string[];
  children: PlanNode[];
}

/** What the Query Tool shows after Execute or Explain. */
export interface QueryOutcome {
  sql: string;
  at: number;
  ms: number;
  ok: boolean;
  columns?: string[];
  rows?: (string | null)[][];
  messages: string;
  plan?: PlanNode;
  /** The connection broke (terminated from another session). */
  lost?: boolean;
}

export interface PgAdminPrefs {
  autoCommit: boolean;
  autoRollback: boolean;
}

export interface PgAdminState {
  version: string;
  users: PgAdminUser[];
  servers: PgAdminServer[];
  conns: PgAdminConn[];
  /** Session cookie → user email. */
  sessions: Record<string, string>;
  prefs: Record<string, PgAdminPrefs>;
  nextId: number;
}

export const DEFAULT_PREFS: PgAdminPrefs = { autoCommit: true, autoRollback: true };
