import { useState } from 'react';
import { A, Alert, CallError, Container, date, errOf, Field, Header, KV, Menu, Modal, res, Status, Table, tag, Tabs, type Ctx, type Page } from './common';
import { AutoScaling } from './AutoScaling';
import { LaunchTemplates } from './LaunchTemplates';
import { LoadBalancers } from './LoadBalancers';
import { TargetGroups } from './TargetGroups';

type Tags = { Key: string; Value: string }[];
export interface Instance {
  InstanceId: string;
  InstanceType: string;
  ImageId: string;
  KeyName?: string;
  LaunchTime: string;
  Placement: { AvailabilityZone: string };
  PrivateIpAddress?: string;
  PrivateDnsName?: string;
  PublicIpAddress?: string;
  PublicDnsName?: string;
  State: { Name: string };
  SubnetId?: string;
  VpcId?: string;
  SecurityGroups: { GroupId: string; GroupName: string }[];
  BlockDeviceMappings: { DeviceName: string; Ebs: { VolumeId: string } }[];
  Tags?: Tags;
}
interface Perm {
  IpProtocol: string;
  FromPort?: number;
  ToPort?: number;
  IpRanges: { CidrIp: string }[];
  UserIdGroupPairs: { GroupId: string }[];
}
export interface Sg {
  GroupId: string;
  GroupName: string;
  Description: string;
  VpcId: string;
  IpPermissions: Perm[];
  IpPermissionsEgress: Perm[];
  Tags?: Tags;
}
interface Volume {
  VolumeId: string;
  Size: number;
  VolumeType: string;
  State: string;
  AvailabilityZone: string;
  CreateTime: string;
  Attachments: { InstanceId: string; Device: string }[];
  Tags?: Tags;
}

export const instancesOf = (p: Page, key = 'instances') => res<{ Reservations: { Instances: Instance[] }[] }>(p, key)?.Reservations.flatMap((r) => r.Instances) ?? [];
export const sgsOf = (p: Page) => res<{ SecurityGroups: Sg[] }>(p, 'securityGroups')?.SecurityGroups ?? [];

export function Ec2({ p, ctx }: { p: Page; ctx: Ctx }) {
  switch (p.view) {
    case 'instances':
      return p.id ? <InstanceDetail p={p} ctx={ctx} /> : <Instances p={p} ctx={ctx} />;
    case 'launch':
      return <Launch p={p} ctx={ctx} />;
    case 'security-groups':
      return p.id === 'create' ? <CreateSg p={p} ctx={ctx} /> : p.id ? <SgDetail p={p} ctx={ctx} /> : <SecurityGroups p={p} ctx={ctx} />;
    case 'key-pairs':
      return <KeyPairs p={p} ctx={ctx} />;
    case 'volumes':
      return <Volumes p={p} ctx={ctx} />;
    case 'elastic-ips':
      return <ElasticIps p={p} ctx={ctx} />;
    case 'load-balancers':
      return <LoadBalancers p={p} ctx={ctx} />;
    case 'target-groups':
      return <TargetGroups p={p} ctx={ctx} />;
    case 'launch-templates':
      return <LaunchTemplates p={p} ctx={ctx} />;
    case 'auto-scaling-groups':
      return <AutoScaling p={p} ctx={ctx} />;
    default:
      return <Dashboard p={p} ctx={ctx} />;
  }
}

function Dashboard({ p, ctx }: { p: Page; ctx: Ctx }) {
  const count = (k: string, list: string) => {
    const r = res<Record<string, unknown[]>>(p, k);
    return r ? String(r[list]?.length ?? 0) : '–';
  };
  const instances = instancesOf(p).filter((i) => i.State.Name !== 'terminated');
  const resources: [string, string, string][] = [
    ['Instances (running)', String(instances.filter((i) => i.State.Name === 'running').length), '/ec2/instances'],
    ['Instances (all states)', String(instances.length), '/ec2/instances'],
    ['Security groups', count('securityGroups', 'SecurityGroups'), '/ec2/security-groups'],
    ['Volumes', count('volumes', 'Volumes'), '/ec2/volumes'],
    ['Key pairs', count('keyPairs', 'KeyPairs'), '/ec2/key-pairs'],
    ['Elastic IPs', count('addresses', 'Addresses'), '/ec2/elastic-ips'],
    ['Load balancers', count('loadBalancers', 'LoadBalancers'), '/ec2/load-balancers'],
    ['Auto Scaling Groups', count('groups', 'AutoScalingGroups'), '/ec2/auto-scaling-groups'],
  ];
  return (
    <div className="aws-page">
      <Header title="EC2 Dashboard" />
      <CallError p={p} k="instances" what="instances" />
      <Container title="Resources" actions={<span className="muted">{p.regions.find((r) => r.id === p.region)?.name}</span>}>
        <div className="aws-resource-grid">
          {resources.map(([label, n, to]) => (
            <A key={label} to={to} ctx={ctx}>
              <span>{label}</span>
              <strong>{n}</strong>
            </A>
          ))}
        </div>
      </Container>
      <Container title="Launch instance">
        <p className="muted">To get started, launch an Amazon EC2 instance, which is a virtual server in the cloud.</p>
        <button type="button" className="primary" onClick={() => ctx.navigate('/ec2/launch')}>
          Launch instance
        </button>
      </Container>
    </div>
  );
}

function stateActions(ctx: Ctx, ids: string[], states: string[], setConfirm: (c: { op: string; ids: string[] } | null) => void): [string, () => void, boolean][] {
  const all = (ok: string[]) => !ids.length || !states.every((s) => ok.includes(s));
  return [
    ['Stop instance', () => setConfirm({ op: 'stop-instances', ids }), all(['running', 'pending'])],
    ['Start instance', () => run(ctx, 'start-instances', ids), all(['stopped'])],
    ['Reboot instance', () => setConfirm({ op: 'reboot-instances', ids }), all(['running'])],
    ['Terminate (delete) instance', () => setConfirm({ op: 'terminate-instances', ids }), !ids.length || states.every((s) => s === 'terminated')],
  ];
}

const VERB: Record<string, [string, string]> = {
  'start-instances': ['Successfully started', 'Start'],
  'stop-instances': ['Successfully stopped', 'Stop'],
  'reboot-instances': ['Successfully rebooted', 'Reboot'],
  'terminate-instances': ['Successfully initiated termination of', 'Terminate'],
};
function run(ctx: Ctx, op: string, ids: string[]) {
  if (ctx.call('ec2', op, { 'instance-ids': ids })) ctx.flash({ kind: 'success', text: `${VERB[op][0]} ${ids.join(', ')}` });
}

