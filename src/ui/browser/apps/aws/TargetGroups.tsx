import { useState } from 'react';
import { A, Alert, CallError, Container, errOf, Field, Header, KV, Menu, Modal, res, Status, Table, Tabs, tag, type Ctx, type Page } from './common';
import { instancesOf } from './Ec2';
import { Crumbs, defaultVpc, FormActions, Radios, Refresh, TagsTable, VpcSelect, vpcsOf } from './forms';

/** EC2 > Load Balancing > Target Groups: create, health checks, register and deregister instances. */

export interface Tg {
  TargetGroupArn: string;
  TargetGroupName: string;
  Protocol: string;
  Port: number;
  VpcId: string;
  HealthCheckPath: string;
  HealthCheckPort: string;
  HealthCheckIntervalSeconds: number;
  HealthCheckTimeoutSeconds: number;
  HealthyThresholdCount: number;
  UnhealthyThresholdCount: number;
  Matcher: { HttpCode: string };
  LoadBalancerArns: string[];
}
interface Target {
  Target: { Id: string; Port: number };
  TargetHealth: { State: string; Reason?: string; Description?: string };
}
export const targetGroupsOf = (p: Page) => res<{ TargetGroups: Tg[] }>(p, 'targetGroups')?.TargetGroups ?? [];

const BASE = '/ec2/target-groups';
const lbName = (arn: string) => arn.split('/')[2];

export function TargetGroups({ p, ctx }: { p: Page; ctx: Ctx }) {
  if (p.id === 'create') return <Create p={p} ctx={ctx} />;
  if (!p.id) return <List p={p} ctx={ctx} />;
  const tg = targetGroupsOf(p).find((t) => t.TargetGroupName === p.id);
  if (tg) return <Detail p={p} ctx={ctx} tg={tg} />;
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[[BASE, 'Target groups']]} here={p.id} />
      <CallError p={p} k="targetGroups" what="target groups" />
      {!errOf(p, 'targetGroups') && <Alert title="Not found">{`There is no target group ${p.id} in this Region.`}</Alert>}
    </div>
  );
}

function Lbs({ tg, ctx }: { tg: Tg; ctx: Ctx }) {
  if (!tg.LoadBalancerArns.length) return <>None associated</>;
  return (
    <>
      {tg.LoadBalancerArns.map((a) => (
        <A key={a} to={`/ec2/load-balancers/${lbName(a)}`} ctx={ctx}>
          {lbName(a)}
        </A>
      ))}
    </>
  );
}

function DeleteTg({ tg, ctx, onDone }: { tg: Tg; ctx: Ctx; onDone: () => void }) {
  return (
    <Modal
      title="Delete target group?"
      danger
      confirm="Yes, delete"
      onCancel={onDone}
      onConfirm={() => {
        onDone();
        if (!ctx.call('elbv2', 'delete-target-group', { 'target-group-arn': tg.TargetGroupArn })) return;
        ctx.flash({ kind: 'success', text: `Successfully deleted target group: ${tg.TargetGroupName}` });
        ctx.navigate(BASE);
      }}
    >
      <p>
        Delete <strong>{tg.TargetGroupName}</strong>? Its instances keep running.
      </p>
    </Modal>
  );
}

function List({ p, ctx }: { p: Page; ctx: Ctx }) {
  const list = targetGroupsOf(p);
  const [selected, setSelected] = useState<string[]>([]);
  const [del, setDel] = useState(false);
  const tg = list.find((t) => t.TargetGroupName === selected[0]);
  return (
    <div className="aws-page">
      <Header
        title="Target groups"
        count={list.length}
        actions={
          <>
            <Refresh ctx={ctx} />
            <Menu label="Actions" disabled={!tg} items={[['Register targets', () => ctx.navigate(`${BASE}/${tg!.TargetGroupName}?register=1`)], ['Edit health check settings', () => ctx.navigate(`${BASE}/${tg!.TargetGroupName}?tab=health`)], ['Delete', () => setDel(true)]]} />
            <button type="button" className="primary" onClick={() => ctx.navigate(`${BASE}/create`)}>
              Create target group
            </button>
          </>
        }
      />
      <CallError p={p} k="targetGroups" what="target groups" />
      <Table
        label="target groups"
        items={list}
        rowKey={(t) => t.TargetGroupName}
        selection="single"
        selected={selected}
        onSelect={setSelected}
        columns={[
          { header: 'Name', cell: (t) => <A to={`${BASE}/${t.TargetGroupName}`} ctx={ctx}>{t.TargetGroupName}</A>, text: (t) => t.TargetGroupName },
          { header: 'Port', cell: (t) => t.Port },
          { header: 'Protocol', cell: (t) => t.Protocol },
          { header: 'Target type', cell: () => 'Instance' },
          { header: 'Load balancer', cell: (t) => <Lbs tg={t} ctx={ctx} /> },
          { header: 'VPC ID', cell: (t) => t.VpcId },
        ]}
      />
      {del && tg && <DeleteTg tg={tg} ctx={ctx} onDone={() => setDel(false)} />}
    </div>
  );
}

