/**
 * AWS provider resources for names, certificates, keys and private access to S3: Route 53 zones, records and
 * domain delegation, ACM certificates and their validation, extra listener certificates, KMS keys and aliases,
 * VPC gateway endpoints — on the same mock account the `aws` CLI uses.
 */
import * as acm from '../aws/acm';
import type { Caller } from '../aws/api';
import * as elb from '../aws/elb';
import * as ep from '../aws/endpoints';
import * as kms from '../aws/kms';
import * as r53 from '../aws/route53';
import type { RecordType } from '../netsim/types';
import { UNKNOWN } from './eval';
import { awsCall, b, block, type DataType, diffTags, ProviderError, TAGS, tagsOf } from './kit';
import type { Attrs, ProviderCtx, ResourceType } from './kit';

const str = (v: unknown): string | undefined => (v === undefined || v === null || v === '' ? undefined : String(v));
const strs = (v: unknown): string[] => ((v as unknown[] | undefined | null) ?? []).map(String);
const normJson = (s: string) => {
  try {
    return JSON.stringify(JSON.parse(s));
  } catch {
    return s;
  }
};

// ------------------------------------------------------------------ Route 53

/** The provider waits until every nameserver has the change. */
const insync = (c: Caller, ch: r53.Change) => {
  while (r53.changeStatus(ch, c.state.clock) !== 'INSYNC') c.state.clock += 15_000;
};

const commentOf = (cfg: Attrs) => (cfg.comment === undefined || cfg.comment === null ? 'Managed by Terraform' : String(cfg.comment));

const zone: ResourceType = {
  label: 'Route 53 Hosted Zone',
  schema: {
    name: { type: 'string', required: true, forceNew: true },
    comment: { type: 'string', optional: true, default: 'Managed by Terraform' },
    force_destroy: { type: 'bool', optional: true, default: false },
    zone_id: { type: 'string', computed: true },
    arn: { type: 'string', computed: true },
    name_servers: { type: 'list', computed: true },
    primary_name_server: { type: 'string', computed: true },
    id: { type: 'string', computed: true },
    ...TAGS,
  },
  createSeconds: 38,
  create(p, cfg) {
    const c = p.aws();
    const { zone: z, change } = awsCall(`creating Route53 Hosted Zone (${cfg.name})`, 'Route 53', 'CreateHostedZone', () => r53.createHostedZone(c, String(cfg.name), `terraform-${c.state.clock}${p.seed}`, { comment: commentOf(cfg), tags: tagsOf(p, cfg) }));
    insync(c, change);
    return { ...this.read(p, { zone_id: z.id })!, force_destroy: b(cfg.force_destroy), tags: cfg.tags ?? null };
  },
  read(p, prior) {
    const z = r53.r53Of(p.aws().aws).zones.find((x) => x.id === (prior.zone_id ?? prior.id));
    if (!z) return null;
    return { name: z.name, comment: z.comment ?? '', force_destroy: prior.force_destroy ?? false, zone_id: z.id, arn: r53.zoneArn(z), name_servers: [...z.ns].sort(), primary_name_server: z.ns[0], id: z.id, tags: diffTags(null, z.tags, p), tags_all: z.tags };
  },
  update(p, prior, cfg) {
    const z = r53.r53Of(p.aws().aws).zones.find((x) => x.id === prior.zone_id)!;
    z.comment = commentOf(cfg);
    z.tags = tagsOf(p, cfg);
    return { ...this.read(p, prior)!, force_destroy: b(cfg.force_destroy), tags: cfg.tags ?? null };
  },
  delete(p, prior) {
    const c = p.aws();
    const z = r53.r53Of(c.aws).zones.find((x) => x.id === prior.zone_id);
    if (z && b(prior.force_destroy)) z.records = z.records.filter((r) => r.name === z.name && (r.type === 'NS' || r.type === 'SOA'));
    awsCall(`deleting Route53 Hosted Zone (${prior.zone_id})`, 'Route 53', 'DeleteHostedZone', () => r53.deleteHostedZone(c, String(prior.zone_id)));
  },
  importer(p, id) {
    return this.read(p, { zone_id: id });
  },
};

/** `www` and `www.example.com` are the same record of the zone example.com. */
const fqdn = (name: string, z: string) => {
  const n = r53.bare(name);
  return !n ? z : r53.within(n, z) ? n : `${n}.${z}`;
};
const quoted = (type: string, v: string) => (type === 'TXT' && !v.startsWith('"') ? `"${v}"` : v);

