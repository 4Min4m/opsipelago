/**
 * AWS Certificate Manager: public certificates validated by DNS. A certificate stays PENDING_VALIDATION until
 * the CNAME of each of its names is visible in public DNS, is then issued by Amazon's CA, and is renewed on
 * its own as long as those CNAMEs stay and a load balancer uses it. Certificates live in one Region.
 */
import { dnsLookup } from '../netsim/resolve';
import { hexId as seedHex } from '../security/acmeca';
import { makeCert, pem, type Name } from '../security/tls';
import type { SimState } from '../state';
import { authorize, AwsError, type Caller } from './api';
import { uuidOf } from './ids';
import { registerAwsStep } from './steps';
import type { AwsState, Tags } from './types';

export type CertStatus = 'PENDING_VALIDATION' | 'ISSUED' | 'VALIDATION_TIMED_OUT' | 'EXPIRED';

export interface Validation {
  domain: string;
  /** The CNAME to create: name and value, without trailing dots. */
  name: string;
  value: string;
}

export interface Certificate {
  arn: string;
  domain: string;
  /** Every name, the main one first. */
  names: string[];
  validations: Validation[];
  created: number;
  region: string;
  tags: Tags;
  /** Since when every validation record was visible (the CA checks again a little later). */
  seen?: number;
  issued?: number;
  notAfter?: number;
  /** What a TLS server presents. */
  pem?: string;
}

export interface AcmState {
  certs: Certificate[];
}

const bare = (n: string) => n.trim().replace(/\.$/, '').toLowerCase();
const DAY = 86_400_000;
/** ACM gives up on a certificate nobody validated after 72 hours. */
const GIVE_UP_MS = 72 * 3_600_000;
const ISSUE_MS = 30_000;
/** Public certificates are valid for 198 days; ACM renews 45 days before the end. */
export const CERT_DAYS = 198;
const RENEW_DAYS = 45;

export const acmOf = (aws: AwsState): AcmState => (aws.acm ??= { certs: [] });

// ------------------------------------------------------------------ the CA

const ROOT: Name = { C: 'US', O: 'Amazon', CN: 'Amazon Root CA 1' };
const INTERMEDIATE: Name = { C: 'US', O: 'Amazon', CN: 'Amazon RSA 2048 M02' };
const ROOT_KEY = seedHex('amazon-root-ca-1');

/** Amazon Root CA 1, which every trust store carries: passed along when a client verifies an ACM certificate. */
export const amazonRootPem = (now: number): string => pem('cert', makeCert({ subject: ROOT, days: 7300, from: now - 3000 * DAY, keyId: ROOT_KEY, isCA: true, serial: seedHex('amazon-root-serial') }));

function issue(cert: Certificate, now: number): void {
  cert.issued ??= now;
  cert.notAfter = now + CERT_DAYS * DAY;
  cert.pem = pem('cert', makeCert({ subject: { CN: cert.domain }, issuer: INTERMEDIATE, sans: cert.names, days: CERT_DAYS, from: now, keyId: seedHex(cert.arn), issuerKeyId: ROOT_KEY, serial: seedHex(`${cert.arn}/${now}`, 32) }));
}

// ------------------------------------------------------------------ status

export function certStatus(cert: Certificate, now: number): CertStatus {
  if (cert.notAfter !== undefined) return now > cert.notAfter ? 'EXPIRED' : 'ISSUED';
  return now - cert.created > GIVE_UP_MS ? 'VALIDATION_TIMED_OUT' : 'PENDING_VALIDATION';
}

const visible = (world: SimState, v: Validation) => !!dnsLookup(world, v.name, 'CNAME')?.answers.some((r) => bare(r.value) === v.value);
export const validated = (world: SimState, cert: Certificate) => cert.validations.every((v) => visible(world, v));

export const usersOf = (aws: AwsState, arn: string): string[] => [...new Set((aws.elb?.listeners ?? []).filter((l) => l.certificates?.includes(arn)).map((l) => l.lbArn))];

/** Issue what is validated by now and renew what is about to expire. */
export function settleAcm(world: SimState, aws: AwsState): void {
  const now = world.clock;
  for (const cert of aws.acm?.certs ?? []) {
    const st = certStatus(cert, now);
    if (st === 'PENDING_VALIDATION') {
      if (!validated(world, cert)) cert.seen = undefined;
      else if (now - (cert.seen ??= now) >= ISSUE_MS) issue(cert, now);
    } else if (st === 'ISSUED' && cert.notAfter! - now < RENEW_DAYS * DAY && usersOf(aws, cert.arn).length && validated(world, cert)) issue(cert, now);
  }
}

registerAwsStep({ active: (aws) => !!aws.acm?.certs.length, run: settleAcm });

// ------------------------------------------------------------------ operations

/** The validation CNAME depends only on the account and the name (a wildcard shares its parent's). */
function validationFor(aws: AwsState, domain: string): Validation {
  const base = domain.replace(/^\*\./, '');
  const h = seedHex(`acm/${aws.account}/${base}`, 80);
  return { domain, name: `_${h.slice(0, 32)}.${base}`, value: `_${h.slice(32, 64)}.${h.slice(64, 74).replace(/\d/g, (d) => 'ghjkmnpqrs'[Number(d)])}.acm-validations.aws` };
}

