import { useState } from 'react';
import { A, Alert, CallError, Container, date, errOf, Field, Header, KV, Menu, Modal, res, Status, Table, Tabs, type Ctx, type Page } from './common';
import { Crumbs, defaultVpc, FormActions, Refresh, SubnetPicker, subnetsOf, TagsTable, VpcSelect, vpcsOf } from './forms';
import { CreateDatabase, KeySelect, ModifyDatabase, RestoreSnapshot } from './RdsForms';

/** Aurora and RDS: databases (RDS for PostgreSQL), snapshots and subnet groups. The long forms are in RdsForms.tsx. */

export interface Db {
  DBInstanceIdentifier: string;
  DBInstanceClass: string;
  DBInstanceStatus: string;
  MasterUsername: string;
  DBName?: string;
  Endpoint?: { Address: string; Port: number };
  AllocatedStorage: number;
  StorageType: string;
  StorageEncrypted: boolean;
  KmsKeyId?: string;
  InstanceCreateTime?: string;
  BackupRetentionPeriod: number;
  PreferredBackupWindow: string;
  PreferredMaintenanceWindow: string;
  VpcSecurityGroups: { VpcSecurityGroupId: string }[];
  AvailabilityZone: string;
  SecondaryAvailabilityZone?: string;
  DBSubnetGroup?: { DBSubnetGroupName: string; VpcId: string; Subnets: { SubnetIdentifier: string }[] };
  PendingModifiedValues: { DBInstanceClass?: string; AllocatedStorage?: number; MultiAZ?: boolean };
  MultiAZ: boolean;
  EngineVersion: string;
  PubliclyAccessible: boolean;
  DeletionProtection: boolean;
  DBInstanceArn: string;
  TagList: { Key: string; Value: string }[];
}
export interface Snapshot {
  DBSnapshotIdentifier: string;
  DBInstanceIdentifier: string;
  SnapshotCreateTime: string;
  AllocatedStorage: number;
  Status: string;
  SnapshotType: string;
  EngineVersion: string;
  Encrypted: boolean;
  KmsKeyId?: string;
  VpcId: string;
  MasterUsername: string;
  DBSnapshotArn: string;
}
export interface SubnetGroup {
  DBSubnetGroupName: string;
  DBSubnetGroupDescription: string;
  VpcId: string;
  SubnetGroupStatus: string;
  Subnets: { SubnetIdentifier: string; SubnetAvailabilityZone: { Name: string } }[];
}
export const dbsOf = (p: Page) => res<{ DBInstances: Db[] }>(p, 'databases')?.DBInstances ?? [];
export const snapshotsOf = (p: Page) => res<{ DBSnapshots: Snapshot[] }>(p, 'snapshots')?.DBSnapshots ?? [];
export const subnetGroupsOf = (p: Page) => res<{ DBSubnetGroups: SubnetGroup[] }>(p, 'subnetGroups')?.DBSubnetGroups ?? [];

export function Rds({ p, ctx }: { p: Page; ctx: Ctx }) {
  const [id, action] = p.id.split('/');
  switch (p.view) {
    case 'databases':
      if (!id) return <Databases p={p} ctx={ctx} />;
      if (!dbsOf(p)[0]) return <Missing p={p} ctx={ctx} k="databases" what="the database" trail={['/rds/databases', 'Databases']} here={id} />;
      return action === 'modify' ? <ModifyDatabase p={p} ctx={ctx} db={dbsOf(p)[0]} /> : <DbDetail p={p} ctx={ctx} db={dbsOf(p)[0]} />;
    case 'create':
      return <CreateDatabase p={p} ctx={ctx} />;
    case 'snapshots':
      if (!id) return <Snapshots p={p} ctx={ctx} />;
      if (!snapshotsOf(p)[0]) return <Missing p={p} ctx={ctx} k="snapshots" what="the snapshot" trail={['/rds/snapshots', 'Snapshots']} here={id} />;
      return action === 'restore' ? <RestoreSnapshot p={p} ctx={ctx} s={snapshotsOf(p)[0]} /> : <SnapshotDetail p={p} ctx={ctx} s={snapshotsOf(p)[0]} />;
    case 'subnet-groups':
      return id === 'create' ? <CreateSubnetGroup p={p} ctx={ctx} /> : <SubnetGroups p={p} ctx={ctx} />;
    default:
      return <Dashboard p={p} ctx={ctx} />;
  }
}