function recordSet(cfg: Attrs, zoneName: string): r53.RecordSet {
  const type = String(cfg.type);
  const alias = block(cfg, 'alias');
  return {
    name: fqdn(String(cfg.name), zoneName),
    type: type as RecordType,
    ...(alias ? { alias: { zoneId: String(alias.zone_id), dnsName: r53.bare(String(alias.name)), evaluate: b(alias.evaluate_target_health) } } : { ttl: cfg.ttl === null || cfg.ttl === undefined ? undefined : Number(cfg.ttl), values: strs(cfg.records).map((v) => quoted(type, v)) }),
  };
}

const record: ResourceType = {
  label: 'Route 53 Record',
  schema: {
    zone_id: { type: 'string', required: true, forceNew: true },
    name: { type: 'string', required: true, forceNew: true },
    type: { type: 'string', required: true },
    ttl: { type: 'number', optional: true },
    records: { type: 'set', optional: true },
    alias: { type: 'list', optional: true, maxItems: 1, block: { name: { type: 'string', required: true }, zone_id: { type: 'string', required: true }, evaluate_target_health: { type: 'bool', required: true } } },
    allow_overwrite: { type: 'bool', optional: true, computed: true },
    fqdn: { type: 'string', computed: true },
    id: { type: 'string', computed: true },
  },
  createSeconds: 34,
  create(p, cfg) {
    const c = p.aws();
    const ch = awsCall('creating Route53 Record', 'Route 53', 'ChangeResourceRecordSets', () => {
      const z = r53.zoneById(c, String(cfg.zone_id), 'ChangeResourceRecordSets');
      return r53.changeRecords(c, z.id, [{ action: b(cfg.allow_overwrite) ? 'UPSERT' : 'CREATE', set: recordSet(cfg, z.name) }], 'Managed by Terraform');
    });
    insync(c, ch);
    return this.read(p, { ...cfg })!;
  },
  read(p, prior) {
    const z = r53.r53Of(p.aws().aws).zones.find((x) => x.id === prior.zone_id);
    const name = z && fqdn(String(prior.name), z.name);
    const r = z?.records.find((x) => x.name === name && x.type === prior.type);
    if (!z || !r) return null;
    const was = block(prior, 'alias');
    return {
      zone_id: z.id,
      name: prior.name,
      type: r.type,
      ttl: r.ttl ?? null,
      records: r.alias ? null : (r.values ?? []).map((v) => (r.type === 'TXT' && !strs(prior.records).includes(v) ? v.replace(/^"|"$/g, '') : v)).sort(),
      alias: r.alias ? [{ name: was && r53.bare(String(was.name)) === r.alias.dnsName ? was.name : r.alias.dnsName, zone_id: r.alias.zoneId, evaluate_target_health: r.alias.evaluate }] : [],
      allow_overwrite: prior.allow_overwrite ?? null,
      fqdn: r.name,
      id: `${z.id}_${r.name}_${r.type}`,
    };
  },
  update(p, prior, cfg) {
    const c = p.aws();
    const ch = awsCall('updating Route53 Record', 'Route 53', 'ChangeResourceRecordSets', () => {
      const z = r53.zoneById(c, String(cfg.zone_id), 'ChangeResourceRecordSets');
      const old = z.records.find((r) => r.name === fqdn(String(prior.name), z.name) && r.type === prior.type);
      const next = recordSet(cfg, z.name);
      return r53.changeRecords(c, z.id, [...(old && old.type !== next.type ? [{ action: 'DELETE' as const, set: old }] : []), { action: 'UPSERT', set: next }], 'Managed by Terraform');
    });
    insync(c, ch);
    return this.read(p, { ...cfg })!;
  },
  delete(p, prior) {
    const c = p.aws();
    const z = r53.r53Of(c.aws).zones.find((x) => x.id === prior.zone_id);
    const r = z?.records.find((x) => x.name === fqdn(String(prior.name), z.name) && x.type === prior.type);
    if (z && r) insync(c, awsCall(`deleting Route53 Record (${prior.id})`, 'Route 53', 'ChangeResourceRecordSets', () => r53.changeRecords(c, z.id, [{ action: 'DELETE', set: r }])));
  },
  importer(p, id) {
    const m = /^([^_]+)_(.+)_([A-Z]+)$/.exec(id);
    return m ? this.read(p, { zone_id: m[1], name: m[2], type: m[3] }) : null;
  },
};