// ------------------------------------------------------------------ health check form

interface Health {
  path: string;
  port: string;
  healthy: string;
  unhealthy: string;
  timeout: string;
  interval: string;
  codes: string;
}
// The values the API uses when a request leaves them out, which the console shows filled in.
const DEFAULTS: Health = { path: '/', port: 'traffic-port', healthy: '5', unhealthy: '2', timeout: '5', interval: '30', codes: '200' };
const healthOf = (t: Tg): Health => ({ path: t.HealthCheckPath, port: t.HealthCheckPort, healthy: String(t.HealthyThresholdCount), unhealthy: String(t.UnhealthyThresholdCount), timeout: String(t.HealthCheckTimeoutSeconds), interval: String(t.HealthCheckIntervalSeconds), codes: t.Matcher.HttpCode });
const healthParams = (h: Health) => ({
  'health-check-protocol': 'HTTP',
  'health-check-path': h.path,
  'health-check-port': h.port || 'traffic-port',
  'healthy-threshold-count': h.healthy,
  'unhealthy-threshold-count': h.unhealthy,
  'health-check-timeout-seconds': h.timeout,
  'health-check-interval-seconds': h.interval,
  matcher: `HttpCode=${h.codes}`,
});

function HealthFields({ h, set }: { h: Health; set: (h: Health) => void }) {
  const input = (k: keyof Health, label: string, description?: string) => (
    <Field label={label} description={description}>
      <input value={h[k]} autoCapitalize="off" onChange={(e) => set({ ...h, [k]: e.target.value })} />
    </Field>
  );
  return (
    <>
      {input('path', 'Health check path', 'The page the load balancer asks each target for, over HTTP.')}
      <details className="aws-details">
        <summary>Advanced health check settings</summary>
        <div className="aws-row">
          {input('port', 'Health check port', 'traffic-port, or a port number')}
          {input('codes', 'Success codes', '200, 200,302 or 200-299')}
        </div>
        <div className="aws-row">
          {input('healthy', 'Healthy threshold', 'Checks in a row, 2-10')}
          {input('unhealthy', 'Unhealthy threshold', 'Checks in a row, 2-10')}
        </div>
        <div className="aws-row">
          {input('timeout', 'Timeout', 'Seconds, 2-120')}
          {input('interval', 'Interval', 'Seconds, 5-300')}
        </div>
      </details>
    </>
  );
}

// ------------------------------------------------------------------ targets

function TargetPicker({ p, vpc, skip = [], chosen, setChosen, port, setPort }: { p: Page; vpc: string; skip?: string[]; chosen: string[]; setChosen: (ids: string[]) => void; port: string; setPort: (v: string) => void }) {
  const list = instancesOf(p).filter((i) => i.State.Name === 'running' && i.VpcId === vpc && !skip.includes(i.InstanceId));
  return (
    <>
      <CallError p={p} k="instances" what="instances" />
      <Table
        label="available instances"
        filter={false}
        items={list}
        rowKey={(i) => i.InstanceId}
        selection="multi"
        selected={chosen}
        onSelect={setChosen}
        empty="No running instances in this VPC"
        columns={[
          { header: 'Instance ID', cell: (i) => i.InstanceId },
          { header: 'Name', cell: (i) => tag(i.Tags) || '–' },
          { header: 'State', cell: (i) => <Status value={i.State.Name} /> },
          { header: 'Security groups', cell: (i) => i.SecurityGroups.map((g) => g.GroupName).join(', ') || '–' },
          { header: 'Zone', cell: (i) => i.Placement.AvailabilityZone },
        ]}
      />
      <Field label="Ports for the selected instances" description="The port the instances serve the application on.">
        <input value={port} inputMode="numeric" onChange={(e) => setPort(e.target.value)} />
      </Field>
    </>
  );
}
const targetParams = (ids: string[], port: string) => ids.map((id) => `Id=${id},Port=${port}`);

