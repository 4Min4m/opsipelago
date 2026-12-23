import { useState } from 'react';
import { A, Alert, CallError, Container, date, errOf, Field, Header, KV, Menu, Modal, res, Status, Table, Tabs, type Ctx, type Page } from './common';
import { sgsOf } from './Ec2';
import { Crumbs, defaultVpc, FormActions, Radios, Refresh, SgPicker, SubnetPicker, subnetsOf, TagsTable, VpcSelect, vpcsOf } from './forms';
import { targetGroupsOf } from './TargetGroups';

/** EC2 > Load Balancing > Load Balancers: Application Load Balancers, their listeners, rules and certificates. */

interface Lb {
  LoadBalancerArn: string;
  LoadBalancerName: string;
  DNSName: string;
  CanonicalHostedZoneId: string;
  CreatedTime: string;
  State: { Code: string };
  Scheme: string;
  VpcId: string;
  IpAddressType: string;
  AvailabilityZones: { ZoneName: string; SubnetId: string }[];
  SecurityGroups: string[];
}
interface Action {
  Type: string;
  TargetGroupArn?: string;
  RedirectConfig?: { Protocol: string; Port: string; Host: string; Path: string; Query: string; StatusCode: string };
  FixedResponseConfig?: { StatusCode: string; ContentType: string; MessageBody?: string };
}
interface Listener {
  ListenerArn: string;
  Port: number;
  Protocol: string;
  SslPolicy?: string;
  Certificates?: { CertificateArn: string }[];
  DefaultActions: Action[];
}
interface Rule {
  RuleArn: string;
  Priority: string;
  Conditions: { Field: string; Values: string[] }[];
  Actions: Action[];
  IsDefault: boolean;
}
interface Cert {
  CertificateArn: string;
  DomainName: string;
}

const BASE = '/ec2/load-balancers';
const tgName = (arn: string) => arn.split('/')[1];
const certsOf = (p: Page) => res<{ CertificateSummaryList: Cert[] }>(p, 'certificates')?.CertificateSummaryList ?? [];
const RECOMMENDED = 'ELBSecurityPolicy-TLS13-1-2-Res-2021-06';

export function LoadBalancers({ p, ctx }: { p: Page; ctx: Ctx }) {
  if (p.id === 'create') return <TypeChoice ctx={ctx} />;
  if (p.id === 'create/application') return <Create p={p} ctx={ctx} />;
  if (!p.id) return <List p={p} ctx={ctx} />;
  const [name, port] = p.id.split('/');
  const lb = res<{ LoadBalancers: Lb[] }>(p, 'loadBalancers')?.LoadBalancers.find((l) => l.LoadBalancerName === name);
  if (!lb) return <Gone p={p} ctx={ctx} name={name} />;
  if (!port) return <Detail p={p} ctx={ctx} lb={lb} />;
  const l = listenersOf(p).find((x) => String(x.Port) === port);
  return l ? <ListenerDetail p={p} ctx={ctx} lb={lb} l={l} /> : <Gone p={p} ctx={ctx} name={`listener ${port}`} />;
}

function Gone({ p, ctx, name }: { p: Page; ctx: Ctx; name: string }) {
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[[BASE, 'Load balancers']]} here={name} />
      <CallError p={p} k="loadBalancers" what="load balancers" />
      {!errOf(p, 'loadBalancers') && <Alert title="Not found">{`There is no ${name} in this Region.`}</Alert>}
    </div>
  );
}

const listenersOf = (p: Page) => res<{ Listeners: Listener[] }>(p, 'listeners')?.Listeners ?? [];
const rulesOf = (p: Page, port: number) => res<{ Rules: Rule[] }>(p, `rules:${port}`)?.Rules ?? [];

function ActionText({ a, ctx }: { a: Action; ctx: Ctx }) {
  if (a.TargetGroupArn)
    return (
      <>
        Forward to target group <A to={`/ec2/target-groups/${tgName(a.TargetGroupArn)}`} ctx={ctx}>{tgName(a.TargetGroupArn)}</A>
      </>
    );
  if (a.RedirectConfig) {
    const r = a.RedirectConfig;
    return <>{`Redirect to ${r.Protocol}://${r.Host}:${r.Port}${r.Path}?${r.Query} (${r.StatusCode})`}</>;
  }
  return <>{`Return fixed response ${a.FixedResponseConfig?.StatusCode ?? ''}`}</>;
}

