/**
 * The planner behind EXPLAIN [ANALYZE]: PostgreSQL's cost model (seq_page_cost 1, random_page_cost 4,
 * cpu_tuple_cost 0.01, cpu_index_tuple_cost 0.005, cpu_operator_cost 0.0025) over the table's real pages and
 * rows. Scans: Seq Scan, Index Scan, Bitmap Heap Scan + Bitmap Index Scan, the cheapest wins; joins: Hash Join
 * or Nested Loop with an inner Index Scan; then Aggregate / HashAggregate, Sort and Limit. Row estimates are
 * the true counts (statistics that are always fresh), so EXPLAIN ANALYZE's estimates and actuals agree.
 * An ORDER BY on a vector distance may use pgvector's HNSW index, which returns hnsw.ef_search rows at most.
 * Index Only Scans, Merge Joins, parallel plans and JIT are not simulated.
 */
import { execute, showSetting, type Result, type Session } from './engine';
import { compare, condHasAggregate, evalExpr, hasAggregate, resolve, Row, ScopeCol, test, typeOfColumn } from './expr';
import { indexRows, relation, Relation } from './select';
import { Cond, Expr, FromItem, SelectStmt, SqlError, Stmt } from './sql';
import type { Index, Table, Value } from './types';
import { dimsOf, EF_SEARCH, hnswOption, hnswPages, indexOperator, isVectorType, nearest, vectorBytes, VECTOR_OPS } from './vector';

const SEQ_PAGE = 1, RANDOM_PAGE = 4, CPU_TUPLE = 0.01, CPU_INDEX = 0.005, CPU_OP = 0.0025;
const DISABLE = 1e10;

interface Node {
  label: string;
  startup: number;
  total: number;
  rows: number;
  width: number;
  details: string[];
  children: Node[];
  /** EXPLAIN ANALYZE: rows per loop, loops, extra lines. */
  actual?: number;
  loops?: number;
  analyze?: string[];
}

// ---------------------------------------------------------------- relations

interface Rel {
  item: FromItem;
  name: string;
  rel: Relation;
  scope: ScopeCol[];
  pages: number;
  /** Width of a whole row (pages) and of the columns the query reads (EXPLAIN's width). */
  rowWidth: number;
  width: number;
  widths: number[];
}

function colWidth(type: string, vals: Value[]): number {
  const t = type.toLowerCase();
  if (isVectorType(t)) return vals.length || dimsOf(t) ? vectorBytes(dimsOf(t) ?? String(vals[0] ?? '').split(',').length) : 32;
  if (/^(smallint|smallserial)/.test(t)) return 2;
  if (/^(bigint|bigserial)/.test(t)) return 8;
  if (/^(int|integer|serial|oid)/.test(t)) return 4;
  if (/^bool/.test(t)) return 1;
  if (/^date$/.test(t)) return 4;
  if (/^(timestamp|interval)/.test(t)) return /^interval/.test(t) ? 16 : 8;
  if (/^(numeric|decimal)/.test(t)) return vals.length ? Math.max(5, Math.round(vals.reduce((a: number, v) => a + (v === null ? 0 : 2 * Math.ceil(String(v).replace(/[-.]/g, '').length / 4) + 3), 0) / vals.length)) : 32;
  if (/^(real|float4)/.test(t)) return 4;
  if (/^(double|float)/.test(t)) return 8;
  if (!vals.length) return 32;
  return Math.max(1, Math.round(vals.reduce((a: number, v) => a + (v === null ? 0 : String(v).length + 1), 0) / vals.length));
}

function makeRel(s: Session, item: FromItem): Rel {
  const rel = relation(s, item.table, item);
  if (!rel.table && !item.args) throw new SqlError(`opsipelago: EXPLAIN of a query on ${item.table} (a system view) not simulated`);
  const name = item.alias ?? item.table;
  const widths = rel.columns.map((c, i) => colWidth(c.type, rel.rows.slice(0, 500).map((r) => r[i])));
  const width = widths.reduce((a, b) => a + b, 0);
  const pages = rel.rows.length ? Math.ceil((rel.rows.length * (width + 28)) / 8136) : 0;
  return { item, name, rel, scope: rel.columns.map((col) => ({ rel: name, table: item.table, col })), pages, rowWidth: width, width, widths };
}

// ---------------------------------------------------------------- deparsing (EXPLAIN's text of conditions)

interface Ctx {
  scope: ScopeCol[];
  qualify: boolean;
}

function colOf(ctx: Ctx, e: Expr): ScopeCol | undefined {
  if (e.k !== 'col') return undefined;
  try {
    return ctx.scope[resolve(ctx.scope, e)];
  } catch {
    return undefined;
  }
}

const pgType = (t: string) => (/^(varchar|character varying)/.test(t) ? 'varchar' : /^(timestamptz|timestamp with time zone)/.test(t) ? 'timestamptz' : /^timestamp/.test(t) ? 'timestamp' : typeOfColumn(t));

