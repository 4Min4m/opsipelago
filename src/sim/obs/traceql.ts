/**
 * TraceQL (Tempo 2.6 subset): spanset filters `{ ... }` with intrinsics (`name`, `status`, `duration`, `kind`,
 * `statusMessage`, `rootName`, `rootServiceName`, `traceDuration`, and the scoped `span:`/`trace:` forms) and
 * attributes (`span.x`, `resource.x`, `.x`), comparisons (= != > >= < <= =~ !~), && || ! and parentheses;
 * spanset operators && || and the structural > >> < << ~; pipelines with count(), avg/min/max/sum(field)
 * comparisons, select(...) and further filters. Metrics queries (`| rate()`...) and `by()` say they are not
 * simulated.
 */
import type { AttrValue } from './types';
import { traceSummary, type Span, type Trace } from './traces';

export class TraceQLError extends Error {}

// ---------------------------------------------------------------- lexer

type Tok = { k: 'str' | 'num' | 'dur' | 'id' | 'op' | 'eof'; v: string; n?: number; col: number };

const DUR = /^(\d+(?:\.\d+)?)(ns|us|µs|ms|s|m|h)/;
const DUR_MS: Record<string, number> = { ns: 1e-6, us: 1e-3, 'µs': 1e-3, ms: 1, s: 1000, m: 60000, h: 3600000 };
const OPS = ['>>', '<<', '&&', '||', '!=', '>=', '<=', '=~', '!~', '!>>', '!<<', '!>', '!<', '!~', '{', '}', '(', ')', '|', ',', '=', '>', '<', '!', '~', '-'];

function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const col = i + 1;
    if (c === '"' || c === '`') {
      let j = i + 1;
      let v = '';
      while (j < src.length && src[j] !== c) {
        if (src[j] === '\\' && c === '"' && j + 1 < src.length) {
          const e = src[j + 1];
          v += e === 'n' ? '\n' : e === 't' ? '\t' : e;
          j += 2;
        } else v += src[j++];
      }
      if (j >= src.length) throw new TraceQLError(`parse error at line 1, col ${col}: literal not terminated`);
      out.push({ k: 'str', v, col });
      i = j + 1;
      continue;
    }
    const d = DUR.exec(src.slice(i));
    if (d && !/[A-Za-z0-9_.]/.test(src[i + d[0].length] ?? '')) {
      out.push({ k: 'dur', v: d[0], n: Number(d[1]) * DUR_MS[d[2]], col });
      i += d[0].length;
      continue;
    }
    const num = /^\d+(?:\.\d+)?/.exec(src.slice(i));
    if (num) {
      out.push({ k: 'num', v: num[0], n: Number(num[0]), col });
      i += num[0].length;
      continue;
    }
    const id = /^(?:span|resource|trace|event|link|instrumentation)?(?::[A-Za-z]+|\.(?:[A-Za-z0-9_\-./]+|"[^"]*"))|^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i));
    if (id && id[0]) {
      out.push({ k: 'id', v: id[0].replace(/\."([^"]*)"$/, '.$1'), col });
      i += id[0].length;
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) throw new TraceQLError(`parse error at line 1, col ${col}: syntax error: unexpected $unk`);
    out.push({ k: 'op', v: op, col });
    i += op.length;
  }
  out.push({ k: 'eof', v: '', col: src.length + 1 });
  return out;
}

// ---------------------------------------------------------------- AST

type Value = { t: 'str'; v: string } | { t: 'num'; v: number } | { t: 'dur'; v: number } | { t: 'bool'; v: boolean } | { t: 'status'; v: string } | { t: 'kind'; v: string } | { t: 'nil' };
type Operand = { field: string } | { lit: Value };
type Cond = { op: 'and' | 'or'; a: Cond; b: Cond } | { op: 'not'; a: Cond } | { op: 'cmp'; cmp: string; l: Operand; r: Operand } | { op: 'exists'; field: string };
type SpansetExpr = { op: 'filter'; cond?: Cond } | { op: string; a: SpansetExpr; b: SpansetExpr };
type Stage = { kind: 'filter'; e: SpansetExpr } | { kind: 'agg'; fn: string; field?: string; cmp: string; value: Value } | { kind: 'select'; fields: string[] };
export interface TraceQLQuery {
  expr: SpansetExpr;
  stages: Stage[];
  /** Attributes the query refers to (shown with each matched span, as Tempo does). */
  fields: string[];
}

