/**
 * The Groovy that Jenkinsfiles use: command calls (`sh 'x'`, `agent any`), calls with named arguments and
 * trailing closures (`stage('Build') { … }`), strings with `${…}` interpolation, lists, maps, `def`,
 * `if`/`else`, `for (x in list)`, `try`/`catch`, `return`, the usual operators and string/list methods.
 * Positions are kept: Jenkins' compile errors quote the line with a caret.
 */

export interface Pos {
  line: number;
  col: number;
}

export type Expr =
  | { k: 'str'; parts: (string | Expr)[]; gstring: boolean; pos: Pos }
  | { k: 'num'; v: number; pos: Pos }
  | { k: 'bool'; v: boolean; pos: Pos }
  | { k: 'null'; pos: Pos }
  | { k: 'list'; items: Expr[]; pos: Pos }
  | { k: 'map'; entries: [string, Expr][]; pos: Pos }
  | { k: 'id'; name: string; pos: Pos }
  | { k: 'prop'; obj: Expr; name: string; safe: boolean; pos: Pos }
  | { k: 'index'; obj: Expr; idx: Expr; pos: Pos }
  | { k: 'call'; callee: Expr; args: Arg[]; closure?: Block; parens: boolean; pos: Pos }
  | { k: 'un'; op: '!' | '-'; e: Expr; pos: Pos }
  | { k: 'bin'; op: string; l: Expr; r: Expr; pos: Pos }
  | { k: 'tern'; c: Expr; a: Expr; b: Expr; pos: Pos }
  | { k: 'closure'; params: string[]; body: Block; pos: Pos };

export interface Arg {
  name?: string;
  value: Expr;
}

export type Stmt =
  | { k: 'expr'; e: Expr; pos: Pos }
  | { k: 'def'; name: string; value?: Expr; pos: Pos }
  | { k: 'assign'; target: Expr; op: '=' | '+='; value: Expr; pos: Pos }
  | { k: 'if'; cond: Expr; then: Block; else?: Block; pos: Pos }
  | { k: 'return'; value?: Expr; pos: Pos }
  | { k: 'for'; name: string; iter: Expr; body: Block; pos: Pos }
  | { k: 'try'; body: Block; catchName?: string; catchBody?: Block; finallyBody?: Block; pos: Pos };

export interface Block {
  stmts: Stmt[];
  pos: Pos;
  end: Pos;
}

export class GroovyError extends Error {
  constructor(
    message: string,
    public pos: Pos,
  ) {
    super(message);
  }
}

// ------------------------------------------------------------------ lexer

type TokKind = 'id' | 'num' | 'str' | 'op' | 'nl' | 'eof';

interface Tok {
  kind: TokKind;
  v: string;
  pos: Pos;
  /** Strings: the parsed parts (text, or `${…}` source with its position). */
  parts?: (string | { src: string; pos: Pos; simple: boolean })[];
  gstring?: boolean;
}

const OPS = ['==~', '=~', '?.', '...', '..', '==', '!=', '<=', '>=', '&&', '||', '+=', '-=', '->', '?:', '++', '--', '<<', '{', '}', '(', ')', '[', ']', ',', ':', '.', ';', '=', '!', '?', '+', '-', '*', '/', '%', '<', '>', '&', '|'];

const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', '\\': '\\', "'": "'", '"': '"', $: '$', '/': '/' };

