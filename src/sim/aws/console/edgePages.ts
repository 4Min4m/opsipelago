/**
 * Page data for names, certificates and keys: Route 53 (hosted zones, records, registered domains), Certificate
 * Manager and KMS. Used by `pages.ts` like `appPages.ts`.
 */
import { ALB_ZONES } from '../elb';
import { RECORD_TYPES } from '../route53';
import type { PageData } from './appPages';

const rows = <T>(d: PageData, key: string, list: string): T[] => (d.ok(key)?.[list] as T[] | undefined) ?? [];
/** Route 53 is global; its registrar API answers in us-east-1 only. */
const GLOBAL = 'us-east-1';

/** /route53/home, /route53/hosted-zones[/create|/<id>[/create-record]], /route53/domains[/<name>]. */
export function route53Page(d: PageData, view: string, id: string): void {
  if (view === 'domains') {
    d.call('domains', 'route53domains', 'list-domains', {}, GLOBAL);
    if (id) d.call('domain', 'route53domains', 'get-domain-detail', { 'domain-name': id }, GLOBAL);
    return;
  }
  if (view === 'hosted-zones' && id) {
    if (id === 'create') return;
    const [zone] = id.split('/');
    d.call('zone', 'route53', 'get-hosted-zone', { id: zone });
    if (!d.ok('zone')) return;
    d.call('records', 'route53', 'list-resource-record-sets', { 'hosted-zone-id': zone });
    // Alias targets: the record form offers the load balancers of the Region chosen in it.
    for (const region of Object.keys(ALB_ZONES)) d.call(`loadBalancers:${region}`, 'elbv2', 'describe-load-balancers', {}, region);
    d.extra.recordTypes = RECORD_TYPES;
    d.extra.aliasRegions = Object.keys(ALB_ZONES);
    return;
  }
  d.call('zones', 'route53', 'list-hosted-zones');
  if (view === 'home') d.call('domains', 'route53domains', 'list-domains', {}, GLOBAL);
}

/** /acm/certificates (also /acm/home), /acm/request, /acm/certificates/<uuid>. */
export function acmPage(d: PageData, view: string, id: string): void {
  if (view === 'request') return;
  d.call('certificates', 'acm', 'list-certificates');
  if (!id) return;
  const arn = rows<{ CertificateArn: string }>(d, 'certificates', 'CertificateSummaryList').find((c) => c.CertificateArn.endsWith(`/${id}`))?.CertificateArn;
  if (!arn) return;
  d.call('certificate', 'acm', 'describe-certificate', { 'certificate-arn': arn });
  // "Create records in Route 53" needs the zone of each name, and whether the record is there already.
  d.call('zones', 'route53', 'list-hosted-zones');
  const names = ((d.ok('certificate')?.Certificate as { SubjectAlternativeNames?: string[] } | undefined)?.SubjectAlternativeNames ?? []).map((n) => `${n.replace(/^\*\./, '')}.`);
  for (const z of rows<{ Id: string; Name: string }>(d, 'zones', 'HostedZones')) if (names.some((n) => n === z.Name || n.endsWith(`.${z.Name}`))) d.call(`records:${z.Id}`, 'route53', 'list-resource-record-sets', { 'hosted-zone-id': z.Id });
}

/** /kms/keys (also /kms/home), /kms/aws-keys, /kms/create, /kms/keys/<key id>. */
export function kmsPage(d: PageData, view: string, id: string): void {
  d.call('aliases', 'kms', 'list-aliases');
  if (view === 'create' || id) {
    d.call('users', 'iam', 'list-users');
    d.call('roles', 'iam', 'list-roles');
  }
  if (view === 'create') return;
  if (id) {
    const key = { 'key-id': id };
    d.call('key', 'kms', 'describe-key', key);
    if (!d.ok('key')) return;
    d.call('policy', 'kms', 'get-key-policy', key);
    d.call('rotation', 'kms', 'get-key-rotation-status', key);
    d.call('tags', 'kms', 'list-resource-tags', key);
    return;
  }
  d.call('keys', 'kms', 'list-keys');
  for (const k of rows<{ KeyId: string }>(d, 'keys', 'Keys')) d.call(`key:${k.KeyId}`, 'kms', 'describe-key', { 'key-id': k.KeyId });
}
