import { describe, expect, it } from 'vitest';
import { apiCall, browse } from '../../browser';
import '../../packs/cloud';
import { cloud, q } from '../testkit';
import type { ConsolePage } from './pages';
import { LAB_PASSWORD } from './session';

const ORIGIN = 'https://console.aws.amazon.com';
const SUBNETS = ['subnet-0a1b2c3d4e5f60718', 'subnet-0b2c3d4e5f6071829'];
type T = ReturnType<typeof cloud>;
type Data = Record<string, { result: Record<string, unknown> } | { error: { code: string; message: string } }>;

function signin(t: T, user = 'student', password = LAB_PASSWORD) {
  expect(apiCall(t.state, `${ORIGIN}/signin`, 'POST', '/api/signin', { account: '123456789012', username: user, password }).ok).toBe(true);
  return t;
}
/** The lab account with a registered domain, parked at another provider. */
function lab() {
  const t = cloud();
  t.state.aws!.route53 = { domains: [{ name: 'opsi-shop.com', nameservers: ['ns1.parked-dns.example', 'ns2.parked-dns.example'], created: 0, expires: t.state.clock + 1e10 }], zones: [], changes: [] };
  return signin(t);
}
const send = (t: T, service: string, op: string, params: Record<string, unknown> = {}, region?: string) => apiCall(t.state, `${ORIGIN}/console/home`, 'POST', '/api/call', { service, op, params, ...(region ? { region } : {}) });
function call<R = Record<string, unknown>>(t: T, service: string, op: string, params: Record<string, unknown> = {}, region?: string): R {
  const r = send(t, service, op, params, region);
  if (!r.ok) throw new Error(`${op}: ${r.error}`);
  return r.data as R;
}
function page(t: T, path: string) {
  const r = browse(t.state, ORIGIN + path);
  if (r.kind !== 'page') throw new Error(`not a page: ${path}`);
  return r.page as ConsolePage & { data: Data };
}
/** A page's result under `key`, failing on an error in any of its calls. */
function got<R = Record<string, unknown>>(t: T, path: string, key: string): R {
  const p = page(t, path);
  for (const [k, v] of Object.entries(p.data)) if ('error' in v) throw new Error(`${path} ${k}: ${v.error.message}`);
  return (p.data[key] as { result: R }).result;
}
const failed = (r: ReturnType<typeof send>) => (r.ok ? undefined : r.error);
const batch = (...Changes: unknown[]) => JSON.stringify({ Changes });

