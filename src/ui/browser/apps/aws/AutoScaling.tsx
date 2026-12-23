import { useState } from 'react';
import { A, Alert, CallError, Container, date, errOf, Field, Header, KV, Menu, Modal, res, Status, Table, Tabs, type Ctx, type Page } from './common';
import { Checks, Crumbs, defaultVpc, Radios, Refresh, SubnetPicker, subnetsOf, VpcSelect, vpcsOf } from './forms';
import { templatesOf } from './LaunchTemplates';
import { targetGroupsOf } from './TargetGroups';

/** EC2 > Auto Scaling > Auto Scaling Groups: the create steps, capacity, scaling policies, activity, instance refresh. */

interface Asg {
  AutoScalingGroupName: string;
  AutoScalingGroupARN: string;
  LaunchTemplate: { LaunchTemplateId: string; LaunchTemplateName: string; Version: string };
  MinSize: number;
  MaxSize: number;
  DesiredCapacity: number;
  AvailabilityZones: string[];
  TargetGroupARNs: string[];
  HealthCheckType: string;
  HealthCheckGracePeriod: number;
  Instances: { InstanceId: string; InstanceType: string; AvailabilityZone: string; LifecycleState: string; HealthStatus: string; LaunchTemplate: { LaunchTemplateName: string; Version: string } }[];
  CreatedTime: string;
  VPCZoneIdentifier: string;
  Tags: { Key: string; Value: string; PropagateAtLaunch: boolean }[];
}
interface Policy {
  PolicyName: string;
  TargetTrackingConfiguration: { TargetValue: number; DisableScaleIn: boolean };
  Alarms: { AlarmName: string }[];
}
interface Activity {
  ActivityId: string;
  Description: string;
  Cause: string;
  StartTime: string;
  EndTime: string;
  StatusCode: string;
  StatusMessage?: string;
}
interface RefreshRow {
  InstanceRefreshId: string;
  Status: string;
  StartTime: string;
  EndTime?: string;
  PercentageComplete: number;
  InstancesToUpdate: number;
}

const BASE = '/ec2/auto-scaling-groups';
const tgName = (arn: string) => arn.split('/')[1];
const VERSIONS: [string, string][] = [['$Default', 'Default'], ['$Latest', 'Latest']];
const whole = (v: string) => /^\d+$/.test(v);

export function AutoScaling({ p, ctx }: { p: Page; ctx: Ctx }) {
  if (p.id === 'create') return <Create p={p} ctx={ctx} />;
  const groups = res<{ AutoScalingGroups: Asg[] }>(p, 'groups')?.AutoScalingGroups ?? [];
  if (!p.id) return <List p={p} ctx={ctx} groups={groups} />;
  if (groups[0]) return <Detail p={p} ctx={ctx} g={groups[0]} />;
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[[BASE, 'Auto Scaling groups']]} here={p.id} />
      <CallError p={p} k="groups" what="Auto Scaling groups" />
      {!errOf(p, 'groups') && <Alert title="Not found">{`There is no Auto Scaling group ${p.id} in this Region.`}</Alert>}
    </div>
  );
}

function DeleteAsg({ g, ctx, onDone }: { g: Asg; ctx: Ctx; onDone: () => void }) {
  return (
    <Modal
      title="Delete Auto Scaling group?"
      danger
      confirm="Delete"
      confirmText="delete"
      onCancel={onDone}
      onConfirm={() => {
        onDone();
        if (!ctx.call('autoscaling', 'delete-auto-scaling-group', { 'auto-scaling-group-name': g.AutoScalingGroupName, 'force-delete': true })) return;
        ctx.flash({ kind: 'success', text: `${g.AutoScalingGroupName} is deleted, and its instances are terminating` });
        ctx.navigate(BASE);
      }}
    >
      <p>
        Deleting <strong>{g.AutoScalingGroupName}</strong> also terminates its {g.Instances.length} instance(s).
      </p>
    </Modal>
  );
}