function List({ p, ctx }: { p: Page; ctx: Ctx }) {
  const list = res<{ LoadBalancers: Lb[] }>(p, 'loadBalancers')?.LoadBalancers ?? [];
  const [selected, setSelected] = useState<string[]>([]);
  const [del, setDel] = useState(false);
  const lb = list.find((l) => l.LoadBalancerName === selected[0]);
  return (
    <div className="aws-page">
      <Header
        title="Load balancers"
        count={list.length}
        description="Elastic Load Balancing scales your load balancer capacity automatically in response to changes in incoming traffic."
        actions={
          <>
            <Refresh ctx={ctx} />
            <Menu label="Actions" disabled={!lb} items={[['Edit security groups', () => ctx.navigate(`${BASE}/${lb!.LoadBalancerName}?tab=security`)], ['Delete load balancer', () => setDel(true)]]} />
            <button type="button" className="primary" onClick={() => ctx.navigate(`${BASE}/create`)}>
              Create load balancer
            </button>
          </>
        }
      />
      <CallError p={p} k="loadBalancers" what="load balancers" />
      <Table
        label="load balancers"
        items={list}
        rowKey={(l) => l.LoadBalancerName}
        selection="single"
        selected={selected}
        onSelect={setSelected}
        columns={[
          { header: 'Name', cell: (l) => <A to={`${BASE}/${l.LoadBalancerName}`} ctx={ctx}>{l.LoadBalancerName}</A>, text: (l) => l.LoadBalancerName },
          { header: 'State', cell: (l) => <Status value={l.State.Code} /> },
          { header: 'Type', cell: () => 'application' },
          { header: 'Scheme', cell: (l) => l.Scheme },
          { header: 'VPC ID', cell: (l) => l.VpcId },
          { header: 'Availability Zones', cell: (l) => `${l.AvailabilityZones.length} Availability Zones` },
          { header: 'DNS name', cell: (l) => <code>{l.DNSName}</code>, text: (l) => l.DNSName },
        ]}
      />
      {del && lb && <DeleteLb lb={lb} ctx={ctx} onDone={() => setDel(false)} />}
    </div>
  );
}

function DeleteLb({ lb, ctx, onDone }: { lb: Lb; ctx: Ctx; onDone: () => void }) {
  return (
    <Modal
      title="Delete load balancer"
      danger
      confirm="Delete"
      confirmText="confirm"
      onCancel={onDone}
      onConfirm={() => {
        onDone();
        if (!ctx.call('elbv2', 'delete-load-balancer', { 'load-balancer-arn': lb.LoadBalancerArn })) return;
        ctx.flash({ kind: 'success', text: `Successfully deleted load balancer: ${lb.LoadBalancerName}` });
        ctx.navigate(BASE);
      }}
    >
      <p>
        Delete load balancer <strong>{lb.LoadBalancerName}</strong> permanently? Its listeners go with it. This action can&apos;t be undone.
      </p>
      <p className="muted">Deleting a load balancer won&apos;t delete its target groups or stop the instances behind it.</p>
    </Modal>
  );
}

function TypeChoice({ ctx }: { ctx: Ctx }) {
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[[BASE, 'Load balancers']]} here="Compare and select load balancer type" />
      <Header title="Compare and select load balancer type" />
      <div className="aws-grid">
        <Container title="Application Load Balancer">
          <p>Choose an Application Load Balancer when you need a flexible feature set for your applications with HTTP and HTTPS traffic. It works at the request level: it can route by path or host name.</p>
          <button type="button" className="primary" onClick={() => ctx.navigate(`${BASE}/create/application`)}>
            Create
          </button>
        </Container>
        <Container title="Network Load Balancer">
          <p>For TCP, UDP and TLS traffic at the connection level, with ultra-high performance and static IP addresses.</p>
          <p className="muted">opsipelago: not simulated.</p>
        </Container>
        <Container title="Gateway Load Balancer">
          <p>For a fleet of third-party virtual appliances, such as firewalls.</p>
          <p className="muted">opsipelago: not simulated.</p>
        </Container>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ listeners

