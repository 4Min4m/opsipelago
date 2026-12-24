import type { ShellArray } from '../state';
import { keysOf, valuesOf } from './arrays';
import { patternToRegExp } from './glob';
import { skipBrace } from './lexer';

/** What `${...}` needs from the shell. */
export interface ParamContext {
  getVar(name: string): string | undefined;
  setVar?(name: string, value: string): void;
  getArray?(name: string): ShellArray | undefined;
  /** Expand `$var` references inside an operand (`${a:-$b}`). */
  expand(text: string): string;
  /** Raise an expansion error; `message` is the full line bash prints. */
  fail(message: string): never;
}

const PARAM_RE = /^([A-Za-z_][A-Za-z0-9_]*|[?$#@*!]|\d+)/;

/** Index of the `}` matching the `{` at `text[open]`, or -1. */
export function matchingBrace(text: string, open: number): number {
  const end = skipBrace(text, open + 1);
  return end < 0 ? -1 : end - 1;
}

/** Remove the shortest or longest prefix/suffix that matches a pattern. */
function trim(value: string, pattern: string, suffix: boolean, longest: boolean): string {
  const re = patternToRegExp(pattern);
  const cuts = Array.from({ length: value.length + 1 }, (_, k) => k);
  // A suffix starts at `cut`; a prefix ends there. Shortest suffix = largest cut, shortest prefix = smallest.
  if (suffix !== longest) cuts.reverse();
  for (const cut of cuts) {
    if (re.test(suffix ? value.slice(cut) : value.slice(0, cut))) return suffix ? value.slice(0, cut) : value.slice(cut);
  }
  return value;
}

function replace(value: string, pattern: string, replacement: string, all: boolean): string {
  let anchor = '';
  if (!all && (pattern[0] === '#' || pattern[0] === '%')) {
    anchor = pattern[0];
    pattern = pattern.slice(1);
  }
  const body = patternToRegExp(pattern).source.slice(1, -1);
  const re = new RegExp(anchor === '#' ? '^' + body : anchor === '%' ? body + '$' : body, all ? 'gs' : 's');
  return value.replace(re, () => replacement);
}

/** `name[sub]rest` at the start of `inner`, with the subscript as typed; null when there is none. */
function splitSubscript(inner: string): { name: string; sub: string; rest: string } | null {
  const m = /^([A-Za-z_][A-Za-z0-9_]*)\[/.exec(inner);
  if (!m) return null;
  let depth = 0;
  for (let i = m[0].length - 1; i < inner.length; i++) {
    if (inner[i] === '\\') i++;
    else if (inner[i] === '[') depth++;
    else if (inner[i] === ']' && --depth === 0) return { name: m[1], sub: inner.slice(m[0].length, i), rest: inner.slice(i + 1) };
  }
  return null;
}

/** The elements (or, with `keys`, the indexes) of `name[@]`; a scalar acts as a one-element array. */
function listOf(name: string, keys: boolean, ctx: ParamContext): string[] {
  const arr = ctx.getArray?.(name);
  if (arr) return keys ? keysOf(arr) : valuesOf(arr);
  const v = ctx.getVar(name);
  return v === undefined ? [] : [keys ? '0' : v];
}

/** Operators on a whole list (`${a[@]:1:2}`, `${a[@]:-none}`) or on each element (`${a[@]/x/y}`). */
function listOps(list: string[], rest: string, name: string, inner: string, ctx: ParamContext): string[] {
  if (rest === '') return list;
  const sub = /^:\s*(-?\d+)(?::(-?\d+))?$/.exec(rest);
  if (sub) {
    let start = Number(sub[1]);
    if (start < 0) start = Math.max(0, list.length + start);
    if (sub[2] === undefined) return list.slice(start);
    const len = Number(sub[2]);
    if (len < 0) return ctx.fail(`bash: ${sub[2]}: substring expression < 0`);
    return list.slice(start, start + len);
  }
  const test = /^(:?)([-+])/.exec(rest);
  if (test) {
    const empty = !list.length || (test[1] === ':' && list.every((v) => v === ''));
    const word = ctx.expand(rest.slice(test[0].length));
    return test[2] === '-' ? (empty ? [word] : list) : empty ? [] : [word];
  }
  return list.map((v) => applyOps(v, rest, name, inner, ctx));
}

/**
 * `"${a[@]}"` and `"${!a[@]}"`: one word per element (or index), after the operators. Null when
 * `inner` is not such a list, so the caller expands it as one string.
 */
export function expandParamList(inner: string, ctx: ParamContext): string[] | null {
  const keys = inner.startsWith('!');
  const s = splitSubscript(keys ? inner.slice(1) : inner);
  if (!s || s.sub !== '@' || (keys && s.rest !== '')) return null;
  return listOps(listOf(s.name, keys, ctx), s.rest, s.name, inner, ctx);
}

/** Expand the inside of `${...}`. */
export function expandParam(inner: string, ctx: ParamContext): string {
  if (inner.startsWith('#') && inner.length > 1) {
    const s = splitSubscript(inner.slice(1));
    if (s && s.rest === '') {
      if (s.sub === '@' || s.sub === '*') return String(listOf(s.name, false, ctx).length);
      return String((ctx.getVar(`${s.name}[${ctx.expand(s.sub)}]`) ?? '').length);
    }
  }
  if (inner.startsWith('#') && inner.length > 1 && PARAM_RE.exec(inner.slice(1))?.[0] === inner.slice(1)) {
    return String((ctx.getVar(inner.slice(1)) ?? '').length);
  }
  if (inner.startsWith('!') && inner.length > 1) {
    const s = splitSubscript(inner.slice(1));
    if (s && (s.sub === '@' || s.sub === '*') && s.rest === '') return listOf(s.name, true, ctx).join(' ');
    // `${!ref}`: indirection, the variable whose name is in `ref`.
    const m = /^([A-Za-z_][A-Za-z0-9_]*)$/.exec(inner.slice(1));
    if (m) {
      const target = ctx.getVar(m[1]) ?? '';
      return /^[A-Za-z_][A-Za-z0-9_]*(\[.*\])?$|^\d+$/s.test(target) ? ctx.getVar(target) ?? '' : ctx.fail(`bash: ${target}: invalid variable name`);
    }
  }
  const s = splitSubscript(inner);
  if (s) {
    if (s.sub === '@' || s.sub === '*') return listOps(listOf(s.name, false, ctx), s.rest, s.name, inner, ctx).join(' ');
    return applyOps(ctx.getVar(`${s.name}[${ctx.expand(s.sub)}]`), s.rest, s.name, inner, ctx);
  }
  const m = PARAM_RE.exec(inner);
  if (!m) return ctx.fail(`bash: \${${inner}}: bad substitution`);
  const name = m[1];
  return applyOps(ctx.getVar(name), inner.slice(name.length), name, inner, ctx);
}

/** The operator part of `${name...}` applied to the variable's value. */
function applyOps(value: string | undefined, rest: string, name: string, inner: string, ctx: ParamContext): string {
  if (rest === '') return value ?? '';
  const test = /^(:?)([-=+?])/.exec(rest);
  if (test) {
    const missing = value === undefined || (test[1] === ':' && value === '');
    const word = rest.slice(test[0].length);
    switch (test[2]) {
      case '-':
        return missing ? ctx.expand(word) : value ?? '';
      case '=': {
        if (!missing) return value ?? '';
        const v = ctx.expand(word);
        ctx.setVar?.(name, v);
        return v;
      }
      case '+':
        return missing ? '' : ctx.expand(word);
      default:
        if (missing) return ctx.fail(`bash: ${name}: ${ctx.expand(word) || 'parameter null or not set'}`);
        return value ?? '';
    }
  }
  const v = value ?? '';
  if (rest.startsWith('%%')) return trim(v, ctx.expand(rest.slice(2)), true, true);
  if (rest.startsWith('%')) return trim(v, ctx.expand(rest.slice(1)), true, false);
  if (rest.startsWith('##')) return trim(v, ctx.expand(rest.slice(2)), false, true);
  if (rest.startsWith('#')) return trim(v, ctx.expand(rest.slice(1)), false, false);
  if (rest.startsWith('/')) {
    const all = rest.startsWith('//');
    const spec = rest.slice(all ? 2 : 1);
    const cut = spec.search(/(?<!\\)\//);
    const pattern = ctx.expand(cut < 0 ? spec : spec.slice(0, cut)).replace(/\\\//g, '/');
    return replace(v, pattern, cut < 0 ? '' : ctx.expand(spec.slice(cut + 1)), all);
  }
  if (rest === '^^') return v.toUpperCase();
  if (rest === ',,') return v.toLowerCase();
  if (rest === '^') return v.slice(0, 1).toUpperCase() + v.slice(1);
  if (rest === ',') return v.slice(0, 1).toLowerCase() + v.slice(1);
  const sub = /^:\s*(-?\d+)(?::(-?\d+))?$/.exec(rest);
  if (sub) {
    let start = Number(sub[1]);
    if (start < 0) start = Math.max(0, v.length + start);
    if (sub[2] === undefined) return v.slice(start);
    const len = Number(sub[2]);
    return len < 0 ? v.slice(start, Math.max(start, v.length + len)) : v.slice(start, start + len);
  }
  return ctx.fail(`bash: \${${inner}}: bad substitution`);
}
