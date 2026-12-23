/** Amazon RDS resources (aws_db_subnet_group, aws_db_instance) on the mock account the `aws rds` CLI uses. */
import * as rds from '../aws/rds';
import { awsCall, b, diffTags, ProviderError, TAGS, tagsOf } from './kit';
import type { Attrs, ProviderCtx, ResourceType } from './kit';

const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);
const num = (v: unknown): number | undefined => (v === undefined || v === null ? undefined : Number(v));
const str = (v: unknown): string | undefined => (v === undefined || v === null || v === '' ? undefined : String(v));

// ------------------------------------------------------------------ subnet group

const subnetGroup: ResourceType = {
  label: 'RDS DB Subnet Group',
  schema: {
    name: { type: 'string', optional: true, computed: true, forceNew: true },
    description: { type: 'string', optional: true, default: 'Managed by Terraform', forceNew: true },
    subnet_ids: { type: 'set', required: true, forceNew: true },
    id: { type: 'string', computed: true },
    arn: { type: 'string', computed: true },
    vpc_id: { type: 'string', computed: true },
    supported_network_types: { type: 'set', computed: true },
    ...TAGS,
  },
  create(p, cfg) {
    const c = p.aws();
    const name = str(cfg.name) ?? `terraform-${String(p.seed).padStart(26, '0').slice(0, 26)}`;
    awsCall('creating RDS DB Subnet Group', 'RDS', 'CreateDBSubnetGroup', () => rds.createSubnetGroup(c, name, String(cfg.description ?? 'Managed by Terraform'), strs(cfg.subnet_ids), tagsOf(p, cfg)));
    return { ...this.read(p, { id: name.toLowerCase() })!, tags: cfg.tags ?? null };
  },
  read(p, prior) {
    const c = p.aws();
    const g = rds.rdsOf(c.aws).subnetGroups.find((x) => x.name === prior.id && x.region === c.region);
    if (!g) return null;
    return { name: g.name, description: g.description, subnet_ids: [...g.subnetIds].sort(), id: g.name, arn: `arn:aws:rds:${g.region}:${c.aws.account}:subgrp:${g.name}`, vpc_id: g.vpcId, supported_network_types: ['IPV4'], tags: diffTags(null, g.tags, p), tags_all: g.tags };
  },
  update(p, prior, cfg) {
    const g = rds.rdsOf(p.aws().aws).subnetGroups.find((x) => x.name === prior.id)!;
    g.tags = tagsOf(p, cfg);
    return { ...this.read(p, prior)!, tags: cfg.tags ?? null };
  },
  delete(p, prior) {
    awsCall(`deleting RDS DB Subnet Group (${prior.id})`, 'RDS', 'DeleteDBSubnetGroup', () => rds.deleteSubnetGroup(p.aws(), String(prior.id)));
  },
};

// ------------------------------------------------------------------ DB instance

/** Move the clock on until the instance's timeline settles (the provider waits for "available"). */
function waitAvailable(p: ProviderCtx, db: rds.DbInstance) {
  const c = p.aws();
  const last = db.timeline[db.timeline.length - 1];
  if (last && last.status === 'available') c.state.clock = Math.max(c.state.clock, last.at);
}

