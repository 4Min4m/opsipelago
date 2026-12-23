import { useState } from 'react';
import { A, Alert, CallError, Container, errOf, Field, Header, KV, money, res, type Ctx, type Page } from './common';
import { sgsOf } from './Ec2';
import { Crumbs, FormActions, Radios, SgPicker, vpcsOf } from './forms';
import { dbsOf, subnetGroupsOf, type Db, type Snapshot } from './Rds';

/** The long RDS forms: create a database, modify one (now or in the maintenance window), restore a snapshot. */

interface DbClass {
  name: string;
  vcpu: number;
  memGb: number;
  hourly: number;
}
const classesOf = (p: Page) => (p.classes as DbClass[]) ?? [];
const whole = (v: string) => /^\d+$/.test(v);

/** The customer managed keys with an alias, and the key AWS keeps for RDS. */
export function KeySelect({ p, value, onChange }: { p: Page; value: string; onChange: (alias: string) => void }) {
  const aliases = (res<{ Aliases: { AliasName: string }[] }>(p, 'aliases')?.Aliases ?? []).map((a) => a.AliasName).filter((a) => !a.startsWith('alias/aws/'));
  return (
    <Field label="AWS KMS key">
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="alias/aws/rds">(default) aws/rds</option>
        {aliases.map((a) => (
          <option key={a} value={a}>
            {a.replace(/^alias\//, '')}
          </option>
        ))}
      </select>
    </Field>
  );
}

function ClassSelect({ p, value, onChange }: { p: Page; value: string; onChange: (v: string) => void }) {
  return (
    <Field label="DB instance class">
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {classesOf(p).map((c) => (
          <option key={c.name} value={c.name}>
            {c.name} · {c.vcpu} vCPUs · {c.memGb} GiB RAM
          </option>
        ))}
      </select>
    </Field>
  );
}

function Cost({ p, cls, multiAz, storage }: { p: Page; cls: string; multiAz: boolean; storage: string }) {
  const c = classesOf(p).find((x) => x.name === cls);
  if (!c) return null;
  const copies = multiAz ? 2 : 1;
  const instance = c.hourly * 730 * copies;
  const disk = Number(storage) * Number(p.storageGbMonth) * copies;
  return (
    <>
      <KV items={[['DB instance', `${money(instance)} USD`], ['Storage', `${money(disk)} USD`], ['Total', `${money(instance + disk)} USD a month`]]} />
      {multiAz && <p className="muted">The Multi-AZ standby is a second instance with its own storage, so it doubles the bill.</p>}
    </>
  );
}

/** Subnet group, security groups and public access: the same choices when creating and restoring. */
interface Where {
  group: string;
  sgs: string[];
  publicly: 'yes' | 'no';
}
function useWhere(p: Page): [Where, (w: Where) => void] {
  return useState<Where>({ group: subnetGroupsOf(p)[0]?.DBSubnetGroupName ?? '', sgs: [], publicly: 'no' });
}
const whereParams = (w: Where) => ({
  ...(w.group ? { 'db-subnet-group-name': w.group } : {}),
  ...(w.sgs.length ? { 'vpc-security-group-ids': w.sgs } : {}),
  [w.publicly === 'yes' ? 'publicly-accessible' : 'no-publicly-accessible']: true,
});

function Connectivity({ p, ctx, w, set }: { p: Page; ctx: Ctx; w: Where; set: (w: Where) => void }) {
  const groups = subnetGroupsOf(p);
  const sgs = sgsOf(p);
  // Without a subnet group of its own, a database goes to `default`: every subnet of the default VPC.
  const vpc = groups.find((g) => g.DBSubnetGroupName === w.group)?.VpcId ?? vpcsOf(p).find((v) => v.IsDefault)?.VpcId;
  return (
    <Container title="Connectivity">
      <Field label="DB subnet group" description="It decides the VPC and the subnets the database can use. The VPC can't be changed later.">
        <select value={w.group} onChange={(e) => set({ ...w, group: e.target.value, sgs: [] })}>
          {!groups.some((g) => g.DBSubnetGroupName === 'default') && <option value="">default (created for the default VPC)</option>}
          {groups.map((g) => (
            <option key={g.DBSubnetGroupName} value={g.DBSubnetGroupName}>
              {g.DBSubnetGroupName} · {g.VpcId} · {g.Subnets.length} subnets
            </option>
          ))}
        </select>
      </Field>
      <p>
        <A to="/rds/subnet-groups/create" ctx={ctx}>
          Create new DB subnet group
        </A>
      </p>
      <Radios
        legend="Public access"
        name="public"
        value={w.publicly}
        onChange={(publicly) => set({ ...w, publicly })}
        options={[
          ['yes', 'Yes', 'RDS assigns a public IP address to the database. Hosts outside of the VPC can connect to it if a security group lets them.'],
          ['no', 'No', "RDS doesn't assign a public IP address. Only hosts inside the VPC can connect."],
        ]}
      />
      <SgPicker legend="Existing VPC security groups (none = the VPC's default group)" groups={sgs.filter((g) => !vpc || g.VpcId === vpc)} value={w.sgs} onChange={(ids) => set({ ...w, sgs: ids })} />
    </Container>
  );
}

// ------------------------------------------------------------------ create

type Template = 'production' | 'dev' | 'free';
const TEMPLATES: Record<Template, { cls: string; storage: string; multiAz: 'yes' | 'no'; protect: boolean }> = {
  production: { cls: 'db.m5.large', storage: '100', multiAz: 'yes', protect: true },
  dev: { cls: 'db.t3.medium', storage: '20', multiAz: 'no', protect: false },
  free: { cls: 'db.t3.micro', storage: '20', multiAz: 'no', protect: false },
};

export function CreateDatabase({ p, ctx }: { p: Page; ctx: Ctx }) {
  const taken = dbsOf(p).map((d) => d.DBInstanceIdentifier);
  const [version, setVersion] = useState(String(p.defaultVersion));
  const [template, setTemplate] = useState<Template>('production');
  const [f, setF] = useState(TEMPLATES.production);
  const [id, setId] = useState(() => {
    let n = 1;
    while (taken.includes(`database-${n}`)) n++;
    return `database-${n}`;
  });
  const [user, setUser] = useState('postgres');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [storageType, setStorageType] = useState('gp3');
  const [where, setWhere] = useWhere(p);
  const [dbName, setDbName] = useState('');
  const [retention, setRetention] = useState('7');
  const [encrypt, setEncrypt] = useState(true);
  const [key, setKey] = useState('alias/aws/rds');
  const free = template === 'free';
  const create = () => {
    const r = ctx.call('rds', 'create-db-instance', {
      'db-instance-identifier': id,
      engine: 'postgres',
      'engine-version': version,
      'db-instance-class': f.cls,
      'allocated-storage': f.storage,
      'storage-type': storageType,
      'master-username': user,
      'master-user-password': pw,
      ...(dbName ? { 'db-name': dbName } : {}),
      ...whereParams(where),
      [f.multiAz === 'yes' ? 'multi-az' : 'no-multi-az']: true,
      'backup-retention-period': retention,
      ...(encrypt ? { 'storage-encrypted': true, ...(key === 'alias/aws/rds' ? {} : { 'kms-key-id': key }) } : {}),
      ...(f.protect ? { 'deletion-protection': true } : {}),
    });
    if (!r) return;
    ctx.flash({ kind: 'success', text: `Creating database ${id}. Your database might take a few minutes to launch.` });
    ctx.navigate('/rds/databases');
  };
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[['/rds/databases', 'Databases']]} here="Create database" />
      <Header title="Create database" />
      <Container title="Engine options">
        <Radios
          legend="Engine type"
          name="engine"
          value="postgres"
          onChange={() => undefined}
          options={[
            ['postgres', 'PostgreSQL'],
            ['other', 'Aurora, MySQL, MariaDB, Oracle, Microsoft SQL Server, IBM Db2', '(opsipelago: not simulated)', true],
          ]}
        />
        <Field label="Engine version">
          <select value={version} onChange={(e) => setVersion(e.target.value)}>
            {((p.versions as string[]) ?? []).map((v) => (
              <option key={v} value={v}>
                PostgreSQL {v}
              </option>
            ))}
          </select>
        </Field>
      </Container>
      <Container title="Templates">
        <Radios
          legend="Choose a sample template to meet your use case"
          name="template"
          value={template}
          onChange={(t) => {
            setTemplate(t);
            setF(TEMPLATES[t]);
          }}
          options={[
            ['production', 'Production', 'Use defaults for high availability and fast, consistent performance.'],
            ['dev', 'Dev/Test', 'This instance is intended for development use outside of a production environment.'],
            ['free', 'Free tier', 'A small database for learning. (The practice account still bills it, in pretend dollars.)'],
          ]}
        />
      </Container>
      <Container title="Availability and durability">
        <Radios
          legend="Deployment options"
          name="multi-az"
          value={f.multiAz}
          onChange={(multiAz) => setF({ ...f, multiAz })}
          options={[
            ['yes', 'Multi-AZ DB instance deployment (2 instances)', 'A primary and a standby in another Availability Zone, for failover.', free],
            ['no', 'Single-AZ DB instance deployment (1 instance)', 'One instance, no standby.'],
          ]}
        />
      </Container>
      <Container title="Settings">
        <Field label="DB instance identifier" description="Must be unique across all DB instances owned by your AWS account in the current AWS Region.">
          <input value={id} onChange={(e) => setId(e.target.value)} autoCapitalize="off" />
        </Field>
        <Field label="Master username">
          <input value={user} onChange={(e) => setUser(e.target.value)} autoCapitalize="off" autoComplete="off" />
        </Field>
        <div className="aws-row">
          <Field label="Master password" description={'At least 8 printable ASCII characters. Can\'t contain / \' " @ or spaces.'}>
            <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" />
          </Field>
          <Field label="Confirm master password" error={pw2 && pw !== pw2 ? 'The passwords do not match' : undefined}>
            <input type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} autoComplete="new-password" />
          </Field>
        </div>
        <p className="muted">opsipelago: storing the password in AWS Secrets Manager is not simulated.</p>
      </Container>
      <Container title="Instance configuration and storage">
        <ClassSelect p={p} value={f.cls} onChange={(cls) => setF({ ...f, cls })} />
        <div className="aws-row">
          <Field label="Storage type">
            <select value={storageType} onChange={(e) => setStorageType(e.target.value)}>
              <option value="gp3">General Purpose SSD (gp3)</option>
              <option value="gp2">General Purpose SSD (gp2)</option>
            </select>
          </Field>
          <Field label="Allocated storage" description="GiB. It can grow later, never shrink.">
            <input value={f.storage} inputMode="numeric" onChange={(e) => setF({ ...f, storage: e.target.value })} />
          </Field>
        </div>
      </Container>
      <CallError p={p} k="subnetGroups" what="subnet groups" />
      <Connectivity p={p} ctx={ctx} w={where} set={setWhere} />
      <Container title="Additional configuration">
        <Field label="Initial database name" description="If you do not specify a database name, Amazon RDS does not create a database.">
          <input value={dbName} onChange={(e) => setDbName(e.target.value)} autoCapitalize="off" />
        </Field>
        <Field label="Backup retention period" description="Days (0-35) that automatic backups are kept. 0 turns them off.">
          <input value={retention} inputMode="numeric" onChange={(e) => setRetention(e.target.value)} />
        </Field>
        <label className="aws-check">
          <input type="checkbox" checked={encrypt} onChange={(e) => setEncrypt(e.target.checked)} />
          <span>
            Enable encryption <small className="muted">Decided now: a running database can&apos;t be encrypted later.</small>
          </span>
        </label>
        {encrypt && <KeySelect p={p} value={key} onChange={setKey} />}
        <label className="aws-check">
          <input type="checkbox" checked={f.protect} onChange={(e) => setF({ ...f, protect: e.target.checked })} />
          <span>
            Enable deletion protection <small className="muted">Protects the database from being deleted accidentally.</small>
          </span>
        </label>
      </Container>
      <Container title="Estimated monthly costs">
        <Cost p={p} cls={f.cls} multiAz={f.multiAz === 'yes'} storage={f.storage} />
      </Container>
      <FormActions ctx={ctx} back="/rds/databases" label="Create database" disabled={!id || !user || !pw || pw !== pw2 || !whole(f.storage) || !whole(retention)} onSubmit={create} />
    </div>
  );
}

