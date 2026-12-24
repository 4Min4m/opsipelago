/**
 * jq: the commonly used subset. Filters are generators (one input → zero or more outputs):
 * paths, iteration, pipes, commas, alternatives, comparisons, arithmetic, object and array
 * construction, string interpolation, variables (--arg, `as $x`), and the frequent built-ins.
 */
import type { CommandDef } from '../../shell/types';

type J = unknown;
type Env = Record<string, J>;
type Filter = (input: J, env: Env) => J[];

class JqError extends Error {}

/**
 * While probing which leaves a path filter addresses, scalars are replaced by markers; the probe
 * maps each marker back to its real value so predicates (`select(. > 1)`) still see the value.
 */
const MARK = '\u0000jq-marker';
let marks: Map<string, J> | null = null;
const un = (v: J): J => (marks && typeof v === 'string' && v.startsWith(MARK) ? marks.get(v) : v);

const typeOf = (x: J): string => ((v) => v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v === 'object' ? 'object' : typeof v)(un(x));
const truthy = (x: J) => ((v) => v !== false && v !== null && v !== undefined)(un(x));
const desc = (v: J) => {
  const t = typeOf(v);
  const s = JSON.stringify(v);
  return t === 'null' ? 'null (null)' : `${t} (${s.length > 11 ? s.slice(0, 10) + '...' : s})`;
};

function compare(a0: J, b0: J): number {
  const a = un(a0);
  const b = un(b0);
  const order = ['null', 'boolean', 'number', 'string', 'array', 'object'];
  const ta = typeOf(a);
  const tb = typeOf(b);
  if (ta !== tb) return order.indexOf(ta) - order.indexOf(tb);
  if (ta === 'number') return (a as number) - (b as number);
  if (ta === 'string') return (a as string) < (b as string) ? -1 : (a as string) > (b as string) ? 1 : 0;
  if (ta === 'boolean') return Number(a) - Number(b);
  if (ta === 'array') {
    const x = a as J[];
    const y = b as J[];
    for (let i = 0; i < Math.min(x.length, y.length); i++) {
      const c = compare(x[i], y[i]);
      if (c) return c;
    }
    return x.length - y.length;
  }
  if (ta === 'object') return compare(JSON.stringify(a), JSON.stringify(b));
  return 0;
}

const equal = (a: J, b: J) => compare(a, b) === 0 && JSON.stringify(un(a)) === JSON.stringify(un(b));

function index(v: J, k: J): J {
  if (v === null) return null;
  if (typeof k === 'string') {
    if (typeOf(v) !== 'object') throw new JqError(`Cannot index ${typeOf(v)} with "${k}"`);
    return (v as Record<string, J>)[k] ?? null;
  }
  if (typeof k === 'number') {
    if (!Array.isArray(v)) throw new JqError(`Cannot index ${typeOf(v)} with number`);
    const i = k < 0 ? v.length + k : Math.floor(k);
    return v[i] ?? null;
  }
  throw new JqError(`Cannot index ${typeOf(v)} with ${typeOf(k)}`);
}

function iterate(v: J): J[] {
  if (Array.isArray(v)) return v;
  if (v !== null && typeof v === 'object') return Object.values(v as object);
  throw new JqError(`Cannot iterate over ${desc(v)}`);
}

function arith(op: string, a0: J, b0: J): J {
  const a = un(a0);
  const b = un(b0);
  const ta = typeOf(a);
  const tb = typeOf(b);
  if (op === '+') {
    if (a === null) return b;
    if (b === null) return a;
    if (ta === 'number' && tb === 'number') return (a as number) + (b as number);
    if (ta === 'string' && tb === 'string') return (a as string) + (b as string);
    if (ta === 'array' && tb === 'array') return [...(a as J[]), ...(b as J[])];
    if (ta === 'object' && tb === 'object') return { ...(a as object), ...(b as object) };
  } else if (op === '-') {
    if (ta === 'number' && tb === 'number') return (a as number) - (b as number);
    if (ta === 'array' && tb === 'array') return (a as J[]).filter((x) => !(b as J[]).some((y) => equal(x, y)));
  } else if (op === '*') {
    if (ta === 'number' && tb === 'number') return (a as number) * (b as number);
  } else if (op === '/') {
    if (ta === 'number' && tb === 'number') {
      if (b === 0) throw new JqError(`${a} (number) and ${b} (number) cannot be divided because the divisor is zero`);
      return (a as number) / (b as number);
    }
    if (ta === 'string' && tb === 'string') return (a as string).split(b as string);
  } else if (op === '%') {
    if (ta === 'number' && tb === 'number') return Math.trunc(a as number) % Math.trunc(b as number);
  }
  const verb = { '+': 'added', '-': 'subtracted', '*': 'multiplied', '/': 'divided', '%': 'divided' }[op];
  throw new JqError(`${desc(a)} and ${desc(b)} cannot be ${verb}`);
}

// ------------------------------------------------------------------ tokenizer

type Tok = { t: 'num'; v: number } | { t: 'str'; parts: (string | Filter)[] } | { t: 'id'; v: string } | { t: 'var'; v: string } | { t: 'field'; v: string } | { t: 'op'; v: string } | { t: 'fmt'; v: string };