function Missing({ p, ctx, k, what, trail, here }: { p: Page; ctx: Ctx; k: string; what: string; trail: [string, string]; here: string }) {
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[trail]} here={here} />
      <CallError p={p} k={k} what={what} />
    </div>
  );
}

function Dashboard({ p, ctx }: { p: Page; ctx: Ctx }) {
  const n = (k: string, list: unknown[]) => (errOf(p, k) ? '–' : String(list.length));
  const resources: [string, string, string][] = [
    ['DB Instances', n('databases', dbsOf(p)), '/rds/databases'],
    ['Snapshots', n('snapshots', snapshotsOf(p)), '/rds/snapshots'],
    ['Subnet groups', n('subnetGroups', subnetGroupsOf(p)), '/rds/subnet-groups'],
  ];
  return (
    <div className="aws-page">
      <Header title="Dashboard" />
      <CallError p={p} k="databases" what="databases" />
      <Container title="Resources" actions={<Refresh ctx={ctx} />}>
        <div className="aws-resource-grid">
          {resources.map(([label, count, to]) => (
            <A key={label} to={to} ctx={ctx}>
              <span>{label}</span>
              <strong>{count}</strong>
            </A>
          ))}
        </div>
      </Container>
      <Container title="Create database">
        <p className="muted">Amazon Relational Database Service (RDS) makes it easy to set up, operate, and scale a relational database in the cloud. opsipelago simulates RDS for PostgreSQL.</p>
        <button type="button" className="primary" onClick={() => ctx.navigate('/rds/create')}>
          Create database
        </button>
      </Container>
    </div>
  );
}

// ------------------------------------------------------------------ databases

type DbDialog = 'delete' | 'reboot' | 'stop' | 'snapshot';
const actionsOf = (db: Db | undefined, open: (d: DbDialog) => void, ctx: Ctx): [string, () => void, boolean?][] => {
  const st = db?.DBInstanceStatus;
  return [
    ['Stop temporarily', () => open('stop'), st !== 'available'],
    ['Start', () => ctx.call('rds', 'start-db-instance', { 'db-instance-identifier': db!.DBInstanceIdentifier }) && ctx.flash({ kind: 'success', text: `Starting ${db!.DBInstanceIdentifier}` }), st !== 'stopped'],
    ['Reboot', () => open('reboot'), st !== 'available'],
    ['Take snapshot', () => open('snapshot'), st !== 'available' && st !== 'stopped'],
    ['Delete', () => open('delete'), st === 'deleting'],
  ];
};