function List({ p, ctx, groups }: { p: Page; ctx: Ctx; groups: Asg[] }) {
  const [selected, setSelected] = useState<string[]>([]);
  const [del, setDel] = useState(false);
  const g = groups.find((x) => x.AutoScalingGroupName === selected[0]);
  return (
    <div className="aws-page">
      <Header
        title="Auto Scaling groups"
        count={groups.length}
        actions={
          <>
            <Refresh ctx={ctx} />
            <button type="button" onClick={() => ctx.navigate('/ec2/launch-templates')}>
              Launch templates
            </button>
            <Menu label="Actions" disabled={!g} items={[['Edit', () => ctx.navigate(`${BASE}/${g!.AutoScalingGroupName}`)], ['Delete', () => setDel(true)]]} />
            <button type="button" className="primary" onClick={() => ctx.navigate(`${BASE}/create`)}>
              Create Auto Scaling group
            </button>
          </>
        }
      />
      <CallError p={p} k="groups" what="Auto Scaling groups" />
      <Table
        label="Auto Scaling groups"
        items={groups}
        rowKey={(x) => x.AutoScalingGroupName}
        selection="single"
        selected={selected}
        onSelect={setSelected}
        columns={[
          { header: 'Name', cell: (x) => <A to={`${BASE}/${encodeURIComponent(x.AutoScalingGroupName)}`} ctx={ctx}>{x.AutoScalingGroupName}</A>, text: (x) => x.AutoScalingGroupName },
          { header: 'Launch template/configuration', cell: (x) => <A to={`/ec2/launch-templates/${x.LaunchTemplate.LaunchTemplateId}`} ctx={ctx}>{`${x.LaunchTemplate.LaunchTemplateName} | Version ${x.LaunchTemplate.Version.replace('$', '')}`}</A> },
          { header: 'Instances', cell: (x) => x.Instances.length },
          { header: 'Status', cell: (x) => (x.Instances.filter((i) => i.LifecycleState === 'InService').length === x.DesiredCapacity ? '–' : 'Updating capacity') },
          { header: 'Desired capacity', cell: (x) => x.DesiredCapacity },
          { header: 'Min', cell: (x) => x.MinSize },
          { header: 'Max', cell: (x) => x.MaxSize },
          { header: 'Availability Zones', cell: (x) => x.AvailabilityZones.join(', ') },
        ]}
      />
      {del && g && <DeleteAsg g={g} ctx={ctx} onDone={() => setDel(false)} />}
    </div>
  );
}

// ------------------------------------------------------------------ create, in steps

const STEPS = ['Choose launch template', 'Choose instance launch options', 'Integrate with other services', 'Configure group size and scaling', 'Add tags', 'Review'];