function tokenize(src: string): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === '#') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (c === '"') {
      // A string, with \(expr) interpolation.
      const parts: (string | Filter)[] = [];
      let buf = '';
      i++;
      while (i < src.length && src[i] !== '"') {
        if (src[i] === '\\') {
          const n = src[i + 1];
          if (n === '(') {
            let depth = 1;
            let j = i + 2;
            for (; j < src.length && depth; j++) {
              if (src[j] === '(') depth++;
              else if (src[j] === ')') depth--;
            }
            if (buf) parts.push(buf);
            buf = '';
            parts.push(parse(src.slice(i + 2, j - 1)));
            i = j;
            continue;
          }
          buf += n === 'n' ? '\n' : n === 't' ? '\t' : n === 'r' ? '\r' : n;
          i += 2;
        } else buf += src[i++];
      }
      if (src[i] !== '"') throw new JqError('syntax error, unexpected end of file (Unix shell quoting issues?)');
      i++;
      if (buf || !parts.length) parts.push(buf);
      toks.push({ t: 'str', parts });
      continue;
    }
    const num = /^\d+(\.\d+)?([eE][+-]?\d+)?/.exec(src.slice(i));
    if (num) {
      toks.push({ t: 'num', v: Number(num[0]) });
      i += num[0].length;
      continue;
    }
    if (c === '.' && /[A-Za-z_]/.test(src[i + 1] ?? '')) {
      const m = /^\.([A-Za-z_][A-Za-z0-9_]*)/.exec(src.slice(i))!;
      toks.push({ t: 'field', v: m[1] });
      i += m[0].length;
      continue;
    }
    if (c === '$') {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)/.exec(src.slice(i));
      if (!m) throw new JqError(`syntax error, unexpected '$'`);
      toks.push({ t: 'var', v: m[1] });
      i += m[0].length;
      continue;
    }
    if (c === '@') {
      const m = /^@([a-z0-9]+)/.exec(src.slice(i));
      if (!m) throw new JqError(`syntax error, unexpected '@'`);
      toks.push({ t: 'fmt', v: m[1] });
      i += m[0].length;
      continue;
    }
    const id = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i));
    if (id) {
      toks.push({ t: 'id', v: id[0] });
      i += id[0].length;
      continue;
    }
    const op = ['..', '//', '==', '!=', '<=', '>=', '|=', '+=', '-=', '?//'].find((o) => src.startsWith(o, i)) ?? c;
    if (!'.[]{}()|,:;<>+-*/%=?!'.includes(op[0]) || op === '!') throw new JqError(`syntax error, unexpected INVALID_CHARACTER (Unix shell quoting issues?)`);
    toks.push({ t: 'op', v: op });
    i += op.length;
  }
  return toks;
}

// ------------------------------------------------------------------ parser

const builtins: Record<string, (args: Filter[]) => Filter> = {};
const fn0 = (name: string, f: (v: J, env: Env) => J) => (builtins[`${name}/0`] = () => (v, env) => [f(un(v), env)]);

