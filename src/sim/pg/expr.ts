/**
 * Expression evaluation for the PostgreSQL engine: column resolution over the FROM list (with PostgreSQL's
 * ambiguity and alias errors), operators, casts, CASE, functions and aggregates, intervals and timestamps,
 * and a static type for each expression (alignment, numeric scale, integer division).
 */
import type { Session } from './engine';
import { Cond, Expr, SqlError } from './sql';
import type { Column, Database, Value } from './types';
import { checkVectorType, isVectorType, toVector, VECTOR_OPS, vectorAggregate, vectorArith } from './vector';

/** One column visible in a query: the relation's name in the query (alias or table) and its column. */
export interface ScopeCol {
  rel: string;
  /** The table's real name (for "invalid reference to FROM-clause entry" hints). */
  table: string;
  col: Column;
}

export interface Row {
  scope: ScopeCol[];
  vals: Value[];
  /** In a grouped query: the rows of the group (aggregates run over them). */
  group?: Row[];
}

/** 'double' is a double precision result (a distance): it prints with all its digits. */
export type SqlType = 'int' | 'numeric' | 'double' | 'vector' | 'array' | 'text' | 'bool' | 'timestamp' | 'interval' | 'unknown';

/** Functions other modules add (system functions: locks, replication, sizes). */
export const sqlFunctions: Record<string, (s: Session, args: Value[]) => Value> = {};
/** Their result types. */
export const sqlFunctionTypes: Record<string, SqlType> = {};

export const AGGREGATES = ['count', 'sum', 'avg', 'min', 'max', 'string_agg', 'bool_and', 'bool_or'];
export const isAggregate = (e: Expr) => e.k === 'fn' && AGGREGATES.includes(e.name);

export function hasAggregate(e: Expr | undefined): boolean {
  if (!e) return false;
  switch (e.k) {
    case 'fn':
      return isAggregate(e) || e.args.some(hasAggregate);
    case 'bin':
      return hasAggregate(e.a) || hasAggregate(e.b);
    case 'neg':
    case 'cast':
      return hasAggregate(e.a);
    case 'case':
      return e.whens.some(([c, x]) => condHasAggregate(c) || hasAggregate(x)) || hasAggregate(e.else);
    case 'cond':
      return condHasAggregate(e.c);
    default:
      return false;
  }
}

export function condHasAggregate(c: Cond | undefined): boolean {
  if (!c) return false;
  switch (c.k) {
    case 'cmp':
      return hasAggregate(c.a) || hasAggregate(c.b);
    case 'null':
    case 'expr':
      return hasAggregate(c.a);
    case 'and':
    case 'or':
      return condHasAggregate(c.a) || condHasAggregate(c.b);
    case 'not':
      return condHasAggregate(c.a);
    case 'in':
      return hasAggregate(c.a) || c.list.some(hasAggregate);
    case 'between':
      return hasAggregate(c.a) || hasAggregate(c.lo) || hasAggregate(c.hi);
  }
}

// ---------------------------------------------------------------- column resolution

export function resolve(scope: ScopeCol[], e: { name: string; table?: string }): number {
  if (e.table) {
    const rels = new Set(scope.map((c) => c.rel));
    if (!rels.has(e.table)) {
      const byTable = scope.find((c) => c.table === e.table && c.rel !== c.table);
      if (byTable) throw new SqlError(`invalid reference to FROM-clause entry for table "${e.table}"`, undefined, `Perhaps you meant to reference the table alias "${byTable.rel}".`);
      throw new SqlError(`missing FROM-clause entry for table "${e.table}"`);
    }
    const i = scope.findIndex((c) => c.rel === e.table && c.col.name === e.name);
    if (i < 0) throw new SqlError(`column ${e.table}.${e.name} does not exist`);
    return i;
  }
  const hits = scope.map((c, i) => (c.col.name === e.name ? i : -1)).filter((i) => i >= 0);
  if (hits.length > 1) throw new SqlError(`column reference "${e.name}" is ambiguous`);
  if (!hits.length) throw new SqlError(`column "${e.name}" does not exist`);
  return hits[0];
}

// ---------------------------------------------------------------- types