function DbDialogs({ db, open, ctx, onDone }: { db: Db; open: DbDialog; ctx: Ctx; onDone: () => void }) {
  const id = db.DBInstanceIdentifier;
  const [failover, setFailover] = useState(false);
  const [name, setName] = useState(open === 'delete' ? `${id}-final-snapshot` : '');
  const [final, setFinal] = useState(true);
  const [ack, setAck] = useState(false);
  const run = (op: string, params: Record<string, unknown>, text: string) => {
    onDone();
    if (!ctx.call('rds', op, { 'db-instance-identifier': id, ...params })) return;
    ctx.flash({ kind: 'success', text });
    if (op === 'create-db-snapshot') ctx.navigate('/rds/snapshots');
    if (op === 'delete-db-instance') ctx.navigate('/rds/databases');
  };
  if (open === 'stop')
    return (
      <Modal title="Stop DB instance temporarily" confirm="Stop temporarily" onCancel={onDone} onConfirm={() => run('stop-db-instance', {}, `Stopping ${id}`)}>
        <p>
          Stop <strong>{id}</strong>? Nobody can connect while it is stopped. You still pay for its storage and backups, and RDS starts it again after seven days.
        </p>
      </Modal>
    );
  if (open === 'reboot')
    return (
      <Modal title="Reboot DB instance" confirm="Confirm" onCancel={onDone} onConfirm={() => run('reboot-db-instance', failover ? { 'force-failover': true } : {}, `Rebooting ${id}`)}>
        <p>
          Reboot <strong>{id}</strong>? Connections are dropped and there is a short outage.
        </p>
        <label className="aws-check">
          <input type="checkbox" checked={failover} disabled={!db.MultiAZ} onChange={(e) => setFailover(e.target.checked)} />
          <span>
            Reboot With Failover? {!db.MultiAZ && <small className="muted">Only for a Multi-AZ DB instance.</small>}
          </span>
        </label>
      </Modal>
    );
  if (open === 'snapshot')
    return (
      <Modal title="Take DB snapshot" confirm="Take snapshot" busy={!name} onCancel={onDone} onConfirm={() => run('create-db-snapshot', { 'db-snapshot-identifier': name }, `Creating snapshot ${name}`)}>
        <KV items={[['DB instance', id]]} />
        <Field label="Snapshot name" description="Letters, digits and hyphens, starting with a letter.">
          <input value={name} onChange={(e) => setName(e.target.value)} autoCapitalize="off" />
        </Field>
      </Modal>
    );
  return (
    <Modal
      title={`Delete ${id} instance?`}
      danger
      confirm="Delete"
      confirmText="delete me"
      busy={final ? !name : !ack}
      onCancel={onDone}
      onConfirm={() => run('delete-db-instance', final ? { 'final-db-snapshot-identifier': name } : { 'skip-final-snapshot': true }, `Deleting ${id}`)}
    >
      <p>
        Are you sure you want to delete the <strong>{id}</strong> DB instance? Its automated backups go with it.
      </p>
      <label className="aws-check">
        <input type="checkbox" checked={final} onChange={(e) => setFinal(e.target.checked)} />
        <span>
          Create final snapshot <small className="muted">Determines whether a final DB Snapshot is created before the DB instance is deleted.</small>
        </span>
      </label>
      {final ? (
        <Field label="Final snapshot name">
          <input value={name} onChange={(e) => setName(e.target.value)} autoCapitalize="off" />
        </Field>
      ) : (
        <label className="aws-check">
          <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
          <span>I acknowledge that upon instance deletion, automated backups, including system snapshots and point-in-time recovery, will no longer be available.</span>
        </label>
      )}
    </Modal>
  );
}

function Databases({ p, ctx }: { p: Page; ctx: Ctx }) {
  const list = dbsOf(p);
  const [selected, setSelected] = useState<string[]>([]);
  const [dialog, setDialog] = useState<DbDialog | null>(null);
  const db = list.find((d) => d.DBInstanceIdentifier === selected[0]);
  return (
    <div className="aws-page">
      <Header
        title="Databases"
        count={list.length}
        actions={
          <>
            <Refresh ctx={ctx} />
            <button type="button" disabled={!db} onClick={() => ctx.navigate(`/rds/databases/${db!.DBInstanceIdentifier}/modify`)}>
              Modify
            </button>
            <Menu label="Actions" disabled={!db} items={actionsOf(db, setDialog, ctx)} />
            <button type="button" className="primary" onClick={() => ctx.navigate('/rds/create')}>
              Create database
            </button>
          </>
        }
      />
      <CallError p={p} k="databases" what="databases" />
      <Table
        label="databases"
        items={list}
        rowKey={(d) => d.DBInstanceIdentifier}
        selection="single"
        selected={selected}
        onSelect={setSelected}
        filter="Filter by databases"
        empty="No instances found"
        columns={[
          { header: 'DB identifier', cell: (d) => <A to={`/rds/databases/${d.DBInstanceIdentifier}`} ctx={ctx}>{d.DBInstanceIdentifier}</A>, text: (d) => d.DBInstanceIdentifier },
          { header: 'Status', cell: (d) => <Status value={d.DBInstanceStatus} />, text: (d) => d.DBInstanceStatus },
          { header: 'Role', cell: () => 'Instance' },
          { header: 'Engine', cell: () => 'PostgreSQL' },
          { header: 'Region & AZ', cell: (d) => d.AvailabilityZone },
          { header: 'Size', cell: (d) => d.DBInstanceClass },
          { header: 'Multi-AZ', cell: (d) => (d.MultiAZ ? 'Yes' : 'No') },
          { header: 'VPC', cell: (d) => d.DBSubnetGroup?.VpcId ?? '–' },
        ]}
      />
      {dialog && db && <DbDialogs db={db} open={dialog} ctx={ctx} onDone={() => setDialog(null)} />}
    </div>
  );
}

