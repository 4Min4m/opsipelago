/**
 * Service-account tokens, as `kubectl create token` asks the TokenRequest API for them: short-lived JWTs bound
 * to the ServiceAccount's uid. The API server accepts one as a bearer token (`kubectl --token`, Headlamp's
 * login) until it expires or the ServiceAccount is deleted, and the request then runs as
 * `system:serviceaccount:<ns>:<name>` with that account's RBAC.
 */
import { getObj, suffix } from './cluster';
import { impersonate, type Identity } from './rbac';
import type { KObj, KubeState } from './types';
import { Vfs } from '../vfs/vfs';
import type { DirNode } from '../vfs/types';

export const DEFAULT_TOKEN_SECONDS = 3600;
/** The API server's --service-account-max-token-expiration on kubeadm/kind clusters is unset; 48 h is plenty. */
const MAX_TOKEN_SECONDS = 48 * 3600;
const MIN_TOKEN_SECONDS = 600;

const b64url = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

/** Parse kubectl's --duration ("10m", "1h30m", "3600s"); undefined when it is not a Go duration. */
export function parseGoDuration(s: string): number | undefined {
  if (!/^(\d+(\.\d+)?(h|m|s|ms))+$/.test(s)) return undefined;
  let total = 0;
  for (const [, n, , unit] of s.matchAll(/(\d+(\.\d+)?)(h|m|s|ms)/g)) total += Number(n) * { h: 3600, m: 60, s: 1, ms: 0.001 }[unit as 'h']!;
  return total;
}

export class TokenError extends Error {}

/** Issue a token for ServiceAccount `ns/name`; throws kubectl's error when the account does not exist. */
export function createToken(ks: KubeState, ns: string, name: string, now: number, seconds = DEFAULT_TOKEN_SECONDS): string {
  const sa = getObj(ks, 'ServiceAccount', ns, name);
  if (!sa) throw new TokenError(`error: failed to create token: serviceaccounts "${name}" not found`);
  if (seconds < MIN_TOKEN_SECONDS) throw new TokenError(`error: failed to create token: TokenRequest.authentication.k8s.io "${name}" is invalid: spec.expirationSeconds: Invalid value: ${Math.round(seconds)}: may not specify a duration less than 10 minutes`);
  ks.seq += 1;
  return issue(ks, sa, now, Math.min(seconds, MAX_TOKEN_SECONDS), String(ks.seq));
}

/** Sign a token for `sa`; `salt` makes its id and signature unique. */
function issue(ks: KubeState, sa: KObj, now: number, seconds: number, salt: string): string {
  const { name, namespace: ns = 'default' } = sa.metadata;
  const exp = Math.floor(now / 1000 + seconds);
  const iat = Math.floor(now / 1000);
  const payload = {
    aud: ['https://kubernetes.default.svc.cluster.local'],
    exp,
    iat,
    iss: 'https://kubernetes.default.svc.cluster.local',
    jti: `${suffix(`jti-${salt}`, 8)}-${suffix(`jti2-${salt}`, 4)}-${suffix(`jti3-${salt}`, 4)}`,
    'kubernetes.io': { namespace: ns, serviceaccount: { name, uid: sa.metadata.uid } },
    nbf: iat,
    sub: `system:serviceaccount:${ns}:${name}`,
  };
  const sig = Array.from({ length: 6 }, (_, i) => suffix(`sig-${salt}-${i}`, 43)).join('').slice(0, 342);
  const token = `${b64url({ alg: 'RS256', kid: suffix(`kid-${ks.currentContext}`, 43) })}.${b64url(payload)}.${sig}`;
  (ks.saTokens ??= {})[token] = { ns, name, uid: sa.metadata.uid, exp: exp * 1000 };
  return token;
}

/** Who a bearer token authenticates as, or undefined (unknown, expired, or its ServiceAccount is gone). */
export function tokenIdentity(ks: KubeState, token: string, now: number): Identity | undefined {
  const t = ks.saTokens?.[token.trim()];
  if (!t) return undefined;
  if (t.exp <= now) return undefined;
  const sa = getObj(ks, 'ServiceAccount', t.ns, t.name);
  if (!sa || sa.metadata.uid !== t.uid) return undefined;
  return impersonate(`system:serviceaccount:${t.ns}:${t.name}`, []);
}

/** The ServiceAccount behind a token (for messages), whether or not it is still valid. */
export function tokenOwner(ks: KubeState, token: string): { ns: string; name: string } | undefined {
  const t = ks.saTokens?.[token.trim()];
  return t ? { ns: t.ns, name: t.name } : undefined;
}

const SA_DIR = '/var/run/secrets/kubernetes.io/serviceaccount';

/**
 * The `kube-api-access` volume: token, namespace and CA in every container, unless the pod or its ServiceAccount
 * opts out with `automountServiceAccountToken: false`. Written when somebody looks inside the container, and
 * renewed then if the token has expired (the kubelet renews it in the background).
 */
export function mountApiAccess(ks: KubeState, pod: KObj, fs: DirNode, now: number): void {
  const ns = pod.metadata.namespace ?? 'default';
  const sa = getObj(ks, 'ServiceAccount', ns, pod.spec?.serviceAccountName ?? 'default');
  if (!sa || (pod.spec?.automountServiceAccountToken ?? sa.automountServiceAccountToken) === false) return;
  const vfs = new Vfs(fs, { name: 'root', groups: ['root'] });
  try {
    const path = `${SA_DIR}/token`;
    if (vfs.exists(path) && tokenIdentity(ks, vfs.readFile(path), now)) return;
    vfs.mkdir(SA_DIR, { parents: true });
    vfs.writeFile(path, issue(ks, sa, now, DEFAULT_TOKEN_SECONDS, `${pod.metadata.uid}-${now}`));
    vfs.writeFile(`${SA_DIR}/namespace`, ns);
    const body = Array.from({ length: 16 }, (_, i) => suffix(`ca-${ks.currentContext}-${i}`, 64)).join('\n');
    vfs.writeFile(`${SA_DIR}/ca.crt`, `-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----\n`);
  } catch {
    /* an image with something odd at /var/run */
  }
}