function deparseExpr(ctx: Ctx, e: Expr, other?: Expr): string {
  switch (e.k) {
    case 'col': {
      const c = colOf(ctx, e);
      const name = ctx.qualify && c ? `${c.rel}.${e.name}` : e.name;
      if (c && pgType(c.col.type) === 'varchar' && other) return `(${name})::text`;
      return name;
    }
    case 'lit': {
      const c = other ? colOf(ctx, other) : undefined;
      const t = c ? pgType(c.col.type) : undefined;
      if (e.v === null) return 'NULL';
      if (typeof e.v === 'boolean') return e.v ? 'true' : 'false';
      if (typeof e.v === 'number') return e.num === 'numeric' || t === 'numeric' ? `'${e.v}'::numeric` : String(e.v);
      if (t === 'int') return String(Number(e.v));
      if (t === 'numeric') return `'${e.v}'::numeric`;
      if (t === 'timestamptz' || t === 'timestamp') return `'${e.v}'::timestamp${t === 'timestamptz' ? ' with time zone' : ' without time zone'}`;
      if (t === 'vector') return `'${e.v}'::vector`;
      if (t === 'bool') return ['t', 'true', 'yes', 'on', '1'].includes(String(e.v).toLowerCase()) ? 'true' : 'false';
      return `'${String(e.v).replace(/'/g, "''")}'::text`;
    }
    case 'fn':
      return e.star ? `${e.name}(*)` : `${e.name}(${e.distinct ? 'DISTINCT ' : ''}${e.args.map((a) => deparseExpr(ctx, a)).join(', ')})`;
    case 'bin':
      return `(${deparseExpr(ctx, e.a, e.b)} ${e.op} ${deparseExpr(ctx, e.b, e.a)})`;
    case 'neg':
      return `(- ${deparseExpr(ctx, e.a)})`;
    case 'cast':
      if (e.a.k === 'lit' && typeof e.a.v === 'string') return `'${e.a.v.replace(/'/g, "''")}'::${e.type}`;
      return `(${deparseExpr(ctx, e.a)})::${e.type}`;
    case 'cond':
      return deparse(ctx, e.c);
    case 'case':
      return `CASE ${e.whens.map(([c, x]) => `WHEN ${deparse(ctx, c)} THEN ${deparseExpr(ctx, x)}`).join(' ')}${e.else ? ` ELSE ${deparseExpr(ctx, e.else)}` : ''} END`;
    case 'star':
      return '*';
  }
}

const OPS: Record<string, string> = { like: '~~', ilike: '~~*' };

function deparse(ctx: Ctx, c: Cond): string {
  switch (c.k) {
    case 'cmp':
      return `(${deparseExpr(ctx, c.a, c.b)} ${OPS[c.op] ?? c.op} ${deparseExpr(ctx, c.b, c.a)})`;
    case 'and':
    case 'or': {
      const parts: string[] = [];
      const flat = (x: Cond): void => {
        if (x.k === c.k) {
          flat(x.a);
          flat(x.b);
        } else parts.push(deparse(ctx, x));
      };
      flat(c);
      return `(${parts.join(c.k === 'and' ? ' AND ' : ' OR ')})`;
    }
    case 'not':
      return `(NOT ${deparse(ctx, c.a)})`;
    case 'null':
      return `(${deparseExpr(ctx, c.a)} IS ${c.not ? 'NOT ' : ''}NULL)`;
    case 'between':
      return c.not ? `((${deparseExpr(ctx, c.a, c.lo)} < ${deparseExpr(ctx, c.lo, c.a)}) OR (${deparseExpr(ctx, c.a, c.hi)} > ${deparseExpr(ctx, c.hi, c.a)}))` : `((${deparseExpr(ctx, c.a, c.lo)} >= ${deparseExpr(ctx, c.lo, c.a)}) AND (${deparseExpr(ctx, c.a, c.hi)} <= ${deparseExpr(ctx, c.hi, c.a)}))`;
    case 'in': {
      const col = colOf(ctx, c.a);
      const t = col ? pgType(col.col.type) : 'text';
      const arr = t === 'int' ? 'integer' : t === 'numeric' ? 'numeric' : 'text';
      const vals = c.list.map((x) => (x.k === 'lit' ? String(x.v) : deparseExpr(ctx, x))).join(',');
      return `(${deparseExpr(ctx, c.a, c.list[0])} ${c.not ? '<>' : '='} ${c.not ? 'ALL' : 'ANY'} ('{${vals}}'::${arr}[]))`;
    }
    case 'expr':
      return deparseExpr(ctx, c.a);
  }
}

// ---------------------------------------------------------------- conditions

function conjuncts(c: Cond | undefined): Cond[] {
  if (!c) return [];
  return c.k === 'and' ? [...conjuncts(c.a), ...conjuncts(c.b)] : [c];
}
const andAll = (cs: Cond[]): Cond | undefined => (cs.length ? cs.reduce((a, b) => ({ k: 'and', a, b })) : undefined);

function exprCols(e: Expr | undefined, out: Extract<Expr, { k: 'col' }>[] = []): Extract<Expr, { k: 'col' }>[] {
  if (!e) return out;
  if (e.k === 'col') out.push(e);
  else if (e.k === 'fn') e.args.forEach((a) => exprCols(a, out));
  else if (e.k === 'bin') (exprCols(e.a, out), exprCols(e.b, out));
  else if (e.k === 'neg' || e.k === 'cast') exprCols(e.a, out);
  else if (e.k === 'cond') condCols(e.c, out);
  else if (e.k === 'case') (e.whens.forEach(([c, x]) => (condCols(c, out), exprCols(x, out))), exprCols(e.else, out));
  return out;
}
function condCols(c: Cond, out: Extract<Expr, { k: 'col' }>[] = []): Extract<Expr, { k: 'col' }>[] {
  if (c.k === 'cmp') (exprCols(c.a, out), exprCols(c.b, out));
  else if (c.k === 'and' || c.k === 'or') (condCols(c.a, out), condCols(c.b, out));
  else if (c.k === 'not') condCols(c.a, out);
  else if (c.k === 'null' || c.k === 'expr') exprCols(c.a, out);
  else if (c.k === 'in') (exprCols(c.a, out), c.list.forEach((x) => exprCols(x, out)));
  else if (c.k === 'between') (exprCols(c.a, out), exprCols(c.lo, out), exprCols(c.hi, out));
  return out;
}
/** The relations a condition reads (column resolution errors surface here, as PostgreSQL's would). */
function relsOf(scope: ScopeCol[], c: Cond): Set<string> {
  return new Set(condCols(c).map((x) => scope[resolve(scope, x)].rel));
}
const opCount = (c: Cond): number => (c.k === 'and' || c.k === 'or' ? opCount(c.a) + opCount(c.b) : c.k === 'not' ? opCount(c.a) : c.k === 'in' ? c.list.length : c.k === 'between' ? 2 : 1);