/** A domain already registered in the account: Terraform manages its nameservers and never deletes it. */
const registeredDomain: ResourceType = {
  label: 'Route 53 Domains Registered Domain',
  schema: {
    domain_name: { type: 'string', required: true, forceNew: true },
    name_server: { type: 'list', optional: true, computed: true, block: { name: { type: 'string', required: true } } },
    id: { type: 'string', computed: true },
    expiration_date: { type: 'string', computed: true },
  },
  create(p, cfg) {
    const c = p.aws();
    const name = String(cfg.domain_name);
    const ns = ((cfg.name_server as Attrs[] | undefined) ?? []).map((n) => String(n.name));
    awsCall(`reading Route 53 Domains Domain (${name})`, 'Route 53 Domains', 'GetDomainDetail', () => r53.domainOf(c, name, 'GetDomainDetail'));
    if (ns.length) awsCall(`updating Route 53 Domains Domain (${name}) name servers`, 'Route 53 Domains', 'UpdateDomainNameservers', () => r53.setNameservers(c, name, ns));
    return this.read(p, cfg)!;
  },
  read(p, prior) {
    const d = r53.r53Of(p.aws().aws).domains.find((x) => x.name === r53.bare(String(prior.domain_name)));
    if (!d) return null;
    const was = ((prior.name_server as Attrs[] | undefined) ?? []).map((n) => String(n.name));
    const same = JSON.stringify(was.map(r53.bare).sort()) === JSON.stringify([...d.nameservers].sort());
    return { domain_name: d.name, name_server: (same ? was : d.nameservers).map((name) => ({ name })), id: d.name, expiration_date: new Date(d.expires).toISOString().replace('.000Z', 'Z') };
  },
  update(p, _prior, cfg) {
    return this.create(p, cfg);
  },
  delete() {
    /* leaves the domain registered, as the provider does */
  },
};

// ------------------------------------------------------------------ ACM

const optionsOf = (cert: acm.Certificate) => cert.validations.map((v) => ({ domain_name: v.domain, resource_record_name: `${v.name}.`, resource_record_type: 'CNAME', resource_record_value: `${v.value}.` }));

const certificate: ResourceType = {
  label: 'ACM Certificate',
  schema: {
    domain_name: { type: 'string', required: true, forceNew: true },
    subject_alternative_names: { type: 'set', optional: true, computed: true, forceNew: true },
    validation_method: { type: 'string', optional: true, computed: true, forceNew: true },
    arn: { type: 'string', computed: true },
    domain_validation_options: { type: 'set', computed: true },
    status: { type: 'string', computed: true },
    id: { type: 'string', computed: true },
    ...TAGS,
  },
  createSeconds: 9,
  // The names are known before the certificate exists, so `for_each` over the options can be planned.
  plan(_p, cfg, prior) {
    if (prior || !cfg.domain_name) return {};
    return { domain_validation_options: [...new Set([String(cfg.domain_name), ...strs(cfg.subject_alternative_names)])].map((domain_name) => ({ domain_name, resource_record_name: UNKNOWN, resource_record_type: UNKNOWN, resource_record_value: UNKNOWN })) };
  },
  create(p, cfg) {
    const c = p.aws();
    const cert = awsCall(`requesting ACM Certificate (${cfg.domain_name})`, 'ACM', 'RequestCertificate', () => acm.requestCertificate(c, String(cfg.domain_name), strs(cfg.subject_alternative_names), { method: str(cfg.validation_method) ?? 'EMAIL', tags: tagsOf(p, cfg) }));
    return { ...this.read(p, { arn: cert.arn, subject_alternative_names: cfg.subject_alternative_names })!, tags: cfg.tags ?? null };
  },
  read(p, prior) {
    const c = p.aws();
    acm.settleAcm(c.state, c.aws);
    const cert = acm.acmOf(c.aws).certs.find((x) => x.arn === (prior.arn ?? prior.id));
    if (!cert) return null;
    const was = prior.subject_alternative_names ? strs(prior.subject_alternative_names) : undefined;
    return { domain_name: cert.domain, subject_alternative_names: cert.names.filter((n) => !was || n !== cert.domain || was.includes(n)).sort(), validation_method: 'DNS', arn: cert.arn, domain_validation_options: optionsOf(cert), status: acm.certStatus(cert, c.state.clock), id: cert.arn, tags: diffTags(null, cert.tags, p), tags_all: cert.tags };
  },
  update(p, prior, cfg) {
    const cert = acm.acmOf(p.aws().aws).certs.find((x) => x.arn === prior.arn)!;
    cert.tags = tagsOf(p, cfg);
    return { ...this.read(p, prior)!, tags: cfg.tags ?? null };
  },
  delete(p, prior) {
    awsCall(`deleting ACM Certificate (${prior.arn})`, 'ACM', 'DeleteCertificate', () => acm.deleteCertificate(p.aws(), String(prior.arn)));
  },
  importer(p, id) {
    return this.read(p, { arn: id });
  },
};