const STATUS = ['error', 'ok', 'unset'];
const KINDS = ['server', 'client', 'internal', 'producer', 'consumer', 'unspecified'];
const INTRINSICS: Record<string, string> = {
  name: 'name', status: 'status', statusMessage: 'statusMessage', duration: 'duration', kind: 'kind', rootName: 'rootName', rootServiceName: 'rootServiceName', traceDuration: 'traceDuration',
  'span:name': 'name', 'span:status': 'status', 'span:statusMessage': 'statusMessage', 'span:duration': 'duration', 'span:kind': 'kind', 'span:id': 'spanID', 'span:parentID': 'parentID',
  'trace:rootName': 'rootName', 'trace:rootService': 'rootServiceName', 'trace:duration': 'traceDuration', 'trace:id': 'traceID',
};

class Parser {
  i = 0;
  fields = new Set<string>();
  constructor(private toks: Tok[]) {}
  peek(o = 0) {
    return this.toks[this.i + o];
  }
  next() {
    return this.toks[this.i++];
  }
  fail(t: Tok, expecting?: string): never {
    const what = t.k === 'eof' ? '$end' : t.k === 'str' ? 'STRING' : t.k === 'num' ? (Number.isInteger(t.n) ? 'INTEGER' : 'FLOAT') : t.k === 'dur' ? 'DURATION' : t.k === 'id' ? 'IDENTIFIER' : t.v === '{' ? 'OPEN_BRACE' : t.v === '}' ? 'CLOSE_BRACE' : t.v === '(' ? 'OPEN_PARENS' : t.v === ')' ? 'CLOSE_PARENS' : t.v === '|' ? 'PIPE' : `"${t.v}"`;
    throw new TraceQLError(`parse error at line 1, col ${t.col}: syntax error: unexpected ${what}${expecting ? `, expecting ${expecting}` : ''}`);
  }
  isOp(v: string, o = 0) {
    const t = this.peek(o);
    return t.k === 'op' && t.v === v;
  }
  eat(v: string, expecting?: string) {
    if (!this.isOp(v)) this.fail(this.peek(), expecting ?? v);
    return this.next();
  }

  query(): TraceQLQuery {
    const expr = this.spansetOr();
    const stages: Stage[] = [];
    while (this.isOp('|')) {
      this.next();
      stages.push(this.stage());
    }
    if (this.peek().k !== 'eof') this.fail(this.peek());
    return { expr, stages, fields: [...this.fields] };
  }

  spansetOr(): SpansetExpr {
    let a = this.spansetAnd();
    while (this.isOp('||')) {
      this.next();
      a = { op: '||', a, b: this.spansetAnd() };
    }
    return a;
  }
  spansetAnd(): SpansetExpr {
    let a = this.spansetStruct();
    while (this.isOp('&&')) {
      this.next();
      a = { op: '&&', a, b: this.spansetStruct() };
    }
    return a;
  }
  spansetStruct(): SpansetExpr {
    let a = this.spansetTerm();
    for (;;) {
      const t = this.peek();
      if (t.k === 'op' && ['>', '>>', '<', '<<', '~'].includes(t.v)) {
        this.next();
        a = { op: t.v, a, b: this.spansetTerm() };
      } else if (t.k === 'op' && t.v.startsWith('!') && ['!>', '!>>', '!<', '!<<', '!~'].includes(t.v)) {
        throw new TraceQLError(`opsipelago: TraceQL negated structural operators (${t.v}) are not simulated`);
      } else return a;
    }
  }
  spansetTerm(): SpansetExpr {
    if (this.isOp('(')) {
      this.next();
      const e = this.spansetOr();
      this.eat(')', 'CLOSE_PARENS');
      return e;
    }
    this.eat('{', 'OPEN_BRACE');
    if (this.isOp('}')) {
      this.next();
      return { op: 'filter' };
    }
    const cond = this.condOr();
    this.eat('}', 'CLOSE_BRACE');
    return { op: 'filter', cond };
  }