// ---------------------------------------------------------------- scans

interface Path {
  node: Node;
  rows: Value[][];
}

function indexesOf(t: Table | undefined): Index[] {
  if (!t) return [];
  const pk = t.columns.filter((c) => c.primaryKey).map((c) => c.name);
  return [...(pk.length ? [{ name: `${t.name}_pkey`, columns: pk, unique: true, valid: true }] : []), ...(t.indexes ?? []).filter((i) => i.valid && !i.method)];
}

const isConst = (e: Expr) => !exprCols(e).length && !hasAggregate(e);

/** A condition an index on `col` can answer: col op constant, col IN (...), col BETWEEN. */
function indexable(c: Cond, col: string, r: Rel): boolean {
  const isCol = (e: Expr) => e.k === 'col' && e.name === col && (!e.table || e.table === r.name);
  if (c.k === 'cmp' && ['=', '<', '>', '<=', '>='].includes(c.op)) return (isCol(c.a) && isConst(c.b)) || (isCol(c.b) && isConst(c.a));
  if (c.k === 'in' && !c.not) return isCol(c.a) && c.list.every(isConst);
  if (c.k === 'between' && !c.not) return isCol(c.a) && isConst(c.lo) && isConst(c.hi);
  return false;
}

function btreeStartup(n: number): number {
  const height = n <= 400 ? 0 : n <= 120_000 ? 1 : 2;
  return Math.ceil(Math.log2(Math.max(2, n))) * CPU_OP + (height + 1) * 50 * CPU_OP;
}

/** Physical order follows the column (an id filled in sequence): heap pages are read in order. */
function correlated(r: Rel, col: number): boolean {
  const vals = r.rel.rows.map((x) => x[col]);
  for (let i = 1; i < vals.length; i++) if (vals[i] !== null && vals[i - 1] !== null && compare(vals[i], vals[i - 1]) < 0) return false;
  return true;
}

function setting(s: Session, name: string): boolean {
  return showSetting(s, name) !== 'off';
}

