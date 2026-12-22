/**
 * Alertmanager's web UI (step 183): a single-page app on :9093 whose routes live in the fragment (`#/alerts`,
 * `#/silences/new`), so the browser sends the route in `ROUTE_HEADER` and gets a page model back. The pages read
 * what the API reads; the UI's buttons call `/api/v2/...` like the real front end.
 */
import type { HttpResult, Request } from '../../net';
import type { SimState } from '../../state';
import { appHandlers } from '../../systemd/hooks';
import { PAGE_TYPE, registerWebApp, ROUTE_HEADER, wantsPage } from '../../browser';
import { ALERTMANAGER_BUILD } from '../buildinfo';
import { amProcess } from '../prometheus';
import { fmtMatcher, matchesAll, parseMatchers } from './config';
import { alertGroups, listAlerts, silenceJson } from './api';
import { advanceAm, amAlertViews, ensureAm, runningConfig, silenceMatchers, silences, silenceState, type AlertView } from './engine';
import { configYaml } from './amtool';

export interface AmAlertRow {
  fp: string;
  labels: Record<string, string>;
  annotations: Record<string, string>;
  startsAt: number;
  state: 'active' | 'suppressed';
  silencedBy: string[];
  inhibitedBy: string[];
  generatorURL: string;
}
export interface AmSilenceRow {
  id: string;
  state: 'active' | 'pending' | 'expired';
  matchers: string[];
  startsAt: number;
  endsAt: number;
  updatedAt: number;
  createdBy: string;
  comment: string;
  affected: number;
}

export type AmPage = { app: 'alertmanager'; title: string; now: number; version: string; user: string } & (
  | { page: 'alerts'; filter: string; receiver: string; silenced: boolean; inhibited: boolean; receivers: string[]; groups: { labels: Record<string, string>; receiver: string; alerts: AmAlertRow[] }[]; error?: string }
  | { page: 'silences'; silences: AmSilenceRow[] }
  | { page: 'silence-new'; matchers: string[]; from?: string; comment: string; createdBy: string; duration: string }
  | { page: 'silence'; silence: AmSilenceRow; alerts: AmAlertRow[] }
  | { page: 'status'; uptime: number; cluster: string; peers: string[]; versionInfo: Record<string, string>; config: string; error?: string }
  | { page: 'not-found'; what: string }
);

const row = (a: AlertView): AmAlertRow => ({ fp: a.fp, labels: a.labels, annotations: a.annotations, startsAt: a.startsAt * 1000, state: a.state, silencedBy: a.silencedBy, inhibitedBy: a.inhibitedBy, generatorURL: a.generatorURL });

function silenceRow(state: SimState, s: ReturnType<typeof silences>[number]): AmSilenceRow {
  const ms = silenceMatchers(s);
  const st = silenceState(s, state.clock);
  return {
    id: s.id,
    state: st,
    matchers: ms.map(fmtMatcher),
    startsAt: s.startsAt,
    endsAt: s.endsAt,
    updatedAt: s.updatedAt,
    createdBy: s.createdBy,
    comment: s.comment,
    affected: st === 'expired' ? 0 : amAlertViews(state).filter((a) => matchesAll(ms, a.labels)).length,
  };
}

function page(state: SimState, data: Record<string, unknown>): HttpResult {
  const body = { app: 'alertmanager', title: 'Alertmanager', now: state.clock, version: ALERTMANAGER_BUILD.version, user: state.user, ...data };
  return { kind: 'response', res: { status: 200, body: JSON.stringify(body), headers: { 'Content-Type': PAGE_TYPE } } };
}
const redirect = (route: string): HttpResult => ({ kind: 'response', res: { status: 302, body: '', headers: { Location: `/#${route}` } } });