export function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  let line = 1;
  let col = 1;
  const adv = (n = 1) => {
    for (let k = 0; k < n; k++) {
      if (src[i] === '\n') {
        line++;
        col = 1;
      } else col++;
      i++;
    }
  };
  while (i < src.length) {
    const c = src[i];
    const pos = { line, col };
    if (c === '\n') {
      out.push({ kind: 'nl', v: '\n', pos });
      adv();
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      adv();
      continue;
    }
    if (c === '\\' && src[i + 1] === '\n') {
      adv(2);
      continue;
    }
    if (src.startsWith('//', i)) {
      while (i < src.length && src[i] !== '\n') adv();
      continue;
    }
    if (src.startsWith('/*', i)) {
      const end = src.indexOf('*/', i + 2);
      if (end < 0) throw new GroovyError('unexpected token: /*', pos);
      adv(end + 2 - i);
      continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i;
      while (j < src.length && /[\w$]/.test(src[j])) j++;
      out.push({ kind: 'id', v: src.slice(i, j), pos });
      adv(j - i);
      continue;
    }
    if (/\d/.test(c)) {
      let j = i;
      while (j < src.length && /[\d.]/.test(src[j]) && !(src[j] === '.' && !/\d/.test(src[j + 1] ?? ''))) j++;
      while (j < src.length && /[LlGgDdFf]/.test(src[j])) j++;
      out.push({ kind: 'num', v: src.slice(i, j).replace(/[LlGgDdFf]$/, ''), pos });
      adv(j - i);
      continue;
    }
    if (c === '"' || c === "'") {
      const triple = src.startsWith(c.repeat(3), i);
      const q = triple ? c.repeat(3) : c;
      const interp = c === '"';
      adv(q.length);
      const parts: Tok['parts'] = [];
      let text = '';
      let closed = false;
      while (i < src.length) {
        if (src.startsWith(q, i)) {
          adv(q.length);
          closed = true;
          break;
        }
        const ch = src[i];
        if (ch === '\n' && !triple) break;
        if (ch === '\\') {
          const nx = src[i + 1];
          if (nx === '\n') {
            adv(2);
            continue;
          }
          if (nx in ESCAPES) {
            text += ESCAPES[nx];
            adv(2);
            continue;
          }
          if (nx === 'u' && /^[0-9a-fA-F]{4}$/.test(src.slice(i + 2, i + 6))) {
            text += String.fromCharCode(parseInt(src.slice(i + 2, i + 6), 16));
            adv(6);
            continue;
          }
          throw new GroovyError(`unexpected char: '\\'`, { line, col });
        }
        if (interp && ch === '$' && src[i + 1] === '{') {
          if (text) parts.push(text);
          text = '';
          const start = { line, col: col + 2 };
          adv(2);
          let depth = 1;
          let j = i;
          let inStr: string | null = null;
          while (j < src.length) {
            const d = src[j];
            if (inStr) {
              if (d === '\\') j++;
              else if (d === inStr) inStr = null;
            } else if (d === '"' || d === "'") inStr = d;
            else if (d === '{') depth++;
            else if (d === '}' && --depth === 0) break;
            j++;
          }
          if (j >= src.length) throw new GroovyError('unexpected token: ${', start);
          parts.push({ src: src.slice(i, j), pos: start, simple: false });
          adv(j + 1 - i);
          continue;
        }
        if (interp && ch === '$' && /[A-Za-z_]/.test(src[i + 1] ?? '')) {
          if (text) parts.push(text);
          text = '';
          const start = { line, col: col + 1 };
          let j = i + 1;
          // `$a.b.c`: a dotted path, but not a trailing dot or a method call.
          for (;;) {
            while (j < src.length && /\w/.test(src[j])) j++;
            if (src[j] === '.' && /[A-Za-z_]/.test(src[j + 1] ?? '')) {
              let k = j + 1;
              while (k < src.length && /\w/.test(src[k])) k++;
              if (src[k] === '(') break;
              j++;
              continue;
            }
            break;
          }
          parts.push({ src: src.slice(i + 1, j), pos: start, simple: true });
          adv(j - i);
          continue;
        }
        text += ch;
        adv();
      }
      if (!closed) throw new GroovyError(triple ? 'unexpected end of file' : 'expecting anything but \'\\n\'; got it anyway', pos);
      if (text || !parts.length) parts.push(text);
      const gstring = parts.some((p) => typeof p !== 'string');
      out.push({ kind: 'str', v: parts.map((p) => (typeof p === 'string' ? p : '')).join(''), pos, parts, gstring });
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) throw new GroovyError(`unexpected char: '${c}'`, pos);
    out.push({ kind: 'op', v: op, pos });
    adv(op.length);
  }
  out.push({ kind: 'eof', v: '', pos: { line, col } });
  return out;
}

// ------------------------------------------------------------------ parser

const BIN_PREC: Record<string, number> = { '||': 1, '&&': 2, '|': 3, '&': 4, '==': 5, '!=': 5, '=~': 5, '==~': 5, '<': 6, '>': 6, '<=': 6, '>=': 6, in: 6, '+': 7, '-': 7, '*': 8, '/': 8, '%': 8 };
const KEYWORDS = new Set(['def', 'if', 'else', 'return', 'for', 'while', 'try', 'catch', 'finally', 'in', 'true', 'false', 'null', 'new', 'import', 'class', 'switch']);

class Parser {
  i = 0;
  constructor(private toks: Tok[]) {}

  peek(n = 0): Tok {
    return this.toks[Math.min(this.i + n, this.toks.length - 1)];
  }
  next(): Tok {
    return this.toks[this.i++];
  }
  isOp(v: string, n = 0): boolean {
    const t = this.peek(n);
    return t.kind === 'op' && t.v === v;
  }
  skipNl(): void {
    while (this.peek().kind === 'nl' || this.isOp(';')) this.i++;
  }
  expect(v: string): Tok {
    const t = this.peek();
    if (t.kind !== 'op' || t.v !== v) throw new GroovyError(`expecting '${v}', found '${t.kind === 'nl' ? '\\n' : t.kind === 'eof' ? '<EOF>' : t.v}'`, t.pos);
    return this.next();
  }

  program(): Block {
    const pos = this.peek().pos;
    const stmts: Stmt[] = [];
    this.skipNl();
    while (this.peek().kind !== 'eof') {
      stmts.push(this.statement());
      this.endOfStatement();
    }
    return { stmts, pos, end: this.peek().pos };
  }