function Create({ p, ctx }: { p: Page; ctx: Ctx }) {
  const templates = templatesOf(p);
  const vpcs = vpcsOf(p);
  const [step, setStep] = useState(0);
  const [name, setName] = useState('');
  const [lt, setLt] = useState(p.query.template ?? '');
  const [version, setVersion] = useState('$Default');
  const [vpc, setVpc] = useState(defaultVpc(vpcs));
  const [subnets, setSubnets] = useState<string[]>([]);
  const [lb, setLb] = useState<'none' | 'existing'>('none');
  const [tgs, setTgs] = useState<string[]>([]);
  const [elb, setElb] = useState(false);
  const [grace, setGrace] = useState('300');
  const [size, setSize] = useState({ desired: '1', min: '1', max: '1' });
  const [policy, setPolicy] = useState<'none' | 'target'>('none');
  const [target, setTarget] = useState('50');
  const [nameTag, setNameTag] = useState('');
  const template = templates.find((t) => t.LaunchTemplateId === lt);
  const mine = subnetsOf(p).filter((s) => s.VpcId === vpc);
  const ready = [!!name && !!template, subnets.length > 0, (lb === 'none' || tgs.length > 0) && whole(grace), whole(size.desired) && whole(size.min) && whole(size.max) && (policy === 'none' || Number(target) > 0), true, true][step];
  const create = () => {
    const made = ctx.call('autoscaling', 'create-auto-scaling-group', {
      'auto-scaling-group-name': name,
      'launch-template': JSON.stringify({ LaunchTemplateId: lt, Version: version }),
      'vpc-zone-identifier': subnets.join(','),
      'min-size': size.min,
      'max-size': size.max,
      'desired-capacity': size.desired,
      ...(lb === 'existing' ? { 'target-group-arns': tgs } : {}),
      'health-check-type': elb ? 'ELB' : 'EC2',
      'health-check-grace-period': grace,
      ...(nameTag ? { tags: [JSON.stringify([{ Key: 'Name', Value: nameTag, PropagateAtLaunch: true }])] } : {}),
    });
    if (!made) return;
    if (policy === 'none' || putPolicy(ctx, name, 'Target Tracking Policy', target, false)) ctx.flash({ kind: 'success', text: `${name} created successfully` });
    ctx.navigate(`${BASE}/${encodeURIComponent(name)}`);
  };
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[[BASE, 'Auto Scaling groups']]} here="Create Auto Scaling group" />
      <Header title={STEPS[step]} description={`Step ${step + 1} of ${STEPS.length} · Create Auto Scaling group`} />
      {step === 0 && (
        <>
          <Container title="Name">
            <Field label="Auto Scaling group name" description="Must be unique to this account in the current Region and no more than 255 characters.">
              <input value={name} onChange={(e) => setName(e.target.value)} autoCapitalize="off" />
            </Field>
          </Container>
          <Container title="Launch template">
            <CallError p={p} k="launchTemplates" what="launch templates" />
            <Field label="Launch template" description="It holds the instance-level settings: the AMI, instance type, key pair and security groups.">
              <select value={lt} onChange={(e) => setLt(e.target.value)}>
                <option value="">Select a launch template</option>
                {templates.map((t) => (
                  <option key={t.LaunchTemplateId} value={t.LaunchTemplateId}>
                    {t.LaunchTemplateName}
                  </option>
                ))}
              </select>
            </Field>
            <p>
              <A to="/ec2/launch-templates/create" ctx={ctx}>
                Create a launch template
              </A>
            </p>
            {template && <VersionSelect latest={template.LatestVersionNumber} defaultVersion={template.DefaultVersionNumber} value={version} onChange={setVersion} />}
          </Container>
        </>
      )}
      {step === 1 && (
        <Container title="Network">
          <VpcSelect
            vpcs={vpcs}
            value={vpc}
            onChange={(v) => {
              setVpc(v);
              setSubnets([]);
              setTgs([]);
            }}
          />
          <p className="muted">For most applications, you can use multiple Availability Zones and let EC2 Auto Scaling balance your instances across the zones.</p>
          <SubnetPicker subnets={mine} value={subnets} onChange={setSubnets} />
        </Container>
      )}
      {step === 2 && (
        <>
          <Container title="Load balancing">
            <Radios
              legend="Load balancing options"
              name="lb"
              value={lb}
              onChange={(v) => {
                setLb(v);
                if (v === 'none') setElb(false);
              }}
              options={[
                ['none', 'No load balancer', 'Traffic to your Auto Scaling group will not be fronted by a load balancer.'],
                ['existing', 'Attach to an existing load balancer', 'Choose from your existing load balancer target groups.'],
              ]}
            />
            {lb === 'existing' && <Checks legend="Existing load balancer target groups" value={tgs} onChange={setTgs} empty="This VPC has no target groups." options={targetGroupsOf(p).filter((t) => t.VpcId === vpc).map((t) => [t.TargetGroupArn, `${t.TargetGroupName} | ${t.Protocol}`])} />}
          </Container>
          <Container title="Health checks">
            <p>EC2 health checks: Always enabled</p>
            <label className="aws-check">
              <input type="checkbox" checked={elb} disabled={lb === 'none'} onChange={(e) => setElb(e.target.checked)} />
              <span>
                Turn on Elastic Load Balancing health checks <small className="muted">Recommended: replaces instances that run but fail the target group&apos;s health check.</small>
              </span>
            </label>
            <Field label="Health check grace period" description="Seconds before the first health check of a new instance counts. Give it time to boot.">
              <input value={grace} inputMode="numeric" onChange={(e) => setGrace(e.target.value)} />
            </Field>
          </Container>
        </>
      )}
      {step === 3 && (
        <>
          <Container title="Group size and scaling limits">
            <SizeFields size={size} set={setSize} />
          </Container>
          <Container title="Automatic scaling - optional">
            <Radios
              legend="Choose whether to use a target tracking policy"
              name="policy"
              value={policy}
              onChange={setPolicy}
              options={[
                ['none', 'No scaling policies', 'The group stays at its desired capacity until someone changes it.'],
                ['target', 'Target tracking scaling policy', 'Choose a CloudWatch metric and target value and let the scaling policy adjust the desired capacity.'],
              ]}
            />
            {policy === 'target' && <TargetFields target={target} setTarget={setTarget} />}
          </Container>
        </>
      )}
      {step === 4 && (
        <Container title="Tags">
          <Field label="Name tag - optional" description="Added to the group and to every instance it launches (Tag new instances).">
            <input value={nameTag} onChange={(e) => setNameTag(e.target.value)} />
          </Field>
        </Container>
      )}
      {step === 5 && (
        <Container title="Review">
          <KV
            items={[
              ['Auto Scaling group name', name],
              ['Launch template', `${template?.LaunchTemplateName} | Version ${version.replace('$', '')}`],
              ['VPC', vpc],
              ['Availability Zones and subnets', mine.filter((s) => subnets.includes(s.SubnetId)).map((s) => `${s.AvailabilityZone} | ${s.SubnetId}`).join(', ')],
              ['Load balancer target groups', lb === 'none' ? 'None' : tgs.map(tgName).join(', ')],
              ['Health check type', elb ? 'EC2, ELB' : 'EC2'],
              ['Health check grace period', `${grace} seconds`],
              ['Desired capacity', size.desired],
              ['Scaling limits', `${size.min} - ${size.max}`],
              ['Scaling policy', policy === 'none' ? 'No scaling policy' : `Average CPU utilization at ${target}`],
              ['Name tag', nameTag],
            ]}
          />
        </Container>
      )}
      <div className="aws-actions end">
        <button type="button" className="link" onClick={() => ctx.navigate(BASE)}>
          Cancel
        </button>
        {step > 0 && (
          <button type="button" onClick={() => setStep(step - 1)}>
            Previous
          </button>
        )}
        {step < STEPS.length - 1 ? (
          <button type="button" className="primary" disabled={!ready} onClick={() => setStep(step + 1)}>
            Next
          </button>
        ) : (
          <button type="button" className="primary" onClick={create}>
            Create Auto Scaling group
          </button>
        )}
      </div>
    </div>
  );
}

