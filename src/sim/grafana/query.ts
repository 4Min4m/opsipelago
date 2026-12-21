/**
 * Grafana's backend side of a query: find the data source, replace dashboard variables and Grafana's
 * macros, then call Prometheus or Loki over the simulated network from Grafana's machine. A wrong URL or
 * a stopped Prometheus fails here with the error Grafana shows on the panel.
 */
import { httpRequest, parseUrl } from '../net';
import type { SimState } from '../state';
import type { DashboardModel, DataSource, DsRef, GrafanaState, Panel, Variable } from './types';
import { parseTime, type LogRow, type PanelData, type SeriesData } from './units';

export const SUPPORTED_DS = ['prometheus', 'loki', 'tempo'];
/** Grafana's default maximum number of lines a Loki log query returns ("Line limit"). */
export const LOKI_LINE_LIMIT = 1000;

/** The data source a panel or query points at; undefined if there is none by that reference. */
export function resolveDs(db: GrafanaState, ref: DsRef | undefined, vars: VarValues = {}): { ds?: DataSource; ref: string } {
  if (ref === null || ref === undefined || ref === '' || ref === 'default') {
    const ds = db.datasources.find((d) => d.isDefault);
    return { ds, ref: 'default' };
  }
  let key = typeof ref === 'string' ? ref : (ref.uid ?? '');
  key = substitute(key, vars, (v) => v[0] ?? '');
  if (typeof ref !== 'string' && !ref.uid && ref.type) return { ds: db.datasources.find((d) => d.type === ref.type && d.isDefault) ?? db.datasources.find((d) => d.type === ref.type), ref: ref.type };
  return { ds: db.datasources.find((d) => d.uid === key) ?? db.datasources.find((d) => d.name === key), ref: key };
}

/** Selected values of each variable (`$__all` already expanded to every option). */
export type VarValues = Record<string, string[]>;

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Replace $var, ${var}, ${var:format} and [[var]]. */
function substitute(text: string, vars: VarValues, fmt: (values: string[], format?: string) => string): string {
  return text.replace(/\$\{(\w+)(?::(\w+))?\}|\[\[(\w+)\]\]|\$(\w+)/g, (m, a?: string, f?: string, b?: string, c?: string) => {
    const name = a ?? b ?? c ?? '';
    if (name.startsWith('__') || !(name in vars)) return m;
    return fmt(vars[name], f);
  });
}

/** Values for a Prometheus or Loki query: one as is, several as a regex group, like Grafana. */
export function interpolate(text: string, vars: VarValues, macros: Record<string, string> = {}): string {
  let out = text;
  for (const [k, v] of Object.entries(macros)) out = out.split(k).join(v);
  return substitute(out, vars, (values, format) => {
    if (format === 'csv') return values.join(',');
    if (format === 'raw') return values.join(',');
    if (format === 'pipe') return values.join('|');
    return values.length === 1 ? (format === 'regex' ? escapeRegex(values[0]) : values[0]) : `(${values.map(escapeRegex).join('|')})`;
  });
}

const NICE = [1, 5, 10, 15, 20, 30, 60, 120, 300, 600, 900, 1200, 1800, 3600, 7200, 10800, 21600, 43200, 86400];
const durSec = (s: string | undefined, d: number) => {
  const m = /^(\d+)(ms|s|m|h|d)$/.exec(s ?? '');
  return m ? Number(m[1]) * { ms: 0.001, s: 1, m: 60, h: 3600, d: 86400 }[m[2] as 'ms']! : d;
};
const fmtDur = (s: number) => (s % 86400 === 0 ? `${s / 86400}d` : s % 3600 === 0 ? `${s / 3600}h` : s % 60 === 0 ? `${s / 60}m` : `${s}s`);

/** $__interval and the step: the range over the points the panel has room for, never below the scrape interval. */
export function intervalFor(ds: DataSource | undefined, from: number, to: number, maxPoints: number): { step: number; macros: Record<string, string> } {
  const scrape = durSec(ds?.jsonData.timeInterval as string | undefined, 15);
  const raw = (to - from) / 1000 / maxPoints;
  const step = Math.max(scrape, NICE.find((n) => n >= raw) ?? 86400);
  const rate = Math.max(step + scrape, 4 * scrape);
  const range = Math.round((to - from) / 1000);
  return {
    step,
    macros: { '$__rate_interval': fmtDur(rate), '${__rate_interval}': fmtDur(rate), '$__interval_ms': String(step * 1000), '$__interval': fmtDur(step), '${__interval}': fmtDur(step), '$__range_s': String(range), '${__range_s}': String(range), '$__range': fmtDur(range), '${__range}': fmtDur(range) },
  };
}