interface ActionForm {
  type: 'forward' | 'redirect' | 'fixed-response';
  tg: string;
  port: string;
  status: string;
  code: string;
  body: string;
  /** The rest of an existing redirect (host, path, query), kept when it is edited here. */
  redirect?: Action['RedirectConfig'];
}
const formOf = (a?: Action): ActionForm => ({
  type: (a?.Type as ActionForm['type']) ?? 'forward',
  tg: a?.TargetGroupArn ?? '',
  port: a?.RedirectConfig?.Port ?? '443',
  status: a?.RedirectConfig?.StatusCode ?? 'HTTP_301',
  code: a?.FixedResponseConfig?.StatusCode ?? '503',
  body: a?.FixedResponseConfig?.MessageBody ?? '',
  redirect: a?.RedirectConfig,
});
const actionJson = (f: ActionForm) => {
  const a =
    f.type === 'forward'
      ? { Type: 'forward', TargetGroupArn: f.tg }
      : f.type === 'redirect'
        ? { Type: 'redirect', RedirectConfig: { ...f.redirect, Protocol: 'HTTPS', Port: f.port, StatusCode: f.status } }
        : { Type: 'fixed-response', FixedResponseConfig: { StatusCode: f.code, ContentType: 'text/plain', ...(f.body ? { MessageBody: f.body } : {}) } };
  return [JSON.stringify([a])];
};
const actionReady = (f: ActionForm) => f.type !== 'forward' || !!f.tg;

function ActionFields({ p, ctx, f, set, vpc }: { p: Page; ctx: Ctx; f: ActionForm; set: (f: ActionForm) => void; vpc: string }) {
  const tgs = targetGroupsOf(p).filter((t) => t.VpcId === vpc);
  return (
    <>
      <Radios
        legend="Routing action"
        name="action"
        value={f.type}
        onChange={(type) => set({ ...f, type })}
        options={[
          ['forward', 'Forward to target groups'],
          ['redirect', 'Redirect to URL'],
          ['fixed-response', 'Return fixed response'],
        ]}
      />
      {f.type === 'forward' && (
        <>
          <Field label="Target group">
            <select value={f.tg} onChange={(e) => set({ ...f, tg: e.target.value })}>
              <option value="">Select a target group</option>
              {tgs.map((t) => (
                <option key={t.TargetGroupArn} value={t.TargetGroupArn}>
                  {t.TargetGroupName} · {t.Protocol} {t.Port}
                </option>
              ))}
            </select>
          </Field>
          <p>
            <A to="/ec2/target-groups/create" ctx={ctx}>
              Create target group
            </A>
          </p>
        </>
      )}
      {f.type === 'redirect' && (
        <div className="aws-row">
          <Field label="Protocol">
            <select value="HTTPS" disabled>
              <option>HTTPS</option>
            </select>
          </Field>
          <Field label="Redirect port">
            <input value={f.port} inputMode="numeric" onChange={(e) => set({ ...f, port: e.target.value })} />
          </Field>
          <Field label="Status code">
            <select value={f.status} onChange={(e) => set({ ...f, status: e.target.value })}>
              <option value="HTTP_301">301 - Permanently moved</option>
              <option value="HTTP_302">302 - Found</option>
            </select>
          </Field>
        </div>
      )}
      {f.type === 'fixed-response' && (
        <div className="aws-row">
          <Field label="Response code">
            <input value={f.code} inputMode="numeric" onChange={(e) => set({ ...f, code: e.target.value })} />
          </Field>
          <Field label="Response body - optional">
            <input value={f.body} onChange={(e) => set({ ...f, body: e.target.value })} />
          </Field>
        </div>
      )}
    </>
  );
}

interface ListenerForm {
  protocol: string;
  port: string;
  cert: string;
  policy: string;
  action: ActionForm;
}
const listenerForm = (l?: Listener): ListenerForm => ({ protocol: l?.Protocol ?? 'HTTP', port: String(l?.Port ?? 80), cert: l?.Certificates?.[0]?.CertificateArn ?? '', policy: l?.SslPolicy ?? RECOMMENDED, action: formOf(l?.DefaultActions[0]) });
const listenerParams = (f: ListenerForm) => ({ protocol: f.protocol, port: f.port, 'default-actions': actionJson(f.action), ...(f.protocol === 'HTTPS' ? { certificates: [`CertificateArn=${f.cert}`], 'ssl-policy': f.policy } : {}) });
const listenerReady = (f: ListenerForm) => /^\d+$/.test(f.port) && actionReady(f.action) && (f.protocol === 'HTTP' || !!f.cert);

