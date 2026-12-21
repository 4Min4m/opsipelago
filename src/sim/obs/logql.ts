/**
 * LogQL (Loki 3.x subset): stream selectors, line filters (with `or`), parsers (json, logfmt, pattern, regexp),
 * label filters, line_format / label_format / drop / keep, and metric queries: range aggregations (with `unwrap`),
 * vector aggregations (by / without, topk / bottomk), comparisons and binary operators between vectors.
 * Every line also carries Loki's structured metadata `detected_level` (discover_log_levels), usable in filters and
 * `by (...)` but not part of the stream's labels.
 */
import type { SimState } from '../state';
import { Labels, observe, predAt } from './metrics';
import { parseDuration } from './promql';
import { traceIdOf } from './traces';
import type { ObsState } from './types';

/** The id of trace model i's trace nearest time t (ms), for log lines that carry a trace id. */
function traceIdNear(obs: ObsState, i: number, t: number): string {
  const ts = obs.traces?.[i];
  if (!ts) return '';
  return traceIdOf(i, Math.max(0, Math.round((t - (obs.epoch + ts.from * 1000)) / (ts.every * 1000))));
}

export interface LogLine {
  t: number;
  labels: Labels;
  line: string;
}

export class LogQLError extends Error {}

/** Every log line (ms timestamps) up to now, oldest first. */
export function allLines(state: SimState): LogLine[] {
  const obs = state.obs;
  if (!obs) return [];
  observe(state);
  const out: LogLine[] = [];
  for (const s of obs.logs) {
    for (const l of s.lines ?? []) {
      const t = obs.epoch + l.at * 1000;
      if (t <= state.clock) out.push({ t, labels: s.labels, line: l.line });
    }
    const r = s.repeat;
    if (r) {
      const end = Math.min(state.clock, r.to === undefined ? state.clock : obs.epoch + r.to * 1000);
      let n = 0;
      for (let t = obs.epoch + r.from * 1000; t <= end; t += r.every * 1000, n++) {
        if (r.when && !predAt(obs, r.when, t)) continue;
        out.push({ t, labels: s.labels, line: r.lines[n % r.lines.length].replace(/\{n\}/g, String(1000 + n)).replace(/\{ts\}/g, new Date(t).toISOString()).replace(/\{trace:(\d+)\}/g, (_m, i: string) => traceIdNear(obs, Number(i), t)) });
      }
    }
  }
  return out.sort((a, b) => a.t - b.t);
}

// ---------------------------------------------------------------- levels

const LEVELS: Record<string, string> = { trace: 'trace', trc: 'trace', debug: 'debug', dbg: 'debug', info: 'info', inf: 'info', information: 'info', notice: 'info', warn: 'warn', warning: 'warn', wrn: 'warn', error: 'error', err: 'error', eror: 'error', fatal: 'critical', critical: 'critical', crit: 'critical', panic: 'critical', emerg: 'critical', alert: 'critical' };
const LEVEL_KEYS = ['level', 'lvl', 'loglevel', 'log_level', 'severity', 'LEVEL', 'Level', 'SEVERITY'];