const validation: ResourceType = {
  label: 'ACM Certificate Validation',
  schema: { certificate_arn: { type: 'string', required: true, forceNew: true }, validation_record_fqdns: { type: 'set', optional: true, forceNew: true }, id: { type: 'string', computed: true } },
  createSeconds: 41,
  create(p, cfg) {
    const c = p.aws();
    const arn = String(cfg.certificate_arn);
    const cert = awsCall(`reading ACM Certificate (${arn})`, 'ACM', 'DescribeCertificate', () => acm.certOf(c, arn, 'DescribeCertificate'));
    const end = c.state.clock + 75 * 60_000;
    while (acm.certStatus(cert, c.state.clock) === 'PENDING_VALIDATION' && c.state.clock < end) {
      c.state.clock += 15_000;
      acm.settleAcm(c.state, c.aws);
    }
    const status = acm.certStatus(cert, c.state.clock);
    if (status !== 'ISSUED') throw new ProviderError(`waiting for ACM Certificate (${arn}) to be issued: timeout while waiting for state to become 'ISSUED' (last state: '${status}', timeout: 1h15m0s)`);
    return { ...this.read(p, cfg)!, validation_record_fqdns: cfg.validation_record_fqdns ?? null };
  },
  read(p, prior) {
    const c = p.aws();
    const cert = acm.acmOf(c.aws).certs.find((x) => x.arn === prior.certificate_arn);
    if (!cert || cert.issued === undefined) return null;
    return { certificate_arn: cert.arn, validation_record_fqdns: prior.validation_record_fqdns ?? null, id: `${new Date(cert.issued).toISOString().replace('T', ' ').replace('Z', '')} +0000 UTC` };
  },
  delete() {
    /* nothing of its own in AWS */
  },
};

const listenerCertificate: ResourceType = {
  label: 'ELBv2 Listener Certificate',
  schema: { listener_arn: { type: 'string', required: true, forceNew: true }, certificate_arn: { type: 'string', required: true, forceNew: true }, id: { type: 'string', computed: true } },
  create(p, cfg) {
    awsCall('creating ELBv2 Listener Certificate', 'Elastic Load Balancing v2', 'AddListenerCertificates', () => elb.addListenerCertificates(p.aws(), String(cfg.listener_arn), [String(cfg.certificate_arn)]));
    return this.read(p, cfg)!;
  },
  read(p, prior) {
    const l = elb.elbOf(p.aws().aws).listeners.find((x) => x.arn === prior.listener_arn);
    if (!l?.certificates?.includes(String(prior.certificate_arn))) return null;
    return { listener_arn: l.arn, certificate_arn: prior.certificate_arn, id: `${l.arn}_${prior.certificate_arn}` };
  },
  delete(p, prior) {
    const l = elb.elbOf(p.aws().aws).listeners.find((x) => x.arn === prior.listener_arn);
    if (l) awsCall('deleting ELBv2 Listener Certificate', 'Elastic Load Balancing v2', 'RemoveListenerCertificates', () => elb.removeListenerCertificates(p.aws(), l.arn, [String(prior.certificate_arn)]));
  },
};

// ------------------------------------------------------------------ KMS

