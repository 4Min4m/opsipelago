/**
 * Kyverno `verifyImages` rules with cosign public keys: every container image that matches
 * `imageReferences` must carry a signature from one of the attestors' keys in the registry
 * (the cosign simulator's signatures, kept by digest). A verified image is pinned to its digest
 * (`mutateDigest`, on by default). Keyless signing, certificates, Notary and attestations are not simulated.
 */
import { fullImageRef } from '../forge';
import type { J, KubeState } from '../kube/types';
import { readPublic, resolve } from '../security/cosign';
import type { SimState } from '../state';
import { wildcard } from './pattern';

/** The machine whose registry a cluster pulls from: bound before each command and by the controller. */
const hosts = new WeakMap<KubeState, SimState>();

export function bindHost(host: SimState): void {
  if (host.kube) hosts.set(host.kube, host);
  for (const ks of Object.values(host.kubeClusters ?? {})) hosts.set(ks, host);
}

export const hostOf = (ks: KubeState | undefined): SimState | undefined => (ks ? hosts.get(ks) : undefined);

const notSim = (field: string, what: string) => `${field}: opsipelago: ${what} is not simulated`;

export function verifyImagesProblems(list: unknown, at: string): string[] {
  if (!Array.isArray(list)) return [`${at}: Invalid value: "object": must be a list`];
  const errs: string[] = [];
  list.forEach((v: J, i: number) => {
    const a = `${at}[${i}]`;
    if (v.type && v.type !== 'Cosign') errs.push(notSim(`${a}.type`, `${v.type} verification`));
    if (!Array.isArray(v.imageReferences) || !v.imageReferences.length) errs.push(`${a}.imageReferences: Required value: at least one image reference is required`);
    if (v.attestations) errs.push(notSim(`${a}.attestations`, 'verifyImages attestations (use cosign verify-attestation)'));
    if (v.failureAction !== undefined && !['Audit', 'Enforce'].includes(v.failureAction)) errs.push(`${a}.failureAction: Unsupported value: "${v.failureAction}": supported values: "Audit", "Enforce"`);
    if (!Array.isArray(v.attestors) || !v.attestors.length) errs.push(`${a}.attestors: Required value: at least one attestor is required`);
    (v.attestors ?? []).forEach((att: J, j: number) => {
      (att.entries ?? []).forEach((e: J, k: number) => {
        const ea = `${a}.attestors[${j}].entries[${k}]`;
        for (const x of ['keyless', 'certificates', 'attestor']) if (e[x]) errs.push(notSim(`${ea}.${x}`, `${x} attestors`));
        if (e.keys && !e.keys.publicKeys) errs.push(notSim(`${ea}.keys`, 'keys other than publicKeys'));
        if (e.keys?.publicKeys && !readPublic(String(e.keys.publicKeys).trim() + '\n')) errs.push(`${ea}.keys.publicKeys: Invalid value: "...": failed to decode PEM public key`);
      });
      if (!(att.entries ?? []).length) errs.push(`${a}.attestors[${j}].entries: Required value: at least one entry is required`);
    });
  });
  return errs;
}

/** The pod spec of a Pod, a pod controller or a CronJob. */
export function podSpecOf(obj: J): J | undefined {
  if (obj.kind === 'Pod') return obj.spec;
  if (obj.kind === 'CronJob') return obj.spec?.jobTemplate?.spec?.template?.spec;
  return obj.spec?.template?.spec;
}

const containersOf = (spec: J | undefined): J[] => [...(spec?.initContainers ?? []), ...(spec?.containers ?? [])];

const refMatches = (patterns: string[], image: string) => patterns.some((p) => wildcard(p, image) || wildcard(p, fullImageRef(image)));

export interface VerifyOutcome {
  result: 'pass' | 'fail' | 'skip';
  message: string;
  enforce: boolean;
  /** The object with verified images pinned to their digests, when that changed it. */
  patched?: J;
}

const keysOf = (att: J): string[] => (att.entries ?? []).map((e: J) => readPublic(String(e.keys?.publicKeys ?? '').trim() + '\n')).filter(Boolean) as string[];

/** Verify one image against one verifyImages entry: an error message, or the digest it was signed at. */
function verifyOne(host: SimState | undefined, image: string, v: J): { digest: string } | string {
  const attestors: J[] = v.attestors ?? [];
  if (!host) return '.attestors[0].entries[0].keys: no signatures found';
  const img = resolve(host, image);
  if (typeof img === 'string') return `.attestors[0].entries[0].keys: ${img}`;
  const sigs = host.registry?.signatures?.[`${img.repo}@sha256:${img.digest}`] ?? [];
  for (const [i, att] of attestors.entries()) {
    const keys = keysOf(att);
    const need = att.count ?? keys.length;
    const ok = keys.filter((k) => sigs.some((s) => s.keyId === k)).length;
    if (ok < Math.min(need, keys.length) || !keys.length) {
      const why = sigs.length ? 'no matching signatures: invalid signature when validating ASN.1 encoded signature' : 'no signatures found';
      return `.attestors[${i}].entries[0].keys: ${why}`;
    }
  }
  return { digest: img.digest };
}

/** Run a rule's verifyImages entries over the object's containers. */
export function verifyRule(rule: J, obj: J, host: SimState | undefined, defaultAction: 'Enforce' | 'Audit'): VerifyOutcome {
  const spec = podSpecOf(obj);
  let patched: J | undefined;
  let checked = 0;
  let enforce = false;
  const passed: string[] = [];
  for (const v of rule.verifyImages as J[]) {
    const action = v.failureAction ?? defaultAction;
    for (const [idx, c] of containersOf(spec).entries()) {
      const image: string = c.image ?? '';
      if (!refMatches(v.imageReferences ?? [], image) || refMatches(v.skipImageReferences ?? [], image)) continue;
      checked++;
      if (action === 'Enforce') enforce = true;
      const r = verifyOne(host, image, v);
      if (typeof r === 'string') return { result: 'fail', message: `failed to verify image ${image}: ${r}`, enforce: action === 'Enforce' };
      const hasDigest = image.includes('@');
      if (!hasDigest && v.mutateDigest === false && v.verifyDigest !== false) return { result: 'fail', message: `missing digest for ${image}`, enforce: action === 'Enforce' };
      passed.push(image);
      if (!hasDigest && v.mutateDigest !== false) {
        patched ??= structuredClone(obj);
        const ps = podSpecOf(patched)!;
        containersOf(ps)[idx].image = `${image}@sha256:${r.digest}`;
      }
    }
  }
  if (!checked) return { result: 'skip', message: 'image verified', enforce };
  return { result: 'pass', message: `verified image signatures for ${passed.join(', ')}`, enforce, ...(patched ? { patched } : {}) };
}