/** Loki 3's `detected_level`: a level label, a level field in JSON or logfmt, or a keyword in the line; else "unknown". */
export function detectLevel(labels: Labels, line: string): string {
  for (const k of LEVEL_KEYS) if (labels[k]) return LEVELS[labels[k].toLowerCase()] ?? labels[k].toLowerCase();
  const t = line.trimStart();
  if (t.startsWith('{')) {
    try {
      const o = JSON.parse(t) as Record<string, unknown>;
      for (const k of LEVEL_KEYS) if (typeof o[k] === 'string') return LEVELS[(o[k] as string).toLowerCase()] ?? 'unknown';
    } catch {
      /* not JSON: look for keywords */
    }
  }
  const kv = /(?:^|\s)(?:level|lvl|severity)=("?)(\w+)\1/i.exec(line);
  if (kv) return LEVELS[kv[2].toLowerCase()] ?? 'unknown';
  if (/\b(?:CRITICAL|FATAL|PANIC)\b/.test(line)) return 'critical';
  if (/\b(?:ERROR|ERR)\b|\berror\b/.test(line)) return 'error';
  if (/\bWARN(?:ING)?\b|\bwarn(?:ing)?\b/.test(line)) return 'warn';
  if (/\bINFO\b/.test(line)) return 'info';
  if (/\bDEBUG\b/.test(line)) return 'debug';
  return 'unknown';
}

const levelCache = new WeakMap<LogLine, string>();
function levelOf(l: LogLine): string {
  let v = levelCache.get(l);
  if (v === undefined) levelCache.set(l, (v = detectLevel(l.labels, l.line)));
  return v;
}

// ---------------------------------------------------------------- regexes (RE2 → JS)

/** A Go RE2 pattern as a JS RegExp: a leading `(?i)` becomes the i flag, `(?P<name>` becomes `(?<name>`. */
export function re2(src: string, anchored = false): RegExp {
  let s = src.replace(/\(\?P</g, '(?<');
  let flags = '';
  const f = /^\(\?([is]+)\)/.exec(s);
  if (f) {
    flags = f[1];
    s = s.slice(f[0].length);
  }
  try {
    return new RegExp(anchored ? `^(?:${s})$` : s, flags);
  } catch (e) {
    throw new LogQLError(`parse error : invalid regex ${JSON.stringify(src)}: ${(e as Error).message.replace(/^Invalid regular expression: /, '')}`);
  }
}

// ---------------------------------------------------------------- query model

/** A label filter; a numeric one remembers how its literal was written (Loki parses the label the same way). */
type Cond = { name: string; op: string; v: string | number; kind?: 'num' | 'dur' | 'bytes' };
type Stage =
  | { k: 'line'; op: '|=' | '!=' | '|~' | '!~'; vs: string[] }
  | { k: 'json' }
  | { k: 'logfmt' }
  | { k: 'pattern'; re: RegExp; names: string[] }
  | { k: 'regexp'; re: RegExp }
  | { k: 'label'; any: Cond[][] }
  | { k: 'format'; tpl: string }
  | { k: 'labelFormat'; items: { name: string; from?: string; tpl?: string }[] }
  | { k: 'drop' | 'keep'; names: string[] }
  | { k: 'unwrap'; name: string; conv?: 'duration' | 'bytes' }
  | { k: 'noop' };

export interface LogQuery {
  matchers: { name: string; op: string; value: string }[];
  stages: Stage[];
}

const UNWRAP_FNS = ['sum_over_time', 'avg_over_time', 'max_over_time', 'min_over_time', 'first_over_time', 'last_over_time', 'stddev_over_time', 'quantile_over_time'];
const RANGE_FNS = ['count_over_time', 'rate', 'bytes_over_time', 'bytes_rate', ...UNWRAP_FNS];
const AGG_OPS = ['sum', 'count', 'max', 'min', 'avg', 'topk', 'bottomk', 'stddev'];

export type MetricExpr =
  | { k: 'range'; fn: string; param?: number; range: number; q: LogQuery; by?: { without: boolean; names: string[] } }
  | { k: 'agg'; op: string; param?: number; by?: { without: boolean; names: string[] }; inner: MetricExpr }
  | { k: 'bin'; op: string; l: MetricExpr; r: MetricExpr; bool?: boolean }
  | { k: 'num'; v: number };

/** Kept for callers that only need to know a query is a metric one. */
export type MetricQuery = MetricExpr;

// ---------------------------------------------------------------- parsing

const STR = /^"((?:[^"\\]|\\.)*)"|^`([^`]*)`/;
const unq = (m: RegExpExecArray) => (m[2] !== undefined ? m[2] : m[1].replace(/\\(.)/g, '$1'));

function parseCond(rest: string): { c: Cond; len: number } | null {
  const x = /^(\w+)\s*(==|=~|!~|!=|>=|<=|>|<|=)\s*("(?:[^"\\]|\\.)*"|`[^`]*`|-?[\d.]+(?:[a-zµ]+)?(?:[\d.]+[a-zµ]+)*)/i.exec(rest);
  if (!x) return null;
  const raw = x[3];
  let v: string | number;
  let kind: Cond['kind'];
  if (raw.startsWith('"')) v = raw.slice(1, -1).replace(/\\(.)/g, '$1');
  else if (raw.startsWith('`')) v = raw.slice(1, -1);
  else if (!Number.isNaN(Number(raw))) [v, kind] = [Number(raw), 'num'];
  else if (/^\d+(\.\d+)?(b|kb|mb|gb|kib|mib|gib|B|KB|MB|GB)$/i.test(raw)) [v, kind] = [bytesOf(raw), 'bytes'];
  else {
    [v, kind] = [goDurationSeconds(raw), 'dur'];
    if (Number.isNaN(v)) throw new LogQLError(`parse error : invalid duration ${raw}`);
  }
  return { c: { name: x[1], op: x[2], v, kind }, len: x[0].length };
}

function bytesOf(v: string): number {
  const m = /^([\d.]+)\s*([kmgt]?i?b)?$/i.exec(v.trim());
  if (!m) return NaN;
  const u = (m[2] ?? 'b').toLowerCase();
  const mult: Record<string, number> = { b: 1, kb: 1e3, mb: 1e6, gb: 1e9, tb: 1e12, kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3, tib: 1024 ** 4 };
  return Number(m[1]) * (mult[u] ?? NaN);
}

