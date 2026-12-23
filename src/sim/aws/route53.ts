/**
 * Route 53: hosted zones and their records, and the registrar's side of a domain (Route 53 Domains: which
 * nameservers the internet asks). A zone answers public DNS only while its domain, or the parent zone's NS
 * record, points at that zone's own four nameservers; otherwise resolvers get no answer (SERVFAIL).
 */
import { registerDnsServer, registerDnsSource } from '../netsim/resolve';
import type { DnsRecord, RecordType } from '../netsim/types';
import { worldOf } from '../machines';
import type { SimState } from '../state';
import { authorize, AwsError, type Caller } from './api';
import { closeCharge } from './costs';
import { ALB_ZONES, lbIps, lbState } from './elb';
import { hexId, uuidOf } from './ids';
import { HOURS_PER_MONTH, SERVICE, ZONE_MONTH } from './prices';
import type { AwsState, Tags } from './types';

export const RECORD_TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'NS', 'SOA', 'TXT'] as const;

export interface AliasTarget {
  zoneId: string;
  /** Without the trailing dot. */
  dnsName: string;
  evaluate: boolean;
}

export interface RecordSet {
  /** Fully qualified, lower case, without the trailing dot. */
  name: string;
  type: RecordType;
  ttl?: number;
  values?: string[];
  alias?: AliasTarget;
}

export interface HostedZone {
  id: string;
  name: string;
  comment?: string;
  callerReference: string;
  created: number;
  ns: string[];
  records: RecordSet[];
  tags: Tags;
}

/** A domain registered through this account. */
export interface RegisteredDomain {
  name: string;
  nameservers: string[];
  created: number;
  expires: number;
}

export interface Change {
  id: string;
  submitted: number;
  comment?: string;
}

export interface Route53State {
  domains: RegisteredDomain[];
  zones: HostedZone[];
  changes: Change[];
}

/** A change is PENDING until every Route 53 nameserver has it. */
const SYNC_MS = 60_000;

export const r53Of = (aws: AwsState): Route53State => (aws.route53 ??= { domains: [], zones: [], changes: [] });
export const bare = (n: string) => n.trim().replace(/\.$/, '').toLowerCase();
export const within = (name: string, zone: string) => name === zone || name.endsWith(`.${zone}`);
export const changeStatus = (ch: Change, now: number) => (now - ch.submitted >= SYNC_MS ? 'INSYNC' : 'PENDING');
const dns = (n: string) => `${n.replace(/^\*/, '\\052')}.`;

// ------------------------------------------------------------------ hosted zones

function nameservers(aws: AwsState): string[] {
  const h = hexId(aws, 'nameservers', 24);
  const n = (i: number) => parseInt(h.slice(i * 6, i * 6 + 3), 16) % 512;
  const p = (i: number) => String(parseInt(h.slice(i * 6 + 3, i * 6 + 6), 16) % 64).padStart(2, '0');
  return ['com', 'net', 'org', 'co.uk'].map((tld, i) => `ns-${n(i) + 512 * i}.awsdns-${p(i)}.${tld}`);
}

function submit(c: Caller, comment?: string): Change {
  const ch = { id: `C0${hexId(c.aws, 'change', 19).toUpperCase()}`, submitted: c.state.clock, comment };
  r53Of(c.aws).changes.push(ch);
  return ch;
}