function VersionSelect({ latest, defaultVersion, value, onChange }: { latest: number; defaultVersion: number; value: string; onChange: (v: string) => void }) {
  return (
    <Field label="Version">
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {VERSIONS.map(([v, label]) => (
          <option key={v} value={v}>{`${label} (${v === '$Default' ? defaultVersion : latest})`}</option>
        ))}
        {Array.from({ length: latest }, (_, i) => String(latest - i)).map((v) => (
          <option key={v}>{v}</option>
        ))}
      </select>
    </Field>
  );
}

type Size = { desired: string; min: string; max: string };
function SizeFields({ size, set }: { size: Size; set: (s: Size) => void }) {
  const input = (k: keyof Size, label: string, description: string) => (
    <Field label={label} description={description}>
      <input value={size[k]} inputMode="numeric" onChange={(e) => set({ ...size, [k]: e.target.value })} />
    </Field>
  );
  return (
    <div className="aws-row">
      {input('desired', 'Desired capacity', 'How many instances to run now')}
      {input('min', 'Min desired capacity', 'Never fewer than this')}
      {input('max', 'Max desired capacity', 'Never more than this')}
    </div>
  );
}

function TargetFields({ target, setTarget }: { target: string; setTarget: (v: string) => void }) {
  return (
    <div className="aws-row">
      <Field label="Metric type">
        <select value="cpu" disabled>
          <option value="cpu">Average CPU utilization</option>
        </select>
      </Field>
      <Field label="Target value">
        <input value={target} inputMode="decimal" onChange={(e) => setTarget(e.target.value)} />
      </Field>
    </div>
  );
}