export function typeOfColumn(type: string): SqlType {
  if (type.endsWith('[]')) return 'array';
  if (isVectorType(type)) return 'vector';
  if (/^(int|integer|bigint|smallint|serial|bigserial|smallserial|oid|xid)/.test(type)) return 'int';
  if (/^(numeric|decimal|real|double|float)/.test(type)) return 'numeric';
  if (/^bool/.test(type)) return 'bool';
  if (/^(timestamp|date)/.test(type)) return 'timestamp';
  if (/^interval/.test(type)) return 'interval';
  return 'text';
}

const castType = (t: string): SqlType => (/^(double|float)/.test(t) && !t.endsWith('[]') ? 'double' : /^(text|varchar|character|name|regclass|pg_lsn|inet)/.test(t) ? 'text' : typeOfColumn(t));

export function exprType(e: Expr, scope: ScopeCol[]): SqlType {
  switch (e.k) {
    case 'lit':
      return typeof e.v === 'number' ? (e.num === 'numeric' ? 'numeric' : 'int') : typeof e.v === 'boolean' ? 'bool' : 'unknown';
    case 'col': {
      try {
        return typeOfColumn(scope[resolve(scope, e)].col.type);
      } catch {
        return 'unknown';
      }
    }
    case 'star':
      return 'unknown';
    case 'neg':
      return exprType(e.a, scope);
    case 'cast':
      return castType(e.type);
    case 'cond':
      return 'bool';
    case 'case':
      return e.whens.length ? exprType(e.whens[0][1], scope) : 'unknown';
    case 'bin': {
      const a = exprType(e.a, scope), b = exprType(e.b, scope);
      if (e.op === '||') return 'text';
      if (e.op in VECTOR_OPS) return 'double';
      if (a === 'vector' || b === 'vector') return 'vector';
      if (a === 'double' || b === 'double') return 'double';
      if (a === 'timestamp' && b === 'timestamp' && e.op === '-') return 'interval';
      if (a === 'timestamp' || b === 'timestamp') return 'timestamp';
      if (a === 'interval' || b === 'interval') return 'interval';
      if (a === 'int' && b === 'int') return 'int';
      return a === 'numeric' || b === 'numeric' || a === 'int' || b === 'int' ? 'numeric' : 'unknown';
    }
    case 'fn': {
      const arg = e.args[0] ? exprType(e.args[0], scope) : 'unknown';
      switch (e.name) {
        case 'count':
        case 'length':
        case 'pg_backend_pid':
        case 'nextval':
        case 'setval':
        case 'currval':
          return 'int';
        case 'sum':
          return ['int', 'double', 'vector'].includes(arg) ? arg : 'numeric';
        case 'avg':
        case 'round':
        case 'abs':
          return e.name === 'abs' || arg === 'double' || arg === 'vector' ? arg : 'numeric';
        case 'min':
        case 'max':
        case 'coalesce':
        case 'nullif':
        case 'greatest':
        case 'least':
          return arg;
        case 'now':
        case 'current_timestamp':
        case 'date_trunc':
          return 'timestamp';
        case 'bool_and':
        case 'bool_or':
        case 'pg_is_in_recovery':
          return 'bool';
      }
      return sqlFunctionTypes[e.name] ?? 'text';
    }
  }
}

/** Decimal places a numeric expression always shows (undefined: varies, or not numeric). */
export function exprScale(e: Expr, scope: ScopeCol[]): number | undefined {
  switch (e.k) {
    case 'lit':
      return typeof e.v === 'number' && e.num === 'numeric' ? e.scale ?? 0 : undefined;
    case 'col': {
      try {
        const m = /\(\d+,\s*(\d+)\)/.exec(scope[resolve(scope, e)].col.type);
        return m ? Number(m[1]) : undefined;
      } catch {
        return undefined;
      }
    }
    case 'cast': {
      const m = /\(\d+,\s*(\d+)\)/.exec(e.type);
      return m ? Number(m[1]) : undefined;
    }
    case 'neg':
      return exprScale(e.a, scope);
    case 'bin': {
      if (e.op === '/' || e.op === '||') return undefined;
      const a = exprScale(e.a, scope) ?? (exprType(e.a, scope) === 'int' ? 0 : undefined);
      const b = exprScale(e.b, scope) ?? (exprType(e.b, scope) === 'int' ? 0 : undefined);
      if (a === undefined || b === undefined || (exprType(e, scope) !== 'numeric')) return undefined;
      return e.op === '*' ? a + b : Math.max(a, b);
    }
    case 'fn':
      if (['sum', 'min', 'max', 'abs', 'coalesce'].includes(e.name) && e.args[0]) return exprScale(e.args[0], scope);
      if (e.name === 'round') return e.args[1]?.k === 'lit' ? Number(e.args[1].v) : 0;
      return undefined;
    default:
      return undefined;
  }
}

