/**
 * Physical streaming replication between machines. A standby is a server whose data directory holds
 * standby.signal: at start it reads primary_conninfo / primary_slot_name (postgresql.auto.conf, written by
 * `pg_basebackup -R`), connects to its primary over the simulated network as a replication connection
 * (pg_hba.conf "replication" lines, a role WITH REPLICATION) and replays everything the primary wrote: the
 * copy is refreshed whenever someone connects to the standby or looks at a replication view. It refuses
 * writes, answers pg_is_in_recovery() = true, and becomes a primary on `pg_ctl promote`, `pg_ctlcluster 16
 * main promote` or `SELECT pg_promote()` (a new timeline). A replication slot on the primary remembers how
 * far its standby got, so WAL piles up (pg_replication_slots) while the standby is down.
 */
import type { CommandContext, CommandDef } from '../shell/types';
import { worldOf } from '../machines';
import type { SimState } from '../state';
import { Vfs } from '../vfs/vfs';
import type { Session } from './engine';
import { fmtInterval, sqlFunctions, sqlFunctionTypes, stamp } from './expr';
import { connOpts } from './psql';
import { systemRelations } from './select';
import { AUTO_CONF, AUTO_HEADER, beforeConnect, clusterOf, connect, DATA, pgReloadHooks, pgStartHooks, running } from './server';
import { SqlError } from './sql';
import { fmtLsn, LSN0, parseLsn, walHooks } from './txn';
import type { PgCluster, StandbyState, Value } from './types';

const SIGNAL = `${DATA}/standby.signal`;
const rootVfs = (s: SimState) => new Vfs(s.fs, { name: 'root', groups: ['root'] }, () => s.clock);

/** libpq conninfo: key=value pairs, values optionally single-quoted. */
export function parseConninfo(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of text.matchAll(/(\w+)\s*=\s*('((?:[^'\\]|\\.)*)'|\S+)/g)) out[m[1]] = m[3] !== undefined ? m[3].replace(/\\(.)/g, '$1') : m[2];
  return out;
}

function journal(m: SimState, lines: string[], priority = 6): void {
  if (!m.systemd) return;
  const pid = m.processes.find((p) => /postgres/.test(p.command) && p.ports?.length)?.pid ?? 1;
  for (const message of lines) m.systemd.journal.push({ time: m.clock, ident: 'postgres', pid, unit: 'postgresql.service', message, priority });
}

const clone = <T>(x: T): T => structuredClone(x);

// ---------------------------------------------------------------- streaming

const syncing = new Set<SimState>();

/** The standby catches up with its primary (or records why it cannot). */
export function syncStandby(m: SimState, starting = false): void {
  const c = m.pg;
  const sb = c?.standby;
  if (!c || !sb || syncing.has(m)) return;
  if (!starting && !running(m)) {
    sb.streaming = false;
    return;
  }
  syncing.add(m);
  const was = { error: sb.error, streaming: sb.streaming };
  try {
    if (!sb.host) {
      sb.streaming = false;
      sb.error = 'primary_conninfo is not set';
      return;
    }
    const r = connect(m, { host: sb.host, port: sb.port, user: sb.user ?? 'postgres', db: 'replication', password: sb.password, osUser: 'postgres', replication: true });
    if (!r.ok) {
      sb.streaming = false;
      sb.error = `could not connect to the primary server: ${r.error}`;
      return;
    }
    const p = r.cluster;
    const senders = Number(p.loaded.conf?.max_wal_senders ?? 10);
    if (senders < 1) {
      sb.streaming = false;
      sb.error = `could not connect to the primary server: connection to server failed: FATAL:  number of requested standby connections exceeds max_wal_senders (currently ${senders})`;
      return;
    }
    if (sb.slot && !p.slots?.[sb.slot]) {
      sb.streaming = false;
      sb.error = `could not start WAL streaming: ERROR:  replication slot "${sb.slot}" does not exist`;
      return;
    }
    sb.streaming = true;
    sb.error = undefined;
    sb.primary = r.machine.hostname;
    sb.receivedLsn = p.wal ?? LSN0;
    if (sb.slot) p.slots![sb.slot].restartLsn = sb.receivedLsn;
    if (!sb.paused) {
      c.roles = clone(p.roles);
      c.databases = clone(p.databases);
      c.wal = p.wal;
      c.timeline = p.timeline;
      sb.replayedLsn = sb.receivedLsn;
      sb.replayedAt = p.lastCommit;
    }
  } finally {
    syncing.delete(m);
    // The WAL receiver retries every few seconds and logs each new outcome (the start logs its own).
    if (!starting && (sb.error !== was.error || sb.streaming !== was.streaming)) {
      if (sb.streaming) journal(m, [streamLine(c)]);
      else if (sb.error) journal(m, [`FATAL:  ${sb.error}`], 3);
    }
  }
}