const putPolicy = (ctx: Ctx, group: string, name: string, target: string, disableScaleIn: boolean) =>
  ctx.call('autoscaling', 'put-scaling-policy', {
    'auto-scaling-group-name': group,
    'policy-name': name,
    'policy-type': 'TargetTrackingScaling',
    'target-tracking-configuration': JSON.stringify({ PredefinedMetricSpecification: { PredefinedMetricType: 'ASGAverageCPUUtilization' }, TargetValue: Number(target), DisableScaleIn: disableScaleIn }),
  });

// ------------------------------------------------------------------ detail

type Dialog = 'delete' | 'size' | 'template' | 'balancing' | 'health' | 'policy' | 'refresh' | null;

function Detail({ p, ctx, g }: { p: Page; ctx: Ctx; g: Asg }) {
  const [tab, setTab] = useState(p.query.tab ?? 'details');
  const [dialog, setDialog] = useState<Dialog>(null);
  const activities = res<{ Activities: Activity[] }>(p, 'activities')?.Activities ?? [];
  const policies = res<{ ScalingPolicies: Policy[] }>(p, 'policies')?.ScalingPolicies ?? [];
  const refreshes = res<{ InstanceRefreshes: RefreshRow[] }>(p, 'refreshes')?.InstanceRefreshes ?? [];
  const running = refreshes.find((r) => r.Status === 'Pending' || r.Status === 'InProgress');
  const edit = (d: Dialog) => (
    <button type="button" onClick={() => setDialog(d)}>
      Edit
    </button>
  );
  const name = { 'auto-scaling-group-name': g.AutoScalingGroupName };
  const done = () => setDialog(null);
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[[BASE, 'Auto Scaling groups']]} here={g.AutoScalingGroupName} />
      <Header
        title={g.AutoScalingGroupName}
        actions={
          <>
            <Refresh ctx={ctx} />
            <button type="button" onClick={() => setDialog('delete')}>
              Delete
            </button>
          </>
        }
      />
      <Container title="Capacity overview" actions={edit('size')}>
        <KV items={[['Desired capacity', String(g.DesiredCapacity)], ['Scaling limits (Min - Max)', `${g.MinSize} - ${g.MaxSize}`], ['Instances', String(g.Instances.length)], ['Date created', date(g.CreatedTime)]]} />
      </Container>
      <Tabs tabs={[['details', 'Details'], ['scaling', 'Automatic scaling'], ['instances', 'Instance management'], ['activity', 'Activity'], ['refresh', 'Instance refresh']]} active={tab} onChange={setTab} />
      {tab === 'details' && (
        <>
          <Container title="Launch template" actions={edit('template')}>
            <KV items={[['Launch template', <A key="t" to={`/ec2/launch-templates/${g.LaunchTemplate.LaunchTemplateId}`} ctx={ctx}>{g.LaunchTemplate.LaunchTemplateName}</A>], ['Version', g.LaunchTemplate.Version.replace('$', '')]]} />
          </Container>
          <Container title="Network">
            <KV items={[['Availability Zones', g.AvailabilityZones.join(', ')], ['Subnet ID', g.VPCZoneIdentifier.split(',').join(', ')]]} />
          </Container>
          <Container title="Load balancing" actions={edit('balancing')}>
            <KV items={[['Load balancer target groups', g.TargetGroupARNs.length ? g.TargetGroupARNs.map((a) => <A key={a} to={`/ec2/target-groups/${tgName(a)}`} ctx={ctx}>{tgName(a)}</A>) : 'None']]} />
          </Container>
          <Container title="Health checks" actions={edit('health')}>
            <KV items={[['Health check type', g.HealthCheckType === 'ELB' ? 'EC2, ELB' : 'EC2'], ['Health check grace period', `${g.HealthCheckGracePeriod} seconds`]]} />
          </Container>
          <Container title="Tags" count={g.Tags.length}>
            <Table label="tags" filter={false} items={g.Tags} rowKey={(t) => t.Key} columns={[{ header: 'Key', cell: (t) => t.Key }, { header: 'Value', cell: (t) => t.Value }, { header: 'Tag new instances', cell: (t) => (t.PropagateAtLaunch ? 'Yes' : 'No') }]} />
          </Container>
        </>
      )}
      {tab === 'scaling' && (
        <Container title="Dynamic scaling policies" count={policies.length} actions={<button type="button" onClick={() => setDialog('policy')}>Create dynamic scaling policy</button>}>
          <CallError p={p} k="policies" what="scaling policies" />
          <Table
            label="scaling policies"
            filter={false}
            items={policies}
            rowKey={(x) => x.PolicyName}
            columns={[
              { header: 'Policy name', cell: (x) => x.PolicyName },
              { header: 'Policy type', cell: () => 'Target tracking scaling' },
              { header: 'Execute policy when', cell: (x) => `As required to maintain Average CPU utilization at ${x.TargetTrackingConfiguration.TargetValue}` },
              { header: 'Scale in', cell: (x) => (x.TargetTrackingConfiguration.DisableScaleIn ? 'Disabled' : 'Enabled') },
              {
                header: 'Delete',
                cell: (x) => (
                  <button type="button" className="link" aria-label={`Delete policy ${x.PolicyName}`} onClick={() => ctx.call('autoscaling', 'delete-policy', { ...name, 'policy-name': x.PolicyName }) && ctx.flash({ kind: 'success', text: `Deleted scaling policy ${x.PolicyName}` })}>
                    Delete
                  </button>
                ),
              },
            ]}
          />
          <p className="muted">opsipelago: step scaling, simple scaling, scheduled and predictive scaling are not simulated.</p>
        </Container>
      )}
      {tab === 'instances' && (
        <Container title="Instances" count={g.Instances.length}>
          <Table
            label="group instances"
            filter={false}
            items={g.Instances}
            rowKey={(i) => i.InstanceId}
            columns={[
              { header: 'Instance ID', cell: (i) => <A to={`/ec2/instances/${i.InstanceId}`} ctx={ctx}>{i.InstanceId}</A> },
              { header: 'Lifecycle', cell: (i) => <Status value={i.LifecycleState} /> },
              { header: 'Instance type', cell: (i) => i.InstanceType },
              { header: 'Launch template', cell: (i) => `${i.LaunchTemplate.LaunchTemplateName} | Version ${i.LaunchTemplate.Version}` },
              { header: 'Availability Zone', cell: (i) => i.AvailabilityZone },
              { header: 'Health status', cell: (i) => <Status value={i.HealthStatus} /> },
            ]}
          />
        </Container>
      )}
      {tab === 'activity' && (
        <Container title="Activity history" count={activities.length}>
          <CallError p={p} k="activities" what="the activity history" />
          <Table
            label="activity history"
            filter={false}
            items={activities}
            rowKey={(a) => a.ActivityId}
            columns={[
              { header: 'Status', cell: (a) => <Status value={a.StatusCode} /> },
              { header: 'Description', cell: (a) => (a.StatusMessage && !a.Description.includes(a.StatusMessage) ? `${a.Description}: ${a.StatusMessage}` : a.Description) },
              { header: 'Cause', cell: (a) => a.Cause },
              { header: 'Start time', cell: (a) => date(a.StartTime) },
              { header: 'End time', cell: (a) => date(a.EndTime) },
            ]}
          />
        </Container>
      )}
      {tab === 'refresh' && (
        <Container
          title="Instance refresh history"
          count={refreshes.length}
          actions={
            <>
              <button type="button" disabled={!running} onClick={() => ctx.call('autoscaling', 'cancel-instance-refresh', name) && ctx.flash({ kind: 'success', text: 'The instance refresh is cancelled. Instances it already replaced stay.' })}>
                Cancel instance refresh
              </button>
              <button type="button" className="primary" disabled={!!running} onClick={() => setDialog('refresh')}>
                Start instance refresh
              </button>
            </>
          }
        >
          <p className="muted">A new launch template version only reaches new instances. An instance refresh replaces the running ones, a few at a time.</p>
          <Table
            label="instance refreshes"
            filter={false}
            items={refreshes}
            rowKey={(r) => r.InstanceRefreshId}
            columns={[
              { header: 'Instance refresh ID', cell: (r) => <code>{r.InstanceRefreshId}</code> },
              { header: 'Status', cell: (r) => <Status value={r.Status} /> },
              { header: 'Percentage complete', cell: (r) => `${r.PercentageComplete}%` },
              { header: 'Start time', cell: (r) => date(r.StartTime) },
              { header: 'End time', cell: (r) => date(r.EndTime) },
            ]}
          />
        </Container>
      )}
      {dialog === 'delete' && <DeleteAsg g={g} ctx={ctx} onDone={done} />}
      {dialog === 'size' && <SizeDialog g={g} ctx={ctx} onDone={done} />}
      {dialog === 'template' && <TemplateDialog p={p} g={g} ctx={ctx} onDone={done} />}
      {dialog === 'balancing' && <BalancingDialog p={p} g={g} ctx={ctx} onDone={done} />}
      {dialog === 'health' && <HealthDialog g={g} ctx={ctx} onDone={done} />}
      {dialog === 'policy' && <PolicyDialog g={g} ctx={ctx} onDone={done} />}
      {dialog === 'refresh' && <RefreshDialog g={g} ctx={ctx} onDone={done} />}
    </div>
  );
}