export function createHostedZone(c: Caller, name: string, callerReference: string, o: { comment?: string; tags?: Tags } = {}): { zone: HostedZone; change: Change } {
  const op = 'CreateHostedZone';
  authorize(c, 'route53:CreateHostedZone', op);
  const n = bare(name);
  if (!/^(?=.{1,253}$)([a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?\.)+[a-z0-9-]{2,63}$/.test(n)) throw new AwsError('InvalidDomainName', `${name} is not a valid domain name.`, op);
  const r = r53Of(c.aws);
  if (r.zones.some((z) => z.callerReference === callerReference)) throw new AwsError('HostedZoneAlreadyExists', `A hosted zone has already been created with the specified caller reference.`, op);
  const ns = nameservers(c.aws);
  const zone: HostedZone = {
    id: `Z0${hexId(c.aws, 'zone', 19).toUpperCase()}`,
    name: n,
    comment: o.comment || undefined,
    callerReference,
    created: c.state.clock,
    ns,
    records: [
      { name: n, type: 'NS', ttl: 172800, values: ns.map((x) => `${x}.`) },
      { name: n, type: 'SOA', ttl: 900, values: [`${ns[0]}. awsdns-hostmaster.amazon.com. 1 7200 900 1209600 86400`] },
    ],
    tags: o.tags ?? {},
  };
  r.zones.push(zone);
  return { zone, change: submit(c) };
}

/** A hosted zone by id (`/hostedzone/` prefix allowed). */
export function zoneById(c: Caller, id: string, op: string): HostedZone {
  const bareId = id.replace(/^\/?hostedzone\//, '');
  const z = r53Of(c.aws).zones.find((x) => x.id === bareId);
  if (!z) throw new AwsError('NoSuchHostedZone', `No hosted zone found with ID: ${bareId}`, op);
  return z;
}

export const zoneArn = (z: HostedZone) => `arn:aws:route53:::hostedzone/${z.id}`;

export function deleteHostedZone(c: Caller, id: string): Change {
  const op = 'DeleteHostedZone';
  const z = zoneById(c, id, op);
  authorize(c, 'route53:DeleteHostedZone', op, zoneArn(z));
  if (z.records.some((r) => !(r.name === z.name && (r.type === 'NS' || r.type === 'SOA')))) throw new AwsError('HostedZoneNotEmpty', 'The specified hosted zone contains non-required resource record sets and so cannot be deleted.', op);
  closeCharge(c.aws, { service: SERVICE.route53, usageType: 'HostedZone', resource: z.id, tags: z.tags, rate: ZONE_MONTH / HOURS_PER_MONTH, from: z.created }, c.state.clock);
  const r = r53Of(c.aws);
  r.zones = r.zones.filter((x) => x !== z);
  return submit(c);
}

// ------------------------------------------------------------------ records

export interface RecordChange {
  action: 'CREATE' | 'DELETE' | 'UPSERT';
  set: RecordSet;
}

const label = (s: RecordSet) => `[name='${dns(s.name)}', type='${s.type}']`;
const same = (a: RecordSet, b: RecordSet) => a.ttl === b.ttl && JSON.stringify([...(a.values ?? [])].sort()) === JSON.stringify([...(b.values ?? [])].sort()) && a.alias?.dnsName === b.alias?.dnsName && a.alias?.zoneId === b.alias?.zoneId;
const plainLb = (n: string) => n.replace(/^dualstack\./, '');

/** What is wrong with a record's values, in Route 53's words. */
function badValue(s: RecordSet): string | null {
  const bad = (code: string, why: string, v: string) => `Invalid Resource Record: 'FATAL problem: ${code} (${why}) encountered with '${v}''`;
  for (const v of s.values ?? []) {
    if (s.type === 'A' && !(/^\d{1,3}(\.\d{1,3}){3}$/.test(v) && v.split('.').every((o) => Number(o) < 256))) return bad('ARRDATAIllegalIPv4Address', 'Value is not a valid IPv4 address', v);
    if (s.type === 'AAAA' && !/^[0-9a-f:]*:[0-9a-f:]+$/i.test(v)) return bad('AAAARRDATAIllegalIPv6Address', 'Value is not a valid IPv6 address', v);
    if (s.type === 'TXT' && !/^("([^"\\]|\\.)*"\s*)+$/.test(v)) return bad('InvalidCharacterString', 'Value should be enclosed in quotation marks', v);
    if (s.type === 'MX' && !/^\d+\s+\S+$/.test(v)) return bad('MXRRDATANotTwoFields', 'MX record doesn\'t have 2 fields', v);
    if ((s.type === 'CNAME' || s.type === 'NS') && !/^[\w.*-]+$/.test(v)) return bad('DomainLabelIllegalCharacters', 'Domain label contains illegal characters', v);
  }
  return null;
}

/** Why the change can't be made to `records`, or null (then it is applied to them). */
function applyChange(aws: AwsState, z: HostedZone, records: RecordSet[], ch: RecordChange): string | null {
  const s = ch.set;
  const at = records.findIndex((r) => r.name === s.name && r.type === s.type);
  const apex = s.name === z.name;
  if (!within(s.name, z.name)) return `RRSet with DNS name ${dns(s.name)} is not permitted in zone ${dns(z.name)}`;
  if (ch.action === 'DELETE') {
    if (at < 0) return `Tried to delete resource record set ${label(s)} but it was not found`;
    if (apex && (s.type === 'NS' || s.type === 'SOA')) return `A HostedZone must contain ${s.type === 'SOA' ? 'exactly one SOA record' : 'at least one NS record for the zone itself'}.`;
    if (!same(records[at], s)) return `Tried to delete resource record set ${label(s)} but the values provided do not match the current values`;
    records.splice(at, 1);
    return null;
  }
  if (ch.action === 'CREATE' && at >= 0) return `Tried to create resource record set ${label(s)} but it already exists`;
  if (s.type === 'CNAME' && apex) return `RRSet of type CNAME with DNS name ${dns(s.name)} is not permitted at apex in zone ${dns(z.name)}`;
  if (records.some((r) => r.name === s.name && r.type !== s.type && (r.type === 'CNAME' || s.type === 'CNAME'))) return `RRSet of type ${s.type} with DNS name ${dns(s.name)} is not permitted as it conflicts with other records with the same DNS name in zone ${dns(z.name)}`;
  if (s.type === 'CNAME' && (s.values?.length ?? 0) > 1) return `Invalid Resource Record: 'FATAL problem: MoreThanOneCnameRecord encountered at ${dns(s.name)}'`;
  const value = badValue(s);
  if (value) return value;
  if (s.alias) {
    const target = s.alias.dnsName;
    const fail = (why: string) => `Tried to create an alias that targets ${target}., type ${s.type} in zone ${s.alias!.zoneId}, but ${why}`;
    if (s.alias.zoneId === z.id) {
      if (!within(target, z.name)) return fail('the alias target name does not lie within the target zone');
      if (!records.some((r) => r.name === target && r.type === s.type)) return fail('that target was not found');
    } else {
      const region = Object.keys(ALB_ZONES).find((k) => ALB_ZONES[k] === s.alias!.zoneId);
      if (!region) return `opsipelago: aliases to ${target} (zone ${s.alias.zoneId}) are not simulated; alias targets are Application Load Balancers and records of the same hosted zone`;
      if (!plainLb(target).endsWith(`.${region}.elb.amazonaws.com`)) return fail('the alias target name does not lie within the target zone');
      if (!aws.elb?.lbs.some((l) => l.dnsName.toLowerCase() === plainLb(target))) return fail('that target was not found');
    }
  }
  if (at >= 0) records[at] = s;
  else records.push(s);
  return null;
}

/** Apply a change batch: all of it or, when anything is wrong, nothing. */
export function changeRecords(c: Caller, zoneId: string, changes: RecordChange[], comment?: string): Change {
  const op = 'ChangeResourceRecordSets';
  const z = zoneById(c, zoneId, op);
  authorize(c, 'route53:ChangeResourceRecordSets', op, zoneArn(z));
  const next = structuredClone(z.records);
  const errors: string[] = [];
  for (const ch of changes) {
    if (!(RECORD_TYPES as readonly string[]).includes(ch.set.type)) throw new AwsError('InvalidInput', `opsipelago: record type '${ch.set.type}' is not simulated (${RECORD_TYPES.join(', ')})`, op);
    if (!ch.set.alias && (!ch.set.values?.length || ch.set.ttl === undefined)) throw new AwsError('InvalidInput', 'Invalid request: Expected exactly one of [AliasTarget, all of [TTL, and ResourceRecords], or TrafficPolicyInstanceId], but found none in Change with [Action=' + `${ch.action}, Name=${dns(ch.set.name)}, Type=${ch.set.type}, SetIdentifier=null]`, op);
    if (ch.set.alias && (ch.set.values?.length || ch.set.ttl !== undefined)) throw new AwsError('InvalidInput', 'Invalid request: Expected exactly one of [AliasTarget, all of [TTL, and ResourceRecords], or TrafficPolicyInstanceId], but found more than one in Change with [Action=' + `${ch.action}, Name=${dns(ch.set.name)}, Type=${ch.set.type}, SetIdentifier=null]`, op);
    const e = applyChange(c.aws, z, next, ch);
    if (e) errors.push(e);
  }
  if (errors.length) throw new AwsError('InvalidChangeBatch', `[${errors.join(', ')}]`, op);
  z.records = next;
  return submit(c, comment);
}

// ------------------------------------------------------------------ the registrar

export function domainOf(c: Caller, name: string, op: string): RegisteredDomain {
  const d = r53Of(c.aws).domains.find((x) => x.name === bare(name));
  if (!d) throw new AwsError('InvalidInput', `Domain ${bare(name)} not found in ${c.aws.account} account.`, op);
  return d;
}

export function setNameservers(c: Caller, name: string, ns: string[]): string {
  const op = 'UpdateDomainNameservers';
  authorize(c, 'route53domains:UpdateDomainNameservers', op);
  const d = domainOf(c, name, op);
  if (ns.length < 2) throw new AwsError('InvalidInput', 'The number of nameservers must be between 2 and 6.', op);
  d.nameservers = ns.map(bare);
  return uuidOf(c.aws, 'domain-op');
}

// ------------------------------------------------------------------ what the internet sees

/** The zone that answers for `name` on the internet: undefined when nobody registered it here, 'broken' when the delegation leads nowhere. */
export function publicZone(aws: AwsState, name: string): HostedZone | 'broken' | undefined {
  const r = aws.route53;
  const domain = r?.domains.filter((d) => within(name, d.name)).sort((a, b) => b.name.length - a.name.length)[0];
  if (!r || !domain) return undefined;
  let cut = domain.name;
  let ns = domain.nameservers;
  let depth = 0;
  for (;;) {
    const zone = ns.map((n) => r.zones.find((z) => z.name === cut && z.ns.includes(n))).find(Boolean);
    // Another provider's nameservers: nothing here knows what they answer. AWS's own refuse an unknown zone.
    if (!zone) return ns.some((n) => n.includes('.awsdns-')) ? 'broken' : undefined;
    const deeper = zone.records.filter((x) => x.type === 'NS' && x.name !== zone.name && within(name, x.name)).sort((a, b) => b.name.length - a.name.length)[0];
    if (!deeper || ++depth > 5) return zone;
    cut = deeper.name;
    ns = (deeper.values ?? []).map(bare);
  }
}

/** The records of a zone as DNS answers them (aliases become the target's addresses). */
function answersOf(state: SimState, z: HostedZone): DnsRecord[] {
  const aws = state.aws!;
  const values = (s: RecordSet, depth = 0): string[] => {
    if (!s.alias) return s.values ?? [];
    if (s.alias.zoneId === z.id) {
      const t = z.records.find((r) => r.name === s.alias!.dnsName && r.type === s.type);
      return t && depth < 5 ? values(t, depth + 1) : [];
    }
    const lb = aws.elb?.lbs.find((l) => l.dnsName.toLowerCase() === plainLb(s.alias!.dnsName));
    return lb && s.type === 'A' && lbState(lb, state.clock) === 'active' ? lbIps(aws, lb) : [];
  };
  const clean = (t: RecordType, v: string) => (t === 'CNAME' || t === 'NS' ? bare(v) : v);
  return z.records.flatMap((s) => values(s).map((v) => ({ name: s.name, type: s.type, value: clean(s.type, v), ttl: s.alias ? 60 : s.ttl! })));
}

const worldWithAws = (state: SimState): SimState | undefined => (state.aws ? state : worldOf(state)?.aws ? worldOf(state) : undefined);

registerDnsSource({
  records(state) {
    const world = worldWithAws(state);
    if (!world?.aws) return [];
    const aws = world.aws;
    const out: DnsRecord[] = [];
    for (const lb of aws.elb?.lbs ?? []) if (lbState(lb, world.clock) === 'active') for (const ip of lbIps(aws, lb)) out.push({ name: lb.dnsName.toLowerCase(), type: 'A', value: ip, ttl: 60 });
    for (const z of aws.route53?.zones ?? []) for (const r of answersOf(world, z)) if (publicZone(aws, r.name) === z) out.push(r);
    return out;
  },
  broken(state, name) {
    const world = worldWithAws(state);
    return !!world?.aws && publicZone(world.aws, name) === 'broken';
  },
});

// `dig @ns-1.awsdns-01.com`: a Route 53 nameserver answers for the zones it hosts, delegated or not.
registerDnsServer((state, server) => {
  const world = worldWithAws(state);
  const zones = world?.aws?.route53?.zones.filter((z) => z.ns.includes(bare(server))) ?? [];
  if (!world || !zones.length) return /^ns-\d+\.awsdns-\d+\./.test(server) && world ? { kind: 'ok', records: [], authoritative: () => false } : undefined;
  return { kind: 'ok', records: zones.flatMap((z) => answersOf(world, z)), authoritative: (name) => zones.some((z) => within(name, z.name)) };
});

// ------------------------------------------------------------------ API shapes

export const changeShape = (ch: Change, now: number) => ({ Id: `/change/${ch.id}`, Status: changeStatus(ch, now), SubmittedAt: new Date(ch.submitted).toISOString().replace('Z', '000+00:00'), ...(ch.comment ? { Comment: ch.comment } : {}) });

export const zoneShape = (z: HostedZone) => ({ Id: `/hostedzone/${z.id}`, Name: `${z.name}.`, CallerReference: z.callerReference, Config: { ...(z.comment ? { Comment: z.comment } : {}), PrivateZone: false }, ResourceRecordSetCount: z.records.length });

/** Route 53 lists records by name with the labels reversed (com.example.www), then by type. */
export function sortedRecords(z: HostedZone): RecordSet[] {
  const key = (r: RecordSet) => r.name.split('.').reverse().join('.') + ' ' + r.type;
  return [...z.records].sort((a, b) => (key(a) < key(b) ? -1 : 1));
}

export const recordShape = (r: RecordSet) => ({
  Name: dns(r.name),
  Type: r.type,
  ...(r.alias ? { AliasTarget: { HostedZoneId: r.alias.zoneId, DNSName: `${r.alias.dnsName}.`, EvaluateTargetHealth: r.alias.evaluate } } : { TTL: r.ttl, ResourceRecords: (r.values ?? []).map((Value) => ({ Value })) }),
});