describe('AWS Console: Route 53 and Certificate Manager', () => {
  it('goes from a new zone to an issued certificate, with the name servers changed at the registrar', () => {
    const t = lab();
    const zone = call<{ HostedZone: { Id: string } }>(t, 'route53', 'create-hosted-zone', { name: 'opsi-shop.com', 'caller-reference': 'console-1', 'hosted-zone-config': JSON.stringify({ Comment: 'the shop, live' }) }).HostedZone.Id.replace('/hostedzone/', '');
    const detail = got<{ HostedZone: { Config: { Comment: string } }; DelegationSet: { NameServers: string[] } }>(t, `/route53/hosted-zones/${zone}`, 'zone');
    expect(detail.HostedZone.Config.Comment).toBe('the shop, live');
    expect(detail.DelegationSet.NameServers).toHaveLength(4);

    const arn = call<{ CertificateArn: string }>(t, 'acm', 'request-certificate', { 'domain-name': 'opsi-shop.com', 'subject-alternative-names': ['*.opsi-shop.com', 'opsi-other.com'], 'validation-method': 'DNS', tags: [JSON.stringify([{ Key: 'Team', Value: 'web, shop' }])] }).CertificateArn;
    const path = `/acm/certificates/${arn.split('/')[1]}`;
    const cert = () => got<{ Certificate: { Status: string; DomainValidationOptions: { DomainName: string; ResourceRecord: { Name: string; Value: string } }[] } }>(t, path, 'certificate').Certificate;
    expect(cert().Status).toBe('PENDING_VALIDATION');
    // Only the zone that holds one of the names is offered.
    expect(Object.keys(page(t, path).data).filter((k) => k.startsWith('records:'))).toEqual([`records:/hostedzone/${zone}`]);
    call(t, 'acm', 'delete-certificate', { 'certificate-arn': arn });

    const own = call<{ CertificateArn: string }>(t, 'acm', 'request-certificate', { 'domain-name': 'opsi-shop.com', 'validation-method': 'DNS' }).CertificateArn;
    const mine = () => got<{ Certificate: ReturnType<typeof cert> }>(t, `/acm/certificates/${own.split('/')[1]}`, 'certificate').Certificate;
    const rec = mine().DomainValidationOptions[0].ResourceRecord;
    call(t, 'route53', 'change-resource-record-sets', { 'hosted-zone-id': zone, 'change-batch': batch({ Action: 'UPSERT', ResourceRecordSet: { Name: rec.Name, Type: 'CNAME', TTL: 300, ResourceRecords: [{ Value: rec.Value }] } }) });
    t.run('sleep 600');
    expect(mine().Status).toBe('PENDING_VALIDATION'); // nobody asks this zone yet
    call(t, 'route53domains', 'update-domain-nameservers', { 'domain-name': 'opsi-shop.com', nameservers: detail.DelegationSet.NameServers.map((n) => `Name=${n}`) }, 'us-east-1');
    t.run('sleep 600');
    expect(mine().Status).toBe('ISSUED');
    expect(got<{ Domains: unknown[] }>(t, '/route53/home', 'domains').Domains).toHaveLength(1);
    expect(got<{ Nameservers: { Name: string }[] }>(t, '/route53/domains/opsi-shop.com', 'domain').Nameservers.map((n) => n.Name)).toEqual(detail.DelegationSet.NameServers);
  });

  it('creates, changes and deletes records, aliases to load balancers of any Region included', () => {
    const t = lab();
    const zone = call<{ HostedZone: { Id: string } }>(t, 'route53', 'create-hosted-zone', { name: 'opsi-shop.com', 'caller-reference': 'c' }).HostedZone.Id;
    q(t, `aws elbv2 create-load-balancer --name shop --subnets ${SUBNETS.join(' ')}`);
    const path = `/route53/hosted-zones/${zone.replace('/hostedzone/', '')}/create-record`;
    const lb = got<{ LoadBalancers: { DNSName: string; CanonicalHostedZoneId: string }[] }>(t, path, 'loadBalancers:us-east-1').LoadBalancers[0];
    expect(got<{ LoadBalancers: unknown[] }>(t, path, 'loadBalancers:eu-west-1').LoadBalancers).toEqual([]);
    const change = (...c: unknown[]) => send(t, 'route53', 'change-resource-record-sets', { 'hosted-zone-id': zone, 'change-batch': batch(...c) });
    const alias = { Name: 'opsi-shop.com', Type: 'A', AliasTarget: { HostedZoneId: lb.CanonicalHostedZoneId, DNSName: `dualstack.${lb.DNSName}`, EvaluateTargetHealth: true } };
    const star = { Name: '*.opsi-shop.com', Type: 'TXT', TTL: 60, ResourceRecords: [{ Value: '"a b"' }, { Value: '"c"' }] };
    expect(change({ Action: 'CREATE', ResourceRecordSet: alias }).ok).toBe(true);
    expect(change({ Action: 'CREATE', ResourceRecordSet: star }).ok).toBe(true);
    expect(failed(change({ Action: 'CREATE', ResourceRecordSet: star }))).toContain('but it already exists');
    // Deleting sends a record back as the API listed it.
    const listed = got<{ ResourceRecordSets: { Name: string; Type: string }[] }>(t, path, 'records').ResourceRecordSets.filter((r) => r.Type === 'A' || r.Type === 'TXT');
    expect(listed).toHaveLength(2);
    expect(failed(change(...listed.map((r) => ({ Action: 'DELETE', ResourceRecordSet: r }))))).toBeUndefined();
    expect(q(t, `aws route53 list-resource-record-sets --hosted-zone-id ${zone} --query 'length(ResourceRecordSets)'`)).toBe('2');
  });
});