beforeConnect.push((m) => syncStandby(m));

/** The primary_* settings of a standby (postgresql.auto.conf overrides postgresql.conf). */
function standbyState(m: SimState, conf: Record<string, string>, at: number): StandbyState {
  const ci = parseConninfo(conf.primary_conninfo ?? '');
  return { conninfo: conf.primary_conninfo ?? '', slot: conf.primary_slot_name || undefined, host: ci.host ?? ci.hostaddr, port: Number(ci.port ?? 5432), user: ci.user, password: ci.password, applicationName: ci.application_name ?? conf.cluster_name, receivedLsn: at, replayedLsn: at, streaming: false, startedAt: m.clock };
}

const streamLine = (c: PgCluster) => `LOG:  started streaming WAL from primary at ${fmtLsn(Math.floor((c.wal ?? LSN0) / 0x1000000) * 0x1000000)} on timeline ${c.timeline ?? 1}`;

/** Since PostgreSQL 13 a reload applies a new primary_conninfo / primary_slot_name: the WAL receiver restarts. */
pgReloadHooks.push((m, c, before) => {
  const sb = c.standby;
  const conf = c.loaded.conf ?? {};
  if (!sb || ((conf.primary_conninfo ?? '') === (before.primary_conninfo ?? '') && (conf.primary_slot_name ?? '') === (before.primary_slot_name ?? ''))) return [];
  const next = standbyState(m, conf, sb.receivedLsn);
  c.standby = { ...next, replayedLsn: sb.replayedLsn, replayedAt: sb.replayedAt, paused: sb.paused, pausedAt: sb.pausedAt };
  syncStandby(m);
  return ['FATAL:  terminating walreceiver process due to administrator command', c.standby.streaming ? streamLine(c) : `FATAL:  ${c.standby.error}`];
});

/** Read standby.signal and the primary_* settings at start. */
pgStartHooks.push((m, c, conf) => {
  const v = rootVfs(m);
  if (!v.exists(SIGNAL)) {
    if (c.standby) {
      // standby.signal removed by hand: the server ends recovery and starts a new timeline.
      c.standby = undefined;
      c.timeline = (c.timeline ?? 1) + 1;
    }
    return;
  }
  const at = c.wal ?? LSN0;
  const sb = standbyState(m, conf, at);
  c.standby = sb;
  syncStandby(m, true);
  return {
    log: [
      'LOG:  entering standby mode',
      `LOG:  redo starts at ${fmtLsn(at)}`,
      `LOG:  consistent recovery state reached at ${fmtLsn(at)}`,
      'LOG:  database system is ready to accept read-only connections',
      sb.streaming ? streamLine(c) : `FATAL:  ${sb.error}`,
    ],
  };
});

/** End recovery: the standby becomes a primary on a new timeline. */
export function promote(m: SimState): void {
  const c = clusterOf(m);
  syncStandby(m);
  c.standby = undefined;
  c.timeline = (c.timeline ?? 1) + 1;
  const v = rootVfs(m);
  if (v.exists(SIGNAL)) v.remove(SIGNAL);
  const at = fmtLsn(c.wal ?? LSN0);
  journal(m, ['LOG:  received promote request', 'LOG:  terminating walreceiver process due to administrator command', `LOG:  redo done at ${at}`, `LOG:  selected new timeline ID: ${c.timeline}`, 'LOG:  archive recovery complete', 'LOG:  database system is ready to accept connections']);
}