function patternOf(tpl: string): { re: RegExp; names: string[] } {
  const parts = tpl.split(/(<[\w_]+>)/).filter((p) => p !== '');
  if (!parts.some((p) => /^<[\w_]+>$/.test(p) && p !== '<_>')) throw new LogQLError('parse error : at least one capture is required');
  const names: string[] = [];
  let src = '^';
  parts.forEach((p, i) => {
    const cap = /^<([\w_]+)>$/.exec(p);
    if (!cap) src += p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    else {
      const last = i === parts.length - 1;
      if (cap[1] === '_') src += last ? '.*' : '.*?';
      else {
        names.push(cap[1]);
        src += last ? `(.*)` : `(.*?)`;
      }
    }
  });
  return { re: new RegExp(src, 's'), names };
}

function parseSelector(s: string): { q: LogQuery; rest: string } {
  const m = /^\s*\{([^}]*)\}/.exec(s);
  if (!m) throw new LogQLError('parse error : syntax error: unexpected IDENTIFIER, expecting {');
  const matchers = [...m[1].matchAll(/(\w+)\s*(=~|!~|!=|=)\s*"((?:[^"\\]|\\.)*)"/g)].map((x) => ({ name: x[1], op: x[2], value: x[3].replace(/\\(.)/g, '$1') }));
  const emptyOk = (x: { op: string; value: string }) => (x.op === '=' ? x.value === '' : x.op === '=~' ? re2(x.value, true).test('') : true);
  if (!matchers.length || matchers.every(emptyOk)) throw new LogQLError('parse error : queries require at least one regexp or equality matcher that does not have an empty-compatible value. For instance, app=~".*" does not meet this requirement, but app=~".+" will');
  for (const x of matchers) if (x.op === '=~' || x.op === '!~') re2(x.value, true);
  let rest = s.slice(m[0].length);
  const stages: Stage[] = [];
  for (;;) {
    rest = rest.trimStart();
    let x: RegExpExecArray | null;
    let used = 0;
    if ((x = /^(\|=|!=|\|~|!~)\s*/.exec(rest))) {
      const op = x[1] as '|=' | '!=' | '|~' | '!~';
      let r = rest.slice(x[0].length);
      const vs: string[] = [];
      let s1 = STR.exec(r);
      if (!s1) break;
      vs.push(unq(s1));
      r = r.slice(s1[0].length);
      for (;;) {
        const o = /^\s+or\s+/.exec(r);
        if (!o || !(s1 = STR.exec(r.slice(o[0].length)))) break;
        vs.push(unq(s1));
        r = r.slice(o[0].length + s1[0].length);
      }
      if (op === '|~' || op === '!~') vs.forEach((v) => re2(v));
      stages.push({ k: 'line', op, vs });
      used = rest.length - r.length;
    } else if ((x = /^\|\s*json\b(?!\s*\w+\s*=)/.exec(rest))) stages.push({ k: 'json' });
    else if ((x = /^\|\s*logfmt\b/.exec(rest))) stages.push({ k: 'logfmt' });
    else if ((x = /^\|\s*decolorize\b/.exec(rest))) stages.push({ k: 'noop' });
    else if ((x = /^\|\s*pattern\s*("(?:[^"\\]|\\.)*"|`[^`]*`)/.exec(rest))) stages.push({ k: 'pattern', ...patternOf(unq(STR.exec(x[1])!)) });
    else if ((x = /^\|\s*regexp\s*("(?:[^"\\]|\\.)*"|`[^`]*`)/.exec(rest))) {
      const re = re2(unq(STR.exec(x[1])!));
      if (!/\(\?<\w+>/.test(re.source)) throw new LogQLError('parse error : at least one named capture must be supplied');
      stages.push({ k: 'regexp', re });
    } else if ((x = /^\|\s*line_format\s*("(?:[^"\\]|\\.)*"|`[^`]*`)/.exec(rest))) stages.push({ k: 'format', tpl: unq(STR.exec(x[1])!) });
    else if ((x = /^\|\s*label_format\s+((?:\w+\s*=\s*(?:"(?:[^"\\]|\\.)*"|`[^`]*`|\w+)\s*,?\s*)+)/.exec(rest))) {
      const items = [...x[1].matchAll(/(\w+)\s*=\s*("(?:[^"\\]|\\.)*"|`[^`]*`|\w+)/g)].map((i) => (/^["`]/.test(i[2]) ? { name: i[1], tpl: unq(STR.exec(i[2])!) } : { name: i[1], from: i[2] }));
      stages.push({ k: 'labelFormat', items });
    } else if ((x = /^\|\s*(drop|keep)\s+(\w+(?:\s*,\s*\w+)*)/.exec(rest))) stages.push({ k: x[1] as 'drop', names: x[2].split(',').map((n) => n.trim()) });
    else if ((x = /^\|\s*unwrap\s+(?:(duration|duration_seconds|bytes)\((\w+)\)|(\w+))/.exec(rest))) stages.push({ k: 'unwrap', name: x[2] ?? x[3], conv: x[1] ? (x[1] === 'bytes' ? 'bytes' : 'duration') : undefined });
    else if ((x = /^\|\s*/.exec(rest)) && parseCond(rest.slice(x[0].length))) {
      let r = rest.slice(x[0].length);
      const any: Cond[][] = [[]];
      for (;;) {
        const c = parseCond(r)!;
        any[any.length - 1].push(c.c);
        r = r.slice(c.len);
        const j = /^\s*(and|or|,)\s*/.exec(r);
        if (!j || !parseCond(r.slice(j[0].length))) break;
        if (j[1] === 'or') any.push([]);
        r = r.slice(j[0].length);
      }
      stages.push({ k: 'label', any });
      used = rest.length - r.length;
    } else break;
    rest = rest.slice(used || x![0].length);
  }
  return { q: { matchers, stages }, rest };
}

/** The top-level position of the lowest-precedence binary operator in s (outside parens, brackets, quotes), or -1. */
function splitTop(s: string, ops: string[]): { i: number; op: string } | null {
  let depth = 0;
  let found: { i: number; op: string } | null = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '"' || ch === '`') {
      const end = ch === '`' ? s.indexOf('`', i + 1) : (() => { let j = i + 1; while (j < s.length && s[j] !== '"') j += s[j] === '\\' ? 2 : 1; return j; })();
      i = end < 0 ? s.length : end;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (depth === 0 && i > 0) {
      for (const op of ops) {
        if (s.startsWith(op, i)) {
          if (op === '-' && /[\de]/i.test(s[i - 1]) && /\d/.test(s[i + 1] ?? '')) continue;
          found = { i, op }; // keep the last one: left-associative
          i += op.length - 1;
          break;
        }
      }
    }
  }
  return found;
}

/** The index of the parenthesis closing the one at `open`. */
function closing(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === '"') while (++i < s.length && s[i] !== '"') if (s[i] === '\\') i++;
    if (s[i] === '(') depth++;
    else if (s[i] === ')' && --depth === 0) return i;
  }
  return -1;
}

function parseMetric(src: string): MetricExpr {
  const s = src.trim();
  if (!s) throw new LogQLError('parse error : syntax error: unexpected $end');
  for (const ops of [['==', '!=', '>=', '<=', '>', '<'], ['+', '-'], ['*', '/', '%']]) {
    const t = splitTop(s, ops);
    if (t) {
      let right = s.slice(t.i + t.op.length).trim();
      const bool = /^bool\b/.test(right);
      if (bool) right = right.slice(4).trim();
      return { k: 'bin', op: t.op, l: parseMetric(s.slice(0, t.i)), r: parseMetric(right), bool };
    }
  }
  if (/^-?\d+(\.\d+)?$/.test(s)) return { k: 'num', v: Number(s) };
  if (s.startsWith('(') && closing(s, 0) === s.length - 1) return parseMetric(s.slice(1, -1));
  const grp = (x?: string, w?: string) => (x === undefined ? undefined : { without: w === 'without', names: x.split(',').map((n) => n.trim()).filter(Boolean) });
  const a = new RegExp(`^(${AGG_OPS.join('|')})\\s*(?:(by|without)\\s*\\(([^)]*)\\))?\\s*\\(([\\s\\S]*)\\)\\s*(?:(by|without)\\s*\\(([^)]*)\\))?$`).exec(s);
  if (a) {
    let body = a[4].trim();
    let param: number | undefined;
    if (a[1] === 'topk' || a[1] === 'bottomk') {
      const p = /^(\d+)\s*,/.exec(body);
      if (!p) throw new LogQLError(`parse error : syntax error: unexpected IDENTIFIER, expecting NUMBER`);
      param = Number(p[1]);
      body = body.slice(p[0].length);
    }
    return { k: 'agg', op: a[1], param, by: grp(a[3] ?? a[6], a[2] ?? a[5]), inner: parseMetric(body) };
  }
  const f = new RegExp(`^(${RANGE_FNS.join('|')})\\s*\\(([\\s\\S]*)\\[(\\w+)\\]\\s*\\)\\s*(?:(by|without)\\s*\\(([^)]*)\\))?$`).exec(s);
  if (!f) throw new LogQLError(`parse error : syntax error: unexpected ${s.split(/[\s({]/)[0] || 'input'}`);
  let body = f[2].trim();
  let param: number | undefined;
  if (f[1] === 'quantile_over_time') {
    const p = /^([\d.]+)\s*,/.exec(body);
    if (!p) throw new LogQLError('parse error : syntax error: unexpected IDENTIFIER, expecting NUMBER');
    param = Number(p[1]);
    body = body.slice(p[0].length).trim();
  }
  const { q, rest } = parseSelector(body);
  if (rest.trim()) throw new LogQLError(`parse error : syntax error: unexpected ${rest.trim()}`);
  const unwrapped = q.stages.some((x) => x.k === 'unwrap');
  if (UNWRAP_FNS.includes(f[1]) && !unwrapped) throw new LogQLError(`parse error : invalid aggregation ${f[1]} without unwrap`);
  if (unwrapped && !UNWRAP_FNS.includes(f[1]) && f[1] !== 'rate') throw new LogQLError(`parse error : invalid aggregation ${f[1]} with unwrap`);
  return { k: 'range', fn: f[1], param, range: parseDuration(f[3]), q, by: grp(f[5], f[4]) };
}

export function parseLogQL(src: string): { log?: LogQuery; metric?: MetricExpr } {
  const s = src.trim();
  if (s.startsWith('{')) {
    const { q, rest } = parseSelector(s);
    if (rest.trim()) throw new LogQLError(`parse error at line 1, col ${s.length - rest.length + 1}: syntax error: unexpected ${rest.trim().split(/\s/)[0]}`);
    if (q.stages.some((x) => x.k === 'unwrap')) throw new LogQLError('parse error : unwrap is only allowed in metric queries');
    return { log: q };
  }
  return { metric: parseMetric(s) };
}

// ---------------------------------------------------------------- evaluation

const template = (tpl: string, labels: Labels, line: string) =>
  tpl
    .replace(/\{\{\s*(?:\.(\w+)|(__line__))\s*(?:\|\s*(ToUpper|ToLower|upper|lower)\s*)?\}\}/g, (_m, k: string | undefined, ln: string | undefined, fn: string | undefined) => {
      const v = ln ? line : labels[k!] ?? '';
      return fn ? (/upper/i.test(fn) ? v.toUpperCase() : v.toLowerCase()) : v;
    })
    .replace(/\\"/g, '"');

/** Go's strconv.ParseFloat: the whole text must be a number. */
const parseFloatGo = (v: string) => (/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$|^[-+]?(inf|infinity|nan)$/i.test(v.trim()) && v.trim() === v ? Number(v.replace(/^([-+]?)inf(inity)?$/i, '$1Infinity')) : NaN);

/** A numeric filter whose label can't be read: Loki keeps the line, marked with these labels. */
export interface FilterErr {
  details: string;
}

function condOk(c: Cond, labels: Labels, meta: Labels, err?: (e: FilterErr) => void): boolean {
  const v = labels[c.name] ?? meta[c.name];
  if (typeof c.v === 'number') {
    // Like Loki: a line already in error passes numeric filters (only __error__ matchers drop it).
    if (labels.__error__) return true;
    if (v === undefined) return false;
    const a = c.kind === 'dur' ? durationOf(v) : c.kind === 'bytes' ? bytesOf(v) : parseFloatGo(v);
    if (Number.isNaN(a)) {
      err?.({ details: c.kind === 'dur' ? `time: invalid duration ${JSON.stringify(v)}` : c.kind === 'bytes' ? `strconv.ParseFloat: parsing ${JSON.stringify(v)}: invalid syntax` : `strconv.ParseFloat: parsing ${JSON.stringify(v)}: invalid syntax` });
      return true;
    }
    const b = c.v;
    return c.op === '=' || c.op === '==' ? a === b : c.op === '!=' ? a !== b : c.op === '>' ? a > b : c.op === '<' ? a < b : c.op === '>=' ? a >= b : c.op === '<=' ? a <= b : false;
  }
  const s = v ?? '';
  return c.op === '=' || c.op === '==' ? s === c.v : c.op === '!=' ? s !== c.v : c.op === '=~' ? re2(c.v, true).test(s) : c.op === '!~' ? !re2(c.v, true).test(s) : false;
}

/** Go's time.ParseDuration in seconds ("2.4s", "120ms", "1h5m", "1.5µs"); NaN when it isn't one. */
export function goDurationSeconds(v: string): number {
  const units: Record<string, number> = { ns: 1e-9, us: 1e-6, µs: 1e-6, μs: 1e-6, ms: 1e-3, s: 1, m: 60, h: 3600 };
  const t = v.trim();
  if (t === '0') return 0;
  const parts = [...t.matchAll(/(\d+(?:\.\d*)?|\.\d+)(ns|us|µs|μs|ms|s|m|h)/g)];
  if (!parts.length || parts.map((p) => p[0]).join('') !== t.replace(/^[-+]/, '')) return NaN;
  const sec = parts.reduce((a, p) => a + Number(p[1]) * units[p[2]], 0);
  return t.startsWith('-') ? -sec : sec;
}

const durationOf = goDurationSeconds;

export interface Applied {
  labels: Labels;
  line: string;
  /** Structured metadata (detected_level). */
  meta: Labels;
  /** The unwrapped sample, for metric queries with `| unwrap`. */
  value?: number;
}

/** A line through the query's matchers and pipeline: null when it is filtered out. */
export function apply(q: LogQuery, l: LogLine): Applied | null {
  for (const m of q.matchers) {
    const v = l.labels[m.name] ?? '';
    const ok = m.op === '=' ? v === m.value : m.op === '!=' ? v !== m.value : m.op === '=~' ? re2(m.value, true).test(v) : !re2(m.value, true).test(v);
    if (!ok) return null;
  }
  let labels: Labels = { ...l.labels };
  let line = l.line;
  const meta: Labels = { detected_level: levelOf(l) };
  let value: number | undefined;
  const setErr = (e: string) => {
    if (!labels.__error__) labels = { ...labels, __error__: e };
  };
  for (const st of q.stages) {
    if (st.k === 'line') {
      const hit = st.vs.some((v) => (st.op === '|=' || st.op === '!=' ? line.includes(v) : re2(v).test(line)));
      if ((st.op === '|=' || st.op === '|~') !== hit) return null;
    } else if (st.k === 'json') {
      try {
        const o = JSON.parse(line) as unknown;
        if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('not an object');
        const flat = (obj: Record<string, unknown>, pre: string) => {
          for (const [k, v] of Object.entries(obj)) {
            if (v && typeof v === 'object' && !Array.isArray(v)) flat(v as Record<string, unknown>, `${pre}${k}_`);
            else labels[`${pre}${k}`.replace(/[^\w]/g, '_')] = v === null ? '' : typeof v === 'string' ? v : JSON.stringify(v);
          }
        };
        flat(o as Record<string, unknown>, '');
      } catch {
        setErr('JSONParserErr');
      }
    } else if (st.k === 'logfmt') {
      const pairs = [...line.matchAll(/(?:^|\s)([\w.-]+)=("(?:[^"\\]|\\.)*"|\S*)/g)];
      if (!pairs.length && line.trim()) setErr('LogfmtParserErr');
      for (const m of pairs) labels[m[1].replace(/[^\w]/g, '_')] = m[2].startsWith('"') ? m[2].slice(1, -1).replace(/\\(.)/g, '$1') : m[2];
    } else if (st.k === 'pattern') {
      const m = st.re.exec(line);
      if (m) st.names.forEach((n, i) => (labels[n] = m[i + 1]));
    } else if (st.k === 'regexp') {
      const m = st.re.exec(line);
      if (m?.groups) for (const [k, v] of Object.entries(m.groups)) labels[k] = v ?? '';
    } else if (st.k === 'format') {
      line = template(st.tpl, labels, line);
    } else if (st.k === 'labelFormat') {
      const next = { ...labels };
      for (const it of st.items) {
        if (it.from !== undefined) {
          next[it.name] = labels[it.from] ?? '';
          if (it.from !== it.name) delete next[it.from];
        } else next[it.name] = template(it.tpl!, labels, line);
      }
      labels = next;
    } else if (st.k === 'drop') {
      labels = Object.fromEntries(Object.entries(labels).filter(([k]) => !st.names.includes(k)));
    } else if (st.k === 'keep') {
      labels = Object.fromEntries(Object.entries(labels).filter(([k]) => st.names.includes(k)));
    } else if (st.k === 'unwrap') {
      const raw = labels[st.name];
      const n = raw === undefined ? NaN : st.conv === 'duration' ? durationOf(raw) : st.conv === 'bytes' ? bytesOf(raw) : Number(raw);
      if (Number.isNaN(n)) setErr('SampleExtractionErr');
      else value = n;
      labels = Object.fromEntries(Object.entries(labels).filter(([k]) => k !== st.name));
    } else if (st.k === 'label') {
      let failed: FilterErr | undefined;
      const onErr = (e: FilterErr) => (failed ??= e);
      if (!st.any.some((all) => all.every((c) => condOk(c, labels, meta, onErr)))) return null;
      if (failed && !labels.__error__) labels = { ...labels, __error__: 'LabelFilterErr', __error_details__: failed.details };
    }
  }
  return { labels, line, meta, value };
}

export interface LogResult {
  /** `stream` = the line's own (indexed) stream labels; `labels` = after the pipeline. */
  streams?: { labels: Labels; t: number; line: string; meta: Labels; stream: Labels }[];
  vector?: { labels: Labels; value: number }[];
}

/** A vector; `meta` (structured metadata) is only there for an outer `by (...)`, never shown. */
type Vec = { labels: Labels; value: number; meta?: Labels }[];
const keyOf = (l: Labels) => JSON.stringify(Object.entries(l).sort(([a], [b]) => a.localeCompare(b)));
const fmtLabels = (l: Labels) => `{${Object.keys(l).sort().map((k) => `${k}="${l[k]}"`).join(', ')}}`;

function pick(by: { without: boolean; names: string[] } | undefined, labels: Labels, meta: Labels = {}): Labels {
  if (!by) return {};
  if (by.without) return Object.fromEntries(Object.entries(labels).filter(([k]) => !by.names.includes(k)));
  return Object.fromEntries(by.names.map((k) => [k, labels[k] ?? meta[k] ?? '']).filter(([, v]) => v !== ''));
}

function quantile(q: number, xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  if (!s.length) return NaN;
  const rank = q * (s.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  return s[lo] + (s[hi] - s[lo]) * (rank - lo);
}

function evalRange(e: Extract<MetricExpr, { k: 'range' }>, lines: LogLine[], at: number, withMeta = false): Vec {
  const from = at - e.range * 1000;
  const groups = new Map<string, { labels: Labels; meta?: Labels; n: number; bytes: number; values: number[] }>();
  const unwrapped = e.q.stages.some((x) => x.k === 'unwrap');
  for (const l of lines) {
    if (l.t <= from || l.t > at) continue;
    const r = apply(e.q, l);
    if (!r) continue;
    if (r.labels.__error__) {
      const { __error__: err, ...rest } = r.labels;
      throw new LogQLError(`pipeline error: '${err}' for series: '${fmtLabels(rest)}'.\nUse a label filter to intentionally skip this error. (e.g | __error__!="${err}").\nTo skip all potential errors you can match empty errors.(e.g __error__="")\nThe label filter can also be specified after unwrap. (e.g | unwrap latency | __error__="" )`);
    }
    const key = e.by ? pick(e.by, r.labels, r.meta) : r.labels;
    const meta = withMeta && !e.by ? r.meta : undefined;
    const k = keyOf(meta ? { ...key, ...Object.fromEntries(Object.entries(meta).map(([m, v]) => [`\u0000${m}`, v])) } : key);
    const g = groups.get(k) ?? { labels: key, meta, n: 0, bytes: 0, values: [] };
    g.n++;
    g.bytes += new TextEncoder().encode(r.line).length;
    if (r.value !== undefined) g.values.push(r.value);
    groups.set(k, g);
  }
  return [...groups.values()].map((g) => {
    const v = g.values;
    const value =
      e.fn === 'count_over_time' ? g.n
      : e.fn === 'rate' ? (unwrapped ? v.reduce((a, b) => a + b, 0) : g.n) / e.range
      : e.fn === 'bytes_over_time' ? g.bytes
      : e.fn === 'bytes_rate' ? g.bytes / e.range
      : e.fn === 'sum_over_time' ? v.reduce((a, b) => a + b, 0)
      : e.fn === 'avg_over_time' ? v.reduce((a, b) => a + b, 0) / v.length
      : e.fn === 'max_over_time' ? Math.max(...v)
      : e.fn === 'min_over_time' ? Math.min(...v)
      : e.fn === 'first_over_time' ? v[0]
      : e.fn === 'last_over_time' ? v[v.length - 1]
      : e.fn === 'stddev_over_time' ? Math.sqrt(v.reduce((a, b) => a + (b - v.reduce((x, y) => x + y, 0) / v.length) ** 2, 0) / v.length)
      : quantile(e.param ?? 0.5, v);
    return { labels: g.labels, value, ...(g.meta ? { meta: g.meta } : {}) };
  });
}

function evalAgg(e: Extract<MetricExpr, { k: 'agg' }>, inner: Vec): Vec {
  if (e.op === 'topk' || e.op === 'bottomk') {
    const k = e.param ?? 1;
    const groups = new Map<string, Vec>();
    for (const x of inner) {
      const g = keyOf(pick(e.by, x.labels, x.meta));
      groups.set(g, [...(groups.get(g) ?? []), x]);
    }
    return [...groups.values()].flatMap((g) => [...g].sort((a, b) => (e.op === 'topk' ? b.value - a.value : a.value - b.value)).slice(0, k)).map(({ labels, value }) => ({ labels, value }));
  }
  const groups = new Map<string, { labels: Labels; vs: number[] }>();
  for (const x of inner) {
    const key = pick(e.by, x.labels, x.meta);
    const k = keyOf(key);
    const g = groups.get(k) ?? { labels: key, vs: [] };
    g.vs.push(x.value);
    groups.set(k, g);
  }
  return [...groups.values()].map(({ labels, vs }) => {
    const sum = vs.reduce((a, b) => a + b, 0);
    const value = e.op === 'sum' ? sum : e.op === 'count' ? vs.length : e.op === 'max' ? Math.max(...vs) : e.op === 'min' ? Math.min(...vs) : e.op === 'avg' ? sum / vs.length : Math.sqrt(vs.reduce((a, b) => a + (b - sum / vs.length) ** 2, 0) / vs.length);
    return { labels, value };
  });
}

const arith = (op: string, a: number, b: number) => (op === '+' ? a + b : op === '-' ? a - b : op === '*' ? a * b : op === '/' ? a / b : op === '%' ? a % b : NaN);
const cmp = (op: string, a: number, b: number) => (op === '==' ? a === b : op === '!=' ? a !== b : op === '>' ? a > b : op === '<' ? a < b : op === '>=' ? a >= b : a <= b);
const CMP = ['==', '!=', '>', '<', '>=', '<='];

function evalMetric(e: MetricExpr, lines: LogLine[], at: number): Vec | number {
  if (e.k === 'num') return e.v;
  if (e.k === 'range') return evalRange(e, lines, at);
  if (e.k === 'agg') {
    // An aggregation may group by structured metadata (detected_level) of the lines below it.
    const inner = e.inner.k === 'range' ? evalRange(e.inner, lines, at, true) : evalMetric(e.inner, lines, at);
    if (typeof inner === 'number') throw new LogQLError('parse error : unexpected NUMBER');
    return evalAgg(e, inner);
  }
  const l = evalMetric(e.l, lines, at);
  const r = evalMetric(e.r, lines, at);
  const isCmp = CMP.includes(e.op);
  const one = (a: number, b: number) => (isCmp ? (cmp(e.op, a, b) ? (e.bool ? 1 : a) : e.bool ? 0 : null) : arith(e.op, a, b));
  if (typeof l === 'number' && typeof r === 'number') return one(l, r) ?? 0;
  if (typeof r === 'number') return (l as Vec).flatMap((x) => { const v = one(x.value, r); return v === null ? [] : [{ labels: x.labels, value: v }]; });
  if (typeof l === 'number') return r.flatMap((x) => { const v = isCmp ? (cmp(e.op, l, x.value) ? (e.bool ? 1 : x.value) : e.bool ? 0 : null) : arith(e.op, l, x.value); return v === null ? [] : [{ labels: x.labels, value: v }]; });
  const right = new Map(r.map((x) => [keyOf(x.labels), x.value]));
  return l.flatMap((x) => {
    const b = right.get(keyOf(x.labels));
    if (b === undefined) return [];
    const v = one(x.value, b);
    return v === null ? [] : [{ labels: x.labels, value: v }];
  });
}

/** Run LogQL at `at` (ms, default now): log queries return lines from the last `since` seconds, metric queries a vector. */
export function runLogQL(state: SimState, src: string, opts: { since: number; limit: number; forward?: boolean; at?: number; lines?: LogLine[] }): LogResult {
  const p = parseLogQL(src);
  const at = opts.at ?? state.clock;
  const lines = (opts.lines ?? allLines(state)).filter((l) => l.t <= at);
  if (p.log) {
    const from = at - opts.since * 1000;
    const hits: NonNullable<LogResult['streams']> = [];
    for (const l of lines) {
      if (l.t < from) continue;
      const r = apply(p.log, l);
      if (r) hits.push({ labels: r.labels, t: l.t, line: r.line, meta: r.meta, stream: l.labels });
    }
    const ordered = opts.forward ? hits : hits.reverse();
    return { streams: ordered.slice(0, opts.limit) };
  }
  const v = evalMetric(p.metric!, lines, at);
  const vector = typeof v === 'number' ? [{ labels: {}, value: v }] : v;
  return { vector: vector.filter((x) => Number.isFinite(x.value) || Number.isNaN(x.value)).sort((a, b) => b.value - a.value) };
}