// ---------------------------------------------------------------- object ids

/** A table's OID (stable: by its position in the database). */
export function relOid(db: Database | undefined, table: string): number | null {
  if (!db) return null;
  const i = Object.keys(db.tables).indexOf(table);
  return i < 0 ? null : 16385 + i * 3;
}

/** Every index of a database with its OID: the primary key's first, then the others (after the table's). */
export function indexOids(db: Database): { table: string; name: string; oid: number }[] {
  return Object.values(db.tables).flatMap((t) => {
    const pk = t.columns.some((c) => c.primaryKey) ? [`${t.name}_pkey`] : [];
    return [...pk, ...(t.indexes ?? []).map((i) => i.name)].map((name, n) => ({ table: t.name, name, oid: relOid(db, t.name)! + 1 + n }));
  });
}

function regclass(s: Session, v: Value): Value {
  if (v === null) return null;
  if (typeof v === 'number' || /^\d+$/.test(String(v))) {
    const name = Object.keys(s.db.tables).find((t) => relOid(s.db, t) === Number(v)) ?? indexOids(s.db).find((i) => i.oid === Number(v))?.name;
    return name ?? String(v);
  }
  const name = String(v).replace(/^public\./, '');
  if (!s.db.tables[name] && !(name in s.db.sequences) && !indexOids(s.db).some((i) => i.name === name)) throw new SqlError(`relation "${v}" does not exist`);
  return name;
}

function relationOid(s: Session, v: Value): Value {
  if (v === null) return null;
  const name = String(v);
  return relOid(s.db, name) ?? indexOids(s.db).find((i) => i.name === name)?.oid ?? (/^\d+$/.test(name) ? Number(name) : null);
}

// ---------------------------------------------------------------- values

export function stamp(ms: number): string {
  return new Date(ms).toISOString().replace('T', ' ').replace('Z', '+00');
}

const STAMP = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?)?(Z|[+-]\d{2}(?::?\d{2})?)?$/;
const INTERVAL = /^(-?\d+ days? ?)?(-?\d{2,}:\d{2}:\d{2}(\.\d+)?)?$/;

export function parseStamp(v: string): number | null {
  const m = STAMP.exec(v.trim());
  if (!m) return null;
  const [, d, h = '00', mi = '00', sec = '00', frac = ''] = m;
  const ms = Date.parse(`${d}T${h}:${mi}:${sec}${frac}Z`);
  return Number.isNaN(ms) ? null : ms;
}

const UNITS: Record<string, number> = { microsecond: 1e-6, millisecond: 0.001, ms: 0.001, second: 1, sec: 1, s: 1, minute: 60, min: 60, m: 60, hour: 3600, h: 3600, hr: 3600, day: 86400, d: 86400, week: 604800, w: 604800, month: 2592000, mon: 2592000, year: 31536000, y: 31536000 };

/** Seconds in an interval value ('5 minutes', '1 day 02:00:00', '00:00:05.12'), or null. */
export function intervalSeconds(v: string): number | null {
  const t = v.trim().toLowerCase();
  if (!t) return null;
  let total = 0;
  let rest = t;
  const clock = /(-?)(\d+):(\d{2})(?::(\d{2}(?:\.\d+)?))?$/.exec(rest);
  if (clock) {
    total += (Number(clock[2]) * 3600 + Number(clock[3]) * 60 + Number(clock[4] ?? 0)) * (clock[1] ? -1 : 1);
    rest = rest.slice(0, clock.index).trim();
  }
  for (const m of rest.matchAll(/(-?\d+(?:\.\d+)?)\s*([a-z]+)/g)) {
    const unit = UNITS[m[2].replace(/s$/, '')] ?? UNITS[m[2]];
    if (unit === undefined) return null;
    total += Number(m[1]) * unit;
    rest = rest.replace(m[0], '');
  }
  return rest.trim() ? null : total;
}