function scanPath(s: Session, r: Rel, quals: Cond[], ctx: Ctx): Path {
  const all = andAll(quals);
  const N = r.rel.rows.length;
  const rowsOf = (cs: Cond[]) => {
    const c = andAll(cs);
    return c ? r.rel.rows.filter((vals) => test(s, c, { scope: r.scope, vals })) : r.rel.rows;
  };
  const out = rowsOf(quals);
  const est = Math.max(1, out.length);
  const label = (what: string) => `${what} on ${r.item.table}${r.item.alias && r.item.alias !== r.item.table ? ` ${r.item.alias}` : ''}`;
  const filterLines = (cs: Cond[]) => (cs.length ? [`Filter: ${deparse(ctx, andAll(cs)!)}`] : []);
  const removed = (n: number, why = 'Filter') => (n > 0 ? [`Rows Removed by ${why}: ${n}`] : []);
  if (r.item.args) {
    const total = N * CPU_OP * 4 + N * CPU_TUPLE + (all ? N * CPU_OP * opCount(all) : 0);
    return { rows: out, node: { label: `Function Scan on generate_series${r.item.alias ? ` ${r.item.alias}` : ''}`, startup: 0, total, rows: est, width: 4, details: filterLines(quals), children: [], actual: out.length, analyze: removed(N - out.length) } };
  }
  const seqTotal = r.pages * SEQ_PAGE + N * CPU_TUPLE + (all ? N * CPU_OP * opCount(all) : 0) + (setting(s, 'enable_seqscan') ? 0 : DISABLE);
  let best: Path = { rows: out, node: { label: label('Seq Scan'), startup: setting(s, 'enable_seqscan') ? 0 : DISABLE, total: seqTotal, rows: est, width: r.width, details: filterLines(quals), children: [], actual: out.length, analyze: removed(N - out.length) } };
  for (const ix of indexesOf(r.rel.table)) {
    const lead = ix.columns[0];
    const icond = quals.filter((q) => ix.columns.some((c, i) => indexable(q, c, r) && (i === 0 || quals.some((p) => indexable(p, lead, r)))));
    if (!icond.some((q) => indexable(q, lead, r))) continue;
    const rest = quals.filter((q) => !icond.includes(q));
    const fetched = rowsOf(icond);
    const F = Math.max(1, fetched.length);
    const idxPages = Math.max(1, Math.ceil((F * (ix.columns.length * 8 + 16)) / 8192));
    const indexCost = idxPages * RANDOM_PAGE + F * (CPU_INDEX + CPU_OP * opCount(andAll(icond)!));
    const restOps = rest.length ? opCount(andAll(rest)!) : 0;
    const startup = btreeStartup(N);
    const colIdx = r.rel.columns.findIndex((c) => c.name === lead);
    const heapPages = Math.min(r.pages, correlated(r, colIdx) ? Math.max(1, Math.ceil((F / Math.max(1, N)) * r.pages)) : F);
    const corr = correlated(r, colIdx);
    const heapCost = corr ? RANDOM_PAGE + (heapPages - 1) * SEQ_PAGE : heapPages * RANDOM_PAGE;
    const icText = `Index Cond: ${deparse(ctx, andAll(icond)!)}`;
    const idxTotal = startup + indexCost + heapCost + F * (CPU_TUPLE + CPU_OP * restOps) + (setting(s, 'enable_indexscan') ? 0 : DISABLE);
    if (idxTotal < best.node.total) {
      best = { rows: out, node: { label: label(`Index Scan using ${ix.name}`), startup, total: idxTotal, rows: est, width: r.width, details: [icText, ...filterLines(rest)], children: [], actual: out.length, analyze: removed(fetched.length - out.length) } };
    }
    // Bitmap: index first (all matches), then the heap pages in physical order.
    const pagesFetched = Math.min(r.pages, Math.max(1, Math.round(r.pages * (1 - Math.exp(-F / Math.max(1, r.pages))))));
    const perPage = pagesFetched <= 1 ? RANDOM_PAGE : RANDOM_PAGE - (RANDOM_PAGE - SEQ_PAGE) * Math.sqrt(pagesFetched / Math.max(1, r.pages));
    const bmIndex = startup + indexCost;
    const bmTotal = bmIndex + pagesFetched * perPage + F * (CPU_TUPLE + CPU_OP * (opCount(andAll(icond)!) + restOps)) + (setting(s, 'enable_bitmapscan') ? 0 : DISABLE);
    if (bmTotal < best.node.total) {
      const recheck = `Recheck Cond: ${deparse(ctx, andAll(icond)!)}`;
      best = {
        rows: out,
        node: {
          label: label('Bitmap Heap Scan'),
          startup: bmIndex,
          total: bmTotal,
          rows: est,
          width: r.width,
          details: [recheck, ...filterLines(rest)],
          children: [{ label: `Bitmap Index Scan on ${ix.name}`, startup: 0, total: bmIndex, rows: F, width: 0, details: [icText], children: [], actual: fetched.length }],
          actual: out.length,
          analyze: [...removed(fetched.length - out.length), `Heap Blocks: exact=${pagesFetched}`],
        },
      };
    }
  }
  return best;
}

// ---------------------------------------------------------------- joins

/** Columns the query reads from each relation: a scan's output width counts only those. */
function projectWidths(st: SelectStmt, rels: Rel[], scope: ScopeCol[], fixed?: number): void {
  if (fixed !== undefined) {
    rels.forEach((r) => (r.width = fixed));
    return;
  }
  const all = new Set<string>();
  const used = new Set<string>();
  for (const it of st.items) {
    if (it.expr.k === 'star') (it.expr.table ? [it.expr.table] : rels.map((r) => r.name)).forEach((n) => all.add(n));
  }
  const cols = [...st.items.flatMap((it) => (it.expr.k === 'star' ? [] : exprCols(it.expr))), ...(st.where ? condCols(st.where) : []), ...st.groupBy.flatMap((g) => exprCols(g)), ...(st.having ? condCols(st.having) : []), ...st.order.flatMap((o) => exprCols(o.expr)), ...rels.flatMap((r) => (r.item.on ? condCols(r.item.on) : []))];
  for (const c of cols) {
    try {
      const sc = scope[resolve(scope, c)];
      used.add(`${sc.rel}.${sc.col.name}`);
    } catch {
      // An output alias (ORDER BY total): not a column.
    }
  }
  for (const r of rels) {
    if (all.has(r.name)) continue;
    r.width = r.rel.columns.reduce((a, c, i) => a + (used.has(`${r.name}.${c.name}`) ? r.widths[i] : 0), 0);
  }
}

