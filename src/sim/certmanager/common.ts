/** Shared bits of the cert-manager simulator: conditions, ids, secrets, durations. */
import { iso } from '../kube/cluster';
import type { J, KObj } from '../kube/types';

export const CM_VERSION = 'v1.16.2';
export const CM_NS = 'cert-manager';
export const GROUP = 'cert-manager.io';
export const ACME_GROUP = 'acme.cert-manager.io';

export function condition(o: KObj, type: string): J | undefined {
  return (o.status?.conditions ?? []).find((c: J) => c.type === type);
}

export const isTrue = (o: KObj, type: string) => condition(o, type)?.status === 'True';

/** Set a condition; the transition time only moves when the status changes. */
export function setCondition(o: KObj, now: number, type: string, status: 'True' | 'False' | 'Unknown', reason: string, message = ''): void {
  o.status ??= {};
  const list: J[] = (o.status.conditions ??= []);
  const old = list.find((c) => c.type === type);
  const next = { type, status, reason, message, lastTransitionTime: old && old.status === status ? old.lastTransitionTime : iso(now), observedGeneration: o.metadata.generation ?? 1 };
  if (old) Object.assign(old, next);
  else list.push(next);
}

export function removeCondition(o: KObj, type: string): void {
  if (o.status?.conditions) o.status.conditions = o.status.conditions.filter((c: J) => c.type !== type);
}

/** A stable 32-bit hash, as decimal (cert-manager names orders `<request>-<hash>`). */
export { hash32, hexId } from '../security/acmeca';
import { hash32 } from '../security/acmeca';

/** Five lowercase letters/digits, like generated name suffixes. */
export function suffix(seed: string): string {
  const abc = 'bcdfghjklmnpqrstvwxz2456789';
  let h = hash32(seed);
  let s = '';
  for (let i = 0; i < 5; i++) {
    s += abc[h % abc.length];
    h = Math.floor(h / abc.length) + hash32(seed + i);
  }
  return s;
}

export const b64 = (s: string) => btoa(unescape(encodeURIComponent(s)));
export function unb64(s: string | undefined): string {
  try {
    return s ? decodeURIComponent(escape(atob(s))) : '';
  } catch {
    return '';
  }
}

/** Go durations as cert-manager accepts them ("2160h", "720h0m0s", "90m"); null when invalid. */
export function duration(s: unknown): number | null {
  if (typeof s !== 'string' || !/^(\d+(\.\d+)?(h|m|s|ms))+$/.test(s)) return null;
  const unit: Record<string, number> = { h: 3_600_000, m: 60_000, s: 1000, ms: 1 };
  let ms = 0;
  for (const [, n, , u] of s.matchAll(/(\d+(?:\.(\d+))?)(ms|h|m|s)/g)) ms += Number(n) * unit[u];
  return ms;
}

export const DEFAULT_DURATION = 90 * 86_400_000;

/** The issuer a Certificate or CertificateRequest refers to ("Issuer" by default). */
export function issuerRefOf(o: KObj): { name: string; kind: 'Issuer' | 'ClusterIssuer' } {
  const ref = o.spec?.issuerRef ?? {};
  return { name: ref.name ?? '', kind: ref.kind === 'ClusterIssuer' ? 'ClusterIssuer' : 'Issuer' };
}
