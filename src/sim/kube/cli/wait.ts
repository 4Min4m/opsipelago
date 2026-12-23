/** kubectl wait --for=condition=X | delete | jsonpath='{...}'=value: lets the cluster run until it holds. */
import { getObj, qualified } from '../cluster';
import { advance } from '../controllers';
import { deferWait } from '../extensions';
import type { J, KObj } from '../types';
import { groupResource, KCtx, KubectlError, listFor, namespaceOf, parseFlags, targets } from './common';

function goDurationMs(s: string): number | null {
  if (/^\d+$/.test(s)) return Number(s) * 1000;
  if (!/^(\d+(\.\d+)?(h|m|s|ms))+$/.test(s)) return null;
  const unit: Record<string, number> = { h: 3_600_000, m: 60_000, s: 1000, ms: 1 };
  let ms = 0;
  for (const [, n, u] of s.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)) ms += Number(n) * unit[u];
  return ms;
}

/** A jsonpath like `{.status.phase}` (dotted fields and [n] indexes). */
function jsonPath(o: J, expr: string): unknown {
  const path = expr.replace(/^\{|\}$/g, '').replace(/^\./, '');
  return path.split(/\.|\[(\d+)\]/).filter((p) => p !== undefined && p !== '').reduce((a: J, k) => a?.[k], o);
}

/** The test behind a `--for` text. */
export function waitTest(forSpec: string): (o: KObj | undefined) => boolean {
  const cond = /^condition=([^=]+)(?:=(.*))?$/.exec(forSpec);
  const jp = /^jsonpath=(.+?)=(.*)$/.exec(forSpec.replace(/^jsonpath='(.*)'$/, 'jsonpath=$1'));
  if (forSpec === 'delete') {
    return (o) => !o;
  } else if (cond) {
    const want = (cond[2] ?? 'true').toLowerCase();
    return (o) => !!o && (o.status?.conditions ?? []).some((c: J) => c.type.toLowerCase() === cond[1].toLowerCase() && String(c.status).toLowerCase() === want);
  } else if (jp) {
    return (o) => !!o && String(jsonPath(o, jp[1].replace(/^'|'$/g, '')) ?? '') === jp[2].replace(/^'|'$/g, '');
  } else throw new KubectlError(`error: unrecognized condition: "${forSpec}"`);
}

export function kubectlWait(k: KCtx, argv: string[]): number {
  const f = parseFlags('wait', argv, { value: ['for', 'timeout', 'l', 'selector', 'field-selector'], bool: ['all', 'local'], alias: { l: 'selector' } });
  const forSpec = f.flags.for;
  if (typeof forSpec !== 'string') throw new KubectlError('error: --for must be set');
  const timeoutMs = goDurationMs(typeof f.flags.timeout === 'string' ? f.flags.timeout : '30s');
  if (timeoutMs === null) throw new KubectlError(`error: invalid argument "${f.flags.timeout}" for "--timeout" flag: time: invalid duration "${f.flags.timeout}"`);
  const test = waitTest(forSpec);
  const ns = namespaceOf(k, f);
  // The objects to wait for: named ones, or everything matching -l / --all.
  const watched: { res: ReturnType<typeof targets>[number]['res']; name: string; ns: string }[] = [];
  for (const t of targets(f.args)) {
    if (t.names.length) for (const n of t.names) watched.push({ res: t.res, name: n, ns });
    else if (f.flags.selector || f.flags.all || f.flags['field-selector']) for (const o of listFor(k, t.res, f)) watched.push({ res: t.res, name: o.metadata.name, ns: o.metadata.namespace ?? ns });
    else throw new KubectlError('error: resource name may not be empty');
  }
  if (!f.args.length) throw new KubectlError('error: at least one resource is required');
  if (!watched.length) throw new KubectlError('error: no matching resources found');
  const get = (w: (typeof watched)[number]) => getObj(k.ks, w.res.kind, w.res.namespaced ? w.ns : undefined, w.name);
  if (forSpec !== 'delete') {
    const missing = watched.find((w) => !get(w));
    if (missing) throw new KubectlError(`Error from server (NotFound): ${groupResource(missing.res)} "${missing.name}" not found`);
  }
  let code = 0;
  let waited = 0;
  for (const w of watched) {
    if (!test(get(w)) && deferWait({ kind: 'wait', resource: w.res.kind, namespace: w.ns, name: w.name, for: forSpec, until: k.ctx.state.clock + timeoutMs })) continue;
    while (!test(get(w)) && waited < timeoutMs) {
      advance(k.ctx.state, 1000);
      waited += 1000;
    }
    if (test(get(w))) k.out(`${qualified(w.res.kind, w.name)} condition met\n`);
    else {
      k.err(`error: timed out waiting for the condition on ${w.res.plural}/${w.name}\n`);
      code = 1;
    }
  }
  return code;
}