/** PostgreSQL's interval output: 00:12:34.567, 1 day 02:00:00. */
export function fmtInterval(sec: number): string {
  const neg = sec < 0;
  let s = Math.abs(sec);
  const days = Math.floor(s / 86400);
  s -= days * 86400;
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  const rest = s - h * 3600 - m * 60;
  const whole = Math.floor(rest);
  const frac = Math.round((rest - whole) * 1e6);
  const clock = `${neg ? '-' : ''}${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(whole).padStart(2, '0')}${frac ? '.' + String(frac).padStart(6, '0').replace(/0+$/, '') : ''}`;
  return days ? `${neg ? '-' : ''}${days} day${days === 1 ? '' : 's'} ${clock}` : clock;
}

/** Numeric division and avg: PostgreSQL's result scale (at least 16 significant digits). */
export function divScale(q: number, inputScale = 0): number {
  const a = Math.abs(q);
  const weight = a === 0 ? 0 : Math.floor(Math.log10(a) / 4);
  return Math.min(20, Math.max(inputScale, 16 - weight * 4));
}

export const fmtNumeric = (n: number, scale: number) => n.toFixed(scale);

const numLike = (v: Value) => typeof v === 'number' || (typeof v === 'string' && /^-?\d+\.\d+$/.test(v));

export function compare(a: Value, b: Value): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if ((typeof a === 'number' || typeof b === 'number') && numLike(a) && numLike(b)) return Number(a) - Number(b);
  if (typeof a === 'string' && typeof b === 'string') {
    if (numLike(a) && numLike(b)) return Number(a) - Number(b);
    if (INTERVAL.test(a) && INTERVAL.test(b) && /:/.test(a + b)) {
      const x = intervalSeconds(a), y = intervalSeconds(b);
      if (x !== null && y !== null) return x - y;
    }
  }
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);
  const x = String(a), y = String(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

function toNumber(v: Value, what: string): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') throw new SqlError(`operator does not exist: boolean ${what} integer`);
  const n = Number(v);
  if (v === '' || Number.isNaN(n)) throw new SqlError(`invalid input syntax for type numeric: "${v}"`);
  return n;
}

const NO_OPERATOR = 'No operator matches the given name and argument types. You might need to add explicit type casts.';
const TYPE_NAMES: Partial<Record<SqlType, string>> = { int: 'integer', bool: 'boolean', double: 'double precision', timestamp: 'timestamp with time zone' };

/** a <=> b and the other operators of pgvector: both sides vectors, or text literals that become one. */
function vectorOperator(e: Extract<Expr, { k: 'bin' }>, a: Value, b: Value, scope: ScopeCol[], types: [SqlType, SqlType]): Value {
  const f = VECTOR_OPS[e.op];
  const name = (t: SqlType, x: Expr) => (t === 'array' && x.k === 'cast' ? x.type : t === 'text' && x.k === 'col' ? (scope[resolve(scope, x)]?.col.type ?? t) : TYPE_NAMES[t] ?? t);
  const fits = types.every((t) => t === 'vector' || t === 'unknown') && types.includes('vector');
  if (!fits || (!f && !['+', '-', '*'].includes(e.op))) throw new SqlError(`operator does not exist: ${name(types[0], e.a)} ${e.op} ${name(types[1], e.b)}`, undefined, NO_OPERATOR);
  if (a === null || b === null) return null;
  return f ? f(a, b) : vectorArith(e.op, a, b);
}