function joinPaths(s: Session, st: SelectStmt, fixedWidth?: number): { path: Path; scope: ScopeCol[]; post: Cond[] } {
  const rels = st.from.map((f) => makeRel(s, f));
  const scope = rels.flatMap((r) => r.scope);
  projectWidths(st, rels, scope, fixedWidth);
  const ctx: Ctx = { scope, qualify: rels.length > 1 };
  const where = conjuncts(st.where);
  // A relation on the nullable side of an outer join keeps its WHERE conditions above the join.
  const nullable = new Set<string>();
  rels.forEach((r, i) => {
    if (r.item.join === 'left' || r.item.join === 'full') nullable.add(r.name);
    if (r.item.join === 'right' || r.item.join === 'full') rels.slice(0, i).forEach((x) => nullable.add(x.name));
  });
  const pushed = new Map<string, Cond[]>(rels.map((r) => [r.name, []]));
  const later: Cond[] = [];
  for (const q of where) {
    const used = relsOf(scope, q);
    if (used.size === 1 && !nullable.has([...used][0])) pushed.get([...used][0])!.push(q);
    else if (used.size === 0) pushed.get(rels[0].name)!.push(q);
    else later.push(q);
  }
  for (const r of rels) {
    if (r.item.join !== 'inner' || !r.item.on) continue;
    const keep: Cond[] = [];
    for (const q of conjuncts(r.item.on)) {
      const used = relsOf(scope, q);
      if (used.size === 1 && used.has(r.name)) pushed.get(r.name)!.push(q);
      else keep.push(q);
    }
    r.item = { ...r.item, on: andAll(keep) };
  }
  const scopeOf = (rs: Rel[]) => rs.flatMap((r) => r.scope);
  let left = scanPath(s, rels[0], pushed.get(rels[0].name)!, ctx);
  let leftScope = rels[0].scope;
  for (let i = 1; i < rels.length; i++) {
    const r = rels[i];
    const right = scanPath(s, r, pushed.get(r.name)!, ctx);
    const joinScope = [...leftScope, ...r.scope];
    const on = conjuncts(r.item.on);
    const avail = new Set(rels.slice(0, i + 1).map((x) => x.name));
    const here = later.filter((q) => [...relsOf(scope, q)].every((n) => avail.has(n)) && rels.slice(i + 1).every((x) => !nullable.has(x.name) || true));
    // WHERE conditions over these relations apply once all of them are joined.
    const post = here.filter((q) => !rels.slice(i + 1).some((x) => relsOf(scope, q).has(x.name)));
    later.splice(0, later.length, ...later.filter((q) => !post.includes(q)));
    // Equality between a left column and a right column: a hash key.
    const keys = on.filter((q) => q.k === 'cmp' && q.op === '=' && (() => {
      const a = relsOf(scope, { k: 'expr', a: q.a }), b = relsOf(scope, { k: 'expr', a: q.b });
      return (a.size === 1 && b.size === 1 && ((a.has(r.name) && !b.has(r.name)) || (b.has(r.name) && !a.has(r.name))));
    })());
    const other = on.filter((q) => !keys.includes(q));
    // Execute: nested loops over the scans' results, outer padding as in select.ts.
    const rows: Value[][] = [];
    const matched = new Set<number>();
    const onAll = andAll(on);
    const emptyR = r.scope.map(() => null as Value);
    for (const l of left.rows) {
      let any = false;
      right.rows.forEach((x, ri) => {
        const vals = [...l, ...x];
        if (onAll && !test(s, onAll, { scope: joinScope, vals })) return;
        any = true;
        matched.add(ri);
        rows.push(vals);
      });
      if (!any && (r.item.join === 'left' || r.item.join === 'full')) rows.push([...l, ...emptyR]);
    }
    if (r.item.join === 'right' || r.item.join === 'full') {
      const emptyL = leftScope.map(() => null as Value);
      right.rows.forEach((x, ri) => !matched.has(ri) && rows.push([...emptyL, ...x]));
    }
    const postC = andAll(post);
    const final = postC ? rows.filter((vals) => test(s, postC, { scope: joinScope, vals })) : rows;
    const est = Math.max(1, final.length);
    const width = left.node.width + right.node.width;
    const kind = r.item.join === 'left' ? ' Left' : r.item.join === 'right' ? ' Right' : r.item.join === 'full' ? ' Full' : '';
    const filterLines = [...(other.length ? [`Join Filter: ${deparse(ctx, andAll(other)!)}`] : []), ...(postC ? [`Filter: ${deparse(ctx, postC)}`] : [])];
    const removed = postC && rows.length - final.length > 0 ? [`Rows Removed by Filter: ${rows.length - final.length}`] : [];
    let node: Node;
    if (keys.length) {
      // Hash the smaller side of an inner join.
      let outer = left, inner = right;
      if (!kind && left.node.rows < right.node.rows) [outer, inner] = [right, left];
      const hash: Node = { label: 'Hash', startup: inner.node.total, total: inner.node.total, rows: inner.node.rows, width: inner.node.width, details: [], children: [inner.node], actual: inner.rows.length, analyze: [`Buckets: 1024  Batches: 1  Memory Usage: ${Math.max(9, Math.ceil((inner.rows.length * (inner.node.width + 24)) / 1024))}kB`] };
      const startup = inner.node.total + inner.node.rows * CPU_OP * 3;
      const total = startup + outer.node.total + outer.node.rows * CPU_OP * 5 + est * CPU_TUPLE;
      node = { label: `Hash${kind} Join`, startup, total, rows: est, width, details: [`Hash Cond: ${deparse(ctx, andAll(keys)!)}`, ...filterLines], children: [outer.node, hash], actual: final.length, analyze: removed };
      // A Nested Loop with an index lookup on the inner side wins for a few outer rows.
      const nl = !kind || kind === ' Left' ? nestedIndex(s, r, keys, left, ctx, scope) : null;
      if (nl && nl.total + est * CPU_TUPLE < total) {
        node = { label: `Nested Loop${kind}`, startup: nl.startup, total: nl.total + est * CPU_TUPLE, rows: est, width, details: filterLines, children: [left.node, nl.node], actual: final.length, analyze: removed };
        if (other.length || postC) node.details = filterLines;
      }
    } else {
      const mat: Node = { label: 'Materialize', startup: 0, total: right.node.total + right.node.rows * CPU_OP * 2, rows: right.node.rows, width: right.node.width, details: [], children: [right.node], actual: right.rows.length, loops: Math.max(1, left.rows.length) };
      const total = left.node.total + mat.total + left.node.rows * right.node.rows * (CPU_OP * Math.max(1, other.length) + CPU_TUPLE);
      right.node.loops = 1;
      node = { label: `Nested Loop${kind}`, startup: 0, total, rows: est, width, details: filterLines, children: [left.node, mat], actual: final.length, analyze: removed };
    }
    left = { node, rows: final };
    leftScope = joinScope;
  }
  return { path: left, scope: scopeOf(rels), post: later };
}