function StateConfirm({ c, ctx, onDone }: { c: { op: string; ids: string[] }; ctx: Ctx; onDone: () => void }) {
  const [, verb] = VERB[c.op];
  return (
    <Modal
      title={`${verb} instance?`}
      danger={c.op === 'terminate-instances'}
      confirm={c.op === 'terminate-instances' ? 'Terminate (delete)' : verb}
      onCancel={onDone}
      onConfirm={() => {
        run(ctx, c.op, c.ids);
        onDone();
      }}
    >
      <p>
        {c.op === 'terminate-instances' ? 'On an EBS-backed instance, the root volume is deleted when the instance terminates. Terminated instances cannot be started again.' : c.op === 'stop-instances' ? 'Data on instance store volumes is lost; a new public IPv4 address is assigned when the instance starts again (unless it has an Elastic IP).' : 'The instance reboots.'}
      </p>
      <ul>
        {c.ids.map((i) => (
          <li key={i}>
            <code>{i}</code>
          </li>
        ))}
      </ul>
    </Modal>
  );
}

function Instances({ p, ctx }: { p: Page; ctx: Ctx }) {
  const list = instancesOf(p);
  const [selected, setSelected] = useState<string[]>([]);
  const [confirm, setConfirm] = useState<{ op: string; ids: string[] } | null>(null);
  const states = list.filter((i) => selected.includes(i.InstanceId)).map((i) => i.State.Name);
  return (
    <div className="aws-page">
      <Header
        title="Instances"
        count={list.length}
        actions={
          <>
            <button type="button" aria-label="Refresh" onClick={() => ctx.navigate('/ec2/instances')}>
              ⟳
            </button>
            <button type="button" disabled={selected.length !== 1} onClick={() => ctx.navigate(`/ec2/instances/${selected[0]}?tab=connect`)}>
              Connect
            </button>
            <Menu label="Instance state" disabled={!selected.length} items={stateActions(ctx, selected, states, setConfirm)} />
            <button type="button" className="primary" onClick={() => ctx.navigate('/ec2/launch')}>
              Launch instances
            </button>
          </>
        }
      />
      <CallError p={p} k="instances" what="instances" />
      <Table
        label="instances"
        items={list}
        rowKey={(i) => i.InstanceId}
        selection="multi"
        selected={selected}
        onSelect={setSelected}
        empty="You do not have any instances in this region"
        columns={[
          { header: 'Name', cell: (i) => tag(i.Tags) || '–', text: (i) => tag(i.Tags) },
          { header: 'Instance ID', cell: (i) => <A to={`/ec2/instances/${i.InstanceId}`} ctx={ctx}>{i.InstanceId}</A>, text: (i) => i.InstanceId },
          { header: 'Instance state', cell: (i) => <Status value={i.State.Name} />, text: (i) => i.State.Name },
          { header: 'Instance type', cell: (i) => i.InstanceType, text: (i) => i.InstanceType },
          { header: 'Availability Zone', cell: (i) => i.Placement.AvailabilityZone },
          { header: 'Public IPv4 address', cell: (i) => i.PublicIpAddress ?? '–', text: (i) => i.PublicIpAddress ?? '' },
          { header: 'Private IPv4 address', cell: (i) => i.PrivateIpAddress ?? '–' },
          { header: 'Security group name', cell: (i) => i.SecurityGroups.map((g) => g.GroupName).join(', ') || '–' },
          { header: 'Key name', cell: (i) => i.KeyName ?? '–' },
        ]}
      />
      {confirm && <StateConfirm c={confirm} ctx={ctx} onDone={() => setConfirm(null)} />}
    </div>
  );
}

const portText = (r: Perm) => (r.IpProtocol === '-1' ? 'All' : r.FromPort === r.ToPort ? String(r.FromPort) : `${r.FromPort} - ${r.ToPort}`);
const protoText = (r: Perm) => (r.IpProtocol === '-1' ? 'All' : r.IpProtocol.toUpperCase());
const sources = (r: Perm) => [...r.IpRanges.map((x) => x.CidrIp), ...r.UserIdGroupPairs.map((g) => g.GroupId)];
export const ruleRows = (perms: Perm[]) => perms.flatMap((r, i) => sources(r).map((src) => ({ key: `${i}-${src}`, r, src })));

function RulesTable({ perms, label, ctx }: { perms: Perm[]; label: string; ctx: Ctx }) {
  return (
    <Table
      label={label}
      filter={false}
      items={ruleRows(perms)}
      rowKey={(x) => x.key}
      columns={[
        { header: 'Type', cell: (x) => typeOf(x.r).label },
        { header: 'Protocol', cell: (x) => protoText(x.r) },
        { header: 'Port range', cell: (x) => portText(x.r) },
        { header: label.startsWith('Out') ? 'Destination' : 'Source', cell: (x) => (x.src.startsWith('sg-') ? <A to={`/ec2/security-groups/${x.src}`} ctx={ctx}>{x.src}</A> : x.src) },
      ]}
    />
  );
}