function CertSelect({ p, value, onChange, skip = [] }: { p: Page; value: string; onChange: (arn: string) => void; skip?: string[] }) {
  const certs = certsOf(p).filter((c) => !skip.includes(c.CertificateArn));
  return (
    <>
      <Field label="Certificate (from ACM)" description="Only certificates that are issued in this Region can be used.">
        <select value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">Select a certificate</option>
          {certs.map((c) => (
            <option key={c.CertificateArn} value={c.CertificateArn}>
              {c.DomainName} · {c.CertificateArn.split('/')[1]}
            </option>
          ))}
        </select>
      </Field>
      <CallError p={p} k="certificates" what="certificates" />
      {!certs.length && !errOf(p, 'certificates') && <p className="muted">No issued certificates. Request one with aws acm request-certificate.</p>}
    </>
  );
}

function ListenerFields({ p, ctx, f, set, vpc }: { p: Page; ctx: Ctx; f: ListenerForm; set: (f: ListenerForm) => void; vpc: string }) {
  return (
    <>
      <div className="aws-row">
        <Field label="Protocol">
          <select value={f.protocol} onChange={(e) => set({ ...f, protocol: e.target.value, port: e.target.value === 'HTTPS' && f.port === '80' ? '443' : e.target.value === 'HTTP' && f.port === '443' ? '80' : f.port })}>
            <option>HTTP</option>
            <option>HTTPS</option>
          </select>
        </Field>
        <Field label="Port">
          <input value={f.port} inputMode="numeric" onChange={(e) => set({ ...f, port: e.target.value })} />
        </Field>
      </div>
      <ActionFields p={p} ctx={ctx} vpc={vpc} f={f.action} set={(action) => set({ ...f, action })} />
      {f.protocol === 'HTTPS' && (
        <>
          <Field label="Security policy" description="Which TLS versions and ciphers the load balancer accepts from clients.">
            <select value={f.policy} onChange={(e) => set({ ...f, policy: e.target.value })}>
              {((p.sslPolicies as string[]) ?? []).map((s) => (
                <option key={s} value={s}>
                  {s}
                  {s === RECOMMENDED ? ' (recommended)' : ''}
                </option>
              ))}
            </select>
          </Field>
          <CertSelect p={p} value={f.cert} onChange={(cert) => set({ ...f, cert })} />
        </>
      )}
    </>
  );
}

// ------------------------------------------------------------------ create

function Create({ p, ctx }: { p: Page; ctx: Ctx }) {
  const vpcs = vpcsOf(p);
  const sgs = sgsOf(p);
  const sgDefault = (v: string) => sgs.filter((g) => g.VpcId === v && g.GroupName === 'default').map((g) => g.GroupId);
  const [name, setName] = useState('');
  const [scheme, setScheme] = useState<'internet-facing' | 'internal'>('internet-facing');
  const [vpc, setVpc] = useState(defaultVpc(vpcs));
  const [subnets, setSubnets] = useState<string[]>([]);
  const [groups, setGroups] = useState<string[]>(sgDefault(defaultVpc(vpcs)));
  const [listener, setListener] = useState(listenerForm());
  const mine = subnetsOf(p).filter((s) => s.VpcId === vpc);
  const create = () => {
    const r = ctx.call<{ LoadBalancers: Lb[] }>('elbv2', 'create-load-balancer', { name, scheme, type: 'application', subnets, 'security-groups': groups });
    if (!r) return;
    const lb = r.LoadBalancers[0];
    // As in the real console, the listener is a second call: when it fails, the load balancer exists without it.
    if (ctx.call('elbv2', 'create-listener', { 'load-balancer-arn': lb.LoadBalancerArn, ...listenerParams(listener) })) ctx.flash({ kind: 'success', text: `Successfully created load balancer: ${name}. It might take a few minutes for it to be fully set up and ready to route traffic.` });
    ctx.navigate(`${BASE}/${name}`);
  };
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[[BASE, 'Load balancers']]} here="Create Application Load Balancer" />
      <Header title="Create Application Load Balancer" description="The load balancer distributes incoming HTTP and HTTPS traffic across targets such as EC2 instances, based on request attributes." />
      <Container title="Basic configuration">
        <Field label="Load balancer name" description="A maximum of 32 alphanumeric characters including hyphens are allowed. The name can't be changed later.">
          <input value={name} onChange={(e) => setName(e.target.value)} autoCapitalize="off" />
        </Field>
        <Radios
          legend="Scheme"
          name="scheme"
          value={scheme}
          onChange={setScheme}
          options={[
            ['internet-facing', 'Internet-facing', 'Serves internet-facing traffic. Its subnets need a route to an internet gateway.'],
            ['internal', 'Internal', 'Serves internal traffic, on private IP addresses.'],
          ]}
        />
      </Container>
      <Container title="Network mapping">
        <VpcSelect
          vpcs={vpcs}
          value={vpc}
          onChange={(v) => {
            setVpc(v);
            setSubnets([]);
            setGroups(sgDefault(v));
            setListener({ ...listener, action: { ...listener.action, tg: '' } });
          }}
        />
        <p className="muted">Select at least two Availability Zones and one subnet for each zone.</p>
        <SubnetPicker subnets={mine} value={subnets} onChange={setSubnets} />
      </Container>
      <Container title="Security groups">
        <p className="muted">A security group is a set of firewall rules that control the traffic to your load balancer. The default group lets nobody in from the internet.</p>
        <SgPicker groups={sgs.filter((g) => g.VpcId === vpc)} value={groups} onChange={setGroups} />
      </Container>
      <Container title="Listeners and routing">
        <ListenerFields p={p} ctx={ctx} vpc={vpc} f={listener} set={setListener} />
      </Container>
      <FormActions ctx={ctx} back={BASE} label="Create load balancer" disabled={!name || subnets.length < 1 || !listenerReady(listener)} onSubmit={create} />
    </div>
  );
}