const SHELL = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Alertmanager</title></head>
<body><script src="script.js"></script></body></html>
`;

export function amPage(state: SimState, req: Request): HttpResult {
  const raw = req.headers?.[ROUTE_HEADER] ?? '';
  if (!raw) return redirect('/alerts');
  advanceAm(state);
  const [path, query = ''] = raw.split('?');
  const q = new URLSearchParams(query);
  const parts = path.split('/').filter(Boolean);
  if (parts[0] === 'alerts' || !parts.length) {
    const filter = q.get('filter') ?? '';
    const receiver = q.get('receiver') ?? '';
    const silenced = q.get('silenced') === 'true';
    const inhibited = q.get('inhibited') === 'true';
    const u = new URL('http://x/api/v2/alerts');
    let error: string | undefined;
    try {
      for (const m of parseMatchers(filter)) u.searchParams.append('filter', fmtMatcher(m));
    } catch (e) {
      error = (e as Error).message;
    }
    if (receiver) u.searchParams.set('receiver', receiver);
    u.searchParams.set('silenced', String(silenced));
    u.searchParams.set('inhibited', String(inhibited));
    const groups = error ? [] : alertGroups(state, listAlerts(state, u)).map((g) => ({ labels: g.labels, receiver: g.receiver, alerts: g.alerts.map(row) }));
    const receivers = (runningConfig(state)?.receivers ?? []).map((r) => r.name);
    return page(state, { page: 'alerts', filter, receiver, silenced, inhibited, receivers, groups, ...(error ? { error } : {}) });
  }
  if (parts[0] === 'silences') {
    if (!parts[1]) return page(state, { page: 'silences', silences: silences(state).map((s) => silenceRow(state, s)).sort((a, b) => (a.state === 'expired' ? b.endsAt - a.endsAt : a.endsAt - b.endsAt)) });
    if (parts[1] === 'new') {
      const from = q.get('from') ?? undefined;
      const old = from ? silences(state).find((s) => s.id === from) : undefined;
      let matchers: string[] = [];
      try {
        matchers = old ? silenceMatchers(old).map(fmtMatcher) : parseMatchers(q.get('filter') ?? '').map(fmtMatcher);
      } catch {
        matchers = [];
      }
      const hours = old ? Math.max(1, Math.round((old.endsAt - old.startsAt) / 3600_000)) : 2;
      return page(state, { page: 'silence-new', matchers, ...(from ? { from } : {}), comment: old?.comment ?? '', createdBy: old?.createdBy ?? '', duration: `${hours}h` });
    }
    const s = silences(state).find((x) => x.id === parts[1]);
    if (!s) return page(state, { page: 'not-found', what: `Silence ${parts[1]} not found` });
    const json = silenceJson(state, s);
    const ms = silenceMatchers(s);
    return page(state, { page: 'silence', silence: silenceRow(state, s), alerts: json.status.state === 'expired' ? [] : amAlertViews(state).filter((a) => matchesAll(ms, a.labels)).map(row) });
  }
  if (parts[0] === 'status') {
    const a = ensureAm(state)!;
    return page(state, {
      page: 'status',
      uptime: a.startedAt ?? state.clock,
      cluster: '01HQK8XZ2W1PQ7N9DXKT3Y6V4R',
      peers: [`${state.hostname === 'localhost' ? '127.0.0.1' : state.hostname}:9094`],
      versionInfo: { version: ALERTMANAGER_BUILD.version, revision: ALERTMANAGER_BUILD.revision, branch: 'HEAD', buildUser: 'root@opsipelago', buildDate: ALERTMANAGER_BUILD.date, goVersion: ALERTMANAGER_BUILD.go },
      config: configYaml(a.config ?? ''),
      ...(a.error ? { error: a.error } : {}),
    });
  }
  return page(state, { page: 'not-found', what: `#/${path}` });
}

export function wireAlertmanagerWeb(): void {
  const api = appHandlers.alertmanager;
  if (!api || (api as { web?: boolean }).web) return;
  appHandlers.alertmanager = Object.assign(
    (state: SimState, req: Request & { body?: string }) => {
      const path = new URL(req.key.replace(/^https?:\/\/[^/]+/, 'http://x')).pathname;
      if (path === '/' || path === '') {
        if (wantsPage(req.headers)) return amPage(state, req);
        return { kind: 'response', res: { status: 200, body: SHELL, headers: { 'Content-Type': 'text/html; charset=utf-8' } } } as HttpResult;
      }
      return api(state, req);
    },
    { web: true },
  );
  registerWebApp({ id: 'alertmanager', title: 'Alertmanager', icon: '🔔', homes: (state) => (amProcess(state) ? ['http://localhost:9093/#/alerts'] : []) });
}
