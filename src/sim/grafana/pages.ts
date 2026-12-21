/** Page models for Grafana's UI routes: plain data the in-app browser draws (src/ui/browser/apps/Grafana.tsx). */
import type { WebPage } from '../browser';
import type { SimState } from '../state';
import type { Viewer } from './api';
import { alertingPage, type AlertPage } from './alerting/pages';
import { parseLogQL } from '../obs/logql';
import { type LogsVolume, logsVolume } from './loki';
import { computeVariables, LOKI_LINE_LIMIT, panelData, SUPPORTED_DS, timeRange, type VarView } from './query';
import { GRAFANA_VERSION, type DashboardModel, type DataSource, type GrafanaState, type Panel, type Role } from './types';
import { rangeLabel, type PanelData } from './units';
import { isTraceId, tempoNames, tempoSearch, tempoTrace, type TraceRow, type TraceView } from './tempo';

export const slugify = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'dashboard';
export const dashUrl = (uid: string, title: string) => `/d/${uid}/${slugify(title)}`;

/** The data source as the API shows it. */
export const dsJson = (d: DataSource) => ({ id: d.id, uid: d.uid, orgId: 1, name: d.name, type: d.type, typeName: d.type === 'prometheus' ? 'Prometheus' : d.type === 'loki' ? 'Loki' : d.type === 'tempo' ? 'Tempo' : d.type, access: d.access, url: d.url, user: '', database: '', basicAuth: false, isDefault: d.isDefault, jsonData: d.jsonData, readOnly: d.readOnly });

export type DsSummary = ReturnType<typeof dsJson>;
export interface DashItem {
  uid: string;
  title: string;
  url: string;
  tags: string[];
  folder: string;
  provisioned: boolean;
}

export type GrafanaPage = WebPage & { app: 'grafana'; user: { login: string; name: string; role: Role; anonymous: boolean }; version: string } & (
    | { page: 'login'; disableLoginForm: boolean }
    | { page: 'home'; datasources: number; dashboards: DashItem[] }
    | { page: 'dashboards'; query: string; folders: { uid: string; title: string; dashboards: DashItem[] }[]; general: DashItem[]; canCreate: boolean }
    | {
        page: 'dashboard';
        isNew: boolean;
        url: string;
        model: DashboardModel;
        meta: { version: number; folderUid: string; folderTitle: string; provisioned?: { file: string; allowUiUpdates: boolean }; canSave: boolean; updated: string; updatedBy: string };
        time: { from: string; to: string; label: string; fromMs: number; toMs: number; error?: string };
        variables: VarView[];
        data: Record<number, PanelData>;
        editPanel?: number;
        datasources: DsSummary[];
        folders: { uid: string; title: string }[];
      }
    | { page: 'datasources'; list: DsSummary[] }
    | { page: 'datasource-new'; types: { type: string; name: string; description: string; simulated: boolean }[] }
    | { page: 'datasource-edit'; ds: DsSummary & { provisioned?: string } }
    | { page: 'explore'; datasources: DsSummary[]; ds?: string; expr: string; time: { from: string; to: string; label: string; fromMs: number; toMs: number }; data?: PanelData; lineLimit?: number; volume?: LogsVolume; traces?: { rows: TraceRow[]; error?: string }; trace?: TraceView; traceError?: string; tempo?: { services: string[]; names: string[] } }
    | { page: 'denied'; message: string }
    | { page: 'notfound'; message: string }
    | AlertPage
  );

const DS_TYPES = [
  { type: 'prometheus', name: 'Prometheus', description: 'Open source time series database & alerting', simulated: true },
  { type: 'loki', name: 'Loki', description: 'Like Prometheus but for logs. OSS logging solution from Grafana Labs', simulated: true },
  { type: 'elasticsearch', name: 'Elasticsearch', description: 'Open source logging & analytics database', simulated: false },
  { type: 'influxdb', name: 'InfluxDB', description: 'Open source time series database', simulated: false },
  { type: 'grafana-postgresql-datasource', name: 'PostgreSQL', description: 'Data source for PostgreSQL and compatible databases', simulated: false },
  { type: 'tempo', name: 'Tempo', description: 'High volume, minimal dependency trace storage. OSS tracing solution from Grafana Labs.', simulated: true },
  { type: 'cloudwatch', name: 'CloudWatch', description: 'Data source for Amazon AWS monitoring service', simulated: false },
];

function item(db: GrafanaState, d: GrafanaState['dashboards'][number]): DashItem {
  return { uid: d.uid, title: d.title, url: dashUrl(d.uid, d.title), tags: d.model.tags ?? [], folder: db.folders.find((f) => f.uid === d.folderUid)?.title ?? '', provisioned: !!d.provisioned };
}