// ------------------------------------------------------------------ modify

export function ModifyDatabase({ p, ctx, db }: { p: Page; ctx: Ctx; db: Db }) {
  const id = db.DBInstanceIdentifier;
  const back = `/rds/databases/${id}`;
  const currentSgs = db.VpcSecurityGroups.map((g) => g.VpcSecurityGroupId);
  const [cls, setCls] = useState(db.DBInstanceClass);
  const [storage, setStorage] = useState(String(db.AllocatedStorage));
  const [multiAz, setMultiAz] = useState<'yes' | 'no'>(db.MultiAZ ? 'yes' : 'no');
  const [sgs, setSgs] = useState(currentSgs);
  const [publicly, setPublicly] = useState<'yes' | 'no'>(db.PubliclyAccessible ? 'yes' : 'no');
  const [pw, setPw] = useState('');
  const [retention, setRetention] = useState(String(db.BackupRetentionPeriod));
  const [protect, setProtect] = useState(db.DeletionProtection);
  const [review, setReview] = useState(false);
  const [when, setWhen] = useState<'window' | 'now'>('window');
  const yes = (v: boolean) => (v ? 'Yes' : 'No');
  const sameSgs = [...sgs].sort().join() === [...currentSgs].sort().join();
  // [attribute, current value, new value, option, waits for the maintenance window]
  const changes: [string, string, string, Record<string, unknown>, boolean][] = [];
  if (cls !== db.DBInstanceClass) changes.push(['DB instance class', db.DBInstanceClass, cls, { 'db-instance-class': cls }, true]);
  if (storage !== String(db.AllocatedStorage)) changes.push(['Allocated storage', `${db.AllocatedStorage} GiB`, `${storage} GiB`, { 'allocated-storage': storage }, true]);
  if ((multiAz === 'yes') !== db.MultiAZ) changes.push(['Multi-AZ deployment', yes(db.MultiAZ), yes(multiAz === 'yes'), { [multiAz === 'yes' ? 'multi-az' : 'no-multi-az']: true }, true]);
  if (!sameSgs) changes.push(['Security groups', currentSgs.join(', '), sgs.join(', '), { 'vpc-security-group-ids': sgs }, false]);
  if ((publicly === 'yes') !== db.PubliclyAccessible) changes.push(['Publicly accessible', yes(db.PubliclyAccessible), yes(publicly === 'yes'), { [publicly === 'yes' ? 'publicly-accessible' : 'no-publicly-accessible']: true }, false]);
  if (pw) changes.push(['Master password', '****', '****', { 'master-user-password': pw }, false]);
  if (retention !== String(db.BackupRetentionPeriod)) changes.push(['Backup retention period', `${db.BackupRetentionPeriod} days`, `${retention} days`, { 'backup-retention-period': retention }, false]);
  if (protect !== db.DeletionProtection) changes.push(['Deletion protection', yes(db.DeletionProtection), yes(protect), { [protect ? 'deletion-protection' : 'no-deletion-protection']: true }, false]);
  const waits = changes.some((c) => c[4]);
  const submit = () => {
    if (!ctx.call('rds', 'modify-db-instance', { 'db-instance-identifier': id, ...Object.assign({}, ...changes.map((c) => c[3])), ...(when === 'now' ? { 'apply-immediately': true } : {}) })) return;
    ctx.flash({ kind: 'success', text: `Successfully modified instance ${id}${waits && when === 'window' ? '. Some changes wait for the maintenance window.' : ''}` });
    ctx.navigate(back);
  };
  if (review)
    return (
      <div className="aws-page">
        <Crumbs ctx={ctx} trail={[['/rds/databases', 'Databases'], [back, id]]} here="Modify DB instance" />
        <Header title={`Modify DB instance: ${id}`} />
        <Container title="Summary of modifications">
          <p className="muted">You are about to submit the following modifications. Only values that will change are displayed.</p>
          <table className="aws-table" aria-label="Summary of modifications">
            <thead>
              <tr>
                <th>Attribute</th>
                <th>Current value</th>
                <th>New value</th>
              </tr>
            </thead>
            <tbody>
              {changes.map(([label, from, to]) => (
                <tr key={label}>
                  <td>{label}</td>
                  <td>{from}</td>
                  <td>{to}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Container>
        {waits && (
          <Container title="Schedule modifications">
            <Radios
              legend="When to apply modifications"
              name="when"
              value={when}
              onChange={setWhen}
              options={[
                ['window', 'Apply during the next scheduled maintenance window', `Current maintenance window: ${db.PreferredMaintenanceWindow} UTC`],
                ['now', 'Apply immediately', 'The modifications in this request are asynchronously applied as soon as possible, regardless of the maintenance window.'],
              ]}
            />
            {when === 'now' && <Alert kind="warning">A new instance class restarts the database: expect an outage of a few minutes, shorter with a Multi-AZ standby.</Alert>}
          </Container>
        )}
        <div className="aws-actions end">
          <button type="button" className="link" onClick={() => ctx.navigate(back)}>
            Cancel
          </button>
          <button type="button" onClick={() => setReview(false)}>
            Back
          </button>
          <button type="button" className="primary" onClick={submit}>
            Modify DB instance
          </button>
        </div>
      </div>
    );
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[['/rds/databases', 'Databases'], [back, id]]} here="Modify DB instance" />
      <Header title={`Modify DB instance: ${id}`} />
      <Container title="Settings">
        <KV items={[['DB engine version', `PostgreSQL ${db.EngineVersion}`], ['DB instance identifier', id]]} />
        <Field label="New master password" description="Leave it empty to keep the current one.">
          <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" />
        </Field>
      </Container>
      <Container title="Instance configuration and storage">
        <ClassSelect p={p} value={cls} onChange={setCls} />
        <Cost p={p} cls={cls} multiAz={multiAz === 'yes'} storage={storage} />
        <Field label="Allocated storage" description="GiB. It can grow, never shrink.">
          <input value={storage} inputMode="numeric" onChange={(e) => setStorage(e.target.value)} />
        </Field>
        <Radios
          legend="Multi-AZ deployment"
          name="multi-az"
          value={multiAz}
          onChange={setMultiAz}
          options={[
            ['yes', 'Create a standby instance (recommended for production usage)'],
            ['no', 'Do not create a standby instance'],
          ]}
        />
      </Container>
      <Container title="Connectivity">
        <SgPicker groups={sgsOf(p).filter((g) => g.VpcId === db.DBSubnetGroup?.VpcId)} value={sgs} onChange={setSgs} />
        <Radios
          legend="Public access"
          name="public"
          value={publicly}
          onChange={setPublicly}
          options={[
            ['yes', 'Publicly accessible'],
            ['no', 'Not publicly accessible'],
          ]}
        />
      </Container>
      <Container title="Additional configuration">
        <Field label="Backup retention period" description="Days (0-35).">
          <input value={retention} inputMode="numeric" onChange={(e) => setRetention(e.target.value)} />
        </Field>
        <label className="aws-check">
          <input type="checkbox" checked={protect} onChange={(e) => setProtect(e.target.checked)} />
          <span>Enable deletion protection</span>
        </label>
      </Container>
      {!changes.length && <p className="muted">Nothing has changed yet.</p>}
      <FormActions ctx={ctx} back={back} label="Continue" disabled={!changes.length || !sgs.length || !whole(storage) || !whole(retention)} onSubmit={() => setReview(true)} />
    </div>
  );
}

// ------------------------------------------------------------------ restore

export function RestoreSnapshot({ p, ctx, s }: { p: Page; ctx: Ctx; s: Snapshot }) {
  const [id, setId] = useState('');
  const [cls, setCls] = useState('db.t3.micro');
  const [multiAz, setMultiAz] = useState<'yes' | 'no'>('no');
  const [where, setWhere] = useWhere(p);
  const submit = () => {
    const ok = ctx.call('rds', 'restore-db-instance-from-db-snapshot', { 'db-instance-identifier': id, 'db-snapshot-identifier': s.DBSnapshotIdentifier, 'db-instance-class': cls, ...whereParams(where), [multiAz === 'yes' ? 'multi-az' : 'no-multi-az']: true });
    if (!ok) return;
    ctx.flash({ kind: 'success', text: `Restoring ${s.DBSnapshotIdentifier} to ${id}` });
    ctx.navigate('/rds/databases');
  };
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[['/rds/snapshots', 'Snapshots']]} here="Restore snapshot" />
      <Header title="Restore snapshot" description="You are creating a new DB instance from a source DB instance at a specified time. The original database is not touched." />
      <Container title="DB instance settings">
        <KV items={[['DB snapshot ID', s.DBSnapshotIdentifier], ['DB engine', `PostgreSQL ${s.EngineVersion}`], ['Master username', s.MasterUsername], ['Encrypted', s.Encrypted ? 'Yes' : 'No']]} />
        <Field label="DB instance identifier" description="A new name: clients need its new endpoint.">
          <input value={id} onChange={(e) => setId(e.target.value)} autoCapitalize="off" />
        </Field>
        <ClassSelect p={p} value={cls} onChange={setCls} />
        <Radios
          legend="Deployment options"
          name="multi-az"
          value={multiAz}
          onChange={setMultiAz}
          options={[
            ['yes', 'Multi-AZ DB instance deployment (2 instances)'],
            ['no', 'Single-AZ DB instance deployment (1 instance)'],
          ]}
        />
      </Container>
      {errOf(p, 'subnetGroups') && <CallError p={p} k="subnetGroups" what="subnet groups" />}
      <Connectivity p={p} ctx={ctx} w={where} set={setWhere} />
      <Alert kind="info">The restored database gets the security groups you choose here, not the ones of the original.</Alert>
      <FormActions ctx={ctx} back="/rds/snapshots" label="Restore DB instance" disabled={!id} onSubmit={submit} />
    </div>
  );
}
