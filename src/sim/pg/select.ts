/** SELECT: the FROM list with joins and aliases, WHERE, GROUP BY / HAVING, DISTINCT, ORDER BY, LIMIT / OFFSET. */
import type { Result, Session } from './engine';
import { compare, condHasAggregate, evalExpr, exprScale, exprType, hasAggregate, isAggregate, Row, ScopeCol, test } from './expr';
import { Expr, FromItem, OutItem, SelectStmt, SqlError } from './sql';
import type { Column, Table, Value } from './types';

/** A relation a query can read: a table, or a system view built on the fly. */
export interface Relation {
  name: string;
  columns: Column[];
  rows: Value[][];
  table?: Table;
}

/** System views and catalogs by name (pg_stat_activity, pg_locks, pg_indexes, ...), added by other modules. */
export const systemRelations: Record<string, (s: Session) => { columns: [string, string][]; rows: Value[][] }> = {};

export function relation(s: Session, name: string, item?: FromItem): Relation {
  if (item?.args) {
    const [a, b, step = 1] = item.args.map((e) => Number(evalExpr(s, e)));
    if (!step) throw new SqlError('step size cannot equal zero');
    const rows: Value[][] = [];
    for (let v = a; step > 0 ? v <= b : v >= b; v += step) {
      rows.push([v]);
      if (rows.length > 200_000) throw new SqlError('opsipelago: generate_series is limited to 200000 rows in the simulator');
    }
    return { name, columns: [{ name: item.column!, type: 'integer', notNull: false, primaryKey: false }], rows };
  }
  const t = s.db.tables[name];
  if (t) {
    if (!(s.role.superuser || t.owner === s.role.name || [s.role.name, 'PUBLIC'].some((r) => t.grants[r]?.includes('SELECT')))) throw new SqlError(`permission denied for table ${t.name}`);
    return { name, columns: t.columns, rows: t.rows, table: t };
  }
  const sys = systemRelations[name.replace(/^pg_catalog\./, '')];
  if (sys) {
    const v = sys(s);
    return { name, columns: v.columns.map(([n, type]) => ({ name: n, type, notNull: false, primaryKey: false })), rows: v.rows };
  }
  throw new SqlError(`relation "${name}" does not exist`);
}

/** Rows of the FROM list joined (nested loops; outer joins pad with NULLs). Exported for EXPLAIN ANALYZE. */
export function fromRows(s: Session, from: FromItem[], onRead?: (item: FromItem, rel: Relation) => void): { scope: ScopeCol[]; rows: Value[][] } {
  if (!from.length) return { scope: [], rows: [[]] };
  let scope: ScopeCol[] = [];
  let rows: Value[][] = [[]];
  const seen = new Set<string>();
  for (const item of from) {
    const rel = relation(s, item.table, item);
    onRead?.(item, rel);
    const name = item.alias ?? item.table;
    if (seen.has(name)) throw new SqlError(`table name "${name}" specified more than once`);
    seen.add(name);
    const right: ScopeCol[] = rel.columns.map((col) => ({ rel: name, table: item.table, col }));
    const joined = [...scope, ...right];
    const out: Value[][] = [];
    const empty = right.map(() => null as Value);
    const matchedRight = new Set<number>();
    for (const l of rows) {
      let any = false;
      rel.rows.forEach((r, ri) => {
        const vals = [...l, ...r];
        if (item.on && !test(s, item.on, { scope: joined, vals })) return;
        any = true;
        matchedRight.add(ri);
        out.push(vals);
      });
      if (!any && (item.join === 'left' || item.join === 'full')) out.push([...l, ...empty]);
    }
    if (item.join === 'right' || item.join === 'full') {
      const leftEmpty = scope.map(() => null as Value);
      rel.rows.forEach((r, ri) => {
        if (!matchedRight.has(ri)) out.push([...leftEmpty, ...r]);
      });
    }
    scope = joined;
    rows = out;
  }
  return { scope, rows };
}