/** The inner side of a Nested Loop: an Index Scan on the join key, once per outer row. */
function nestedIndex(s: Session, r: Rel, keys: Cond[], outer: Path, ctx: Ctx, scope: ScopeCol[]): { node: Node; startup: number; total: number } | null {
  const key = keys[0] as Extract<Cond, { k: 'cmp' }>;
  const [mine, theirs] = relsOf(scope, { k: 'expr', a: key.a }).has(r.name) ? [key.a, key.b] : [key.b, key.a];
  if (mine.k !== 'col') return null;
  const ix = indexesOf(r.rel.table).find((i) => i.columns[0] === mine.name);
  if (!ix) return null;
  const N = r.rel.rows.length;
  const loops = Math.max(1, outer.rows.length);
  const col = r.rel.columns.findIndex((c) => c.name === mine.name);
  const counts = new Map<string, number>();
  for (const row of r.rel.rows) counts.set(JSON.stringify(row[col]), (counts.get(JSON.stringify(row[col])) ?? 0) + 1);
  const perLoop = Math.max(1, Math.round(r.rel.rows.length / Math.max(1, counts.size)));
  const startup = btreeStartup(N);
  const each = startup + RANDOM_PAGE + perLoop * (CPU_INDEX + CPU_OP) + Math.min(perLoop, r.pages) * RANDOM_PAGE + perLoop * CPU_TUPLE;
  const actualPerLoop = Math.round(outer.rows.reduce((a: number, l) => a + (counts.get(JSON.stringify(evalExpr(s, theirs, { scope: ctx.scope.slice(0, l.length), vals: l }))) ?? 0), 0) / loops);
  const cond = `Index Cond: (${mine.name} = ${deparseExpr(ctx, theirs)})`;
  const node: Node = { label: `Index Scan using ${ix.name} on ${r.item.table}${r.item.alias ? ` ${r.item.alias}` : ''}`, startup, total: each, rows: perLoop, width: r.width, details: [cond], children: [], actual: actualPerLoop, loops };
  return { node, startup: outer.node.startup + startup, total: outer.node.total + loops * each };
}

// ---------------------------------------------------------------- nearest neighbours (pgvector)

/** What an ORDER BY item stands for: an output column's alias or position means that column's expression. */
function orderExpr(st: SelectStmt, e: Expr): Expr {
  if (e.k === 'lit' && typeof e.v === 'number') return st.items[e.v - 1]?.expr ?? e;
  return e.k === 'col' && !e.table ? (st.items.find((it) => it.alias === e.name)?.expr ?? e) : e;
}

/** A sort of `rows` rows, as the plan below adds it. */
const sortCost = (rows: number) => 2 * CPU_OP * rows * Math.log2(Math.max(2, rows));

/**
 * The path over an HNSW index for `ORDER BY column <=> constant [LIMIT k]`, when it is the cheapest: the index hands
 * over its ef_search nearest rows in order, and only then does WHERE throw some of them away.
 */
function hnswPath(s: Session, st: SelectStmt): { node: Node; found: Value[][] } | null {
  const item = st.from[0];
  const t = st.from.length === 1 && !item.args ? s.db.tables[item.table] : undefined;
  if (!t?.indexes?.some((i) => i.method) || st.order.length !== 1 || st.order[0].desc || st.distinct || st.groupBy.length || st.having || st.items.some((it) => hasAggregate(it.expr))) return null;
  const by = orderExpr(st, st.order[0].expr);
  if (by.k !== 'bin' || !(by.op in VECTOR_OPS)) return null;
  const [col, query] = by.a.k === 'col' ? [by.a, by.b] : [by.b, by.a];
  if (col.k !== 'col' || !isConst(query)) return null;
  const ix = t.indexes.find((i) => i.valid && indexOperator(i) === by.op && i.columns[0] === col.name);
  if (!ix) return null;
  const { path, scope } = joinPaths(s, st);
  const N = Math.max(1, t.rows.length);
  const m = hnswOption(ix, 'm');
  // hnswcostestimate(): the tuples it expects to visit, priced by PostgreSQL's generic index cost.
  const visited = Math.min(N, (Math.trunc(Math.trunc(Math.log(N)) / Math.log(m)) + 2) * m);
  const indexCost = Math.ceil((visited * hnswPages(t, ix)) / N) * RANDOM_PAGE + visited * (CPU_INDEX + CPU_OP) + (setting(s, 'enable_indexscan') ? 0 : DISABLE);
  const quals = conjuncts(st.where);
  const width = path.node.width;
  const pages = Math.max(1, Math.ceil((N * (t.columns.reduce((a, c, i) => a + colWidth(c.type, t.rows.slice(0, 500).map((r) => r[i])), 0) + 28)) / 8136));
  const total = indexCost + Math.min(pages, (2 * pages * N) / (2 * pages + N)) * RANDOM_PAGE + N * (CPU_TUPLE + CPU_OP * (quals.length ? opCount(andAll(quals)!) : 0));
  const est = Math.max(1, path.rows.length);
  const share = Math.min(1, ((st.limit ?? est) + (st.offset ?? 0)) / est);
  if (indexCost + (total - indexCost) * share >= path.node.total + sortCost(est)) return null;

  const found = nearest(t.rows, t.columns.findIndex((c) => c.name === col.name), by.op, evalExpr(s, query), Number(showSetting(s, EF_SEARCH)));
  const want = (st.limit ?? Infinity) + (st.offset ?? 0);
  let kept = 0, removed = 0;
  for (const vals of found) {
    if (kept >= want) break;
    if (!st.where || test(s, st.where, { scope, vals })) kept++;
    else removed++;
  }
  const ctx: Ctx = { scope, qualify: false };
  const order = `Order By: ${deparseExpr(ctx, { k: 'bin', op: by.op, a: col, b: query })}`;
  const label = `Index Scan using ${ix.name} on ${item.table}${item.alias && item.alias !== item.table ? ` ${item.alias}` : ''}`;
  return { found, node: { label, startup: indexCost, total, rows: est, width, details: [order, ...(quals.length ? [`Filter: ${deparse(ctx, andAll(quals)!)}`] : [])], children: [], actual: kept, analyze: removed ? [`Rows Removed by Filter: ${removed}`] : [] } };
}

