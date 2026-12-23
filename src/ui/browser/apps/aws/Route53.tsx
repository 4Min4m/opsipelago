import { useState } from 'react';
import { A, Alert, CallError, Container, date, errOf, Field, Header, KV, Modal, res, Table, Tabs, type Ctx, type Page } from './common';
import { Crumbs, FormActions, Refresh } from './forms';

/** Route 53: hosted zones and their records, and the registered domains with their name servers. */

interface Zone {
  Id: string;
  Name: string;
  Config: { Comment?: string };
  ResourceRecordSetCount: number;
}
export interface RecordSet {
  Name: string;
  Type: string;
  TTL?: number;
  ResourceRecords?: { Value: string }[];
  AliasTarget?: { HostedZoneId: string; DNSName: string; EvaluateTargetHealth: boolean };
}
interface Lb {
  LoadBalancerName: string;
  DNSName: string;
  CanonicalHostedZoneId: string;
}

const ZONES = '/route53/hosted-zones';
const DOMAINS = '/route53/domains';
/** The console shows names without the final dot, and a wildcard as an asterisk. */
export const plain = (n: string) => n.replace(/\.$/, '').replace(/^\\052/, '*');
export const zoneId = (z: { Id: string }) => z.Id.replace('/hostedzone/', '');
const zonesOf = (p: Page) => res<{ HostedZones: Zone[] }>(p, 'zones')?.HostedZones ?? [];
const domainsOf = (p: Page) => res<{ Domains: { DomainName: string; Expiry: string; AutoRenew: boolean; TransferLock: boolean }[] }>(p, 'domains')?.Domains ?? [];
const recordsOf = (p: Page) => res<{ ResourceRecordSets: RecordSet[] }>(p, 'records')?.ResourceRecordSets ?? [];
const keyOf = (r: RecordSet) => `${plain(r.Name)} ${r.Type}`;

export function Route53({ p, ctx }: { p: Page; ctx: Ctx }) {
  const [id, action] = p.id.split('/');
  if (p.view === 'domains') return id ? <Domain p={p} ctx={ctx} name={id} /> : <Domains p={p} ctx={ctx} />;
  if (p.view !== 'hosted-zones') return <Dashboard p={p} ctx={ctx} />;
  if (!id) return <Zones p={p} ctx={ctx} />;
  if (id === 'create') return <CreateZone ctx={ctx} now={p.now} />;
  const got = res<{ HostedZone: Zone; DelegationSet: { NameServers: string[] } }>(p, 'zone');
  if (!got) {
    return (
      <div className="aws-page">
        <Crumbs ctx={ctx} trail={[[ZONES, 'Hosted zones']]} here={id} />
        <CallError p={p} k="zone" what="the hosted zone" />
      </div>
    );
  }
  if (action === 'create-record') return <RecordForm p={p} ctx={ctx} zone={got.HostedZone} />;
  const edit = action === 'edit-record' ? recordsOf(p).find((r) => keyOf(r) === `${p.query.name} ${p.query.type}`) : undefined;
  if (edit) return <RecordForm p={p} ctx={ctx} zone={got.HostedZone} record={edit} />;
  return <ZoneDetail p={p} ctx={ctx} zone={got.HostedZone} ns={got.DelegationSet.NameServers} />;
}

function Dashboard({ p, ctx }: { p: Page; ctx: Ctx }) {
  return (
    <div className="aws-page">
      <Header title="Route 53 Dashboard" />
      <CallError p={p} k="zones" what="hosted zones" />
      <CallError p={p} k="domains" what="registered domains" />
      <Container title="Resources" actions={<Refresh ctx={ctx} />}>
        <div className="aws-resource-grid">
          <A to={ZONES} ctx={ctx}>
            <span>Hosted zones</span>
            <strong>{errOf(p, 'zones') ? '–' : zonesOf(p).length}</strong>
          </A>
          <A to={DOMAINS} ctx={ctx}>
            <span>Registered domains</span>
            <strong>{errOf(p, 'domains') ? '–' : domainsOf(p).length}</strong>
          </A>
        </div>
      </Container>
      <Container title="DNS management">
        <p>A hosted zone tells Route 53 how to respond to DNS queries for a domain such as example.com.</p>
        <div>
          <button type="button" className="primary" onClick={() => ctx.navigate(`${ZONES}/create`)}>
            Create hosted zone
          </button>
        </div>
      </Container>
    </div>
  );
}