function InstanceDetail({ p, ctx }: { p: Page; ctx: Ctx }) {
  const i = instancesOf(p)[0];
  const [tab, setTab] = useState(p.query.tab ?? 'details');
  const [confirm, setConfirm] = useState<{ op: string; ids: string[] } | null>(null);
  if (!i) return errOf(p, 'instances') ? <CallError p={p} k="instances" what="the instance" /> : <Alert title="Instance not found">The instance {p.id} does not exist in {p.region}.</Alert>;
  const sgs = sgsOf(p).filter((g) => i.SecurityGroups.some((x) => x.GroupId === g.GroupId));
  const vols = (res<{ Volumes: Volume[] }>(p, 'volumes')?.Volumes ?? []).filter((v) => v.Attachments.some((a) => a.InstanceId === i.InstanceId));
  const user = /ubuntu/i.test(i.ImageId) || i.ImageId.startsWith('ami-0') ? 'ubuntu' : 'ec2-user';
  return (
    <div className="aws-page">
      <Header
        title={`Instance summary for ${i.InstanceId}${tag(i.Tags) ? ` (${tag(i.Tags)})` : ''}`}
        actions={
          <>
            <button type="button" aria-label="Refresh" onClick={() => ctx.navigate(`/ec2/instances/${i.InstanceId}`)}>
              ⟳
            </button>
            <button type="button" onClick={() => setTab('connect')}>
              Connect
            </button>
            <Menu label="Instance state" items={stateActions(ctx, [i.InstanceId], [i.State.Name], setConfirm)} />
          </>
        }
      />
      <Container>
        <KV
          items={[
            ['Instance ID', i.InstanceId],
            ['Public IPv4 address', i.PublicIpAddress ?? ''],
            ['Private IPv4 addresses', i.PrivateIpAddress ?? ''],
            ['Instance state', <Status key="s" value={i.State.Name} />],
            ['Public DNS', i.PublicDnsName ?? ''],
            ['Private IP DNS name', i.PrivateDnsName ?? ''],
            ['Instance type', i.InstanceType],
            ['VPC ID', i.VpcId ? <A key="v" to="/vpc/vpcs" ctx={ctx}>{i.VpcId}</A> : ''],
            ['Subnet ID', i.SubnetId ? <A key="sn" to="/vpc/subnets" ctx={ctx}>{i.SubnetId}</A> : ''],
          ]}
        />
      </Container>
      <Tabs tabs={[['details', 'Details'], ['security', 'Security'], ['networking', 'Networking'], ['storage', 'Storage'], ['tags', 'Tags'], ['connect', 'Connect']]} active={tab} onChange={setTab} />
      {tab === 'details' && (
        <Container title="Instance details">
          <KV items={[['AMI ID', i.ImageId], ['Launch time', date(i.LaunchTime)], ['Key pair assigned at launch', i.KeyName ?? ''], ['Availability Zone', i.Placement.AvailabilityZone], ['Platform', 'Linux/UNIX']]} />
        </Container>
      )}
      {tab === 'security' && (
        <Container title="Security details">
          <KV items={[['Security groups', <span key="g">{i.SecurityGroups.map((g) => <A key={g.GroupId} to={`/ec2/security-groups/${g.GroupId}`} ctx={ctx}>{`${g.GroupId} (${g.GroupName}) `}</A>)}</span>]]} />
          <h3>Inbound rules</h3>
          <RulesTable perms={sgs.flatMap((g) => g.IpPermissions)} label="Inbound rules" ctx={ctx} />
          <h3>Outbound rules</h3>
          <RulesTable perms={sgs.flatMap((g) => g.IpPermissionsEgress)} label="Outbound rules" ctx={ctx} />
        </Container>
      )}
      {tab === 'networking' && (
        <Container title="Networking details">
          <KV items={[['Public IPv4 address', i.PublicIpAddress ?? ''], ['Private IPv4 address', i.PrivateIpAddress ?? ''], ['VPC ID', i.VpcId ?? ''], ['Subnet ID', i.SubnetId ?? ''], ['Availability Zone', i.Placement.AvailabilityZone]]} />
        </Container>
      )}
      {tab === 'storage' && (
        <Container title="Block devices">
          <Table label="block devices" filter={false} items={vols} rowKey={(v) => v.VolumeId} columns={[{ header: 'Volume ID', cell: (v) => v.VolumeId }, { header: 'Device name', cell: (v) => v.Attachments[0]?.Device ?? '' }, { header: 'Volume size (GiB)', cell: (v) => v.Size }, { header: 'Attachment status', cell: () => <Status value="attached" /> }]} />
        </Container>
      )}
      {tab === 'tags' && (
        <Container title="Tags">
          <Table label="tags" filter={false} items={i.Tags ?? []} rowKey={(t) => t.Key} columns={[{ header: 'Key', cell: (t) => t.Key }, { header: 'Value', cell: (t) => t.Value }]} />
        </Container>
      )}
      {tab === 'connect' && (
        <Container title="SSH client">
          {i.State.Name !== 'running' && <Alert kind="warning">The instance is {i.State.Name}: you can connect once it is running.</Alert>}
          {!i.PublicIpAddress && <Alert kind="warning">This instance has no public IPv4 address. Connect from a host in the same VPC (a bastion), for example with <code>ssh -J</code>.</Alert>}
          <ol className="aws-steps">
            <li>Open an SSH client (the terminal below).</li>
            <li>Locate your private key file{i.KeyName ? <> (<code>{i.KeyName}.pem</code>, in <code>~/Downloads</code> if you created it here)</> : ''}.</li>
            <li>
              Run this command, if necessary, to ensure your key is not publicly viewable: <pre>{`chmod 400 "${i.KeyName ?? 'key'}.pem"`}</pre>
            </li>
            <li>
              Connect to your instance using its Public DNS: <pre>{`ssh -i "${i.KeyName ?? 'key'}.pem" ${user}@${i.PublicDnsName || i.PublicIpAddress || i.PrivateIpAddress}`}</pre>
            </li>
          </ol>
          <p className="muted">Security groups must allow SSH (port 22) from your address. EC2 Instance Connect and Session Manager are not simulated.</p>
        </Container>
      )}
      {confirm && <StateConfirm c={confirm} ctx={ctx} onDone={() => setConfirm(null)} />}
    </div>
  );
}

// ------------------------------------------------------------------ security group rules

const RULE_TYPES: { label: string; protocol: string; port?: string }[] = [
  { label: 'Custom TCP', protocol: 'tcp' },
  { label: 'Custom UDP', protocol: 'udp' },
  { label: 'All traffic', protocol: '-1', port: 'All' },
  { label: 'All TCP', protocol: 'tcp', port: '0-65535' },
  { label: 'SSH', protocol: 'tcp', port: '22' },
  { label: 'HTTP', protocol: 'tcp', port: '80' },
  { label: 'HTTPS', protocol: 'tcp', port: '443' },
  { label: 'PostgreSQL', protocol: 'tcp', port: '5432' },
  { label: 'MYSQL/Aurora', protocol: 'tcp', port: '3306' },
  { label: 'Custom ICMP - IPv4', protocol: 'icmp', port: 'All' },
];
function typeOf(r: Perm) {
  const port = r.IpProtocol === '-1' ? 'All' : r.FromPort === r.ToPort ? String(r.FromPort) : `${r.FromPort}-${r.ToPort}`;
  return RULE_TYPES.find((t) => t.protocol === r.IpProtocol && t.port === port) ?? RULE_TYPES.find((t) => t.protocol === r.IpProtocol && !t.port) ?? { label: r.IpProtocol === 'icmp' ? 'Custom ICMP - IPv4' : r.IpProtocol, protocol: r.IpProtocol };
}