function Create({ p, ctx }: { p: Page; ctx: Ctx }) {
  const vpcs = vpcsOf(p);
  const [step, setStep] = useState(1);
  const [name, setName] = useState('');
  const [port, setPort] = useState('80');
  const [vpc, setVpc] = useState(defaultVpc(vpcs));
  const [health, setHealth] = useState(DEFAULTS);
  const [chosen, setChosen] = useState<string[]>([]);
  const [targetPort, setTargetPort] = useState('80');
  const create = () => {
    const r = ctx.call<{ TargetGroups: Tg[] }>('elbv2', 'create-target-group', { name, protocol: 'HTTP', port, 'vpc-id': vpc, 'target-type': 'instance', ...healthParams(health) });
    if (!r) return;
    if (!chosen.length || ctx.call('elbv2', 'register-targets', { 'target-group-arn': r.TargetGroups[0].TargetGroupArn, targets: targetParams(chosen, targetPort) })) ctx.flash({ kind: 'success', text: `Successfully created the target group: ${name}${chosen.length ? '' : '. It has no targets yet.'}` });
    ctx.navigate(`${BASE}/${name}`);
  };
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[[BASE, 'Target groups']]} here="Create target group" />
      <Header title={step === 1 ? 'Specify group details' : 'Register targets'} description={`Step ${step} of 2 · ${step === 1 ? 'Your load balancer routes requests to the targets in a target group and performs health checks on the targets.' : 'This is an optional step to create a target group. However, to ensure that your load balancer routes traffic to this target group you must register your targets.'}`} />
      {step === 1 ? (
        <>
          <Container title="Basic configuration">
            <Radios
              legend="Choose a target type"
              name="target-type"
              value="instance"
              onChange={() => undefined}
              options={[
                ['instance', 'Instances', 'Supports load balancing to instances within a specific VPC, and Amazon EC2 Auto Scaling.'],
                ['ip', 'IP addresses', '(opsipelago: not simulated)', true],
                ['lambda', 'Lambda function', '(opsipelago: not simulated)', true],
              ]}
            />
            <Field label="Target group name" description="A maximum of 32 alphanumeric characters including hyphens are allowed.">
              <input value={name} onChange={(e) => setName(e.target.value)} autoCapitalize="off" />
            </Field>
            <div className="aws-row">
              <Field label="Protocol">
                <select value="HTTP" disabled>
                  <option>HTTP</option>
                </select>
              </Field>
              <Field label="Port">
                <input
                  value={port}
                  inputMode="numeric"
                  onChange={(e) => {
                    setPort(e.target.value);
                    setTargetPort(e.target.value);
                  }}
                />
              </Field>
            </div>
            <VpcSelect
              vpcs={vpcs}
              value={vpc}
              onChange={(v) => {
                setVpc(v);
                setChosen([]);
              }}
            />
          </Container>
          <Container title="Health checks">
            <HealthFields h={health} set={setHealth} />
          </Container>
          <FormActions ctx={ctx} back={BASE} label="Next" disabled={!name || !/^\d+$/.test(port)} onSubmit={() => setStep(2)} />
        </>
      ) : (
        <>
          <Container title="Available instances">
            <TargetPicker p={p} vpc={vpc} chosen={chosen} setChosen={setChosen} port={targetPort} setPort={setTargetPort} />
          </Container>
          <div className="aws-actions end">
            <button type="button" className="link" onClick={() => ctx.navigate(BASE)}>
              Cancel
            </button>
            <button type="button" onClick={() => setStep(1)}>
              Previous
            </button>
            <button type="button" className="primary" onClick={create}>
              Create target group
            </button>
          </div>
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ detail

function Detail({ p, ctx, tg }: { p: Page; ctx: Ctx; tg: Tg }) {
  const [tab, setTab] = useState(p.query.tab ?? 'targets');
  const [dialog, setDialog] = useState<'register' | 'health' | 'delete' | null>(p.query.register ? 'register' : null);
  const [selected, setSelected] = useState<string[]>([]);
  const targets = res<{ TargetHealthDescriptions: Target[] }>(p, 'health')?.TargetHealthDescriptions ?? [];
  const count = (s: string) => String(targets.filter((t) => t.TargetHealth.State === s).length);
  const names = new Map(instancesOf(p).map((i) => [i.InstanceId, tag(i.Tags)]));
  const key = (t: Target) => `${t.Target.Id}:${t.Target.Port}`;
  const tags = res<{ TagDescriptions: { Tags: { Key: string; Value: string }[] }[] }>(p, 'tags')?.TagDescriptions[0]?.Tags ?? [];
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[[BASE, 'Target groups']]} here={tg.TargetGroupName} />
      <Header
        title={tg.TargetGroupName}
        actions={
          <>
            <Refresh ctx={ctx} />
            <Menu label="Actions" items={[['Edit health check settings', () => setDialog('health')], ['Delete', () => setDialog('delete')]]} />
          </>
        }
      />
      <Container title="Details">
        <KV items={[['Target type', 'Instance'], ['Protocol : Port', `${tg.Protocol}: ${tg.Port}`], ['VPC', tg.VpcId], ['Load balancer', <Lbs key="l" tg={tg} ctx={ctx} />], ['Total targets', String(targets.length)], ['Healthy', count('healthy')], ['Unhealthy', count('unhealthy')], ['Unused', count('unused')], ['Initial', count('initial')], ['Draining', count('draining')]]} />
      </Container>
      <Tabs tabs={[['targets', 'Targets'], ['health', 'Health checks'], ['tags', 'Tags']]} active={tab} onChange={setTab} />
      {tab === 'targets' && (
        <Container
          title="Registered targets"
          count={targets.length}
          actions={
            <>
              <button
                type="button"
                disabled={!selected.length}
                onClick={() => {
                  if (ctx.call('elbv2', 'deregister-targets', { 'target-group-arn': tg.TargetGroupArn, targets: selected.map((s) => `Id=${s.split(':')[0]},Port=${s.split(':')[1]}`) })) ctx.flash({ kind: 'success', text: `Deregistering ${selected.length} target(s). Requests in flight get time to finish (draining).` });
                  setSelected([]);
                }}
              >
                Deregister
              </button>
              <button type="button" className="primary" onClick={() => setDialog('register')}>
                Register targets
              </button>
            </>
          }
        >
          <CallError p={p} k="health" what="target health" />
          <Table
            label="registered targets"
            filter={false}
            items={targets}
            rowKey={key}
            selection="multi"
            selected={selected}
            onSelect={setSelected}
            columns={[
              { header: 'Instance ID', cell: (t) => <A to={`/ec2/instances/${t.Target.Id}`} ctx={ctx}>{t.Target.Id}</A> },
              { header: 'Name', cell: (t) => names.get(t.Target.Id) || '–' },
              { header: 'Port', cell: (t) => t.Target.Port },
              { header: 'Health status', cell: (t) => <Status value={t.TargetHealth.State} /> },
              { header: 'Health status details', cell: (t) => t.TargetHealth.Description ?? t.TargetHealth.Reason ?? '–' },
            ]}
          />
        </Container>
      )}
      {tab === 'health' && (
        <Container title="Health check settings" actions={<button type="button" onClick={() => setDialog('health')}>Edit</button>}>
          <KV items={[['Protocol', 'HTTP'], ['Path', tg.HealthCheckPath], ['Port', tg.HealthCheckPort === 'traffic-port' ? 'Traffic port' : tg.HealthCheckPort], ['Healthy threshold', `${tg.HealthyThresholdCount} consecutive health check successes`], ['Unhealthy threshold', `${tg.UnhealthyThresholdCount} consecutive health check failures`], ['Timeout', `${tg.HealthCheckTimeoutSeconds} seconds`], ['Interval', `${tg.HealthCheckIntervalSeconds} seconds`], ['Success codes', tg.Matcher.HttpCode]]} />
        </Container>
      )}
      {tab === 'tags' && (
        <Container title="Tags" count={tags.length}>
          <TagsTable tags={tags} />
        </Container>
      )}
      {dialog === 'delete' && <DeleteTg tg={tg} ctx={ctx} onDone={() => setDialog(null)} />}
      {dialog === 'health' && <HealthDialog tg={tg} ctx={ctx} onDone={() => setDialog(null)} />}
      {dialog === 'register' && <RegisterDialog p={p} ctx={ctx} tg={tg} skip={targets.map((t) => t.Target.Id)} onDone={() => setDialog(null)} />}
    </div>
  );
}