  endOfStatement(): void {
    const t = this.peek();
    if (t.kind === 'nl' || this.isOp(';')) return this.skipNl();
    if (t.kind === 'eof' || this.isOp('}')) return;
    throw new GroovyError(`unexpected token: ${t.v}`, t.pos);
  }

  block(): Block {
    const open = this.expect('{');
    const stmts: Stmt[] = [];
    this.skipNl();
    while (!this.isOp('}')) {
      if (this.peek().kind === 'eof') throw new GroovyError('unexpected token: <EOF>', open.pos);
      stmts.push(this.statement());
      this.endOfStatement();
    }
    const end = this.next().pos;
    return { stmts, pos: open.pos, end };
  }

  statement(): Stmt {
    const t = this.peek();
    if (t.kind === 'id') {
      if (t.v === 'def' || (/^(String|int|boolean|Integer|Boolean|List|Map)$/.test(t.v) && this.peek(1).kind === 'id')) {
        this.next();
        const name = this.next();
        if (name.kind !== 'id') throw new GroovyError(`unexpected token: ${name.v}`, name.pos);
        if (this.isOp('=')) {
          this.next();
          this.skipNl();
          return { k: 'def', name: name.v, value: this.expr(), pos: t.pos };
        }
        return { k: 'def', name: name.v, pos: t.pos };
      }
      if (t.v === 'if') {
        this.next();
        this.expect('(');
        this.skipNl();
        const cond = this.expr();
        this.skipNl();
        this.expect(')');
        this.skipNlOnly();
        const then = this.isOp('{') ? this.block() : this.single();
        let save = this.i;
        this.skipNlOnly();
        if (this.peek().kind === 'id' && this.peek().v === 'else') {
          this.next();
          this.skipNlOnly();
          let els: Block;
          if (this.peek().kind === 'id' && this.peek().v === 'if') {
            const p = this.peek().pos;
            els = { stmts: [this.statement()], pos: p, end: this.peek().pos };
          } else els = this.isOp('{') ? this.block() : this.single();
          return { k: 'if', cond, then, else: els, pos: t.pos };
        }
        this.i = save;
        save = 0;
        return { k: 'if', cond, then, pos: t.pos };
      }
      if (t.v === 'return') {
        this.next();
        if (this.peek().kind === 'nl' || this.isOp('}') || this.isOp(';') || this.peek().kind === 'eof') return { k: 'return', pos: t.pos };
        return { k: 'return', value: this.expr(), pos: t.pos };
      }
      if (t.v === 'for') {
        this.next();
        this.expect('(');
        if (this.peek().v === 'def' || this.peek().v === 'String') this.next();
        const name = this.next();
        const inTok = this.next();
        if (name.kind !== 'id' || inTok.v !== 'in') throw new GroovyError('opsipelago: only `for (x in list)` loops are simulated', t.pos);
        const iter = this.expr();
        this.expect(')');
        this.skipNlOnly();
        return { k: 'for', name: name.v, iter, body: this.block(), pos: t.pos };
      }
      if (t.v === 'try') {
        this.next();
        this.skipNlOnly();
        const body = this.block();
        const s: Stmt = { k: 'try', body, pos: t.pos };
        this.skipNlOnly();
        if (this.peek().v === 'catch') {
          this.next();
          this.expect('(');
          let name = this.next();
          if (this.peek().kind === 'id') name = this.next();
          this.expect(')');
          this.skipNlOnly();
          s.catchName = name.v;
          s.catchBody = this.block();
          this.skipNlOnly();
        }
        if (this.peek().v === 'finally') {
          this.next();
          this.skipNlOnly();
          s.finallyBody = this.block();
        }
        return s;
      }
      if (t.v === 'while' || t.v === 'switch' || t.v === 'class' || t.v === 'import' || t.v === 'new') throw new GroovyError(`opsipelago: \`${t.v}\` is not simulated in Jenkinsfiles`, t.pos);
    }
    const e = this.expr(true);
    if (this.isOp('=') || this.isOp('+=')) {
      const op = this.next().v as '=' | '+=';
      if (e.k !== 'id' && e.k !== 'prop' && e.k !== 'index') throw new GroovyError('Invalid assignment', e.pos);
      this.skipNl();
      return { k: 'assign', target: e, op, value: this.expr(), pos: e.pos };
    }
    return { k: 'expr', e, pos: e.pos };
  }

  /** Newlines only (not `;`): between `)` and `{` of an if, or before `else`. */
  skipNlOnly(): void {
    while (this.peek().kind === 'nl') this.i++;
  }

  single(): Block {
    const p = this.peek().pos;
    return { stmts: [this.statement()], pos: p, end: this.peek().pos };
  }

  /** An expression; at statement level, a name followed by an argument on the same line is a command call. */
  expr(statement = false): Expr {
    const e = this.ternary();
    if (statement && (e.k === 'id' || e.k === 'prop') && this.startsArgument()) return this.commandCall(e);
    return e;
  }