// ------------------------------------------------------------------ hosted zones

function Zones({ p, ctx }: { p: Page; ctx: Ctx }) {
  const zones = zonesOf(p);
  const [selected, setSelected] = useState<string[]>([]);
  const [del, setDel] = useState(false);
  const zone = zones.find((z) => zoneId(z) === selected[0]);
  return (
    <div className="aws-page">
      <Header
        title="Hosted zones"
        count={zones.length}
        actions={
          <>
            <Refresh ctx={ctx} />
            <button type="button" disabled={!zone} onClick={() => ctx.navigate(`${ZONES}/${selected[0]}`)}>
              View details
            </button>
            <button type="button" disabled={!zone} onClick={() => setDel(true)}>
              Delete
            </button>
            <button type="button" className="primary" onClick={() => ctx.navigate(`${ZONES}/create`)}>
              Create hosted zone
            </button>
          </>
        }
      />
      <CallError p={p} k="zones" what="hosted zones" />
      <Table
        label="hosted zones"
        items={zones}
        rowKey={zoneId}
        selection="single"
        selected={selected}
        onSelect={setSelected}
        columns={[
          { header: 'Hosted zone name', cell: (z) => <A to={`${ZONES}/${zoneId(z)}`} ctx={ctx}>{plain(z.Name)}</A>, text: (z) => z.Name },
          { header: 'Type', cell: () => 'Public' },
          { header: 'Created by', cell: () => 'Route 53' },
          { header: 'Record count', cell: (z) => z.ResourceRecordSetCount },
          { header: 'Description', cell: (z) => z.Config.Comment ?? '–' },
          { header: 'Hosted zone ID', cell: (z) => <code>{zoneId(z)}</code> },
        ]}
      />
      {del && zone && <DeleteZone ctx={ctx} zone={zone} onDone={() => setDel(false)} />}
    </div>
  );
}

function DeleteZone({ ctx, zone, onDone }: { ctx: Ctx; zone: Zone; onDone: () => void }) {
  return (
    <Modal
      title="Delete hosted zone?"
      danger
      confirm="Delete"
      confirmText="delete"
      onCancel={onDone}
      onConfirm={() => {
        onDone();
        if (!ctx.call('route53', 'delete-hosted-zone', { id: zoneId(zone) })) return;
        ctx.flash({ kind: 'success', text: `${plain(zone.Name)} was successfully deleted.` });
        ctx.navigate(ZONES);
      }}
    >
      <p>
        Permanently delete <strong>{plain(zone.Name)}</strong>? The domain stops resolving, and a new zone of the same name gets different name servers. Only a zone with nothing but its NS and SOA records can be deleted.
      </p>
    </Modal>
  );
}

function CreateZone({ ctx, now }: { ctx: Ctx; now: number }) {
  const [name, setName] = useState('');
  const [comment, setComment] = useState('');
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[[ZONES, 'Hosted zones']]} here="Create hosted zone" />
      <Header title="Create hosted zone" />
      <Container title="Hosted zone configuration">
        <Field label="Domain name" description="This is the name of the domain that you want to route traffic for.">
          <input value={name} placeholder="example.com" autoCapitalize="off" spellCheck={false} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Description - optional" description="This value lets you distinguish hosted zones that have the same name.">
          <input value={comment} maxLength={256} onChange={(e) => setComment(e.target.value)} />
        </Field>
        <fieldset className="aws-radios">
          <legend>Type</legend>
          <label>
            <input type="radio" checked readOnly />
            <span>
              Public hosted zone <small className="muted">A public hosted zone determines how traffic is routed on the internet.</small>
            </span>
          </label>
          <label>
            <input type="radio" disabled />
            <span>
              Private hosted zone <small className="muted">(opsipelago: not simulated)</small>
            </span>
          </label>
        </fieldset>
      </Container>
      <FormActions
        ctx={ctx}
        back={ZONES}
        label="Create hosted zone"
        disabled={!name.trim()}
        onSubmit={() => {
          const r = ctx.call<{ HostedZone: Zone }>('route53', 'create-hosted-zone', { name: name.trim(), 'caller-reference': `console-${now}-${name.trim()}`, ...(comment ? { 'hosted-zone-config': JSON.stringify({ Comment: comment }) } : {}) });
          if (!r) return;
          ctx.flash({ kind: 'success', text: `${plain(r.HostedZone.Name)} was successfully created. Now you can create records in the hosted zone to specify how you want Route 53 to route traffic for your domain.` });
          ctx.navigate(`${ZONES}/${zoneId(r.HostedZone)}`);
        }}
      />
    </div>
  );
}

