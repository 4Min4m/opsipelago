/**
 * Kyverno's overlay patterns: `validate.pattern` (with the anchors `(key)`, `=(key)`, `^(key)`, `X(key)`,
 * `<(key)`) and `mutate.patchStrategicMerge` (with `+(key)` and conditions), and the value operators
 * (`*`, `?`, `!`, `|`, `&`, `>`, `<`, `>=`, `<=` on numbers and quantities).
 */
import type { J } from '../kube/types';

export type Anchor = 'condition' | 'equality' | 'existence' | 'negation' | 'global' | 'add' | null;

/** Split a pattern key into its anchor and the field name. */
export function anchorOf(key: string): { anchor: Anchor; name: string } {
  const m = /^([=^X<+]?)\((.+)\)$/.exec(key);
  if (!m) return { anchor: null, name: key };
  const anchor: Anchor = ({ '': 'condition', '=': 'equality', '^': 'existence', X: 'negation', '<': 'global', '+': 'add' } as const)[m[1] as '' | '=' | '^' | 'X' | '<' | '+'];
  return { anchor, name: m[2] };
}

const isObj = (v: unknown): v is Record<string, J> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Shell-style wildcards: `*` any run, `?` one character. */
export function wildcard(pattern: string, s: string): boolean {
  const re = new RegExp('^' + pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 's');
  return re.test(s);
}

const UNITS: Record<string, number> = { '': 1, m: 1e-3, k: 1e3, M: 1e6, G: 1e9, T: 1e12, Ki: 1024, Mi: 1024 ** 2, Gi: 1024 ** 3, Ti: 1024 ** 4 };

/** A number, a Kubernetes quantity (512Mi, 250m) or a duration (30s, 1h); undefined otherwise. */
export function quantity(v: unknown): number | undefined {
  if (typeof v === 'number') return v;
  if (typeof v !== 'string') return undefined;
  const q = /^(-?\d+(?:\.\d+)?)(m|k|M|G|T|Ki|Mi|Gi|Ti)?$/.exec(v.trim());
  if (q) return Number(q[1]) * UNITS[q[2] ?? ''];
  const d = /^(\d+(?:\.\d+)?)(ms|s|m|h)$/.exec(v.trim());
  if (d) return Number(d[1]) * { ms: 0.001, s: 1, m: 60, h: 3600 }[d[2] as 'ms']!;
  return undefined;
}

function one(p: string, value: unknown): boolean {
  const op = /^(>=|<=|>|<|!)?(.*)$/s.exec(p)!;
  const rest = op[2];
  if (op[1] && op[1] !== '!') {
    const a = quantity(value);
    const b = quantity(rest);
    if (a === undefined || b === undefined) return false;
    return op[1] === '>' ? a > b : op[1] === '<' ? a < b : op[1] === '>=' ? a >= b : a <= b;
  }
  const s = value === undefined || value === null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  let hit: boolean;
  if (rest.includes('*') || rest.includes('?')) hit = wildcard(rest, s);
  else {
    const a = quantity(rest);
    const b = quantity(value);
    hit = s === rest || (a !== undefined && b !== undefined && a === b);
  }
  return op[1] === '!' ? !hit : hit;
}

/** Does a scalar resource value match a scalar pattern value? */
export function valueMatches(pattern: unknown, value: unknown): boolean {
  if (typeof pattern === 'string') return pattern.split('|').some((alt) => alt.split('&').every((p) => one(p.trim(), value)));
  if (typeof pattern === 'number') return quantity(value) === pattern;
  if (typeof pattern === 'boolean') return value === pattern;
  if (pattern === null) return value === null || value === undefined;
  return false;
}

export type Outcome = { ok: true } | { skip: true; global?: boolean } | { fail: string };

const OK: Outcome = { ok: true };

/** Check `res` against a validate pattern; `path` is Kyverno's JSON path ("/spec/containers/0/image/"). */
export function checkPattern(pattern: unknown, res: unknown, path = '/'): Outcome {
  if (Array.isArray(pattern)) return checkArray(pattern, res, path);
  if (isObj(pattern)) return checkMap(pattern, res, path);
  return valueMatches(pattern, res) ? OK : { fail: path };
}

function checkArray(pattern: unknown[], res: unknown, path: string): Outcome {
  if (!Array.isArray(res)) return { fail: path };
  if (!pattern.length) return OK;
  const p = pattern[0];
  if (!isObj(p) && !Array.isArray(p)) {
    // A list of scalars: every value must match.
    for (let i = 0; i < res.length; i++) if (!valueMatches(p, res[i])) return { fail: `${path}${i}/` };
    return OK;
  }
  for (let i = 0; i < res.length; i++) {
    const r = checkPattern(p, res[i], `${path}${i}/`);
    if ('fail' in r) return r;
    if ('skip' in r && r.global) return r;
  }
  return OK;
}