  startsArgument(): boolean {
    const t = this.peek();
    if (t.kind === 'str' || t.kind === 'num') return true;
    if (t.kind === 'id') return !['in', 'else', 'catch', 'finally'].includes(t.v);
    if (t.kind === 'op') return t.v === '[' || t.v === '!';
    return false;
  }

  commandCall(callee: Expr): Expr {
    const args = this.args(null);
    const e: Expr = { k: 'call', callee, args, parens: false, pos: callee.pos };
    if (this.isOp('{')) e.closure = this.closureBlock();
    return e;
  }

  /** Arguments until `)` (with parens) or the end of the line (command calls). */
  args(close: string | null): Arg[] {
    const out: Arg[] = [];
    if (close) this.skipNl();
    if (close && this.isOp(close)) return out;
    for (;;) {
      const t = this.peek();
      let name: string | undefined;
      if ((t.kind === 'id' || t.kind === 'str') && this.isOp(':', 1)) {
        name = t.v;
        this.next();
        this.next();
        if (close) this.skipNl();
      }
      out.push({ name, value: this.ternary() });
      if (close) this.skipNl();
      if (this.isOp(',')) {
        this.next();
        this.skipNl();
        continue;
      }
      break;
    }
    return out;
  }

  closureBlock(): Block {
    return this.block();
  }

  ternary(): Expr {
    const c = this.binary(0);
    if (this.isOp('?:')) {
      this.next();
      this.skipNl();
      const b = this.ternary();
      return { k: 'bin', op: '?:', l: c, r: b, pos: c.pos };
    }
    if (this.isOp('?')) {
      this.next();
      this.skipNl();
      const a = this.ternary();
      this.skipNl();
      this.expect(':');
      this.skipNl();
      const b = this.ternary();
      return { k: 'tern', c, a, b, pos: c.pos };
    }
    return c;
  }

  binary(min: number): Expr {
    let l = this.unary();
    for (;;) {
      const t = this.peek();
      const op = t.kind === 'op' || (t.kind === 'id' && t.v === 'in') ? t.v : '';
      const prec = BIN_PREC[op];
      if (prec === undefined || prec <= min) return l;
      this.next();
      this.skipNl();
      const r = this.binary(prec);
      l = { k: 'bin', op, l, r, pos: l.pos };
    }
  }

  unary(): Expr {
    const t = this.peek();
    if (this.isOp('!') || this.isOp('-')) {
      this.next();
      return { k: 'un', op: t.v as '!' | '-', e: this.unary(), pos: t.pos };
    }
    return this.postfix(this.primary());
  }

  postfix(e: Expr): Expr {
    for (;;) {
      // A method chain may continue on the next line: `sh(...)\n  .trim()`.
      let save = this.i;
      while (this.peek().kind === 'nl') this.i++;
      if (!(this.isOp('.') || this.isOp('?.'))) this.i = save;
      save = 0;
      if (this.isOp('.') || this.isOp('?.')) {
        const safe = this.next().v === '?.';
        const name = this.next();
        if (name.kind !== 'id' && name.kind !== 'str') throw new GroovyError(`unexpected token: ${name.v}`, name.pos);
        e = { k: 'prop', obj: e, name: name.v, safe, pos: name.pos };
        continue;
      }
      if (this.isOp('(') && (e.k === 'id' || e.k === 'prop')) {
        this.next();
        const args = this.args(')');
        this.expect(')');
        const call: Expr = { k: 'call', callee: e, args, parens: true, pos: e.pos };
        if (this.isOp('{')) call.closure = this.closureBlock();
        e = call;
        continue;
      }
      if (this.isOp('{') && e.k === 'id' && !KEYWORDS.has(e.name)) {
        e = { k: 'call', callee: e, args: [], parens: false, closure: this.closureBlock(), pos: e.pos };
        continue;
      }
      if (this.isOp('{') && e.k === 'prop') {
        // `list.each { … }`
        const body = this.closureLiteral();
        e = { k: 'call', callee: e, args: [{ value: body }], parens: false, pos: e.pos };
        continue;
      }
      if (this.isOp('[')) {
        this.next();
        const idx = this.ternary();
        this.expect(']');
        e = { k: 'index', obj: e, idx, pos: e.pos };
        continue;
      }
      return e;
    }
  }

  closureLiteral(): Expr {
    const open = this.peek().pos;
    this.expect('{');
    let params: string[] = [];
    // `{ x -> … }` or `{ a, b -> … }`
    let j = this.i;
    const names: string[] = [];
    while (this.toks[j]?.kind === 'id' || (this.toks[j]?.kind === 'op' && this.toks[j].v === ',')) {
      if (this.toks[j].kind === 'id') names.push(this.toks[j].v);
      j++;
    }
    if (this.toks[j]?.kind === 'op' && this.toks[j].v === '->') {
      params = names;
      this.i = j + 1;
    } else params = ['it'];
    this.i--;
    // Re-use block(): put a synthetic '{' back.
    this.toks[this.i] = { kind: 'op', v: '{', pos: open };
    const body = this.block();
    return { k: 'closure', params, body, pos: open };
  }