// ------------------------------------------------------------------ detail

function Detail({ p, ctx, lb }: { p: Page; ctx: Ctx; lb: Lb }) {
  const [tab, setTab] = useState(p.query.tab ?? 'listeners');
  const [dialog, setDialog] = useState<'delete' | 'add' | 'remove' | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const listeners = listenersOf(p);
  const chosen = listeners.find((l) => l.ListenerArn === selected[0]);
  const certs = certsOf(p);
  const tags = res<{ TagDescriptions: { Tags: { Key: string; Value: string }[] }[] }>(p, 'tags')?.TagDescriptions[0]?.Tags ?? [];
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[[BASE, 'Load balancers']]} here={lb.LoadBalancerName} />
      <Header
        title={lb.LoadBalancerName}
        actions={
          <>
            <Refresh ctx={ctx} />
            <Menu label="Actions" items={[['Delete load balancer', () => setDialog('delete')]]} />
          </>
        }
      />
      <Container title="Details">
        <KV
          items={[
            ['Load balancer type', 'Application'],
            ['Status', <Status key="s" value={lb.State.Code} />],
            ['Scheme', lb.Scheme === 'internal' ? 'Internal' : 'Internet-facing'],
            ['VPC', lb.VpcId],
            ['Hosted zone', lb.CanonicalHostedZoneId],
            ['Load balancer IP address type', 'IPv4'],
            ['Date created', date(lb.CreatedTime)],
            ['DNS name', <code key="d">{lb.DNSName}</code>],
            ['Load balancer ARN', <code key="a">{lb.LoadBalancerArn}</code>],
          ]}
        />
      </Container>
      <Tabs tabs={[['listeners', 'Listeners and rules'], ['network', 'Network mapping'], ['security', 'Security'], ['tags', 'Tags']]} active={tab} onChange={setTab} />
      {tab === 'listeners' && (
        <Container
          title="Listeners and rules"
          count={listeners.length}
          actions={
            <>
              <Menu label="Manage listener" disabled={!chosen} items={[['View and edit listener', () => ctx.navigate(`${BASE}/${lb.LoadBalancerName}/${chosen!.Port}`)], ['Delete listener', () => setDialog('remove')]]} />
              <button type="button" onClick={() => setDialog('add')}>
                Add listener
              </button>
            </>
          }
        >
          <CallError p={p} k="listeners" what="listeners" />
          {!listeners.length && !errOf(p, 'listeners') && <Alert kind="warning">This load balancer has no listeners, so it answers nobody. Add one.</Alert>}
          <Table
            label="listeners"
            filter={false}
            items={listeners}
            rowKey={(l) => l.ListenerArn}
            selection="single"
            selected={selected}
            onSelect={setSelected}
            columns={[
              { header: 'Protocol:Port', cell: (l) => <A to={`${BASE}/${lb.LoadBalancerName}/${l.Port}`} ctx={ctx}>{`${l.Protocol}:${l.Port}`}</A> },
              { header: 'Default action', cell: (l) => <ActionText a={l.DefaultActions[0]} ctx={ctx} /> },
              { header: 'Rules', cell: (l) => `${rulesOf(p, l.Port).length} rule${rulesOf(p, l.Port).length === 1 ? '' : 's'}` },
              { header: 'Security policy', cell: (l) => l.SslPolicy ?? 'Not applicable' },
              { header: 'Default SSL/TLS certificate', cell: (l) => (l.Certificates ? certs.find((c) => c.CertificateArn === l.Certificates![0].CertificateArn)?.DomainName ?? l.Certificates[0].CertificateArn : 'Not applicable') },
            ]}
          />
        </Container>
      )}
      {tab === 'network' && (
        <Container title="Network mapping">
          <KV items={[['VPC', lb.VpcId], ...lb.AvailabilityZones.map((z) => [z.ZoneName, z.SubnetId] as [string, string])]} />
          <p className="muted">opsipelago: changing a load balancer&apos;s subnets is not simulated.</p>
        </Container>
      )}
      {tab === 'security' && <SecurityTab p={p} ctx={ctx} lb={lb} />}
      {tab === 'tags' && (
        <Container title="Tags" count={tags.length}>
          <TagsTable tags={tags} />
        </Container>
      )}
      {dialog === 'delete' && <DeleteLb lb={lb} ctx={ctx} onDone={() => setDialog(null)} />}
      {dialog === 'add' && <ListenerDialog p={p} ctx={ctx} lb={lb} onDone={() => setDialog(null)} />}
      {dialog === 'remove' && chosen && (
        <Modal
          title="Delete listener"
          danger
          confirm="Delete"
          onCancel={() => setDialog(null)}
          onConfirm={() => {
            setDialog(null);
            if (ctx.call('elbv2', 'delete-listener', { 'listener-arn': chosen.ListenerArn })) ctx.flash({ kind: 'success', text: `Successfully deleted listener ${chosen.Protocol}:${chosen.Port}` });
            setSelected([]);
          }}
        >
          <p>
            Delete listener <strong>{`${chosen.Protocol}:${chosen.Port}`}</strong> and its rules? The load balancer stops answering on this port.
          </p>
        </Modal>
      )}
    </div>
  );
}