type Fetch = { ok: true; data: unknown } | { ok: false; error: string };

/** An HTTP request from Grafana's server to a data source, with Go's error texts. */
export function dsRequest(state: SimState, ds: DataSource, method: 'GET' | 'POST', path: string, form?: Record<string, string>, headers: Record<string, string> = {}): Fetch {
  const base = ds.url.replace(/\/$/, '');
  const full = `${base}${path}`;
  const goUrl = method === 'GET' && form ? `${full}?${new URLSearchParams(form)}` : full;
  if (!/^https?:\/\//.test(base)) return { ok: false, error: `${method === 'POST' ? 'Post' : 'Get'} "${goUrl}": unsupported protocol scheme ""` };
  const req = parseUrl(goUrl, method);
  if (!req) return { ok: false, error: `parse "${base}": invalid URL` };
  req.headers = { 'user-agent': 'Grafana/11.3.0', accept: 'application/json', ...headers };
  if (method === 'POST' && form) {
    req.body = new URLSearchParams(form).toString();
    req.headers['content-type'] = 'application/x-www-form-urlencoded';
  }
  const r = httpRequest(state, req, { silent: true });
  const verb = method === 'POST' ? 'Post' : 'Get';
  if (r.kind === 'error') {
    const addr = `${['localhost', '127.0.0.1'].includes(req.host) ? '127.0.0.1' : req.host}:${req.port}`;
    if (r.code === 6) return { ok: false, error: `${verb} "${goUrl}": dial tcp: lookup ${req.host} on 127.0.0.53:53: no such host` };
    if (r.code === 7) return { ok: false, error: `${verb} "${goUrl}": dial tcp ${addr}: connect: connection refused` };
    if (r.code === 28) return { ok: false, error: `${verb} "${goUrl}": dial tcp ${addr}: i/o timeout` };
    if (r.code === 60 || r.code === 51) return { ok: false, error: `${verb} "${goUrl}": tls: failed to verify certificate: x509: certificate signed by unknown authority` };
    return { ok: false, error: `${verb} "${goUrl}": ${r.message}` };
  }
  const { status, body } = r.res;
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    const text = body.trim().slice(0, 120);
    return { ok: false, error: status >= 400 ? `${status}: ${text}` : `invalid character '${body.trim()[0] ?? ''}' looking for beginning of value` };
  }
  const d = data as { status?: string; errorType?: string; error?: string };
  if (status >= 400 || d.status === 'error') return { ok: false, error: d.errorType ? `${d.errorType}: ${d.error}` : (d.error ?? `${status}`) };
  return { ok: true, data };
}

/** `{{label}}` in a legend format; the series' own labels by default. */
function legend(fmt: string | undefined, labels: Record<string, string>, expr: string): string {
  if (fmt && fmt !== '__auto') return fmt.replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, k: string) => labels[k] ?? '');
  const name = labels.__name__ ?? '';
  const rest = Object.keys(labels).filter((k) => k !== '__name__').sort();
  if (!name && !rest.length) return expr;
  return `${name}{${rest.map((k) => `${k}="${labels[k]}"`).join(', ')}}`;
}

export interface QueryInput {
  refId: string;
  expr: string;
  legendFormat?: string;
  ds: DataSource;
  instant?: boolean;
}