  primary(): Expr {
    const t = this.next();
    switch (t.kind) {
      case 'num':
        return { k: 'num', v: Number(t.v), pos: t.pos };
      case 'str': {
        const parts = (t.parts ?? []).map((p) => (typeof p === 'string' ? p : subExpr(p.src, p.pos)));
        return { k: 'str', parts, gstring: !!t.gstring, pos: t.pos };
      }
      case 'id':
        if (t.v === 'true' || t.v === 'false') return { k: 'bool', v: t.v === 'true', pos: t.pos };
        if (t.v === 'null') return { k: 'null', pos: t.pos };
        return { k: 'id', name: t.v, pos: t.pos };
      case 'op':
        if (t.v === '(') {
          this.skipNl();
          const e = this.ternary();
          this.skipNl();
          this.expect(')');
          return e;
        }
        if (t.v === '[') {
          this.skipNl();
          if (this.isOp(':')) {
            this.next();
            this.skipNl();
            this.expect(']');
            return { k: 'map', entries: [], pos: t.pos };
          }
          const items: Expr[] = [];
          const entries: [string, Expr][] = [];
          while (!this.isOp(']')) {
            const k = this.peek();
            if ((k.kind === 'id' || k.kind === 'str') && this.isOp(':', 1)) {
              this.next();
              this.next();
              this.skipNl();
              entries.push([k.v, this.ternary()]);
            } else items.push(this.ternary());
            this.skipNl();
            if (this.isOp(',')) {
              this.next();
              this.skipNl();
            } else break;
          }
          this.skipNl();
          this.expect(']');
          return entries.length ? { k: 'map', entries, pos: t.pos } : { k: 'list', items, pos: t.pos };
        }
        if (t.v === '{') {
          this.i--;
          return this.closureLiteral();
        }
        break;
      case 'nl':
      case 'eof':
        throw new GroovyError(`unexpected token: ${t.kind === 'eof' ? '<EOF>' : 'newline'}`, t.pos);
    }
    throw new GroovyError(`unexpected token: ${t.v}`, t.pos);
  }
}

function subExpr(src: string, pos: Pos): Expr {
  const toks = lex(src).map((t) => ({ ...t, pos: { line: pos.line + t.pos.line - 1, col: t.pos.line === 1 ? pos.col + t.pos.col - 1 : t.pos.col } }));
  const p = new Parser(toks);
  p.skipNl();
  const e = p.expr();
  p.skipNl();
  if (p.peek().kind !== 'eof') throw new GroovyError(`unexpected token: ${p.peek().v}`, p.peek().pos);
  return e;
}

export function parseGroovy(src: string): Block {
  return new Parser(lex(src)).program();
}

// ------------------------------------------------------------------ values and evaluation

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Value = any;

/** A Groovy runtime error (shown in the build log the way Jenkins prints exceptions). */
export class GroovyRuntimeError extends Error {}

/** A `return` from a closure or script block. */
export class ReturnSignal {
  constructor(public value: Value) {}
}

export interface Scope {
  vars: Map<string, Value>;
  parent?: Scope;
}

export interface Interp {
  /** Look up a name not bound in any scope (env, params, currentBuild, steps without arguments). */
  global(name: string, pos: Pos): Value;
  /** Assign a name not bound in any scope (`env.X = …` goes through property assignment). */
  setGlobal(name: string, value: Value): void;
  /** Call a step or global function. */
  call(name: string, args: Arg[], closure: Block | undefined, scope: Scope, pos: Pos): Value;
  /** A GString used these names (for the secret-interpolation warning). */
  touched?: Set<string>;
}

export function className(v: Value): string {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'string') return 'java.lang.String';
  if (typeof v === 'number') return Number.isInteger(v) ? 'java.lang.Integer' : 'java.math.BigDecimal';
  if (typeof v === 'boolean') return 'java.lang.Boolean';
  if (Array.isArray(v)) return 'java.util.ArrayList';
  if (v && typeof v === 'object' && v.__class) return v.__class;
  return 'java.util.LinkedHashMap';
}

/** Groovy truth: null, false, 0, "" and empty collections are false. */
export function truthy(v: Value): boolean {
  if (v === null || v === undefined || v === false || v === 0 || v === '') return false;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === 'object' && !v.__class) return Object.keys(v).length > 0;
  return true;
}

/** How Groovy turns a value into a string (`"${list}"` → `[a, b]`). */
export function str(v: Value): string {
  if (v === null || v === undefined) return 'null';
  if (Array.isArray(v)) return `[${v.map(str).join(', ')}]`;
  if (typeof v === 'object') {
    if (typeof v.toString === 'function' && v.toString !== Object.prototype.toString) return v.toString();
    return `[${Object.entries(v).map(([k, x]) => `${k}:${str(x)}`).join(', ')}]`;
  }
  return String(v);
}