// ---------------------------------------------------------------- views and functions

function worldMachines(m: SimState): SimState[] {
  const world = worldOf(m) ?? (m.machines ? m : undefined);
  if (!world) return [m];
  return [world, ...Object.values(world.machines ?? {})];
}

/** The standbys streaming from this server now. */
function standbysOf(m: SimState): SimState[] {
  const host = m.hostname;
  return worldMachines(m).filter((x) => {
    if (x === m || !x.pg?.standby) return false;
    syncStandby(x);
    return x.pg.standby?.streaming && x.pg.standby.primary === host;
  });
}

const machineOf = (s: Session) => s.machine;

// Streaming: a write on a primary reaches its running standbys at once (unless their replay is paused).
walHooks.push((s) => {
  if (s.machine && !s.cluster.standby) standbysOf(s.machine);
});
const ts = (ms: number | undefined) => (ms === undefined ? null : stamp(ms));

function current(s: Session): number {
  return s.cluster.wal ?? LSN0;
}

systemRelations.pg_stat_replication = (s) => {
  const m = machineOf(s);
  const rows: Value[][] = (m ? standbysOf(m) : []).map((x, i) => {
    const sb = x.pg!.standby!;
    const behind = sb.replayedLsn < current(s);
    const lag = behind && sb.pausedAt !== undefined ? fmtInterval((s.now - sb.pausedAt) / 1000) : null;
    return [5120 + i * 3, 16390, sb.user ?? 'postgres', sb.applicationName ?? 'walreceiver', x.machine?.ip ?? null, null, 41730 + i, ts(sb.startedAt), null, 'streaming', fmtLsn(current(s)), fmtLsn(sb.receivedLsn), fmtLsn(sb.receivedLsn), fmtLsn(sb.replayedLsn), null, null, lag, 0, 'async', ts(Math.max(s.now, x.clock))];
  });
  return {
    columns: [['pid', 'integer'], ['usesysid', 'oid'], ['usename', 'name'], ['application_name', 'text'], ['client_addr', 'inet'], ['client_hostname', 'text'], ['client_port', 'integer'], ['backend_start', 'timestamp with time zone'], ['backend_xmin', 'xid'], ['state', 'text'], ['sent_lsn', 'pg_lsn'], ['write_lsn', 'pg_lsn'], ['flush_lsn', 'pg_lsn'], ['replay_lsn', 'pg_lsn'], ['write_lag', 'interval'], ['flush_lag', 'interval'], ['replay_lag', 'interval'], ['sync_priority', 'integer'], ['sync_state', 'text'], ['reply_time', 'timestamp with time zone']],
    rows,
  };
};

systemRelations.pg_replication_slots = (s) => {
  const m = machineOf(s);
  const active = new Map<string, number>();
  if (m) standbysOf(m).forEach((x, i) => x.pg!.standby!.slot && active.set(x.pg!.standby!.slot, 5120 + i * 3));
  const rows: Value[][] = Object.entries(s.cluster.slots ?? {}).map(([name, slot]) => [name, null, 'physical', null, null, false, active.has(name), active.get(name) ?? null, null, null, fmtLsn(slot.restartLsn), null, 'reserved', null, false, null]);
  return {
    columns: [['slot_name', 'name'], ['plugin', 'name'], ['slot_type', 'text'], ['datoid', 'oid'], ['database', 'name'], ['temporary', 'boolean'], ['active', 'boolean'], ['active_pid', 'integer'], ['xmin', 'xid'], ['catalog_xmin', 'xid'], ['restart_lsn', 'pg_lsn'], ['confirmed_flush_lsn', 'pg_lsn'], ['wal_status', 'text'], ['safe_wal_size', 'bigint'], ['two_phase', 'boolean'], ['conflicting', 'boolean']],
    rows,
  };
};