function SecurityTab({ p, ctx, lb }: { p: Page; ctx: Ctx; lb: Lb }) {
  const sgs = sgsOf(p);
  const [edit, setEdit] = useState(false);
  const [groups, setGroups] = useState(lb.SecurityGroups);
  return (
    <Container
      title="Security groups"
      count={lb.SecurityGroups.length}
      actions={
        <button
          type="button"
          onClick={() => {
            setGroups(lb.SecurityGroups);
            setEdit(true);
          }}
        >
          Edit
        </button>
      }
    >
      <Table label="security groups" filter={false} items={lb.SecurityGroups} rowKey={(g) => g} columns={[{ header: 'Security Group ID', cell: (g) => <A to={`/ec2/security-groups/${g}`} ctx={ctx}>{g}</A> }, { header: 'Name', cell: (g) => sgs.find((s) => s.GroupId === g)?.GroupName ?? '–' }, { header: 'Description', cell: (g) => sgs.find((s) => s.GroupId === g)?.Description ?? '–' }]} />
      {edit && (
        <Modal
          title="Edit security groups"
          confirm="Save changes"
          busy={!groups.length}
          onCancel={() => setEdit(false)}
          onConfirm={() => {
            setEdit(false);
            if (ctx.call('elbv2', 'set-security-groups', { 'load-balancer-arn': lb.LoadBalancerArn, 'security-groups': groups })) ctx.flash({ kind: 'success', text: 'Successfully updated security groups' });
          }}
        >
          <SgPicker groups={sgs.filter((g) => g.VpcId === lb.VpcId)} value={groups} onChange={setGroups} />
        </Modal>
      )}
    </Container>
  );
}