function HealthDialog({ tg, ctx, onDone }: { tg: Tg; ctx: Ctx; onDone: () => void }) {
  const [h, setH] = useState(healthOf(tg));
  return (
    <Modal
      title="Edit health check settings"
      confirm="Save changes"
      onCancel={onDone}
      onConfirm={() => {
        onDone();
        if (ctx.call('elbv2', 'modify-target-group', { 'target-group-arn': tg.TargetGroupArn, ...healthParams(h) })) ctx.flash({ kind: 'success', text: `Successfully modified target group: ${tg.TargetGroupName}` });
      }}
    >
      <HealthFields h={h} set={setH} />
    </Modal>
  );
}

function RegisterDialog({ p, ctx, tg, skip, onDone }: { p: Page; ctx: Ctx; tg: Tg; skip: string[]; onDone: () => void }) {
  const [chosen, setChosen] = useState<string[]>([]);
  const [port, setPort] = useState(String(tg.Port));
  return (
    <Modal
      title="Register targets"
      confirm="Register pending targets"
      busy={!chosen.length || !/^\d+$/.test(port)}
      onCancel={onDone}
      onConfirm={() => {
        onDone();
        if (ctx.call('elbv2', 'register-targets', { 'target-group-arn': tg.TargetGroupArn, targets: targetParams(chosen, port) })) ctx.flash({ kind: 'success', text: `Successfully registered ${chosen.length} target(s)` });
      }}
    >
      <TargetPicker p={p} vpc={tg.VpcId} skip={skip} chosen={chosen} setChosen={setChosen} port={port} setPort={setPort} />
    </Modal>
  );
}
