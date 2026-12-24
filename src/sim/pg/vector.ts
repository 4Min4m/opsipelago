/**
 * pgvector 0.6.0 (Ubuntu 24.04's postgresql-16-pgvector): the `vector` type, its distances and functions, and the
 * rules of HNSW indexes. Values are pgvector's text form ('[1,2,3]', 4-byte floats). An HNSW scan returns the
 * `hnsw.ef_search` nearest rows and nothing more, as the real one does; the simulator finds them exactly, while a
 * real index may miss a few.
 */
import type { Session } from './engine';
import { SqlError } from './sql';
import type { Index, Table, Value } from './types';

const MAX_DIM = 16_000;
const HNSW_MAX_DIM = 2000;
export const EF_SEARCH = 'hnsw.ef_search';

export const isVectorType = (type: string) => /^vector(\(|$)/.test(type);
export const dimsOf = (type: string): number | undefined => {
  const m = /^vector\((.*)\)$/.exec(type);
  return m ? Number(m[1]) : undefined;
};

/** Is the type there, and is its length a legal one? */
export function checkVectorType(s: Session, type: string): void {
  if (!isVectorType(type)) return;
  if (!s.db.extensions?.vector) throw new SqlError('type "vector" does not exist');
  const n = dimsOf(type);
  if (n === undefined) return;
  if (!Number.isInteger(n)) throw new SqlError('invalid type modifier');
  if (n < 1) throw new SqlError('dimensions for type vector must be at least 1');
  if (n > MAX_DIM) throw new SqlError(`dimensions for type vector cannot exceed ${MAX_DIM}`);
}

// ---------------------------------------------------------------- values

/** Parsed vectors by their text: a query compares the same rows again and again. */
const cache = new Map<string, Float32Array>();

export function parseVector(v: Value): Float32Array {
  const lit = String(v);
  const hit = cache.get(lit);
  if (hit) return hit;
  const text = lit.trim();
  const malformed = (detail?: string) => new SqlError(`malformed vector literal: "${lit}"`, detail);
  const syntax = () => new SqlError(`invalid input syntax for type vector: "${lit}"`);
  if (!text.startsWith('[')) throw malformed('Vector contents must start with "[".');
  const end = text.indexOf(']');
  if (end < 0) {
    if (text.slice(1).split(',').some((x) => !/^\s*[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?\s*$/i.test(x)) && text.length > 1) throw syntax();
    throw malformed('Unexpected end of input.');
  }
  if (end !== text.length - 1) throw malformed('Junk after closing right brace.');
  const inner = text.slice(1, end);
  if (!inner.trim()) throw new SqlError('vector must have at least 1 dimension');
  if (inner.includes(',,')) throw malformed();
  const parts = inner.split(',');
  if (parts.length > MAX_DIM) throw new SqlError(`vector cannot have more than ${MAX_DIM} dimensions`);
  const out = new Float32Array(parts.length);
  parts.forEach((p, i) => {
    const t = p.trim();
    if (/^[-+]?nan$/i.test(t)) throw new SqlError('NaN not allowed in vector');
    if (/^[-+]?inf(inity)?$/i.test(t)) throw new SqlError('infinite value not allowed in vector');
    if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t)) throw syntax();
    out[i] = Number(t);
    if (!Number.isFinite(out[i])) throw new SqlError('infinite value not allowed in vector');
  });
  if (cache.size > 20_000) cache.clear();
  cache.set(lit, out);
  return out;
}

/** The shortest decimal that reads back as the same 4-byte float (float4out). */
function float4(x: number): string {
  if (x === 0) return Object.is(x, -0) ? '-0' : '0';
  for (let p = 1; p <= 9; p++) {
    const n = Number(x.toPrecision(p));
    if (Math.fround(n) !== x) continue;
    const exp = Math.floor(Math.log10(Math.abs(n)) + 1e-12);
    if (exp >= -4 && exp < 6) return String(n);
    const [m, e] = n.toExponential().split('e');
    return `${m}e${e[0]}${e.slice(1).padStart(2, '0')}`;
  }
  return String(x);
}