const pendingText = (d: Db['PendingModifiedValues']) => [d.DBInstanceClass && `DB instance class: ${d.DBInstanceClass}`, d.AllocatedStorage && `Allocated storage: ${d.AllocatedStorage} GiB`, d.MultiAZ !== undefined && `Multi-AZ: ${d.MultiAZ ? 'Yes' : 'No'}`].filter(Boolean).join(', ');

function DbDetail({ p, ctx, db }: { p: Page; ctx: Ctx; db: Db }) {
  const [tab, setTab] = useState(p.query.tab ?? 'connectivity');
  const [dialog, setDialog] = useState<DbDialog | null>(null);
  const sgs = res<{ SecurityGroups: { GroupId: string; GroupName: string }[] }>(p, 'securityGroups')?.SecurityGroups ?? [];
  const snapshots = snapshotsOf(p);
  const pending = pendingText(db.PendingModifiedValues);
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[['/rds/databases', 'Databases']]} here={db.DBInstanceIdentifier} />
      <Header
        title={db.DBInstanceIdentifier}
        actions={
          <>
            <Refresh ctx={ctx} />
            <button type="button" onClick={() => ctx.navigate(`/rds/databases/${db.DBInstanceIdentifier}/modify`)}>
              Modify
            </button>
            <Menu label="Actions" items={actionsOf(db, setDialog, ctx)} />
          </>
        }
      />
      {pending && (
        <Alert kind="info" title="Pending modifications">
          {pending}. They are applied in the next maintenance window ({db.PreferredMaintenanceWindow} UTC).
        </Alert>
      )}
      <Container title="Summary">
        <KV items={[['DB identifier', db.DBInstanceIdentifier], ['Status', <Status key="s" value={db.DBInstanceStatus} />], ['Role', 'Instance'], ['Engine', 'PostgreSQL'], ['Class', db.DBInstanceClass], ['Region & AZ', db.AvailabilityZone]]} />
      </Container>
      <Tabs tabs={[['connectivity', 'Connectivity & security'], ['configuration', 'Configuration'], ['backups', 'Maintenance & backups'], ['tags', 'Tags']]} active={tab} onChange={setTab} />
      {tab === 'connectivity' && (
        <Container title="Connectivity & security">
          <KV
            items={[
              ['Endpoint', db.Endpoint ? <code key="e">{db.Endpoint.Address}</code> : '–'],
              ['Port', String(db.Endpoint?.Port ?? '–')],
              ['Availability Zone', db.AvailabilityZone],
              ['VPC', db.DBSubnetGroup?.VpcId ?? ''],
              ['Subnet group', db.DBSubnetGroup?.DBSubnetGroupName ?? ''],
              ['Subnets', db.DBSubnetGroup?.Subnets.map((s) => s.SubnetIdentifier).join(', ') ?? ''],
              ['VPC security groups', db.VpcSecurityGroups.map((g) => <span key={g.VpcSecurityGroupId}><A to={`/ec2/security-groups/${g.VpcSecurityGroupId}`} ctx={ctx}>{`${sgs.find((s) => s.GroupId === g.VpcSecurityGroupId)?.GroupName ?? ''} (${g.VpcSecurityGroupId})`}</A> </span>)],
              ['Publicly accessible', db.PubliclyAccessible ? 'Yes' : 'No'],
            ]}
          />
          {!db.Endpoint && <p className="muted">The endpoint appears once the database is created.</p>}
        </Container>
      )}
      {tab === 'configuration' && (
        <Container title="Instance">
          <KV
            items={[
              ['DB instance ID', db.DBInstanceIdentifier],
              ['Engine version', db.EngineVersion],
              ['DB name', db.DBName ?? '–'],
              ['Master username', db.MasterUsername],
              ['DB instance class', db.DBInstanceClass],
              ['Storage type', db.StorageType],
              ['Storage', `${db.AllocatedStorage} GiB`],
              ['Encryption', db.StorageEncrypted ? 'Enabled' : 'Not enabled'],
              ['AWS KMS key', db.KmsKeyId ?? ''],
              ['Multi-AZ', db.MultiAZ ? 'Yes' : 'No'],
              ['Secondary Zone', db.SecondaryAvailabilityZone ?? ''],
              ['Deletion protection', db.DeletionProtection ? 'Enabled' : 'Disabled'],
              ['Created time', date(db.InstanceCreateTime)],
              ['Amazon Resource Name (ARN)', <code key="a">{db.DBInstanceArn}</code>],
            ]}
          />
        </Container>
      )}
      {tab === 'backups' && (
        <>
          <Container title="Maintenance">
            <KV items={[['Maintenance window', `${db.PreferredMaintenanceWindow} UTC (GMT)`], ['Pending modifications', pending || 'None']]} />
          </Container>
          <Container title="Backup">
            <KV items={[['Automated backups', db.BackupRetentionPeriod ? `Enabled (${db.BackupRetentionPeriod} Day${db.BackupRetentionPeriod === 1 ? '' : 's'})` : 'Disabled'], ['Backup window', `${db.PreferredBackupWindow} UTC (GMT)`]]} />
          </Container>
          <Container title="Snapshots" count={snapshots.length} actions={<button type="button" disabled={db.DBInstanceStatus !== 'available' && db.DBInstanceStatus !== 'stopped'} onClick={() => setDialog('snapshot')}>Take snapshot</button>}>
            <CallError p={p} k="snapshots" what="snapshots" />
            <SnapshotTable list={snapshots} ctx={ctx} />
          </Container>
        </>
      )}
      {tab === 'tags' && (
        <Container title="Tags" count={db.TagList.length}>
          <TagsTable tags={db.TagList} />
        </Container>
      )}
      {dialog && <DbDialogs db={db} open={dialog} ctx={ctx} onDone={() => setDialog(null)} />}
    </div>
  );
}