systemRelations.pg_stat_wal_receiver = (s) => {
  const m = machineOf(s);
  if (m) syncStandby(m);
  const sb = s.cluster.standby;
  const rows: Value[][] = sb?.streaming ? [[3170, 'streaming', fmtLsn(Math.floor(sb.receivedLsn / 0x1000000) * 0x1000000), s.cluster.timeline ?? 1, fmtLsn(sb.receivedLsn), fmtLsn(sb.receivedLsn), s.cluster.timeline ?? 1, ts(s.now), ts(s.now), fmtLsn(sb.receivedLsn), ts(s.now), sb.slot ?? null, sb.host ?? null, sb.port, sb.conninfo.replace(/password=\S+/, 'password=********')]] : [];
  return {
    columns: [['pid', 'integer'], ['status', 'text'], ['receive_start_lsn', 'pg_lsn'], ['receive_start_tli', 'integer'], ['written_lsn', 'pg_lsn'], ['flushed_lsn', 'pg_lsn'], ['received_tli', 'integer'], ['last_msg_send_time', 'timestamp with time zone'], ['last_msg_receipt_time', 'timestamp with time zone'], ['latest_end_lsn', 'pg_lsn'], ['latest_end_time', 'timestamp with time zone'], ['slot_name', 'text'], ['sender_host', 'text'], ['sender_port', 'integer'], ['conninfo', 'text']],
    rows,
  };
};

function needSuper(s: Session, fn: string): void {
  if (!s.role.superuser) throw new SqlError(`permission denied for function ${fn}`);
}

function inRecovery(s: Session): StandbyState | undefined {
  if (s.machine) syncStandby(s.machine);
  return s.cluster.standby;
}

function recoveryOnly(s: Session): StandbyState {
  const sb = inRecovery(s);
  if (!sb) throw new SqlError('recovery is not in progress', undefined, 'Recovery control functions can only be executed during recovery.');
  return sb;
}

sqlFunctions.pg_is_in_recovery = (s) => !!inRecovery(s);
sqlFunctions.pg_current_wal_lsn = (s) => {
  if (inRecovery(s)) throw new SqlError('recovery is in progress', undefined, 'WAL control functions cannot be executed during recovery.');
  return fmtLsn(current(s));
};
sqlFunctions.pg_current_wal_insert_lsn = sqlFunctions.pg_current_wal_lsn;
sqlFunctions.pg_last_wal_receive_lsn = (s) => {
  const sb = inRecovery(s);
  return sb ? fmtLsn(sb.receivedLsn) : null;
};
sqlFunctions.pg_last_wal_replay_lsn = (s) => {
  const sb = inRecovery(s);
  return sb ? fmtLsn(sb.replayedLsn) : null;
};
sqlFunctions.pg_last_xact_replay_timestamp = (s) => {
  const sb = inRecovery(s);
  return sb?.replayedAt !== undefined ? stamp(sb.replayedAt) : null;
};
sqlFunctions.pg_wal_lsn_diff = (_s, a) => {
  if (a[0] === null || a[1] === null) return null;
  const x = parseLsn(String(a[0])), y = parseLsn(String(a[1]));
  if (x === null || y === null) throw new SqlError(`invalid input syntax for type pg_lsn: "${x === null ? a[0] : a[1]}"`);
  return x - y;
};
sqlFunctions.pg_wal_replay_pause = (s) => {
  needSuper(s, 'pg_wal_replay_pause');
  const sb = recoveryOnly(s);
  if (!sb.paused) {
    sb.paused = true;
    sb.pausedAt = s.now;
  }
  return '';
};
sqlFunctions.pg_wal_replay_resume = (s) => {
  needSuper(s, 'pg_wal_replay_resume');
  const sb = recoveryOnly(s);
  sb.paused = false;
  sb.pausedAt = undefined;
  if (s.machine) syncStandby(s.machine);
  return '';
};
sqlFunctions.pg_get_wal_replay_pause_state = (s) => (recoveryOnly(s).paused ? 'paused' : 'not paused');
sqlFunctions.pg_promote = (s) => {
  needSuper(s, 'pg_promote');
  recoveryOnly(s);
  if (!s.machine) throw new SqlError('opsipelago: pg_promote() needs a server machine');
  promote(s.machine);
  return true;
};
sqlFunctions.pg_create_physical_replication_slot = (s, a) => {
  if (!s.role.superuser && !s.role.replication) throw new SqlError('permission denied to use replication slots', 'Only roles with the REPLICATION attribute may use replication slots.');
  const name = String(a[0]);
  if (!/^[a-z0-9_]+$/.test(name)) throw new SqlError(`replication slot name "${name}" contains invalid character`, undefined, 'Replication slot names may only contain lower case letters, numbers, and the underscore character.');
  const slots = (s.cluster.slots ??= {});
  if (slots[name]) throw new SqlError(`replication slot "${name}" already exists`);
  if (inRecovery(s)) throw new SqlError('recovery is in progress');
  slots[name] = { restartLsn: a[1] === true ? current(s) : 0, createdAt: s.now };
  return `(${name},${a[1] === true ? fmtLsn(current(s)) : ''})`;
};
sqlFunctions.pg_drop_replication_slot = (s, a) => {
  const name = String(a[0]);
  if (!s.cluster.slots?.[name]) throw new SqlError(`replication slot "${name}" does not exist`);
  const user = s.machine && standbysOf(s.machine).find((x) => x.pg!.standby!.slot === name);
  if (user) throw new SqlError(`replication slot "${name}" is active for PID 5120`);
  delete s.cluster.slots[name];
  return '';
};
sqlFunctions.pg_switch_wal = (s) => {
  needSuper(s, 'pg_switch_wal');
  const at = current(s);
  s.cluster.wal = (Math.floor(at / 0x1000000) + 1) * 0x1000000;
  return fmtLsn(at);
};
for (const f of ['pg_is_in_recovery', 'pg_promote']) sqlFunctionTypes[f] = 'bool';
sqlFunctionTypes.pg_wal_lsn_diff = 'numeric';

