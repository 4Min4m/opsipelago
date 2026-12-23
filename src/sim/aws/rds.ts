/**
 * Amazon RDS for PostgreSQL in the mock account. Each DB instance is a hidden managed machine running the
 * PostgreSQL simulator (`../pg`), reachable at its endpoint through the VPC (security groups, routes)
 * like an EC2 instance. Its status follows a timeline (creating → backing-up → available, modifying,
 * rebooting...), evaluated when someone looks. Snapshots keep a copy of the cluster's data.
 */
import { findKey, managedKey, useKey } from './kms';
import { createMachine } from '../machines';
import { clusterOf, CONF, HBA } from '../pg/server';
import type { PgCluster } from '../pg/types';
import type { SimState } from '../state';
import { Vfs } from '../vfs/vfs';
import { ACCOUNT, authorize, AwsError, type Caller, instanceHostname, ipToNum, newId, numToIp, publicIp as allocPublicIp } from './api';
import { closeDbInstance, closeDbSnapshot } from './costs';
import type { AwsState, Instance, Tags } from './types';

// ------------------------------------------------------------------ data

export interface DbSubnetGroup {
  name: string;
  description: string;
  vpcId: string;
  subnetIds: string[];
  region: string;
  tags: Tags;
}

export interface DbPlacement {
  subnetId: string;
  az: string;
  ip: string;
}

export interface DbInstance {
  id: string;
  resourceId: string;
  arn: string;
  cls: string;
  engineVersion: string;
  storage: number;
  storageType: string;
  encrypted: boolean;
  /** The KMS key it is encrypted with (none: the AWS managed key aws/rds). */
  kmsKey?: string;
  masterUser: string;
  dbName?: string;
  subnetGroup: string;
  vpcId: string;
  sgIds: string[];
  publicly: boolean;
  publicIp?: string;
  multiAz: boolean;
  primary: DbPlacement;
  standby?: DbPlacement;
  backupRetention: number;
  deletionProtection: boolean;
  created: number;
  region: string;
  tags: Tags;
  /** Key of the PostgreSQL machine in state.machines. */
  machine: string;
  /** Status changes: the status now is the last entry that has started. */
  timeline: { at: number; status: string }[];
  /** When the maintenance window that applies `pending` opens. */
  pendingAt?: number;
  /** Changes made without --apply-immediately (applied in the next maintenance window). */
  pending: { cls?: string; storage?: number; multiAz?: boolean };
  /** Billing: when the instance (not its storage) last started being charged, and whether it is stopped. */
  billedFrom: number;
  /** An automated snapshot was taken after creation. */
  backedUp?: boolean;
}

export interface DbSnapshot {
  id: string;
  arn: string;
  instance: string;
  type: 'manual' | 'automated';
  created: number;
  storage: number;
  engineVersion: string;
  masterUser: string;
  dbName?: string;
  vpcId: string;
  az: string;
  encrypted: boolean;
  kmsKey?: string;
  region: string;
  tags: Tags;
  /** The cluster's data (roles, databases) at the time of the snapshot. */
  data: PgCluster;
}

export interface RdsState {
  subnetGroups: DbSubnetGroup[];
  instances: DbInstance[];
  snapshots: DbSnapshot[];
}

export const rdsOf = (aws: AwsState): RdsState => (aws.rds ??= { subnetGroups: [], instances: [], snapshots: [] });

// ------------------------------------------------------------------ prices and limits

/** db.* classes (PostgreSQL, Single-AZ, us-east-1, USD per hour). Multi-AZ costs twice as much. */
export const DB_CLASSES: Record<string, { vcpu: number; memGb: number; hourly: number }> = {
  'db.t3.micro': { vcpu: 2, memGb: 1, hourly: 0.018 },
  'db.t3.small': { vcpu: 2, memGb: 2, hourly: 0.036 },
  'db.t3.medium': { vcpu: 2, memGb: 4, hourly: 0.072 },
  'db.t3.large': { vcpu: 2, memGb: 8, hourly: 0.145 },
  'db.t4g.micro': { vcpu: 2, memGb: 1, hourly: 0.016 },
  'db.t4g.small': { vcpu: 2, memGb: 2, hourly: 0.032 },
  'db.t4g.medium': { vcpu: 2, memGb: 4, hourly: 0.065 },
  'db.m5.large': { vcpu: 2, memGb: 8, hourly: 0.178 },
  'db.m6g.large': { vcpu: 2, memGb: 8, hourly: 0.159 },
  'db.m6g.xlarge': { vcpu: 4, memGb: 16, hourly: 0.318 },
  'db.r6g.large': { vcpu: 2, memGb: 16, hourly: 0.225 },
};

/** gp2/gp3 storage, per GB-month (Single-AZ; Multi-AZ twice). */
export const DB_STORAGE_GB_MONTH = 0.115;

export const DB_VERSIONS = ['17.2', '16.6', '16.4', '16.3', '15.10', '15.8', '14.15', '14.13', '13.18'];
export const DEFAULT_DB_VERSION = '16.4';

/** The per-account, per-region part of every endpoint name. */
export const ENDPOINT_ID = 'c8xk2p4hq9vz';
export const RDS_HOSTED_ZONE = 'Z2R2ITUGPM61AM';

const CREATE_MS = 300_000;
const BACKUP_MS = 60_000;
const SNAPSHOT_MS = 120_000;

// ------------------------------------------------------------------ status

export function dbStatus(db: DbInstance, now: number): string {
  let s = db.timeline[0]?.status ?? 'available';
  for (const e of db.timeline) if (e.at <= now) s = e.status;
  return s;
}

/** Whether clients can connect now (a Multi-AZ instance stays up while it is being modified). */
export function dbUp(db: DbInstance, now: number): boolean {
  const s = dbStatus(db, now);
  return s === 'available' || s === 'backing-up' || s === 'storage-optimization' || (s === 'modifying' && db.multiAz);
}