// ------------------------------------------------------------------ snapshots

function SnapshotTable({ list, ctx, selected, onSelect }: { list: Snapshot[]; ctx: Ctx; selected?: string[]; onSelect?: (s: string[]) => void }) {
  return (
    <Table
      label="snapshots"
      items={list}
      rowKey={(s) => s.DBSnapshotIdentifier}
      selection={onSelect ? 'single' : undefined}
      selected={selected}
      onSelect={onSelect}
      columns={[
        { header: 'Snapshot name', cell: (s) => <A to={`/rds/snapshots/${encodeURIComponent(s.DBSnapshotIdentifier)}`} ctx={ctx}>{s.DBSnapshotIdentifier}</A>, text: (s) => s.DBSnapshotIdentifier },
        { header: 'DB instance', cell: (s) => s.DBInstanceIdentifier, text: (s) => s.DBInstanceIdentifier },
        { header: 'Snapshot creation time', cell: (s) => date(s.SnapshotCreateTime) },
        { header: 'Status', cell: (s) => <Status value={s.Status} /> },
        { header: 'Storage', cell: (s) => `${s.AllocatedStorage} GiB` },
        { header: 'Encrypted', cell: (s) => (s.Encrypted ? 'Yes' : 'No') },
      ]}
    />
  );
}