interface DialogProps {
  g: Asg;
  ctx: Ctx;
  onDone: () => void;
}
const update = (ctx: Ctx, g: Asg, params: Record<string, unknown>) => {
  if (ctx.call('autoscaling', 'update-auto-scaling-group', { 'auto-scaling-group-name': g.AutoScalingGroupName, ...params })) ctx.flash({ kind: 'success', text: `${g.AutoScalingGroupName} updated successfully` });
};

function SizeDialog({ g, ctx, onDone }: DialogProps) {
  const [size, setSize] = useState<Size>({ desired: String(g.DesiredCapacity), min: String(g.MinSize), max: String(g.MaxSize) });
  return (
    <Modal
      title="Group size"
      confirm="Update"
      busy={!Object.values(size).every(whole)}
      onCancel={onDone}
      onConfirm={() => {
        onDone();
        update(ctx, g, { 'min-size': size.min, 'max-size': size.max, 'desired-capacity': size.desired });
      }}
    >
      <SizeFields size={size} set={setSize} />
    </Modal>
  );
}

function TemplateDialog({ p, g, ctx, onDone }: DialogProps & { p: Page }) {
  const templates = templatesOf(p);
  const [lt, setLt] = useState(g.LaunchTemplate.LaunchTemplateId);
  const [version, setVersion] = useState(g.LaunchTemplate.Version);
  const t = templates.find((x) => x.LaunchTemplateId === lt);
  return (
    <Modal
      title="Edit launch template"
      confirm="Update"
      busy={!t}
      onCancel={onDone}
      onConfirm={() => {
        onDone();
        update(ctx, g, { 'launch-template': JSON.stringify({ LaunchTemplateId: lt, Version: version }) });
      }}
    >
      <CallError p={p} k="launchTemplates" what="launch templates" />
      <Field label="Launch template">
        <select
          value={lt}
          onChange={(e) => {
            setLt(e.target.value);
            setVersion('$Default');
          }}
        >
          {templates.map((x) => (
            <option key={x.LaunchTemplateId} value={x.LaunchTemplateId}>
              {x.LaunchTemplateName}
            </option>
          ))}
        </select>
      </Field>
      {t && <VersionSelect latest={t.LatestVersionNumber} defaultVersion={t.DefaultVersionNumber} value={version} onChange={setVersion} />}
      <p className="muted">Running instances keep the version they were launched with. Start an instance refresh to replace them.</p>
    </Modal>
  );
}