function arith(e: Extract<Expr, { k: 'bin' }>, a: Value, b: Value, scope: ScopeCol[]): Value {
  if (e.op.length === 3 || (e.op !== '||' && (exprType(e.a, scope) === 'vector' || exprType(e.b, scope) === 'vector'))) return vectorOperator(e, a, b, scope, [exprType(e.a, scope), exprType(e.b, scope)]);
  if (a === null || b === null) return null;
  if (e.op === '||') return String(a) + String(b);
  const ta = exprType(e.a, scope), tb = exprType(e.b, scope);
  if (ta === 'timestamp' || tb === 'timestamp' || ta === 'interval' || tb === 'interval') {
    const sa = ta === 'timestamp' ? parseStamp(String(a)) : null;
    const sb = tb === 'timestamp' ? parseStamp(String(b)) : null;
    if (sa !== null && sb !== null && e.op === '-') return fmtInterval((sa - sb) / 1000);
    const ia = ta === 'interval' || (ta === 'unknown' && sa === null) ? intervalSeconds(String(a)) : null;
    const ib = tb === 'interval' || (tb === 'unknown' && sb === null) ? intervalSeconds(String(b)) : null;
    if (sa !== null && ib !== null && (e.op === '+' || e.op === '-')) return stamp(sa + (e.op === '+' ? 1 : -1) * ib * 1000);
    if (sb !== null && ia !== null && e.op === '+') return stamp(sb + ia * 1000);
    if (ia !== null && ib !== null && (e.op === '+' || e.op === '-')) return fmtInterval(ia + (e.op === '+' ? 1 : -1) * ib);
    throw new SqlError(`operator does not exist: ${ta === 'timestamp' ? 'timestamp with time zone' : ta} ${e.op} ${tb === 'timestamp' ? 'timestamp with time zone' : tb}`, undefined, NO_OPERATOR);
  }
  const x = toNumber(a, e.op), y = toNumber(b, e.op);
  const type = exprType(e, scope);
  if (type === 'double') {
    if (e.op === '/' && y === 0) throw new SqlError('division by zero');
    return e.op === '+' ? x + y : e.op === '-' ? x - y : e.op === '*' ? x * y : e.op === '/' ? x / y : x % y;
  }
  const ints = type === 'int';
  switch (e.op) {
    case '+':
      return round(x + y);
    case '-':
      return round(x - y);
    case '*':
      return round(x * y);
    case '%':
      if (y === 0) throw new SqlError('division by zero');
      return x % y;
    case '/': {
      if (y === 0) throw new SqlError('division by zero');
      if (ints) return Math.trunc(x / y);
      const q = x / y;
      return fmtNumeric(q, divScale(q, Math.max(exprScale(e.a, scope) ?? 0, exprScale(e.b, scope) ?? 0)));
    }
  }
  throw new SqlError(`operator does not exist: ${e.op}`);
}

const round = (n: number) => Math.round(n * 1e9) / 1e9;

function cast(v: Value, type: string): Value {
  if (v === null) return null;
  const t = castType(type);
  if (t === 'vector') return toVector(v, type);
  if (t === 'array') return String(v);
  if (/^interval/.test(type)) {
    const sec = typeof v === 'number' ? v : intervalSeconds(String(v));
    if (sec === null) throw new SqlError(`invalid input syntax for type interval: "${v}"`);
    return fmtInterval(sec);
  }
  if (/^(timestamp|date)/.test(type)) {
    const ms = parseStamp(String(v));
    if (ms === null) throw new SqlError(`invalid input syntax for type ${type}: "${v}"`);
    return /^date/.test(type) ? stamp(ms).slice(0, 10) : String(v).includes('+') || type.includes('with time zone') || type === 'timestamptz' ? stamp(ms) : stamp(ms).replace(/\+00$/, '');
  }
  if (t === 'int') {
    const n = typeof v === 'number' ? v : Number(String(v).trim());
    if (typeof v !== 'number' && !/^\s*-?\d+(\.\d+)?\s*$/.test(String(v))) throw new SqlError(`invalid input syntax for type integer: "${v}"`);
    return Math.round(n);
  }
  if (t === 'numeric' || t === 'double') {
    const n = Number(v);
    if (Number.isNaN(n)) throw new SqlError(`invalid input syntax for type numeric: "${v}"`);
    const m = /\(\d+,\s*(\d+)\)/.exec(type);
    return m ? fmtNumeric(n, Number(m[1])) : n;
  }
  if (t === 'bool') {
    const s = String(v).toLowerCase();
    if (['t', 'true', 'yes', 'on', '1'].includes(s)) return true;
    if (['f', 'false', 'no', 'off', '0'].includes(s)) return false;
    throw new SqlError(`invalid input syntax for type boolean: "${v}"`);
  }
  return typeof v === 'boolean' ? (v ? 'true' : 'false') : String(v);
}