const dbInstance: ResourceType = {
  label: 'RDS DB Instance',
  schema: {
    identifier: { type: 'string', optional: true, computed: true, forceNew: true },
    engine: { type: 'string', optional: true, computed: true, forceNew: true },
    engine_version: { type: 'string', optional: true, computed: true },
    instance_class: { type: 'string', required: true },
    allocated_storage: { type: 'number', optional: true, computed: true },
    storage_type: { type: 'string', optional: true, computed: true },
    storage_encrypted: { type: 'bool', optional: true, default: false, forceNew: true },
    kms_key_id: { type: 'string', optional: true, computed: true, forceNew: true },
    username: { type: 'string', optional: true, computed: true, forceNew: true },
    password: { type: 'string', optional: true, sensitive: true },
    db_name: { type: 'string', optional: true, computed: true, forceNew: true },
    db_subnet_group_name: { type: 'string', optional: true, computed: true, forceNew: true },
    vpc_security_group_ids: { type: 'set', optional: true, computed: true },
    publicly_accessible: { type: 'bool', optional: true, default: false },
    multi_az: { type: 'bool', optional: true, computed: true },
    availability_zone: { type: 'string', optional: true, computed: true, forceNew: true },
    backup_retention_period: { type: 'number', optional: true, computed: true },
    deletion_protection: { type: 'bool', optional: true, default: false },
    skip_final_snapshot: { type: 'bool', optional: true, default: false },
    final_snapshot_identifier: { type: 'string', optional: true },
    snapshot_identifier: { type: 'string', optional: true, forceNew: true },
    apply_immediately: { type: 'bool', optional: true },
    id: { type: 'string', computed: true },
    arn: { type: 'string', computed: true },
    address: { type: 'string', computed: true },
    endpoint: { type: 'string', computed: true },
    port: { type: 'number', optional: true, computed: true },
    hosted_zone_id: { type: 'string', computed: true },
    resource_id: { type: 'string', computed: true },
    status: { type: 'string', computed: true },
    engine_version_actual: { type: 'string', computed: true },
    ...TAGS,
  },
  createSeconds: 300,
  create(p, cfg) {
    const c = p.aws();
    const id = str(cfg.identifier) ?? `terraform-${String(p.seed).padStart(26, '0').slice(0, 26)}`;
    if (cfg.port !== undefined && cfg.port !== null && Number(cfg.port) !== 5432) throw new ProviderError('creating RDS DB Instance: opsipelago: a port other than 5432 is not simulated');
    const common = {
      subnetGroup: str(cfg.db_subnet_group_name),
      sgIds: strs(cfg.vpc_security_group_ids),
      publicly: b(cfg.publicly_accessible),
      multiAz: b(cfg.multi_az),
      az: str(cfg.availability_zone),
      deletionProtection: b(cfg.deletion_protection),
      tags: tagsOf(p, cfg),
    };
    const db = str(cfg.snapshot_identifier)
      ? awsCall(`creating RDS DB Instance (restore from snapshot) (${id})`, 'RDS', 'RestoreDBInstanceFromDBSnapshot', () => rds.restoreFromSnapshot(c, id, String(cfg.snapshot_identifier), { ...common, cls: String(cfg.instance_class) }))
      : awsCall(`creating RDS DB Instance (${id})`, 'RDS', 'CreateDBInstance', () =>
          rds.createDbInstance(c, {
            ...common,
            id,
            cls: String(cfg.instance_class),
            engine: str(cfg.engine),
            engineVersion: str(cfg.engine_version),
            storage: num(cfg.allocated_storage),
            storageType: str(cfg.storage_type),
            encrypted: b(cfg.storage_encrypted),
            kmsKey: str(cfg.kms_key_id),
            masterUser: str(cfg.username),
            password: str(cfg.password),
            dbName: str(cfg.db_name),
            backupRetention: num(cfg.backup_retention_period),
          }),
        );
    waitAvailable(p, db);
    return { ...this.read(p, { identifier: db.id })!, ...keep(cfg) };
  },
  read(p, prior) {
    const c = p.aws();
    rds.tidyRds(c.state, c.aws);
    const db = rds.rdsOf(c.aws).instances.find((d) => d.id === prior.identifier && d.region === c.region);
    if (!db || rds.dbStatus(db, c.state.clock) === 'deleting') return null;
    const address = rds.endpointOf(db);
    return {
      identifier: db.id,
      engine: 'postgres',
      engine_version: prior.engine_version ?? db.engineVersion,
      engine_version_actual: db.engineVersion,
      instance_class: db.cls,
      allocated_storage: db.storage,
      storage_type: db.storageType,
      storage_encrypted: db.encrypted,
      kms_key_id: rds.dbShape(c.state, c.aws, db).KmsKeyId ?? '',
      username: db.masterUser,
      password: prior.password ?? null,
      db_name: db.dbName ?? null,
      db_subnet_group_name: db.subnetGroup,
      vpc_security_group_ids: [...db.sgIds].sort(),
      publicly_accessible: db.publicly,
      multi_az: db.multiAz,
      availability_zone: db.primary.az,
      backup_retention_period: db.backupRetention,
      deletion_protection: db.deletionProtection,
      skip_final_snapshot: prior.skip_final_snapshot ?? false,
      final_snapshot_identifier: prior.final_snapshot_identifier ?? null,
      snapshot_identifier: prior.snapshot_identifier ?? null,
      apply_immediately: prior.apply_immediately ?? null,
      id: db.resourceId,
      arn: db.arn,
      address,
      endpoint: `${address}:5432`,
      port: 5432,
      hosted_zone_id: rds.RDS_HOSTED_ZONE,
      resource_id: db.resourceId,
      status: rds.dbStatus(db, c.state.clock),
      tags: diffTags(null, db.tags, p),
      tags_all: db.tags,
    };
  },
  update(p, prior, cfg) {
    const c = p.aws();
    const id = String(prior.identifier);
    const db = awsCall(`updating RDS DB Instance (${id})`, 'RDS', 'ModifyDBInstance', () =>
      rds.modifyDbInstance(c, id, {
        cls: cfg.instance_class !== prior.instance_class ? String(cfg.instance_class) : undefined,
        storage: cfg.allocated_storage !== undefined && cfg.allocated_storage !== null && cfg.allocated_storage !== prior.allocated_storage ? Number(cfg.allocated_storage) : undefined,
        multiAz: cfg.multi_az !== undefined && cfg.multi_az !== null && b(cfg.multi_az) !== b(prior.multi_az) ? b(cfg.multi_az) : undefined,
        sgIds: strs(cfg.vpc_security_group_ids).length && JSON.stringify(strs(cfg.vpc_security_group_ids).sort()) !== JSON.stringify(strs(prior.vpc_security_group_ids).sort()) ? strs(cfg.vpc_security_group_ids) : undefined,
        password: cfg.password !== prior.password ? str(cfg.password) : undefined,
        publicly: b(cfg.publicly_accessible) !== b(prior.publicly_accessible) ? b(cfg.publicly_accessible) : undefined,
        backupRetention: cfg.backup_retention_period !== undefined && cfg.backup_retention_period !== null && cfg.backup_retention_period !== prior.backup_retention_period ? Number(cfg.backup_retention_period) : undefined,
        deletionProtection: b(cfg.deletion_protection) !== b(prior.deletion_protection) ? b(cfg.deletion_protection) : undefined,
        applyImmediately: b(cfg.apply_immediately),
      }),
    );
    db.tags = tagsOf(p, cfg);
    waitAvailable(p, db);
    return { ...this.read(p, prior)!, ...keep(cfg) };
  },
  delete(p, prior) {
    const c = p.aws();
    const id = String(prior.identifier);
    const skip = b(prior.skip_final_snapshot);
    const final = str(prior.final_snapshot_identifier);
    if (!skip && !final) throw new ProviderError(`deleting RDS DB Instance (${id}): final_snapshot_identifier is required when skip_final_snapshot is false`);
    const db = awsCall(`deleting RDS DB Instance (${id})`, 'RDS', 'DeleteDBInstance', () => rds.deleteDbInstance(c, id, { skipFinalSnapshot: skip, finalSnapshot: skip ? undefined : final }));
    // The provider waits until the instance is gone.
    const gone = db.timeline[db.timeline.length - 1];
    c.state.clock = Math.max(c.state.clock, gone.at);
    rds.tidyRds(c.state, c.aws);
  },
};

/** Arguments that live only in the configuration (Terraform keeps them in state as written). */
function keep(cfg: Attrs): Attrs {
  return {
    password: cfg.password ?? null,
    skip_final_snapshot: b(cfg.skip_final_snapshot),
    final_snapshot_identifier: cfg.final_snapshot_identifier ?? null,
    snapshot_identifier: cfg.snapshot_identifier ?? null,
    apply_immediately: cfg.apply_immediately ?? null,
    ...(cfg.engine_version ? { engine_version: cfg.engine_version } : {}),
    tags: cfg.tags ?? null,
  };
}

export const AWS_RDS: Record<string, ResourceType> = {
  aws_db_subnet_group: subnetGroup,
  aws_db_instance: dbInstance,
};