export interface RuleRow {
  type: string;
  port: string;
  source: string;
}
export const rowsOf = (perms: Perm[]): RuleRow[] => ruleRows(perms).map(({ r, src }) => ({ type: typeOf(r).label, port: r.IpProtocol === '-1' || r.IpProtocol === 'icmp' ? 'All' : r.FromPort === r.ToPort ? String(r.FromPort) : `${r.FromPort}-${r.ToPort}`, source: src }));
const keyOf = (r: RuleRow) => {
  const t = RULE_TYPES.find((x) => x.label === r.type)!;
  return `${t.protocol}|${t.port ?? r.port}|${r.source}`;
};
/** CLI-style options for authorize/revoke of one rule. */
function ruleParams(groupId: string, r: RuleRow) {
  const t = RULE_TYPES.find((x) => x.label === r.type)!;
  const port = t.port ?? r.port;
  return { 'group-id': groupId, protocol: t.protocol === '-1' ? 'all' : t.protocol, ...(t.protocol === '-1' || t.protocol === 'icmp' ? {} : { port }), ...(r.source.startsWith('sg-') ? { 'source-group': r.source } : { cidr: r.source }) };
}
function ruleError(r: RuleRow): string | undefined {
  const t = RULE_TYPES.find((x) => x.label === r.type)!;
  if (!t.port && !/^\d+(-\d+)?$/.test(r.port)) return 'Port range must be a number (22) or a range (8000-8080)';
  if (!r.source.startsWith('sg-') && !/^\d+\.\d+\.\d+\.\d+\/\d+$/.test(r.source)) return 'Source must be a CIDR block (0.0.0.0/0, 203.0.113.10/32) or a security group (sg-...)';
  return undefined;
}

function RuleEditor({ rows, setRows, label }: { rows: RuleRow[]; setRows: (r: RuleRow[]) => void; label: string }) {
  const set = (i: number, patch: Partial<RuleRow>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="aws-rules">
      {rows.map((r, i) => {
        const t = RULE_TYPES.find((x) => x.label === r.type)!;
        const err = ruleError(r);
        return (
          <div key={i} className="aws-rule">
            <Field label="Type">
              <select aria-label={`${label} rule ${i + 1} type`} value={r.type} onChange={(e) => set(i, { type: e.target.value, port: RULE_TYPES.find((x) => x.label === e.target.value)!.port ?? '' })}>
                {RULE_TYPES.map((x) => (
                  <option key={x.label}>{x.label}</option>
                ))}
              </select>
            </Field>
            <Field label="Port range">
              <input aria-label={`${label} rule ${i + 1} port range`} value={t.port ?? r.port} disabled={!!t.port} onChange={(e) => set(i, { port: e.target.value })} />
            </Field>
            <Field label="Source" error={err}>
              <input aria-label={`${label} rule ${i + 1} source`} value={r.source} list="aws-sources" placeholder="0.0.0.0/0" onChange={(e) => set(i, { source: e.target.value.trim() })} />
            </Field>
            <button type="button" className="aws-rule-del" onClick={() => setRows(rows.filter((_, j) => j !== i))}>
              Delete
            </button>
          </div>
        );
      })}
      <datalist id="aws-sources">
        <option value="0.0.0.0/0">Anywhere-IPv4</option>
        <option value="203.0.113.10/32">My IP</option>
      </datalist>
      <button type="button" onClick={() => setRows([...rows, { type: 'Custom TCP', port: '', source: '' }])}>
        Add rule
      </button>
    </div>
  );
}

function SecurityGroups({ p, ctx }: { p: Page; ctx: Ctx }) {
  const list = sgsOf(p);
  const [selected, setSelected] = useState<string[]>([]);
  const [del, setDel] = useState(false);
  return (
    <div className="aws-page">
      <Header
        title="Security Groups"
        count={list.length}
        actions={
          <>
            <Menu label="Actions" disabled={!selected.length} items={[['Delete security groups', () => setDel(true)], ['Edit inbound rules', () => ctx.navigate(`/ec2/security-groups/${selected[0]}?edit=inbound`), selected.length !== 1]]} />
            <button type="button" className="primary" onClick={() => ctx.navigate('/ec2/security-groups/create')}>
              Create security group
            </button>
          </>
        }
      />
      <CallError p={p} k="securityGroups" what="security groups" />
      <Table
        label="security groups"
        items={list}
        rowKey={(g) => g.GroupId}
        selection="multi"
        selected={selected}
        onSelect={setSelected}
        columns={[
          { header: 'Name', cell: (g) => tag(g.Tags) || '–', text: (g) => tag(g.Tags) },
          { header: 'Security group ID', cell: (g) => <A to={`/ec2/security-groups/${g.GroupId}`} ctx={ctx}>{g.GroupId}</A>, text: (g) => g.GroupId },
          { header: 'Security group name', cell: (g) => g.GroupName, text: (g) => g.GroupName },
          { header: 'VPC ID', cell: (g) => g.VpcId },
          { header: 'Description', cell: (g) => g.Description, text: (g) => g.Description },
          { header: 'Inbound rules count', cell: (g) => `${ruleRows(g.IpPermissions).length} Permission entries` },
        ]}
      />
      {del && (
        <Modal
          title="Delete security groups"
          danger
          confirm="Delete"
          confirmText="delete"
          onCancel={() => setDel(false)}
          onConfirm={() => {
            const done = selected.filter((id) => ctx.call('ec2', 'delete-security-group', { 'group-id': id }));
            if (done.length) ctx.flash({ kind: 'success', text: `Successfully deleted ${done.join(', ')}` });
            setDel(false);
            setSelected([]);
          }}
        >
          <p>Delete {selected.join(', ')}? A security group still used by an instance or another group's rules cannot be deleted.</p>
        </Modal>
      )}
    </div>
  );
}