const kmsKey: ResourceType = {
  label: 'KMS Key',
  schema: {
    description: { type: 'string', optional: true, computed: true },
    deletion_window_in_days: { type: 'number', optional: true },
    enable_key_rotation: { type: 'bool', optional: true, default: false },
    is_enabled: { type: 'bool', optional: true, default: true },
    policy: { type: 'string', optional: true, computed: true },
    key_id: { type: 'string', computed: true },
    arn: { type: 'string', computed: true },
    id: { type: 'string', computed: true },
    ...TAGS,
  },
  createSeconds: 4,
  create(p, cfg) {
    const c = p.aws();
    const k = awsCall('creating KMS Key', 'KMS', 'CreateKey', () => kms.createKey(c, { description: str(cfg.description), policy: cfg.policy ? normJson(String(cfg.policy)) : undefined, tags: tagsOf(p, cfg) }));
    settings(p, k, cfg);
    return { ...this.read(p, { ...cfg, key_id: k.id })!, tags: cfg.tags ?? null };
  },
  read(p, prior) {
    const k = kms.kmsOf(p.aws().aws).keys.find((x) => x.id === (prior.key_id ?? prior.id));
    if (!k || k.deletion !== undefined) return null;
    return { description: k.description, deletion_window_in_days: prior.deletion_window_in_days ?? null, enable_key_rotation: k.rotation, is_enabled: k.enabled, policy: prior.policy && normJson(String(prior.policy)) === normJson(k.policy) ? prior.policy : k.policy, key_id: k.id, arn: k.arn, id: k.id, tags: diffTags(null, k.tags, p), tags_all: k.tags };
  },
  update(p, prior, cfg) {
    const c = p.aws();
    const k = kms.kmsOf(c.aws).keys.find((x) => x.id === prior.key_id)!;
    // An enabled key first: nothing else can be changed on a disabled one.
    settings(p, k, cfg);
    if (cfg.description !== undefined && cfg.description !== null) k.description = String(cfg.description);
    if (cfg.policy && normJson(String(cfg.policy)) !== normJson(k.policy)) awsCall(`updating KMS Key (${k.id}) policy`, 'KMS', 'PutKeyPolicy', () => kms.putKeyPolicy(c, k.id, normJson(String(cfg.policy))));
    k.tags = tagsOf(p, cfg);
    return { ...this.read(p, { ...prior, ...cfg, key_id: k.id })!, tags: cfg.tags ?? null };
  },
  delete(p, prior) {
    awsCall(`deleting KMS Key (${prior.key_id})`, 'KMS', 'ScheduleKeyDeletion', () => kms.scheduleDeletion(p.aws(), String(prior.key_id), Number(prior.deletion_window_in_days ?? 30)));
  },
  importer(p, id) {
    return this.read(p, { key_id: id });
  },
};

function settings(p: ProviderCtx, k: kms.KmsKey, cfg: Attrs): void {
  const c = p.aws();
  if (b(cfg.enable_key_rotation) !== k.rotation) awsCall(`updating KMS Key (${k.id}) key rotation`, 'KMS', 'EnableKeyRotation', () => kms.setRotation(c, k.id, b(cfg.enable_key_rotation)));
  if (b(cfg.is_enabled, true) !== k.enabled) awsCall(`updating KMS Key (${k.id}) key enabled`, 'KMS', 'EnableKey', () => kms.setKeyEnabled(c, k.id, b(cfg.is_enabled, true)));
}

const kmsAlias: ResourceType = {
  label: 'KMS Alias',
  schema: { name: { type: 'string', required: true, forceNew: true }, target_key_id: { type: 'string', required: true }, target_key_arn: { type: 'string', computed: true }, arn: { type: 'string', computed: true }, id: { type: 'string', computed: true } },
  create(p, cfg) {
    awsCall(`creating KMS Alias (${cfg.name})`, 'KMS', 'CreateAlias', () => kms.createAlias(p.aws(), String(cfg.name), String(cfg.target_key_id)));
    return this.read(p, cfg)!;
  },
  read(p, prior) {
    const c = p.aws();
    const a = kms.kmsOf(c.aws).aliases.find((x) => x.name === (prior.name ?? prior.id) && x.region === c.region);
    const k = a && kms.findKey(c.aws, a.keyId, c.region, c.state.clock);
    if (!a || !k) return null;
    return { name: a.name, target_key_id: prior.target_key_id === k.arn ? k.arn : k.id, target_key_arn: k.arn, arn: kms.aliasShape(c, a).AliasArn, id: a.name };
  },
  update(p, _prior, cfg) {
    awsCall(`updating KMS Alias (${cfg.name})`, 'KMS', 'UpdateAlias', () => kms.updateAlias(p.aws(), String(cfg.name), String(cfg.target_key_id)));
    return this.read(p, cfg)!;
  },
  delete(p, prior) {
    awsCall(`deleting KMS Alias (${prior.name})`, 'KMS', 'DeleteAlias', () => kms.deleteAlias(p.aws(), String(prior.name)));
  },
  importer(p, id) {
    return this.read(p, { name: id });
  },
};

// ------------------------------------------------------------------ VPC endpoint