// ---------------------------------------------------------------- pg_basebackup

const BB = 'pg_basebackup';

function usageError(ctx: CommandContext, msg: string): number {
  ctx.err(`${BB}: error: ${msg}\n${BB}: hint: Try "${BB} --help" for more information.\n`);
  return 1;
}

export const pgBasebackup: CommandDef = {
  name: BB,
  summary: 'take a base backup of a running PostgreSQL server (streaming replication)',
  run(ctx) {
    const flags: Record<string, string> = {};
    const bools = new Set<string>();
    const long: Record<string, string> = { host: 'h', port: 'p', username: 'U', pgdata: 'D', 'write-recovery-conf': 'R', 'wal-method': 'X', 'create-slot': 'C', slot: 'S', progress: 'P', verbose: 'v', checkpoint: 'c', format: 'F', label: 'l', 'no-password': 'w', password: 'W' };
    const withValue = new Set(['h', 'p', 'U', 'D', 'X', 'S', 'c', 'F', 'l']);
    const args = [...ctx.args];
    for (let i = 0; i < args.length; i++) {
      let a = args[i];
      if (a === '--version' || a === '-V') {
        ctx.out(`${BB} (PostgreSQL) 16.4 (Ubuntu 16.4-0ubuntu0.24.04.2)\n`);
        return 0;
      }
      const lm = /^--([\w-]+)(?:=(.*))?$/.exec(a);
      if (lm) {
        if (!long[lm[1]]) return usageError(ctx, `unrecognized option '${a}'`);
        a = '-' + long[lm[1]];
        if (lm[2] !== undefined) args.splice(i + 1, 0, lm[2]);
      }
      if (!/^-\w/.test(a)) return usageError(ctx, `too many command-line arguments (first is "${a}")`);
      for (let j = 1; j < a.length; j++) {
        const f = a[j];
        if (!Object.values(long).includes(f)) return usageError(ctx, `invalid option -- '${f}'`);
        if (withValue.has(f)) {
          const rest = a.slice(j + 1);
          flags[f] = rest || args[++i];
          if (flags[f] === undefined) return usageError(ctx, `option requires an argument -- '${f}'`);
          break;
        }
        bools.add(f);
      }
    }
    if (!flags.D) return usageError(ctx, 'no target directory specified');
    if (bools.has('C') && !flags.S) return usageError(ctx, '--create-slot needs a slot to be specified using --slot');
    if (flags.F && !/^p(lain)?$/.test(flags.F)) {
      ctx.err(`opsipelago: ${BB} -F ${flags.F} (tar format) is not simulated; use the default plain format\n`);
      return 1;
    }
    if (flags.X && !['stream', 'fetch', 'none', 's', 'f', 'n'].includes(flags.X)) return usageError(ctx, `invalid wal-method option "${flags.X}", must be "fetch", "stream", or "none"`);
    if (bools.has('W')) {
      ctx.err('opsipelago: password prompts are not simulated; set PGPASSWORD or use ~/.pgpass\n');
      return 1;
    }
    const dir = ctx.resolve(flags.D);
    const v = ctx.vfs;
    const created = !v.exists(dir);
    if (!created) {
      if (!v.isDir(dir)) {
        ctx.err(`${BB}: error: could not create directory "${flags.D}": File exists\n`);
        return 1;
      }
      let entries: string[];
      try {
        entries = v.readdir(dir);
      } catch {
        ctx.err(`${BB}: error: could not access directory "${flags.D}": Permission denied\n`);
        return 1;
      }
      if (entries.length) {
        ctx.err(`${BB}: error: directory "${flags.D}" exists but is not empty\n`);
        return 1;
      }
    }
    const o = connOpts(ctx, { ...(flags.h ? { h: flags.h } : {}), ...(flags.p ? { p: flags.p } : {}), ...(flags.U ? { U: flags.U } : {}), d: 'replication' }, []);
    const r = connect(ctx.state, { host: o.host, port: o.port, user: o.user, db: 'replication', password: o.password, osUser: ctx.state.user, replication: true });
    if (!r.ok) {
      ctx.err(`${BB}: error: ${r.error}\n`);
      return 1;
    }
    const p = r.cluster;
    const senders = Number(p.loaded.conf?.max_wal_senders ?? 10);
    if (senders < 1) {
      ctx.err(`${BB}: error: connection to server failed: FATAL:  number of requested standby connections exceeds max_wal_senders (currently ${senders})\n`);
      return 1;
    }
    if (p.standby) {
      ctx.err(`opsipelago: a base backup from a standby is not simulated; take it from the primary\n`);
      return 1;
    }
    const slot = flags.S;
    if (slot && bools.has('C')) {
      if (p.slots?.[slot]) {
        ctx.err(`${BB}: error: could not send replication command "CREATE_REPLICATION_SLOT "${slot}" PHYSICAL ( RESERVE_WAL)": ERROR:  replication slot "${slot}" already exists\n`);
        return 1;
      }
    } else if (slot && !p.slots?.[slot]) {
      ctx.err(`${BB}: error: could not send replication command "START_REPLICATION": ERROR:  replication slot "${slot}" does not exist\n${BB}: error: child process exited with exit code 1\n`);
      return 1;
    }
    // Write the files as the user running pg_basebackup (run it as postgres, or the server will not start).
    try {
      if (created) v.mkdir(dir, { parents: true });
      v.chmod(dir, 0o700);
    } catch {
      ctx.err(`${BB}: error: could not create directory "${flags.D}": Permission denied\n`);
      return 1;
    }
    const start = p.wal ?? LSN0;
    const verbose = bools.has('v');
    const lines: string[] = [];
    if (verbose) lines.push('initiating base backup, waiting for checkpoint to complete', 'checkpoint completed', `write-ahead log start point: ${fmtLsn(start)} on timeline ${p.timeline ?? 1}`);
    if (verbose && (!flags.X || /^s/.test(flags.X))) lines.push('starting background WAL receiver');
    if (slot && bools.has('C')) {
      (p.slots ??= {})[slot] = { restartLsn: start, createdAt: ctx.state.clock };
      if (verbose) lines.push(`created replication slot "${slot}"`);
    }
    p.wal = start + 0x100;
    const end = p.wal;
    const kb = 22_000 + Math.round(JSON.stringify(p.databases).length / 1024);
    if (bools.has('P')) ctx.err(`${kb}/${kb} kB (100%), 1/1 tablespace\n`);
    if (verbose) lines.push(`write-ahead log end point: ${fmtLsn(end)}`, 'waiting for background process to finish streaming ...', 'syncing data to disk ...', 'renaming backup_manifest.tmp to backup_manifest', 'base backup completed');
    for (const l of lines) ctx.err(`${BB}: ${l}\n`);
    const primaryAuto = (() => {
      try {
        return new Vfs(r.machine.fs, { name: 'root', groups: ['root'] }).readFile(AUTO_CONF);
      } catch {
        return AUTO_HEADER;
      }
    })();
    let auto = primaryAuto.split('\n').filter((l) => !/^\s*primary_(conninfo|slot_name)\s*=/.test(l)).join('\n');
    if (bools.has('R')) {
      const host = o.host ?? '/var/run/postgresql';
      const conninfo = `user=${o.user}${o.password !== undefined ? ` password=${o.password.replace(/'/g, "\\'")}` : ''} channel_binding=prefer host=${host} port=${o.port ?? 5432} sslmode=prefer sslcompression=0 sslcertmode=allow sslsni=1 ssl_min_protocol_version=TLSv1.2 gssencmode=prefer krbsrvname=postgres gssdelegation=0 target_session_attrs=any load_balance_hosts=disable`;
      auto = auto.replace(/\n*$/, '\n') + `primary_conninfo = '${conninfo.replace(/'/g, "''")}'\n` + (slot ? `primary_slot_name = '${slot}'\n` : '');
    }
    const files: Record<string, string> = {
      PG_VERSION: '16\n',
      backup_label: `START WAL LOCATION: ${fmtLsn(start)} (file 00000001000000000000000${Math.floor(start / 0x1000000)})\nCHECKPOINT LOCATION: ${fmtLsn(start + 0x60)}\nBACKUP METHOD: streamed\nBACKUP FROM: primary\nSTART TIME: ${stamp(ctx.state.clock).replace('+00', ' UTC')}\nLABEL: ${flags.l ?? 'pg_basebackup base backup'}\nSTART TIMELINE: ${p.timeline ?? 1}\n`,
      backup_manifest: '{ "PostgreSQL-Backup-Manifest-Version": 1,\n"Files": [ ] }\n',
      'postgresql.auto.conf': auto,
      'base/.keep': '',
      'global/pg_control': '',
      'pg_wal/000000010000000000000003': '',
      'pg_xact/0000': '',
      ...(bools.has('R') ? { 'standby.signal': '' } : {}),
    };
    for (const [rel, text] of Object.entries(files)) {
      const path = `${dir}/${rel}`;
      const sub = path.slice(0, path.lastIndexOf('/'));
      if (!v.exists(sub)) {
        v.mkdir(sub, { parents: true });
        v.chmod(sub, 0o700);
      }
      v.writeFile(path, text);
      v.chmod(path, 0o600);
    }
    // The copied cluster becomes this machine's data, read by the server at its next start.
    if (dir === DATA) {
      const mine = clusterOf(ctx.state);
      const copy: PgCluster = { ...clone(p), loaded: mine.loaded, backends: [], slots: {}, standby: undefined, dataDir: true, startedAt: undefined };
      ctx.state.pg = copy;
    }
    return 0;
  },
};

// ---------------------------------------------------------------- pg_ctl and pg_ctlcluster

function promoteCommand(ctx: CommandContext, prog: string, dataDir: string): number {
  const m = ctx.state;
  const v = ctx.vfs;
  if (!v.isDir(dataDir)) {
    ctx.err(`${prog}: directory "${dataDir}" does not exist\n`);
    return 1;
  }
  if (dataDir !== DATA || !running(m) || !m.pg) {
    ctx.err(`${prog}: PID file "${dataDir}/postmaster.pid" does not exist\nIs server running?\n`);
    return 1;
  }
  if (!m.pg.standby) {
    ctx.err(`${prog}: cannot promote server; server is not in standby mode\n`);
    return 1;
  }
  promote(m);
  ctx.out('waiting for server to promote.... done\nserver promoted\n');
  return 0;
}

export const pgCtl: CommandDef = {
  name: 'pg_ctl',
  summary: 'initialize, start, stop, promote or control a PostgreSQL server',
  path: '/usr/lib/postgresql/16/bin/pg_ctl',
  run(ctx) {
    const args = ctx.args;
    if (args[0] === '--version' || args[0] === '-V') {
      ctx.out('pg_ctl (PostgreSQL) 16.4 (Ubuntu 16.4-0ubuntu0.24.04.2)\n');
      return 0;
    }
    if (ctx.state.user === 'root') {
      ctx.err('pg_ctl: cannot be run as root\nPlease log in (using, e.g., "su") as the (unprivileged) user that will\nown the server process.\n');
      return 1;
    }
    let dataDir = ctx.env.PGDATA;
    let mode: string | undefined;
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === '-D' || a === '--pgdata') dataDir = args[++i];
      else if (a.startsWith('--pgdata=')) dataDir = a.slice(9);
      else if (a.startsWith('-D')) dataDir = a.slice(2);
      else if (a === '-w' || a === '-W' || a === '-s' || a === '--wait' || a === '--no-wait' || a === '--silent') continue;
      else if (a === '-t' || a === '-m') i++;
      else if (!a.startsWith('-')) mode = a;
      else {
        ctx.err(`pg_ctl: invalid option -- '${a.replace(/^-+/, '')}'\nTry "pg_ctl --help" for more information.\n`);
        return 1;
      }
    }
    if (!mode) {
      ctx.err('pg_ctl: no operation specified\nTry "pg_ctl --help" for more information.\n');
      return 1;
    }
    if (!dataDir) {
      ctx.err('pg_ctl: no database directory specified and environment variable PGDATA unset\nTry "pg_ctl --help" for more information.\n');
      return 1;
    }
    const dir = ctx.resolve(dataDir).replace(/\/$/, '');
    if (mode === 'promote') return promoteCommand(ctx, 'pg_ctl', dir);
    if (mode === 'status') {
      const p = ctx.state.processes.find((x) => /postgres -D/.test(x.command) && x.ports?.length);
      if (dir !== DATA || !p) {
        ctx.out('pg_ctl: no server running\n');
        return 3;
      }
      ctx.out(`pg_ctl: server is running (PID: ${p.pid})\n/usr/lib/postgresql/16/bin/postgres "-D" "${DATA}" "-c" "config_file=/etc/postgresql/16/main/postgresql.conf"\n`);
      return 0;
    }
    ctx.err(`opsipelago: pg_ctl ${mode} is not simulated; on Ubuntu the server runs under systemd: sudo systemctl ${mode === 'reload' ? 'reload' : mode === 'stop' ? 'stop' : mode === 'start' ? 'start' : 'restart'} postgresql\n`);
    return 1;
  },
};