  condOr(): Cond {
    let a = this.condAnd();
    while (this.isOp('||')) {
      this.next();
      a = { op: 'or', a, b: this.condAnd() };
    }
    return a;
  }
  condAnd(): Cond {
    let a = this.condUnary();
    while (this.isOp('&&')) {
      this.next();
      a = { op: 'and', a, b: this.condUnary() };
    }
    return a;
  }
  condUnary(): Cond {
    if (this.isOp('!')) {
      this.next();
      return { op: 'not', a: this.condUnary() };
    }
    if (this.isOp('(')) {
      this.next();
      const c = this.condOr();
      this.eat(')', 'CLOSE_PARENS');
      return c;
    }
    const l = this.operand();
    const t = this.peek();
    if (t.k === 'op' && ['=', '!=', '>', '>=', '<', '<=', '=~', '!~'].includes(t.v)) {
      this.next();
      return { op: 'cmp', cmp: t.v, l, r: this.operand() };
    }
    if ('field' in l) return { op: 'exists', field: l.field };
    return this.fail(t);
  }
  operand(): Operand {
    const t = this.next();
    if (t.k === 'str') return { lit: { t: 'str', v: t.v } };
    if (t.k === 'num') return { lit: { t: 'num', v: t.n! } };
    if (t.k === 'dur') return { lit: { t: 'dur', v: t.n! } };
    if (t.k === 'op' && t.v === '-') {
      const n = this.next();
      if (n.k === 'num') return { lit: { t: 'num', v: -n.n! } };
      if (n.k === 'dur') return { lit: { t: 'dur', v: -n.n! } };
      this.fail(n);
    }
    if (t.k === 'id') {
      if (t.v === 'true' || t.v === 'false') return { lit: { t: 'bool', v: t.v === 'true' } };
      if (t.v === 'nil') return { lit: { t: 'nil' } };
      if (STATUS.includes(t.v)) return { lit: { t: 'status', v: t.v } };
      if (KINDS.includes(t.v)) return { lit: { t: 'kind', v: t.v } };
      if (t.v in INTRINSICS) return { field: INTRINSICS[t.v] };
      if (/^(span|resource)?\./.test(t.v)) {
        this.fields.add(t.v);
        return { field: t.v };
      }
      if (/^(event|link|instrumentation)[.:]/.test(t.v)) throw new TraceQLError(`opsipelago: TraceQL ${t.v.split(/[.:]/)[0]} attributes are not simulated`);
      if (/^\w+:/.test(t.v)) throw new TraceQLError(`parse error at line 1, col ${t.col}: unknown intrinsic: ${t.v}`);
    }
    return this.fail(t);
  }

  stage(): Stage {
    const t = this.peek();
    if (t.k === 'op' && (t.v === '{' || t.v === '(')) return { kind: 'filter', e: this.spansetOr() };
    if (t.k !== 'id') this.fail(t);
    const fn = this.next().v;
    if (['rate', 'count_over_time', 'quantile_over_time', 'histogram_over_time', 'min_over_time', 'max_over_time', 'avg_over_time', 'compare'].includes(fn)) throw new TraceQLError(`opsipelago: TraceQL metrics queries (| ${fn}()) are not simulated; search for traces, or ask Prometheus`);
    if (fn === 'by' || fn === 'coalesce') throw new TraceQLError(`opsipelago: TraceQL ${fn}() is not simulated`);
    if (fn === 'select') {
      this.eat('(', 'OPEN_PARENS');
      const fields: string[] = [];
      for (;;) {
        const o = this.operand();
        if (!('field' in o)) this.fail(this.toks[this.i - 1]);
        fields.push(o.field);
        if (this.isOp(',')) this.next();
        else break;
      }
      this.eat(')', 'CLOSE_PARENS');
      return { kind: 'select', fields };
    }
    if (!['count', 'avg', 'min', 'max', 'sum'].includes(fn)) this.fail(this.toks[this.i - 1]);
    this.eat('(', 'OPEN_PARENS');
    let field: string | undefined;
    if (fn !== 'count') {
      const o = this.operand();
      if (!('field' in o)) this.fail(this.toks[this.i - 1]);
      field = o.field;
    }
    this.eat(')', 'CLOSE_PARENS');
    const c = this.next();
    if (c.k !== 'op' || !['=', '!=', '>', '>=', '<', '<='].includes(c.v)) this.fail(c);
    const o = this.operand();
    if (!('lit' in o)) this.fail(this.toks[this.i - 1]);
    return { kind: 'agg', fn, field, cmp: c.v, value: o.lit };
  }
}