/** Add a listener, or edit one. */
function ListenerDialog({ p, ctx, lb, l, onDone }: { p: Page; ctx: Ctx; lb: Lb; l?: Listener; onDone: () => void }) {
  const [f, setF] = useState(listenerForm(l));
  return (
    <Modal
      title={l ? 'Edit listener' : 'Add listener'}
      confirm={l ? 'Save changes' : 'Add listener'}
      busy={!listenerReady(f)}
      onCancel={onDone}
      onConfirm={() => {
        const ok = l ? ctx.call('elbv2', 'modify-listener', { 'listener-arn': l.ListenerArn, ...listenerParams(f) }) : ctx.call('elbv2', 'create-listener', { 'load-balancer-arn': lb.LoadBalancerArn, ...listenerParams(f) });
        onDone();
        if (!ok) return;
        ctx.flash({ kind: 'success', text: `Successfully ${l ? 'modified' : 'created'} listener ${f.protocol}:${f.port}` });
        if (l && f.port !== String(l.Port)) ctx.navigate(`${BASE}/${lb.LoadBalancerName}/${f.port}`);
      }}
    >
      <ListenerFields p={p} ctx={ctx} vpc={lb.VpcId} f={f} set={setF} />
    </Modal>
  );
}

function ListenerDetail({ p, ctx, lb, l }: { p: Page; ctx: Ctx; lb: Lb; l: Listener }) {
  const [tab, setTab] = useState('rules');
  const [dialog, setDialog] = useState<'edit' | 'rule' | 'cert' | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const rules = rulesOf(p, l.Port);
  const rule = rules.find((r) => r.RuleArn === selected[0]);
  const name = `${l.Protocol}:${l.Port}`;
  const certs = certsOf(p);
  const attached = res<{ Certificates: { CertificateArn: string; IsDefault: boolean }[] }>(p, 'listenerCertificates')?.Certificates ?? [];
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[[BASE, 'Load balancers'], [`${BASE}/${lb.LoadBalancerName}`, lb.LoadBalancerName]]} here={`${name} listener`} />
      <Header title={name} actions={<button type="button" onClick={() => setDialog('edit')}>Edit listener</button>} />
      <Container title="Details">
        <KV items={[['Protocol:Port', name], ['Load balancer', lb.LoadBalancerName], ['Default action', <ActionText key="a" a={l.DefaultActions[0]} ctx={ctx} />], ...(l.SslPolicy ? ([['Security policy', l.SslPolicy]] as [string, string][]) : [])]} />
      </Container>
      {l.Protocol === 'HTTPS' && <Tabs tabs={[['rules', 'Rules'], ['certificates', 'Certificates']]} active={tab} onChange={setTab} />}
      {tab === 'rules' && (
        <Container
          title="Listener rules"
          count={rules.length}
          actions={
            <>
              <button
                type="button"
                disabled={!rule || rule.IsDefault}
                onClick={() => {
                  if (ctx.call('elbv2', 'delete-rule', { 'rule-arn': rule!.RuleArn })) ctx.flash({ kind: 'success', text: `Successfully deleted rule with priority ${rule!.Priority}` });
                  setSelected([]);
                }}
              >
                Delete rule
              </button>
              <button type="button" className="primary" onClick={() => setDialog('rule')}>
                Add rule
              </button>
            </>
          }
        >
          <p className="muted">Rules are tried in priority order, lowest number first. A request that matches none gets the default action.</p>
          <CallError p={p} k={`rules:${l.Port}`} what="rules" />
          <Table
            label="rules"
            filter={false}
            items={rules}
            rowKey={(r) => r.RuleArn}
            selection="single"
            selected={selected}
            onSelect={setSelected}
            columns={[
              { header: 'Priority', cell: (r) => (r.IsDefault ? 'Last (default)' : r.Priority) },
              { header: 'Conditions (If)', cell: (r) => (r.IsDefault ? 'If no other rule applies' : r.Conditions.map((c) => `${c.Field === 'path-pattern' ? 'Path Pattern' : 'HTTP Host Header'} is ${c.Values.join(' or ')}`).join(' AND ')) },
              { header: 'Actions (Then)', cell: (r) => <ActionText a={r.Actions[0]} ctx={ctx} /> },
            ]}
          />
        </Container>
      )}
      {tab === 'certificates' && (
        <Container title="Certificates" count={attached.length} actions={<button type="button" onClick={() => setDialog('cert')}>Add certificate</button>}>
          <p className="muted">The default certificate answers clients whose host name matches no other certificate. SNI picks among the rest.</p>
          <Table
            label="certificates"
            filter={false}
            items={attached}
            rowKey={(c) => c.CertificateArn}
            columns={[
              { header: 'Domain name', cell: (c) => certs.find((x) => x.CertificateArn === c.CertificateArn)?.DomainName ?? '–' },
              { header: 'Certificate ID', cell: (c) => <code>{c.CertificateArn.split('/')[1]}</code> },
              { header: 'Default', cell: (c) => (c.IsDefault ? 'Yes' : 'No') },
              {
                header: 'Remove',
                cell: (c) => (
                  <button type="button" className="link" disabled={c.IsDefault} onClick={() => ctx.call('elbv2', 'remove-listener-certificates', { 'listener-arn': l.ListenerArn, certificates: [`CertificateArn=${c.CertificateArn}`] })}>
                    Remove
                  </button>
                ),
              },
            ]}
          />
        </Container>
      )}
      {dialog === 'edit' && <ListenerDialog p={p} ctx={ctx} lb={lb} l={l} onDone={() => setDialog(null)} />}
      {dialog === 'rule' && <RuleDialog p={p} ctx={ctx} lb={lb} l={l} rules={rules} onDone={() => setDialog(null)} />}
      {dialog === 'cert' && <CertDialog p={p} ctx={ctx} l={l} attached={attached.map((c) => c.CertificateArn)} onDone={() => setDialog(null)} />}
    </div>
  );
}