export function parse(src: string): Filter {
  const toks = tokenize(src);
  let p = 0;
  const peek = () => toks[p];
  const isOp = (v: string) => peek()?.t === 'op' && (peek() as { v: string }).v === v;
  const isId = (v: string) => peek()?.t === 'id' && (peek() as { v: string }).v === v;
  const expect = (v: string) => {
    if (!isOp(v) && !isId(v)) throw new JqError(`syntax error, unexpected ${peek() ? JSON.stringify((peek() as { v?: string }).v ?? '') : 'end of file'}, expecting '${v}' (Unix shell quoting issues?)`);
    p++;
  };

  const pipe = (): Filter => {
    const left = comma();
    if (isId('as')) {
      p++;
      const name = (toks[p++] as { v: string }).v;
      expect('|');
      const body = pipe();
      return (v, env) => left(v, env).flatMap((x) => body(v, { ...env, [name]: x }));
    }
    if (isOp('|')) {
      p++;
      const right = pipe();
      return (v, env) => left(v, env).flatMap((x) => right(x, env));
    }
    return left;
  };
  const comma = (): Filter => {
    let left = alt();
    while (isOp(',')) {
      p++;
      const l = left;
      const r = alt();
      left = (v, env) => [...l(v, env), ...r(v, env)];
    }
    return left;
  };
  const alt = (): Filter => {
    const left = or();
    if (isOp('//')) {
      p++;
      const right = alt();
      return (v, env) => {
        let got: J[] = [];
        try {
          got = left(v, env).filter(truthy);
        } catch {
          got = [];
        }
        return got.length ? got : right(v, env);
      };
    }
    return left;
  };
  const or = (): Filter => {
    let left = and();
    while (isId('or')) {
      p++;
      const l = left;
      const r = and();
      left = (v, env) => l(v, env).flatMap((a) => (truthy(a) ? [true] : r(v, env).map(truthy)));
    }
    return left;
  };
  const and = (): Filter => {
    let left = cmp();
    while (isId('and')) {
      p++;
      const l = left;
      const r = cmp();
      left = (v, env) => l(v, env).flatMap((a) => (!truthy(a) ? [false] : r(v, env).map(truthy)));
    }
    return left;
  };
  /** The tokens [from, to) as a plain path (.a.b[0]["c"]), or undefined. */
  const plainPath = (from: number, to: number): (string | number)[] | undefined => {
    const out: (string | number)[] = [];
    let k = from;
    if (toks[k]?.t === 'op' && (toks[k] as { v: string }).v === '.' && k + 1 === to) return [];
    while (k < to) {
      const t = toks[k];
      if (t.t === 'field') {
        out.push(t.v);
        k++;
      } else if (t.t === 'op' && t.v === '[' && k + 2 < to + 1 && toks[k + 2]?.t === 'op' && (toks[k + 2] as { v: string }).v === ']') {
        const m = toks[k + 1];
        if (m.t === 'num') out.push(m.v);
        else if (m.t === 'str' && m.parts.every((x) => typeof x === 'string')) out.push(m.parts.join(''));
        else return undefined;
        k += 3;
      } else if (t.t === 'op' && t.v === '.' && k === from) k++;
      else return undefined;
    }
    return out;
  };
  const cmp = (): Filter => {
    const start = p;
    const left = sum();
    const leftEnd = p;
    const op = ['==', '!=', '<', '<=', '>', '>='].find((o) => isOp(o));
    if (op) {
      p++;
      const right = sum();
      return (v, env) =>
        right(v, env).flatMap((b) =>
          left(v, env).map((a) => {
            const c = compare(a, b);
            return op === '==' ? equal(a, b) : op === '!=' ? !equal(a, b) : op === '<' ? c < 0 : op === '<=' ? c <= 0 : op === '>' ? c > 0 : c >= 0;
          }),
        );
    }
    if (isOp('|=') || isOp('=') || isOp('+=') || isOp('-=')) {
      const which = (peek() as { v: string }).v;
      p++;
      const right = sum();
      const plain = plainPath(start, leftEnd);
      const apply = (v: J, env: Env) => (old: J) => (which === '|=' ? right(old, env)[0] : which === '=' ? right(v, env)[0] : arith(which[0], old, right(v, env)[0]));
      if (plain) return (v, env) => [setPath(v, plain, apply(v, env))];
      return (v, env) => [update(v, left, (old) => (which === '|=' ? right(old, env)[0] : which === '=' ? right(v, env)[0] : arith(which[0], old, right(v, env)[0])), env)];
    }
    return left;
  };
  const sum = (): Filter => {
    let left = product();
    while (isOp('+') || isOp('-')) {
      const op = (toks[p++] as { v: string }).v;
      const l = left;
      const r = product();
      left = (v, env) => r(v, env).flatMap((b) => l(v, env).map((a) => arith(op, a, b)));
    }
    return left;
  };
  const product = (): Filter => {
    let left = postfix();
    while (isOp('*') || isOp('/') || isOp('%')) {
      const op = (toks[p++] as { v: string }).v;
      const l = left;
      const r = postfix();
      left = (v, env) => r(v, env).flatMap((b) => l(v, env).map((a) => arith(op, a, b)));
    }
    return left;
  };
  /** `.a.b[0][]?` after a term. */
  const suffixes = (base: Filter): Filter => {
    let f = base;
    for (;;) {
      const t = peek();
      if (t?.t === 'field') {
        p++;
        const g = f;
        const k = t.v;
        f = (v, env) => g(v, env).map((x) => index(x, k));
      } else if (t?.t === 'op' && t.v === '.' && toks[p + 1]?.t === 'str') {
        p++;
        const s = toks[p++] as { parts: (string | Filter)[] };
        const g = f;
        f = (v, env) => g(v, env).map((x) => index(x, s.parts.join('')));
      } else if (t?.t === 'op' && t.v === '[') {
        p++;
        const g = f;
        if (isOp(']')) {
          p++;
          f = (v, env) => g(v, env).flatMap(iterate);
        } else {
          const from = isOp(':') ? null : pipe();
          if (isOp(':')) {
            p++;
            const to = isOp(']') ? null : pipe();
            expect(']');
            f = (v, env) =>
              g(v, env).map((x) => {
                if (x === null) return null;
                const len = (x as string | J[]).length;
                const s = from ? (from(v, env)[0] as number) : 0;
                const e = to ? (to(v, env)[0] as number) : len;
                return (x as string | J[]).slice(s < 0 ? len + s : s, e < 0 ? len + e : e);
              });
          } else {
            expect(']');
            f = (v, env) => g(v, env).flatMap((x) => from!(v, env).map((k) => index(x, k)));
          }
        }
      } else if (t?.t === 'op' && t.v === '?') {
        p++;
        const g = f;
        f = (v, env) => {
          try {
            return g(v, env);
          } catch {
            return [];
          }
        };
      } else return f;
    }
  };
  const postfix = (): Filter => suffixes(term());
  const term = (): Filter => {
    const t = toks[p++];
    if (!t) throw new JqError('syntax error, unexpected end of file (Unix shell quoting issues?)');
    if (t.t === 'num') return () => [t.v];
    if (t.t === 'str') return (v, env) => [t.parts.map((x) => (typeof x === 'string' ? x : x(v, env).map((y) => (typeof y === 'string' ? y : JSON.stringify(y))).join(''))).join('')];
    if (t.t === 'field') return (v) => [index(v, t.v)];
    if (t.t === 'var') {
      return (_v, env) => {
        if (!(t.v in env)) throw new JqError(`$${t.v} is not defined`);
        return [env[t.v]];
      };
    }
    if (t.t === 'fmt') {
      const f = formatter(t.v);
      if (peek()?.t === 'str') {
        const s = toks[p++] as { parts: (string | Filter)[] };
        return (v, env) => [s.parts.map((x) => (typeof x === 'string' ? x : x(v, env).map(f).join(''))).join('')];
      }
      return (v) => [f(v)];
    }
    if (t.t === 'op') {
      if (t.v === '.') {
        if (peek()?.t === 'str') {
          const s = toks[p++] as { parts: (string | Filter)[] };
          return (v) => [index(v, s.parts.join(''))];
        }
        return (v) => [v];
      }
      if (t.v === '..') {
        const rec = (v: J): J[] => [v, ...(v !== null && typeof v === 'object' ? Object.values(v as object).flatMap(rec) : [])];
        return (v) => rec(v);
      }
      if (t.v === '(') {
        const f = pipe();
        expect(')');
        return f;
      }
      if (t.v === '[') {
        if (isOp(']')) {
          p++;
          return () => [[]];
        }
        const f = pipe();
        expect(']');
        return (v, env) => [f(v, env)];
      }
      if (t.v === '{') return object();
      if (t.v === '-') {
        const f = postfix();
        return (v, env) => f(v, env).map((x) => arith('-', 0, x));
      }
    }
    if (t.t === 'id') {
      if (t.v === 'true' || t.v === 'false') return () => [t.v === 'true'];
      if (t.v === 'null') return () => [null];
      if (t.v === 'not') return (v) => [!truthy(v)];
      if (t.v === 'empty') return () => [];
      if (t.v === 'if') {
        const c = pipe();
        expect('then');
        const a = pipe();
        const elifs: [Filter, Filter][] = [];
        while (isId('elif')) {
          p++;
          const ec = pipe();
          expect('then');
          elifs.push([ec, pipe()]);
        }
        let b: Filter = (v) => [v];
        if (isId('else')) {
          p++;
          b = pipe();
        }
        expect('end');
        return (v, env) =>
          c(v, env).flatMap((cv) => {
            if (truthy(cv)) return a(v, env);
            for (const [ec, ea] of elifs) if (ec(v, env).some(truthy)) return ea(v, env);
            return b(v, env);
          });
      }
      if (t.v === 'reduce' || t.v === 'foreach') {
        const src = postfix();
        expect('as');
        const name = (toks[p++] as { v: string }).v;
        expect('(');
        const init = pipe();
        expect(';');
        const upd = pipe();
        expect(')');
        return (v, env) => {
          let acc = init(v, env)[0];
          const out: J[] = [];
          for (const x of src(v, env)) {
            acc = upd(acc, { ...env, [name]: x })[0];
            if (t.v === 'foreach') out.push(acc);
          }
          return t.v === 'reduce' ? [acc] : out;
        };
      }
      // A built-in, maybe with arguments.
      const args: Filter[] = [];
      if (t.v === 'del' && isOp('(')) {
        // del(.a, .b[0]): plain paths are deleted directly.
        p++;
        const paths: (string | number)[][] = [];
        const begin = p;
        let ok = true;
        try {
          for (;;) {
            const s0 = p;
            alt();
            const pp = plainPath(s0, p);
            if (pp && pp.length) paths.push(pp);
            else ok = false;
            if (!isOp(',')) break;
            p++;
          }
          if (!isOp(')')) ok = false;
        } catch {
          ok = false;
        }
        if (ok) {
          p++;
          return (v) => [paths.slice().sort((a, b) => compare(b, a)).reduce((acc: J, path) => deletePath(acc, path), v)];
        }
        p = begin - 1;
      }
      if (isOp('(')) {
        p++;
        args.push(pipe());
        while (isOp(';')) {
          p++;
          args.push(pipe());
        }
        expect(')');
      }
      const b = builtins[`${t.v}/${args.length}`];
      if (!b) throw new JqError(`${t.v}/${args.length} is not defined`);
      return b(args);
    }
    throw new JqError(`syntax error, unexpected ${JSON.stringify((t as { v?: string }).v ?? '')} (Unix shell quoting issues?)`);
  };
  const object = (): Filter => {
    const entries: [Filter, Filter][] = [];
    while (!isOp('}')) {
      const t = toks[p++];
      let key: Filter;
      let val: Filter | undefined;
      if (t.t === 'id' || t.t === 'field') {
        const k = t.v;
        key = () => [k];
        if (!isOp(':')) val = (v) => [index(v, k)];
      } else if (t.t === 'var') {
        const k = t.v;
        key = () => [k];
        if (!isOp(':')) val = (_v, env) => [env[k]];
      } else if (t.t === 'str') {
        key = (v, env) => [t.parts.map((x) => (typeof x === 'string' ? x : String(x(v, env)[0]))).join('')];
        const lit = t.parts.join('');
        if (!isOp(':')) val = (v) => [index(v, lit)];
      } else if (t.t === 'op' && t.v === '(') {
        key = pipe();
        expect(')');
      } else throw new JqError('syntax error, unexpected INVALID_CHARACTER in object construction');
      if (!val) {
        expect(':');
        val = alt();
      }
      entries.push([key, val]);
      if (isOp(',')) p++;
    }
    expect('}');
    return (v, env) => {
      let objs: Record<string, J>[] = [{}];
      for (const [k, f] of entries) {
        const next: Record<string, J>[] = [];
        for (const o of objs) for (const kk of k(v, env)) for (const vv of f(v, env)) next.push({ ...o, [String(kk)]: vv });
        objs = next;
      }
      return objs;
    };
  };
  const f = pipe();
  if (p < toks.length) throw new JqError(`syntax error, unexpected ${JSON.stringify((toks[p] as { v?: string }).v ?? '')}, expecting end of file (Unix shell quoting issues?)`);
  return f;
}