function exprName(e: Expr): string {
  switch (e.k) {
    case 'col':
      return e.name;
    case 'fn':
      return e.name;
    case 'cast':
      return e.a.k === 'lit' ? (/^interval/.test(e.type) ? 'interval' : e.type.replace(/\(.*$/, '')) : exprName(e.a);
    case 'case':
      return 'case';
    default:
      return '?column?';
  }
}

const sameExpr = (a: Expr, b: Expr) => JSON.stringify(a) === JSON.stringify(b);

/** Columns referenced outside aggregates (they must be grouped). */
function bareColumns(e: Expr | undefined, out: Extract<Expr, { k: 'col' }>[] = []): Extract<Expr, { k: 'col' }>[] {
  if (!e) return out;
  if (e.k === 'col') out.push(e);
  else if (e.k === 'fn' && !isAggregate(e)) e.args.forEach((a) => bareColumns(a, out));
  else if (e.k === 'bin') {
    bareColumns(e.a, out);
    bareColumns(e.b, out);
  } else if (e.k === 'neg' || e.k === 'cast') bareColumns(e.a, out);
  else if (e.k === 'case') {
    e.whens.forEach(([, x]) => bareColumns(x, out));
    bareColumns(e.else, out);
  }
  return out;
}

/** `RETURNING`: the output columns over the rows a write changed. */
export function returning(s: Session, t: Table, rows: Value[][], items: OutItem[]): Partial<Result> {
  const scope = t.columns.map((col) => ({ rel: t.name, table: t.name, col }));
  const out = items.flatMap((it) => (it.expr.k === 'star' ? scope.map((c) => ({ expr: { k: 'col', name: c.col.name } as Expr, alias: undefined })) : [it]));
  const types = out.map((it) => exprType(it.expr, scope));
  return {
    columns: out.map((it) => it.alias ?? exprName(it.expr)),
    rows: rows.map((vals) => out.map((it) => evalExpr(s, it.expr, { scope, vals }))),
    numeric: types.map((x) => x === 'int' || x === 'numeric' || x === 'double'),
    scale: out.map((it, i) => (types[i] === 'numeric' ? exprScale(it.expr, scope) : undefined)),
    types,
  };
}

/** The planner's word on a query an approximate index answers: the only rows it finds (set by plan.ts). */
export const indexRows: { of?: (s: Session, st: SelectStmt) => Value[][] | null } = {};

export function select(s: Session, st: SelectStmt): Result {
  const found = indexRows.of?.(s, st);
  const from = fromRows(s, st.from);
  const scope = from.scope, raw = found ?? from.rows;
  if (st.where && condHasAggregate(st.where)) throw new SqlError('aggregate functions are not allowed in WHERE');
  let rows: Row[] = raw.map((vals) => ({ scope, vals }));
  if (st.where) rows = rows.filter((r) => test(s, st.where!, r));

  // Expand * and t.*
  const items = st.items.flatMap((it) => {
    if (it.expr.k !== 'star') return [it];
    const table = it.expr.table;
    if (!st.from.length) throw new SqlError('SELECT * with no tables specified is not valid');
    if (table && !scope.some((c) => c.rel === table)) throw new SqlError(`missing FROM-clause entry for table "${table}"`);
    return scope.filter((c) => !table || c.rel === table).map((c) => ({ expr: { k: 'col', name: c.col.name, table: c.rel } as Expr, alias: c.col.name as string | undefined }));
  });
  const columns = items.map((it) => it.alias ?? exprName(it.expr));
  // GROUP BY may name an output column or its position.
  const groupBy = st.groupBy.map((g) => {
    if (g.k === 'lit' && typeof g.v === 'number') {
      const it = items[g.v - 1];
      if (!it) throw new SqlError(`GROUP BY position ${g.v} is not in select list`);
      return it.expr;
    }
    if (g.k === 'col' && !g.table && !scope.some((c) => c.col.name === g.name)) {
      const i = columns.indexOf(g.name);
      if (i >= 0) return items[i].expr;
    }
    return g;
  });
  const grouped = groupBy.length > 0 || items.some((it) => hasAggregate(it.expr)) || !!st.having;

  let outRows: Row[];
  if (grouped) {
    // Every column outside an aggregate must be grouped (or be the grouped expression itself).
    for (const it of [...items.map((i) => i.expr), ...st.order.map((o) => o.expr)]) {
      if (groupBy.some((g) => sameExpr(g, it))) continue;
      for (const c of bareColumns(it)) {
        if (groupBy.some((g) => g.k === 'col' && g.name === c.name && (!c.table || !g.table || g.table === c.table))) continue;
        if (it.k === 'col' && st.order.some((o) => o.expr === it) && columns.includes(c.name)) continue;
        const sc = scope.find((x) => x.col.name === c.name && (!c.table || x.rel === c.table));
        throw new SqlError(`column "${sc?.rel ?? c.table ?? ''}.${c.name}" must appear in the GROUP BY clause or be used in an aggregate function`);
      }
    }
    const groups = new Map<string, Row[]>();
    for (const r of rows) {
      const key = JSON.stringify(groupBy.map((g) => evalExpr(s, g, r)));
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(r);
    }
    if (!groupBy.length && !groups.size) groups.set('[]', []);
    outRows = [...groups.values()].map((g) => ({ scope, vals: g[0]?.vals ?? scope.map(() => null), group: g }));
    if (st.having) outRows = outRows.filter((r) => test(s, st.having!, r));
  } else outRows = rows;

  // ORDER BY: an output column name or position, or an expression.
  const orderExpr = (e: Expr): ((r: Row, out: Value[]) => Value) => {
    if (e.k === 'lit' && typeof e.v === 'number') {
      const i = e.v - 1;
      if (!items[i]) throw new SqlError(`ORDER BY position ${e.v} is not in select list`);
      return (_r, out) => out[i];
    }
    if (e.k === 'col' && !e.table) {
      const i = columns.indexOf(e.name);
      if (i >= 0) return (_r, out) => out[i];
    }
    return (r) => evalExpr(s, e, r);
  };
  let result = outRows.map((r) => ({ r, out: items.map((it) => evalExpr(s, it.expr, r)) }));
  if (st.distinct) result = result.filter((x, i) => result.findIndex((y) => JSON.stringify(y.out) === JSON.stringify(x.out)) === i);
  const keys = st.order.map((o) => ({ f: orderExpr(o.expr), desc: o.desc }));
  const decorated = result.map((x) => ({ ...x, k: keys.map((k) => k.f(x.r, x.out)) }));
  decorated.sort((a, b) => {
    for (const [i, k] of keys.entries()) {
      const va = a.k[i], vb = b.k[i];
      // NULLs sort last ascending, first descending, as in PostgreSQL.
      const d = va === null && vb === null ? 0 : va === null ? 1 : vb === null ? -1 : compare(va, vb);
      if (d) return k.desc ? -d : d;
    }
    return 0;
  });
  let out = decorated.map((x) => x.out);
  if (st.offset) out = out.slice(st.offset);
  if (st.limit !== undefined) out = out.slice(0, st.limit);
  const numeric = items.map((it, i) => {
    const t = exprType(it.expr, scope);
    if (t === 'int' || t === 'numeric' || t === 'double') return true;
    if (t === 'unknown') return out.length > 0 && typeof out[0][i] === 'number';
    return false;
  });
  const scale = items.map((it) => (exprType(it.expr, scope) === 'numeric' ? exprScale(it.expr, scope) : undefined));
  return { columns, rows: out, numeric, scale, types: items.map((it) => exprType(it.expr, scope)), tag: `SELECT ${out.length}` };
}
