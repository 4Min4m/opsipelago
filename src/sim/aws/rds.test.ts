import { describe, expect, it } from 'vitest';
import { cloud, q } from './testkit';
import { monthlyRunRate } from './costs';
import { evaluateInfra } from '../../game/infraChecks';
import { evaluatePlatform } from '../../game/platformChecks';

const AMI = 'ami-04b70fa74e45c3917';

/** The default VPC, a `db` security group and an `app` subnet group over its two subnets. */
function base() {
  const t = cloud();
  const vpc = q(t, `aws ec2 describe-vpcs --query 'Vpcs[0].VpcId' --output text`);
  const subnets = q(t, `aws ec2 describe-subnets --query 'Subnets[].SubnetId' --output text`).split(/\s+/);
  const dbSg = q(t, `aws ec2 create-security-group --group-name db --description db --vpc-id ${vpc} --query GroupId --output text`);
  t.setup(`aws rds create-db-subnet-group --db-subnet-group-name app --db-subnet-group-description "app db" --subnet-ids ${subnets.join(' ')}`);
  return { t, vpc, subnets, dbSg };
}

const CREATE = (sg: string, extra = '') => `aws rds create-db-instance --db-instance-identifier shop --db-instance-class db.t3.micro --engine postgres --master-username app --master-user-password S3cret-pass --allocated-storage 20 --db-subnet-group-name app --vpc-security-group-ids ${sg} --db-name shop ${extra}`;
const status = (t: ReturnType<typeof cloud>, id = 'shop') => q(t, `aws rds describe-db-instances --db-instance-identifier ${id} --query 'DBInstances[0].DBInstanceStatus' --output text`);
const endpoint = (t: ReturnType<typeof cloud>, id = 'shop') => q(t, `aws rds describe-db-instances --db-instance-identifier ${id} --query 'DBInstances[0].Endpoint.Address' --output text`);
const psql = (t: ReturnType<typeof cloud>, host: string, sql: string, pw = 'S3cret-pass') => t.run(`PGPASSWORD=${pw} psql -h ${host} -U app -d shop -tAc "${sql}"`);

describe('rds: subnet groups', () => {
  it('needs subnets in two Availability Zones, and is refused while in use', () => {
    const { t, subnets, dbSg } = base();
    const err = (cmd: string) => t.run(cmd).err.trim();
    expect(err(`aws rds create-db-subnet-group --db-subnet-group-name one --db-subnet-group-description x --subnet-ids ${subnets[0]}`)).toBe("An error occurred (DBSubnetGroupDoesNotCoverEnoughAZs) when calling the CreateDBSubnetGroup operation: The DB subnet group doesn't meet Availability Zone (AZ) coverage requirement. Current AZ coverage: us-east-1a. Add subnets to cover at least 2 AZs.");
    expect(err(`aws rds create-db-subnet-group --db-subnet-group-name APP --db-subnet-group-description x --subnet-ids ${subnets.join(' ')}`)).toContain('(DBSubnetGroupAlreadyExists)');
    expect(err('aws rds create-db-subnet-group --db-subnet-group-name x --db-subnet-group-description x --subnet-ids subnet-0123')).toContain("(InvalidSubnet) when calling the CreateDBSubnetGroup operation: The following subnets don't exist: [subnet-0123]");
    expect(q(t, `aws rds describe-db-subnet-groups --query 'DBSubnetGroups[0].[DBSubnetGroupName,SubnetGroupStatus,length(Subnets)]' --output text`)).toBe('app\tComplete\t2');
    t.setup(CREATE(dbSg));
    expect(err('aws rds delete-db-subnet-group --db-subnet-group-name app')).toBe("An error occurred (InvalidDBSubnetGroupStateFault) when calling the DeleteDBSubnetGroup operation: Cannot delete the subnet group 'app' because at least one database instance: shop is still using it.");
    expect(err('aws rds describe-db-subnet-groups --db-subnet-group-name nope')).toBe("An error occurred (DBSubnetGroupNotFoundFault) when calling the DescribeDBSubnetGroups operation: DB Subnet group 'nope' not found.");
  });
});

