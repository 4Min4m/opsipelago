/** PostgreSQL on a machine: plain JSON in that machine's SimState. */

export type Value = string | number | boolean | null;

export interface Column {
  name: string;
  /** Type as written (integer, text, numeric(10,2), ...). */
  type: string;
  notNull: boolean;
  primaryKey: boolean;
  /** Sequence feeding the default (serial columns). */
  sequence?: string;
  defaultValue?: Value;
}

/** A btree index (the primary key's index is implied by the columns' primaryKey). */
export interface Index {
  name: string;
  columns: string[];
  unique: boolean;
  /** false after a failed CREATE INDEX CONCURRENTLY: the index exists but the planner never uses it. */
  valid: boolean;
  /** Made by a UNIQUE column constraint (\\d says UNIQUE CONSTRAINT). */
  constraint?: boolean;
  /** hnsw: pgvector's approximate index (absent: btree), its operator class and WITH options. */
  method?: 'hnsw';
  opclass?: string;
  options?: Record<string, string>;
  /** Index scans since creation (pg_stat_user_indexes.idx_scan). */
  scans?: number;
}

export interface Table {
  name: string;
  owner: string;
  columns: Column[];
  rows: Value[][];
  indexes?: Index[];
  /** Sequential and index scans (pg_stat_user_tables). */
  seqScans?: number;
  /** role → privileges (SELECT, INSERT, UPDATE, DELETE, TRUNCATE). */
  grants: Record<string, string[]>;
}

export interface Database {
  name: string;
  owner: string;
  tables: Record<string, Table>;
  sequences: Record<string, number>;
  /** Roles with CONNECT; "PUBLIC" means everyone (the default). */
  connect: string[];
  /** Roles granted CREATE on schema public (besides the database owner). */
  schemaCreate: string[];
  /** CREATE EXTENSION: name → version (plpgsql is always there and not listed). */
  extensions?: Record<string, string>;
}

export interface Role {
  name: string;
  login: boolean;
  superuser: boolean;
  createdb: boolean;
  createrole: boolean;
  /** May start streaming replication (pg_basebackup, a standby's walreceiver). */
  replication?: boolean;
  /** Plain text in the simulator (real PostgreSQL stores a SCRAM verifier). */
  password?: string;
  /** Roles this one is a member of (GRANT role TO role); it has their privileges. */
  memberOf?: string[];
}

export interface HbaRule {
  line: number;
  type: 'local' | 'host' | 'hostssl' | 'hostnossl';
  databases: string[];
  users: string[];
  address?: string;
  method: string;
}

/** A server process serving one client connection (pg_stat_activity). */
export interface Backend {
  pid: number;
  user: string;
  db: string;
  app: string;
  client: string | null;
  clientHostname?: string;
  backendStart: number;
  xactStart: number | null;
  queryStart: number;
  stateChange: number;
  state: 'active' | 'idle' | 'idle in transaction' | 'idle in transaction (aborted)';
  query: string;
  locks: { db: string; table: string; mode: import('./locks').LockMode; granted: boolean }[];
  waitEventType?: string;
  waitEvent?: string;
  backendType?: string;
  /** Seeded: the clock (ms) when this backend's transaction commits on its own. */
  until?: number;
  /** Seeded waiter: SQL run once its lock is granted, and the state it is left in. */
  then?: string;
  after?: 'idle' | 'idle in transaction';
  /** The tables this transaction wrote, as they were before ("db/table" → copy, null = created in it): a rollback restores them. */
  undo?: Record<string, import('./types').Table | null>;
}

export interface PgCluster {
  version: string;
  roles: Record<string, Role>;
  databases: Record<string, Database>;
  /** What the running server loaded from its config files. */
  loaded: { listen: string[]; port: number; hba: HbaRule[]; conf?: Record<string, string> };
  /** Client connections and their locks. */
  backends?: Backend[];
  nextPid?: number;
  /** When the server last started (ms). */
  startedAt?: number;
  /** The data directory's files exist (PG_VERSION, postgresql.auto.conf, ...); older saved clusters have none. */
  dataDir?: boolean;
  /** Bytes of WAL written: pg_current_wal_lsn() (starts at 0/3000148). */
  wal?: number;
  timeline?: number;
  /** When the last write committed (pg_last_xact_replay_timestamp() on a standby). */
  lastCommit?: number;
  /** Physical replication slots on this server. */
  slots?: Record<string, { restartLsn: number; createdAt: number }>;
  /** Set while the server runs as a standby (standby.signal at start). */
  standby?: StandbyState;
}

/** A standby's view of its primary (primary_conninfo, primary_slot_name) and how far it has got. */
export interface StandbyState {
  conninfo: string;
  slot?: string;
  host?: string;
  port: number;
  user?: string;
  password?: string;
  applicationName?: string;
  /** WAL received and replayed (equal unless replay is paused). */
  receivedLsn: number;
  replayedLsn: number;
  /** Primary's commit time of the last replayed write. */
  replayedAt?: number;
  /** Streaming now; else why not (the last connection error). */
  streaming: boolean;
  error?: string;
  /** The primary's hostname while streaming. */
  primary?: string;
  paused?: boolean;
  /** Replay paused at this clock time. */
  pausedAt?: number;
  startedAt: number;
}