function SnapshotDialogs({ p, s, open, ctx, onDone }: { p: Page; s: Snapshot; open: 'copy' | 'delete'; ctx: Ctx; onDone: () => void }) {
  const id = s.DBSnapshotIdentifier;
  const [name, setName] = useState(`${id.replace(/^rds:/, '')}-copy`);
  const [encrypt, setEncrypt] = useState(s.Encrypted);
  const [key, setKey] = useState('alias/aws/rds');
  if (open === 'delete')
    return (
      <Modal
        title={`Delete ${id} snapshot?`}
        danger
        confirm="Delete"
        onCancel={onDone}
        onConfirm={() => {
          onDone();
          if (!ctx.call('rds', 'delete-db-snapshot', { 'db-snapshot-identifier': id })) return;
          ctx.flash({ kind: 'success', text: `Deleted snapshot ${id}` });
          ctx.navigate('/rds/snapshots');
        }}
      >
        <p>
          Delete <strong>{id}</strong>? A deleted snapshot can&apos;t be brought back.
        </p>
      </Modal>
    );
  return (
    <Modal
      title="Copy snapshot"
      confirm="Copy snapshot"
      busy={!name}
      onCancel={onDone}
      onConfirm={() => {
        onDone();
        if (!ctx.call('rds', 'copy-db-snapshot', { 'source-db-snapshot-identifier': id, 'target-db-snapshot-identifier': name, ...(encrypt ? { 'kms-key-id': key } : {}) })) return;
        ctx.flash({ kind: 'success', text: `Copying ${id} to ${name}` });
        ctx.navigate('/rds/snapshots');
      }}
    >
      <KV items={[['Source DB snapshot', id]]} />
      <Field label="New DB snapshot identifier">
        <input value={name} onChange={(e) => setName(e.target.value)} autoCapitalize="off" />
      </Field>
      <label className="aws-check">
        <input type="checkbox" checked={encrypt} disabled={s.Encrypted} onChange={(e) => setEncrypt(e.target.checked)} />
        <span>
          Enable encryption <small className="muted">A copy is the only way to encrypt what was not encrypted.</small>
        </span>
      </label>
      {encrypt && <KeySelect p={p} value={key} onChange={setKey} />}
    </Modal>
  );
}

function Snapshots({ p, ctx }: { p: Page; ctx: Ctx }) {
  const [tab, setTab] = useState('manual');
  const [selected, setSelected] = useState<string[]>([]);
  const [dialog, setDialog] = useState<'copy' | 'delete' | null>(null);
  const all = snapshotsOf(p);
  const s = all.find((x) => x.DBSnapshotIdentifier === selected[0]);
  return (
    <div className="aws-page">
      <Header
        title="Snapshots"
        actions={
          <>
            <Refresh ctx={ctx} />
            <Menu
              label="Actions"
              disabled={!s}
              items={[
                ['Restore snapshot', () => ctx.navigate(`/rds/snapshots/${encodeURIComponent(s!.DBSnapshotIdentifier)}/restore`), s?.Status !== 'available'],
                ['Copy snapshot', () => setDialog('copy'), s?.Status !== 'available'],
                ['Delete snapshot', () => setDialog('delete'), s?.SnapshotType !== 'manual'],
              ]}
            />
          </>
        }
      />
      <Tabs
        tabs={[['manual', 'Manual'], ['automated', 'System']]}
        active={tab}
        onChange={(t) => {
          setTab(t);
          setSelected([]);
        }}
      />
      <CallError p={p} k="snapshots" what="snapshots" />
      <SnapshotTable list={all.filter((x) => x.SnapshotType === tab)} ctx={ctx} selected={selected} onSelect={setSelected} />
      {dialog && s && <SnapshotDialogs p={p} s={s} open={dialog} ctx={ctx} onDone={() => setDialog(null)} />}
    </div>
  );
}

function SnapshotDetail({ p, ctx, s }: { p: Page; ctx: Ctx; s: Snapshot }) {
  const [dialog, setDialog] = useState<'copy' | 'delete' | null>(null);
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[['/rds/snapshots', 'Snapshots']]} here={s.DBSnapshotIdentifier} />
      <Header
        title={s.DBSnapshotIdentifier}
        actions={
          <>
            <Refresh ctx={ctx} />
            <Menu label="Actions" items={[['Restore snapshot', () => ctx.navigate(`/rds/snapshots/${encodeURIComponent(s.DBSnapshotIdentifier)}/restore`), s.Status !== 'available'], ['Copy snapshot', () => setDialog('copy'), s.Status !== 'available'], ['Delete snapshot', () => setDialog('delete'), s.SnapshotType !== 'manual']]} />
          </>
        }
      />
      <Container title="Details">
        <KV items={[['ARN', <code key="a">{s.DBSnapshotArn}</code>], ['DB instance', s.DBInstanceIdentifier], ['Status', <Status key="s" value={s.Status} />], ['Type', s.SnapshotType === 'manual' ? 'Manual' : 'Automated'], ['Engine', `PostgreSQL ${s.EngineVersion}`], ['Storage', `${s.AllocatedStorage} GiB`], ['Master username', s.MasterUsername], ['VPC', s.VpcId], ['Creation time', date(s.SnapshotCreateTime)], ['Encrypted', s.Encrypted ? 'Yes' : 'No'], ['AWS KMS key', s.KmsKeyId ?? '']]} />
      </Container>
      {dialog && <SnapshotDialogs p={p} s={s} open={dialog} ctx={ctx} onDone={() => setDialog(null)} />}
    </div>
  );
}

