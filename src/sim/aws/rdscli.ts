/** `aws rds`: DB subnet groups, DB instances (RDS for PostgreSQL), snapshots and waiters. Plugged into `cli.ts`. */
import { type AppCtx, authorizeRead, int, items } from './appcli';
import * as rds from './rds';
import type { Tags } from './types';

export const RDS_WAITERS = ['db-instance-available', 'db-instance-deleted', 'db-snapshot-available', 'db-snapshot-deleted'];

function tags(x: AppCtx): Tags {
  const out: Tags = {};
  for (const t of items(x, 'tags')) out[String(t.Key)] = String(t.Value ?? '');
  return out;
}

/** `--publicly-accessible` / `--no-publicly-accessible` (undefined when neither). */
function bool(x: AppCtx, k: string): boolean | undefined {
  if (x.flag(k)) return true;
  if (x.flag(`no-${k}`)) return false;
  return undefined;
}

/** Options the real command doesn't have: encryption is decided when storage is made, and only a snapshot copy changes it. */
function unknown(x: AppCtx, ...keys: string[]): void {
  const k = keys.find((n) => x.flag(n) || x.one(n) !== undefined);
  if (k) throw x.usage(`\nusage: aws [options] <command> <subcommand> [<subcommand> ...] [parameters]\nTo see help text, you can run:\n\n  aws help\n  aws <command> help\n  aws <command> <subcommand> help\n\naws: [ERROR]: Unknown options: --${k}${x.flag(k) ? '' : `, ${x.one(k)}`}\n`);
}

export function rdsCli(x: AppCtx): unknown {
  const { c } = x;
  authorizeRead(x, 'rds');
  rds.tidyRds(c.state, c.aws);
  const r = rds.rdsOf(c.aws);
  const show = (db: rds.DbInstance) => rds.dbShape(c.state, c.aws, db);
  const snap = (s: rds.DbSnapshot) => rds.snapshotShape(c.state, s);
  switch (x.op) {
    case 'create-db-subnet-group': {
      const g = rds.createSubnetGroup(c, x.need('db-subnet-group-name'), x.need('db-subnet-group-description'), x.many('subnet-ids'), tags(x));
      return { DBSubnetGroup: rds.subnetGroupShape(c.aws, g) };
    }
    case 'describe-db-subnet-groups': {
      const name = x.one('db-subnet-group-name');
      const groups = name ? [rds.subnetGroupByName(c, name, 'DescribeDBSubnetGroups')] : r.subnetGroups.filter((g) => g.region === c.region);
      return { DBSubnetGroups: groups.map((g) => rds.subnetGroupShape(c.aws, g)) };
    }
    case 'delete-db-subnet-group':
      rds.deleteSubnetGroup(c, x.need('db-subnet-group-name'));
      return undefined;
    case 'create-db-instance': {
      const db = rds.createDbInstance(c, {
        id: x.need('db-instance-identifier'),
        cls: x.need('db-instance-class'),
        engine: x.need('engine'),
        engineVersion: x.one('engine-version'),
        storage: int(x, 'allocated-storage', 'AllocatedStorage'),
        storageType: x.one('storage-type'),
        encrypted: bool(x, 'storage-encrypted'),
        kmsKey: x.one('kms-key-id'),
        masterUser: x.one('master-username'),
        password: x.one('master-user-password'),
        dbName: x.one('db-name'),
        subnetGroup: x.one('db-subnet-group-name'),
        sgIds: x.many('vpc-security-group-ids'),
        publicly: bool(x, 'publicly-accessible'),
        multiAz: bool(x, 'multi-az'),
        az: x.one('availability-zone'),
        backupRetention: int(x, 'backup-retention-period', 'BackupRetentionPeriod'),
        deletionProtection: bool(x, 'deletion-protection'),
        tags: tags(x),
      });
      return { DBInstance: show(db) };
    }
    case 'describe-db-instances': {
      const id = x.one('db-instance-identifier');
      const dbs = id ? [rds.dbOf(c, id, 'DescribeDBInstances')] : r.instances.filter((d) => d.region === c.region);
      return { DBInstances: dbs.map(show) };
    }
    case 'modify-db-instance': {
      unknown(x, 'storage-encrypted', 'no-storage-encrypted', 'kms-key-id');
      const db = rds.modifyDbInstance(c, x.need('db-instance-identifier'), {
        cls: x.one('db-instance-class'),
        storage: int(x, 'allocated-storage', 'AllocatedStorage'),
        multiAz: bool(x, 'multi-az'),
        sgIds: x.many('vpc-security-group-ids').length ? x.many('vpc-security-group-ids') : undefined,
        password: x.one('master-user-password'),
        publicly: bool(x, 'publicly-accessible'),
        backupRetention: int(x, 'backup-retention-period', 'BackupRetentionPeriod'),
        deletionProtection: bool(x, 'deletion-protection'),
        applyImmediately: !!bool(x, 'apply-immediately'),
      });
      return { DBInstance: show(db) };
    }
    case 'reboot-db-instance':
      return { DBInstance: show(rds.rebootDbInstance(c, x.need('db-instance-identifier'), !!bool(x, 'force-failover'))) };
    case 'stop-db-instance':
      return { DBInstance: show(rds.stopDbInstance(c, x.need('db-instance-identifier'))) };
    case 'start-db-instance':
      return { DBInstance: show(rds.startDbInstance(c, x.need('db-instance-identifier'))) };
    case 'delete-db-instance':
      return { DBInstance: show(rds.deleteDbInstance(c, x.need('db-instance-identifier'), { skipFinalSnapshot: !!bool(x, 'skip-final-snapshot'), finalSnapshot: x.one('final-db-snapshot-identifier') })) };
    case 'create-db-snapshot':
      return { DBSnapshot: snap(rds.createDbSnapshot(c, x.need('db-instance-identifier'), x.need('db-snapshot-identifier'), tags(x))) };
    case 'describe-db-snapshots': {
      const id = x.one('db-snapshot-identifier');
      const inst = x.one('db-instance-identifier');
      const type = x.one('snapshot-type');
      let list = id ? [rds.snapshotByName(c, id, 'DescribeDBSnapshots')] : r.snapshots.filter((s) => s.region === c.region);
      if (inst) list = list.filter((s) => s.instance === inst.toLowerCase());
      if (type) list = list.filter((s) => s.type === type);
      return { DBSnapshots: list.map(snap) };
    }
    case 'copy-db-snapshot':
      return { DBSnapshot: snap(rds.copyDbSnapshot(c, x.need('source-db-snapshot-identifier'), x.need('target-db-snapshot-identifier'), { kmsKey: x.one('kms-key-id'), copyTags: bool(x, 'copy-tags'), tags: tags(x) })) };
    case 'delete-db-snapshot':
      return { DBSnapshot: snap(rds.deleteDbSnapshot(c, x.need('db-snapshot-identifier'))) };
    case 'restore-db-instance-from-db-snapshot': {
      unknown(x, 'storage-encrypted', 'no-storage-encrypted', 'kms-key-id');
      const db = rds.restoreFromSnapshot(c, x.need('db-instance-identifier'), x.need('db-snapshot-identifier'), {
        cls: x.one('db-instance-class'),
        subnetGroup: x.one('db-subnet-group-name'),
        sgIds: x.many('vpc-security-group-ids'),
        publicly: bool(x, 'publicly-accessible'),
        multiAz: bool(x, 'multi-az'),
        az: x.one('availability-zone'),
        deletionProtection: bool(x, 'deletion-protection'),
        tags: tags(x),
      });
      return { DBInstance: show(db) };
    }
    default:
      return null;
  }
}