function aggregate(s: Session, e: Extract<Expr, { k: 'fn' }>, row: Row | undefined): Value {
  if (!row?.group) throw new SqlError(`aggregate functions are not allowed in WHERE`);
  const rows = row.group;
  if (e.name === 'count' && e.star) return rows.length;
  let vals = rows.map((r) => evalExpr(s, e.args[0], r)).filter((v) => v !== null);
  if (e.distinct) vals = vals.filter((v, i) => vals.findIndex((x) => compare(x, v) === 0) === i);
  if (e.name === 'count') return vals.length;
  if (!vals.length) return null;
  const type = exprType(e.args[0], row.scope);
  if (type === 'vector' && (e.name === 'avg' || e.name === 'sum')) return vectorAggregate(e.name, vals);
  if (type === 'double' && (e.name === 'avg' || e.name === 'sum')) return vals.reduce((x: number, v) => x + Number(v), 0) / (e.name === 'avg' ? vals.length : 1);
  switch (e.name) {
    case 'sum': {
      const sum = Math.round(vals.reduce((x: number, v) => x + Number(v), 0) * 1e6) / 1e6;
      return sum;
    }
    case 'avg': {
      const q = vals.reduce((x: number, v) => x + Number(v), 0) / vals.length;
      return fmtNumeric(q, divScale(q, exprScale(e.args[0], row.scope) ?? 0));
    }
    case 'string_agg': {
      const sep = String(evalExpr(s, e.args[1], rows[0]) ?? '');
      return vals.map(String).join(sep);
    }
    case 'bool_and':
      return vals.every((v) => v === true);
    case 'bool_or':
      return vals.some((v) => v === true);
  }
  return vals.reduce((x, v) => ((e.name === 'min' ? compare(v, x) < 0 : compare(v, x) > 0) ? v : x));
}

function truncStamp(unit: string, v: Value): Value {
  if (v === null) return null;
  const ms = parseStamp(String(v));
  if (ms === null) throw new SqlError(`invalid input syntax for type timestamp with time zone: "${v}"`);
  const d = new Date(ms);
  const parts: Record<string, () => void> = {
    year: () => d.setUTCMonth(0, 1),
    month: () => d.setUTCDate(1),
    week: () => d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)),
  };
  const order = ['microseconds', 'milliseconds', 'second', 'minute', 'hour', 'day', 'week', 'month', 'year'];
  const u = unit.toLowerCase();
  const i = order.indexOf(u);
  if (i < 0) throw new SqlError(`unit "${unit}" not recognized for type timestamp with time zone`);
  if (i >= 2) d.setUTCMilliseconds(0);
  if (i >= 3) d.setUTCSeconds(0);
  if (i >= 4) d.setUTCMinutes(0);
  if (i >= 5) d.setUTCHours(0);
  if (u === 'week') parts.week();
  if (i >= 7) parts.month();
  if (i >= 8) parts.year();
  return d.toISOString().replace('T', ' ').replace(/\.\d+Z$/, '+00');
}