describe('AWS Console: KMS', () => {
  const consolePolicy = (user: string) => JSON.stringify({
    Version: '2012-10-17',
    Statement: [
      { Sid: 'Admin', Effect: 'Allow', Principal: { AWS: 'arn:aws:iam::123456789012:user/student' }, Action: 'kms:*', Resource: '*' },
      { Sid: 'Allow use of the key', Effect: 'Allow', Principal: { AWS: `arn:aws:iam::123456789012:user/${user}` }, Action: ['kms:Decrypt', 'kms:GenerateDataKey*', 'kms:DescribeKey'], Resource: '*' },
      { Sid: 'Allow attachment of persistent resources', Effect: 'Allow', Principal: { AWS: `arn:aws:iam::123456789012:user/${user}` }, Action: ['kms:CreateGrant'], Resource: '*', Condition: { Bool: { 'kms:GrantIsForAWSResource': 'true' } } },
    ],
  });

  it('creates a key with a policy and alias, uses it for a bucket, and walks it through its states', () => {
    const t = lab();
    const id = call<{ KeyMetadata: { KeyId: string } }>(t, 'kms', 'create-key', { policy: consolePolicy('student'), description: 'reports', tags: [JSON.stringify([{ TagKey: 'Team', TagValue: 'data' }])] }).KeyMetadata.KeyId;
    call(t, 'kms', 'create-alias', { 'alias-name': 'alias/reports', 'target-key-id': id });
    expect(got(t, `/kms/keys/${id}`, 'tags')).toMatchObject({ Tags: [{ TagKey: 'Team', TagValue: 'data' }] });
    q(t, 'aws s3 mb s3://opsi-reports-1');
    call(t, 's3api', 'put-bucket-encryption', { bucket: 'opsi-reports-1', 'server-side-encryption-configuration': JSON.stringify({ Rules: [{ ApplyServerSideEncryptionByDefault: { SSEAlgorithm: 'aws:kms', KMSMasterKeyID: `arn:aws:kms:us-east-1:123456789012:alias/reports` }, BucketKeyEnabled: true }] }) });
    q(t, 'echo hi > a.txt; aws s3 cp a.txt s3://opsi-reports-1/');
    expect(q(t, 'aws s3api head-object --bucket opsi-reports-1 --key a.txt --query SSEKMSKeyId --output text')).toContain(id);
    expect(JSON.stringify(page(t, '/s3/buckets/opsi-reports-1').data.encryption)).toContain('alias/reports');

    const state = () => got<{ KeyMetadata: { KeyState: string } }>(t, '/kms/keys', `key:${id}`).KeyMetadata.KeyState;
    call(t, 'kms', 'enable-key-rotation', { 'key-id': id });
    expect(got(t, `/kms/keys/${id}`, 'rotation')).toMatchObject({ KeyRotationEnabled: true });
    call(t, 'kms', 'disable-key', { 'key-id': id });
    expect(state()).toBe('Disabled');
    expect(t.run('aws s3 cp s3://opsi-reports-1/a.txt b.txt').code).not.toBe(0);
    call(t, 'kms', 'schedule-key-deletion', { 'key-id': id, 'pending-window-in-days': '7' });
    expect(state()).toBe('PendingDeletion');
    call(t, 'kms', 'cancel-key-deletion', { 'key-id': id });
    expect(state()).toBe('Disabled');
    call(t, 'kms', 'schedule-key-deletion', { 'key-id': id, 'pending-window-in-days': '7' });
    t.run(`sleep ${8 * 86_400}`);
    signin(t); // the session was only good for 12 hours
    expect(got<{ Keys: unknown[] }>(t, '/kms/keys', 'keys').Keys).toEqual([]);
  });

  it('a user the policy names may let RDS use the key, because the grant is for an AWS service', () => {
    const t = lab();
    q(t, 'aws iam create-user --user-name dba');
    q(t, `aws iam put-user-policy --user-name dba --policy-name rds --policy-document '${JSON.stringify({ Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: ['rds:*', 'ec2:Describe*'], Resource: '*' }] })}'`);
    q(t, 'aws iam create-login-profile --user-name dba --password Dba-pass-123');
    const make = (user: string, alias: string) => {
      const id = call<{ KeyMetadata: { KeyId: string } }>(t, 'kms', 'create-key', { policy: consolePolicy(user) }).KeyMetadata.KeyId;
      call(t, 'kms', 'create-alias', { 'alias-name': `alias/${alias}`, 'target-key-id': id });
    };
    make('dba', 'db');
    make('student', 'other');
    signin(t, 'dba', 'Dba-pass-123');
    const db = (name: string, key: string) => send(t, 'rds', 'create-db-instance', { 'db-instance-identifier': name, engine: 'postgres', 'db-instance-class': 'db.t3.micro', 'allocated-storage': '20', 'master-username': 'postgres', 'master-user-password': 'Sh0p-db-pass', 'storage-encrypted': true, 'kms-key-id': `alias/${key}` });
    expect(failed(db('one', 'db'))).toBeUndefined();
    expect(failed(db('two', 'other'))).toContain('KMS key');
  });

  it('shows denied calls on every page instead of an empty list', () => {
    const t = lab();
    q(t, 'aws iam create-user --user-name viewer');
    q(t, 'aws iam create-login-profile --user-name viewer --password Viewer-pass-1');
    signin(t, 'viewer', 'Viewer-pass-1');
    for (const [path, key, action] of [['/route53/hosted-zones', 'zones', 'route53:ListHostedZones'], ['/route53/domains', 'domains', 'route53domains:ListDomains'], ['/acm/certificates', 'certificates', 'acm:ListCertificates'], ['/kms/keys', 'keys', 'kms:ListKeys']]) {
      const r = page(t, path).data[key];
      expect('error' in r ? r.error.message : `${path} is allowed`).toContain(action);
    }
  });

  it('builds every page for an administrator, from any Region', () => {
    const t = lab();
    apiCall(t.state, `${ORIGIN}/console/home`, 'POST', '/api/region', { region: 'eu-west-1' });
    for (const path of ['/route53/home', '/route53/hosted-zones', '/route53/hosted-zones/create', '/route53/domains', '/route53/domains/opsi-shop.com', '/acm/home', '/acm/certificates', '/acm/request', '/kms/home', '/kms/keys', '/kms/aws-keys', '/kms/create']) {
      const p = page(t, path);
      expect(p.page).not.toBe('unsupported');
      for (const [k, v] of Object.entries(p.data)) if ('error' in v) throw new Error(`${path} ${k}: ${v.error.message}`);
    }
    expect(page(t, '/route53/hosted-zones/Z0NOPE').data.zone).toMatchObject({ error: { code: 'NoSuchHostedZone' } });
    expect(page(t, '/kms/keys/nope').data.key).toMatchObject({ error: { code: 'NotFoundException' } });
    expect(page(t, '/acm/certificates/nope').data.certificate).toBeUndefined();
  });
});
