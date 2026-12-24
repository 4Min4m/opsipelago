/** OpenShift's template language: parameters with values, required ones and generated ones, put into a list of objects. */
import { suffix } from '../../kube/cluster';
import type { J, KObj, KubeState } from '../../kube/types';

export class TemplateError extends Error {}

const CLASSES: Record<string, string> = {
  '\\w': 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_',
  '\\d': '0123456789',
  '\\a': 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
  '\\A': '~!@#$%^&*()-_+={}[]\\|<,>.?/"\';:`',
};

function alphabet(set: string): string {
  let out = '';
  for (let i = 0; i < set.length; i++) {
    const cls = CLASSES[set.slice(i, i + 2)];
    if (cls) {
      out += cls;
      i++;
    } else if (set[i + 1] === '-' && set[i + 2]) {
      const [a, b] = [set.charCodeAt(i), set.charCodeAt(i + 2)];
      if (b < a) throw new TemplateError(`malformed ranges syntax: "${set}"`);
      for (let c = a; c <= b; c++) out += String.fromCharCode(c);
      i += 2;
    } else out += set[i];
  }
  return [...new Set(out)].join('');
}

/** `generate: expression`: every `[a-z]{8}` of the text becomes that many characters of the set. */
export function generate(from: string, seed: string): string {
  let n = 0;
  return from.replace(/\[([^\]]+)\](?:\{(\d+)\})?/g, (_, set: string, len?: string) => {
    const chars = alphabet(set);
    const size = len === undefined ? 1 : Number(len);
    if (size < 1 || size > 255) throw new TemplateError(`range must be within [1-255] characters (${size})`);
    return Array.from({ length: size }, () => {
      const h = suffix(`${seed}/${n++}`, 8);
      return chars[[...h].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 1_000_003, 7) % chars.length];
    }).join('');
  });
}

const NON_STRING = /^\$\{\{([a-zA-Z0-9_]+)\}\}$/;

function fill(v: J, params: Record<string, string>): J {
  if (typeof v === 'string') {
    const raw = NON_STRING.exec(v);
    if (raw && raw[1] in params) {
      try {
        return JSON.parse(params[raw[1]]);
      } catch {
        return params[raw[1]];
      }
    }
    return v.replace(/\$\{([a-zA-Z0-9_]+)\}/g, (all, name: string) => (name in params ? params[name] : all));
  }
  if (Array.isArray(v)) return v.map((x) => fill(x, params));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [fill(k, params), fill(x as J, params)]));
  return v;
}

export interface Processed {
  objects: J[];
  /** Every parameter's value, and whether it was made up here. */
  params: { name: string; value: string; generated: boolean }[];
  message?: string;
}

/** Work a template out with these values. The caller checks for unknown names. */
export function processTemplate(ks: KubeState, t: KObj | J, given: Record<string, string>, labels: Record<string, string> = {}): Processed {
  const params: Processed['params'] = [];
  ((t.parameters ?? []) as J[]).forEach((p, i) => {
    let value = String(given[p.name] ?? p.value ?? '');
    let generated = false;
    if (!value && p.generate) {
      if (p.generate !== 'expression') throw new TemplateError(`Invalid value: template.parameters[${i}].generate: Unknown generator name '${p.generate}' for parameter ${p.name}`);
      value = generate(String(p.from ?? ''), `${t.metadata?.name}/${p.name}/${++ks.seq}`);
      generated = true;
    }
    if (!value && p.required) throw new TemplateError(`Required value: template.parameters[${i}]: parameter ${p.name} is required and must be specified`);
    params.push({ name: p.name, value, generated });
  });
  const values = Object.fromEntries(params.map((p) => [p.name, p.value]));
  const all = { ...(fill((t.labels ?? {}) as J, values) as Record<string, string>), ...labels };
  const objects = ((t.objects ?? []) as J[]).map((raw) => {
    const o = JSON.parse(JSON.stringify(raw)) as J;
    // A project written into the template is dropped: the objects go where the template is used. A parameter stays.
    if (o.metadata?.namespace && !/\$\{/.test(o.metadata.namespace)) delete o.metadata.namespace;
    const done = fill(o, values);
    if (Object.keys(all).length) done.metadata = { ...done.metadata, labels: { ...(done.metadata?.labels ?? {}), ...all } };
    return done;
  });
  return { objects, params, message: t.message ? String(fill(t.message as J, values)) : undefined };
}
