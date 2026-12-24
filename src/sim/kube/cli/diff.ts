/**
 * `kubectl diff -f FILE`: what `apply` would change, as `diff -u -N` between the live object and the
 * result of a server-side dry run. Exit 0: no differences, 1: differences, >1: kubectl failed.
 */
import { diffLines, unified } from '../../commands/linux/diff';
import { getObj, resourceFor, storedKind } from '../cluster';
import { admit, AdmissionError } from '../manifest';
import { clean, kyaml } from '../printers';
import type { J } from '../types';
import { authorize, KCtx, KubectlError, parseFlags } from './common';
import { kustomizeDocs, readManifests } from './workloads';

const stamp = (ms: number) => new Date(ms).toISOString().replace('T', ' ').replace(/\.\d+Z$/, '.000000000 +0000');

/** Seeded pseudo-random temp directory suffix (Go's os.MkdirTemp makes 9–10 digits). */
const tmpId = (seed: string) => String(Array.from(seed).reduce((h, ch) => (Math.imul(h, 31) + ch.charCodeAt(0)) >>> 0, 2166136261) % 4_000_000_000).padStart(9, '1');

/** What diff compares: the object without its status and the fields the server keeps for itself. */
function view(o: J | undefined): string {
  if (!o) return '';
  const c = clean(o);
  delete c.status;
  if (c.metadata) delete c.metadata.managedFields;
  return kyaml(c);
}

export function kubectlDiff(k: KCtx, argv: string[]): number {
  const f = parseFlags('diff', argv, { bool: ['R', 'recursive', 'server-side', 'force-conflicts', 'prune', 'show-managed-fields'], value: ['f', 'filename', 'k', 'kustomize', 'l', 'selector', 'field-manager', 'concurrency'], alias: { f: 'filename', R: 'recursive', k: 'kustomize', l: 'selector' } });
  if (!f.multi.filename?.length && !f.flags.kustomize) throw new KubectlError("error: must specify one of -f and -k\nSee 'kubectl diff -h' for help and examples");
  const docs = f.flags.kustomize ? kustomizeDocs(k, f.flags.kustomize as string) : readManifests(k, f.multi.filename ?? [], !!f.flags.recursive);
  const live = `/tmp/LIVE-${tmpId(`live${k.now}`)}`;
  const merged = `/tmp/MERGED-${tmpId(`merged${k.now}`)}`;
  let changed = false;
  // The dry run works on a copy of the cluster: nothing is written.
  const shadow = JSON.parse(JSON.stringify(k.ks));
  for (const { source, doc } of docs) {
    const res = typeof doc?.kind === 'string' ? resourceFor(storedKind(doc)) : undefined;
    if (!res || typeof doc.metadata?.name !== 'string') continue;
    const ns = res.namespaced ? (doc.metadata.namespace ?? (f.flags.namespace as string | undefined) ?? k.ks.namespace) : undefined;
    const name = doc.metadata.name;
    authorize(k, 'get', res, ns, name);
    const before = getObj(k.ks, res.kind, ns, name);
    let after: J;
    try {
      const r = admit(shadow, JSON.parse(JSON.stringify(doc)), k.now, { source, mode: 'apply', namespace: ns, lastApplied: true });
      after = r.obj;
    } catch (e) {
      if (e instanceof AdmissionError) {
        k.err(e.message.replace(/error when (creating|patching) /, 'error when ') + '\n');
        return 2;
      }
      throw e;
    }
    const a = view(before);
    const b = view(after);
    if (a === b) continue;
    changed = true;
    const group = res.apiVersion.includes('/') ? res.apiVersion.replace('/', '.') : res.apiVersion;
    const file = `${group}.${res.kind}.${ns ? `${ns}.` : ''}${name}`;
    k.out(`diff -u -N ${live}/${file} ${merged}/${file}\n`);
    k.out(`--- ${live}/${file}\t${stamp(k.now)}\n+++ ${merged}/${file}\t${stamp(k.now)}\n`);
    const lines = (t: string) => (t ? t.replace(/\n$/, '').split('\n') : []);
    k.out(unified(diffLines(lines(a), lines(b)), 3));
  }
  return changed ? 1 : 0;
}