function BalancingDialog({ p, g, ctx, onDone }: DialogProps & { p: Page }) {
  const vpc = subnetsOf(p).find((s) => s.SubnetId === g.VPCZoneIdentifier.split(',')[0])?.VpcId;
  const [tgs, setTgs] = useState(g.TargetGroupARNs);
  return (
    <Modal
      title="Edit load balancing"
      confirm="Update"
      onCancel={onDone}
      onConfirm={() => {
        onDone();
        const name = { 'auto-scaling-group-name': g.AutoScalingGroupName };
        const add = tgs.filter((t) => !g.TargetGroupARNs.includes(t));
        const drop = g.TargetGroupARNs.filter((t) => !tgs.includes(t));
        if (add.length && !ctx.call('autoscaling', 'attach-load-balancer-target-groups', { ...name, 'target-group-arns': add })) return;
        if (drop.length && !ctx.call('autoscaling', 'detach-load-balancer-target-groups', { ...name, 'target-group-arns': drop })) return;
        ctx.flash({ kind: 'success', text: `${g.AutoScalingGroupName} updated successfully` });
      }}
    >
      <Checks legend="Application, Network or Gateway Load Balancer target groups" value={tgs} onChange={setTgs} empty="This VPC has no target groups." options={targetGroupsOf(p).filter((t) => !vpc || t.VpcId === vpc).map((t) => [t.TargetGroupArn, `${t.TargetGroupName} | ${t.Protocol}`])} />
    </Modal>
  );
}

