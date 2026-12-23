/**
 * The MLflow UI on a tracking server (`mlflow server` serves it at `/`). The real front end routes on the URL's
 * fragment (`/#/experiments/1`) and fetches `/ajax-api/2.0/mlflow/...`; here the browser hands the route to the
 * server (`ROUTE_HEADER`), which answers with a page model, and the UI's buttons call the same REST API as curl
 * (`server.ts`). Pages: an experiment's runs (table or charts, search filter, sort, active/deleted), a run
 * (overview, metrics, artifacts), compare runs, the model registry, a model, a model version.
 */
import { PAGE_TYPE, registerWebApp, ROUTE_HEADER } from '../browser';
import type { HttpResult, Request } from '../net';
import type { SimState } from '../state';
import { runMatches, sortRuns } from './server';
import { findModel, findRun, MLFLOW_VERSION } from './tracking';
import type { Experiment, RegisteredModel, Run, TrackingStore } from './types';

let pageNow = 0;
const page = (data: Record<string, unknown>): HttpResult => ({
  kind: 'response',
  res: { status: 200, body: JSON.stringify({ app: 'mlflow', mlflowVersion: MLFLOW_VERSION, now: pageNow, ...data }), headers: { Server: 'gunicorn', 'Content-Type': PAGE_TYPE } },
});
const redirect = (route: string): HttpResult => ({ kind: 'response', res: { status: 302, body: '', headers: { Server: 'gunicorn', Location: `/#${route}` } } });

const active = (s: TrackingStore) => s.experiments.filter((e) => e.lifecycle === 'active');
const userTags = (tags: Record<string, string>) => Object.fromEntries(Object.entries(tags).filter(([k]) => !k.startsWith('mlflow.')));

/** Model versions registered from a run ("churn v2"). */
function registeredFrom(s: TrackingStore, run: Run): { name: string; version: number }[] {
  return s.models.flatMap((m) => m.versions.filter((v) => v.runId === run.id).map((v) => ({ name: m.name, version: v.version })));
}

function runRow(s: TrackingStore, r: Run) {
  return {
    id: r.id,
    name: r.name,
    created: r.start,
    duration: r.end - r.start,
    user: r.user,
    status: r.status,
    source: r.tags['mlflow.source.name'] ?? '',
    lifecycle: r.lifecycle ?? 'active',
    models: registeredFrom(s, r),
    loggedModels: [...new Set(Object.keys(r.artifacts).filter((p) => p.endsWith('/MLmodel')).map((p) => p.slice(0, -'/MLmodel'.length)))],
    params: r.params,
    metrics: r.metrics,
    tags: userTags(r.tags),
  };
}

const sidebar = (s: TrackingStore) => active(s).map((e) => ({ id: e.id, name: e.name }));

function experimentPage(s: TrackingStore, e: Experiment, q: URLSearchParams) {
  const filter = q.get('searchFilter') ?? '';
  const orderKey = q.get('orderByKey') ?? 'attributes.start_time';
  const asc = q.get('orderByAsc') === 'true';
  const deleted = q.get('lifecycleFilter') === 'Deleted';
  const all = s.runs.filter((r) => r.experimentId === e.id && (deleted ? r.lifecycle === 'deleted' : r.lifecycle !== 'deleted'));
  let error: string | undefined;
  const matched = all.filter((r) => {
    if (error) return false;
    const m = runMatches(r, filter);
    if (typeof m === 'object') {
      error = m.error;
      return false;
    }
    return m;
  });
  const sorted = orderKey === 'attributes.start_time' ? [...matched].sort((a, b) => (asc ? a.start - b.start : b.start - a.start)) : sortRuns(matched, [`${orderKey} ${asc ? 'ASC' : 'DESC'}`]);
  const keys = (pick: (r: Run) => Record<string, unknown>) => [...new Set(all.flatMap((r) => Object.keys(pick(r))))].sort();
  return {
    page: 'experiment',
    title: `${e.name} - MLflow`,
    nav: 'experiments',
    experiments: sidebar(s),
    experiment: { id: e.id, name: e.name, artifactLocation: e.artifactLocation, created: e.created },
    filter,
    orderByKey: orderKey,
    orderByAsc: asc,
    lifecycleFilter: deleted ? 'Deleted' : 'Active',
    view: q.get('compareRunsMode') === 'CHART' ? 'chart' : 'table',
    error: error ? `${error} Please check your search syntax (for example metrics.accuracy > 0.8 and params.C = "1.0").` : undefined,
    metricKeys: keys((r) => r.metrics),
    paramKeys: keys((r) => r.params),
    total: all.length,
    runs: error ? [] : sorted.map((r) => runRow(s, r)),
  };
}

