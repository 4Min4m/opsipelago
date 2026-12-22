/**
 * Alertmanager's HTTP API (v2): alerts (filtered like the UI asks), alert groups, silences (list, create or
 * update, get, expire), receivers, status (with the running config), and /-/reload. Start and SIGHUP load the
 * config through the systemd hooks; a bad file fails the start and keeps the old config on a reload.
 */
import type { HttpResult, Request } from '../../net';
import type { SimState } from '../../state';
import { appHandlers, appStart, reloadHooks, startHooks } from '../../systemd/hooks';
import { ALERTMANAGER_BUILD } from '../buildinfo';
import type { AmSilence } from '../types';
import { fmtMatchers, matchesAll, parseMatchers, routesFor, type Matcher } from './config';
import { advanceAm, amAlertViews, amState, ensureAm, expireSilence, externalUrl, iso, loadConfig, putSilence, receive, reloadAm, runningConfig, silenceMatchers, silenceProblem, silences, silenceState, type AlertView } from './engine';
import { amProcess } from '../prometheus';
import { groupLabels } from './config';

const json = (o: unknown, status = 200): HttpResult => ({ kind: 'response', res: { status, body: JSON.stringify(o) + '\n', headers: { 'Content-Type': 'application/json' } } });
const text = (body: string, status = 200): HttpResult => ({ kind: 'response', res: { status, body, headers: { 'Content-Type': 'text/plain; charset=utf-8' } } });
const isoMs = (ms: number) => new Date(ms).toISOString();

export function alertJson(a: AlertView) {
  return {
    annotations: a.annotations,
    endsAt: iso(a.endsAt ?? a.seenAt + (a.rule ? 240 : 300)),
    fingerprint: a.fp,
    receivers: a.receivers.map((name) => ({ name })),
    startsAt: iso(a.startsAt),
    status: { inhibitedBy: a.inhibitedBy, silencedBy: a.silencedBy, state: a.state },
    updatedAt: iso(a.seenAt),
    generatorURL: a.generatorURL,
    labels: a.labels,
  };
}

export function silenceJson(state: SimState, s: AmSilence) {
  return { id: s.id, status: { state: silenceState(s, state.clock) }, updatedAt: isoMs(s.updatedAt), comment: s.comment, createdBy: s.createdBy, endsAt: isoMs(s.endsAt), matchers: s.matchers, startsAt: isoMs(s.startsAt) };
}

/** `filter=` matchers of a request (each value one matcher or a `{...}` group). */
function filters(url: URL): Matcher[] {
  return url.searchParams.getAll('filter').flatMap((f) => parseMatchers(f));
}

/** The alerts the API lists for these query parameters. */
export function listAlerts(state: SimState, url: URL): AlertView[] {
  const ms = filters(url);
  const flag = (k: string) => url.searchParams.get(k) !== 'false';
  const receiver = url.searchParams.get('receiver');
  return amAlertViews(state).filter((a) => {
    if (!matchesAll(ms, a.labels)) return false;
    if (receiver && !a.receivers.some((r) => new RegExp(`^(?:${receiver})$`).test(r))) return false;
    if (a.state === 'active') return flag('active');
    if (a.silencedBy.length && !flag('silenced')) return false;
    if (a.inhibitedBy.length && !flag('inhibited')) return false;
    return true;
  });
}

/** Alert groups as the UI shows them: per receiver and route, by the route's group labels. */
export function alertGroups(state: SimState, list: AlertView[]): { labels: Record<string, string>; receiver: string; alerts: AlertView[] }[] {
  const c = runningConfig(state);
  if (!c) return [];
  const out: { key: string; labels: Record<string, string>; receiver: string; alerts: AlertView[] }[] = [];
  for (const a of list) {
    for (const r of routesFor(c, a.labels)) {
      const labels = groupLabels(r.groupBy, a.labels);
      const key = `${r.key}|${r.receiver}|${JSON.stringify(labels)}`;
      let g = out.find((x) => x.key === key);
      if (!g) out.push((g = { key, labels, receiver: r.receiver, alerts: [] }));
      if (!g.alerts.includes(a)) g.alerts.push(a);
    }
  }
  return out.map(({ labels, receiver, alerts }) => ({ labels, receiver, alerts }));
}