const vpcEndpoint: ResourceType = {
  label: 'EC2 VPC Endpoint',
  schema: {
    vpc_id: { type: 'string', required: true, forceNew: true },
    service_name: { type: 'string', required: true, forceNew: true },
    vpc_endpoint_type: { type: 'string', optional: true, default: 'Gateway', forceNew: true },
    route_table_ids: { type: 'set', optional: true, computed: true },
    policy: { type: 'string', optional: true, computed: true },
    prefix_list_id: { type: 'string', computed: true },
    state: { type: 'string', computed: true },
    arn: { type: 'string', computed: true },
    id: { type: 'string', computed: true },
    ...TAGS,
  },
  createSeconds: 6,
  create(p, cfg) {
    const e = awsCall(`creating EC2 VPC Endpoint (${cfg.service_name})`, 'EC2', 'CreateVpcEndpoint', () => ep.createVpcEndpoint(p.aws(), { vpcId: String(cfg.vpc_id), service: String(cfg.service_name), type: String(cfg.vpc_endpoint_type ?? 'Gateway'), routeTableIds: strs(cfg.route_table_ids), policy: str(cfg.policy), tags: tagsOf(p, cfg) }));
    return { ...this.read(p, { id: e.id, policy: cfg.policy })!, tags: cfg.tags ?? null };
  },
  read(p, prior) {
    const c = p.aws();
    const e = ep.endpointsOf(c.aws).find((x) => x.id === prior.id);
    if (!e) return null;
    const policy = ep.endpointShape(c.aws, e).PolicyDocument;
    return { vpc_id: e.vpcId, service_name: e.service, vpc_endpoint_type: 'Gateway', route_table_ids: ep.tablesOf(c.aws, e).sort(), policy: prior.policy && normJson(String(prior.policy)) === normJson(policy) ? prior.policy : policy, prefix_list_id: ep.prefixList(e), state: 'available', arn: `arn:aws:ec2:${e.region}:${c.aws.account}:vpc-endpoint/${e.id}`, id: e.id, tags: diffTags(null, e.tags, p), tags_all: e.tags };
  },
  update(p, prior, cfg) {
    const c = p.aws();
    const id = String(prior.id);
    const e = ep.endpointsOf(c.aws).find((x) => x.id === id)!;
    const have = ep.tablesOf(c.aws, e);
    const want = cfg.route_table_ids ? strs(cfg.route_table_ids) : have;
    awsCall(`updating EC2 VPC Endpoint (${id})`, 'EC2', 'ModifyVpcEndpoint', () => ep.modifyVpcEndpoint(c, id, { add: want.filter((t) => !have.includes(t)), remove: have.filter((t) => !want.includes(t)), policy: str(cfg.policy) }));
    e.tags = tagsOf(p, cfg);
    return { ...this.read(p, { ...prior, policy: cfg.policy ?? prior.policy })!, tags: cfg.tags ?? null };
  },
  delete(p, prior) {
    awsCall(`deleting EC2 VPC Endpoint (${prior.id})`, 'EC2', 'DeleteVpcEndpoints', () => ep.deleteVpcEndpoint(p.aws(), String(prior.id)));
  },
  importer(p, id) {
    return this.read(p, { id });
  },
};

export const AWS_EDGE: Record<string, ResourceType> = {
  aws_route53_zone: zone,
  aws_route53_record: record,
  aws_route53domains_registered_domain: registeredDomain,
  aws_acm_certificate: certificate,
  aws_acm_certificate_validation: validation,
  aws_lb_listener_certificate: listenerCertificate,
  aws_kms_key: kmsKey,
  aws_kms_alias: kmsAlias,
  aws_vpc_endpoint: vpcEndpoint,
};

export const AWS_EDGE_DATA: Record<string, DataType> = {
  aws_route53_zone: {
    schema: { name: { type: 'string', optional: true, computed: true }, zone_id: { type: 'string', optional: true, computed: true }, private_zone: { type: 'bool', optional: true }, arn: { type: 'string', computed: true }, name_servers: { type: 'list', computed: true }, id: { type: 'string', computed: true } },
    read(p, cfg) {
      const zones = r53.r53Of(p.aws().aws).zones.filter((z) => (!cfg.name || z.name === r53.bare(String(cfg.name))) && (!cfg.zone_id || z.id === cfg.zone_id));
      if (!zones.length) throw new ProviderError('no matching Route 53 Hosted Zone found');
      if (zones.length > 1) throw new ProviderError('multiple Route 53 Hosted Zones matched; use additional constraints to reduce matches to a single Route 53 Hosted Zone');
      const [z] = zones;
      return { ...cfg, name: z.name, zone_id: z.id, arn: r53.zoneArn(z), name_servers: [...z.ns].sort(), id: z.id };
    },
  },
};