export function evalExpr(s: Session, e: Expr, row?: Row): Value {
  switch (e.k) {
    case 'lit':
      return e.v;
    case 'star':
      throw new SqlError('syntax error at or near "*"');
    case 'col': {
      if (!row) throw new SqlError(e.table ? `missing FROM-clause entry for table "${e.table}"` : `column "${e.name}" does not exist`);
      return row.vals[resolve(row.scope, e)];
    }
    case 'neg': {
      const v = evalExpr(s, e.a, row);
      return v === null ? null : -toNumber(v, '-');
    }
    case 'cast':
      if (/^regclass/.test(e.type)) return regclass(s, evalExpr(s, e.a, row));
      // 'name'::regclass::oid is the relation's oid.
      if (/^oid$/.test(e.type) && e.a.k === 'cast' && /^regclass/.test(e.a.type)) return relationOid(s, evalExpr(s, e.a, row));
      if (isVectorType(e.type)) checkVectorType(s, e.type);
      return cast(evalExpr(s, e.a, row), e.type);
    case 'cond':
      return test(s, e.c, row ?? { scope: [], vals: [] });
    case 'case': {
      for (const [c, x] of e.whens) if (test(s, c, row ?? { scope: [], vals: [] })) return evalExpr(s, x, row);
      return e.else ? evalExpr(s, e.else, row) : null;
    }
    case 'bin':
      return arith(e, evalExpr(s, e.a, row), evalExpr(s, e.b, row), row?.scope ?? []);
    case 'fn': {
      if (isAggregate(e)) return aggregate(s, e, row);
      const a = e.args.map((x) => evalExpr(s, x, row));
      switch (e.name) {
        case 'now':
        case 'current_timestamp':
        case 'statement_timestamp':
        case 'transaction_timestamp':
          return stamp(s.now);
        case 'current_date':
          return stamp(s.now).slice(0, 10);
        case 'current_user':
        case 'session_user':
          return s.role.name;
        case 'current_database':
          return s.db.name;
        case 'version':
          // Amazon RDS (its engine superuser is rdsadmin) prints its own build.
          if (s.cluster.roles.rdsadmin?.superuser) return `PostgreSQL ${s.cluster.version} on x86_64-pc-linux-gnu, compiled by gcc (GCC) 12.4.0, 64-bit`;
          return `PostgreSQL ${s.cluster.version} (Ubuntu ${s.cluster.version}-0ubuntu0.24.04.1) on x86_64-pc-linux-gnu, compiled by gcc (Ubuntu 13.2.0-23ubuntu4) 13.2.0, 64-bit`;
        case 'pg_reload_conf':
          if (!s.role.superuser) throw new SqlError('permission denied for function pg_reload_conf');
          s.reload?.();
          return true;
        case 'set_config':
          return a[1];
        case 'lower':
          return a[0] === null ? null : String(a[0]).toLowerCase();
        case 'upper':
          return a[0] === null ? null : String(a[0]).toUpperCase();
        case 'length':
          return a[0] === null ? null : String(a[0]).length;
        // A negative number counts from the other end, as JavaScript's slice does.
        case 'left':
          return a[0] === null || a[1] === null ? null : String(a[0]).slice(0, toNumber(a[1], 'left'));
        case 'right':
          return a[0] === null || a[1] === null ? null : toNumber(a[1], 'right') === 0 ? '' : String(a[0]).slice(-toNumber(a[1], 'right'));
        case 'repeat':
          return a[0] === null || a[1] === null ? null : String(a[0]).repeat(Math.max(0, Math.min(100_000, toNumber(a[1], 'repeat'))));
        case 'coalesce':
          return a.find((v) => v !== null) ?? null;
        case 'nullif':
          return a[0] !== null && a[1] !== null && compare(a[0], a[1]) === 0 ? null : a[0];
        case 'greatest':
        case 'least': {
          const vs = a.filter((v) => v !== null);
          if (!vs.length) return null;
          return vs.reduce((x, v) => ((e.name === 'greatest' ? compare(v, x) > 0 : compare(v, x) < 0) ? v : x));
        }
        case 'abs':
          return a[0] === null ? null : typeof a[0] === 'string' ? a[0].replace(/^-/, '') : Math.abs(toNumber(a[0], 'abs'));
        case 'round': {
          if (a[0] === null) return null;
          if (a[1] !== undefined && exprType(e.args[0], row?.scope ?? []) === 'double') throw new SqlError('function round(double precision, integer) does not exist', undefined, 'No function matches the given name and argument types. You might need to add explicit type casts.');
          const n = toNumber(a[0], 'round');
          const d = a[1] === undefined ? 0 : Number(a[1]);
          const f = 10 ** d;
          const r = Math.round(Math.abs(n) * f + 1e-9) / f * Math.sign(n);
          return d > 0 ? fmtNumeric(r, d) : r;
        }
        case 'concat':
          return a.filter((v) => v !== null).map(String).join('');
        case 'date_trunc':
          return truncStamp(String(a[0]), a[1]);
        case 'nextval': {
          const seq = String(a[0]).replace(/^public\./, '');
          if (!(seq in s.db.sequences)) throw new SqlError(`relation "${seq}" does not exist`);
          return ++s.db.sequences[seq];
        }
        case 'setval': {
          const seq = String(a[0]).replace(/^public\./, '');
          if (!(seq in s.db.sequences)) throw new SqlError(`relation "${seq}" does not exist`);
          s.db.sequences[seq] = Number(a[1]);
          return Number(a[1]);
        }
      }
      const f = sqlFunctions[e.name];
      if (f) return f(s, a);
      throw new SqlError(`function ${e.name}(${a.map((v) => (v === null ? 'unknown' : typeof v === 'number' ? 'integer' : typeof v === 'boolean' ? 'boolean' : 'unknown')).join(', ')}) does not exist`, undefined, 'No function matches the given name and argument types. You might need to add explicit type casts.');
    }
  }
}