export function lookup(scope: Scope, name: string): { found: boolean; value?: Value; scope?: Scope } {
  for (let s: Scope | undefined = scope; s; s = s.parent) if (s.vars.has(name)) return { found: true, value: s.vars.get(name), scope: s };
  return { found: false };
}

function noMethod(v: Value, name: string, args: Value[]): never {
  throw new GroovyRuntimeError(`groovy.lang.MissingMethodException: No signature of method: ${className(v)}.${name}() is applicable for argument types: (${args.map((a) => className(a)).join(', ')}) values: [${args.map(str).join(', ')}]`);
}

function method(v: Value, name: string, args: Value[], interp: Interp, scope: Scope): Value {
  if (typeof v === 'string') {
    switch (name) {
      case 'trim':
        return v.trim();
      case 'toUpperCase':
        return v.toUpperCase();
      case 'toLowerCase':
        return v.toLowerCase();
      case 'startsWith':
        return v.startsWith(str(args[0]));
      case 'endsWith':
        return v.endsWith(str(args[0]));
      case 'contains':
        return v.includes(str(args[0]));
      case 'equals':
        return v === args[0];
      case 'equalsIgnoreCase':
        return v.toLowerCase() === str(args[0]).toLowerCase();
      case 'replace':
        return v.split(str(args[0])).join(str(args[1]));
      case 'replaceAll':
        return v.replace(new RegExp(str(args[0]), 'g'), str(args[1]).replace(/\$(\d)/g, '$$$1'));
      case 'split':
        return args.length ? v.split(new RegExp(str(args[0]))) : v.trim().split(/\s+/);
      case 'tokenize':
        return v.split(args.length ? new RegExp(`[${str(args[0]).replace(/[\]\\^-]/g, '\\$&')}]`) : /\s+/).filter(Boolean);
      case 'toInteger':
      case 'toLong': {
        if (!/^-?\d+$/.test(v.trim())) throw new GroovyRuntimeError(`java.lang.NumberFormatException: For input string: "${v}"`);
        return Number(v.trim());
      }
      case 'toBoolean':
        return /^(true|y|1)$/i.test(v.trim());
      case 'length':
      case 'size':
        return v.length;
      case 'isEmpty':
        return v.length === 0;
      case 'take':
        return v.slice(0, Number(args[0]));
      case 'substring':
        return v.substring(Number(args[0]), args[1] === undefined ? undefined : Number(args[1]));
      case 'readLines':
        return v.replace(/\n$/, '').split('\n');
      case 'toString':
        return v;
    }
    return noMethod(v, name, args);
  }
  if (Array.isArray(v)) {
    const fn = args[0];
    const run = (x: Value) => callClosure(fn, [x], interp, scope);
    switch (name) {
      case 'size':
        return v.length;
      case 'isEmpty':
        return v.length === 0;
      case 'contains':
        return v.includes(args[0]);
      case 'join':
        return v.map(str).join(args.length ? str(args[0]) : '');
      case 'sort':
        // Groovy sorts the list in place (and returns it); numbers numerically, everything else as strings.
        return fn ? v.sort((a, b) => Number(callClosure(fn, [a, b], interp, scope))) : v.sort((a, b) => (typeof a === 'number' && typeof b === 'number' ? a - b : str(a).localeCompare(str(b))));
      case 'reverse':
        return [...v].reverse();
      case 'unique':
        return v.splice(0, v.length, ...new Set(v)) && v;
      case 'first':
        return v[0] ?? null;
      case 'last':
        return v[v.length - 1] ?? null;
      case 'each':
        v.forEach(run);
        return v;
      case 'collect':
        return v.map(run);
      case 'findAll':
        return v.filter((x) => truthy(run(x)));
      case 'find':
        return v.find((x) => truthy(run(x))) ?? null;
      case 'any':
        return v.some((x) => truthy(run(x)));
      case 'every':
        return v.every((x) => truthy(run(x)));
      case 'add':
        v.push(args[0]);
        return true;
      case 'toString':
        return str(v);
    }
    return noMethod(v, name, args);
  }
  if (v && typeof v === 'object' && !v.__class) {
    switch (name) {
      case 'containsKey':
        return str(args[0]) in v;
      case 'get':
        return v[str(args[0])] ?? null;
      case 'keySet':
        return Object.keys(v);
      case 'size':
        return Object.keys(v).length;
      case 'each':
        for (const [k, x] of Object.entries(v)) callClosure(args[0], (args[0]?.params?.length ?? 1) > 1 ? [k, x] : [{ key: k, value: x }], interp, scope);
        return v;
    }
  }
  if (v && typeof v === 'object' && typeof v[name] === 'function') return v[name](...args);
  if (typeof v === 'number' || typeof v === 'boolean') {
    if (name === 'toString') return String(v);
    if (name === 'toInteger') return Math.trunc(Number(v));
  }
  if (v === null || v === undefined) throw new GroovyRuntimeError(`java.lang.NullPointerException: Cannot invoke method ${name}() on null object`);
  return noMethod(v, name, args);
}

