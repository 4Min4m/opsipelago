/**
 * The simulated Let's Encrypt certificate authorities (production and staging), shared by cert-manager
 * (kube pack) and certbot (ops pack). Leaf certificates are always 90 days and name the intermediate as
 * their issuer; the chain anchors in ISRG Root X1 (production) or the staging root, which no trust store has.
 */
import { makeCert, pem, type Name } from './tls';

export function hash32(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h;
}

/** Hex characters from a seed: key ids and serial numbers. */
export function hexId(seed: string, len = 40): string {
  let out = '';
  for (let i = 0; out.length < len; i++) out += hash32(`${seed}#${i}`).toString(16).padStart(8, '0');
  return out.slice(0, len);
}

export const LE_PROD = 'https://acme-v02.api.letsencrypt.org/directory';
export const LE_STAGING = 'https://acme-staging-v02.api.letsencrypt.org/directory';

export interface AcmeCa {
  root: Name;
  rootKey: string;
  /** The intermediate that signs leaf certificates (shown as their issuer). */
  intermediate: Name;
  acct: string;
}

const ACME_CAS: Record<string, AcmeCa> = {
  [LE_PROD]: { root: { C: 'US', O: 'Internet Security Research Group', CN: 'ISRG Root X1' }, rootKey: hexId('isrg-root-x1'), intermediate: { C: 'US', O: "Let's Encrypt", CN: 'R11' }, acct: 'https://acme-v02.api.letsencrypt.org/acme/acct/' },
  [LE_STAGING]: { root: { C: 'US', O: '(STAGING) Internet Security Research Group', CN: '(STAGING) Pretend Pear X1' }, rootKey: hexId('staging-pretend-pear'), intermediate: { C: 'US', O: "(STAGING) Let's Encrypt", CN: '(STAGING) Riddling Rhubarb R12' }, acct: 'https://acme-staging-v02.api.letsencrypt.org/acme/acct/' },
};

export const acmeCa = (server: string): AcmeCa | undefined => ACME_CAS[server];

/** The ISRG Root X1 certificate as every distribution's trust store carries it. */
export function isrgRootPem(now: number): string {
  const ca = ACME_CAS[LE_PROD];
  return pem('cert', makeCert({ subject: ca.root, days: 7300, from: now - 3000 * 86_400_000, keyId: ca.rootKey, isCA: true, serial: hexId('isrg-serial') }));
}

/** The intermediate certificate (chain.pem): signed by the root, valid for years. */
export function intermediatePem(server: string, now: number): string {
  const ca = ACME_CAS[server];
  return pem('cert', makeCert({ subject: ca.intermediate, issuer: ca.root, days: 1095, from: now - 300 * 86_400_000, keyId: hexId(`${ca.intermediate.CN}-key`), issuerKeyId: ca.rootKey, isCA: true, serial: hexId(`${server}/intermediate`, 32) }));
}

/** What the ACME CA hands out once the order is valid (always 90 days, whatever was asked). */
export function signAcme(server: string, req: { dnsNames: string[]; keyId: string; commonName?: string }, now: number): string {
  const ca = ACME_CAS[server];
  return pem('cert', makeCert({ subject: { CN: req.dnsNames[0] ?? req.commonName }, issuer: ca.intermediate, sans: req.dnsNames, days: 90, from: now - 3_600_000, keyId: req.keyId, issuerKeyId: ca.rootKey, serial: hexId(`${server}/${req.keyId}/${now}`, 36) }));
}