function HealthDialog({ g, ctx, onDone }: DialogProps) {
  const [elb, setElb] = useState(g.HealthCheckType === 'ELB');
  const [grace, setGrace] = useState(String(g.HealthCheckGracePeriod));
  return (
    <Modal
      title="Edit health checks"
      confirm="Update"
      busy={!whole(grace)}
      onCancel={onDone}
      onConfirm={() => {
        onDone();
        update(ctx, g, { 'health-check-type': elb ? 'ELB' : 'EC2', 'health-check-grace-period': grace });
      }}
    >
      <label className="aws-check">
        <input type="checkbox" checked={elb} onChange={(e) => setElb(e.target.checked)} />
        <span>Turn on Elastic Load Balancing health checks</span>
      </label>
      <Field label="Health check grace period" description="Seconds">
        <input value={grace} inputMode="numeric" onChange={(e) => setGrace(e.target.value)} />
      </Field>
    </Modal>
  );
}

function PolicyDialog({ g, ctx, onDone }: DialogProps) {
  const [name, setName] = useState('Target Tracking Policy');
  const [target, setTarget] = useState('50');
  const [noScaleIn, setNoScaleIn] = useState(false);
  return (
    <Modal
      title="Create dynamic scaling policy"
      confirm="Create"
      busy={!name || !(Number(target) > 0)}
      onCancel={onDone}
      onConfirm={() => {
        onDone();
        if (putPolicy(ctx, g.AutoScalingGroupName, name, target, noScaleIn)) ctx.flash({ kind: 'success', text: `Created scaling policy ${name}` });
      }}
    >
      <Field label="Policy type">
        <select value="target" disabled>
          <option value="target">Target tracking scaling</option>
        </select>
      </Field>
      <Field label="Scaling policy name">
        <input value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <TargetFields target={target} setTarget={setTarget} />
      <label className="aws-check">
        <input type="checkbox" checked={noScaleIn} onChange={(e) => setNoScaleIn(e.target.checked)} />
        <span>Disable scale in to create only a scale-out policy</span>
      </label>
    </Modal>
  );
}

function RefreshDialog({ g, ctx, onDone }: DialogProps) {
  const [healthy, setHealthy] = useState('90');
  const [warmup, setWarmup] = useState(String(g.HealthCheckGracePeriod));
  return (
    <Modal
      title="Start instance refresh"
      confirm="Start instance refresh"
      busy={!whole(healthy) || !whole(warmup)}
      onCancel={onDone}
      onConfirm={() => {
        onDone();
        if (ctx.call('autoscaling', 'start-instance-refresh', { 'auto-scaling-group-name': g.AutoScalingGroupName, preferences: JSON.stringify({ MinHealthyPercentage: Number(healthy), InstanceWarmup: Number(warmup) }) })) ctx.flash({ kind: 'success', text: 'Instance refresh started' });
      }}
    >
      <Field label="Minimum healthy percentage" description="How much of the desired capacity must stay in service while instances are replaced.">
        <input value={healthy} inputMode="numeric" onChange={(e) => setHealthy(e.target.value)} />
      </Field>
      <Field label="Instance warmup" description="Seconds a new instance needs before it counts as ready.">
        <input value={warmup} inputMode="numeric" onChange={(e) => setWarmup(e.target.value)} />
      </Field>
    </Modal>
  );
}
