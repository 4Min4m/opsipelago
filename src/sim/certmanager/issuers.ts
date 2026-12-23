/** Issuers and ClusterIssuers: readiness, and signing with selfSigned, CA and (simulated) ACME CAs. */
import { emit, getObj, listObjs, putObj } from '../kube/cluster';
import { admit } from '../kube/manifest';
import type { KObj, KubeState } from '../kube/types';
import { keyPem, makeCert, pem, unpem, type Cert, type Name } from '../security/tls';
import { acmeCa } from '../security/acmeca';
import { b64, CM_NS, hexId, issuerRefOf, isTrue, setCondition, unb64 } from './common';

export { acmeCa, isrgRootPem, LE_PROD, LE_STAGING } from '../security/acmeca';

/** The namespace an issuer reads Secrets from: its own, or cert-manager's for ClusterIssuers. */
export const secretNs = (issuer: KObj) => (issuer.kind === 'ClusterIssuer' ? CM_NS : issuer.metadata.namespace!);

export function findIssuer(ks: KubeState, o: KObj): KObj | undefined {
  const ref = issuerRefOf(o);
  return ref.kind === 'ClusterIssuer' ? getObj(ks, 'ClusterIssuer', undefined, ref.name) : getObj(ks, 'Issuer', o.metadata.namespace, ref.name);
}

type Pair = { cert: Cert; certPem: string; keyId: string };

function caPair(ks: KubeState, issuer: KObj): Pair | { error: string } {
  const name = issuer.spec.ca.secretName;
  const s = getObj(ks, 'Secret', secretNs(issuer), name);
  if (!s) return { error: `Error getting keypair for CA issuer: secrets "${name}" not found` };
  const certPem = unb64(s.data?.['tls.crt']);
  const cert = unpem<Cert>('cert', certPem)[0];
  const key = unpem<{ keyId: string }>('key', unb64(s.data?.['tls.key']))[0];
  if (!cert || !key) return { error: 'Error getting keypair for CA issuer: tls: failed to find any PEM data in certificate input' };
  if (cert.keyId !== key.keyId) return { error: 'Error getting keypair for CA issuer: tls: private key does not match public key' };
  return { cert, certPem, keyId: key.keyId };
}

/** Bring every issuer's Ready condition up to date. */
export function issuerController(ks: KubeState, now: number): void {
  for (const issuer of [...listObjs(ks, 'Issuer'), ...listObjs(ks, 'ClusterIssuer')]) {
    const s = issuer.spec;
    const was = isTrue(issuer, 'Ready');
    if (s.selfSigned) setCondition(issuer, now, 'Ready', 'True', 'IsReady', '');
    else if (s.ca) {
      const p = caPair(ks, issuer);
      if ('error' in p) setCondition(issuer, now, 'Ready', 'False', 'ErrGetKeyPair', p.error);
      else setCondition(issuer, now, 'Ready', 'True', 'KeyPairVerified', 'Signing CA verified');
    } else if (s.acme) {
      const ca = acmeCa(s.acme.server);
      if (!ca) {
        const host = /^https?:\/\/([^/:]+)/.exec(s.acme.server)?.[1] ?? s.acme.server;
        setCondition(issuer, now, 'Ready', 'False', 'ErrRegisterACMEAccount', `Failed to register ACME account: Get "${s.acme.server}": dial tcp: lookup ${host} on 10.96.0.10:53: no such host`);
      } else {
        const keyName = s.acme.privateKeySecretRef.name;
        if (!getObj(ks, 'Secret', secretNs(issuer), keyName)) {
          const r = admit(ks, { apiVersion: 'v1', kind: 'Secret', metadata: { name: keyName, namespace: secretNs(issuer) }, type: 'Opaque', data: { 'tls.key': b64(keyPem(hexId(`acct/${issuer.metadata.uid}`))) } }, now, { source: 'cert-manager', mode: 'create' });
          putObj(ks, r.obj);
        }
        issuer.status.acme = { uri: ca.acct + String(100000000 + (Number.parseInt(hexId(issuer.metadata.uid ?? '', 7), 16) % 900000000)), ...(s.acme.email ? { lastRegisteredEmail: s.acme.email } : {}), lastPrivateKeyHash: b64(hexId(keyName, 32)).slice(0, 43) + '=' };
        setCondition(issuer, now, 'Ready', 'True', 'ACMEAccountRegistered', 'The ACME account was registered with the ACME server');
      }
    }
    const ok = isTrue(issuer, 'Ready');
    if (ok !== was) {
      const c = issuer.status.conditions.find((x: { type: string }) => x.type === 'Ready');
      emit(ks, now, issuer, ok ? 'Normal' : 'Warning', c.reason, c.message || 'Issuer is ready', 'cert-manager-issuers');
    }
  }
}

export interface Request {
  commonName?: string;
  dnsNames: string[];
  keyId: string;
  isCA: boolean;
  durationMs: number;
}

/** Sign a request with a non-ACME issuer: the leaf certificate and the CA for ca.crt. */
export function signDirect(ks: KubeState, issuer: KObj, req: Request, now: number): { cert: string; ca: string } | { error: string } {
  const subject: Name = req.commonName ? { CN: req.commonName } : {};
  const days = req.durationMs / 86_400_000;
  const serial = hexId(`${req.keyId}/${now}`);
  if (issuer.spec.selfSigned) {
    const cert = pem('cert', makeCert({ subject, sans: req.dnsNames, days, from: now, keyId: req.keyId, isCA: req.isCA, serial }));
    return { cert, ca: cert };
  }
  const p = caPair(ks, issuer);
  if ('error' in p) return p;
  return { cert: pem('cert', makeCert({ subject, issuer: p.cert.subject, sans: req.dnsNames, days, from: now, keyId: req.keyId, issuerKeyId: p.cert.keyId, isCA: req.isCA, serial })), ca: p.certPem };
}

export { signAcme } from '../security/acmeca';