/** `path |= f`, `path = v`, `path += v`: rewrites every location the path filter addresses. */
function update(v: J, path: Filter, fn: (old: J) => J, env: Env): J {
  const root = JSON.parse(JSON.stringify(v ?? null));
  // Objects and arrays are found by identity; scalars by marking each leaf with its path.
  const targets = new Set(path(root, env).filter((r) => r !== null && typeof r === 'object'));
  if (targets.size) {
    const visit = (node: J): J => {
      if (targets.has(node as object)) return fn(node);
      if (Array.isArray(node)) return node.map(visit);
      if (node !== null && typeof node === 'object') return Object.fromEntries(Object.entries(node as object).map(([k, x]) => [k, visit(x)]));
      return node;
    };
    return visit(root);
  }
  return setByPath(root, path, fn, env);
}

function deletePath(v: J, path: (string | number)[]): J {
  if (v === null || typeof v !== 'object') return v;
  const [k, ...rest] = path;
  if (Array.isArray(v)) {
    const i = typeof k === 'number' ? (k < 0 ? v.length + k : k) : -1;
    if (i < 0 || i >= v.length) return v;
    return rest.length ? v.map((x, j) => (j === i ? deletePath(x, rest) : x)) : v.filter((_, j) => j !== i);
  }
  const obj = { ...(v as Record<string, J>) };
  if (!(String(k) in obj)) return v;
  if (rest.length) obj[String(k)] = deletePath(obj[String(k)], rest);
  else delete obj[String(k)];
  return obj;
}