/** Panels whose queries run: everything outside collapsed rows. */
function visiblePanels(panels: Panel[] = []): Panel[] {
  return panels.flatMap((p) => (p.type === 'row' ? (p.collapsed ? [] : (p.panels ?? [])) : [p]));
}

export const NEW_DASHBOARD: DashboardModel = { title: 'New dashboard', uid: '', editable: true, schemaVersion: 39, version: 0, tags: [], timezone: 'browser', time: { from: 'now-6h', to: 'now' }, refresh: '', templating: { list: [] }, panels: [] };

const PANEL_TYPES = ['timeseries', 'graph', 'stat', 'singlestat', 'gauge', 'bargauge', 'table', 'logs', 'text', 'row'];

function dashboardPage(state: SimState, db: GrafanaState, v: Viewer, model: DashboardModel, stored: GrafanaState['dashboards'][number] | undefined, params: URLSearchParams) {
  const time = timeRange(state, model, params);
  const { views, values } = computeVariables(state, db, model, params);
  const data: Record<number, PanelData> = {};
  const edit = params.get('editPanel');
  for (const p of visiblePanels(model.panels)) {
    if (!PANEL_TYPES.includes(p.type)) data[p.id] = { series: [], error: `Panel plugin not found: ${p.type}` };
    else if (p.type !== 'text') data[p.id] = panelData(state, db, p, values, time.fromMs, time.toMs, p.type === 'logs' ? 1000 : 120);
  }
  const folder = db.folders.find((f) => f.uid === stored?.folderUid);
  const canWrite = v.role === 'Admin' || v.role === 'Editor';
  return {
    page: 'dashboard' as const,
    isNew: !stored,
    url: stored ? dashUrl(stored.uid, stored.title) : '/dashboard/new',
    model,
    meta: {
      version: stored?.version ?? 0,
      folderUid: stored?.folderUid ?? '',
      folderTitle: folder?.title ?? 'Dashboards',
      ...(stored?.provisioned ? { provisioned: { file: stored.provisioned.file, allowUiUpdates: stored.provisioned.allowUiUpdates } } : {}),
      canSave: canWrite && model.editable !== false,
      updated: stored ? new Date(stored.updated).toISOString() : '',
      updatedBy: stored?.updatedBy ?? '',
    },
    time: { from: time.from, to: time.to, label: rangeLabel(time.from, time.to), fromMs: time.fromMs, toMs: time.toMs, ...(time.error ? { error: time.error } : {}) },
    variables: views,
    data,
    ...(edit && canWrite ? { editPanel: Number(edit) } : {}),
    datasources: db.datasources.map(dsJson),
    folders: db.folders.map((f) => ({ uid: f.uid, title: f.title })),
  };
}