type PostableSilence = { id?: string; matchers?: { name?: string; value?: string; isRegex?: boolean; isEqual?: boolean }[]; startsAt?: string; endsAt?: string; createdBy?: string; comment?: string };

/** POST /api/v2/silences: the swagger validation, then Alertmanager's own. */
export function postSilence(state: SimState, body: PostableSilence): { id: string } | { status: number; error: string } {
  for (const k of ['comment', 'createdBy', 'endsAt', 'matchers', 'startsAt'] as const) if (body[k] === undefined || body[k] === '') return { status: 422, error: `${k} in body is required` };
  const startsAt = Date.parse(body.startsAt!);
  const endsAt = Date.parse(body.endsAt!);
  if (Number.isNaN(startsAt)) return { status: 422, error: `startsAt in body must be of type date-time: "${body.startsAt}"` };
  if (Number.isNaN(endsAt)) return { status: 422, error: `endsAt in body must be of type date-time: "${body.endsAt}"` };
  const matchers = (body.matchers ?? []).map((m) => ({ name: String(m.name ?? ''), value: String(m.value ?? ''), isRegex: !!m.isRegex, isEqual: m.isEqual !== false }));
  const problem = silenceProblem(state, { matchers, startsAt, endsAt });
  if (problem) return { status: 400, error: `silence invalid: ${problem}` };
  if (body.id && !silences(state).some((s) => s.id === body.id)) return { status: 404, error: `silence not found` };
  return { id: putSilence(state, { id: body.id, matchers, startsAt, endsAt, createdBy: String(body.createdBy), comment: String(body.comment) }) };
}

function status(state: SimState) {
  const a = ensureAm(state)!;
  return {
    cluster: { name: '01HQK8XZ2W1PQ7N9DXKT3Y6V4R', peers: [{ address: `${state.hostname === 'localhost' ? '127.0.0.1' : state.hostname}:9094`, name: '01HQK8XZ2W1PQ7N9DXKT3Y6V4R' }], status: 'ready' },
    config: { original: a.config ?? '' },
    uptime: isoMs(a.startedAt ?? state.clock),
    versionInfo: { branch: 'HEAD', buildDate: ALERTMANAGER_BUILD.date, buildUser: 'root@opsipelago', goVersion: ALERTMANAGER_BUILD.go, revision: ALERTMANAGER_BUILD.revision, version: ALERTMANAGER_BUILD.version },
  };
}