function SgDetail({ p, ctx }: { p: Page; ctx: Ctx }) {
  const g = sgsOf(p).find((x) => x.GroupId === p.id);
  const [tab, setTab] = useState(p.query.edit === 'outbound' ? 'outbound' : 'inbound');
  const [editing, setEditing] = useState<'inbound' | 'outbound' | null>(p.query.edit === 'inbound' || p.query.edit === 'outbound' ? p.query.edit : null);
  const [rows, setRows] = useState<RuleRow[]>(() => (g ? rowsOf(editing === 'outbound' ? g.IpPermissionsEgress : g.IpPermissions) : []));
  if (!g) return errOf(p, 'securityGroups') ? <CallError p={p} k="securityGroups" what="the security group" /> : <Alert title="Security group not found">The security group {p.id} does not exist in {p.region}.</Alert>;
  const edit = (which: 'inbound' | 'outbound') => {
    setRows(rowsOf(which === 'outbound' ? g.IpPermissionsEgress : g.IpPermissions));
    setEditing(which);
  };
  const save = () => {
    if (rows.some(ruleError)) return;
    const before = rowsOf(editing === 'outbound' ? g.IpPermissionsEgress : g.IpPermissions);
    const egress = editing === 'outbound' ? 'egress' : 'ingress';
    const removed = before.filter((b) => !rows.some((r) => keyOf(r) === keyOf(b)));
    const added = rows.filter((r) => !before.some((b) => keyOf(b) === keyOf(r)));
    for (const r of removed) if (!ctx.call('ec2', `revoke-security-group-${egress}`, ruleParams(g.GroupId, r))) return;
    for (const r of added) if (!ctx.call('ec2', `authorize-security-group-${egress}`, ruleParams(g.GroupId, r))) return;
    ctx.flash({ kind: 'success', text: `${editing === 'outbound' ? 'Outbound' : 'Inbound'} security group rules successfully modified on security group (${g.GroupId} | ${g.GroupName})` });
    setEditing(null);
  };
  if (editing)
    return (
      <div className="aws-page">
        <Header title={`Edit ${editing} rules`} description={`${editing === 'inbound' ? 'Inbound' : 'Outbound'} rules control the ${editing === 'inbound' ? 'incoming' : 'outgoing'} traffic that's allowed ${editing === 'inbound' ? 'to reach' : 'to leave'} the instance.`} />
        <Container title={`${editing === 'inbound' ? 'Inbound' : 'Outbound'} rules`}>
          <RuleEditor rows={rows} setRows={setRows} label={editing === 'inbound' ? 'Inbound' : 'Outbound'} />
        </Container>
        <div className="aws-actions end">
          <button type="button" className="link" onClick={() => setEditing(null)}>
            Cancel
          </button>
          <button type="button" className="primary" disabled={rows.some((r) => !!ruleError(r))} onClick={save}>
            Save rules
          </button>
        </div>
      </div>
    );
  return (
    <div className="aws-page">
      <Header title={`${g.GroupId} - ${g.GroupName}`} />
      <Container title="Details">
        <KV items={[['Security group name', g.GroupName], ['Security group ID', g.GroupId], ['Description', g.Description], ['VPC ID', g.VpcId], ['Inbound rules count', `${ruleRows(g.IpPermissions).length} Permission entries`], ['Outbound rules count', `${ruleRows(g.IpPermissionsEgress).length} Permission entries`]]} />
      </Container>
      <Tabs tabs={[['inbound', 'Inbound rules'], ['outbound', 'Outbound rules']]} active={tab} onChange={setTab} />
      <Container
        title={tab === 'inbound' ? 'Inbound rules' : 'Outbound rules'}
        actions={
          <button type="button" onClick={() => edit(tab === 'inbound' ? 'inbound' : 'outbound')}>
            Edit {tab} rules
          </button>
        }
      >
        <RulesTable perms={tab === 'inbound' ? g.IpPermissions : g.IpPermissionsEgress} label={tab === 'inbound' ? 'Inbound rules' : 'Outbound rules'} ctx={ctx} />
      </Container>
    </div>
  );
}

