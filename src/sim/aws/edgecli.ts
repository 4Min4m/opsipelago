/**
 * The aws CLI for names, certificates and keys: `aws route53`, `aws route53domains`, `aws acm`, `aws kms`,
 * and the VPC endpoint operations of `aws ec2`. Plugged into `cli.ts` like `appcli.ts`.
 */
import * as acm from './acm';
import { authorize, AwsError } from './api';
import { type AppCtx, int, items, parseShorthand } from './appcli';
import * as ep from './endpoints';
import * as kms from './kms';
import * as r53 from './route53';
import type { Tags } from './types';
import type { RecordType } from '../netsim/types';

export const EDGE_SERVICES = new Set(['route53', 'route53domains', 'acm', 'kms']);
export const ENDPOINT_OPS = new Set(['create-vpc-endpoint', 'describe-vpc-endpoints', 'modify-vpc-endpoint', 'delete-vpc-endpoints']);

const at = (ms: number) => new Date(ms).toISOString().replace('Z', '000+00:00');

function tags(x: AppCtx, key = 'Key', value = 'Value'): Tags {
  const out: Tags = {};
  for (const t of items(x, 'tags')) out[String(t[key])] = String(t[value] ?? '');
  return out;
}

export function edgeCli(svc: string, x: AppCtx): unknown {
  return svc === 'route53' ? route53(x) : svc === 'route53domains' ? domains(x) : svc === 'acm' ? acmCli(x) : kmsCli(x);
}

// ------------------------------------------------------------------ route53

interface BatchChange {
  Action?: string;
  ResourceRecordSet?: { Name?: string; Type?: string; TTL?: number | string; ResourceRecords?: { Value?: string }[]; AliasTarget?: { HostedZoneId?: string; DNSName?: string; EvaluateTargetHealth?: unknown }; Weight?: unknown; Region?: unknown; Failover?: unknown; SetIdentifier?: unknown; HealthCheckId?: unknown };
}

function changeOf(x: AppCtx, ch: BatchChange, n: number): r53.RecordChange {
  const missing = (p: string, k: string) => x.usage(`\naws: [ERROR]: Parameter validation failed:\nMissing required parameter in ${p}: "${k}"\n`);
  const path = `ChangeBatch.Changes[${n}]`;
  if (!ch.Action) throw missing(path, 'Action');
  const s = ch.ResourceRecordSet;
  if (!s) throw missing(path, 'ResourceRecordSet');
  if (!s.Name) throw missing(`${path}.ResourceRecordSet`, 'Name');
  if (!s.Type) throw missing(`${path}.ResourceRecordSet`, 'Type');
  if (!['CREATE', 'DELETE', 'UPSERT'].includes(ch.Action)) throw new AwsError('InvalidInput', `Invalid XML ; javax.xml.stream.XMLStreamException: org.xml.sax.SAXParseException; cvc-enumeration-valid: Value '${ch.Action}' is not facet-valid with respect to enumeration '[CREATE, DELETE, UPSERT]'. It must be a value from the enumeration.`, 'ChangeResourceRecordSets');
  const extra = (['Weight', 'Region', 'Failover', 'SetIdentifier', 'HealthCheckId'] as const).find((k) => s[k] !== undefined);
  if (extra) throw new AwsError('InvalidInput', `opsipelago: routing policies and health checks (${extra}) are not simulated; use simple records`, 'ChangeResourceRecordSets');
  const a = s.AliasTarget;
  if (a) for (const k of ['HostedZoneId', 'DNSName', 'EvaluateTargetHealth'] as const) if (a[k] === undefined) throw missing(`${path}.ResourceRecordSet.AliasTarget`, k);
  return {
    action: ch.Action as r53.RecordChange['action'],
    set: {
      name: r53.bare(s.Name).replace(/^\\052/, '*'),
      type: s.Type as RecordType,
      ...(s.TTL !== undefined ? { ttl: Number(s.TTL) } : {}),
      ...(s.ResourceRecords ? { values: s.ResourceRecords.map((v) => String(v.Value ?? '')) } : {}),
      ...(a ? { alias: { zoneId: a.HostedZoneId!, dnsName: r53.bare(a.DNSName!), evaluate: String(a.EvaluateTargetHealth) === 'true' } } : {}),
    },
  };
}