indexRows.of = (s, st) => {
  if (!st.order.length || !st.from.length) return null;
  try {
    return hnswPath(s, st)?.found ?? null;
  } catch (e) {
    // The query itself reports what is wrong with it.
    if (e instanceof SqlError) return null;
    throw e;
  }
};

// ---------------------------------------------------------------- the select plan

function selectPlan(s: Session, st: SelectStmt, fixedWidth?: number): Node {
  if (!st.from.length) {
    return { label: 'Result', startup: 0, total: 0.01, rows: 1, width: 4 * Math.max(1, st.items.length), details: [], children: [], actual: 1 };
  }
  const { path, scope, post } = joinPaths(s, st, fixedWidth);
  const byDistance = hnswPath(s, st);
  let node = byDistance?.node ?? path.node;
  let rows = path.rows;
  const ctx: Ctx = { scope, qualify: st.from.length > 1 };
  if (post.length) {
    const c = andAll(post)!;
    rows = rows.filter((vals) => test(s, c, { scope, vals }));
  }
  const itemWidth = (e: Expr): number => {
    if (e.k === 'col') {
      try {
        const i = resolve(scope, e);
        return colWidth(scope[i].col.type, []) === 32 ? 32 : colWidth(scope[i].col.type, path.rows.slice(0, 500).map((r) => r[i]));
      } catch {
        return 8;
      }
    }
    return e.k === 'fn' && ['count', 'sum', 'avg'].includes(e.name) ? (e.name === 'avg' ? 32 : 8) : 8;
  };
  const width = st.items.reduce((a, it) => a + (it.expr.k === 'star' ? path.node.width : itemWidth(it.expr)), 0);
  const grouped = st.groupBy.length > 0 || st.items.some((it) => hasAggregate(it.expr)) || !!st.having;
  const N = Math.max(1, rows.length);
  if (grouped) {
    const keys = st.groupBy;
    const groups = new Map<string, Value[][]>();
    for (const vals of rows) {
      const k = JSON.stringify(keys.map((g) => (g.k === 'lit' ? g.v : evalExpr(s, g, { scope, vals }))));
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k)!.push(vals);
    }
    let out = [...groups.values()];
    const aggs = st.items.filter((it) => hasAggregate(it.expr)).length || 1;
    if (st.having) out = out.filter((g) => test(s, st.having!, { scope, vals: g[0], group: g.map((vals) => ({ scope, vals })) } as Row));
    const details = [...(keys.length ? [`Group Key: ${keys.map((k) => (k.k === 'lit' ? deparseExpr(ctx, st.items[Number(k.v) - 1].expr) : deparseExpr(ctx, k))).join(', ')}`] : []), ...(st.having ? [`Filter: ${deparse(ctx, st.having)}`] : [])];
    const removed = st.having && groups.size - out.length > 0 ? [`Rows Removed by Filter: ${groups.size - out.length}`] : [];
    if (keys.length) {
      const cost = node.total + N * CPU_OP * (keys.length + aggs) + groups.size * CPU_TUPLE;
      node = { label: 'HashAggregate', startup: cost, total: cost + Math.max(1, out.length) * CPU_TUPLE, rows: Math.max(1, out.length), width, details, children: [node], actual: out.length, analyze: [`Batches: 1  Memory Usage: 24kB`, ...removed] };
    } else {
      const cost = node.total + N * CPU_OP * aggs;
      node = { label: 'Aggregate', startup: cost, total: cost + CPU_TUPLE, rows: 1, width, details, children: [node], actual: out.length };
    }
    rows = out.map((g) => g[0]);
  }
  if (st.order.length && !byDistance) {
    const n = Math.max(1, node.rows);
    const startup = node.total + sortCost(n);
    const key = st.order.map((o) => {
      const e = orderExpr(st, o.expr);
      const text = deparseExpr(ctx, e);
      // An expression is a sort key in brackets of its own.
      return `${e.k === 'bin' ? `(${text})` : text}${o.desc ? ' DESC' : ''}`;
    });
    const topN = st.limit !== undefined && st.limit + (st.offset ?? 0) < rows.length;
    node = { label: 'Sort', startup, total: startup + CPU_OP * n, rows: node.rows, width: node.width, details: [`Sort Key: ${key.join(', ')}`], children: [node], actual: rows.length, analyze: [`Sort Method: ${topN ? 'top-N heapsort' : 'quicksort'}  Memory: 25kB`] };
  }
  if (st.limit !== undefined || st.offset) {
    const want = Math.min(node.rows, (st.limit ?? node.rows) + (st.offset ?? 0));
    const frac = want / Math.max(1, node.rows);
    const shown = Math.max(0, Math.min((byDistance ? node.actual! : rows.length) - (st.offset ?? 0), st.limit ?? Infinity));
    node = { label: 'Limit', startup: node.startup, total: node.startup + (node.total - node.startup) * frac, rows: Math.max(1, Math.min(node.rows, st.limit ?? node.rows)), width: node.width, details: [], children: [node], actual: shown };
    // Below a Limit, the scan stops early: it returns only what was asked for.
    if (node.children[0].actual !== undefined && node.children[0].label !== 'Sort') node.children[0].actual = Math.min(node.children[0].actual, want);
  }
  return node;
}