function ZoneDetail({ p, ctx, zone, ns }: { p: Page; ctx: Ctx; zone: Zone; ns: string[] }) {
  const records = recordsOf(p);
  const base = `${ZONES}/${zoneId(zone)}`;
  const [selected, setSelected] = useState<string[]>([]);
  const [del, setDel] = useState<'records' | 'zone' | null>(null);
  const [tab, setTab] = useState('records');
  const picked = records.filter((r) => selected.includes(keyOf(r)));
  const remove = () => {
    setDel(null);
    if (!change(ctx, zone, picked.map((r) => ({ Action: 'DELETE', ResourceRecordSet: r })))) return;
    setSelected([]);
    ctx.flash({ kind: 'success', text: picked.length === 1 ? `Record for ${plain(picked[0].Name)} was successfully deleted.` : `${picked.length} records were successfully deleted.` });
  };
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[[ZONES, 'Hosted zones']]} here={plain(zone.Name)} />
      <Header
        title={plain(zone.Name)}
        actions={
          <>
            <Refresh ctx={ctx} />
            <button type="button" onClick={() => setDel('zone')}>
              Delete zone
            </button>
          </>
        }
      />
      <Container title="Hosted zone details">
        <KV
          items={[
            ['Hosted zone ID', <code key="id">{zoneId(zone)}</code>],
            ['Description', zone.Config.Comment],
            ['Type', 'Public hosted zone'],
            ['Record count', zone.ResourceRecordSetCount],
            [
              'Name servers',
              <ul key="ns" className="aws-lines" aria-label="Name servers">
                {ns.map((n) => (
                  <li key={n}>
                    <code>{n}</code>
                  </li>
                ))}
              </ul>,
            ],
          ]}
        />
      </Container>
      <Tabs tabs={[['records', `Records (${records.length})`], ['dnssec', 'DNSSEC signing']]} active={tab} onChange={setTab} />
      {tab === 'dnssec' && <Alert kind="info">opsipelago: DNSSEC signing is not simulated.</Alert>}
      {tab === 'records' && (
        <Container
          title="Records"
          count={records.length}
          actions={
            <>
              <button type="button" disabled={picked.length !== 1 || picked[0].Type === 'SOA'} onClick={() => ctx.navigate(`${base}/edit-record?name=${encodeURIComponent(plain(picked[0].Name))}&type=${picked[0].Type}`)}>
                Edit record
              </button>
              <button type="button" disabled={!picked.length} onClick={() => setDel('records')}>
                Delete records
              </button>
              <button type="button" className="primary" onClick={() => ctx.navigate(`${base}/create-record`)}>
                Create record
              </button>
            </>
          }
        >
          <CallError p={p} k="records" what="records" />
          <Table
            label="records"
            items={records}
            rowKey={keyOf}
            selection="multi"
            selected={selected}
            onSelect={setSelected}
            columns={[
              { header: 'Record name', cell: (r) => plain(r.Name), text: (r) => plain(r.Name) },
              { header: 'Type', cell: (r) => r.Type, text: (r) => r.Type },
              { header: 'Routing policy', cell: () => 'Simple' },
              { header: 'Alias', cell: (r) => (r.AliasTarget ? 'Yes' : 'No') },
              {
                header: 'Value/Route traffic to',
                text: (r) => (r.AliasTarget?.DNSName ?? '') + (r.ResourceRecords ?? []).map((v) => v.Value).join(' '),
                cell: (r) => (
                  <ul className="aws-lines">
                    {(r.AliasTarget ? [r.AliasTarget.DNSName] : (r.ResourceRecords ?? []).map((v) => v.Value)).map((v) => (
                      <li key={v}>
                        <code>{v}</code>
                      </li>
                    ))}
                  </ul>
                ),
              },
              { header: 'TTL (seconds)', cell: (r) => r.TTL ?? '–' },
            ]}
          />
        </Container>
      )}
      {del === 'records' && (
        <Modal title={picked.length === 1 ? 'Delete record?' : 'Delete records?'} danger confirm="Delete" onCancel={() => setDel(null)} onConfirm={remove}>
          <ul>
            {picked.map((r) => (
              <li key={keyOf(r)}>
                <strong>{plain(r.Name)}</strong> {r.Type}
              </li>
            ))}
          </ul>
          <p>Route 53 stops answering for them within about a minute.</p>
        </Modal>
      )}
      {del === 'zone' && <DeleteZone ctx={ctx} zone={zone} onDone={() => setDel(null)} />}
    </div>
  );
}