function checkMap(pattern: Record<string, J>, res: unknown, path: string): Outcome {
  const obj = isObj(res) ? res : res === undefined || res === null ? {} : undefined;
  if (!obj) return { fail: path };
  const keys = Object.keys(pattern).map((k) => ({ key: k, ...anchorOf(k) }));
  // Conditions first: a mismatch skips this map (a global anchor skips the whole rule).
  for (const k of keys.filter((x) => x.anchor === 'condition' || x.anchor === 'global')) {
    const r = checkPattern(pattern[k.key], obj[k.name], `${path}${k.name}/`);
    if (!('ok' in r)) return { skip: true, global: k.anchor === 'global' || ('skip' in r && r.global) };
  }
  for (const k of keys) {
    const sub = `${path}${k.name}/`;
    const v = obj[k.name];
    if (k.anchor === 'condition' || k.anchor === 'global' || k.anchor === 'add') continue;
    if (k.anchor === 'negation') {
      if (v !== undefined) return { fail: sub };
      continue;
    }
    if (k.anchor === 'equality' && v === undefined) continue;
    if (k.anchor === 'existence') {
      if (!Array.isArray(v)) return { fail: sub };
      const p = Array.isArray(pattern[k.key]) ? pattern[k.key][0] : pattern[k.key];
      if (!v.some((el, i) => 'ok' in checkPattern(p, el, `${sub}${i}/`))) return { fail: sub };
      continue;
    }
    if (v === undefined && !isObj(pattern[k.key])) return { fail: sub };
    const r = checkPattern(pattern[k.key], v, sub);
    // A failure, or a condition that did not hold below a map (not inside a list), decides for this map.
    if (!('ok' in r)) return r;
  }
  return OK;
}

// ------------------------------------------------------------------ mutation

const SKIP = Symbol('skip');

/** The pattern without anchors (for values added by `+(key)`). */
export function stripAnchors(v: J): J {
  if (Array.isArray(v)) return v.map(stripAnchors);
  if (!isObj(v)) return v;
  const out: J = {};
  for (const [k, x] of Object.entries(v)) {
    const a = anchorOf(k);
    if (a.anchor === 'condition' || a.anchor === 'global') continue;
    out[a.name] = stripAnchors(x);
  }
  return out;
}

function mergeMap(patch: Record<string, J>, res: unknown): J | typeof SKIP {
  const obj: Record<string, J> = isObj(res) ? res : {};
  const keys = Object.keys(patch).map((k) => ({ key: k, ...anchorOf(k) }));
  for (const k of keys.filter((x) => x.anchor === 'condition' || x.anchor === 'global')) {
    if (!('ok' in checkPattern(patch[k.key], obj[k.name]))) return SKIP;
  }
  for (const k of keys) {
    const p = patch[k.key];
    if (k.anchor === 'condition' || k.anchor === 'global') continue;
    if (k.anchor === 'add') {
      if (obj[k.name] === undefined) obj[k.name] = structuredClone(stripAnchors(p));
      else if (isObj(p) && isObj(obj[k.name])) mergeInto(p, obj[k.name]);
      continue;
    }
    if (k.anchor === 'equality' && obj[k.name] === undefined) continue;
    if (p === null) {
      delete obj[k.name];
      continue;
    }
    const next = mergeInto(p, obj[k.name]);
    if (next === SKIP) return SKIP;
    obj[k.name] = next;
  }
  return obj;
}

function mergeArray(patch: J[], res: unknown): J | typeof SKIP {
  const list: J[] = Array.isArray(res) ? res : [];
  const anchored = (p: J) => isObj(p) && Object.keys(p).some((k) => ['condition', 'global'].includes(anchorOf(k).anchor ?? ''));
  if (!patch.some((p) => anchored(p) || (isObj(p) && 'name' in p))) return structuredClone(patch);
  for (const p of patch) {
    if (anchored(p)) {
      list.forEach((el, i) => {
        const r = mergeMap(p, el);
        if (r !== SKIP) list[i] = r;
      });
    } else if (isObj(p) && 'name' in p) {
      const i = list.findIndex((el) => isObj(el) && el.name === p.name);
      if (i >= 0) list[i] = mergeMap(p, list[i]) as J;
      else list.push(structuredClone(stripAnchors(p)));
    } else list.push(structuredClone(p));
  }
  return list;
}

function mergeInto(patch: J, res: unknown): J | typeof SKIP {
  if (Array.isArray(patch)) return mergeArray(patch, res);
  if (isObj(patch)) return mergeMap(patch, res);
  return patch;
}

/** Apply a patchStrategicMerge to a copy of `res`; undefined when a condition skipped it. */
export function strategicMerge(patch: J, res: J): J | undefined {
  const copy = structuredClone(res);
  const r = mergeInto(patch, copy);
  return r === SKIP ? undefined : r;
}
