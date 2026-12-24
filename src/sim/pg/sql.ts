/** A small SQL parser: the statements a DBA types and the ones pg_dump writes. */
import type { Value } from './types';

export class SqlError extends Error {
  constructor(
    message: string,
    readonly detail?: string,
    readonly hint?: string,
  ) {
    super(message);
  }
}

type Tok = { t: 'id' | 'qid' | 'str' | 'num' | 'op'; v: string };

export function tokenize(sql: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < sql.length) {
    const c = sql[i];
    if (/\s/.test(c)) i++;
    else if (c === '-' && sql[i + 1] === '-') while (i < sql.length && sql[i] !== '\n') i++;
    else if (c === "'") {
      let s = '';
      i++;
      for (;;) {
        if (i >= sql.length) throw new SqlError('unterminated quoted string at or near "\'"');
        if (sql[i] === "'" && sql[i + 1] === "'") {
          s += "'";
          i += 2;
        } else if (sql[i] === "'") {
          i++;
          break;
        } else s += sql[i++];
      }
      out.push({ t: 'str', v: s });
    } else if (c === '"') {
      const j = sql.indexOf('"', i + 1);
      out.push({ t: 'qid', v: sql.slice(i + 1, j < 0 ? undefined : j) });
      i = j < 0 ? sql.length : j + 1;
    } else if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(sql[i + 1] ?? ''))) {
      const m = /^\d*\.?\d+(e[+-]?\d+)?/i.exec(sql.slice(i))!;
      out.push({ t: 'num', v: m[0] });
      i += m[0].length;
    } else if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][\w$]*/.exec(sql.slice(i))!;
      out.push({ t: 'id', v: m[0].toLowerCase() });
      i += m[0].length;
    } else {
      const three = sql.slice(i, i + 3);
      if (['<->', '<=>', '<#>', '<+>'].includes(three)) {
        out.push({ t: 'op', v: three });
        i += 3;
        continue;
      }
      const two = sql.slice(i, i + 2);
      if (['<=', '>=', '<>', '!=', '::', '||'].includes(two)) {
        out.push({ t: 'op', v: two });
        i += 2;
      } else {
        out.push({ t: 'op', v: c });
        i++;
      }
    }
  }
  return out;
}