export function callClosure(fn: Value, args: Value[], interp: Interp, scope: Scope): Value {
  if (!fn || fn.k !== 'closure') throw new GroovyRuntimeError('groovy.lang.MissingMethodException: a closure was expected');
  const vars = new Map<string, Value>();
  (fn.params as string[]).forEach((p, i) => vars.set(p, args[i] ?? null));
  try {
    return runBlock(fn.body, { vars, parent: fn.scope ?? scope }, interp);
  } catch (e) {
    if (e instanceof ReturnSignal) return e.value;
    throw e;
  }
}

function getProp(v: Value, name: string, safe: boolean): Value {
  if (v === null || v === undefined) {
    if (safe) return null;
    throw new GroovyRuntimeError(`java.lang.NullPointerException: Cannot get property '${name}' on null object`);
  }
  if (typeof v === 'string') {
    if (name === 'length') return v.length;
    throw new GroovyRuntimeError(`groovy.lang.MissingPropertyException: No such property: ${name} for class: java.lang.String`);
  }
  if (Array.isArray(v)) {
    if (name === 'size') return v.length;
    return v.map((x) => getProp(x, name, safe));
  }
  if (typeof v === 'object') {
    if (typeof v.__get === 'function') return v.__get(name);
    if (name in v) return v[name];
    if (v.__class) throw new GroovyRuntimeError(`groovy.lang.MissingPropertyException: No such property: ${name} for class: ${v.__class}`);
    return null;
  }
  throw new GroovyRuntimeError(`groovy.lang.MissingPropertyException: No such property: ${name} for class: ${className(v)}`);
}

function setProp(v: Value, name: string, value: Value): void {
  if (v && typeof v === 'object' && typeof v.__set === 'function') return v.__set(name, value);
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    v[name] = value;
    return;
  }
  throw new GroovyRuntimeError(`groovy.lang.ReadOnlyPropertyException: Cannot set readonly property: ${name} for class: ${className(v)}`);
}

function compare(op: string, l: Value, r: Value): boolean {
  switch (op) {
    case '==':
      return looseEq(l, r);
    case '!=':
      return !looseEq(l, r);
    case '<':
      return l < r;
    case '>':
      return l > r;
    case '<=':
      return l <= r;
    case '>=':
      return l >= r;
  }
  return false;
}

function looseEq(l: Value, r: Value): boolean {
  if (l === undefined) l = null;
  if (r === undefined) r = null;
  if (Array.isArray(l) && Array.isArray(r)) return l.length === r.length && l.every((x, i) => looseEq(x, r[i]));
  return l === r;
}

function plus(l: Value, r: Value): Value {
  if (typeof l === 'string' || typeof r === 'string') return str(l) + str(r);
  if (Array.isArray(l)) return [...l, ...(Array.isArray(r) ? r : [r])];
  return Number(l) + Number(r);
}