export function vectorText(x: ArrayLike<number>): string {
  const text = `[${Array.from(x, float4).join(',')}]`;
  if (!cache.has(text)) cache.set(text, Float32Array.from(x));
  return text;
}

/** A value stored in (or cast to) `type`: checked, and written the way pgvector prints it. */
export function toVector(v: Value, type: string): Value {
  if (v === null) return null;
  if (typeof v !== 'string') throw new SqlError(`cannot cast type ${typeof v === 'number' ? 'integer' : 'boolean'} to vector`);
  // An SQL array ('{1,2,3}'::real[]) has a cast to vector.
  const x = parseVector(/^\{.*\}$/.test(v) ? `[${v.slice(1, -1)}]` : v);
  const want = dimsOf(type);
  if (want !== undefined && want !== x.length) throw new SqlError(`expected ${want} dimensions, not ${x.length}`);
  return vectorText(x);
}

// ---------------------------------------------------------------- distances

function pair(a: Value, b: Value): [Float32Array, Float32Array] {
  const x = parseVector(a), y = parseVector(b);
  if (x.length !== y.length) throw new SqlError(`different vector dimensions ${x.length} and ${y.length}`);
  return [x, y];
}

const f = Math.fround;
function dot(x: Float32Array, y: Float32Array): number {
  let d = 0;
  for (let i = 0; i < x.length; i++) d = f(d + f(x[i] * y[i]));
  return d;
}

function l2(a: Value, b: Value): number {
  const [x, y] = pair(a, b);
  let d = 0;
  for (let i = 0; i < x.length; i++) {
    const diff = f(x[i] - y[i]);
    d = f(d + f(diff * diff));
  }
  return Math.sqrt(d);
}

function cosine(a: Value, b: Value): number {
  const [x, y] = pair(a, b);
  const sim = dot(x, y) / Math.sqrt(dot(x, x) * dot(y, y));
  return 1 - Math.max(-1, Math.min(1, sim));
}

function l1(a: Value, b: Value): number {
  const [x, y] = pair(a, b);
  let d = 0;
  for (let i = 0; i < x.length; i++) d = f(d + Math.abs(f(x[i] - y[i])));
  return d;
}

/** The distance operators. `<+>` (L1) came with 0.7.0. */
export const VECTOR_OPS: Record<string, (a: Value, b: Value) => number> = {
  '<->': l2,
  '<#>': (a, b) => dot(...pair(a, b)) * -1,
  '<=>': cosine,
};

export function vectorArith(op: string, a: Value, b: Value): Value {
  const [x, y] = pair(a, b);
  return vectorText(x.map((v, i) => (op === '+' ? v + y[i] : op === '-' ? v - y[i] : v * y[i])));
}

/** avg(vector) and sum(vector). */
export function vectorAggregate(name: 'avg' | 'sum', vals: Value[]): Value {
  const total = Array.from(parseVector(vals[0]));
  for (const v of vals.slice(1)) pair(vals[0], v)[1].forEach((n, i) => (total[i] += n));
  return vectorText(Float32Array.from(total, (n) => (name === 'avg' ? n / vals.length : n)));
}

const two = (fn: (a: Value, b: Value) => number) => (_s: Session, a: Value[]) => (a[0] === null || a[1] === null ? null : fn(a[0], a[1]));
const one = (fn: (x: Float32Array) => number) => (_s: Session, a: Value[]) => (a[0] === null ? null : fn(parseVector(a[0])));
/** pgvector's functions; extensions.ts adds them to the engine's. */
export const VECTOR_FUNCTIONS: Record<string, (s: Session, args: Value[]) => Value> = {
  l2_distance: two(l2),
  inner_product: two((a, b) => dot(...pair(a, b))),
  cosine_distance: two(cosine),
  l1_distance: two(l1),
  vector_dims: one((x) => x.length),
  vector_norm: one((x) => Math.sqrt(x.reduce((n, v) => n + v * v, 0))),
};

// ---------------------------------------------------------------- HNSW indexes