// ------------------------------------------------------------------ records

export interface RecordChange {
  Action: 'CREATE' | 'UPSERT' | 'DELETE';
  ResourceRecordSet: RecordSet;
}
/** One change batch: all of its records or none. */
export const change = (ctx: Ctx, zone: { Id: string }, changes: RecordChange[]) => ctx.call('route53', 'change-resource-record-sets', { 'hosted-zone-id': zoneId(zone), 'change-batch': JSON.stringify({ Changes: changes }) });

const TYPE_NOTES: Record<string, [note: string, example: string]> = {
  A: ['Routes traffic to an IPv4 address and some AWS resources', '192.0.2.235'],
  AAAA: ['Routes traffic to an IPv6 address and some AWS resources', '2001:db8::1'],
  CNAME: ['Routes traffic to another domain name', 'www.example.com'],
  MX: ['Specifies mail servers', '10 mail.example.com'],
  NS: ['Name servers for a hosted zone', 'ns-1.example.com'],
  TXT: ['Verifies email senders and application-specific values', '"sample text"'],
};

function RecordForm({ p, ctx, zone, record }: { p: Page; ctx: Ctx; zone: Zone; record?: RecordSet }) {
  const domain = plain(zone.Name);
  const base = `${ZONES}/${zoneId(zone)}`;
  const regions = p.aliasRegions as string[];
  const target = record?.AliasTarget;
  const lbsIn = (region: string) => res<{ LoadBalancers: Lb[] }>(p, `loadBalancers:${region}`)?.LoadBalancers ?? [];
  const same = (a: string, b: string) => plain(a).toLowerCase().replace(/^dualstack\./, '') === plain(b).toLowerCase().replace(/^dualstack\./, '');
  const [sub, setSub] = useState(record ? plain(record.Name).slice(0, -domain.length).replace(/\.$/, '') : '');
  const [type, setType] = useState(record?.Type ?? 'A');
  const [alias, setAlias] = useState(!!target);
  const [kind, setKind] = useState<'lb' | 'record'>(target && target.HostedZoneId === zoneId(zone) ? 'record' : 'lb');
  const [region, setRegion] = useState((target && regions.find((r) => lbsIn(r).some((l) => same(l.DNSName, target.DNSName)))) || p.region);
  const [to, setTo] = useState(target ? plain(target.DNSName).replace(/^dualstack\./, '') : '');
  const [health, setHealth] = useState(target?.EvaluateTargetHealth ?? true);
  const [values, setValues] = useState((record?.ResourceRecords ?? []).map((v) => v.Value).join('\n'));
  const [ttl, setTtl] = useState(String(record?.TTL ?? 300));

  const name = sub.trim() ? `${sub.trim()}.${domain}` : domain;
  const canAlias = type !== 'NS';
  const aliasOn = alias && canAlias;
  const lbs = lbsIn(region);
  const peers = recordsOf(p).filter((r) => r.Type === type && plain(r.Name) !== name);
  const lines = values.split('\n').map((v) => v.trim()).filter(Boolean);
  const lb = lbs.find((l) => same(l.DNSName, to));
  const ready = aliasOn ? (kind === 'lb' ? !!lb : peers.some((r) => plain(r.Name) === to)) : lines.length > 0 && /^\d+$/.test(ttl);
  const submit = () => {
    const set: RecordSet = {
      Name: name,
      Type: type,
      ...(aliasOn
        ? { AliasTarget: kind === 'lb' ? { HostedZoneId: lb!.CanonicalHostedZoneId, DNSName: `dualstack.${lb!.DNSName}`, EvaluateTargetHealth: health } : { HostedZoneId: zoneId(zone), DNSName: to, EvaluateTargetHealth: health } }
        : { TTL: Number(ttl), ResourceRecords: lines.map((Value) => ({ Value })) }),
    };
    if (!change(ctx, zone, [{ Action: record ? 'UPSERT' : 'CREATE', ResourceRecordSet: set }])) return;
    ctx.flash({ kind: 'success', text: `Record for ${name} was successfully ${record ? 'updated' : 'created'}. Route 53 propagates your changes to all of its name servers within 60 seconds.` });
    ctx.navigate(base);
  };
  const [note, example] = TYPE_NOTES[type] ?? ['', ''];
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[[ZONES, 'Hosted zones'], [base, domain]]} here={record ? 'Edit record' : 'Create record'} />
      <Header title={record ? 'Edit record' : 'Create record'} />
      <Container title={record ? name : 'Quick create record'}>
        <Field label="Record name" description="Keep blank to create a record for the root domain.">
          <span className="aws-suffix">
            <input value={sub} disabled={!!record} placeholder="subdomain" autoCapitalize="off" spellCheck={false} onChange={(e) => setSub(e.target.value)} />
            <span>.{domain}</span>
          </span>
        </Field>
        <Field label="Record type" description={note}>
          <select
            value={type}
            disabled={!!record}
            onChange={(e) => {
              setType(e.target.value);
              setTo('');
            }}
          >
            {(p.recordTypes as string[])
              .filter((t) => t !== 'SOA')
              .map((t) => (
                <option key={t}>{t}</option>
              ))}
          </select>
        </Field>
        <fieldset className="aws-checks">
          <legend>Alias</legend>
          <label>
            <input type="checkbox" checked={aliasOn} disabled={!canAlias} onChange={(e) => setAlias(e.target.checked)} />
            <span>
              Alias <small className="muted">Route traffic to an AWS resource or to another record in this hosted zone.</small>
            </span>
          </label>
        </fieldset>
        {aliasOn ? (
          <>
            <Field label="Route traffic to">
              <select
                value={kind}
                onChange={(e) => {
                  setKind(e.target.value as 'lb' | 'record');
                  setTo('');
                }}
              >
                <option value="lb">Alias to Application and Classic Load Balancer</option>
                <option value="record">Alias to another record in this hosted zone</option>
              </select>
            </Field>
            {kind === 'lb' ? (
              <>
                <Field label="Load balancer Region">
                  <select
                    value={region}
                    onChange={(e) => {
                      setRegion(e.target.value);
                      setTo('');
                    }}
                  >
                    {regions.map((r) => (
                      <option key={r} value={r}>
                        {p.regions.find((x) => x.id === r)?.name} {r}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Load balancer" description={lbs.length ? undefined : 'No load balancers in this Region.'}>
                  <select value={lb ? plain(lb.DNSName).toLowerCase() : ''} onChange={(e) => setTo(e.target.value)}>
                    <option value="">Choose load balancer</option>
                    {lbs.map((l) => (
                      <option key={l.DNSName} value={plain(l.DNSName).toLowerCase()}>
                        dualstack.{l.DNSName}
                      </option>
                    ))}
                  </select>
                </Field>
                <CallError p={p} k={`loadBalancers:${region}`} what="load balancers" />
              </>
            ) : (
              <Field label="Record" description={peers.length ? undefined : `There is no other ${type} record in this hosted zone.`}>
                <select value={to} onChange={(e) => setTo(e.target.value)}>
                  <option value="">Choose record</option>
                  {peers.map((r) => (
                    <option key={r.Name} value={plain(r.Name)}>
                      {plain(r.Name)}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            <fieldset className="aws-checks">
              <legend>Evaluate target health</legend>
              <label>
                <input type="checkbox" checked={health} onChange={(e) => setHealth(e.target.checked)} />
                <span>Yes</span>
              </label>
            </fieldset>
          </>
        ) : (
          <>
            <Field label="Value" description="Enter multiple values on separate lines.">
              <textarea rows={4} className="mono" value={values} placeholder={example} autoCapitalize="off" spellCheck={false} onChange={(e) => setValues(e.target.value)} />
            </Field>
            <Field label="TTL (seconds)" description="Recommended values: 60 to 172800 (two days)">
              <input value={ttl} inputMode="numeric" onChange={(e) => setTtl(e.target.value)} />
            </Field>
          </>
        )}
        <KV items={[['Routing policy', 'Simple routing']]} />
      </Container>
      <FormActions ctx={ctx} back={base} label={record ? 'Save' : 'Create records'} disabled={!ready} onSubmit={submit} />
    </div>
  );
}

// ------------------------------------------------------------------ registered domains

function Domains({ p, ctx }: { p: Page; ctx: Ctx }) {
  const list = domainsOf(p);
  return (
    <div className="aws-page">
      <Header title="Registered domains" count={list.length} actions={<Refresh ctx={ctx} />} description="Domains registered through this account. Registering a new one is not simulated." />
      <CallError p={p} k="domains" what="registered domains" />
      <Table
        label="registered domains"
        items={list}
        rowKey={(d) => d.DomainName}
        columns={[
          { header: 'Domain name', cell: (d) => <A to={`${DOMAINS}/${d.DomainName}`} ctx={ctx}>{d.DomainName}</A>, text: (d) => d.DomainName },
          { header: 'Expiration date', cell: (d) => date(d.Expiry) },
          { header: 'Auto-renew', cell: (d) => (d.AutoRenew ? 'On' : 'Off') },
          { header: 'Transfer lock', cell: (d) => (d.TransferLock ? 'On' : 'Off') },
        ]}
      />
    </div>
  );
}

function Domain({ p, ctx, name }: { p: Page; ctx: Ctx; name: string }) {
  const d = res<{ DomainName: string; Nameservers: { Name: string }[]; AutoRenew: boolean; CreationDate: string; ExpirationDate: string; RegistrarName: string; StatusList: string[] }>(p, 'domain');
  const [edit, setEdit] = useState<string | null>(null);
  const save = () => {
    const ns = edit!.split(/[\s,]+/).filter(Boolean);
    setEdit(null);
    if (ctx.call('route53domains', 'update-domain-nameservers', { 'domain-name': name, nameservers: ns.map((n) => `Name=${n}`) }, { region: 'us-east-1' })) ctx.flash({ kind: 'success', text: `The name servers of ${name} were successfully updated.` });
  };
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[[DOMAINS, 'Registered domains']]} here={name} />
      <CallError p={p} k="domain" what="the domain" />
      {d && (
        <>
          <Header title={d.DomainName} actions={<Refresh ctx={ctx} />} />
          <Container title="Details">
            <KV items={[['Registration date', date(d.CreationDate)], ['Expiration date', date(d.ExpirationDate)], ['Auto-renew', d.AutoRenew ? 'On' : 'Off'], ['Registrar', d.RegistrarName], ['Domain name status code', d.StatusList.join(', ')]]} />
          </Container>
          <Container
            title="Name servers"
            actions={
              <button type="button" onClick={() => setEdit(d.Nameservers.map((n) => n.Name).join('\n'))}>
                Edit name servers
              </button>
            }
          >
            <p className="muted">The internet asks these name servers for the domain. To use a hosted zone, enter the four name servers of that zone.</p>
            <ul className="aws-lines" aria-label="Name servers">
              {d.Nameservers.map((n) => (
                <li key={n.Name}>
                  <code>{n.Name}</code>
                </li>
              ))}
            </ul>
          </Container>
        </>
      )}
      {edit !== null && (
        <Modal title="Edit name servers" confirm="Save changes" busy={!edit.trim()} onCancel={() => setEdit(null)} onConfirm={save}>
          <Alert kind="warning">If you enter wrong name servers, your website or application becomes unavailable on the internet.</Alert>
          <Field label="Name servers" description="One on each line, 2 to 6.">
            <textarea rows={6} className="mono" value={edit} autoCapitalize="off" spellCheck={false} onChange={(e) => setEdit(e.target.value)} />
          </Field>
        </Modal>
      )}
    </div>
  );
}