/** Run one query over [from, to]. */
export function runQuery(state: SimState, q: QueryInput, from: number, to: number, step: number): { series: SeriesData[]; logs?: LogRow[]; error?: string } {
  const start = String(Math.floor(from / 1000));
  const end = String(Math.floor(to / 1000));
  if (q.ds.type === 'prometheus') {
    const r = q.instant ? dsRequest(state, q.ds, 'POST', '/api/v1/query', { query: q.expr, time: end }) : dsRequest(state, q.ds, 'POST', '/api/v1/query_range', { query: q.expr, start, end, step: String(step) });
    if (!r.ok) return { series: [], error: r.error };
    const data = (r.data as { data?: { resultType?: string; result?: unknown } }).data;
    if (data?.resultType === 'vector') {
      const rows = (data.result as { metric: Record<string, string>; value: [number, string] }[]) ?? [];
      return { series: rows.map((x) => ({ name: legend(q.legendFormat, x.metric, q.expr), labels: x.metric, points: [[x.value[0], Number(x.value[1])]] })) };
    }
    if (data?.resultType === 'scalar') {
      const v = data.result as [number, string];
      return { series: [{ name: q.expr, labels: {}, points: [[v[0], Number(v[1])]] }] };
    }
    const rows = (data?.result as { metric: Record<string, string>; values: [number, string][] }[]) ?? [];
    return { series: rows.map((x) => ({ name: legend(q.legendFormat, x.metric, q.expr), labels: x.metric, points: x.values.map(([t, v]) => [t, Number(v)] as [number, number]) })) };
  }
  if (q.ds.type === 'loki') {
    const r = dsRequest(state, q.ds, 'GET', '/loki/api/v1/query_range', { query: q.expr, start: `${start}000000000`, end: `${end}000000000`, limit: String(LOKI_LINE_LIMIT), step: String(step), direction: 'backward' }, { 'x-loki-response-encoding-flags': 'categorize-labels' });
    if (!r.ok) return { series: [], error: r.error };
    const data = (r.data as { data?: { resultType?: string; result?: unknown } }).data;
    if (data?.resultType === 'streams') {
      const logs: LogRow[] = [];
      type Cat = { structuredMetadata?: Record<string, string>; parsed?: Record<string, string> };
      for (const s of (data.result as { stream: Record<string, string>; values: [string, string, Cat?][] }[]) ?? [])
        for (const [t, line, cat] of s.values) {
          const types: NonNullable<LogRow['labelTypes']> = {};
          for (const k of Object.keys(s.stream)) types[k] = 'I';
          for (const k of Object.keys(cat?.parsed ?? {})) types[k] = 'P';
          for (const k of Object.keys(cat?.structuredMetadata ?? {})) types[k] = 'S';
          logs.push({ t: Math.round(Number(t) / 1e6), labels: { ...s.stream, ...cat?.structuredMetadata, ...cat?.parsed }, line, ...(cat ? { labelTypes: types } : {}) });
        }
      logs.sort((a, b) => b.t - a.t);
      return { series: [], logs };
    }
    const rows = (data?.result as { metric: Record<string, string>; values: [number, string][] }[]) ?? [];
    return { series: rows.map((x) => ({ name: legend(q.legendFormat, x.metric, q.expr), labels: x.metric, points: x.values.map(([t, v]) => [t, Number(v)] as [number, number]) })) };
  }
  if (q.ds.type === 'tempo') return { series: [], error: 'opsipelago: Tempo queries in dashboard panels are not simulated; search traces in Explore' };
  return { series: [], error: `plugin unavailable: the ${q.ds.type} data source is not simulated in Opsipelago (Prometheus, Loki and Tempo are)` };
}

/** Run a panel's visible queries. */
export function panelData(state: SimState, db: GrafanaState, panel: Panel, vars: VarValues, from: number, to: number, maxPoints = 120): PanelData {
  const panelDs = resolveDs(db, panel.datasource, vars);
  const out: PanelData = { series: [], queries: [] };
  const targets = (panel.targets ?? []).filter((t) => !t.hide);
  if (!targets.length) return out;
  const logs: LogRow[] = [];
  for (const t of targets) {
    const own = t.datasource && !(typeof t.datasource === 'object' && t.datasource?.uid === '-- Mixed --') ? resolveDs(db, t.datasource, vars) : panelDs;
    if (!own.ds) {
      out.error = own.ref === 'default' ? 'No default data source. Add a data source in Connections → Data sources, or choose one for this panel.' : `Datasource ${own.ref} was not found`;
      return out;
    }
    if (!t.expr?.trim()) continue;
    const { step, macros } = intervalFor(own.ds, from, to, maxPoints);
    const expr = interpolate(t.expr, vars, macros);
    out.queries!.push({ refId: t.refId, expr, datasource: own.ds.name });
    const r = runQuery(state, { refId: t.refId, expr, legendFormat: t.legendFormat ? interpolate(t.legendFormat, vars) : undefined, ds: own.ds, instant: t.instant }, from, to, step);
    if (r.error) {
      out.error = r.error;
      return out;
    }
    out.series.push(...r.series);
    if (r.logs) logs.push(...r.logs);
  }
  if (logs.length || panel.type === 'logs') out.logs = logs.sort((a, b) => b.t - a.t).slice(0, 1000);
  return out;
}