const OPCLASSES: Record<string, string> = { vector_l2_ops: '<->', vector_ip_ops: '<#>', vector_cosine_ops: '<=>' };
/** The distance operator an index answers. */
export const indexOperator = (i: Index) => (i.method === 'hnsw' ? OPCLASSES[i.opclass ?? ''] : undefined);

const OPTIONS: Record<string, [number, number, number]> = { m: [16, 2, 100], ef_construction: [64, 4, 1000] };
export const hnswOption = (i: Index, name: 'm' | 'ef_construction') => Number(i.options?.[name] ?? OPTIONS[name][0]);

/** CREATE INDEX ... USING hnsw: PostgreSQL's and pgvector's refusals, in their order. */
export function checkHnsw(s: Session, t: Table, i: Index): void {
  if (!s.db.extensions?.vector) throw new SqlError('access method "hnsw" does not exist');
  if (i.unique) throw new SqlError('access method "hnsw" does not support unique indexes');
  if (i.columns.length > 1) throw new SqlError('access method "hnsw" does not support multicolumn indexes');
  const type = t.columns.find((c) => c.name === i.columns[0])!.type;
  if (!i.opclass) throw new SqlError(`data type ${type.replace(/\(.*/, '')} has no default operator class for access method "hnsw"`, undefined, 'You must specify an operator class for the index or define a default operator class for the data type.');
  if (!OPCLASSES[i.opclass]) throw new SqlError(`operator class "${i.opclass}" does not exist for access method "hnsw"`);
  if (!isVectorType(type)) throw new SqlError(`operator class "${i.opclass}" does not accept data type ${type.replace(/\(.*/, '')}`);
  for (const [k, v] of Object.entries(i.options ?? {})) {
    if (!OPTIONS[k]) throw new SqlError(`unrecognized parameter "${k}"`);
    const [, lo, hi] = OPTIONS[k];
    if (!/^-?\d+$/.test(v)) throw new SqlError(`invalid value for integer option "${k}": ${v}`);
    if (Number(v) < lo || Number(v) > hi) throw new SqlError(`value ${v} out of bounds for option "${k}"`, `Valid values are between "${lo}" and "${hi}".`);
  }
  const dims = dimsOf(type);
  if (dims === undefined) throw new SqlError('column does not have dimensions');
  if (dims > HNSW_MAX_DIM) throw new SqlError(`column cannot have more than ${HNSW_MAX_DIM} dimensions for hnsw index`);
  if (hnswOption(i, 'ef_construction') < 2 * hnswOption(i, 'm')) throw new SqlError('ef_construction must be greater than or equal to 2 * m');
}

/** Pages of an HNSW index: a page of metadata, then per row its vector and its lists of neighbours. */
export function hnswPages(t: Table, i: Index): number {
  const dims = dimsOf(t.columns.find((c) => c.name === i.columns[0])!.type) ?? 0;
  const each = 4 * dims + 8 + 76 + hnswOption(i, 'm') * 2 * 6 + 24;
  return 1 + Math.ceil(t.rows.length / Math.max(1, Math.floor(8152 / each)));
}

/** Bytes a vector takes in its row; past 2 kB the row keeps only a pointer (TOAST). */
export const vectorBytes = (dims: number) => (4 * dims + 8 > 2000 ? 18 : 4 * dims + 8);

export function checkEfSearch(v: string): void {
  if (!/^-?\d+$/.test(v)) throw new SqlError(`invalid value for parameter "${EF_SEARCH}": "${v}"`);
  if (Number(v) < 1 || Number(v) > 1000) throw new SqlError(`${v} is outside the valid range for parameter "${EF_SEARCH}" (1 .. 1000)`);
}

/** The rows an HNSW index returns for a query vector: the ef_search nearest, nearest first. */
export function nearest(rows: Value[][], col: number, op: string, query: Value, ef: number): Value[][] {
  const d = VECTOR_OPS[op];
  return rows
    .filter((r) => r[col] !== null)
    .map((r) => ({ r, d: d(r[col], query) }))
    .filter((x) => !Number.isNaN(x.d))
    .sort((a, b) => a.d - b.d)
    .slice(0, ef)
    .map((x) => x.r);
}