describe('rds: DB instances', () => {
  it('creates in about five minutes; the endpoint appears after "creating"', () => {
    const { t, dbSg } = base();
    expect(q(t, `${CREATE(dbSg)} --query 'DBInstance.[DBInstanceStatus,Endpoint.Address]' --output text`)).toBe('creating\tNone');
    t.setup('sleep 250');
    expect(status(t)).toBe('backing-up');
    expect(endpoint(t)).toBe('shop.c8xk2p4hq9vz.us-east-1.rds.amazonaws.com');
    const before = t.state.clock;
    t.setup('aws rds wait db-instance-available --db-instance-identifier shop');
    expect(status(t)).toBe('available');
    expect(t.state.clock - before).toBeLessThanOrEqual(90_000);
    expect(q(t, `aws rds describe-db-instances --query 'DBInstances[0].[Engine,EngineVersion,MasterUsername,DBName,MultiAZ,PubliclyAccessible,DBSubnetGroup.DBSubnetGroupName]' --output text`)).toBe('postgres\t16.4\tapp\tshop\tFalse\tFalse\tapp');
    // The first automated backup.
    expect(q(t, `aws rds describe-db-snapshots --db-instance-identifier shop --query 'DBSnapshots[].SnapshotType' --output text`)).toBe('automated');
  });

  it('rejects what RDS rejects', () => {
    const { t, dbSg, vpc } = base();
    const err = (cmd: string) => t.run(cmd).err.trim();
    expect(err(CREATE(dbSg).replace('postgres', 'mysql'))).toContain('opsipelago: the mysql engine is not simulated');
    expect(err(CREATE(dbSg).replace('db.t3.micro', 'db.x9.huge'))).toContain('(InvalidParameterCombination) when calling the CreateDBInstance operation: RDS does not support creating a DB instance with the following combination: DBInstanceClass=db.x9.huge');
    expect(err(CREATE(dbSg).replace('S3cret-pass', 'short'))).toContain('is not a valid password because it is shorter than 8 characters');
    expect(err(CREATE(dbSg).replace('S3cret-pass', "'p@ssword1'"))).toContain("Only printable ASCII characters besides '/', '@', '\"', ' ' may be used.");
    expect(err(CREATE(dbSg).replace('--master-username app', '--master-username rdsadmin'))).toContain('MasterUsername rdsadmin cannot be used as it is a reserved word used by the engine');
    expect(err(CREATE(dbSg).replace('--allocated-storage 20', '--allocated-storage 10'))).toContain('Invalid storage size for engine name postgres and storage type gp2: 10');
    expect(err(CREATE(dbSg).replace('shop', '1shop'))).toContain('The parameter DBInstanceIdentifier is not a valid identifier');
    expect(err(CREATE(dbSg, '--engine-version 9.6'))).toContain('Cannot find version 9.6 for postgres');
    const other = q(t, `aws ec2 create-vpc --cidr-block 10.20.0.0/16 --query Vpc.VpcId --output text`);
    const sg2 = q(t, `aws ec2 create-security-group --group-name x --description x --vpc-id ${other} --query GroupId --output text`);
    expect(err(CREATE(sg2))).toContain(`The DB instance and EC2 security group are in different VPCs. The DB instance is in ${vpc} and the EC2 security group is in ${other}`);
    t.setup(CREATE(dbSg));
    expect(err(CREATE(dbSg))).toBe('An error occurred (DBInstanceAlreadyExists) when calling the CreateDBInstance operation: DB instance already exists');
    expect(err('aws rds describe-db-instances --db-instance-identifier nope')).toBe('An error occurred (DBInstanceNotFound) when calling the DescribeDBInstances operation: DBInstance nope not found.');
    expect(t.run('aws rds describe-db-instances --region').code).toBe(252);
  });

  it('cannot be public in a VPC without an internet gateway', () => {
    const { t } = base();
    const vpc = q(t, `aws ec2 create-vpc --cidr-block 10.20.0.0/16 --query Vpc.VpcId --output text`);
    const a = q(t, `aws ec2 create-subnet --vpc-id ${vpc} --cidr-block 10.20.1.0/24 --availability-zone us-east-1a --query Subnet.SubnetId --output text`);
    const b = q(t, `aws ec2 create-subnet --vpc-id ${vpc} --cidr-block 10.20.2.0/24 --availability-zone us-east-1b --query Subnet.SubnetId --output text`);
    t.setup(`aws rds create-db-subnet-group --db-subnet-group-name private --db-subnet-group-description p --subnet-ids ${a} ${b}`);
    const r = t.run('aws rds create-db-instance --db-instance-identifier x --db-instance-class db.t3.micro --engine postgres --master-username app --master-user-password S3cret-pass --db-subnet-group-name private --publicly-accessible');
    expect(r.err.trim()).toBe('An error occurred (InvalidVPCNetworkStateFault) when calling the CreateDBInstance operation: Cannot create a publicly accessible DBInstance. The specified VPC has no internet gateway attached.');
  });

  it('is reached through its security group: from the workstation when public, from instances by private IP', () => {
    const { t, dbSg } = base();
    t.setup(CREATE(dbSg, '--publicly-accessible'), 'aws rds wait db-instance-available --db-instance-identifier shop');
    const host = endpoint(t);
    let r = psql(t, host, 'select 1');
    expect(r.err).toContain(`connection to server at "${host}" (`);
    expect(r.err).toContain('port 5432 failed: Connection timed out');
    t.setup(`aws ec2 authorize-security-group-ingress --group-id ${dbSg} --protocol tcp --port 5432 --cidr 203.0.113.10/32`);
    expect(psql(t, host, 'select current_user').out.trim()).toBe('app');
    expect(psql(t, host, 'select version()').out.trim()).toBe('PostgreSQL 16.4 on x86_64-pc-linux-gnu, compiled by gcc (GCC) 12.4.0, 64-bit');
    r = psql(t, host, 'select 1', 'wrong-pass');
    expect(r.err).toContain('FATAL:  password authentication failed for user "app"');
    // The master user is not a superuser; rdsadmin is.
    const du = t.run(`PGPASSWORD=S3cret-pass psql -h ${host} -U app -d shop -c '\\du'`).out;
    expect(du).toMatch(/ app +\| Create role, Create DB\n/);
    expect(du).toMatch(/ rdsadmin +\| Superuser/);
    // No SSH into a managed database, even with port 22 open.
    t.setup(`aws ec2 authorize-security-group-ingress --group-id ${dbSg} --protocol tcp --port 22 --cidr 0.0.0.0/0`);
    expect(t.run(`ssh -o ConnectTimeout=5 ubuntu@${host} true`).err).toContain('Connection timed out');

    // From an instance in the VPC: allowed by source security group.
    const appSg = q(t, 'aws ec2 create-security-group --group-name app --description app --query GroupId --output text');
    const ip = q(t, `aws ec2 run-instances --image-id ${AMI} --instance-type t3.micro --security-group-ids ${appSg} --query 'Instances[0].PrivateIpAddress' --output text`);
    const check = { type: 'pgConnect' as const, host, db: 'shop', user: 'app', password: 'S3cret-pass', from: ip };
    expect(evaluatePlatform(check, t.state)).toBe(false);
    t.setup(`aws ec2 authorize-security-group-ingress --group-id ${dbSg} --protocol tcp --port 5432 --source-group ${appSg}`);
    expect(evaluatePlatform(check, t.state)).toBe(true);
    expect(evaluatePlatform({ type: 'pgQuery', host, db: 'shop', sql: 'select current_database()', expect: 'shop' }, t.state)).toBe(true);
  });

  it('a private instance resolves to its private address and is not reachable from the workstation', () => {
    const { t, dbSg } = base();
    t.setup(CREATE(dbSg), `aws ec2 authorize-security-group-ingress --group-id ${dbSg} --protocol tcp --port 5432 --cidr 0.0.0.0/0`, 'aws rds wait db-instance-available --db-instance-identifier shop');
    const host = endpoint(t);
    expect(t.run(`dig +short ${host}`).out.trim()).toMatch(/^172\.31\./);
    expect(psql(t, host, 'select 1').err).toContain('Connection timed out');
  });

  it('applies pending changes when the Sunday maintenance window opens', () => {
    const { t, dbSg } = base();
    t.setup(CREATE(dbSg), 'aws rds wait db-instance-available --db-instance-identifier shop', 'aws rds modify-db-instance --db-instance-identifier shop --db-instance-class db.t3.small --multi-az');
    const show = () => q(t, `aws rds describe-db-instances --query 'DBInstances[0].[DBInstanceClass,MultiAZ,length(keys(PendingModifiedValues))]' --output text`);
    const now = new Date(t.state.clock);
    let window = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + ((7 - now.getUTCDay()) % 7), 5);
    if (window <= t.state.clock) window += 7 * 86_400_000;
    t.run(`sleep ${Math.floor((window - t.state.clock) / 1000) - 60}`);
    expect(show()).toBe('db.t3.micro\tFalse\t2');
    t.run('sleep 90');
    expect(show()).toBe('db.t3.small\tTrue\t0');
    expect(status(t)).toBe('modifying');
    t.run('sleep 300');
    expect(status(t)).toBe('available');
  });

  it('modifies now or in the maintenance window; reboots; fails over to the standby', () => {
    const { t, dbSg } = base();
    t.setup(CREATE(dbSg, '--publicly-accessible'), `aws ec2 authorize-security-group-ingress --group-id ${dbSg} --protocol tcp --port 5432 --cidr 203.0.113.10/32`, 'aws rds wait db-instance-available --db-instance-identifier shop');
    expect(q(t, `aws rds modify-db-instance --db-instance-identifier shop --db-instance-class db.t3.small --query 'DBInstance.PendingModifiedValues.DBInstanceClass' --output text`)).toBe('db.t3.small');
    expect(q(t, `aws rds describe-db-instances --query 'DBInstances[0].[DBInstanceClass,DBInstanceStatus]' --output text`)).toBe('db.t3.micro\tavailable');
    // A Single-AZ instance is down while its class changes.
    t.setup('aws rds modify-db-instance --db-instance-identifier shop --db-instance-class db.t3.small --apply-immediately');
    expect(status(t)).toBe('modifying');
    expect(psql(t, endpoint(t), 'select 1').err).toContain('Connection timed out');
    t.setup('aws rds wait db-instance-available --db-instance-identifier shop');
    expect(q(t, `aws rds describe-db-instances --query 'DBInstances[0].[DBInstanceClass,length(keys(PendingModifiedValues))]' --output text`)).toBe('db.t3.small\t0');
    // Converting to Multi-AZ keeps it up.
    q(t, 'aws rds modify-db-instance --db-instance-identifier shop --multi-az --apply-immediately --query DBInstance.DBInstanceStatus');
    expect(status(t)).toBe('modifying');
    expect(psql(t, endpoint(t), 'select 1').out.trim()).toBe('1');
    t.setup('aws rds wait db-instance-available --db-instance-identifier shop');
    expect(q(t, `aws rds describe-db-instances --query 'DBInstances[0].[MultiAZ,AvailabilityZone,SecondaryAvailabilityZone]' --output text`)).toBe('True\tus-east-1a\tus-east-1b');
    const ipBefore = t.run(`dig +short ${endpoint(t)}`).out;
    q(t, 'aws rds reboot-db-instance --db-instance-identifier shop --force-failover --query DBInstance.DBInstanceStatus');
    expect(status(t)).toBe('rebooting');
    t.setup('aws rds wait db-instance-available --db-instance-identifier shop');
    expect(q(t, `aws rds describe-db-instances --query 'DBInstances[0].[AvailabilityZone,SecondaryAvailabilityZone]' --output text`)).toBe('us-east-1b\tus-east-1a');
    expect(t.run(`dig +short ${endpoint(t)}`).out).toBe(ipBefore); // public: the same public address
    expect(psql(t, endpoint(t), 'select 1').out.trim()).toBe('1');
    // A Multi-AZ instance stays up while it is modified.
    t.setup('aws rds modify-db-instance --db-instance-identifier shop --db-instance-class db.t3.medium --apply-immediately');
    expect(status(t)).toBe('modifying');
    expect(psql(t, endpoint(t), 'select 1').out.trim()).toBe('1');
    const err = t.run('aws rds reboot-db-instance --db-instance-identifier shop').err.trim();
    expect(err).toBe('An error occurred (InvalidDBInstanceState) when calling the RebootDBInstance operation: DBInstance shop is not in available state.');
  });

  it('force-failover needs Multi-AZ', () => {
    const { t, dbSg } = base();
    t.setup(CREATE(dbSg), 'aws rds wait db-instance-available --db-instance-identifier shop');
    expect(t.run('aws rds reboot-db-instance --db-instance-identifier shop --force-failover').err.trim()).toBe('An error occurred (InvalidParameterCombination) when calling the RebootDBInstance operation: Cannot do a forced failover on DB instance shop because it is not configured as a Multi-AZ instance.');
  });

  it('stops and starts; stopped instances bill storage only', () => {
    const { t, dbSg } = base();
    t.setup(CREATE(dbSg), 'aws rds wait db-instance-available --db-instance-identifier shop');
    const running = monthlyRunRate(t.state.aws!, t.state.clock);
    expect(running).toBeCloseTo(0.018 * 730 + 20 * 0.115, 2);
    t.setup('aws rds stop-db-instance --db-instance-identifier shop', 'sleep 60');
    expect(status(t)).toBe('stopped');
    expect(monthlyRunRate(t.state.aws!, t.state.clock)).toBeCloseTo(20 * 0.115, 2);
    expect(t.run('aws rds stop-db-instance --db-instance-identifier shop').err).toContain('(InvalidDBInstanceState)');
    t.setup('aws rds start-db-instance --db-instance-identifier shop');
    expect(status(t)).toBe('starting');
    t.setup('aws rds wait db-instance-available --db-instance-identifier shop');
    expect(status(t)).toBe('available');
    expect(t.run('aws rds start-db-instance --db-instance-identifier shop').err).toContain('is not stopped, cannot be started');
  });

  it('Multi-AZ costs twice as much', () => {
    const { t, dbSg } = base();
    t.setup(CREATE(dbSg, '--multi-az'));
    expect(monthlyRunRate(t.state.aws!, t.state.clock)).toBeCloseTo(2 * (0.018 * 730 + 20 * 0.115), 2);
    expect(evaluateInfra({ type: 'awsResource', kind: 'dbInstance', where: { id: 'shop', multiAz: true, standbyAz: 'us-east-1b' } }, t.state)).toBe(true);
  });

  it('deletes with a final snapshot or --skip-final-snapshot; deletion protection refuses', () => {
    const { t, dbSg } = base();
    t.setup(CREATE(dbSg, '--deletion-protection'), 'aws rds wait db-instance-available --db-instance-identifier shop');
    const err = (cmd: string) => t.run(cmd).err.trim();
    expect(err('aws rds delete-db-instance --db-instance-identifier shop --skip-final-snapshot')).toBe('An error occurred (InvalidParameterCombination) when calling the DeleteDBInstance operation: Cannot delete protected DB Instance, please disable deletion protection and try again.');
    t.setup('aws rds modify-db-instance --db-instance-identifier shop --no-deletion-protection');
    expect(err('aws rds delete-db-instance --db-instance-identifier shop')).toBe('An error occurred (InvalidParameterCombination) when calling the DeleteDBInstance operation: FinalDBSnapshotIdentifier is required unless SkipFinalSnapshot is specified.');
    expect(q(t, 'aws rds delete-db-instance --db-instance-identifier shop --final-db-snapshot-identifier shop-final --query DBInstance.DBInstanceStatus --output text')).toBe('deleting');
    expect(err('aws rds delete-db-instance --db-instance-identifier shop --skip-final-snapshot')).toContain('is already being deleted');
    t.setup('aws rds wait db-instance-deleted --db-instance-identifier shop');
    expect(q(t, 'aws rds describe-db-instances --query "length(DBInstances)"')).toBe('0');
    // The final snapshot stays; automated backups go with the instance.
    expect(q(t, `aws rds describe-db-snapshots --query 'DBSnapshots[].[DBSnapshotIdentifier,SnapshotType]' --output text`)).toBe('shop-final\tmanual');
    expect(t.state.machines && Object.values(t.state.machines).some((m) => m.machine?.rds === 'shop')).toBe(false);
    expect(t.state.net!.records.some((r) => r.name.startsWith('shop.'))).toBe(false);
    t.setup('aws rds delete-db-subnet-group --db-subnet-group-name app');
  });

  it('snapshots keep the data; a restore brings it back under a new name', () => {
    const { t, dbSg } = base();
    t.setup(CREATE(dbSg, '--publicly-accessible'), `aws ec2 authorize-security-group-ingress --group-id ${dbSg} --protocol tcp --port 5432 --cidr 203.0.113.10/32`, 'aws rds wait db-instance-available --db-instance-identifier shop');
    const host = endpoint(t);
    expect(psql(t, host, 'create table orders (id int); insert into orders values (1), (2)').code).toBe(0);
    expect(q(t, 'aws rds create-db-snapshot --db-instance-identifier shop --db-snapshot-identifier before-migration --query DBSnapshot.Status --output text')).toBe('creating');
    expect(t.run('aws rds restore-db-instance-from-db-snapshot --db-instance-identifier shop-copy --db-snapshot-identifier before-migration').err).toContain('(InvalidDBSnapshotState)');
    t.setup('aws rds wait db-snapshot-available --db-snapshot-identifier before-migration');
    psql(t, host, 'drop table orders');
    t.setup(`aws rds restore-db-instance-from-db-snapshot --db-instance-identifier shop-copy --db-snapshot-identifier before-migration --db-subnet-group-name app --vpc-security-group-ids ${dbSg} --publicly-accessible`, 'aws rds wait db-instance-available --db-instance-identifier shop-copy');
    expect(psql(t, endpoint(t, 'shop-copy'), 'select count(*) from orders').out.trim()).toBe('2');
    expect(psql(t, host, 'select count(*) from orders').err).toContain('relation "orders" does not exist');
    expect(t.run('aws rds create-db-snapshot --db-instance-identifier shop --db-snapshot-identifier before-migration').err).toContain('(DBSnapshotAlreadyExists)');
    const auto = q(t, `aws rds describe-db-snapshots --snapshot-type automated --db-instance-identifier shop --query 'DBSnapshots[0].DBSnapshotIdentifier' --output text`);
    expect(t.run(`aws rds delete-db-snapshot --db-snapshot-identifier ${auto}`).err).toContain('Only manual snapshots may be deleted.');
    t.setup('aws rds delete-db-snapshot --db-snapshot-identifier before-migration');
    expect(evaluateInfra({ type: 'awsResource', kind: 'dbSnapshot', where: { id: 'before-migration' }, exists: false }, t.state)).toBe(true);
    expect(t.run('aws rds wait db-snapshot-available --db-snapshot-identifier before-migration').err).toContain('Matched expected service error code: DBSnapshotNotFound');
  });

  it('changes the master password', () => {
    const { t, dbSg } = base();
    t.setup(CREATE(dbSg, '--publicly-accessible'), `aws ec2 authorize-security-group-ingress --group-id ${dbSg} --protocol tcp --port 5432 --cidr 203.0.113.10/32`, 'aws rds wait db-instance-available --db-instance-identifier shop');
    t.setup('aws rds modify-db-instance --db-instance-identifier shop --master-user-password N3w-pass-123');
    expect(psql(t, endpoint(t), 'select 1').err).toContain('password authentication failed');
    expect(psql(t, endpoint(t), 'select 1', 'N3w-pass-123').out.trim()).toBe('1');
  });

  it('wait has its waiters, and says so for others', () => {
    const { t } = base();
    expect(t.run('aws rds wait db-cluster-available').err).toContain('opsipelago: rds waiters: db-instance-available');
    expect(t.run('aws rds wait db-instance-available --db-instance-identifier nope').err).toContain('Matched expected service error code: DBInstanceNotFound');
    expect(t.run('aws rds describe-db-clusters').code).toBe(252);
  });

  it('shows in the checks', () => {
    const { t, dbSg } = base();
    t.setup(CREATE(dbSg));
    expect(evaluateInfra({ type: 'awsResource', kind: 'dbInstance', where: { id: 'shop', status: 'available' } }, t.state)).toBe(false);
    t.setup('sleep 300');
    expect(evaluateInfra({ type: 'awsResource', kind: 'dbInstance', where: { id: 'shop', status: 'available', cls: 'db.t3.micro', publicly: false } }, t.state)).toBe(true);
    expect(evaluateInfra({ type: 'awsResource', kind: 'dbSubnetGroup', where: { name: 'app', azs: 'us-east-1b' } }, t.state)).toBe(true);
  });
});