function setPath(v: J, path: (string | number)[], fn: (old: J) => J): J {
  if (!path.length) return fn(v);
  const [k, ...rest] = path;
  if (typeof k === 'number') {
    const arr = Array.isArray(v) ? [...v] : v === null ? [] : (() => { throw new JqError(`Cannot index ${typeOf(v)} with number`); })();
    const i = k < 0 ? arr.length + k : k;
    while (arr.length < i) arr.push(null);
    arr[i] = setPath(arr[i] ?? null, rest, fn);
    return arr;
  }
  if (v !== null && typeOf(v) !== 'object') throw new JqError(`Cannot index ${typeOf(v)} with "${k}"`);
  const obj = { ...((v as object) ?? {}) } as Record<string, J>;
  obj[k] = setPath(obj[k] ?? null, rest, fn);
  return obj;
}

function setByPath(root: J, path: Filter, fn: (old: J) => J, env: Env): J {
  // Run the filter on a copy whose scalars are markers, to discover which leaves it addresses.
  const leaves: (string | number)[][] = [];
  const table = new Map<string, J>();
  const mark = (node: J, at: (string | number)[]): J => {
    if (Array.isArray(node)) return node.map((x, i) => mark(x, [...at, i]));
    if (node !== null && typeof node === 'object') return Object.fromEntries(Object.entries(node as object).map(([k, x]) => [k, mark(x, [...at, k])]));
    const m = `${MARK}${JSON.stringify(at)}`;
    table.set(m, node);
    return m;
  };
  let probe: J[];
  const saved = marks;
  marks = table;
  try {
    probe = path(mark(root, []), env);
  } catch {
    probe = [];
  } finally {
    marks = saved;
  }
  for (const r of probe) if (typeof r === 'string' && r.startsWith(MARK)) leaves.push(JSON.parse(r.slice(MARK.length)));
  for (const at of leaves) {
    let cur = root as Record<string | number, J>;
    for (const k of at.slice(0, -1)) cur = cur[k] as Record<string | number, J>;
    const last = at[at.length - 1];
    if (at.length === 0) return fn(root);
    cur[last] = fn(cur[last]);
  }
  return root;
}