export interface VarView {
  name: string;
  label: string;
  type: string;
  options: { text: string; value: string }[];
  current: string[];
  multi: boolean;
  includeAll: boolean;
  hide: number;
  error?: string;
}

const queryText = (v: Variable) => (typeof v.query === 'string' ? v.query : (v.query?.query ?? ''));
const asList = (x: string | string[] | undefined) => (x === undefined ? [] : Array.isArray(x) ? x : [x]);

/** Options of a query variable: label_values(), metrics(), query_result() against Prometheus or Loki. */
function queryOptions(state: SimState, db: GrafanaState, v: Variable, vars: VarValues): { values: string[]; error?: string } {
  const { ds, ref } = resolveDs(db, v.datasource, vars);
  if (!ds) return { values: [], error: `Datasource ${ref} was not found` };
  const q = interpolate(queryText(v), vars).trim();
  const api = ds.type === 'loki' ? '/loki/api/v1' : '/api/v1';
  let m: RegExpExecArray | null;
  if ((m = /^label_values\(\s*([a-zA-Z_][\w]*)\s*\)$/.exec(q))) {
    const r = dsRequest(state, ds, 'GET', `${api}/label/${m[1]}/values`);
    return r.ok ? { values: ((r.data as { data?: string[] }).data ?? []) } : { values: [], error: r.error };
  }
  if ((m = /^label_values\(\s*(.+?)\s*,\s*([a-zA-Z_]\w*)\s*\)$/.exec(q))) {
    const r = dsRequest(state, ds, 'GET', `${api}/label/${m[2]}/values`, { 'match[]': m[1] });
    if (!r.ok) return { values: [], error: r.error };
    // The match selector narrows by metric name on the server; label matchers are applied here.
    let values = (r.data as { data?: string[] }).data ?? [];
    if (ds.type === 'prometheus' && /\{.*\}/.test(m[1])) {
      const s = dsRequest(state, ds, 'POST', '/api/v1/query', { query: m[1] });
      if (s.ok) values = [...new Set(((s.data as { data?: { result?: { metric: Record<string, string> }[] } }).data?.result ?? []).map((x) => x.metric[m![2]]).filter(Boolean))].sort();
    }
    return { values };
  }
  if ((m = /^metrics\((.*)\)$/.exec(q))) {
    const r = dsRequest(state, ds, 'GET', `${api}/label/__name__/values`);
    if (!r.ok) return { values: [], error: r.error };
    const re = new RegExp(m[1].trim() || '.*');
    return { values: ((r.data as { data?: string[] }).data ?? []).filter((x) => re.test(x)) };
  }
  if ((m = /^query_result\((.*)\)$/.exec(q))) {
    const r = dsRequest(state, ds, 'POST', '/api/v1/query', { query: m[1] });
    if (!r.ok) return { values: [], error: r.error };
    const res = (r.data as { data?: { result?: { metric: Record<string, string>; value: [number, string] }[] } }).data?.result ?? [];
    return { values: res.map((x) => `${legend(undefined, x.metric, '')} ${x.value[1]} ${x.value[0] * 1000}`) };
  }
  if (!q) return { values: [] };
  return { values: [], error: `Unsupported variable query: ${q} (Opsipelago simulates label_values(), metrics() and query_result())` };
}