export function parseTraceQL(q: string): TraceQLQuery {
  const trimmed = q.trim();
  if (!trimmed) return { expr: { op: 'filter' }, stages: [], fields: [] };
  return new Parser(lex(trimmed)).query();
}

// ---------------------------------------------------------------- evaluation

type Ctx = { tr: Trace; byId: Map<string, Span>; sum: ReturnType<typeof traceSummary> };

function fieldValue(ctx: Ctx, s: Span, f: string): Value {
  switch (f) {
    case 'name':
      return { t: 'str', v: s.name };
    case 'status':
      return { t: 'status', v: s.status };
    case 'statusMessage':
      return { t: 'str', v: s.statusMessage ?? '' };
    case 'duration':
      return { t: 'dur', v: s.duration };
    case 'kind':
      return { t: 'kind', v: s.kind };
    case 'rootName':
      return { t: 'str', v: ctx.sum.rootName };
    case 'rootServiceName':
      return { t: 'str', v: ctx.sum.rootService };
    case 'traceDuration':
      return { t: 'dur', v: ctx.sum.duration };
    case 'spanID':
      return { t: 'str', v: s.spanId };
    case 'parentID':
      return s.parentId ? { t: 'str', v: s.parentId } : { t: 'nil' };
    case 'traceID':
      return { t: 'str', v: ctx.tr.traceId };
  }
  const m = /^(span|resource)?\.(.+)$/.exec(f)!;
  const raw = m[1] === 'resource' ? s.resource[m[2]] : m[1] === 'span' ? s.attrs[m[2]] : (s.attrs[m[2]] ?? s.resource[m[2]]);
  if (raw === undefined) return { t: 'nil' };
  return typeof raw === 'number' ? { t: 'num', v: raw } : typeof raw === 'boolean' ? { t: 'bool', v: raw } : { t: 'str', v: raw };
}

const regexCache = new Map<string, RegExp>();
function fullMatch(pattern: string, s: string): boolean {
  let re = regexCache.get(pattern);
  if (!re) {
    try {
      re = new RegExp(`^(?:${pattern})$`, 's');
    } catch {
      throw new TraceQLError(`invalid regex: ${pattern}`);
    }
    regexCache.set(pattern, re);
  }
  return re.test(s);
}

function compare(cmp: string, a: Value, b: Value): boolean {
  if (b.t === 'nil') {
    // `x = nil` / `x != nil`: whether the attribute is missing.
    return cmp === '=' ? a.t === 'nil' : cmp === '!=' ? a.t !== 'nil' : false;
  }
  // A missing attribute matches no other comparison (not even !=).
  if (a.t === 'nil') return false;
  if (cmp === '=~' || cmp === '!~') {
    if (a.t !== 'str' || b.t !== 'str') return false;
    const m = fullMatch(b.v, a.v);
    return cmp === '=~' ? m : !m;
  }
  const num = (v: Value) => (v.t === 'num' || v.t === 'dur' ? v.v : undefined);
  const x = num(a);
  const y = num(b);
  if (x !== undefined && y !== undefined) {
    return cmp === '=' ? x === y : cmp === '!=' ? x !== y : cmp === '>' ? x > y : cmp === '>=' ? x >= y : cmp === '<' ? x < y : x <= y;
  }
  if (a.t === 'str' && b.t === 'str') {
    return cmp === '=' ? a.v === b.v : cmp === '!=' ? a.v !== b.v : cmp === '>' ? a.v > b.v : cmp === '>=' ? a.v >= b.v : cmp === '<' ? a.v < b.v : a.v <= b.v;
  }
  // status, kind and booleans compare with = and != only, and only with their own type.
  if (a.t !== b.t) return false;
  const va = String((a as { v: unknown }).v);
  const vb = String((b as { v: unknown }).v);
  return cmp === '=' ? va === vb : cmp === '!=' ? va !== vb : false;
}