export function requestCertificate(c: Caller, domain: string, sans: string[] = [], o: { method?: string; tags?: Tags } = {}): Certificate {
  const op = 'RequestCertificate';
  authorize(c, 'acm:RequestCertificate', op);
  if ((o.method ?? 'DNS') !== 'DNS') throw new AwsError('ValidationException', `opsipelago: ${o.method} validation is not simulated (use --validation-method DNS)`, op);
  const names = [...new Set([domain, ...sans].map(bare))];
  const bad = names.find((n) => !/^(\*\.)?(([a-z0-9]|[a-z0-9][a-z0-9-]*[a-z0-9])\.)+[a-z][a-z0-9-]*$/.test(n));
  if (bad !== undefined) throw new AwsError('ValidationException', `1 validation error detected: Value '${bad}' at 'domainName' failed to satisfy constraint: Member must satisfy regular expression pattern: (\\*\\.)?(((?!-)[A-Za-z0-9-]{0,62}[A-Za-z0-9])\\.)+((?!-)[A-Za-z0-9-]{1,62}[A-Za-z0-9])`, op);
  const cert: Certificate = { arn: `arn:aws:acm:${c.region}:${c.aws.account}:certificate/${uuidOf(c.aws, 'certificate')}`, domain: names[0], names, validations: names.map((n) => validationFor(c.aws, n)), created: c.state.clock, region: c.region, tags: o.tags ?? {} };
  acmOf(c.aws).certs.push(cert);
  return cert;
}

export function certOf(c: Caller, arn: string, op: string): Certificate {
  if (!/^arn:aws:acm:[\w-]+:\d{12}:certificate\/[\w-]+$/.test(arn)) throw new AwsError('ValidationException', `1 validation error detected: Value '${arn}' at 'certificateArn' failed to satisfy constraint: Member must satisfy regular expression pattern: arn:[\\w+=/,.@-]+:acm:[\\w+=/,.@-]*:[0-9]+:[\\w+=,.@-]+(/[\\w+=,.@-]+)*`, op);
  settleAcm(c.state, c.aws);
  const cert = acmOf(c.aws).certs.find((x) => x.arn === arn && x.region === c.region);
  if (!cert) throw new AwsError('ResourceNotFoundException', `Could not find certificate ${arn}.`, op);
  return cert;
}

export function deleteCertificate(c: Caller, arn: string): void {
  const op = 'DeleteCertificate';
  authorize(c, 'acm:DeleteCertificate', op, arn);
  const cert = certOf(c, arn, op);
  if (usersOf(c.aws, arn).length) throw new AwsError('ResourceInUseException', `Certificate ${arn} in account ${c.aws.account} is in use.`, op);
  const a = acmOf(c.aws);
  a.certs = a.certs.filter((x) => x !== cert);
}

// ------------------------------------------------------------------ API shapes

const at = (ms: number) => new Date(ms).toISOString().replace('Z', '000+00:00');

export function certShape(world: SimState, aws: AwsState, cert: Certificate) {
  const now = world.clock;
  const status = certStatus(cert, now);
  return {
    CertificateArn: cert.arn,
    DomainName: cert.domain,
    SubjectAlternativeNames: [...cert.names],
    DomainValidationOptions: cert.validations.map((v) => ({
      DomainName: v.domain,
      ValidationDomain: v.domain,
      ValidationStatus: cert.issued !== undefined ? 'SUCCESS' : status === 'VALIDATION_TIMED_OUT' ? 'FAILED' : cert.seen !== undefined || visible(world, v) ? 'SUCCESS' : 'PENDING_VALIDATION',
      ResourceRecord: { Name: `${v.name}.`, Type: 'CNAME', Value: `${v.value}.` },
      ValidationMethod: 'DNS',
    })),
    Subject: `CN=${cert.domain}`,
    ...(cert.issued !== undefined ? { Issuer: 'Amazon' } : {}),
    CreatedAt: at(cert.created),
    ...(cert.issued !== undefined ? { IssuedAt: at(cert.issued) } : {}),
    Status: status,
    ...(cert.notAfter !== undefined ? { NotBefore: at(cert.notAfter - CERT_DAYS * DAY), NotAfter: at(cert.notAfter) } : {}),
    KeyAlgorithm: 'RSA-2048',
    SignatureAlgorithm: 'SHA256WITHRSA',
    InUseBy: usersOf(aws, cert.arn),
    Type: 'AMAZON_ISSUED',
    RenewalEligibility: cert.issued !== undefined && usersOf(aws, cert.arn).length ? 'ELIGIBLE' : 'INELIGIBLE',
    Options: { CertificateTransparencyLoggingPreference: 'ENABLED' },
  };
}

export function certSummary(world: SimState, aws: AwsState, cert: Certificate) {
  const s = certShape(world, aws, cert);
  return { CertificateArn: s.CertificateArn, DomainName: s.DomainName, SubjectAlternativeNameSummaries: s.SubjectAlternativeNames, HasAdditionalSubjectAlternativeNames: false, Status: s.Status, Type: s.Type, KeyAlgorithm: s.KeyAlgorithm, InUse: s.InUseBy.length > 0, RenewalEligibility: s.RenewalEligibility, CreatedAt: s.CreatedAt, ...(cert.notAfter !== undefined ? { NotBefore: s.NotBefore, NotAfter: s.NotAfter, IssuedAt: s.IssuedAt } : {}) };
}