function route53(x: AppCtx): unknown {
  const { c } = x;
  const now = c.state.clock;
  const r = r53.r53Of(c.aws);
  switch (x.op) {
    case 'create-hosted-zone': {
      if (x.one('vpc') !== undefined) throw new AwsError('InvalidInput', 'opsipelago: private hosted zones (--vpc) are not simulated', 'CreateHostedZone');
      const conf = x.one('hosted-zone-config');
      const comment = conf ? (parseShorthand(conf) as { Comment?: string }).Comment : undefined;
      const { zone, change } = r53.createHostedZone(c, x.need('name'), x.need('caller-reference'), { comment });
      return { Location: `https://route53.amazonaws.com/2013-04-01/hostedzone/${zone.id}`, HostedZone: r53.zoneShape(zone), ChangeInfo: r53.changeShape(change, now), DelegationSet: { NameServers: [...zone.ns] } };
    }
    case 'get-hosted-zone': {
      const z = r53.zoneById(c, x.need('id'), 'GetHostedZone');
      authorize(c, 'route53:GetHostedZone', 'GetHostedZone', r53.zoneArn(z));
      return { HostedZone: r53.zoneShape(z), DelegationSet: { NameServers: [...z.ns] } };
    }
    case 'list-hosted-zones':
      authorize(c, 'route53:ListHostedZones', 'ListHostedZones');
      return { HostedZones: r.zones.map(r53.zoneShape) };
    case 'list-hosted-zones-by-name': {
      authorize(c, 'route53:ListHostedZonesByName', 'ListHostedZonesByName');
      // Starts at the name given and goes on alphabetically, as the API does.
      const from = x.one('dns-name');
      const key = (n: string) => n.split('.').reverse().join('.');
      const zones = [...r.zones].sort((a, b) => (key(a.name) < key(b.name) ? -1 : 1)).filter((z) => !from || key(z.name) >= key(r53.bare(from)));
      return { HostedZones: zones.slice(0, int(x, 'max-items', 'MaxItems') ?? 100).map(r53.zoneShape), ...(from ? { DNSName: from } : {}), IsTruncated: false, MaxItems: String(int(x, 'max-items', 'MaxItems') ?? 100) };
    }
    case 'delete-hosted-zone':
      return { ChangeInfo: r53.changeShape(r53.deleteHostedZone(c, x.need('id')), now) };
    case 'change-resource-record-sets': {
      const zone = x.need('hosted-zone-id');
      const batch = parseShorthand(x.need('change-batch')) as { Changes?: BatchChange[]; Comment?: string };
      if (!Array.isArray(batch.Changes) || !batch.Changes.length) throw x.usage('\naws: [ERROR]: Parameter validation failed:\nMissing required parameter in ChangeBatch: "Changes"\n');
      return { ChangeInfo: r53.changeShape(r53.changeRecords(c, zone, batch.Changes.map((ch, i) => changeOf(x, ch, i)), batch.Comment), now) };
    }
    case 'list-resource-record-sets': {
      const z = r53.zoneById(c, x.need('hosted-zone-id'), 'ListResourceRecordSets');
      authorize(c, 'route53:ListResourceRecordSets', 'ListResourceRecordSets', r53.zoneArn(z));
      return { ResourceRecordSets: r53.sortedRecords(z).map(r53.recordShape) };
    }
    case 'get-change': {
      const id = x.need('id').replace(/^\/?change\//, '');
      authorize(c, 'route53:GetChange', 'GetChange', `arn:aws:route53:::change/${id}`);
      const ch = r.changes.find((v) => v.id === id);
      if (!ch) throw new AwsError('NoSuchChange', `A change with the specified change ID does not exist: ${id}`, 'GetChange');
      return { ChangeInfo: r53.changeShape(ch, now) };
    }
  }
  return null;
}

function domains(x: AppCtx): unknown {
  const { c } = x;
  if (c.region !== 'us-east-1') throw Object.assign(x.usage(`\nCould not connect to the endpoint URL: "https://route53domains.${c.region}.amazonaws.com/"\n`), { code: 255 });
  const r = r53.r53Of(c.aws);
  switch (x.op) {
    case 'list-domains':
      authorize(c, 'route53domains:ListDomains', 'ListDomains');
      return { Domains: r.domains.map((d) => ({ DomainName: d.name, AutoRenew: true, TransferLock: true, Expiry: at(d.expires) })) };
    case 'get-domain-detail': {
      authorize(c, 'route53domains:GetDomainDetail', 'GetDomainDetail');
      const d = r53.domainOf(c, x.need('domain-name'), 'GetDomainDetail');
      return { DomainName: d.name, Nameservers: d.nameservers.map((Name) => ({ Name, GlueIps: [] })), AutoRenew: true, AdminPrivacy: true, RegistrantPrivacy: true, TechPrivacy: true, RegistrarName: 'Amazon Registrar, Inc.', WhoIsServer: 'whois.registrar.amazon.com', RegistrarUrl: 'http://registrar.amazon.com', CreationDate: at(d.created), ExpirationDate: at(d.expires), StatusList: ['clientTransferProhibited'] };
    }
    case 'update-domain-nameservers': {
      const ns = items(x, 'nameservers').map((n) => String(n.Name ?? ''));
      if (!ns.length) throw x.usage('\naws: [ERROR]: the following arguments are required: --nameservers\n');
      return { OperationId: r53.setNameservers(c, x.need('domain-name'), ns) };
    }
  }
  return null;
}

// ------------------------------------------------------------------ acm

function acmCli(x: AppCtx): unknown {
  const { c } = x;
  switch (x.op) {
    case 'request-certificate':
      return { CertificateArn: acm.requestCertificate(c, x.need('domain-name'), x.many('subject-alternative-names'), { method: x.one('validation-method') ?? 'EMAIL', tags: tags(x) }).arn };
    case 'describe-certificate': {
      const arn = x.need('certificate-arn');
      authorize(c, 'acm:DescribeCertificate', 'DescribeCertificate', arn);
      return { Certificate: acm.certShape(c.state, c.aws, acm.certOf(c, arn, 'DescribeCertificate')) };
    }
    case 'list-certificates': {
      authorize(c, 'acm:ListCertificates', 'ListCertificates');
      acm.settleAcm(c.state, c.aws);
      const want = x.many('certificate-statuses').flatMap((s) => s.split(','));
      const list = acm.acmOf(c.aws).certs.filter((v) => v.region === c.region && (!want.length || want.includes(acm.certStatus(v, c.state.clock))));
      return { CertificateSummaryList: list.map((v) => acm.certSummary(c.state, c.aws, v)) };
    }
    case 'delete-certificate':
      acm.deleteCertificate(c, x.need('certificate-arn'));
      return undefined;
  }
  return null;
}

// ------------------------------------------------------------------ kms

function kmsCli(x: AppCtx): unknown {
  const { c } = x;
  kms.tidyKms(c.aws, c.state.clock);
  const key = (op: string) => kms.keyOf(c, x.need('key-id'), op);
  switch (x.op) {
    case 'create-key': {
      const spec = x.one('key-spec') ?? 'SYMMETRIC_DEFAULT';
      if (spec !== 'SYMMETRIC_DEFAULT') throw new AwsError('ValidationException', `opsipelago: ${spec} keys are not simulated (SYMMETRIC_DEFAULT only)`, 'CreateKey');
      return { KeyMetadata: kms.keyShape(c, kms.createKey(c, { description: x.one('description'), policy: x.one('policy'), tags: tags(x, 'TagKey', 'TagValue') })) };
    }
    case 'describe-key': {
      const k = key('DescribeKey');
      kms.authorizeKey(c, k, 'kms:DescribeKey', 'DescribeKey');
      return { KeyMetadata: kms.keyShape(c, k) };
    }
    case 'list-keys':
      authorize(c, 'kms:ListKeys', 'ListKeys');
      return { Keys: kms.kmsOf(c.aws).keys.filter((k) => k.region === c.region).map((k) => ({ KeyId: k.id, KeyArn: k.arn })) };
    case 'create-alias':
      kms.createAlias(c, x.need('alias-name'), x.need('target-key-id'));
      return undefined;
    case 'update-alias':
      kms.updateAlias(c, x.need('alias-name'), x.need('target-key-id'));
      return undefined;
    case 'delete-alias':
      kms.deleteAlias(c, x.need('alias-name'));
      return undefined;
    case 'list-aliases': {
      authorize(c, 'kms:ListAliases', 'ListAliases');
      const id = x.one('key-id') ? key('ListAliases').id : undefined;
      return { Aliases: kms.kmsOf(c.aws).aliases.filter((a) => a.region === c.region && (!id || a.keyId === id)).map((a) => kms.aliasShape(c, a)) };
    }
    case 'get-key-policy': {
      const k = key('GetKeyPolicy');
      kms.authorizeKey(c, k, 'kms:GetKeyPolicy', 'GetKeyPolicy');
      return { Policy: JSON.stringify(JSON.parse(k.policy), null, 2), PolicyName: 'default' };
    }
    case 'put-key-policy':
      kms.putKeyPolicy(c, x.need('key-id'), x.need('policy'));
      return undefined;
    case 'enable-key':
    case 'disable-key':
      kms.setKeyEnabled(c, x.need('key-id'), x.op === 'enable-key');
      return undefined;
    case 'enable-key-rotation':
    case 'disable-key-rotation':
      kms.setRotation(c, x.need('key-id'), x.op === 'enable-key-rotation');
      return undefined;
    case 'get-key-rotation-status': {
      const k = key('GetKeyRotationStatus');
      kms.authorizeKey(c, k, 'kms:GetKeyRotationStatus', 'GetKeyRotationStatus');
      return { KeyId: k.arn, KeyRotationEnabled: k.rotation, ...(k.rotation ? { RotationPeriodInDays: 365 } : {}) };
    }
    case 'schedule-key-deletion': {
      const k = kms.scheduleDeletion(c, x.need('key-id'), int(x, 'pending-window-in-days', 'PendingWindowInDays'));
      return { KeyId: k.arn, DeletionDate: at(k.deletion!), KeyState: 'PendingDeletion', PendingWindowInDays: Math.round((k.deletion! - c.state.clock) / 86_400_000) };
    }
    case 'cancel-key-deletion':
      return { KeyId: kms.cancelDeletion(c, x.need('key-id')).arn };
    case 'list-resource-tags':
      kms.authorizeKey(c, key('ListResourceTags'), 'kms:ListResourceTags', 'ListResourceTags');
      return { Tags: Object.entries(key('ListResourceTags').tags).map(([TagKey, TagValue]) => ({ TagKey, TagValue })), Truncated: false };
    case 'encrypt':
    case 'decrypt':
    case 'generate-data-key':
      throw new AwsError('UnsupportedOperationException', `opsipelago: 'aws kms ${x.op}' is not simulated; keys are used through S3 and RDS`, x.op);
  }
  return null;
}

// ------------------------------------------------------------------ ec2 VPC endpoints

export function endpointCli(x: AppCtx, tagsOfType: (type: string) => Tags): unknown {
  const { c } = x;
  switch (x.op) {
    case 'create-vpc-endpoint': {
      const e = ep.createVpcEndpoint(c, { vpcId: x.need('vpc-id'), service: x.need('service-name'), type: x.one('vpc-endpoint-type'), routeTableIds: x.many('route-table-ids'), policy: x.one('policy-document'), tags: tagsOfType('vpc-endpoint') });
      return { VpcEndpoint: ep.endpointShape(c.aws, e) };
    }
    case 'describe-vpc-endpoints': {
      authorize(c, 'ec2:DescribeVpcEndpoints', 'DescribeVpcEndpoints');
      const ids = x.many('vpc-endpoint-ids');
      let list = ids.length ? ids.map((id) => ep.endpointOf(c, id, 'DescribeVpcEndpoints')) : ep.endpointsOf(c.aws).filter((e) => e.region === c.region);
      for (const f of items(x, 'filters')) {
        const want = ([] as unknown[]).concat(f.Values ?? []).map(String);
        const get: Record<string, (e: ep.VpcEndpoint) => string | undefined> = { 'vpc-id': (e) => e.vpcId, 'service-name': (e) => e.service, 'vpc-endpoint-id': (e) => e.id, 'vpc-endpoint-type': () => 'Gateway' };
        const name = String(f.Name);
        const g = name.startsWith('tag:') ? (e: ep.VpcEndpoint) => e.tags[name.slice(4)] : get[name];
        if (!g) throw new AwsError('InvalidFilter', `The filter '${name}' is invalid`, 'DescribeVpcEndpoints');
        list = list.filter((e) => want.includes(g(e) ?? ''));
      }
      return { VpcEndpoints: list.map((e) => ep.endpointShape(c.aws, e)) };
    }
    case 'modify-vpc-endpoint':
      ep.modifyVpcEndpoint(c, x.need('vpc-endpoint-id'), { add: x.many('add-route-table-ids'), remove: x.many('remove-route-table-ids'), policy: x.one('policy-document'), resetPolicy: x.flag('reset-policy') });
      return { Return: true };
    case 'delete-vpc-endpoints': {
      const ids = x.many('vpc-endpoint-ids');
      if (!ids.length) throw x.usage('\naws: [ERROR]: the following arguments are required: --vpc-endpoint-ids\n');
      for (const id of ids) ep.deleteVpcEndpoint(c, id);
      return { Unsuccessful: [] };
    }
  }
  return null;
}

// ------------------------------------------------------------------ waiters

/** `aws acm wait certificate-validated` (every 60 s, 40 times) and `aws route53 wait resource-record-sets-changed` (every 30 s, 60 times). */
export function edgeWait(svc: string, x: AppCtx, waiter: string, reconcile: () => void): string | null {
  const { c } = x;
  if (svc === 'acm' && waiter === 'certificate-validated') {
    const arn = x.need('certificate-arn');
    acm.certOf(c, arn, 'DescribeCertificate');
    for (let n = 0; n < 40; n++) {
      const st = acm.certStatus(acm.certOf(c, arn, 'DescribeCertificate'), c.state.clock);
      if (st === 'ISSUED') return null;
      if (st === 'VALIDATION_TIMED_OUT') return 'Waiter CertificateValidated failed: Waiter encountered a terminal failure state: For expression "Certificate.Status" we matched expected path: "FAILED"';
      c.state.clock += 60_000;
      reconcile();
    }
    return 'Waiter CertificateValidated failed: Max attempts exceeded';
  }
  if (svc === 'route53' && waiter === 'resource-record-sets-changed') {
    const id = x.need('id').replace(/^\/?change\//, '');
    const ch = r53.r53Of(c.aws).changes.find((v) => v.id === id);
    if (!ch) return `Waiter ResourceRecordSetsChanged failed: An error occurred (NoSuchChange): A change with the specified change ID does not exist: ${id}`;
    while (r53.changeStatus(ch, c.state.clock) !== 'INSYNC') c.state.clock += 30_000;
    return null;
  }
  const names: Record<string, string> = { acm: 'certificate-validated', route53: 'resource-record-sets-changed' };
  throw x.usage(`\naws: [ERROR]: argument ${names[svc] ? 'wait' : 'operation'}: Found invalid choice '${names[svc] ? waiter : 'wait'}'\n${names[svc] ? `\nopsipelago: ${svc} waiters: ${names[svc]}\n` : ''}`);
}