/** `aws rds wait ...`: polls every 30 s (60 attempts) by moving the clock; returns an error message or null. */
export function rdsWait(x: AppCtx, waiter: string): string | null {
  const { c } = x;
  const POLL = 30_000;
  const name = (w: string) => w.split('-').map((p) => (p === 'db' ? 'DB' : p[0].toUpperCase() + p.slice(1))).join('');
  if (!RDS_WAITERS.includes(waiter)) throw x.usage(`\naws: [ERROR]: argument wait: Found invalid choice '${waiter}'\n\nopsipelago: rds waiters: ${RDS_WAITERS.join(', ')}\n`);
  const id = waiter.startsWith('db-instance') ? x.one('db-instance-identifier') : x.one('db-snapshot-identifier');
  for (let n = 0; n < 60; n++) {
    rds.tidyRds(c.state, c.aws);
    const r = rds.rdsOf(c.aws);
    if (waiter.startsWith('db-instance')) {
      const dbs = r.instances.filter((d) => d.region === c.region && (!id || d.id === id.toLowerCase()));
      if (waiter === 'db-instance-deleted') {
        if (!dbs.length) return null;
      } else {
        if (id && !dbs.length) return `Waiter ${name(waiter)} failed: Waiter encountered a terminal failure state: Matched expected service error code: DBInstanceNotFound`;
        const st = dbs.map((d) => rds.dbStatus(d, c.state.clock));
        const bad = st.find((s) => ['deleted', 'deleting', 'failed', 'incompatible-restore', 'incompatible-parameters'].includes(s));
        if (bad) return `Waiter ${name(waiter)} failed: Waiter encountered a terminal failure state: For expression "DBInstances[].DBInstanceStatus" we matched expected path: "${bad}" at least once`;
        if (st.every((s) => s === 'available')) return null;
      }
    } else {
      const ss = r.snapshots.filter((s) => s.region === c.region && (!id || s.id === id));
      if (waiter === 'db-snapshot-deleted') {
        if (!ss.length) return null;
      } else {
        if (id && !ss.length) return `Waiter ${name(waiter)} failed: Waiter encountered a terminal failure state: Matched expected service error code: DBSnapshotNotFound`;
        if (ss.every((s) => rds.snapshotStatus(s, c.state.clock) === 'available')) return null;
      }
    }
    c.state.clock += POLL;
  }
  return `Waiter ${name(waiter)} failed: Max attempts exceeded`;
}