function test(ctx: Ctx, s: Span, c: Cond): boolean {
  switch (c.op) {
    case 'and':
      return test(ctx, s, c.a) && test(ctx, s, c.b);
    case 'or':
      return test(ctx, s, c.a) || test(ctx, s, c.b);
    case 'not':
      return !test(ctx, s, c.a);
    case 'exists':
      return fieldValue(ctx, s, c.field).t !== 'nil';
    case 'cmp': {
      const v = (o: Operand) => ('lit' in o ? o.lit : fieldValue(ctx, s, o.field));
      return compare(c.cmp, v(c.l), v(c.r));
    }
  }
}

function ancestors(ctx: Ctx, s: Span): Span[] {
  const out: Span[] = [];
  let p = s.parentId ? ctx.byId.get(s.parentId) : undefined;
  while (p) {
    out.push(p);
    p = p.parentId ? ctx.byId.get(p.parentId) : undefined;
  }
  return out;
}

function evalSet(ctx: Ctx, e: SpansetExpr, within: Span[]): Span[] {
  if (e.op === 'filter') {
    const { cond } = e as { cond?: Cond };
    return cond ? within.filter((s) => test(ctx, s, cond)) : within;
  }
  const { a: ea, b: eb } = e as { a: SpansetExpr; b: SpansetExpr };
  const a = evalSet(ctx, ea, within);
  const b = evalSet(ctx, eb, within);
  const union = (x: Span[], y: Span[]) => [...new Set([...x, ...y])];
  switch (e.op) {
    case '&&':
      return a.length && b.length ? union(a, b) : [];
    case '||':
      return union(a, b);
    case '>':
      return b.filter((s) => a.some((p) => p.spanId === s.parentId));
    case '>>':
      return b.filter((s) => ancestors(ctx, s).some((p) => a.includes(p)));
    case '<':
      return b.filter((p) => a.some((s) => s.parentId === p.spanId));
    case '<<':
      return b.filter((p) => a.some((s) => ancestors(ctx, s).includes(p)));
    case '~':
      return b.filter((s) => a.some((o) => o !== s && o.parentId === s.parentId));
  }
  return [];
}

export interface Match {
  trace: Trace;
  spans: Span[];
  /** Attributes to show with each span. */
  show: string[];
}

/** The spans of a trace the query matches (undefined: the trace does not match). */
export function matchTrace(q: TraceQLQuery, tr: Trace): Match | undefined {
  const ctx: Ctx = { tr, byId: new Map(tr.spans.map((s) => [s.spanId, s])), sum: traceSummary(tr) };
  let set = evalSet(ctx, q.expr, tr.spans);
  const show = [...q.fields];
  for (const st of q.stages) {
    if (!set.length) return undefined;
    if (st.kind === 'filter') set = evalSet(ctx, st.e, set);
    else if (st.kind === 'select') show.push(...st.fields.filter((f) => !show.includes(f)));
    else {
      let v: number;
      if (st.fn === 'count') v = set.length;
      else {
        const nums = set.map((s) => fieldValue(ctx, s, st.field!)).filter((x): x is { t: 'num' | 'dur'; v: number } => x.t === 'num' || x.t === 'dur').map((x) => x.v);
        if (!nums.length) return undefined;
        v = st.fn === 'avg' ? nums.reduce((s, x) => s + x, 0) / nums.length : st.fn === 'min' ? Math.min(...nums) : st.fn === 'max' ? Math.max(...nums) : nums.reduce((s, x) => s + x, 0);
      }
      const kind = st.field === 'duration' || st.field === 'traceDuration' ? 'dur' : 'num';
      if (!compare(st.cmp, { t: kind, v } as Value, st.value)) return undefined;
    }
  }
  return set.length ? { trace: tr, spans: set, show } : undefined;
}

/** Attribute value of a span for display (`span.http.route` → "/checkout"). */
export function shownValue(tr: Trace, s: Span, f: string): AttrValue | undefined {
  const v = fieldValue({ tr, byId: new Map(), sum: traceSummary(tr) }, s, f);
  if (v.t === 'nil') return undefined;
  if (v.t === 'dur') return v.v;
  return v.v;
}