function truthy(v: Value): boolean {
  if (v === null) return false;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string' && ['t', 'true'].includes(v)) return true;
  if (typeof v === 'string' && ['f', 'false'].includes(v)) return false;
  throw new SqlError(`argument of WHERE must be type boolean, not type ${typeof v === 'number' ? 'integer' : 'text'}`);
}

export function test(s: Session, c: Cond, row: Row): boolean {
  switch (c.k) {
    case 'and':
      return test(s, c.a, row) && test(s, c.b, row);
    case 'or':
      return test(s, c.a, row) || test(s, c.b, row);
    case 'not':
      return !test(s, c.a, row);
    case 'expr':
      return truthy(evalExpr(s, c.a, row));
    case 'null': {
      const v = evalExpr(s, c.a, row);
      return c.not ? v !== null : v === null;
    }
    case 'in': {
      const v = evalExpr(s, c.a, row);
      if (v === null) return false;
      const hit = c.list.some((x) => {
        const w = evalExpr(s, x, row);
        return w !== null && cmp('=', v, w);
      });
      return c.not ? !hit : hit;
    }
    case 'between': {
      const v = evalExpr(s, c.a, row);
      const lo = evalExpr(s, c.lo, row), hi = evalExpr(s, c.hi, row);
      if (v === null || lo === null || hi === null) return false;
      const inside = cmp('>=', v, lo) && cmp('<=', v, hi);
      return c.not ? !inside : inside;
    }
    case 'cmp': {
      const a = evalExpr(s, c.a, row);
      const b = evalExpr(s, c.b, row);
      if (a === null || b === null) return false;
      if (c.op === 'like' || c.op === 'ilike') {
        const re = new RegExp('^' + String(b).replace(/[.+^${}()|[\]\\?*]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.') + '$', c.op === 'ilike' ? 'is' : 's');
        return re.test(String(a));
      }
      return cmp(c.op, a, b);
    }
  }
}

function cmp(op: string, a0: Value, b0: Value): boolean {
  let a = a0, b = b0;
  if (typeof a === 'number' && typeof b === 'string' && b.trim() !== '' && !Number.isNaN(Number(b))) b = Number(b);
  if (typeof b === 'number' && typeof a === 'string' && a.trim() !== '' && !Number.isNaN(Number(a))) a = Number(a);
  if (typeof a === 'boolean' && typeof b === 'string') b = ['t', 'true', 'yes', 'on', '1'].includes(b.toLowerCase());
  if (typeof b === 'boolean' && typeof a === 'string') a = ['t', 'true', 'yes', 'on', '1'].includes(a.toLowerCase());
  // An interval written as text ('5 minutes') against an interval value.
  if (typeof a === 'string' && typeof b === 'string' && /:\d{2}:\d{2}/.test(a) && !/:/.test(b)) {
    const x = intervalSeconds(a), y = intervalSeconds(b);
    if (x !== null && y !== null) return cmpNum(op, x - y);
  }
  return cmpNum(op, compare(a, b));
}

const cmpNum = (op: string, d: number) => (op === '=' ? d === 0 : op === '<>' ? d !== 0 : op === '<' ? d < 0 : op === '>' ? d > 0 : op === '<=' ? d <= 0 : d >= 0);