export function evaluate(e: Expr, scope: Scope, interp: Interp): Value {
  switch (e.k) {
    case 'num':
    case 'bool':
      return e.v;
    case 'null':
      return null;
    case 'str':
      return e.parts.map((p) => (typeof p === 'string' ? p : str(evaluate(p, scope, interp)))).join('');
    case 'list':
      return e.items.map((x) => evaluate(x, scope, interp));
    case 'map':
      return Object.fromEntries(e.entries.map(([k, x]) => [k, evaluate(x, scope, interp)]));
    case 'closure':
      return { ...e, scope, __class: 'groovy.lang.Closure' };
    case 'id': {
      interp.touched?.add(e.name);
      const hit = lookup(scope, e.name);
      if (hit.found) return hit.value;
      return interp.global(e.name, e.pos);
    }
    case 'prop': {
      const obj = evaluate(e.obj, scope, interp);
      if (e.obj.k === 'id' && e.obj.name === 'env') interp.touched?.add(e.name);
      return getProp(obj, e.name, e.safe);
    }
    case 'index': {
      const obj = evaluate(e.obj, scope, interp);
      const idx = evaluate(e.idx, scope, interp);
      if (obj === null || obj === undefined) throw new GroovyRuntimeError('java.lang.NullPointerException: Cannot invoke method getAt() on null object');
      if (Array.isArray(obj) || typeof obj === 'string') {
        const n = Number(idx);
        return (n < 0 ? obj[obj.length + n] : obj[n]) ?? null;
      }
      return getProp(obj, str(idx), true);
    }
    case 'un': {
      const v = evaluate(e.e, scope, interp);
      return e.op === '!' ? !truthy(v) : -Number(v);
    }
    case 'tern':
      return truthy(evaluate(e.c, scope, interp)) ? evaluate(e.a, scope, interp) : evaluate(e.b, scope, interp);
    case 'bin': {
      if (e.op === '&&') return truthy(evaluate(e.l, scope, interp)) && truthy(evaluate(e.r, scope, interp));
      if (e.op === '||') return truthy(evaluate(e.l, scope, interp)) || truthy(evaluate(e.r, scope, interp));
      if (e.op === '?:') {
        const l = evaluate(e.l, scope, interp);
        return truthy(l) ? l : evaluate(e.r, scope, interp);
      }
      const l = evaluate(e.l, scope, interp);
      const r = evaluate(e.r, scope, interp);
      switch (e.op) {
        case '+':
          return plus(l, r);
        case '-':
          return Number(l) - Number(r);
        case '*':
          return typeof l === 'string' ? l.repeat(Number(r)) : Number(l) * Number(r);
        case '/':
          return Number(l) / Number(r);
        case '%':
          return Number(l) % Number(r);
        case '=~':
          return new RegExp(str(r)).test(str(l));
        case '==~':
          return new RegExp(`^(?:${str(r)})$`).test(str(l));
        case 'in':
          return Array.isArray(r) ? r.some((x) => looseEq(x, l)) : r && typeof r === 'object' ? str(l) in r : false;
      }
      return compare(e.op, l, r);
    }
    case 'call': {
      if (e.callee.k === 'id') {
        const hit = lookup(scope, e.callee.name);
        if (hit.found && hit.value?.k === 'closure') return callClosure(hit.value, e.args.map((a) => evaluate(a.value, scope, interp)), interp, scope);
        return interp.call(e.callee.name, e.args, e.closure, scope, e.pos);
      }
      if (e.callee.k === 'prop') {
        const obj = evaluate(e.callee.obj, scope, interp);
        if ((obj === null || obj === undefined) && e.callee.safe) return null;
        const args = e.args.map((a) => evaluate(a.value, scope, interp));
        if (e.closure) args.push({ k: 'closure', params: ['it'], body: e.closure, scope, __class: 'groovy.lang.Closure' });
        return method(obj, e.callee.name, args, interp, scope);
      }
      throw new GroovyRuntimeError('groovy.lang.MissingMethodException: call()');
    }
  }
}

export function runBlock(block: Block, scope: Scope, interp: Interp): Value {
  let last: Value = null;
  for (const s of block.stmts) last = runStmt(s, scope, interp);
  return last;
}

function runStmt(s: Stmt, scope: Scope, interp: Interp): Value {
  switch (s.k) {
    case 'expr':
      return evaluate(s.e, scope, interp);
    case 'def':
      scope.vars.set(s.name, s.value ? evaluate(s.value, scope, interp) : null);
      return null;
    case 'assign': {
      const v = evaluate(s.value, scope, interp);
      const t = s.target;
      const final = s.op === '+=' ? plus(evaluate(t, scope, interp), v) : v;
      if (t.k === 'id') {
        const hit = lookup(scope, t.name);
        if (hit.found) hit.scope!.vars.set(t.name, final);
        else interp.setGlobal(t.name, final);
      } else if (t.k === 'prop') setProp(evaluate(t.obj, scope, interp), t.name, final);
      else if (t.k === 'index') {
        const obj = evaluate(t.obj, scope, interp);
        const idx = evaluate(t.idx, scope, interp);
        if (Array.isArray(obj)) obj[Number(idx)] = final;
        else setProp(obj, str(idx), final);
      }
      return final;
    }
    case 'if':
      if (truthy(evaluate(s.cond, scope, interp))) return runBlock(s.then, { vars: new Map(), parent: scope }, interp);
      if (s.else) return runBlock(s.else, { vars: new Map(), parent: scope }, interp);
      return null;
    case 'return':
      throw new ReturnSignal(s.value ? evaluate(s.value, scope, interp) : null);
    case 'for': {
      const it = evaluate(s.iter, scope, interp);
      const list: Value[] = Array.isArray(it) ? it : typeof it === 'string' ? [...it] : it && typeof it === 'object' ? Object.entries(it).map(([key, value]) => ({ key, value })) : [];
      for (const x of list.slice(0, 10_000)) runBlock(s.body, { vars: new Map([[s.name, x]]), parent: scope }, interp);
      return null;
    }
    case 'try': {
      try {
        return runBlock(s.body, { vars: new Map(), parent: scope }, interp);
      } catch (e) {
        if (e instanceof ReturnSignal || !s.catchBody) throw e;
        const err = { __class: 'java.lang.Exception', message: (e as Error).message, getMessage: () => (e as Error).message, toString: () => (e as Error).message };
        return runBlock(s.catchBody, { vars: new Map([[s.catchName ?? 'e', err]]), parent: scope }, interp);
      } finally {
        if (s.finallyBody) runBlock(s.finallyBody, { vars: new Map(), parent: scope }, interp);
      }
    }
  }
}