function runPage(s: TrackingStore, e: Experiment, r: Run, tab: string, artifactPath: string) {
  const paths = Object.keys(r.artifacts).sort();
  const isDir = !!artifactPath && paths.some((p) => p.startsWith(artifactPath + '/'));
  const content = artifactPath && !isDir ? r.artifacts[artifactPath] : undefined;
  return {
    page: 'run',
    title: `${r.name} - MLflow Run Page`,
    nav: 'experiments',
    tab,
    experiment: { id: e.id, name: e.name },
    run: { ...runRow(s, r), artifactUri: `mlflow-artifacts:/${e.id}/${r.id}/artifacts`, description: r.tags['mlflow.note.content'] ?? '' },
    artifacts: paths,
    selected: artifactPath,
    selectedIsModel: isDir && paths.includes(`${artifactPath}/MLmodel`),
    // Binary files have no preview, as in the real UI.
    preview: content === undefined ? undefined : /\.(pkl|joblib|bin|pt|onnx)$/.test(artifactPath) ? null : content,
    models: s.models.map((m) => m.name),
  };
}

function comparePage(s: TrackingStore, ids: string[]) {
  const runs = ids.map((id) => findRun(s, id)).filter((r): r is Run => !!r);
  const exps = [...new Set(runs.map((r) => r.experimentId))].map((id) => s.experiments.find((e) => e.id === id)!).filter(Boolean);
  const keys = (pick: (r: Run) => Record<string, unknown>) => [...new Set(runs.flatMap((r) => Object.keys(pick(r))))].sort();
  return {
    page: 'compare',
    title: `Comparing ${runs.length} MLflow Runs - MLflow`,
    nav: 'experiments',
    experiments: exps.map((e) => ({ id: e.id, name: e.name })),
    runs: runs.map((r) => runRow(s, r)),
    paramKeys: keys((r) => r.params),
    metricKeys: keys((r) => r.metrics),
    tagKeys: keys((r) => userTags(r.tags)),
  };
}

const lastModified = (m: RegisteredModel) => Math.max(m.created, ...m.versions.map((v) => v.created));

function modelsPage(s: TrackingStore, search: string) {
  const term = search.trim().toLowerCase();
  const models = s.models.filter((m) => !term || m.name.toLowerCase().includes(term) || Object.entries(m.tags ?? {}).some(([k, v]) => `${k}=${v}`.toLowerCase().includes(term)));
  return {
    page: 'models',
    title: 'Registered Models - MLflow',
    nav: 'models',
    search,
    models: models.map((m) => ({
      name: m.name,
      latestVersion: m.versions.length ? m.versions[m.versions.length - 1].version : null,
      aliases: Object.entries(m.aliases).map(([alias, version]) => ({ alias, version })),
      created: m.created,
      lastModified: lastModified(m),
      tags: m.tags ?? {},
    })),
  };
}

function versionRow(s: TrackingStore, m: RegisteredModel, n: number) {
  const v = m.versions.find((x) => x.version === n)!;
  const run = findRun(s, v.runId);
  return {
    version: v.version,
    registeredAt: v.created,
    createdBy: v.user ?? run?.user ?? '',
    description: v.description ?? '',
    tags: v.tags ?? {},
    aliases: Object.entries(m.aliases).filter(([, x]) => x === v.version).map(([a]) => a),
    source: v.source,
    run: run ? { id: run.id, name: run.name, experimentId: run.experimentId } : null,
  };
}