export const snapshotStatus = (s: DbSnapshot, now: number) => (now - s.created >= SNAPSHOT_MS ? 'available' : 'creating');

const at = (ms: number) => new Date(ms).toISOString().replace('Z', '000+00:00');

/** Housekeeping when someone looks: deleted instances go away, new ones get their automated snapshot. */
export function tidyRds(state: SimState, aws: AwsState): void {
  const r = aws.rds;
  if (!r) return;
  const now = state.clock;
  for (const db of [...r.instances]) {
    const st = dbStatus(db, now);
    if (st === 'deleted') {
      r.instances.splice(r.instances.indexOf(db), 1);
      delete state.machines?.[db.machine];
      setEndpointDns(state, db, false);
      continue;
    }
    if (db.pendingAt !== undefined && now >= db.pendingAt && Object.keys(db.pending).length) {
      try {
        applyChanges(aws, db, db.pending, db.pendingAt);
      } catch (e) {
        if (!(e instanceof AwsError)) throw e;
        db.pending = {};
        db.pendingAt = undefined;
      }
    }
    if (!db.backedUp && db.backupRetention > 0 && (st === 'backing-up' || st === 'available')) {
      db.backedUp = true;
      const when = db.timeline.find((e) => e.status === 'backing-up')?.at ?? now;
      const d = new Date(when);
      const stamp = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}-${String(d.getUTCHours()).padStart(2, '0')}-${String(d.getUTCMinutes()).padStart(2, '0')}`;
      const m = state.machines?.[db.machine];
      if (m?.pg) r.snapshots.push(snapshotOf(db, m.pg, `rds:${db.id}-${stamp}`, 'automated', when - SNAPSHOT_MS));
    }
  }
}

// ------------------------------------------------------------------ helpers

export const endpointOf = (db: DbInstance) => `${db.id}.${ENDPOINT_ID}.${db.region}.rds.amazonaws.com`;
const dbArn = (c: Caller, kind: string, name: string) => `arn:aws:rds:${c.region}:${ACCOUNT}:${kind}:${name}`;

function setEndpointDns(state: SimState, db: DbInstance, add: boolean) {
  if (!state.net) return;
  const name = endpointOf(db);
  state.net.records = state.net.records.filter((r) => r.name !== name);
  if (add) state.net.records.push({ name, type: 'A', value: db.publicly && db.publicIp ? db.publicIp : db.primary.ip, ttl: 5 });
}

export function dbOf(c: Caller, id: string, op: string): DbInstance {
  const db = rdsOf(c.aws).instances.find((d) => d.id === id.toLowerCase() && d.region === c.region);
  if (!db) throw new AwsError('DBInstanceNotFound', `DBInstance ${id} not found.`, op);
  return db;
}

export function snapshotByName(c: Caller, id: string, op: string): DbSnapshot {
  const s = rdsOf(c.aws).snapshots.find((x) => x.id === id && x.region === c.region);
  if (!s) throw new AwsError('DBSnapshotNotFound', `DBSnapshot ${id} not found.`, op);
  return s;
}

/** A DB instance as the network code sees an instance (VPC, subnet, addresses, security groups). */
export function asInstance(state: SimState, db: DbInstance): Instance {
  return {
    id: db.resourceId,
    ami: '',
    type: db.cls,
    state: dbUp(db, state.clock) ? 'running' : 'stopped',
    launched: db.created,
    subnetId: db.primary.subnetId,
    vpcId: db.vpcId,
    privateIp: db.primary.ip,
    publicIp: db.publicly ? db.publicIp : undefined,
    sgIds: db.sgIds,
    tags: db.tags,
    region: db.region,
    az: db.primary.az,
    machine: db.machine,
    rootVolume: '',
    since: db.created,
  };
}

const IDENT = /^[a-zA-Z](?!.*--)[a-zA-Z0-9-]{0,62}$/;

function validIdentifier(id: string, param: string, op: string) {
  if (!IDENT.test(id) || id.endsWith('-')) {
    throw new AwsError('InvalidParameterValue', `The parameter ${param} is not a valid identifier. Identifiers must begin with a letter; must contain only ASCII letters, digits, and hyphens; and must not end with a hyphen or contain two consecutive hyphens.`, op);
  }
}

function freeIp(aws: AwsState, subnetId: string): string {
  const subnet = aws.subnets.find((s) => s.id === subnetId)!;
  const used = new Set([
    ...aws.instances.filter((i) => i.subnetId === subnetId && i.state !== 'terminated').map((i) => i.privateIp),
    ...rdsOf(aws).instances.flatMap((d) => [d.primary, d.standby].filter((p): p is DbPlacement => !!p && p.subnetId === subnetId).map((p) => p.ip)),
  ]);
  const base = ipToNum(subnet.cidr.split('/')[0]);
  let k = 100 + ((aws.seq * 17) % 120);
  while (used.has(numToIp(base + k))) k++;
  return numToIp(base + k);
}

/** The subnet group to use, creating the account's `default` group (default VPC) on first use. */
function subnetGroupFor(c: Caller, name: string | undefined, op: string): DbSubnetGroup {
  const r = rdsOf(c.aws);
  const n = (name ?? 'default').toLowerCase();
  let g = r.subnetGroups.find((x) => x.name === n && x.region === c.region);
  if (!g && n === 'default') {
    const vpc = c.aws.vpcs.find((v) => v.isDefault && v.region === c.region);
    if (!vpc) throw new AwsError('InvalidParameterCombination', 'No default subnet detected in VPC. Please contact AWS Support to recreate default Subnets.', op);
    g = { name: 'default', description: 'default', vpcId: vpc.id, subnetIds: c.aws.subnets.filter((s) => s.vpcId === vpc.id).map((s) => s.id), region: c.region, tags: {} };
    r.subnetGroups.push(g);
  }
  if (!g) throw new AwsError('DBSubnetGroupNotFoundFault', `DB Subnet group '${n}' not found.`, op);
  return g;
}

function securityGroupsFor(c: Caller, ids: string[] | undefined, vpcId: string, op: string): string[] {
  if (!ids?.length) {
    const def = c.aws.securityGroups.find((g) => g.vpcId === vpcId && g.name === 'default');
    return def ? [def.id] : [];
  }
  return ids.map((id) => {
    const g = c.aws.securityGroups.find((x) => x.id === id && x.region === c.region);
    if (!g) throw new AwsError('InvalidParameterValue', `Invalid security group , groupId= ${id}, groupName=.`, op);
    if (g.vpcId !== vpcId) throw new AwsError('InvalidParameterCombination', `The DB instance and EC2 security group are in different VPCs. The DB instance is in ${vpcId} and the EC2 security group is in ${g.vpcId}`, op);
    return g.id;
  });
}

function hasInternetRoute(aws: AwsState, vpcId: string): boolean {
  return aws.igws.some((g) => g.vpcId === vpcId);
}

function placements(c: Caller, g: DbSubnetGroup, multiAz: boolean, az: string | undefined, op: string): { primary: DbPlacement; standby?: DbPlacement } {
  const subnets = g.subnetIds.map((id) => c.aws.subnets.find((s) => s.id === id)!).filter(Boolean);
  if (az && !subnets.some((s) => s.az === az)) throw new AwsError('InvalidParameterCombination', `No Subnets in DB Subnet Group ${g.name} are in Availability Zone ${az}.`, op);
  const first = az ? subnets.find((s) => s.az === az)! : subnets[0];
  const primary = { subnetId: first.id, az: first.az, ip: freeIp(c.aws, first.id) };
  if (!multiAz) return { primary };
  const other = subnets.find((s) => s.az !== first.az);
  if (!other) throw new AwsError('InvalidParameterCombination', 'Cannot create a Multi-AZ DB instance with a DB subnet group that covers a single Availability Zone.', op);
  return { primary, standby: { subnetId: other.id, az: other.az, ip: freeIp(c.aws, other.id) } };
}

const RDS_CONF = `# RDS for PostgreSQL (managed by AWS)\nlisten_addresses = '*'\nport = 5432\n`;
const RDS_HBA = `# RDS for PostgreSQL (managed by AWS)\nlocal   all   rdsadmin                 trust\nhost    all   all        0.0.0.0/0     scram-sha-256\n`;

/** The PostgreSQL machine behind a DB instance; `data` restores a snapshot's cluster. */
function launchMachine(c: Caller, db: DbInstance, password: string, data?: PgCluster): void {
  const m = createMachine({ hostname: instanceHostname(db.primary.ip), ip: db.primary.ip, publicIp: db.publicIp, user: 'rdsadmin', sshUsers: [], files: { [CONF]: RDS_CONF, [HBA]: RDS_HBA }, packages: ['postgresql'] }, c.state.clock);
  m.machine!.rds = db.id;
  const cl = clusterOf(m);
  if (data) {
    Object.assign(cl, JSON.parse(JSON.stringify(data)) as PgCluster, { loaded: cl.loaded });
  } else {
    cl.version = db.engineVersion;
    // The engine's own superuser is rdsadmin; the master user may create databases and roles.
    delete cl.roles.postgres;
    cl.roles.rdsadmin = { name: 'rdsadmin', login: true, superuser: true, createdb: true, createrole: true };
    cl.roles[db.masterUser] = { name: db.masterUser, login: true, superuser: false, createdb: true, createrole: true, password };
    for (const d of Object.values(cl.databases)) d.owner = d.name === 'template1' ? 'rdsadmin' : db.masterUser;
    if (db.dbName) cl.databases[db.dbName] = { name: db.dbName, owner: db.masterUser, tables: {}, sequences: {}, connect: ['PUBLIC'], schemaCreate: [] };
  }
  (c.state.machines ??= {})[db.machine] = m;
  setEndpointDns(c.state, db, true);
}

function snapshotOf(db: DbInstance, data: PgCluster, id: string, type: 'manual' | 'automated', created: number): DbSnapshot {
  return {
    id,
    arn: `arn:aws:rds:${db.region}:${ACCOUNT}:snapshot:${id}`,
    instance: db.id,
    type,
    created,
    storage: db.storage,
    engineVersion: db.engineVersion,
    masterUser: db.masterUser,
    dbName: db.dbName,
    vpcId: db.vpcId,
    az: db.primary.az,
    encrypted: db.encrypted,
    kmsKey: db.kmsKey,
    region: db.region,
    tags: type === 'manual' ? {} : { ...db.tags },
    data: JSON.parse(JSON.stringify({ ...data, loaded: undefined })) as PgCluster,
  };
}

function checkPassword(pw: string | undefined, op: string, required: boolean) {
  if (pw === undefined) {
    if (required) throw new AwsError('InvalidParameterValue', 'The parameter MasterUserPassword must be provided and must not be blank.', op);
    return;
  }
  if (/[/@" ]/.test(pw) || /[^\x20-\x7e]/.test(pw)) throw new AwsError('InvalidParameterValue', `The parameter MasterUserPassword is not a valid password. Only printable ASCII characters besides '/', '@', '"', ' ' may be used.`, op);
  if (pw.length < 8) throw new AwsError('InvalidParameterValue', 'The parameter MasterUserPassword is not a valid password because it is shorter than 8 characters.', op);
}

function checkClass(cls: string, version: string, op: string) {
  if (!DB_CLASSES[cls]) {
    throw new AwsError('InvalidParameterCombination', `RDS does not support creating a DB instance with the following combination: DBInstanceClass=${cls}, Engine=postgres, EngineVersion=${version}, LicenseModel=postgresql-license. For supported combinations of instance class and database engine version, see the documentation.`, op);
  }
}

function checkStorage(size: number, type: string, op: string) {
  if (!Number.isInteger(size) || size < 20 || size > 65536) throw new AwsError('InvalidParameterValue', `Invalid storage size for engine name postgres and storage type ${type}: ${size}`, op);
}

// ------------------------------------------------------------------ subnet groups

export function createSubnetGroup(c: Caller, name: string, description: string, subnetIds: string[], tags: Tags = {}): DbSubnetGroup {
  const op = 'CreateDBSubnetGroup';
  authorize(c, 'rds:CreateDBSubnetGroup', op);
  const r = rdsOf(c.aws);
  const n = name.toLowerCase();
  if (n === 'default') throw new AwsError('InvalidParameterValue', 'DBSubnetGroupName must not be default.', op);
  if (r.subnetGroups.some((g) => g.name === n && g.region === c.region)) throw new AwsError('DBSubnetGroupAlreadyExists', `The DB subnet group '${n}' already exists.`, op);
  const subnets = subnetIds.map((id) => {
    const s = c.aws.subnets.find((x) => x.id === id && x.region === c.region);
    if (!s) throw new AwsError('InvalidSubnet', `The following subnets don't exist: [${id}]`, op);
    return s;
  });
  if (new Set(subnets.map((s) => s.vpcId)).size > 1) throw new AwsError('InvalidParameterValue', 'Subnets in a DB subnet group must all be in the same VPC.', op);
  const azs = [...new Set(subnets.map((s) => s.az))].sort();
  if (azs.length < 2) throw new AwsError('DBSubnetGroupDoesNotCoverEnoughAZs', `The DB subnet group doesn't meet Availability Zone (AZ) coverage requirement. Current AZ coverage: ${azs.join(', ')}. Add subnets to cover at least 2 AZs.`, op);
  const g: DbSubnetGroup = { name: n, description, vpcId: subnets[0].vpcId, subnetIds: subnets.map((s) => s.id), region: c.region, tags };
  r.subnetGroups.push(g);
  return g;
}

export function subnetGroupByName(c: Caller, name: string, op: string): DbSubnetGroup {
  return subnetGroupFor(c, name, op);
}

export function deleteSubnetGroup(c: Caller, name: string): void {
  const op = 'DeleteDBSubnetGroup';
  authorize(c, 'rds:DeleteDBSubnetGroup', op);
  const g = subnetGroupFor(c, name, op);
  const user = rdsOf(c.aws).instances.find((d) => d.subnetGroup === g.name && d.region === c.region);
  if (user) throw new AwsError('InvalidDBSubnetGroupStateFault', `Cannot delete the subnet group '${g.name}' because at least one database instance: ${user.id} is still using it.`, op);
  const r = rdsOf(c.aws);
  r.subnetGroups.splice(r.subnetGroups.indexOf(g), 1);
}

// ------------------------------------------------------------------ instances

export interface CreateDbOptions {
  id: string;
  cls: string;
  engine?: string;
  engineVersion?: string;
  storage?: number;
  storageType?: string;
  encrypted?: boolean;
  kmsKey?: string;
  masterUser?: string;
  password?: string;
  dbName?: string;
  subnetGroup?: string;
  sgIds?: string[];
  publicly?: boolean;
  multiAz?: boolean;
  az?: string;
  backupRetention?: number;
  deletionProtection?: boolean;
  tags?: Tags;
}

export function createDbInstance(c: Caller, o: CreateDbOptions): DbInstance {
  const op = 'CreateDBInstance';
  authorize(c, 'rds:CreateDBInstance', op);
  const engine = o.engine ?? 'postgres';
  if (engine !== 'postgres') throw new AwsError('InvalidParameterValue', `opsipelago: the ${engine} engine is not simulated (RDS for PostgreSQL only)`, op);
  validIdentifier(o.id, 'DBInstanceIdentifier', op);
  const id = o.id.toLowerCase();
  const r = rdsOf(c.aws);
  if (r.instances.some((d) => d.id === id && d.region === c.region)) throw new AwsError('DBInstanceAlreadyExists', 'DB instance already exists', op);
  const version = o.engineVersion ?? DEFAULT_DB_VERSION;
  if (!DB_VERSIONS.includes(version)) throw new AwsError('InvalidParameterCombination', `Cannot find version ${version} for postgres`, op);
  checkClass(o.cls, version, op);
  if (!o.masterUser) throw new AwsError('InvalidParameterValue', 'The parameter MasterUsername must be provided and must not be blank.', op);
  if (!/^[a-zA-Z][a-zA-Z0-9_]{0,62}$/.test(o.masterUser)) throw new AwsError('InvalidParameterValue', 'MasterUsername must start with a letter and contain only alphanumeric characters and underscores.', op);
  if (o.masterUser === 'rdsadmin') throw new AwsError('InvalidParameterValue', 'MasterUsername rdsadmin cannot be used as it is a reserved word used by the engine', op);
  checkPassword(o.password, op, true);
  if (o.dbName !== undefined && !/^[a-zA-Z][a-zA-Z0-9_]{0,62}$/.test(o.dbName)) throw new AwsError('InvalidParameterValue', 'The parameter DBName must begin with a letter and contain only alphanumeric characters.', op);
  const storageType = o.storageType ?? 'gp2';
  if (!['gp2', 'gp3', 'io1', 'io2', 'standard'].includes(storageType)) throw new AwsError('InvalidParameterValue', `Invalid storage type: ${storageType}`, op);
  const storage = o.storage ?? 20;
  checkStorage(storage, storageType, op);
  const g = subnetGroupFor(c, o.subnetGroup, op);
  const sgIds = securityGroupsFor(c, o.sgIds, g.vpcId, op);
  if (o.publicly && !hasInternetRoute(c.aws, g.vpcId)) throw new AwsError('InvalidVPCNetworkStateFault', 'Cannot create a publicly accessible DBInstance. The specified VPC has no internet gateway attached.', op);
  const where = placements(c, g, !!o.multiAz, o.az, op);
  if (o.kmsKey && !o.encrypted) throw new AwsError('InvalidParameterCombination', 'You must specify StorageEncrypted as true when you specify a KmsKeyId.', op);
  const kmsKey = o.encrypted ? storageKey(c, o.kmsKey, op) : undefined;
  const now = c.state.clock;
  const db: DbInstance = {
    id,
    resourceId: 'db-' + newId(c.aws, 'x', 27).slice(3).toUpperCase(),
    arn: dbArn(c, 'db', id),
    cls: o.cls,
    engineVersion: version,
    storage,
    storageType,
    encrypted: !!o.encrypted,
    kmsKey,
    masterUser: o.masterUser,
    dbName: o.dbName,
    subnetGroup: g.name,
    vpcId: g.vpcId,
    sgIds,
    publicly: !!o.publicly,
    publicIp: o.publicly ? allocPublicIp(c.aws) : undefined,
    multiAz: !!o.multiAz,
    ...where,
    backupRetention: o.backupRetention ?? 1,
    deletionProtection: !!o.deletionProtection,
    created: now,
    region: c.region,
    tags: o.tags ?? {},
    machine: '',
    timeline: [
      { at: now, status: 'creating' },
      { at: now + CREATE_MS - BACKUP_MS, status: 'backing-up' },
      { at: now + CREATE_MS, status: 'available' },
    ],
    pending: {},
    billedFrom: now,
  };
  if (db.backupRetention === 0) db.timeline.splice(1, 1);
  db.machine = db.resourceId.toLowerCase();
  r.instances.push(db);
  launchMachine(c, db, o.password!);
  return db;
}

export interface ModifyDbOptions {
  cls?: string;
  storage?: number;
  multiAz?: boolean;
  sgIds?: string[];
  password?: string;
  publicly?: boolean;
  backupRetention?: number;
  deletionProtection?: boolean;
  applyImmediately?: boolean;
}

export function modifyDbInstance(c: Caller, id: string, o: ModifyDbOptions): DbInstance {
  const op = 'ModifyDBInstance';
  authorize(c, 'rds:ModifyDBInstance', op);
  const db = dbOf(c, id, op);
  const now = c.state.clock;
  const st = dbStatus(db, now);
  if (st !== 'available' && st !== 'backing-up') throw new AwsError('InvalidDBInstanceState', `Database instance is not in available state.`, op);
  if (o.cls !== undefined) checkClass(o.cls, db.engineVersion, op);
  if (o.storage !== undefined) {
    checkStorage(o.storage, db.storageType, op);
    if (o.storage < db.storage) throw new AwsError('InvalidParameterCombination', `Invalid storage size for engine name postgres and storage type ${db.storageType}: ${o.storage}`, op);
  }
  checkPassword(o.password, op, false);
  if (o.sgIds) db.sgIds = securityGroupsFor(c, o.sgIds, db.vpcId, op);
  if (o.password !== undefined) {
    const role = c.state.machines?.[db.machine]?.pg?.roles[db.masterUser];
    if (role) role.password = o.password;
  }
  if (o.backupRetention !== undefined) db.backupRetention = o.backupRetention;
  if (o.deletionProtection !== undefined) db.deletionProtection = o.deletionProtection;
  if (o.publicly !== undefined && o.publicly !== db.publicly) {
    if (o.publicly && !hasInternetRoute(c.aws, db.vpcId)) throw new AwsError('InvalidVPCNetworkStateFault', 'Cannot create a publicly accessible DBInstance. The specified VPC has no internet gateway attached.', op);
    db.publicly = o.publicly;
    db.publicIp = o.publicly ? allocPublicIp(c.aws) : undefined;
    const m = c.state.machines?.[db.machine];
    if (m?.machine) m.machine.publicIp = db.publicIp;
    setEndpointDns(c.state, db, true);
  }
  const heavy: DbInstance['pending'] = {};
  if (o.cls !== undefined && o.cls !== db.cls) heavy.cls = o.cls;
  if (o.storage !== undefined && o.storage !== db.storage) heavy.storage = o.storage;
  if (o.multiAz !== undefined && o.multiAz !== db.multiAz) heavy.multiAz = o.multiAz;
  if (!Object.keys(heavy).length) return db;
  if (!o.applyImmediately) {
    db.pending = { ...db.pending, ...heavy };
    db.pendingAt ??= nextWindow(now);
    return db;
  }
  // As on AWS, everything that was waiting is applied with it.
  applyChanges(c.aws, db, { ...db.pending, ...heavy }, now);
  return db;
}

/** The start of the next maintenance window, sun:05:00 UTC. */
function nextWindow(now: number): number {
  const d = new Date(now);
  const at = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + ((7 - d.getUTCDay()) % 7), 5);
  return at > now ? at : at + 7 * 86_400_000;
}

/** Change class, storage or Multi-AZ at `at`: the bill starts afresh and the instance goes through `modifying`. */
function applyChanges(aws: AwsState, db: DbInstance, heavy: DbInstance['pending'], at: number): void {
  let standby: DbInstance['standby'];
  if (heavy.multiAz) {
    const ids = rdsOf(aws).subnetGroups.find((g) => g.name === db.subnetGroup && g.region === db.region)?.subnetIds ?? aws.subnets.filter((x) => x.vpcId === db.vpcId).map((x) => x.id);
    const other = ids.map((sid) => aws.subnets.find((x) => x.id === sid)).find((x) => x && x.az !== db.primary.az);
    if (!other) throw new AwsError('InvalidParameterCombination', 'Cannot convert to a Multi-AZ DB instance with a DB subnet group that covers a single Availability Zone.', 'ModifyDBInstance');
    standby = { subnetId: other.id, az: other.az, ip: freeIp(aws, other.id) };
  }
  closeDbInstance(aws, db, at);
  db.billedFrom = at;
  if (heavy.cls) db.cls = heavy.cls;
  if (heavy.storage) db.storage = heavy.storage;
  if (heavy.multiAz !== undefined) {
    db.standby = standby;
    db.multiAz = heavy.multiAz;
  }
  db.pending = {};
  db.pendingAt = undefined;
  // A storage change goes on optimizing in the background; a class change restarts the database.
  db.timeline.push({ at, status: 'modifying' }, { at: at + (heavy.cls || heavy.multiAz !== undefined ? 240_000 : 60_000), status: heavy.storage && !heavy.cls ? 'storage-optimization' : 'available' });
  if (heavy.storage && !heavy.cls) db.timeline.push({ at: at + 600_000, status: 'available' });
}

/** Fail over to the standby (Multi-AZ): the endpoint now points at the other AZ. */
function failover(state: SimState, db: DbInstance) {
  if (!db.standby) return;
  [db.primary, db.standby] = [db.standby, db.primary];
  const m = state.machines?.[db.machine];
  if (m?.machine) {
    m.machine.ip = db.primary.ip;
    m.hostname = instanceHostname(db.primary.ip);
    const eth = m.net?.interfaces.find((i) => i.name === 'eth0');
    if (eth) eth.ip = db.primary.ip;
  }
  setEndpointDns(state, db, true);
}

export function rebootDbInstance(c: Caller, id: string, forceFailover = false): DbInstance {
  const op = 'RebootDBInstance';
  authorize(c, 'rds:RebootDBInstance', op);
  const db = dbOf(c, id, op);
  if (dbStatus(db, c.state.clock) !== 'available') throw new AwsError('InvalidDBInstanceState', `DBInstance ${db.id} is not in available state.`, op);
  if (forceFailover && !db.multiAz) throw new AwsError('InvalidParameterCombination', `Cannot do a forced failover on DB instance ${db.id} because it is not configured as a Multi-AZ instance.`, op);
  const now = c.state.clock;
  if (forceFailover) failover(c.state, db);
  db.timeline.push({ at: now, status: 'rebooting' }, { at: now + (forceFailover ? 45_000 : 60_000), status: 'available' });
  return db;
}

export function stopDbInstance(c: Caller, id: string): DbInstance {
  const op = 'StopDBInstance';
  authorize(c, 'rds:StopDBInstance', op);
  const db = dbOf(c, id, op);
  const st = dbStatus(db, c.state.clock);
  if (st !== 'available') throw new AwsError('InvalidDBInstanceState', `Instance ${db.id} is not in available state.`, op);
  const now = c.state.clock;
  closeDbInstance(c.aws, db, now);
  db.billedFrom = Number.POSITIVE_INFINITY;
  db.timeline.push({ at: now, status: 'stopping' }, { at: now + 60_000, status: 'stopped' });
  return db;
}

export function startDbInstance(c: Caller, id: string): DbInstance {
  const op = 'StartDBInstance';
  authorize(c, 'rds:StartDBInstance', op);
  const db = dbOf(c, id, op);
  if (dbStatus(db, c.state.clock) !== 'stopped') throw new AwsError('InvalidDBInstanceState', `Instance ${db.id} is not stopped, cannot be started.`, op);
  const now = c.state.clock;
  db.billedFrom = now;
  db.timeline.push({ at: now, status: 'starting' }, { at: now + 180_000, status: 'available' });
  return db;
}

export function deleteDbInstance(c: Caller, id: string, o: { skipFinalSnapshot?: boolean; finalSnapshot?: string }): DbInstance {
  const op = 'DeleteDBInstance';
  authorize(c, 'rds:DeleteDBInstance', op);
  const db = dbOf(c, id, op);
  const now = c.state.clock;
  const st = dbStatus(db, now);
  if (st === 'deleting') throw new AwsError('InvalidDBInstanceState', `Instance ${db.id} is already being deleted.`, op);
  if (db.deletionProtection) throw new AwsError('InvalidParameterCombination', 'Cannot delete protected DB Instance, please disable deletion protection and try again.', op);
  if (!o.skipFinalSnapshot && !o.finalSnapshot) throw new AwsError('InvalidParameterCombination', 'FinalDBSnapshotIdentifier is required unless SkipFinalSnapshot is specified.', op);
  if (o.finalSnapshot) {
    if (st === 'creating') throw new AwsError('InvalidDBInstanceState', 'Instance is currently creating - a final snapshot cannot be taken.', op);
    validIdentifier(o.finalSnapshot, 'FinalDBSnapshotIdentifier', op);
    if (rdsOf(c.aws).snapshots.some((s) => s.id === o.finalSnapshot && s.region === c.region)) throw new AwsError('DBSnapshotAlreadyExists', `Cannot create the snapshot because a snapshot with the identifier ${o.finalSnapshot} already exists.`, op);
    const m = c.state.machines?.[db.machine];
    if (m?.pg) rdsOf(c.aws).snapshots.push(snapshotOf(db, m.pg, o.finalSnapshot, 'manual', now));
  }
  db.timeline.push({ at: now, status: 'deleting' }, { at: now + 240_000, status: 'deleted' });
  closeDbInstance(c.aws, db, now);
  db.billedFrom = Number.POSITIVE_INFINITY;
  // Automated backups go with the instance.
  const r = rdsOf(c.aws);
  r.snapshots = r.snapshots.filter((s) => !(s.type === 'automated' && s.instance === db.id));
  return db;
}

// ------------------------------------------------------------------ snapshots

export function createDbSnapshot(c: Caller, instanceId: string, snapshotId: string, tags: Tags = {}): DbSnapshot {
  const op = 'CreateDBSnapshot';
  authorize(c, 'rds:CreateDBSnapshot', op);
  validIdentifier(snapshotId, 'DBSnapshotIdentifier', op);
  const db = dbOf(c, instanceId, op);
  const r = rdsOf(c.aws);
  if (r.snapshots.some((s) => s.id === snapshotId && s.region === c.region)) throw new AwsError('DBSnapshotAlreadyExists', `Cannot create the snapshot because a snapshot with the identifier ${snapshotId} already exists.`, op);
  const st = dbStatus(db, c.state.clock);
  if (st !== 'available' && st !== 'stopped') throw new AwsError('InvalidDBInstanceState', `Cannot create a snapshot because the database instance ${db.id} is not currently in the available state.`, op);
  const m = c.state.machines?.[db.machine];
  const s = snapshotOf(db, m?.pg ?? clusterOf(m!), snapshotId, 'manual', c.state.clock);
  s.tags = tags;
  r.snapshots.push(s);
  return s;
}

export function deleteDbSnapshot(c: Caller, snapshotId: string): DbSnapshot {
  const op = 'DeleteDBSnapshot';
  authorize(c, 'rds:DeleteDBSnapshot', op);
  const s = snapshotByName(c, snapshotId, op);
  if (s.type === 'automated') throw new AwsError('InvalidDBSnapshotState', 'Only manual snapshots may be deleted.', op);
  const r = rdsOf(c.aws);
  r.snapshots.splice(r.snapshots.indexOf(s), 1);
  closeDbSnapshot(c.aws, s, c.state.clock);
  return s;
}

/** The AWS managed key aws/rds, as shown when no other key was chosen. */
const defaultKey = (region: string) => `arn:aws:kms:${region}:${ACCOUNT}:key/5f1c2a4e-9b7d-4c3a-8e21-6d0f4b2a9c17`;

/** The key for encrypted storage: it must exist, be enabled and be usable by the caller. */
function storageKey(c: Caller, ref: string | undefined, op: string): string | undefined {
  // The managed key exists from its first use, so naming its alias is as good as naming no key.
  const key = ref && ref !== 'alias/aws/rds' ? findKey(c.aws, ref, c.region, c.state.clock) : managedKey(c, 'rds');
  try {
    if (!key) throw new AwsError('NotFoundException', '', op);
    useKey(c, key, 'kms:CreateGrant', op, '', `rds.${c.region}.amazonaws.com`);
  } catch (e) {
    if (e instanceof AwsError) throw new AwsError('KMSKeyNotAccessibleFault', `The specified KMS key [${ref}] does not exist, is not enabled or you do not have permissions to access it.`, op);
    throw e;
  }
  return key.arn;
}

/** Copy a snapshot; with a KMS key the copy is encrypted (the way to encrypt a database that wasn't). */
export function copyDbSnapshot(c: Caller, source: string, target: string, o: { kmsKey?: string; copyTags?: boolean; tags?: Tags } = {}): DbSnapshot {
  const op = 'CopyDBSnapshot';
  authorize(c, 'rds:CopyDBSnapshot', op);
  const name = source.startsWith('arn:') ? source.split(':snapshot:')[1] ?? source : source;
  const s = snapshotByName(c, name, op);
  validIdentifier(target, 'TargetDBSnapshotIdentifier', op);
  const r = rdsOf(c.aws);
  if (r.snapshots.some((x) => x.id === target && x.region === c.region)) throw new AwsError('DBSnapshotAlreadyExists', `Cannot create the snapshot because a snapshot with the identifier ${target} already exists.`, op);
  if (snapshotStatus(s, c.state.clock) !== 'available') throw new AwsError('InvalidDBSnapshotState', `Snapshot ${s.id} is not available.`, op);
  const kmsKey = o.kmsKey ? storageKey(c, o.kmsKey, op) : s.kmsKey;
  const copy: DbSnapshot = { ...structuredClone(s), id: target, arn: dbArn(c, 'snapshot', target), type: 'manual', created: c.state.clock, encrypted: s.encrypted || !!kmsKey, kmsKey, tags: o.tags && Object.keys(o.tags).length ? o.tags : o.copyTags ? { ...s.tags } : {} };
  r.snapshots.push(copy);
  return copy;
}

export function restoreFromSnapshot(c: Caller, id: string, snapshotId: string, o: Omit<CreateDbOptions, 'id' | 'cls' | 'masterUser' | 'password'> & { cls?: string }): DbInstance {
  const op = 'RestoreDBInstanceFromDBSnapshot';
  authorize(c, 'rds:RestoreDBInstanceFromDBSnapshot', op);
  const s = snapshotByName(c, snapshotId, op);
  if (snapshotStatus(s, c.state.clock) !== 'available') throw new AwsError('InvalidDBSnapshotState', `Snapshot ${s.id} is not available.`, op);
  validIdentifier(id, 'DBInstanceIdentifier', op);
  const r = rdsOf(c.aws);
  if (r.instances.some((d) => d.id === id.toLowerCase() && d.region === c.region)) throw new AwsError('DBInstanceAlreadyExists', 'DB instance already exists', op);
  const cls = o.cls ?? 'db.t3.micro';
  checkClass(cls, s.engineVersion, op);
  const g = subnetGroupFor(c, o.subnetGroup, op);
  const sgIds = securityGroupsFor(c, o.sgIds, g.vpcId, op);
  if (o.publicly && !hasInternetRoute(c.aws, g.vpcId)) throw new AwsError('InvalidVPCNetworkStateFault', 'Cannot create a publicly accessible DBInstance. The specified VPC has no internet gateway attached.', op);
  const where = placements(c, g, !!o.multiAz, o.az, op);
  const now = c.state.clock;
  const db: DbInstance = {
    id: id.toLowerCase(),
    resourceId: 'db-' + newId(c.aws, 'x', 27).slice(3).toUpperCase(),
    arn: dbArn(c, 'db', id.toLowerCase()),
    cls,
    engineVersion: s.engineVersion,
    storage: s.storage,
    storageType: o.storageType ?? 'gp2',
    encrypted: s.encrypted,
    kmsKey: s.kmsKey,
    masterUser: s.masterUser,
    dbName: s.dbName,
    subnetGroup: g.name,
    vpcId: g.vpcId,
    sgIds,
    publicly: !!o.publicly,
    publicIp: o.publicly ? allocPublicIp(c.aws) : undefined,
    multiAz: !!o.multiAz,
    ...where,
    backupRetention: 1,
    deletionProtection: !!o.deletionProtection,
    created: now,
    region: c.region,
    tags: o.tags ?? {},
    machine: '',
    timeline: [
      { at: now, status: 'creating' },
      { at: now + CREATE_MS - BACKUP_MS, status: 'backing-up' },
      { at: now + CREATE_MS, status: 'available' },
    ],
    pending: {},
    billedFrom: now,
  };
  db.machine = db.resourceId.toLowerCase();
  r.instances.push(db);
  launchMachine(c, db, '', s.data);
  return db;
}

// ------------------------------------------------------------------ API shapes

export function subnetGroupShape(aws: AwsState, g: DbSubnetGroup) {
  return {
    DBSubnetGroupName: g.name,
    DBSubnetGroupDescription: g.description,
    VpcId: g.vpcId,
    SubnetGroupStatus: 'Complete',
    Subnets: g.subnetIds.map((id) => ({ SubnetIdentifier: id, SubnetAvailabilityZone: { Name: aws.subnets.find((s) => s.id === id)?.az ?? '' }, SubnetOutpost: {}, SubnetStatus: 'Active' })),
    DBSubnetGroupArn: `arn:aws:rds:${g.region}:${ACCOUNT}:subgrp:${g.name}`,
    SupportedNetworkTypes: ['IPV4'],
  };
}

const major = (v: string) => v.split('.')[0];

export function dbShape(state: SimState, aws: AwsState, db: DbInstance) {
  const now = state.clock;
  const status = dbStatus(db, now);
  const g = rdsOf(aws).subnetGroups.find((x) => x.name === db.subnetGroup && x.region === db.region);
  const pending: Record<string, unknown> = {};
  if (db.pending.cls) pending.DBInstanceClass = db.pending.cls;
  if (db.pending.storage) pending.AllocatedStorage = db.pending.storage;
  if (db.pending.multiAz !== undefined) pending.MultiAZ = db.pending.multiAz;
  return {
    DBInstanceIdentifier: db.id,
    DBInstanceClass: db.cls,
    Engine: 'postgres',
    DBInstanceStatus: status,
    MasterUsername: db.masterUser,
    ...(db.dbName ? { DBName: db.dbName } : {}),
    ...(status === 'creating' ? {} : { Endpoint: { Address: endpointOf(db), Port: 5432, HostedZoneId: RDS_HOSTED_ZONE } }),
    AllocatedStorage: db.storage,
    ...(status === 'creating' ? {} : { InstanceCreateTime: at(db.created + 240_000) }),
    PreferredBackupWindow: '03:06-03:36',
    BackupRetentionPeriod: db.backupRetention,
    DBSecurityGroups: [],
    VpcSecurityGroups: db.sgIds.map((id) => ({ VpcSecurityGroupId: id, Status: 'active' })),
    DBParameterGroups: [{ DBParameterGroupName: `default.postgres${major(db.engineVersion)}`, ParameterApplyStatus: 'in-sync' }],
    AvailabilityZone: db.primary.az,
    DBSubnetGroup: g ? { DBSubnetGroupName: g.name, DBSubnetGroupDescription: g.description, VpcId: g.vpcId, SubnetGroupStatus: 'Complete', Subnets: subnetGroupShape(aws, g).Subnets } : undefined,
    PreferredMaintenanceWindow: 'sun:05:00-sun:05:30',
    PendingModifiedValues: pending,
    MultiAZ: db.multiAz,
    EngineVersion: db.engineVersion,
    AutoMinorVersionUpgrade: true,
    ReadReplicaDBInstanceIdentifiers: [],
    LicenseModel: 'postgresql-license',
    OptionGroupMemberships: [{ OptionGroupName: `default:postgres-${major(db.engineVersion)}`, Status: 'in-sync' }],
    ...(db.standby ? { SecondaryAvailabilityZone: db.standby.az } : {}),
    PubliclyAccessible: db.publicly,
    StorageType: db.storageType,
    DbInstancePort: 0,
    StorageEncrypted: db.encrypted,
    ...(db.encrypted ? { KmsKeyId: db.kmsKey ?? defaultKey(db.region) } : {}),
    DbiResourceId: db.resourceId,
    CACertificateIdentifier: 'rds-ca-rsa2048-g1',
    CopyTagsToSnapshot: false,
    DBInstanceArn: db.arn,
    IAMDatabaseAuthenticationEnabled: false,
    PerformanceInsightsEnabled: false,
    DeletionProtection: db.deletionProtection,
    TagList: Object.entries(db.tags).map(([Key, Value]) => ({ Key, Value })),
    BackupTarget: 'region',
    NetworkType: 'IPV4',
  };
}

export function snapshotShape(state: SimState, s: DbSnapshot) {
  const status = snapshotStatus(s, state.clock);
  return {
    DBSnapshotIdentifier: s.id,
    DBInstanceIdentifier: s.instance,
    SnapshotCreateTime: at(s.created),
    Engine: 'postgres',
    AllocatedStorage: s.storage,
    Status: status,
    Port: 5432,
    AvailabilityZone: s.az,
    VpcId: s.vpcId,
    InstanceCreateTime: at(s.created),
    MasterUsername: s.masterUser,
    EngineVersion: s.engineVersion,
    LicenseModel: 'postgresql-license',
    SnapshotType: s.type,
    OptionGroupName: `default:postgres-${major(s.engineVersion)}`,
    PercentProgress: status === 'available' ? 100 : 0,
    StorageType: 'gp2',
    Encrypted: s.encrypted,
    ...(s.encrypted ? { KmsKeyId: s.kmsKey ?? defaultKey(s.region) } : {}),
    DBSnapshotArn: s.arn,
    IAMDatabaseAuthenticationEnabled: false,
    ProcessorFeatures: [],
    DbiResourceId: s.instance,
    TagList: Object.entries(s.tags).map(([Key, Value]) => ({ Key, Value })),
    SnapshotTarget: 'region',
  };
}

/** Read a file on the DB machine (tests). */
export function dbMachineFile(state: SimState, db: DbInstance, path: string): string | null {
  const m = state.machines?.[db.machine];
  if (!m) return null;
  try {
    return new Vfs(m.fs, { name: 'root', groups: ['root'] }).readFile(path);
  } catch {
    return null;
  }
}