function formatter(name: string): (v: J) => string {
  const str = (v: J) => (typeof v === 'string' ? v : JSON.stringify(v));
  switch (name) {
    case 'text':
      return str;
    case 'json':
      return (v) => JSON.stringify(v);
    case 'csv':
      return (v) => (iterate(v) as J[]).map((x) => (typeof x === 'string' ? `"${x.replace(/"/g, '""')}"` : str(x))).join(',');
    case 'tsv':
      return (v) => (iterate(v) as J[]).map((x) => str(x).replace(/\t/g, '\\t')).join('\t');
    case 'base64':
      return (v) => btoa(unescape(encodeURIComponent(str(v))));
    case 'base64d':
      return (v) => decodeURIComponent(escape(atob(str(v))));
    case 'uri':
      return (v) => encodeURIComponent(str(v));
    case 'sh':
      return (v) => (Array.isArray(v) ? v : [v]).map((x) => `'${str(x).replace(/'/g, "'\\''")}'`).join(' ');
    case 'html':
      return (v) => str(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/'/g, '&#39;').replace(/"/g, '&quot;');
    default:
      throw new JqError(`${name} is not a valid format`);
  }
}

// ------------------------------------------------------------------ built-ins

const len = (v: J): number => {
  if (v === null) return 0;
  if (typeof v === 'string' || Array.isArray(v)) return v.length;
  if (typeof v === 'object') return Object.keys(v as object).length;
  if (typeof v === 'number') return Math.abs(v);
  throw new JqError(`${desc(v)} has no length`);
};
fn0('length', len);
fn0('keys', (v) => Object.keys(v as object).sort());
fn0('keys_unsorted', (v) => Object.keys(v as object));
fn0('values', (v) => v);
fn0('type', typeOf);
fn0('tostring', (v) => (typeof v === 'string' ? v : JSON.stringify(v)));
fn0('tonumber', (v) => {
  const n = Number(v);
  if (Number.isNaN(n)) throw new JqError(`Cannot parse '${v}' as JSON`);
  return n;
});
fn0('ascii_downcase', (v) => String(v).toLowerCase());
fn0('ascii_upcase', (v) => String(v).toUpperCase());
fn0('add', (v) => (iterate(v) as J[]).reduce((a: J, b: J) => (a === undefined ? b : arith('+', a, b)), undefined) ?? null);
fn0('sort', (v) => [...(v as J[])].sort(compare));
fn0('unique', (v) => [...(v as J[])].sort(compare).filter((x, i, a) => i === 0 || !equal(x, a[i - 1])));
fn0('reverse', (v) => (typeof v === 'string' ? [...v].reverse().join('') : [...((v as J[]) ?? [])].reverse()));
fn0('min', (v) => [...(v as J[])].sort(compare)[0] ?? null);
fn0('max', (v) => [...(v as J[])].sort(compare).pop() ?? null);
fn0('first', (v) => (v as J[])[0] ?? null);
fn0('last', (v) => (v as J[])[(v as J[]).length - 1] ?? null);
fn0('floor', (v) => Math.floor(v as number));
fn0('sqrt', (v) => Math.sqrt(v as number));
fn0('to_entries', (v) => Object.entries(v as object).map(([key, value]) => ({ key, value })));
fn0('from_entries', (v) => Object.fromEntries((v as { key?: J; name?: J; k?: J; value?: J; v?: J }[]).map((e) => [String(e.key ?? e.name ?? e.k), e.value ?? e.v ?? null])));
fn0('flatten', (v) => (v as J[]).flat(Infinity));
fn0('tojson', (v) => JSON.stringify(v));
fn0('fromjson', (v) => JSON.parse(String(v)));
fn0('not', (v) => !truthy(v));
fn0('arrays', (v) => v);
fn0('env', () => ({}));
fn0('now', () => 1793091600);
const fn1 = (name: string, f: (v: J, arg: J, env: Env) => J) =>
  (builtins[`${name}/1`] = ([a]) => (v, env) => a(v, env).map((x) => f(un(v), un(x), env)));
builtins['select/1'] = ([f]) => (v, env) => (f(v, env).some(truthy) ? [v] : []);
builtins['map/1'] = ([f]) => (v, env) => [iterate(v).flatMap((x) => f(x, env))];
builtins['map_values/1'] = ([f]) => (v, env) => [Array.isArray(v) ? v.map((x) => f(x, env)[0]) : Object.fromEntries(Object.entries(v as object).map(([k, x]) => [k, f(x, env)[0]]))];
builtins['sort_by/1'] = ([f]) => (v, env) => [[...(v as J[])].sort((a, b) => compare(f(a, env), f(b, env)))];
builtins['group_by/1'] = ([f]) => (v, env) => {
  const sorted = [...(v as J[])].sort((a, b) => compare(f(a, env), f(b, env)));
  const out: J[][] = [];
  for (const x of sorted) {
    const last = out[out.length - 1];
    if (last && equal(f(last[0], env), f(x, env))) last.push(x);
    else out.push([x]);
  }
  return [out];
};
builtins['unique_by/1'] = ([f]) => (v, env) => [[...(v as J[])].sort((a, b) => compare(f(a, env), f(b, env))).filter((x, i, a) => i === 0 || !equal(f(x, env), f(a[i - 1], env)))];
builtins['min_by/1'] = ([f]) => (v, env) => [[...(v as J[])].sort((a, b) => compare(f(a, env), f(b, env)))[0] ?? null];
builtins['max_by/1'] = ([f]) => (v, env) => [[...(v as J[])].sort((a, b) => compare(f(a, env), f(b, env))).pop() ?? null];
builtins['any/1'] = ([f]) => (v, env) => [iterate(v).some((x) => f(x, env).some(truthy))];
builtins['all/1'] = ([f]) => (v, env) => [iterate(v).every((x) => f(x, env).some(truthy))];
builtins['any/0'] = () => (v) => [iterate(v).some(truthy)];
builtins['all/0'] = () => (v) => [iterate(v).every(truthy)];
builtins['with_entries/1'] = ([f]) => (v, env) => [Object.fromEntries(Object.entries(v as object).flatMap(([key, value]) => f({ key, value }, env)).map((e) => [String((e as { key: J }).key), (e as { value: J }).value]))];
builtins['recurse/0'] = () => (v) => {
  const rec = (x: J): J[] => [x, ...(x !== null && typeof x === 'object' ? Object.values(x as object).flatMap(rec) : [])];
  return rec(v);
};
builtins['range/1'] = ([n]) => (v, env) => n(v, env).flatMap((x) => Array.from({ length: Math.max(0, Math.ceil(x as number)) }, (_, i) => i));
builtins['range/2'] = ([a, b]) => (v, env) => {
  const s = a(v, env)[0] as number;
  const e = b(v, env)[0] as number;
  return Array.from({ length: Math.max(0, Math.ceil(e - s)) }, (_, i) => s + i);
};
builtins['limit/2'] = ([n, f]) => (v, env) => f(v, env).slice(0, n(v, env)[0] as number);
builtins['first/1'] = ([f]) => (v, env) => f(v, env).slice(0, 1);
builtins['last/1'] = ([f]) => (v, env) => f(v, env).slice(-1);
builtins['error/1'] = ([f]) => (v, env) => {
  throw new JqError(String(f(v, env)[0]));
};
builtins['del/1'] = ([f]) => (v, env) => {
  // Objects and arrays the filter selects are dropped by identity; scalars by marking their paths.
  const clone = JSON.parse(JSON.stringify(v));
  const objs = new Set(f(clone, env).filter((o) => o !== null && typeof o === 'object') as object[]);
  const isObj = (x: J): x is object => x !== null && typeof x === 'object';
  const drop = (x: J): J => {
    if (Array.isArray(x)) return x.filter((y) => !(isObj(y) && objs.has(y))).map(drop);
    if (isObj(x)) return Object.fromEntries(Object.entries(x).filter(([, y]) => !(isObj(y) && objs.has(y))).map(([k, y]) => [k, drop(y)]));
    return x;
  };
  if (objs.size) return [drop(clone)];
  const DEL = '\u0000del';
  const marked = setByPath(JSON.parse(JSON.stringify(v)), f, () => DEL, env);
  const strip = (x: J, m: J): J => {
    if (Array.isArray(x)) return x.filter((_, i) => (m as J[])[i] !== DEL).map((y, i) => strip(y, (m as J[])[i]));
    if (isObj(x)) return Object.fromEntries(Object.entries(x).filter(([k]) => (m as Record<string, J>)[k] !== DEL).map(([k, y]) => [k, strip(y, (m as Record<string, J>)[k])]));
    return x;
  };
  return [strip(v, marked)];
};
fn1('has', (v, k) => (Array.isArray(v) ? (k as number) < v.length : Object.prototype.hasOwnProperty.call(v ?? {}, String(k))));
fn1('contains', (v, x) => (typeof v === 'string' ? v.includes(String(x)) : JSON.stringify(v).includes(JSON.stringify(x).replace(/^[[{]|[\]}]$/g, ''))));
fn1('startswith', (v, x) => String(v).startsWith(String(x)));
fn1('endswith', (v, x) => String(v).endsWith(String(x)));
fn1('ltrimstr', (v, x) => (typeof v === 'string' && v.startsWith(String(x)) ? v.slice(String(x).length) : v));
fn1('rtrimstr', (v, x) => (typeof v === 'string' && v.endsWith(String(x)) ? v.slice(0, v.length - String(x).length) : v));
fn1('split', (v, x) => String(v).split(String(x)));
fn1('join', (v, x) => (v as J[]).map((y) => (y === null ? '' : typeof y === 'string' ? y : JSON.stringify(y))).join(String(x)));
fn1('test', (v, x) => new RegExp(String(x)).test(String(v)));
fn1('index', (v, x) => {
  const i = String(v).indexOf(String(x));
  return i < 0 ? null : i;
});
fn1('getpath', (v, path) => (path as (string | number)[]).reduce((a: J, k) => index(a, k), v));
builtins['test/2'] = ([a, fl]) => (v, env) => [new RegExp(String(a(v, env)[0]), String(fl(v, env)[0]).replace('x', '')).test(String(v))];
builtins['sub/2'] = ([a, b]) => (v, env) => [String(v).replace(new RegExp(String(a(v, env)[0])), String(b(v, env)[0]))];
builtins['gsub/2'] = ([a, b]) => (v, env) => [String(v).replace(new RegExp(String(a(v, env)[0]), 'g'), String(b(v, env)[0]))];
builtins['tostream/0'] = () => () => {
  throw new JqError('opsipelago: tostream is not simulated');
};

// ------------------------------------------------------------------ output

function render(v: J, compact: boolean, raw: boolean, indent = 2, sortKeys = false): string {
  if (raw && typeof v === 'string') return v;
  const norm = (x: J): J => (sortKeys && x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x as object).sort().map((k) => [k, norm((x as Record<string, J>)[k])])) : Array.isArray(x) ? x.map(norm) : x);
  const s = JSON.stringify(norm(v), null, compact ? undefined : indent);
  return s === undefined ? 'null' : s;
}