export const pgCtlcluster: CommandDef = {
  name: 'pg_ctlcluster',
  summary: 'start, stop, restart, reload or promote a PostgreSQL cluster (Ubuntu)',
  run(ctx) {
    const [version, cluster, action] = ctx.args;
    if (!version || !cluster || !action) {
      ctx.err('Usage: /usr/bin/pg_ctlcluster <version> <cluster> <action> [-- <pg_ctl options>]\n');
      return 1;
    }
    if (version !== '16' || cluster !== 'main' || !ctx.vfs.exists('/etc/postgresql/16/main')) {
      ctx.err(`Error: specified cluster '${version} ${cluster}' does not exist\n`);
      return 1;
    }
    if (ctx.state.user !== 'root' && ctx.state.user !== 'postgres') {
      ctx.err('Error: You must run this program as the cluster owner (postgres) or root\n');
      return 1;
    }
    if (action === 'promote') return promoteCommand(ctx, 'pg_ctl', DATA);
    if (['start', 'stop', 'restart', 'reload'].includes(action)) {
      if (ctx.state.user !== 'root') {
        ctx.err(`opsipelago: pg_ctlcluster ${action} as postgres is not simulated; run it as root (sudo), which hands it to systemd\n`);
        return 1;
      }
      return ctx.shell.exec(['systemctl', action, 'postgresql']);
    }
    if (action === 'status') return ctx.shell.exec(['systemctl', 'status', 'postgresql']);
    ctx.err(`Error: Invalid action '${action}'\n`);
    return 1;
  },
};