function CreateSg({ p, ctx }: { p: Page; ctx: Ctx }) {
  const vpcs = res<{ Vpcs: { VpcId: string; IsDefault: boolean; CidrBlock: string; Tags?: Tags }[] }>(p, 'vpcs')?.Vpcs ?? [];
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [vpc, setVpc] = useState(vpcs.find((v) => v.IsDefault)?.VpcId ?? vpcs[0]?.VpcId ?? '');
  const [rows, setRows] = useState<RuleRow[]>([]);
  const create = () => {
    const r = ctx.call<{ GroupId: string }>('ec2', 'create-security-group', { 'group-name': name, description, 'vpc-id': vpc });
    if (!r) return;
    for (const row of rows) if (!ctx.call('ec2', 'authorize-security-group-ingress', ruleParams(r.GroupId, row))) return ctx.navigate(`/ec2/security-groups/${r.GroupId}`);
    ctx.flash({ kind: 'success', text: `Security group (${r.GroupId} | ${name}) was created successfully` });
    ctx.navigate(`/ec2/security-groups/${r.GroupId}`);
  };
  return (
    <div className="aws-page">
      <Header title="Create security group" description="A security group acts as a virtual firewall for your instance to control inbound and outbound traffic." />
      <Container title="Basic details">
        <Field label="Security group name">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="MyWebServerGroup" />
        </Field>
        <Field label="Description">
          <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Allows SSH access to developers" />
        </Field>
        <Field label="VPC">
          <select value={vpc} onChange={(e) => setVpc(e.target.value)}>
            {vpcs.map((v) => (
              <option key={v.VpcId} value={v.VpcId}>
                {v.VpcId} {tag(v.Tags) ? `(${tag(v.Tags)})` : v.IsDefault ? '(default)' : ''} {v.CidrBlock}
              </option>
            ))}
          </select>
        </Field>
      </Container>
      <Container title="Inbound rules">
        <RuleEditor rows={rows} setRows={setRows} label="Inbound" />
      </Container>
      <Container title="Outbound rules">
        <p className="muted">All traffic to 0.0.0.0/0 (the default for a new security group).</p>
      </Container>
      <div className="aws-actions end">
        <button type="button" className="link" onClick={() => ctx.navigate('/ec2/security-groups')}>
          Cancel
        </button>
        <button type="button" className="primary" disabled={!name || !description || rows.some((r) => !!ruleError(r))} onClick={create}>
          Create security group
        </button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ launch wizard

/** Create a key pair and save its .pem in ~/Downloads, as the browser does. */
export function createKeyPair(ctx: Ctx, name: string): boolean {
  const k = ctx.call<{ KeyMaterial: string; KeyName: string }>('ec2', 'create-key-pair', { 'key-name': name });
  if (!k) return false;
  const d = ctx.api('POST', '/api/download', { name: `${name}.pem`, content: k.KeyMaterial });
  ctx.flash({ kind: 'success', text: <>Successfully created key pair {name}. The private key was downloaded to <code>{d.ok ? (d.data as { path: string }).path : `~/Downloads/${name}.pem`}</code>.</> });
  return true;
}

function KeyPairDialog({ ctx, onDone }: { ctx: Ctx; onDone: (name?: string) => void }) {
  const [name, setName] = useState('');
  return (
    <Modal
      title="Create key pair"
      confirm="Create key pair"
      onCancel={() => onDone()}
      onConfirm={() => {
        if (createKeyPair(ctx, name)) onDone(name);
      }}
    >
      <Field label="Key pair name" description="The name can include up to 255 ASCII characters.">
        <input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      </Field>
      <p className="muted">Key pair type: RSA. Private key file format: .pem (for use with OpenSSH). The file is saved in ~/Downloads.</p>
    </Modal>
  );
}

function Launch({ p, ctx }: { p: Page; ctx: Ctx }) {
  const images = res<{ Images: { ImageId: string; Name: string; Description: string; Public: boolean }[] }>(p, 'images')?.Images ?? [];
  const types = (p.instanceTypes as { name: string; vcpu: number; memMb: number; hourly: number }[]) ?? [];
  const keys = res<{ KeyPairs: { KeyName: string }[] }>(p, 'keyPairs')?.KeyPairs ?? [];
  const vpcs = res<{ Vpcs: { VpcId: string; IsDefault: boolean; CidrBlock: string; Tags?: Tags }[] }>(p, 'vpcs')?.Vpcs ?? [];
  const subnets = res<{ Subnets: { SubnetId: string; VpcId: string; AvailabilityZone: string; CidrBlock: string; MapPublicIpOnLaunch: boolean; Tags?: Tags }[] }>(p, 'subnets')?.Subnets ?? [];
  const sgs = sgsOf(p);
  const [name, setName] = useState('');
  const [ami, setAmi] = useState(images.find((i) => i.Public)?.ImageId ?? images[0]?.ImageId ?? '');
  const [type, setType] = useState(types.find((t) => t.name === 't3.micro')?.name ?? types[0]?.name ?? '');
  const [key, setKey] = useState('');
  const [newKey, setNewKey] = useState(false);
  const [vpc, setVpc] = useState(vpcs.find((v) => v.IsDefault)?.VpcId ?? vpcs[0]?.VpcId ?? '');
  const [subnet, setSubnet] = useState('');
  const [publicIp, setPublicIp] = useState<'enable' | 'disable' | ''>('');
  const [fw, setFw] = useState<'create' | 'select'>('create');
  const [allow, setAllow] = useState({ ssh: true, sshFrom: '0.0.0.0/0', https: false, http: false });
  const [chosen, setChosen] = useState<string[]>([]);
  const [userData, setUserData] = useState('');
  const [count, setCount] = useState(1);
  const [noKey, setNoKey] = useState(false);
  const vpcSubnets = subnets.filter((s) => s.VpcId === vpc);
  const sub = vpcSubnets.find((s) => s.SubnetId === subnet);
  const autoIp = publicIp ? publicIp === 'enable' : sub ? sub.MapPublicIpOnLaunch : vpcSubnets[0]?.MapPublicIpOnLaunch;
  const t = types.find((x) => x.name === type);
  const launch = (withoutKey = false) => {
    if (!key && !withoutKey) return setNoKey(true);
    let groups = chosen;
    if (fw === 'create') {
      const n = sgs.filter((g) => g.GroupName.startsWith('launch-wizard-')).length + 1;
      const g = ctx.call<{ GroupId: string }>('ec2', 'create-security-group', { 'group-name': `launch-wizard-${n}`, description: `launch-wizard-${n} created ${new Date(p.now).toISOString().replace('T', ' ').slice(0, 19)}`, 'vpc-id': vpc });
      if (!g) return;
      const rules = [allow.ssh && { port: '22', cidr: allow.sshFrom }, allow.https && { port: '443', cidr: '0.0.0.0/0' }, allow.http && { port: '80', cidr: '0.0.0.0/0' }].filter(Boolean) as { port: string; cidr: string }[];
      for (const r of rules) if (!ctx.call('ec2', 'authorize-security-group-ingress', { 'group-id': g.GroupId, protocol: 'tcp', port: r.port, cidr: r.cidr })) return;
      groups = [g.GroupId];
    }
    const r = ctx.call<{ Instances: { InstanceId: string }[] }>('ec2', 'run-instances', {
      'image-id': ami,
      'instance-type': type,
      count,
      ...(key ? { 'key-name': key } : {}),
      ...(groups.length ? { 'security-group-ids': groups } : {}),
      ...(subnet ? { 'subnet-id': subnet } : vpc && !vpcs.find((v) => v.VpcId === vpc)?.IsDefault && vpcSubnets[0] ? { 'subnet-id': vpcSubnets[0].SubnetId } : {}),
      ...(publicIp === 'enable' ? { 'associate-public-ip-address': true } : publicIp === 'disable' ? { 'no-associate-public-ip-address': true } : {}),
      ...(userData.trim() ? { 'user-data': userData } : {}),
      ...(name ? { 'tag-specifications': [`ResourceType=instance,Tags=[{Key=Name,Value=${name}}]`] } : {}),
    });
    if (!r) return;
    ctx.flash({ kind: 'success', text: `Successfully initiated launch of instance (${r.Instances.map((i) => i.InstanceId).join(', ')})` });
    ctx.navigate('/ec2/instances');
  };
  return (
    <div className="aws-page aws-launch">
      <Header title="Launch an instance" description="Amazon EC2 allows you to create virtual machines, or instances, that run on the AWS Cloud." />
      <div className="aws-launch-cols">
        <div>
          <Container title="Name and tags">
            <Field label="Name">
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. My Web Server" />
            </Field>
          </Container>
          <Container title="Application and OS Images (Amazon Machine Image)">
            <CallError p={p} k="images" what="images" />
            <div className="aws-amis" role="radiogroup" aria-label="Amazon Machine Image">
              {images.map((i) => (
                <label key={i.ImageId} className={ami === i.ImageId ? 'on' : ''}>
                  <input type="radio" name="ami" checked={ami === i.ImageId} onChange={() => setAmi(i.ImageId)} />
                  <span>
                    <strong>{i.Public ? i.Description : i.Name}</strong>
                    <small className="muted">
                      {i.ImageId} {i.Public ? '(Quick Start)' : '(My AMIs)'}
                    </small>
                  </span>
                </label>
              ))}
            </div>
          </Container>
          <Container title="Instance type">
            <Field label="Instance type">
              <select value={type} onChange={(e) => setType(e.target.value)}>
                {types.map((x) => (
                  <option key={x.name} value={x.name}>
                    {x.name} · {x.vcpu} vCPU · {x.memMb >= 1024 ? `${x.memMb / 1024} GiB` : `${x.memMb} MiB`} Memory · On-Demand Linux ${x.hourly} per Hour
                  </option>
                ))}
              </select>
            </Field>
          </Container>
          <Container title="Key pair (login)">
            <Field label="Key pair name" description="You can use a key pair to securely connect to your instance.">
              <div className="aws-row">
                <select value={key} onChange={(e) => setKey(e.target.value)}>
                  <option value="">Proceed without a key pair (Not recommended)</option>
                  {keys.map((k) => (
                    <option key={k.KeyName}>{k.KeyName}</option>
                  ))}
                </select>
                <button type="button" className="link" onClick={() => setNewKey(true)}>
                  Create new key pair
                </button>
              </div>
            </Field>
          </Container>
          <Container title="Network settings">
            <Field label="VPC">
              <select
                value={vpc}
                onChange={(e) => {
                  setVpc(e.target.value);
                  setSubnet('');
                }}
              >
                {vpcs.map((v) => (
                  <option key={v.VpcId} value={v.VpcId}>
                    {v.VpcId} {tag(v.Tags) ? `(${tag(v.Tags)})` : v.IsDefault ? '(default)' : ''}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Subnet">
              <select value={subnet} onChange={(e) => setSubnet(e.target.value)}>
                <option value="">No preference</option>
                {vpcSubnets.map((s) => (
                  <option key={s.SubnetId} value={s.SubnetId}>
                    {s.SubnetId} {tag(s.Tags) ? `(${tag(s.Tags)})` : ''} · {s.AvailabilityZone} · {s.CidrBlock}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Auto-assign public IP">
              <select value={publicIp || (autoIp ? 'enable' : 'disable')} onChange={(e) => setPublicIp(e.target.value as 'enable' | 'disable')}>
                <option value="enable">Enable</option>
                <option value="disable">Disable</option>
              </select>
            </Field>
            <fieldset className="aws-radios">
              <legend>Firewall (security groups)</legend>
              <label>
                <input type="radio" checked={fw === 'create'} onChange={() => setFw('create')} /> Create security group
              </label>
              <label>
                <input type="radio" checked={fw === 'select'} onChange={() => setFw('select')} /> Select existing security group
              </label>
            </fieldset>
            {fw === 'create' ? (
              <div className="aws-checks">
                <label>
                  <input type="checkbox" checked={allow.ssh} onChange={(e) => setAllow({ ...allow, ssh: e.target.checked })} /> Allow SSH traffic from
                  <select aria-label="SSH source" value={allow.sshFrom} disabled={!allow.ssh} onChange={(e) => setAllow({ ...allow, sshFrom: e.target.value })}>
                    <option value="0.0.0.0/0">Anywhere 0.0.0.0/0</option>
                    <option value="203.0.113.10/32">My IP 203.0.113.10/32</option>
                  </select>
                </label>
                <label>
                  <input type="checkbox" checked={allow.https} onChange={(e) => setAllow({ ...allow, https: e.target.checked })} /> Allow HTTPS traffic from the internet
                </label>
                <label>
                  <input type="checkbox" checked={allow.http} onChange={(e) => setAllow({ ...allow, http: e.target.checked })} /> Allow HTTP traffic from the internet
                </label>
                {allow.ssh && allow.sshFrom === '0.0.0.0/0' && <Alert kind="warning">Rules with source of 0.0.0.0/0 allow all IP addresses to access your instance. We recommend setting security group rules to allow access from known IP addresses only.</Alert>}
              </div>
            ) : (
              <Field label="Common security groups">
                <select multiple value={chosen} onChange={(e) => setChosen([...e.target.selectedOptions].map((o) => o.value))} size={Math.min(6, Math.max(2, sgs.filter((g) => g.VpcId === vpc).length))}>
                  {sgs
                    .filter((g) => g.VpcId === vpc)
                    .map((g) => (
                      <option key={g.GroupId} value={g.GroupId}>
                        {g.GroupName} {g.GroupId}
                      </option>
                    ))}
                </select>
              </Field>
            )}
          </Container>
          <Container title="Configure storage">
            <p>1x 8 GiB gp3 Root volume (Not encrypted)</p>
            <p className="muted">opsipelago: the root volume size is fixed in the simulation.</p>
          </Container>
          <Container title="Advanced details">
            <Field label="User data - optional" description="Commands that run as root on the first boot (cloud-init).">
              <textarea className="mono" rows={6} value={userData} onChange={(e) => setUserData(e.target.value)} placeholder={'#!/bin/bash\napt-get update\napt-get install -y nginx'} />
            </Field>
          </Container>
        </div>
        <aside className="aws-summary">
          <Container title="Summary">
            <Field label="Number of instances">
              <input type="number" min={1} max={10} value={count} onChange={(e) => setCount(Math.max(1, Math.min(10, Number(e.target.value) || 1)))} />
            </Field>
            <KV items={[['Software Image (AMI)', images.find((i) => i.ImageId === ami)?.Description ?? ami], ['Virtual server type (instance type)', type], ['Firewall (security group)', fw === 'create' ? 'New security group' : chosen.join(', ') || 'default'], ['Storage (volumes)', '1 volume(s) - 8 GiB']]} />
            {t && <p className="muted">On-Demand: ${(t.hourly * 730 * count).toFixed(2)} per month if left running.</p>}
            <div className="aws-actions end">
              <button type="button" className="link" onClick={() => ctx.navigate('/ec2/instances')}>
                Cancel
              </button>
              <button type="button" className="primary" onClick={() => launch()}>
                Launch instance
              </button>
            </div>
          </Container>
        </aside>
      </div>
      {newKey && (
        <KeyPairDialog
          ctx={ctx}
          onDone={(n) => {
            setNewKey(false);
            if (n) setKey(n);
          }}
        />
      )}
      {noKey && (
        <Modal title="Proceed without a key pair?" confirm="Proceed without key pair" onCancel={() => setNoKey(false)} onConfirm={() => {
            setNoKey(false);
            launch(true);
          }}>
          <p>You will not be able to connect to the instance over SSH unless the AMI you choose is configured to allow users another way to log in.</p>
        </Modal>
      )}
    </div>
  );
}

function KeyPairs({ p, ctx }: { p: Page; ctx: Ctx }) {
  const list = res<{ KeyPairs: { KeyName: string; KeyPairId: string; KeyFingerprint: string; KeyType: string; CreateTime: string }[] }>(p, 'keyPairs')?.KeyPairs ?? [];
  const [selected, setSelected] = useState<string[]>([]);
  const [create, setCreate] = useState(false);
  const [del, setDel] = useState(false);
  return (
    <div className="aws-page">
      <Header
        title="Key pairs"
        count={list.length}
        actions={
          <>
            <Menu label="Actions" disabled={!selected.length} items={[['Delete', () => setDel(true)]]} />
            <button type="button" className="primary" onClick={() => setCreate(true)}>
              Create key pair
            </button>
          </>
        }
      />
      <CallError p={p} k="keyPairs" what="key pairs" />
      <Table label="key pairs" items={list} rowKey={(k) => k.KeyName} selection="multi" selected={selected} onSelect={setSelected} columns={[{ header: 'Name', cell: (k) => k.KeyName, text: (k) => k.KeyName }, { header: 'Type', cell: (k) => k.KeyType }, { header: 'Fingerprint', cell: (k) => <code>{k.KeyFingerprint}</code> }, { header: 'ID', cell: (k) => k.KeyPairId }]} />
      {create && <KeyPairDialog ctx={ctx} onDone={() => setCreate(false)} />}
      {del && (
        <Modal
          title="Delete key pairs"
          danger
          confirm="Delete"
          confirmText="Delete"
          onCancel={() => setDel(false)}
          onConfirm={() => {
            const done = selected.filter((k) => ctx.call('ec2', 'delete-key-pair', { 'key-name': k }));
            if (done.length) ctx.flash({ kind: 'success', text: `Successfully deleted ${done.join(', ')}` });
            setDel(false);
            setSelected([]);
          }}
        >
          <p>Instances launched with these key pairs keep running, and you keep any .pem file you saved.</p>
        </Modal>
      )}
    </div>
  );
}

function Volumes({ p, ctx }: { p: Page; ctx: Ctx }) {
  const list = res<{ Volumes: Volume[] }>(p, 'volumes')?.Volumes ?? [];
  const [selected, setSelected] = useState<string[]>([]);
  const states = list.filter((v) => selected.includes(v.VolumeId)).map((v) => v.State);
  return (
    <div className="aws-page">
      <Header
        title="Volumes"
        count={list.length}
        actions={
          <Menu
            label="Actions"
            disabled={!selected.length}
            items={[
              [
                'Delete volume',
                () => {
                  const done = selected.filter((id) => ctx.call('ec2', 'delete-volume', { 'volume-id': id }));
                  if (done.length) ctx.flash({ kind: 'success', text: `Successfully deleted volume ${done.join(', ')}` });
                  setSelected([]);
                },
                states.some((s) => s !== 'available'),
              ],
            ]}
          />
        }
      />
      <CallError p={p} k="volumes" what="volumes" />
      <Table
        label="volumes"
        items={list}
        rowKey={(v) => v.VolumeId}
        selection="multi"
        selected={selected}
        onSelect={setSelected}
        columns={[
          { header: 'Name', cell: (v) => tag(v.Tags) || '–', text: (v) => tag(v.Tags) },
          { header: 'Volume ID', cell: (v) => v.VolumeId, text: (v) => v.VolumeId },
          { header: 'Type', cell: (v) => v.VolumeType },
          { header: 'Size', cell: (v) => `${v.Size} GiB` },
          { header: 'Created', cell: (v) => date(v.CreateTime) },
          { header: 'Availability Zone', cell: (v) => v.AvailabilityZone },
          { header: 'Volume state', cell: (v) => <Status value={v.State} />, text: (v) => v.State },
          { header: 'Attached resources', cell: (v) => (v.Attachments[0] ? <A to={`/ec2/instances/${v.Attachments[0].InstanceId}`} ctx={ctx}>{`${v.Attachments[0].InstanceId} (${v.Attachments[0].Device})`}</A> : '–') },
        ]}
      />
    </div>
  );
}

function ElasticIps({ p, ctx }: { p: Page; ctx: Ctx }) {
  const list = res<{ Addresses: { AllocationId: string; PublicIp: string; InstanceId?: string; AssociationId?: string; Tags?: Tags }[] }>(p, 'addresses')?.Addresses ?? [];
  const instances = instancesOf(p).filter((i) => i.State.Name !== 'terminated');
  const [selected, setSelected] = useState<string[]>([]);
  const [assoc, setAssoc] = useState(false);
  const [target, setTarget] = useState('');
  const sel = list.find((a) => a.AllocationId === selected[0]);
  return (
    <div className="aws-page">
      <Header
        title="Elastic IP addresses"
        count={list.length}
        actions={
          <>
            <Menu
              label="Actions"
              disabled={!sel}
              items={[
                ['Associate Elastic IP address', () => setAssoc(true), !!sel?.InstanceId],
                [
                  'Release Elastic IP addresses',
                  () => {
                    if (ctx.call('ec2', 'release-address', { 'allocation-id': sel!.AllocationId })) ctx.flash({ kind: 'success', text: `Elastic IP address released successfully: ${sel!.PublicIp}` });
                    setSelected([]);
                  },
                ],
              ]}
            />
            <button
              type="button"
              className="primary"
              onClick={() => {
                const r = ctx.call<{ PublicIp: string }>('ec2', 'allocate-address');
                if (r) ctx.flash({ kind: 'success', text: `Elastic IP address allocated successfully: ${r.PublicIp}` });
              }}
            >
              Allocate Elastic IP address
            </button>
          </>
        }
      />
      <CallError p={p} k="addresses" what="Elastic IP addresses" />
      <Alert kind="info">An Elastic IP address is billed by the hour, attached or not, like every public IPv4 address.</Alert>
      <Table label="Elastic IP addresses" items={list} rowKey={(a) => a.AllocationId} selection="single" selected={selected} onSelect={setSelected} columns={[{ header: 'Name', cell: (a) => tag(a.Tags) || '–' }, { header: 'Allocated IPv4 address', cell: (a) => a.PublicIp, text: (a) => a.PublicIp }, { header: 'Allocation ID', cell: (a) => a.AllocationId }, { header: 'Associated instance ID', cell: (a) => a.InstanceId ?? '–' }]} />
      {assoc && sel && (
        <Modal
          title="Associate Elastic IP address"
          confirm="Associate"
          onCancel={() => setAssoc(false)}
          onConfirm={() => {
            if (target && ctx.call('ec2', 'associate-address', { 'allocation-id': sel.AllocationId, 'instance-id': target })) ctx.flash({ kind: 'success', text: `Elastic IP address associated successfully. Elastic IP address ${sel.PublicIp} has been associated with instance ${target}` });
            setAssoc(false);
          }}
        >
          <Field label="Instance">
            <select value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="">Choose an instance</option>
              {instances.map((i) => (
                <option key={i.InstanceId} value={i.InstanceId}>
                  {i.InstanceId} {tag(i.Tags) ? `(${tag(i.Tags)})` : ''} – {i.State.Name}
                </option>
              ))}
            </select>
          </Field>
        </Modal>
      )}
    </div>
  );
}