/** Split concatenated JSON values (`{...}\n{...}`), like jq reads a stream. */
function readValues(text: string): J[] {
  const out: J[] = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    while (i < n && /\s/.test(text[i])) i++;
    if (i >= n) break;
    let j = i;
    if (text[i] === '{' || text[i] === '[') {
      let depth = 0;
      let inStr = false;
      for (; j < n; j++) {
        const c = text[j];
        if (inStr) {
          if (c === '\\') j++;
          else if (c === '"') inStr = false;
        } else if (c === '"') inStr = true;
        else if (c === '{' || c === '[') depth++;
        else if (c === '}' || c === ']') {
          depth--;
          if (!depth) {
            j++;
            break;
          }
        }
      }
    } else if (text[i] === '"') {
      for (j = i + 1; j < n && text[j] !== '"'; j++) if (text[j] === '\\') j++;
      j++;
    } else while (j < n && !/\s/.test(text[j])) j++;
    const chunk = text.slice(i, j);
    try {
      out.push(JSON.parse(chunk));
    } catch {
      const line = text.slice(0, i).split('\n').length;
      throw new SyntaxError(`jq: parse error: Invalid literal at line ${line}, column ${chunk.length + 1}`);
    }
    i = j;
  }
  return out;
}

export const jq: CommandDef = {
  name: 'jq',
  summary: 'command-line JSON processor (filters, -r, -c, -s, -n, -e, --arg)',
  run(ctx) {
    if (ctx.args[0] === '--version' || ctx.args[0] === '-V') {
      ctx.out('jq-1.7.1\n');
      return 0;
    }
    let raw = false;
    let compact = false;
    let slurp = false;
    let nullInput = false;
    let exitStatus = false;
    let join = false;
    let sortKeys = false;
    let tab = false;
    let filter: string | undefined;
    const env: Env = {};
    const files: string[] = [];
    const args = ctx.args;
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === '--arg' || a === '--argjson') {
        const [name, value] = [args[i + 1], args[i + 2]];
        if (name === undefined || value === undefined) {
          ctx.err(`jq: error: ${a} takes two parameters (e.g. ${a} varname value)\n`);
          return 2;
        }
        try {
          env[name] = a === '--arg' ? value : JSON.parse(value);
        } catch {
          ctx.err(`jq: Invalid JSON text passed to --argjson\n`);
          return 2;
        }
        i += 2;
      } else if (a === '--slurpfile' || a === '--rawfile') {
        const [name, file] = [args[i + 1], args[i + 2]];
        if (name === undefined || file === undefined) {
          ctx.err(`jq: ${a} takes two parameters (e.g. ${a} varname filename)\n`);
          return 2;
        }
        let content: string;
        try {
          content = ctx.vfs.readFile(ctx.resolve(file));
        } catch {
          ctx.err(`jq: Bad JSON in ${a} ${name} ${file}: Could not open ${file}: No such file or directory\n`);
          return 2;
        }
        try {
          env[name] = a === '--rawfile' ? content : readValues(content);
        } catch (e) {
          ctx.err(`jq: Bad JSON in ${a} ${name} ${file}: ${(e as Error).message.replace(/^jq: (parse )?error[^:]*: /, '')}\n`);
          return 2;
        }
        i += 2;
      } else if (/^-[rcsneSjCaM]+$/.test(a)) {
        raw ||= a.includes('r') || a.includes('j');
        join ||= a.includes('j');
        compact ||= a.includes('c');
        slurp ||= a.includes('s');
        nullInput ||= a.includes('n');
        exitStatus ||= a.includes('e');
        sortKeys ||= a.includes('S');
      } else if (a === '--raw-output') raw = true;
      else if (a === '--compact-output') compact = true;
      else if (a === '--slurp') slurp = true;
      else if (a === '--null-input') nullInput = true;
      else if (a === '--exit-status') exitStatus = true;
      else if (a === '--sort-keys') sortKeys = true;
      else if (a === '--tab') tab = true;
      else if (a.startsWith('-') && a !== '-' && filter === undefined) {
        ctx.err(`jq: Unknown arguments: ${a}\nUse jq --help for help with command-line options,\nor see the jq manpage, or online docs  at https://jqlang.github.io/jq\n`);
        return 2;
      } else if (filter === undefined) filter = a;
      else files.push(a);
    }
    // Without a filter jq prints its input when that comes from a pipe.
    if (filter === undefined && ctx.stdin) filter = '.';
    if (filter === undefined) {
      ctx.err('Usage:\tjq [OPTIONS] FILTER [FILES...]\n\tjq [OPTIONS] --args FILTER [ARGUMENTS...]\n');
      return 2;
    }
    let f: Filter;
    try {
      f = parse(filter);
    } catch (e) {
      ctx.err(`jq: error: ${(e as Error).message}:\n${filter}\njq: 1 compile error\n`);
      return 3;
    }
    let text = '';
    if (!files.length) text = ctx.stdin;
    for (const file of files) {
      try {
        text += ctx.vfs.readFile(ctx.resolve(file)) + '\n';
      } catch {
        ctx.err(`jq: error: Could not open ${file}: No such file or directory\n`);
        return 2;
      }
    }
    let inputs: J[];
    try {
      inputs = nullInput ? [null] : readValues(text);
    } catch (e) {
      ctx.err((e as Error).message + '\n');
      return 2;
    }
    if (slurp && !nullInput) inputs = [inputs];
    let last: J = undefined;
    let code = 0;
    for (const input of inputs) {
      try {
        for (const out of f(input, env)) {
          last = out;
          ctx.out(render(out, compact, raw, tab ? 1 : 2, sortKeys).replace(tab ? /^( +)/gm : /$^/, (m) => '\t'.repeat(m.length)) + (join ? '' : '\n'));
        }
      } catch (e) {
        if (!(e instanceof JqError)) throw e;
        ctx.err(`jq: error (at ${files.length ? files[files.length - 1] : '<stdin>'}:${text.replace(/\n+$/, '').split('\n').length}): ${e.message}\n`);
        code = 5;
      }
    }
    if (code) return code;
    if (exitStatus) return last === undefined ? 4 : truthy(last) ? 0 : 1;
    return 0;
  },
};
