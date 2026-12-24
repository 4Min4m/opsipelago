/** psql's output formats: aligned tables with titles and footers, -t (tuples only), -A (unaligned). */
import type { Value } from './types';

export interface Grid {
  title?: string;
  columns: string[];
  rows: Value[][];
  numeric?: boolean[];
  /** Decimal places per column (numeric(p,s)). */
  scale?: (number | undefined)[];
  footer?: boolean;
}

export interface FormatOpts {
  tuplesOnly?: boolean;
  expanded?: boolean;
  unaligned?: boolean;
  sep?: string;
}

export function cell(v: Value, scale?: number): string {
  if (v === null) return '';
  if (v === true) return 't';
  if (v === false) return 'f';
  if (typeof v === 'number' && scale !== undefined) return v.toFixed(scale);
  return String(v);
}

export function render(g: Grid, o: FormatOpts = {}): string {
  const text = g.rows.map((r) => r.map((v, i) => cell(v, g.scale?.[i])));
  if (o.expanded && !o.unaligned) return expanded(g, text, o);
  if (o.unaligned) {
    const sep = o.sep ?? '|';
    const lines = [...(o.tuplesOnly ? [] : [g.columns.join(sep)]), ...text.map((r) => r.join(sep))];
    if (!o.tuplesOnly && g.footer !== false) lines.push(`(${g.rows.length} row${g.rows.length === 1 ? '' : 's'})`);
    return lines.map((l) => l + '\n').join('');
  }
  const w = g.columns.map((c, i) => Math.max(c.length, ...text.map((r) => Math.max(...r[i].split('\n').map((l) => l.length)))));
  const line = (cells: string[], align: (i: number) => 'l' | 'r' | 'c', more: (i: number) => boolean = () => false) =>
    cells
      .map((c, i) => {
        const pad = w[i] - c.length;
        const a = align(i);
        const s = a === 'r' ? ' '.repeat(pad) + c : a === 'c' ? ' '.repeat(Math.floor(pad / 2)) + c + ' '.repeat(pad - Math.floor(pad / 2)) : c + ' '.repeat(pad);
        return ` ${s}${more(i) ? '+' : ' '}`;
      })
      .join('|')
      .replace(/\s+$/, (m) => (m.length ? ' ' : ''));
  // A value of several lines takes several rows; `+` says that the cell goes on below.
  const rows = text.flatMap((r) => {
    const parts = r.map((v) => v.split('\n'));
    return Array.from({ length: Math.max(1, ...parts.map((p) => p.length)) }, (_, k) => line(parts.map((p) => p[k] ?? ''), (i) => (g.numeric?.[i] ? 'r' : 'l'), (i) => k < parts[i].length - 1).trimEnd());
  });
  if (o.tuplesOnly) return rows.map((l) => l + '\n').join('') + (rows.length ? '' : '');
  const header = line(g.columns, () => 'c').trimEnd();
  const rule = w.map((n) => '-'.repeat(n + 2)).join('+');
  const out: string[] = [];
  if (g.title) {
    const width = rule.length;
    out.push((' '.repeat(Math.max(0, Math.floor((width - g.title.length) / 2))) + g.title).trimEnd());
  }
  out.push(header, rule, ...rows);
  if (g.footer !== false) out.push(`(${g.rows.length} row${g.rows.length === 1 ? '' : 's'})`);
  return out.map((l) => l + '\n').join('') + '\n';
}

/** psql's expanded display (\\x, -x): a block per row, column names on the left. */
function expanded(g: Grid, text: string[][], o: FormatOpts): string {
  if (!text.length) return o.tuplesOnly ? '' : '(0 rows)\n\n';
  const kw = Math.max(...g.columns.map((c) => c.length));
  const vw = Math.max(0, ...text.flatMap((r) => r.map((v) => Math.max(...v.split('\n').map((l) => l.length)))));
  const out: string[] = [];
  text.forEach((r, n) => {
    const head = `-[ RECORD ${n + 1} ]`;
    if (!o.tuplesOnly) out.push(head.length <= kw + 1 ? head + '-'.repeat(kw + 1 - head.length) + '+' + '-'.repeat(vw + 1) : head + '-'.repeat(Math.max(0, kw + vw + 3 - head.length)));
    else if (n) out.push('');
    g.columns.forEach((c, i) => out.push(`${c.padEnd(kw)} | ${r[i]}`.trimEnd()));
  });
  return out.map((l) => l + '\n').join('') + (o.tuplesOnly ? '' : '\n');
}