/** The page model of a UI route (the caller already checked the login). */
export function grafanaPage(state: SimState, db: GrafanaState, v: Viewer, path: string, params: URLSearchParams): GrafanaPage {
  const user = { login: v.user?.login ?? '', name: v.user?.name ?? '', role: v.role, anonymous: v.anonymous };
  const base = { app: 'grafana' as const, user, version: GRAFANA_VERSION };
  const admin = v.role === 'Admin';
  const deniedPage = (title: string): GrafanaPage => ({ ...base, title: `${title} - Grafana`, page: 'denied', message: "You don't have permission to see this page. Data sources are managed by Grafana admins." });
  if (path === '/login') return { ...base, title: 'Grafana', page: 'login', disableLoginForm: !!db.runtime?.disableLoginForm };
  if (path === '/') return { ...base, title: 'Home - Dashboards - Grafana', page: 'home', datasources: db.datasources.length, dashboards: db.dashboards.map((d) => item(db, d)).sort((a, b) => a.title.localeCompare(b.title)) };
  if (path === '/dashboards' || path.startsWith('/dashboards/')) {
    const q = (params.get('query') ?? '').toLowerCase();
    const items = db.dashboards.filter((d) => d.title.toLowerCase().includes(q)).sort((a, b) => a.title.localeCompare(b.title));
    return {
      ...base,
      title: 'Dashboards - Grafana',
      page: 'dashboards',
      query: params.get('query') ?? '',
      folders: db.folders.map((f) => ({ uid: f.uid, title: f.title, dashboards: items.filter((d) => d.folderUid === f.uid).map((d) => item(db, d)) })).filter((f) => !q || f.dashboards.length || f.title.toLowerCase().includes(q)),
      general: items.filter((d) => !d.folderUid).map((d) => item(db, d)),
      canCreate: v.role !== 'Viewer',
    };
  }
  if (path === '/dashboard/new') {
    if (v.role === 'Viewer') return { ...base, title: 'Access denied - Grafana', page: 'denied', message: 'You need the Editor role to create dashboards.' };
    return { ...base, title: 'New dashboard - Dashboards - Grafana', ...dashboardPage(state, db, v, structuredClone(NEW_DASHBOARD), undefined, params) };
  }
  const d = /^\/d\/([^/]+)/.exec(path);
  if (d) {
    const stored = db.dashboards.find((x) => x.uid === d[1]);
    if (!stored) return { ...base, title: 'Not found - Grafana', page: 'notfound', message: 'Dashboard not found' };
    return { ...base, title: `${stored.title} - Dashboards - Grafana`, ...dashboardPage(state, db, v, structuredClone(stored.model), stored, params) };
  }
  if (path === '/connections/datasources') return admin ? { ...base, title: 'Data sources - Connections - Grafana', page: 'datasources', list: db.datasources.map(dsJson) } : deniedPage('Data sources');
  if (path === '/connections/datasources/new') return admin ? { ...base, title: 'Add data source - Connections - Grafana', page: 'datasource-new', types: DS_TYPES } : deniedPage('Add data source');
  const e = /^\/connections\/datasources\/edit\/([^/]+)$/.exec(path);
  if (e) {
    if (!admin) return deniedPage('Data source');
    const ds = db.datasources.find((x) => x.uid === e[1]);
    if (!ds) return { ...base, title: 'Not found - Grafana', page: 'notfound', message: 'Data source not found' };
    return { ...base, title: `${ds.name} - Data sources - Connections - Grafana`, page: 'datasource-edit', ds: { ...dsJson(ds), ...(ds.provisioned ? { provisioned: ds.provisioned } : {}) } };
  }
  if (path === '/alerting' || path.startsWith('/alerting/')) return { ...base, now: state.clock, ...alertingPage(state, db, v, path, params) } as GrafanaPage;
  if (path === '/explore') {
    if (v.role === 'Viewer') return { ...base, title: 'Access denied - Grafana', page: 'denied', message: 'Explore needs the Editor role (or viewers_can_edit).' };
    const usable = db.datasources.filter((x) => SUPPORTED_DS.includes(x.type));
    const ds = db.datasources.find((x) => x.uid === params.get('ds')) ?? usable.find((x) => x.isDefault) ?? usable[0];
    const expr = params.get('expr') ?? '';
    const time = timeRange(state, { title: '', time: { from: 'now-1h', to: 'now' } }, params);
    const panel: Panel = { id: 1, type: ds?.type === 'loki' && isLogQuery(expr) ? 'logs' : 'timeseries', title: '', gridPos: { x: 0, y: 0, w: 24, h: 8 }, datasource: ds ? { uid: ds.uid } : null, targets: [{ refId: 'A', expr }] };
    return {
      ...base,
      title: 'Explore - Grafana',
      page: 'explore',
      datasources: db.datasources.map(dsJson),
      ds: ds?.uid,
      expr,
      time: { from: time.from, to: time.to, label: rangeLabel(time.from, time.to), fromMs: time.fromMs, toMs: time.toMs },
      ...(ds?.type === 'tempo' ? tempoExplore(state, ds, expr, time.fromMs, time.toMs) : ds && expr.trim() ? exploreData(state, db, ds, panel, expr, time.fromMs, time.toMs) : {}),
    };
  }
  return { ...base, title: 'Page not found - Grafana', page: 'notfound', message: `Page not found: ${path}` };
}

/** A LogQL log query (lines), not a metric query; a query that does not parse is shown as logs, with Loki's error. */
function isLogQuery(expr: string): boolean {
  try { return !parseLogQL(expr).metric; } catch { return true; }
}

/** Explore with Tempo: a trace id opens the trace; a TraceQL query lists the traces it matches (newest first). */
function tempoExplore(state: SimState, ds: DataSource, expr: string, from: number, to: number) {
  const tempo = tempoNames(state, ds, from, to);
  if (!expr.trim()) return { tempo };
  if (isTraceId(expr)) {
    const r = tempoTrace(state, ds, expr);
    return 'error' in r ? { tempo, traceError: r.error } : { tempo, trace: r.trace };
  }
  const r = tempoSearch(state, ds, expr, from, to);
  return { tempo, traces: 'error' in r ? { rows: [], error: r.error } : { rows: r.rows } };
}

/** Explore's results: the query, and for a Loki log query the logs volume over the whole range and the line limit. */
function exploreData(state: SimState, db: GrafanaState, ds: DataSource, panel: Panel, expr: string, from: number, to: number) {
  const data = panelData(state, db, panel, {}, from, to, 200);
  if (ds.type !== 'loki' || !data.logs || data.error) return { data };
  return { data, lineLimit: LOKI_LINE_LIMIT, volume: logsVolume(state, ds, expr, from, to) };
}