/** Split a script into statements on `;` outside quotes. COPY data blocks are handled by psql. */
export function splitStatements(sql: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q: string | null = null;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    if (q) {
      cur += c;
      if (c === q) q = null;
    } else if (c === "'" || c === '"') {
      q = c;
      cur += c;
    } else if (c === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n') i++;
      cur += '\n';
    } else if (c === ';') {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
    } else cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

export type Expr =
  | { k: 'lit'; v: Value; num?: 'numeric'; scale?: number }
  /** A column, optionally qualified by a table name or alias. */
  | { k: 'col'; name: string; table?: string }
  | { k: 'fn'; name: string; args: Expr[]; star?: boolean; distinct?: boolean }
  | { k: 'star'; table?: string }
  | { k: 'bin'; op: string; a: Expr; b: Expr }
  | { k: 'neg'; a: Expr }
  | { k: 'cast'; a: Expr; type: string }
  | { k: 'case'; whens: [Cond, Expr][]; else?: Expr }
  /** A condition used as a value (SELECT a > b). */
  | { k: 'cond'; c: Cond };

export type Cond =
  | { k: 'cmp'; op: string; a: Expr; b: Expr }
  | { k: 'null'; a: Expr; not: boolean }
  | { k: 'and' | 'or'; a: Cond; b: Cond }
  | { k: 'not'; a: Cond }
  | { k: 'in'; a: Expr; list: Expr[]; not: boolean }
  | { k: 'between'; a: Expr; lo: Expr; hi: Expr; not: boolean }
  /** A boolean expression (a boolean column, a function such as pg_is_in_recovery()). */
  | { k: 'expr'; a: Expr };

export interface FromItem {
  table: string;
  alias?: string;
  /** How this item joins the ones before it (absent for the first). */
  join?: 'inner' | 'left' | 'right' | 'full' | 'cross';
  on?: Cond;
  /** A set-returning function in FROM (generate_series(1, 1000) AS g(n)): its arguments and column name. */
  args?: Expr[];
  column?: string;
}

export interface SelectStmt {
  kind: 'select';
  distinct?: boolean;
  items: { expr: Expr; alias?: string }[];
  from: FromItem[];
  where?: Cond;
  groupBy: Expr[];
  having?: Cond;
  order: { expr: Expr; desc: boolean }[];
  limit?: number;
  offset?: number;
}

export interface ColumnDef {
  name: string;
  type: string;
  notNull: boolean;
  primaryKey: boolean;
  serial: boolean;
  unique?: boolean;
  defaultValue?: Value;
}

export type Privilege = 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE' | 'TRUNCATE' | 'CONNECT' | 'CREATE' | 'USAGE' | 'TEMPORARY';

/** An output column: SELECT ... AS name, and RETURNING. */
export interface OutItem {
  expr: Expr;
  alias?: string;
}

export type Stmt =
  | { kind: 'createTable'; name: string; cols: ColumnDef[]; ifNotExists: boolean; pk: string[] }
  | { kind: 'insert'; table: string; cols?: string[]; rows: Expr[][]; select?: SelectStmt; returning?: OutItem[] }
  | SelectStmt
  | { kind: 'explain'; analyze: boolean; verbose: boolean; costs: boolean; stmt: Stmt }
  | { kind: 'createIndex'; name?: string; table: string; cols: string[]; unique: boolean; concurrently: boolean; ifNotExists: boolean; constraint?: boolean; method?: 'hnsw'; opclass?: string; options?: Record<string, string> }
  | { kind: 'createExtension'; name: string; ifNotExists: boolean }
  | { kind: 'dropExtension'; name: string; ifExists: boolean; cascade: boolean }
  | { kind: 'dropIndex'; names: string[]; ifExists: boolean; concurrently: boolean }
  | { kind: 'lock'; tables: string[]; mode: string; nowait: boolean }
  | { kind: 'txn'; tag: 'BEGIN' | 'START TRANSACTION' | 'COMMIT' | 'ROLLBACK' }
  | { kind: 'set'; name: string; value: string }
  | { kind: 'update'; table: string; sets: [string, Expr][]; where?: Cond; returning?: OutItem[] }
  | { kind: 'delete'; table: string; where?: Cond; returning?: OutItem[] }
  | { kind: 'truncate'; tables: string[] }
  | { kind: 'drop'; what: 'table' | 'database' | 'role' | 'sequence'; names: string[]; ifExists: boolean }
  | { kind: 'createDatabase'; name: string; owner?: string }
  | { kind: 'role'; create: boolean; name: string; opts: RoleOpts }
  | { kind: 'alterOwner'; what: 'table' | 'database' | 'sequence' | 'schema'; name: string; owner: string }
  | { kind: 'grant'; revoke: boolean; privs: Privilege[] | 'ALL'; target: { type: 'table'; names: string[] } | { type: 'allTables'; schema: string } | { type: 'database'; name: string } | { type: 'schema'; name: string }; roles: string[] }
  | { kind: 'grantRole'; revoke: boolean; role: string; to: string[] }
  | { kind: 'createSequence'; name: string }
  | { kind: 'setDefault'; table: string; column: string; sequence: string }
  | { kind: 'addPrimaryKey'; table: string; cols: string[] }
  | { kind: 'addColumn'; table: string; col: ColumnDef; ifNotExists: boolean }
  | { kind: 'dropColumn'; table: string; column: string; ifExists: boolean }
  | { kind: 'copy'; table: string; cols: string[] }
  | { kind: 'noop'; tag: string }
  | { kind: 'show'; name: string };

export interface RoleOpts {
  login?: boolean;
  superuser?: boolean;
  createdb?: boolean;
  createrole?: boolean;
  replication?: boolean;
  password?: string | null;
}

function numLit(raw: string, sign: number): Expr {
  const v = sign * Number(raw);
  if (!/[.e]/i.test(raw)) return { k: 'lit', v };
  return { k: 'lit', v, num: 'numeric', scale: /\.(\d+)$/.exec(raw)?.[1].length ?? 0 };
}

/** Strip "public." and quotes from a table name. */
const bare = (n: string) => n.replace(/^public\./, '');

class Parser {
  i = 0;
  constructor(private toks: Tok[]) {}
  peek(o = 0): Tok | undefined {
    return this.toks[this.i + o];
  }
  is(...words: string[]): boolean {
    return words.every((w, o) => {
      const t = this.peek(o);
      return !!t && (t.t === 'id' || t.t === 'op') && t.v === w;
    });
  }
  eat(...words: string[]): boolean {
    if (!this.is(...words)) return false;
    this.i += words.length;
    return true;
  }
  near(): string {
    const t = this.peek();
    return t ? (t.t === 'str' ? `'${t.v}'` : t.v) : 'end of input';
  }
  syntax(): never {
    const t = this.peek();
    throw new SqlError(t ? `syntax error at or near "${t.t === 'str' ? `'${t.v}'` : t.v}"` : 'syntax error at end of input');
  }
  expect(...words: string[]): void {
    if (!this.eat(...words)) this.syntax();
  }
  ident(): string {
    const t = this.peek();
    if (!t || (t.t !== 'id' && t.t !== 'qid')) this.syntax();
    this.i++;
    let name = t.v;
    while (this.is('.')) {
      this.i++;
      const n = this.peek();
      if (!n || (n.t !== 'id' && n.t !== 'qid')) this.syntax();
      this.i++;
      name += '.' + n.v;
    }
    return name;
  }
  token(): string {
    const t = this.peek();
    if (!t) this.syntax();
    this.i++;
    return t.v;
  }
  end(): boolean {
    return this.i >= this.toks.length;
  }
  list<T>(f: () => T): T[] {
    const out = [f()];
    while (this.eat(',')) out.push(f());
    return out;
  }
  str(): string {
    const t = this.peek();
    if (!t || t.t !== 'str') this.syntax();
    this.i++;
    return t.v;
  }

  // ---------------------------------------------------------------- expressions
  /** Operators PostgreSQL has no special place for (pgvector's distances) bind less tightly than + and -. */
  expr(): Expr {
    let a = this.sum();
    for (;;) {
      const t = this.peek();
      if (t?.t !== 'op' || !['<->', '<=>', '<#>', '<+>'].includes(t.v)) return a;
      this.i++;
      a = { k: 'bin', op: t.v, a, b: this.sum() };
    }
  }
  sum(): Expr {
    let a = this.mul();
    for (;;) {
      const t = this.peek();
      if (t?.t === 'op' && ['+', '-', '||'].includes(t.v)) {
        this.i++;
        a = { k: 'bin', op: t.v, a, b: this.mul() };
      } else return a;
    }
  }
  mul(): Expr {
    let a = this.unary();
    for (;;) {
      const t = this.peek();
      if (t?.t === 'op' && ['*', '/', '%'].includes(t.v)) {
        this.i++;
        a = { k: 'bin', op: t.v, a, b: this.unary() };
      } else return a;
    }
  }
  unary(): Expr {
    if (this.is('-') && this.peek(1)?.t !== 'num') {
      this.i++;
      return { k: 'neg', a: this.unary() };
    }
    return this.primary();
  }
  typeName(): string {
    let type = bare(this.ident());
    if (type === 'character' && this.eat('varying')) type = 'character varying';
    if (type === 'double' && this.eat('precision')) type = 'double precision';
    if (type === 'timestamp' && this.eat('with', 'time', 'zone')) type = 'timestamp with time zone';
    if (this.eat('without', 'time', 'zone')) type += ' without time zone';
    if (this.eat('(')) {
      type += `(${this.list(() => this.token()).join(',')})`;
      this.expect(')');
    }
    if (this.eat('[', ']')) type += '[]';
    return type;
  }

  primary(): Expr {
    const t = this.peek();
    if (!t) this.syntax();
    let e: Expr;
    if (t.t === 'num') {
      this.i++;
      e = numLit(t.v, 1);
    } else if (t.t === 'str') {
      this.i++;
      e = { k: 'lit', v: t.v };
    } else if (t.t === 'op' && t.v === '*') {
      this.i++;
      e = { k: 'star' };
    } else if (t.t === 'op' && t.v === '-' && this.peek(1)?.t === 'num') {
      this.i += 2;
      e = numLit(this.toks[this.i - 1].v, -1);
    } else if (t.t === 'op' && t.v === '(') {
      this.i++;
      e = this.looksLikeCond(true) ? { k: 'cond', c: this.cond() } : this.expr();
      this.expect(')');
    } else if (t.t === 'id' && ['null', 'true', 'false'].includes(t.v)) {
      this.i++;
      e = { k: 'lit', v: t.v === 'null' ? null : t.v === 'true' };
    } else if (this.is('array', '[')) {
      this.i += 2;
      const vals = this.list(() => this.expr());
      this.expect(']');
      if (!vals.every((x) => x.k === 'lit' && typeof x.v === 'number')) throw new SqlError('opsipelago: ARRAY[...] is simulated for numbers only');
      e = { k: 'cast', a: { k: 'lit', v: `{${vals.map((x) => (x as { v: Value }).v).join(',')}}` }, type: vals.some((x) => x.k === 'lit' && x.num) ? 'numeric[]' : 'integer[]' };
    } else if (t.t === 'id' && t.v === 'case') {
      this.i++;
      const subject = this.is('when') ? undefined : this.expr();
      const whens: [Cond, Expr][] = [];
      while (this.eat('when')) {
        const c: Cond = subject ? { k: 'cmp', op: '=', a: subject, b: this.expr() } : this.cond();
        this.expect('then');
        whens.push([c, this.expr()]);
      }
      const other = this.eat('else') ? this.expr() : undefined;
      this.expect('end');
      e = { k: 'case', whens, else: other };
    } else if (t.t === 'id' && ['interval', 'timestamp', 'date', 'timestamptz'].includes(t.v) && this.peek(1)?.t === 'str') {
      this.i++;
      e = { k: 'cast', a: { k: 'lit', v: this.str() }, type: t.v };
    } else if (t.t === 'id' || t.t === 'qid') {
      const first = this.token();
      // table.column, table.*, schema.function(...)
      if (this.is('.') && this.peek(1)?.t === 'op' && this.peek(1)!.v === '*') {
        this.i += 2;
        e = { k: 'star', table: first };
      } else {
        let parts = [first];
        while (this.is('.')) {
          this.i++;
          parts.push(this.token());
        }
        const name = parts.join('.');
        if (this.eat('(')) {
          const fname = name.replace(/^pg_catalog\./, '');
          if (this.eat('*')) {
            this.expect(')');
            e = { k: 'fn', name: fname, args: [], star: true };
          } else {
            const distinct = this.eat('distinct');
            const args = this.is(')') ? [] : this.list(() => this.expr());
            this.expect(')');
            e = { k: 'fn', name: fname, args, ...(distinct ? { distinct } : {}) };
          }
        } else if (parts.length === 1 && ['current_user', 'session_user', 'current_date', 'current_timestamp'].includes(name)) e = { k: 'fn', name, args: [] };
        else {
          parts = parts.filter((x, i) => !(i === 0 && parts.length === 3 && x === 'public'));
          e = parts.length > 1 ? { k: 'col', name: parts[parts.length - 1], table: parts[parts.length - 2] } : { k: 'col', name };
        }
      }
    } else this.syntax();
    while (this.eat('::')) e = { k: 'cast', a: e, type: this.typeName() };
    return e;
  }

  cond(): Cond {
    let a = this.condAnd();
    while (this.eat('or')) a = { k: 'or', a, b: this.condAnd() };
    return a;
  }
  condAnd(): Cond {
    let a = this.condNot();
    while (this.eat('and')) a = { k: 'and', a, b: this.condNot() };
    return a;
  }
  condNot(): Cond {
    if (this.eat('not')) return { k: 'not', a: this.condNot() };
    if (this.is('(') && this.looksLikeCond()) {
      this.i++;
      const c = this.cond();
      this.expect(')');
      return c;
    }
    const a = this.expr();
    if (this.eat('is')) {
      const not = this.eat('not');
      if (this.eat('true')) return not ? { k: 'not', a: { k: 'expr', a } } : { k: 'expr', a };
      if (this.eat('false')) return not ? { k: 'expr', a } : { k: 'not', a: { k: 'expr', a } };
      this.expect('null');
      return { k: 'null', a, not };
    }
    const t = this.peek();
    const ops = ['=', '<>', '!=', '<', '>', '<=', '>='];
    if (t && t.t === 'op' && ops.includes(t.v)) {
      this.i++;
      return { k: 'cmp', op: t.v === '!=' ? '<>' : t.v, a, b: this.expr() };
    }
    const not = this.eat('not');
    if (this.eat('like')) return this.negate({ k: 'cmp', op: 'like', a, b: this.expr() }, not);
    if (this.eat('ilike')) return this.negate({ k: 'cmp', op: 'ilike', a, b: this.expr() }, not);
    if (this.eat('in')) {
      this.expect('(');
      const list = this.list(() => this.expr());
      this.expect(')');
      return { k: 'in', a, list, not };
    }
    if (this.eat('between')) {
      const lo = this.expr();
      this.expect('and');
      return { k: 'between', a, lo, hi: this.expr(), not };
    }
    if (not) this.syntax();
    return { k: 'expr', a };
  }
  negate(c: Cond, not: boolean): Cond {
    return not ? { k: 'not', a: c } : c;
  }
  /** Whether the parenthesised group starting here is a condition rather than a value. */
  looksLikeCond(inside = false): boolean {
    let depth = inside ? 1 : 0;
    for (let j = this.i; j < this.toks.length; j++) {
      const t = this.toks[j];
      if (t.v === '(') depth++;
      else if (t.v === ')' && --depth === 0) return false;
      else if (depth === 1 && t.t === 'id' && ['and', 'or', 'is', 'like', 'ilike', 'in', 'between', 'not'].includes(t.v)) return true;
      else if (depth === 1 && t.t === 'op' && ['=', '<', '>', '<=', '>=', '<>', '!='].includes(t.v)) return true;
      if (depth === 0) return false;
    }
    return false;
  }

  // ---------------------------------------------------------------- statements
  statement(): Stmt {
    const s = this.inner();
    if (s.kind === 'insert' && this.is('on', 'conflict')) throw new SqlError('opsipelago: ON CONFLICT is not simulated');
    if ((s.kind === 'insert' || s.kind === 'update' || s.kind === 'delete') && this.eat('returning')) s.returning = this.items();
    if (!this.end()) this.syntax();
    return s;
  }

  inner(): Stmt {
    if (this.eat('select')) return this.select();
    if (this.eat('explain')) {
      const o = { analyze: false, verbose: false, costs: true };
      if (this.eat('(')) {
        do {
          const k = this.ident();
          const v = this.is(',') || this.is(')') ? 'true' : this.token();
          const on = !['false', 'off', '0'].includes(v);
          if (k === 'analyze') o.analyze = on;
          else if (k === 'verbose') o.verbose = on;
          else if (k === 'costs') o.costs = on;
          else if (!['buffers', 'timing', 'summary', 'settings', 'wal', 'format'].includes(k)) throw new SqlError(`unrecognized EXPLAIN option "${k}"`);
          else if (k === 'format' && v !== 'text') throw new SqlError('opsipelago: EXPLAIN (FORMAT ...) other than text is not simulated');
        } while (this.eat(','));
        this.expect(')');
      } else {
        if (this.eat('analyze') || this.eat('analyse')) o.analyze = true;
        if (this.eat('verbose')) o.verbose = true;
      }
      return { kind: 'explain', ...o, stmt: this.inner() };
    }
    if (this.eat('lock')) {
      this.eat('table');
      const tables = this.list(() => bare(this.ident()));
      let mode = 'access exclusive';
      if (this.eat('in')) {
        const words: string[] = [];
        while (!this.is('mode')) words.push(this.token());
        this.expect('mode');
        mode = words.join(' ');
      }
      return { kind: 'lock', tables, mode, nowait: this.eat('nowait') };
    }
    if (this.eat('insert', 'into')) return this.insert();
    if (this.eat('update')) {
      const table = bare(this.ident());
      this.expect('set');
      const sets = this.list((): [string, Expr] => {
        const c = this.ident();
        this.expect('=');
        return [c, this.expr()];
      });
      return { kind: 'update', table, sets, where: this.eat('where') ? this.cond() : undefined };
    }
    if (this.eat('delete', 'from')) {
      const table = bare(this.ident());
      return { kind: 'delete', table, where: this.eat('where') ? this.cond() : undefined };
    }
    if (this.eat('truncate')) {
      this.eat('table');
      return { kind: 'truncate', tables: this.list(() => bare(this.ident())) };
    }
    if (this.eat('create')) return this.create();
    if (this.eat('drop', 'index')) {
      const concurrently = this.eat('concurrently');
      const ifExists = this.eat('if', 'exists');
      const names = this.list(() => bare(this.ident()));
      this.eat('cascade') || this.eat('restrict');
      return { kind: 'dropIndex', names, ifExists, concurrently };
    }
    if (this.eat('drop', 'extension')) {
      const ifExists = this.eat('if', 'exists');
      const name = this.ident();
      const cascade = this.eat('cascade');
      if (!cascade) this.eat('restrict');
      return { kind: 'dropExtension', name, ifExists, cascade };
    }
    if (this.eat('drop')) {
      const what = this.eat('table') ? 'table' : this.eat('database') ? 'database' : this.eat('role') || this.eat('user') ? 'role' : this.eat('sequence') ? 'sequence' : this.syntax();
      const ifExists = this.eat('if', 'exists');
      const names = this.list(() => bare(this.ident()));
      this.eat('cascade');
      return { kind: 'drop', what, names, ifExists };
    }
    if (this.eat('alter')) return this.alter();
    if (this.eat('grant')) return this.grant(false);
    if (this.eat('revoke')) return this.grant(true);
    if (this.eat('copy')) {
      const table = bare(this.ident());
      const cols = this.eat('(') ? this.list(() => this.ident()) : [];
      if (cols.length) this.expect(')');
      this.expect('from');
      if (!this.eat('stdin')) throw new SqlError('opsipelago: COPY ... FROM a file is not simulated (use FROM stdin)');
      return { kind: 'copy', table, cols };
    }
    for (const [w, tag] of [['begin', 'BEGIN'], ['start', 'START TRANSACTION'], ['commit', 'COMMIT'], ['end', 'COMMIT'], ['rollback', 'ROLLBACK'], ['abort', 'ROLLBACK']] as const) {
      if (this.eat(w)) {
        while (!this.end()) this.i++;
        return { kind: 'txn', tag };
      }
    }
    if (this.eat('set')) {
      this.eat('session') || this.eat('local');
      if (this.is('transaction') || this.is('role') || this.is('session', 'authorization')) {
        while (!this.end()) this.i++;
        return { kind: 'noop', tag: 'SET' };
      }
      const name = this.ident();
      if (!this.eat('to')) this.eat('=');
      const parts: string[] = [];
      while (!this.end()) parts.push(this.token());
      return { kind: 'set', name, value: parts.join(' ') };
    }
    if (this.eat('show')) return { kind: 'show', name: this.ident() };
    if (this.eat('comment')) {
      while (!this.end()) this.i++;
      return { kind: 'noop', tag: 'COMMENT' };
    }
    this.syntax();
  }

  items(): OutItem[] {
    const STOP = ['from', 'where', 'order', 'limit', 'offset', 'group', 'having', 'union', 'into', 'returning'];
    return this.list(() => {
      // A comparison is a value too (SELECT a > b AS late).
      const c = this.cond();
      const expr: Expr = c.k === 'expr' ? c.a : { k: 'cond', c };
      let alias: string | undefined;
      if (this.eat('as')) alias = this.ident();
      else if ((this.peek()?.t === 'id' && !STOP.includes(this.peek()!.v)) || this.peek()?.t === 'qid') alias = this.token();
      return { expr, alias };
    });
  }

  select(): Stmt {
    const distinct = this.eat('distinct');
    if (!distinct) this.eat('all');
    const items = this.items();
    const from: FromItem[] = [];
    if (this.eat('from')) {
      from.push(this.fromItem());
      for (;;) {
        if (this.eat(',')) from.push({ ...this.fromItem(), join: 'cross' });
        else if (this.eat('cross', 'join')) from.push({ ...this.fromItem(), join: 'cross' });
        else {
          const join = this.eat('join') || this.eat('inner', 'join') ? 'inner' : this.eat('left', 'join') || this.eat('left', 'outer', 'join') ? 'left' : this.eat('right', 'join') || this.eat('right', 'outer', 'join') ? 'right' : this.eat('full', 'join') || this.eat('full', 'outer', 'join') ? 'full' : undefined;
          if (!join) break;
          const item = this.fromItem();
          if (this.eat('using')) {
            this.expect('(');
            const cols = this.list(() => this.ident());
            this.expect(')');
            const left = from[from.length - 1];
            const on = cols.map((c): Cond => ({ k: 'cmp', op: '=', a: { k: 'col', name: c, table: left.alias ?? left.table }, b: { k: 'col', name: c, table: item.alias ?? item.table } })).reduce((a, b) => ({ k: 'and', a, b }));
            from.push({ ...item, join, on });
          } else {
            this.expect('on');
            from.push({ ...item, join, on: this.cond() });
          }
        }
      }
    }
    const where = this.eat('where') ? this.cond() : undefined;
    const groupBy = this.eat('group', 'by') ? this.list(() => this.expr()) : [];
    const having = this.eat('having') ? this.cond() : undefined;
    const order: { expr: Expr; desc: boolean }[] = [];
    if (this.eat('order', 'by')) {
      order.push(
        ...this.list(() => {
          const expr = this.expr();
          const desc = this.eat('desc');
          if (!desc) this.eat('asc');
          if (this.eat('nulls')) this.eat('first') || this.eat('last');
          return { expr, desc };
        }),
      );
    }
    let limit: number | undefined;
    let offset: number | undefined;
    for (let k = 0; k < 2; k++) {
      if (this.eat('limit')) limit = this.eat('all') ? undefined : Number(this.token());
      if (this.eat('offset')) {
        offset = Number(this.token());
        this.eat('rows') || this.eat('row');
      }
    }
    return { kind: 'select', ...(distinct ? { distinct } : {}), items, from, where, groupBy, having, order, limit, offset };
  }

  fromItem(): FromItem {
    const table = bare(this.ident()).replace(/^pg_catalog\./, '');
    let args: Expr[] | undefined;
    if (this.eat('(')) {
      if (table !== 'generate_series') throw new SqlError(`opsipelago: function ${table}() in FROM not simulated (generate_series is)`);
      args = this.list(() => this.expr());
      this.expect(')');
    }
    let alias: string | undefined;
    const JOIN = ['where', 'join', 'inner', 'left', 'right', 'full', 'cross', 'on', 'using', 'group', 'order', 'limit', 'offset', 'having'];
    if (this.eat('as')) alias = this.ident();
    else if (this.peek()?.t === 'id' && !JOIN.includes(this.peek()!.v)) alias = this.ident();
    let column: string | undefined;
    if (alias && args && this.eat('(')) {
      column = this.ident();
      this.expect(')');
    }
    if (args) column ??= alias ?? table;
    return { table, ...(alias ? { alias } : {}), ...(args ? { args, column } : {}) };
  }

  columnDef(): ColumnDef {
    const cname = this.ident();
    let type = bare(this.ident());
    if (this.eat('(')) {
      type += `(${this.list(() => this.token()).join(',')})`;
      this.expect(')');
    }
    if (type === 'character' && this.eat('varying')) type = 'character varying';
    if (type === 'double' && this.eat('precision')) type = 'double precision';
    if (type === 'timestamp' && this.eat('with', 'time', 'zone')) type = 'timestamp with time zone';
    if (this.eat('without', 'time', 'zone')) type += ' without time zone';
    const col: ColumnDef = { name: cname, type, notNull: false, primaryKey: false, serial: /^(big|small)?serial$/.test(type) };
    for (;;) {
      if (this.eat('not', 'null')) col.notNull = true;
      else if (this.eat('null')) col.notNull = false;
      else if (this.eat('primary', 'key')) col.primaryKey = col.notNull = true;
      else if (this.eat('unique')) col.unique = true;
      else if (this.eat('default')) {
        const e = this.primary();
        if (e.k === 'lit') col.defaultValue = e.v;
        else if (e.k === 'fn' && e.name === 'now') col.defaultValue = 'now()';
      } else break;
    }
    if (col.serial) {
      col.notNull = true;
      col.type = type === 'bigserial' ? 'bigint' : type === 'smallserial' ? 'smallint' : 'integer';
    }
    return col;
  }

  insert(): Stmt {
    const table = bare(this.ident());
    let cols: string[] | undefined;
    if (this.eat('(')) {
      cols = this.list(() => this.ident());
      this.expect(')');
    }
    if (this.eat('select')) return { kind: 'insert', table, cols, rows: [], select: this.select() as SelectStmt };
    this.expect('values');
    const rows = this.list(() => {
      this.expect('(');
      const r = this.list(() => this.expr());
      this.expect(')');
      return r;
    });
    return { kind: 'insert', table, cols, rows };
  }

  create(): Stmt {
    if (this.eat('table')) {
      const ifNotExists = this.eat('if', 'not', 'exists');
      const name = bare(this.ident());
      this.expect('(');
      const cols: ColumnDef[] = [];
      const pk: string[] = [];
      do {
        if (this.eat('primary', 'key')) {
          this.expect('(');
          pk.push(...this.list(() => this.ident()));
          this.expect(')');
          continue;
        }
        if (this.is('constraint')) {
          this.i += 2;
          this.expect('primary', 'key', '(');
          pk.push(...this.list(() => this.ident()));
          this.expect(')');
          continue;
        }
        cols.push(this.columnDef());
      } while (this.eat(','));
      this.expect(')');
      return { kind: 'createTable', name, cols, ifNotExists, pk };
    }
    if (this.eat('database')) {
      const name = this.ident();
      let owner: string | undefined;
      while (!this.end()) {
        if (this.eat('owner')) {
          this.eat('=');
          owner = this.ident();
        } else this.i++;
      }
      return { kind: 'createDatabase', name, owner };
    }
    const user = this.is('user');
    if (this.eat('role') || this.eat('user')) {
      const name = this.ident();
      return { kind: 'role', create: true, name, opts: this.roleOpts(user) };
    }
    for (const w of ['view', 'or', 'materialized', 'policy', 'function', 'trigger', 'schema'])
      if (this.is(w)) throw new SqlError(`opsipelago: CREATE ${this.is('or') ? 'OR REPLACE' : w.toUpperCase()} is not simulated`);
    if (this.eat('sequence')) {
      const name = bare(this.ident());
      while (!this.end()) this.i++;
      return { kind: 'createSequence', name };
    }
    const unique = this.eat('unique');
    if (this.eat('index')) {
      const concurrently = this.eat('concurrently');
      const ifNotExists = this.eat('if', 'not', 'exists');
      const name = this.is('on') ? undefined : this.ident();
      this.expect('on');
      this.eat('only');
      const table = bare(this.ident());
      const using = this.eat('using') ? this.ident() : 'btree';
      if (using !== 'btree' && using !== 'hnsw') throw new SqlError(`opsipelago: ${using} indexes are not simulated (btree and pgvector's hnsw are)`);
      this.expect('(');
      let opclass: string | undefined;
      const cols = this.list(() => {
        const c = this.ident();
        if (using === 'hnsw' && this.peek()?.t === 'id') opclass = bare(this.ident());
        this.eat('asc') || this.eat('desc');
        return c;
      });
      this.expect(')');
      const base = { kind: 'createIndex' as const, name, table, cols, unique, concurrently, ifNotExists };
      if (using === 'btree') {
        if (!this.end()) throw new SqlError('opsipelago: INCLUDE, WHERE and WITH on CREATE INDEX are not simulated');
        return base;
      }
      const options: Record<string, string> = {};
      if (this.eat('with')) {
        this.expect('(');
        this.list(() => {
          const k = this.ident();
          this.expect('=');
          const sign = this.eat('-') ? '-' : '';
          options[k] = sign + this.token();
        });
        this.expect(')');
      }
      if (this.is('where')) throw new SqlError('opsipelago: partial indexes (WHERE on CREATE INDEX) are not simulated');
      return { ...base, method: 'hnsw', opclass, ...(Object.keys(options).length ? { options } : {}) };
    }
    if (unique) this.syntax();
    if (this.eat('extension')) {
      const ifNotExists = this.eat('if', 'not', 'exists');
      const name = this.ident();
      // WITH SCHEMA public, VERSION, CASCADE: nothing to change here.
      while (!this.end()) this.i++;
      return { kind: 'createExtension', name, ifNotExists };
    }
    if (this.is('schema')) {
      const tag = `CREATE ${this.token().toUpperCase()}`;
      while (!this.end()) this.i++;
      return { kind: 'noop', tag };
    }
    this.syntax();
  }

  roleOpts(login: boolean): RoleOpts {
    const o: RoleOpts = login ? { login: true } : {};
    this.eat('with');
    while (!this.end()) {
      if (this.eat('login')) o.login = true;
      else if (this.eat('nologin')) o.login = false;
      else if (this.eat('superuser')) o.superuser = true;
      else if (this.eat('nosuperuser')) o.superuser = false;
      else if (this.eat('createdb')) o.createdb = true;
      else if (this.eat('nocreatedb')) o.createdb = false;
      else if (this.eat('createrole')) o.createrole = true;
      else if (this.eat('nocreaterole')) o.createrole = false;
      else if (this.eat('replication')) o.replication = true;
      else if (this.eat('noreplication')) o.replication = false;
      else if (this.eat('encrypted') || this.eat('inherit') || this.eat('noinherit') || this.eat('bypassrls') || this.eat('nobypassrls')) continue;
      else if (this.eat('connection', 'limit')) {
        this.eat('-');
        this.token();
      } else if (this.eat('valid', 'until')) this.str();
      else if (this.eat('password')) o.password = this.eat('null') ? null : this.str();
      else this.syntax();
    }
    return o;
  }

  alter(): Stmt {
    if (this.eat('role') || this.eat('user')) {
      const name = this.ident();
      if (this.eat('owner')) this.syntax();
      if (this.is('set') || this.is('reset') || this.is('rename') || this.is('in')) throw new SqlError('opsipelago: ALTER ROLE ... SET, RESET and RENAME are not simulated');
      return { kind: 'role', create: false, name, opts: this.roleOpts(false) };
    }
    const what = this.eat('table') ? 'table' : this.eat('database') ? 'database' : this.eat('sequence') ? 'sequence' : this.eat('schema') ? 'schema' : this.syntax();
    this.eat('only');
    const name = bare(this.ident());
    if (this.eat('owner', 'to')) return { kind: 'alterOwner', what, name, owner: this.ident() };
    if (what === 'table' && this.eat('alter', 'column')) {
      const column = this.ident();
      this.expect('set', 'default');
      const e = this.primary();
      const arg = e.k === 'fn' && e.name === 'nextval' ? (e.args[0]?.k === 'cast' ? e.args[0].a : e.args[0]) : undefined;
      const seq = arg?.k === 'lit' ? bare(String(arg.v)) : '';
      return { kind: 'setDefault', table: name, column, sequence: seq };
    }
    if (what === 'table' && this.is('add') && !this.is('add', 'constraint')) {
      this.eat('add');
      this.eat('column');
      const ifNotExists = this.eat('if', 'not', 'exists');
      return { kind: 'addColumn', table: name, col: this.columnDef(), ifNotExists };
    }
    if (what === 'table' && this.eat('drop')) {
      this.eat('column');
      const ifExists = this.eat('if', 'exists');
      return { kind: 'dropColumn', table: name, column: this.ident(), ifExists };
    }
    if (what === 'table' && this.eat('add', 'constraint')) {
      const cname = this.ident();
      if (this.eat('unique', '(')) {
        const cols = this.list(() => this.ident());
        this.expect(')');
        return { kind: 'createIndex', name: cname, table: name, cols, unique: true, concurrently: false, ifNotExists: false, constraint: true };
      }
      this.expect('primary', 'key', '(');
      const cols = this.list(() => this.ident());
      this.expect(')');
      return { kind: 'addPrimaryKey', table: name, cols };
    }
    if (what === 'sequence') {
      while (!this.end()) this.i++;
      return { kind: 'noop', tag: 'ALTER SEQUENCE' };
    }
    throw new SqlError(`opsipelago: this ALTER ${what.toUpperCase()} is not simulated`);
  }

  grant(revoke: boolean): Stmt {
    // GRANT role TO role
    if (this.peek()?.t === 'id' && !['select', 'insert', 'update', 'delete', 'truncate', 'all', 'connect', 'create', 'usage', 'temporary', 'temp'].includes(this.peek()!.v)) {
      const role = this.ident();
      if (/^pg_/.test(role)) throw new SqlError(`opsipelago: the predefined role ${role} is not simulated`);
      this.expect(revoke ? 'from' : 'to');
      return { kind: 'grantRole', revoke, role, to: this.list(() => this.ident()) };
    }
    let privs: Privilege[] | 'ALL';
    if (this.eat('all')) {
      this.eat('privileges');
      privs = 'ALL';
    } else privs = this.list(() => this.ident().toUpperCase().replace(/^TEMP$/, 'TEMPORARY') as Privilege);
    if (this.is('(')) throw new SqlError('opsipelago: privileges on single columns are not simulated');
    this.expect('on');
    let target: Extract<Stmt, { kind: 'grant' }>['target'];
    if (this.eat('all', 'tables', 'in', 'schema')) target = { type: 'allTables', schema: this.ident() };
    else if (this.eat('database')) target = { type: 'database', name: this.ident() };
    else if (this.eat('schema')) target = { type: 'schema', name: this.ident() };
    else if (this.eat('all', 'sequences', 'in', 'schema') || this.eat('sequence')) {
      this.ident();
      while (!this.is(revoke ? 'from' : 'to')) this.i++;
      target = { type: 'table', names: [] };
    } else {
      this.eat('table');
      target = { type: 'table', names: this.list(() => bare(this.ident())) };
    }
    this.expect(revoke ? 'from' : 'to');
    const roles = this.list(() => (this.eat('public') ? 'PUBLIC' : this.ident()));
    return { kind: 'grant', revoke, privs, target, roles };
  }
}

export function parse(sql: string): Stmt {
  return new Parser(tokenize(sql)).statement();
}