appHandlers.alertmanager = (state, req: Request & { body?: string }) => {
  const url = new URL(req.key.replace(/^https?:\/\/[^/]+/, 'http://x'));
  const p = url.pathname.replace(/\/$/, '');
  const method = req.method ?? 'GET';
  if (p === '/-/healthy' || p === '/-/ready') return text('OK');
  if (p === '/-/reload') {
    if (method !== 'POST' && method !== 'PUT') return text('Only POST or PUT requests allowed', 405);
    const r = reloadAm(state);
    for (const l of r.lines) state.systemd?.journal.push({ time: state.clock, ident: 'alertmanager', pid: amProcess(state)?.pid ?? 0, unit: 'alertmanager.service', message: l.msg, priority: l.prio });
    return r.error ? text(`failed to reload config: ${r.error}\n`, 500) : text('');
  }
  if (!p.startsWith('/api/v2/')) return undefined;
  advanceAm(state);
  try {
    if (p === '/api/v2/status') return json(status(state));
    if (p === '/api/v2/receivers') return json((runningConfig(state)?.receivers ?? []).map((r) => ({ name: r.name })));
    if (p === '/api/v2/alerts' && method === 'GET') return json(listAlerts(state, url).map(alertJson));
    if (p === '/api/v2/alerts' && method === 'POST') {
      const list = JSON.parse(req.body ?? '[]') as { labels?: Record<string, string>; annotations?: Record<string, string>; startsAt?: string; endsAt?: string; generatorURL?: string }[];
      if (!Array.isArray(list)) return json({ code: 400, message: 'json: cannot unmarshal object into Go value of type models.PostableAlerts' }, 400);
      const a = amState(state)!;
      const c = runningConfig(state);
      const t = Math.floor(state.clock / 1000);
      for (const x of list) {
        if (!x.labels || !Object.keys(x.labels).length) return json({ code: 400, message: 'at least one label pair required' }, 400);
        const ends = x.endsAt ? Math.floor(Date.parse(x.endsAt) / 1000) : undefined;
        receive(a, c, x.labels, x.annotations ?? {}, t, { startsAt: x.startsAt ? Math.floor(Date.parse(x.startsAt) / 1000) : t, ...(ends !== undefined && ends <= t ? { endsAt: ends } : { expiresAt: ends ?? t + (c?.global.resolveTimeout ?? 300) }), generatorURL: x.generatorURL ?? '' });
      }
      return json('');
    }
    if (p === '/api/v2/alerts/groups') {
      return json(alertGroups(state, listAlerts(state, url)).map((g) => ({ labels: g.labels, receiver: { name: g.receiver }, alerts: g.alerts.map(alertJson) })));
    }
    if (p === '/api/v2/silences' && method === 'GET') {
      const ms = filters(url);
      return json(silences(state).filter((s) => ms.every(([n, op, v]) => silenceMatchers(s).some((m) => m[0] === n && (op === '=' ? m[2] === v : new RegExp(`^(?:${v})$`).test(m[2])))) ).map((s) => silenceJson(state, s)));
    }
    if (p === '/api/v2/silences' && method === 'POST') {
      const r = postSilence(state, JSON.parse(req.body ?? '{}'));
      return 'id' in r ? json({ silenceID: r.id }) : text(JSON.stringify(r.error) + '\n', r.status);
    }
    const sid = /^\/api\/v2\/silence\/([^/]+)$/.exec(p)?.[1];
    if (sid) {
      const s = silences(state).find((x) => x.id === sid);
      if (method === 'DELETE') {
        const r = expireSilence(state, sid);
        if (r === 'not found') return text('', 404);
        if (r === 'expired') return text(JSON.stringify(`silence ${sid} already expired`) + '\n', 500);
        return text('');
      }
      return s ? json(silenceJson(state, s)) : text('', 404);
    }
  } catch (e) {
    return json({ code: 400, message: (e as Error).message }, 400);
  }
  return text('404 page not found\n', 404);
};

// Start: a bad configuration keeps Alertmanager from starting.
appStart.alertmanager = (state) => {
  const r = loadConfig(state);
  if (r.error) return { error: r.lines.map((l) => l.msg) };
  const b = ALERTMANAGER_BUILD;
  const at = new Date(state.clock).toISOString();
  return {
    ports: [9093, 9094],
    log: [
      `ts=${at} caller=main.go:181 level=info msg="Starting Alertmanager" version="(version=${b.version}, branch=HEAD, revision=${b.revision})"`,
      `ts=${at} caller=main.go:182 level=info build_context="(go=${b.go}, platform=linux/amd64, user=root@opsipelago, date=${b.date}, tags=${b.tags})"`,
      `ts=${at} caller=cluster.go:186 level=info component=cluster msg="setting advertise address explicitly" addr=127.0.0.1 port=9094`,
      ...r.lines.map((l) => l.msg),
      `ts=${at} caller=tls_config.go:313 level=info msg="Listening on" address=[::]:9093`,
      `ts=${at} caller=tls_config.go:316 level=info msg="TLS is disabled." http2=false address=[::]:9093`,
    ],
  };
};
startHooks.push((state, unit) => {
  if (unit === 'alertmanager.service') ensureAm(state);
});
reloadHooks.push((state, _unit, exe) => (/alertmanager$/.test(exe) ? reloadAm(state).lines : undefined));

export { externalUrl, fmtMatchers };