function modelPage(s: TrackingStore, m: RegisteredModel) {
  return {
    page: 'model',
    title: `${m.name} - MLflow Model`,
    nav: 'models',
    model: { name: m.name, created: m.created, lastModified: lastModified(m), description: m.description ?? '', tags: m.tags ?? {}, aliases: m.aliases },
    versions: [...m.versions].reverse().map((v) => versionRow(s, m, v.version)),
  };
}

function versionPage(s: TrackingStore, m: RegisteredModel, n: number) {
  return {
    page: 'version',
    title: `${m.name} v${n} - MLflow Model`,
    nav: 'models',
    model: { name: m.name, aliases: m.aliases },
    version: versionRow(s, m, n),
  };
}

const notFound = (what: string) => page({ page: 'not-found', title: 'MLflow', nav: 'experiments', what });

/** A page-model request for `/`: the route comes from the fragment (`#/models/churn`). */
export function mlflowPage(s: TrackingStore, req: Request, now: number): HttpResult {
  pageNow = now;
  const raw = req.headers?.[ROUTE_HEADER] ?? '/';
  const [pathPart, query = ''] = raw.split('?');
  const q = new URLSearchParams(query);
  const parts = pathPart.split('/').filter(Boolean).map((p) => decodeURIComponent(p));
  // Home: the experiment with the newest run (the one people are working in), else Default.
  const home = () => {
    const newest = [...s.runs].filter((r) => r.lifecycle !== 'deleted' && active(s).some((e) => e.id === r.experimentId)).sort((a, b) => b.start - a.start)[0];
    const first = (newest && active(s).find((e) => e.id === newest.experimentId)) ?? active(s).find((e) => e.id === '0') ?? active(s)[0];
    return redirect(first ? `/experiments/${first.id}` : '/models');
  };
  const [section, ...rest] = parts;
  if (!section) return home();
  if (section === 'experiments') {
    if (!rest.length) return home();
    const e = s.experiments.find((x) => x.id === rest[0]);
    if (!e || e.lifecycle !== 'active') return notFound(`Experiment ${rest[0]} does not exist or was deleted.`);
    if (!rest[1]) return page(experimentPage(s, e, q));
    if (rest[1] === 'runs' && rest[2]) {
      const r = findRun(s, rest[2]);
      if (!r || r.experimentId !== e.id) return notFound(`Run ${rest[2]} not found in experiment ${e.id}.`);
      const tab = rest[3] === 'artifacts' ? 'artifacts' : rest[3] === 'model-metrics' ? 'model-metrics' : 'overview';
      return page(runPage(s, e, r, tab, tab === 'artifacts' ? rest.slice(4).join('/') : ''));
    }
    return notFound(raw);
  }
  if (section === 'compare-runs') {
    let ids: string[] = [];
    try {
      ids = (JSON.parse(q.get('runs') ?? '[]') as unknown[]).map(String);
    } catch {
      ids = [];
    }
    return page(comparePage(s, ids));
  }
  if (section === 'models') {
    if (!rest.length) return page(modelsPage(s, q.get('searchInput') ?? ''));
    const m = findModel(s, rest[0]);
    if (!m) return notFound(`Registered model ${rest[0]} does not exist.`);
    if (!rest[1]) return page(modelPage(s, m));
    if (rest[1] === 'versions' && rest[2] && m.versions.some((v) => String(v.version) === rest[2])) return page(versionPage(s, m, Number(rest[2])));
    return notFound(`Model version ${rest[0]} v${rest[2] ?? ''} does not exist.`);
  }
  return notFound(raw);
}

/** Bookmarks: the UI of every tracking server this machine knows. */
export function wireMlflowWeb(): void {
  registerWebApp({
    id: 'mlflow',
    title: 'MLflow',
    icon: '🧪',
    homes: (state: SimState) => Object.keys(state.ml?.servers ?? {}).map((key) => `http://${key.endsWith(':80') ? key.slice(0, -3) : key}/`),
  });
}