// ------------------------------------------------------------------ subnet groups

function SubnetGroups({ p, ctx }: { p: Page; ctx: Ctx }) {
  const [selected, setSelected] = useState<string[]>([]);
  const [del, setDel] = useState(false);
  const list = subnetGroupsOf(p);
  const name = selected[0];
  return (
    <div className="aws-page">
      <Header
        title="Subnet groups"
        count={list.length}
        description="The subnets, in at least two Availability Zones, that RDS may put a database in."
        actions={
          <>
            <Refresh ctx={ctx} />
            <button type="button" disabled={!name} onClick={() => setDel(true)}>
              Delete
            </button>
            <button type="button" className="primary" onClick={() => ctx.navigate('/rds/subnet-groups/create')}>
              Create DB subnet group
            </button>
          </>
        }
      />
      <CallError p={p} k="subnetGroups" what="subnet groups" />
      <Table
        label="subnet groups"
        items={list}
        rowKey={(g) => g.DBSubnetGroupName}
        selection="single"
        selected={selected}
        onSelect={setSelected}
        columns={[
          { header: 'Name', cell: (g) => g.DBSubnetGroupName, text: (g) => g.DBSubnetGroupName },
          { header: 'Description', cell: (g) => g.DBSubnetGroupDescription, text: (g) => g.DBSubnetGroupDescription },
          { header: 'Status', cell: (g) => <Status value={g.SubnetGroupStatus} /> },
          { header: 'VPC', cell: (g) => g.VpcId },
          { header: 'Subnets', cell: (g) => g.Subnets.map((s) => `${s.SubnetAvailabilityZone.Name} ${s.SubnetIdentifier}`).join(', ') },
        ]}
      />
      {del && name && (
        <Modal
          title="Delete subnet group?"
          danger
          confirm="Delete"
          onCancel={() => setDel(false)}
          onConfirm={() => {
            setDel(false);
            if (ctx.call('rds', 'delete-db-subnet-group', { 'db-subnet-group-name': name })) ctx.flash({ kind: 'success', text: `Successfully deleted ${name}` });
            setSelected([]);
          }}
        >
          <p>
            Delete <strong>{name}</strong>? A group that a database uses can&apos;t be deleted.
          </p>
        </Modal>
      )}
    </div>
  );
}

function CreateSubnetGroup({ p, ctx }: { p: Page; ctx: Ctx }) {
  const vpcs = vpcsOf(p);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [vpc, setVpc] = useState(defaultVpc(vpcs));
  const [subnets, setSubnets] = useState<string[]>([]);
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[['/rds/subnet-groups', 'Subnet groups']]} here="Create DB subnet group" />
      <Header title="Create DB subnet group" description="To create a new subnet group, give it a name and a description, and choose an existing VPC. You will then be able to add subnets related to that VPC." />
      <Container title="Subnet group details">
        <Field label="Name" description="You won't be able to modify the name after your subnet group has been created.">
          <input value={name} onChange={(e) => setName(e.target.value)} autoCapitalize="off" />
        </Field>
        <Field label="Description">
          <input value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <VpcSelect
          vpcs={vpcs}
          value={vpc}
          onChange={(v) => {
            setVpc(v);
            setSubnets([]);
          }}
        />
      </Container>
      <Container title="Add subnets">
        <SubnetPicker subnets={subnetsOf(p).filter((s) => s.VpcId === vpc)} value={subnets} onChange={setSubnets} />
      </Container>
      <FormActions
        ctx={ctx}
        back="/rds/subnet-groups"
        label="Create"
        disabled={!name || !description || !subnets.length}
        onSubmit={() => {
          if (!ctx.call('rds', 'create-db-subnet-group', { 'db-subnet-group-name': name, 'db-subnet-group-description': description, 'subnet-ids': subnets })) return;
          ctx.flash({ kind: 'success', text: `Successfully created ${name}` });
          ctx.navigate('/rds/subnet-groups');
        }}
      />
    </div>
  );
}