function CertDialog({ p, ctx, l, attached, onDone }: { p: Page; ctx: Ctx; l: Listener; attached: string[]; onDone: () => void }) {
  const [cert, setCert] = useState('');
  return (
    <Modal
      title="Add certificate"
      confirm="Add"
      busy={!cert}
      onCancel={onDone}
      onConfirm={() => {
        onDone();
        if (ctx.call('elbv2', 'add-listener-certificates', { 'listener-arn': l.ListenerArn, certificates: [`CertificateArn=${cert}`] })) ctx.flash({ kind: 'success', text: 'Successfully added the certificate' });
      }}
    >
      <CertSelect p={p} value={cert} onChange={setCert} skip={attached} />
    </Modal>
  );
}

function RuleDialog({ p, ctx, lb, l, rules, onDone }: { p: Page; ctx: Ctx; lb: Lb; l: Listener; rules: Rule[]; onDone: () => void }) {
  const [field, setField] = useState<'path-pattern' | 'host-header'>('path-pattern');
  const [values, setValues] = useState('');
  const [priority, setPriority] = useState(String(Math.max(0, ...rules.filter((r) => !r.IsDefault).map((r) => Number(r.Priority))) + 1));
  const [action, setAction] = useState(formOf());
  const list = values.split(',').map((v) => v.trim()).filter(Boolean);
  return (
    <Modal
      title="Add rule"
      confirm="Create"
      busy={!list.length || !/^\d+$/.test(priority) || !actionReady(action)}
      onCancel={onDone}
      onConfirm={() => {
        onDone();
        if (ctx.call('elbv2', 'create-rule', { 'listener-arn': l.ListenerArn, priority, conditions: [JSON.stringify([{ Field: field, Values: list }])], actions: actionJson(action) })) ctx.flash({ kind: 'success', text: `Successfully created rule with priority ${priority}` });
      }}
    >
      <Field label="Rule condition type">
        <select value={field} onChange={(e) => setField(e.target.value as typeof field)}>
          <option value="host-header">Host header</option>
          <option value="path-pattern">Path</option>
        </select>
      </Field>
      <Field label={field === 'path-pattern' ? 'Path is' : 'Host header is'} description="Separate several values with commas. * matches any characters, ? exactly one. A path pattern is case-sensitive.">
        <input value={values} onChange={(e) => setValues(e.target.value)} placeholder={field === 'path-pattern' ? '/api/*' : '*.example.com'} autoCapitalize="off" />
      </Field>
      <ActionFields p={p} ctx={ctx} vpc={lb.VpcId} f={action} set={setAction} />
      <Field label="Priority" description="1 - 50000. The lowest number is tried first.">
        <input value={priority} inputMode="numeric" onChange={(e) => setPriority(e.target.value)} />
      </Field>
    </Modal>
  );
}