/** Work out every variable's options and current value, in order (later ones can use earlier ones). */
export function computeVariables(state: SimState, db: GrafanaState, model: DashboardModel, params: URLSearchParams): { views: VarView[]; values: VarValues } {
  const values: VarValues = {};
  const views: VarView[] = [];
  for (const v of model.templating?.list ?? []) {
    let opts: string[] = [];
    let error: string | undefined;
    const q = queryText(v);
    if (v.type === 'custom' || v.type === 'interval') opts = q.split(',').map((s) => s.trim()).filter(Boolean);
    else if (v.type === 'constant' || v.type === 'textbox') opts = [q];
    else if (v.type === 'datasource') opts = db.datasources.filter((d) => d.type === q).map((d) => d.name);
    else if (v.type === 'query') ({ values: opts, error } = queryOptions(state, db, v, values));
    else error = `Variable type ${v.type} is not simulated`;
    const custom = (s: string) => {
      const m = /^(.*?)\s+:\s+(.*)$/.exec(s);
      return m ? { text: m[1], value: m[2] } : { text: s, value: s };
    };
    const options = opts.map(custom);
    const asked = params.getAll(`var-${v.name}`);
    let current = asked.length ? asked : asList(v.current?.value);
    if (v.type === 'textbox') current = asked.length ? asked : [asList(v.current?.value)[0] ?? q];
    else if (v.type === 'constant') current = [q];
    else {
      const ok = current.filter((c) => c === '$__all' || c === 'All' || options.some((o) => o.value === c));
      current = ok.length ? ok.map((c) => (c === 'All' ? '$__all' : c)) : v.includeAll ? ['$__all'] : options[0] ? [options[0].value] : [];
      if (!v.multi && current.length > 1) current = [current[0]];
    }
    const all = current.includes('$__all');
    values[v.name] = all ? (v.allValue ? [v.allValue] : options.map((o) => o.value)) : current;
    if (v.type === 'datasource') values[v.name] = values[v.name].map((n) => db.datasources.find((d) => d.name === n)?.uid ?? n);
    views.push({ name: v.name, label: v.label ?? v.name, type: v.type, options, current, multi: !!v.multi, includeAll: !!v.includeAll, hide: v.hide ?? (v.type === 'constant' ? 2 : 0), ...(error ? { error } : {}) });
  }
  return { views, values };
}

/** The dashboard's time range from the URL (from/to) or its saved default. */
export function timeRange(state: SimState, model: DashboardModel | undefined, params: URLSearchParams): { from: string; to: string; fromMs: number; toMs: number; error?: string } {
  const from = params.get('from') ?? model?.time?.from ?? 'now-6h';
  const to = params.get('to') ?? model?.time?.to ?? 'now';
  const f = parseTime(from, state.clock);
  const t = parseTime(to, state.clock);
  if (f === null || t === null || f >= t) return { from: 'now-6h', to: 'now', fromMs: state.clock - 6 * 3600_000, toMs: state.clock, error: 'Invalid time range' };
  return { from, to, fromMs: f, toMs: t };
}

/** Grafana's data source health check ("Save & test"). */
export function healthCheck(state: SimState, ds: DataSource): { status: 'OK' | 'ERROR'; message: string } {
  if (ds.type === 'prometheus') {
    if (!ds.url) return { status: 'ERROR', message: 'Prometheus server URL is required' };
    const r = dsRequest(state, ds, 'POST', '/api/v1/query', { query: '1+1', time: String(Math.floor(state.clock / 1000)) });
    return r.ok ? { status: 'OK', message: 'Successfully queried the Prometheus API.' } : { status: 'ERROR', message: `${r.error} - There was an error returned querying the Prometheus API.` };
  }
  if (ds.type === 'loki') {
    if (!ds.url) return { status: 'ERROR', message: 'Unable to connect with Loki. Please check the server logs for more details.' };
    const r = dsRequest(state, ds, 'GET', '/loki/api/v1/labels');
    return r.ok ? { status: 'OK', message: 'Data source successfully connected.' } : { status: 'ERROR', message: `Unable to connect with Loki. Please check the server logs for more details. (${r.error})` };
  }
  if (ds.type === 'tempo') {
    if (!ds.url) return { status: 'ERROR', message: 'Tempo URL is required' };
    const r = dsRequest(state, ds, 'GET', '/api/echo');
    // /api/echo answers plain text, which dsRequest cannot parse as JSON: that still means Tempo answered.
    const ok = r.ok || /looking for beginning of value/.test(r.error);
    return ok ? { status: 'OK', message: 'Data source is working' } : { status: 'ERROR', message: `Failed to connect to Tempo: ${r.error}` };
  }
  return { status: 'ERROR', message: `Plugin health check failed: the ${ds.type} plugin is not simulated in Opsipelago` };
}