/** Count the scans a SELECT makes (pg_stat_user_tables / pg_stat_user_indexes). */
export function countScans(s: Session, st: SelectStmt): void {
  if (!st.from.some((f) => s.db.tables[f.table]) || st.from.some((f) => !s.db.tables[f.table] && !f.args)) return;
  try {
    const plan = selectPlan(s, st);
    const visit = (n: Node) => {
      const m = /^(?:Index Scan using|Bitmap Index Scan on) (\S+)/.exec(n.label);
      const seq = /^Seq Scan on (\S+)/.exec(n.label);
      if (m) {
        for (const t of Object.values(s.db.tables)) {
          const ix = t.indexes?.find((i) => i.name === m[1]);
          if (ix) ix.scans = (ix.scans ?? 0) + (n.loops ?? 1);
        }
      } else if (seq && s.db.tables[seq[1]]) s.db.tables[seq[1]].seqScans = (s.db.tables[seq[1]].seqScans ?? 0) + 1;
      n.children.forEach(visit);
    };
    visit(plan);
  } catch {
    // The statement itself reports its errors.
  }
}

// ---------------------------------------------------------------- output

const f2 = (n: number) => (n >= DISABLE ? n.toFixed(2) : (Math.round(n * 100) / 100).toFixed(2));

function lines(n: Node, analyze: boolean, costs: boolean, level = 0, out: string[] = []): string[] {
  const head = level === 0 ? '' : ' '.repeat(6 * level - 4) + '->  ';
  const detail = ' '.repeat(level === 0 ? 2 : 6 * level + 2);
  const cost = costs ? `  (cost=${f2(n.startup)}..${f2(n.total)} rows=${Math.round(n.rows)} width=${n.width})` : '';
  let act = '';
  if (analyze) {
    const a = (x: number) => (Math.min(x, 1e6) * 0.004 + 0.002).toFixed(3);
    act = n.actual === undefined ? ' (never executed)' : ` (actual time=${a(n.startup)}..${a(Math.max(n.startup, n.total))} rows=${n.actual} loops=${n.loops ?? 1})`;
    if (!costs) act = act.trimStart() ? ` ${act.trim()}` : act;
  }
  out.push(`${head}${n.label}${cost}${act}`);
  for (const d of n.details) out.push(detail + d);
  if (analyze) for (const d of n.analyze ?? []) out.push(detail + d);
  for (const c of n.children) lines(c, analyze, costs, level + 1, out);
  return out;
}

export function explain(s: Session, st: Extract<Stmt, { kind: 'explain' }>): Result {
  const inner = st.stmt;
  let root: Node;
  if (inner.kind === 'select') {
    if (condHasAggregate(inner.where)) throw new SqlError('aggregate functions are not allowed in WHERE');
    root = selectPlan(s, inner);
  } else if (inner.kind === 'update' || inner.kind === 'delete') {
    const scan = selectPlan(s, { kind: 'select', items: [{ expr: { k: 'star' } }], from: [{ table: inner.table }], where: inner.where, groupBy: [], order: [] }, inner.kind === 'delete' ? 6 : 6 + inner.sets.length * 4);
    root = { label: `${inner.kind === 'update' ? 'Update' : 'Delete'} on ${inner.table}`, startup: scan.startup, total: scan.total, rows: 0, width: 0, details: [], children: [scan], actual: 0 };
  } else if (inner.kind === 'insert' && !inner.select) {
    if (!s.db.tables[inner.table]) throw new SqlError(`relation "${inner.table}" does not exist`);
    const n = inner.rows.length;
    const child: Node = n === 1 ? { label: 'Result', startup: 0, total: 0.01, rows: 1, width: 4 * inner.rows[0].length, details: [], children: [], actual: 1 } : { label: `Values Scan on "*VALUES*"`, startup: 0, total: n * 0.0125, rows: n, width: 4 * inner.rows[0].length, details: [], children: [], actual: n };
    root = { label: `Insert on ${inner.table}`, startup: 0, total: child.total, rows: 0, width: 0, details: [], children: [child], actual: 0 };
  } else throw new SqlError(`opsipelago: EXPLAIN of ${inner.kind.toUpperCase()} not simulated (SELECT, INSERT, UPDATE and DELETE are)`);
  if (st.analyze) {
    // EXPLAIN ANALYZE runs the statement: a DELETE deletes.
    if (inner.kind !== 'select') execute(s, inner);
  }
  const out = lines(root, st.analyze, st.costs);
  if (st.analyze) {
    out.push(`Planning Time: 0.061 ms`, `Execution Time: ${(Math.min(root.total, 1e6) * 0.004 + 0.02).toFixed(3)} ms`);
  }
  return { columns: ['QUERY PLAN'], rows: out.map((l) => [l]), numeric: [false], tag: 'EXPLAIN' };
}
