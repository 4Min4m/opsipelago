/**
 * Alertmanager's engine. Prometheus evaluates its alerting rules every 15 s and sends the firing alerts (when
 * prometheus.yml's `alerting` points here); Alertmanager routes each one through the routing tree into
 * aggregation groups, waits `group_wait`, then flushes every `group_interval`: silenced and inhibited alerts are
 * left out, a notification goes out when the firing set grew, when something resolved (integrations with
 * `send_resolved`) or after `repeat_interval`. Email goes through the smarthost (the machine's own MTA on port 25
 * delivers to /var/mail), webhooks POST the version-4 payload over the simulated network. The engine catches up
 * lazily: on every tick and before every API call, amtool command and check.
 */
import type { SimState } from '../../state';
import { Vfs } from '../../vfs/vfs';
import { fingerprint, uuidFor } from '../../grafana/alerting/util';
import { mailTo, post } from '../../grafana/alerting/notify';
import { ALERTMANAGER_BUILD } from '../buildinfo';
import { activeAlerts, amProcess, ensureLoaded, promProcess, ruleMatchesAt } from '../prometheus';
import type { AmAlertRec, AmGroup, AmNotification, AmSilence, AmState } from '../types';
import { AM_CONFIG, ConfigError, groupLabels, matchesAll, parseConfig, routesFor, ROUTE_DEFAULTS, type AmConfig, type EffRoute, type Matcher } from './config';

const STEP = 15;
const root = (s: SimState) => new Vfs(s.fs, { name: 'root', groups: ['root'] }, () => s.clock);
const sec = (s: SimState) => Math.floor(s.clock / 1000);
export const iso = (s: number) => new Date(s * 1000).toISOString().replace(/\.000Z$/, 'Z');
const ts = (ms: number) => new Date(ms).toISOString();

export function amState(state: SimState): AmState | undefined {
  if (!state.obs) return undefined;
  return (state.obs.am ??= { pending: {}, alerts: {}, groups: [], nflog: {}, sent: [] });
}

// ------------------------------------------------------------------ configuration

const cache = new Map<string, AmConfig | string>();
/** Parse (cached by text): the config, or the error text. */
export function tryConfig(text: string): AmConfig | string {
  let c = cache.get(text);
  if (c === undefined) {
    try {
      c = parseConfig(text);
    } catch (e) {
      if (!(e instanceof ConfigError) && !(e instanceof Error)) throw e;
      c = (e as Error).message;
    }
    if (cache.size > 50) cache.clear();
    cache.set(text, c);
  }
  return c;
}

/** The file the process was started with (`--config.file`). */
export function configPath(state: SimState): string {
  const cmd = amProcess(state)?.command ?? '';
  return /--config\.file[= ](\S+)/.exec(cmd)?.[1] ?? AM_CONFIG;
}
const readFile = (state: SimState, path: string): string | null => {
  try {
    return root(state).readFile(path);
  } catch {
    return null;
  }
};

const logLine = (state: SimState, caller: string, level: string, rest: string) => `ts=${ts(state.clock)} caller=${caller} level=${level} ${rest}`;
export function journal(state: SimState, message: string, priority = 6): void {
  const p = amProcess(state);
  state.systemd?.journal.push({ time: state.clock, ident: 'alertmanager', pid: p?.pid ?? 0, unit: p?.unit ?? 'alertmanager.service', message, priority });
}

/** Load the file at start or reload: log lines; on an error the previous config stays. */
export function loadConfig(state: SimState, path = configPath(state)): { lines: { msg: string; prio: number }[]; error?: string } {
  const lines = [{ msg: logLine(state, 'coordinator.go:113', 'info', `component=configuration msg="Loading configuration file" file=${path}`), prio: 6 }];
  const text = readFile(state, path);
  const c = text === null ? `open ${path}: no such file or directory` : tryConfig(text);
  if (typeof c === 'string') {
    lines.push({ msg: logLine(state, 'coordinator.go:118', 'error', `component=configuration msg="Loading configuration file failed" file=${path} err=${JSON.stringify(c)}`), prio: 3 });
    return { lines, error: c };
  }
  lines.push({ msg: logLine(state, 'coordinator.go:126', 'info', `component=configuration msg="Completed loading of configuration file" file=${path}`), prio: 6 });
  return { lines };
}

/** Make the engine follow the running process: a new process starts empty (silences and the nflog stay). */
export function ensureAm(state: SimState): AmState | undefined {
  const proc = amProcess(state);
  const a = amState(state);
  if (!proc || !a) return undefined;
  if (a.pid !== proc.pid) {
    const text = readFile(state, configPath(state)) ?? '';
    a.pid = proc.pid;
    a.config = text;
    a.loadedAt = state.clock;
    a.startedAt = state.clock;
    a.error = undefined;
    a.alerts = {};
    a.groups = [];
    a.pending = {};
    a.evalAt = undefined;
  }
  return a;
}

export function runningConfig(state: SimState): AmConfig | undefined {
  const a = ensureAm(state);
  if (!a) return undefined;
  const c = tryConfig(a.config ?? '');
  return typeof c === 'string' ? undefined : c;
}

/** SIGHUP or POST /-/reload. */
export function reloadAm(state: SimState): { lines: { msg: string; prio: number }[]; error?: string } {
  const a = ensureAm(state);
  if (!a) return { lines: [] };
  advanceAm(state);
  const r = loadConfig(state);
  if (r.error) {
    a.error = r.error;
    return r;
  }
  a.config = readFile(state, configPath(state)) ?? '';
  a.loadedAt = state.clock;
  a.error = undefined;
  // The dispatcher is rebuilt: groups start again under the new tree (the notification log remembers what went out).
  a.groups = [];
  const t = sec(state);
  const c = runningConfig(state);
  if (c) for (const al of Object.values(a.alerts)) if (al.endsAt === undefined) route(a, c, al, t);
  return r;
}

// ------------------------------------------------------------------ silences and inhibition

type LegacySilence = { id: string; matchers: Record<string, string>; comment: string; createdBy: string; endsAt: number; expired?: boolean };

/** The silences, upgrading ones saved before step 183 (matchers as a record, `~` for a regex). */
export function silences(state: SimState): AmSilence[] {
  const list = state.obs?.silences ?? [];
  for (const [i, s] of list.entries()) {
    if (!Array.isArray(s.matchers)) {
      const old = s as unknown as LegacySilence;
      list[i] = {
        id: old.id,
        matchers: Object.entries(old.matchers).map(([name, v]) => ({ name, value: v.startsWith('~') ? v.slice(1) : v, isRegex: v.startsWith('~'), isEqual: true })),
        startsAt: old.endsAt - 3600_000,
        endsAt: old.expired ? Math.min(old.endsAt, state.clock) : old.endsAt,
        updatedAt: state.clock,
        createdBy: old.createdBy,
        comment: old.comment,
      };
    }
  }
  return list;
}

export const silenceMatchers = (s: AmSilence): Matcher[] => s.matchers.map((m) => [m.name, m.isEqual === false ? (m.isRegex ? '!~' : '!=') : m.isRegex ? '=~' : '=', m.value]);
export function silenceState(s: AmSilence, ms: number): 'active' | 'pending' | 'expired' {
  if (s.endsAt <= ms) return 'expired';
  return s.startsAt > ms ? 'pending' : 'active';
}

export function silencedBy(state: SimState, labels: Record<string, string>, t: number): string[] {
  return silences(state)
    .filter((s) => silenceState(s, t * 1000) === 'active' && matchesAll(silenceMatchers(s), labels))
    .map((s) => s.id);
}

const firingAt = (al: AmAlertRec, t: number) => al.endsAt === undefined || al.endsAt > t;

export function inhibitedBy(a: AmState, c: AmConfig | undefined, al: AmAlertRec, t: number): string[] {
  if (!c) return [];
  const out = new Set<string>();
  for (const r of c.inhibit) {
    if (!matchesAll(r.target, al.labels)) continue;
    const both = matchesAll(r.source, al.labels);
    for (const s of Object.values(a.alerts)) {
      if (s.fp === al.fp || !firingAt(s, t) || !matchesAll(r.source, s.labels)) continue;
      if (both && matchesAll(r.target, s.labels)) continue;
      if (r.equal.every((l) => (s.labels[l] ?? '') === (al.labels[l] ?? ''))) out.add(s.fp);
    }
  }
  return [...out];
}

// ------------------------------------------------------------------ alerts in

/** Does Prometheus (as it last loaded prometheus.yml) send alerts to this Alertmanager? */
export function promSendsHere(state: SimState): boolean {
  ensureLoaded(state);
  const targets = state.obs?.loaded?.alertmanagers ?? [];
  const self = new RegExp(`^(localhost|127\\.0\\.0\\.1|${state.hostname.replace(/\./g, '\\.')}):9093$`);
  return targets.some((x) => self.test(x));
}

export const groupKeyOf = (r: EffRoute, labels: Record<string, string>) =>
  `${r.key}:{${Object.entries(labels)
    .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
    .join(', ')}}`;

function route(a: AmState, c: AmConfig, al: AmAlertRec, t: number): void {
  for (const r of routesFor(c, al.labels)) {
    const labels = groupLabels(r.groupBy, al.labels);
    const key = groupKeyOf(r, labels);
    let g = a.groups.find((x) => x.key === key && x.receiver === r.receiver);
    if (!g) {
      g = { key, routePath: r.path, receiver: r.receiver, labels, fps: [], next: t + r.groupWait };
      a.groups.push(g);
    }
    if (!g.fps.includes(al.fp)) g.fps.push(al.fp);
  }
}

/** Receive one alert (from Prometheus or the API) at `t`. */
export function receive(a: AmState, c: AmConfig | undefined, labels: Record<string, string>, annotations: Record<string, string>, t: number, opts: { rule?: string; startsAt?: number; endsAt?: number; expiresAt?: number; generatorURL?: string } = {}): AmAlertRec {
  const fp = fingerprint(labels);
  const prev = a.alerts[fp];
  const resolvedBefore = !prev || (prev.endsAt !== undefined && prev.endsAt <= t);
  const al: AmAlertRec = resolvedBefore
    ? { fp, labels, annotations, startsAt: opts.startsAt ?? t, seenAt: t, generatorURL: opts.generatorURL ?? '', ...(opts.rule ? { rule: opts.rule } : {}) }
    : { ...prev, annotations, seenAt: t };
  if (opts.endsAt !== undefined) al.endsAt = opts.endsAt;
  else delete al.endsAt;
  if (opts.expiresAt !== undefined) al.expiresAt = opts.expiresAt;
  a.alerts[fp] = al;
  if (c && (resolvedBefore || !a.groups.some((g) => g.fps.includes(fp))) && (al.endsAt === undefined || al.endsAt > t)) route(a, c, al, t);
  return al;
}

// ------------------------------------------------------------------ notifications out

const sortedPairs = (l: Record<string, string>) => Object.keys(l).sort().map((k) => [k, l[k]] as [string, string]);
const common = (maps: Record<string, string>[]) => (maps.length ? Object.fromEntries(Object.entries(maps[0]).filter(([k, v]) => maps.every((m) => m[k] === v))) : {});

function alertJson(al: AmAlertRec, t: number) {
  const resolved = !firingAt(al, t);
  return { status: resolved ? 'resolved' : 'firing', labels: al.labels, annotations: al.annotations, startsAt: iso(al.startsAt), endsAt: resolved ? iso(al.endsAt!) : '0001-01-01T00:00:00Z', generatorURL: al.generatorURL, fingerprint: al.fp };
}

export const externalUrl = (state: SimState) => `http://${state.hostname}:9093`;

/** The email subject Alertmanager's default template renders. */
export function emailSubject(g: Pick<AmGroup, 'labels'>, alerts: AmAlertRec[], t: number): string {
  const firing = alerts.filter((x) => firingAt(x, t)).length;
  const status = firing ? `FIRING:${firing}` : 'RESOLVED';
  const cl = common(alerts.map((x) => x.labels));
  const rest = sortedPairs(cl).filter(([k]) => !(k in g.labels));
  return `[${status}] ${sortedPairs(g.labels)
    .map(([, v]) => v)
    .join(' ')}${rest.length ? ` (${rest.map(([, v]) => v).join(' ')})` : ''}`;
}

function emailBody(state: SimState, receiver: string, g: AmGroup, alerts: AmAlertRec[], t: number): string {
  const firing = alerts.filter((x) => firingAt(x, t));
  const resolved = alerts.filter((x) => !firingAt(x, t));
  const block = (list: AmAlertRec[]) =>
    list.map((x) => ['Labels', ...sortedPairs(x.labels).map(([k, v]) => `${k} = ${v}`), 'Annotations', ...sortedPairs(x.annotations).map(([k, v]) => `${k} = ${v}`), `Source: ${x.generatorURL}`, ''].join('\n')).join('\n');
  return [
    `${alerts.length} alert${alerts.length === 1 ? '' : 's'} for ${sortedPairs(g.labels)
      .map(([k, v]) => `${k}=${v}`)
      .join(' ')}`,
    '',
    `View in Alertmanager: ${externalUrl(state)}/#/alerts?receiver=${encodeURIComponent(receiver)}`,
    '',
    ...(firing.length ? [`[${firing.length}] Firing`, block(firing)] : []),
    ...(resolved.length ? [`[${resolved.length}] Resolved`, block(resolved)] : []),
  ].join('\n');
}

const LOCAL_MTA = (state: SimState, host: string) => ['localhost', '127.0.0.1', state.hostname].includes(host);

function sendEmail(state: SimState, e: { to: string; from?: string; smarthost?: string; requireTls?: boolean }, subject: string, body: string, t: number): string | undefined {
  const [host, port] = (e.smarthost ?? '').split(':');
  if (LOCAL_MTA(state, host) && port === '25') {
    if (e.requireTls) return `require_tls: true (default), but "${e.smarthost}" does not advertise the STARTTLS extension`;
    mailTo(state, e.from ?? `alertmanager@${state.hostname}`, e.to, subject, body, t * 1000);
    return undefined;
  }
  if (LOCAL_MTA(state, host)) return `establish connection to server: dial tcp 127.0.0.1:${port}: connect: connection refused`;
  return `establish connection to server: dial tcp: lookup ${host} on 127.0.0.53:53: no such host`;
}

function flush(state: SimState, a: AmState, c: AmConfig, g: AmGroup, eff: EffRoute, t: number): void {
  const alerts = g.fps.map((fp) => a.alerts[fp]).filter((x): x is AmAlertRec => !!x);
  const muted = (x: AmAlertRec) => silencedBy(state, x.labels, t).length > 0 || inhibitedBy(a, c, x, t).length > 0;
  const firing = alerts.filter((x) => firingAt(x, t) && !muted(x));
  const nk = `${g.key}|${g.receiver}`;
  const last = a.nflog[nk];
  const lastFiring = last?.firing ?? [];
  const fps = firing.map((x) => x.fp).sort();
  const resolved = alerts.filter((x) => !firingAt(x, t) && lastFiring.includes(x.fp));
  const grew = fps.some((fp) => !lastFiring.includes(fp));
  const repeat = fps.length > 0 && !!last && t - last.at >= eff.repeatInterval;
  const rc = c.receivers.find((r) => r.name === g.receiver);
  let notified = false;
  const record = (integration: string, list: AmAlertRec[], error?: string) => {
    const n: AmNotification = { at: t, receiver: g.receiver, integration, status: list.some((x) => firingAt(x, t)) ? 'firing' : 'resolved', groupKey: g.key, alerts: list.map((x) => ({ labels: x.labels, status: firingAt(x, t) ? 'firing' : 'resolved' })), ...(error ? { error } : {}) };
    a.sent.push(n);
    if (a.sent.length > 200) a.sent.splice(0, a.sent.length - 200);
    if (error) journal(state, logLine(state, 'dispatch.go:353', 'error', `component=dispatcher msg="Notify for alerts failed" num_alerts=${list.length} err=${JSON.stringify(`${g.receiver}/${integration}: ${error}`)}`), 3);
  };
  const due = (sendResolved: boolean) => grew || repeat || (sendResolved && resolved.length > 0);
  const payloadAlerts = (sendResolved: boolean) => [...firing, ...(sendResolved ? resolved : [])];
  if (rc) {
    rc.email.forEach((e, i) => {
      if (!due(e.sendResolved) || !fps.length && !e.sendResolved) return;
      const list = payloadAlerts(e.sendResolved);
      if (!list.length) return;
      const err = sendEmail(state, e, emailSubject(g, list, t), emailBody(state, g.receiver, g, list, t), t);
      record(`email[${i}]`, list, err && `notify retry canceled after 16 attempts: ${err}`);
      notified = true;
    });
    rc.webhook.forEach((w, i) => {
      if (!due(w.sendResolved)) return;
      const list = payloadAlerts(w.sendResolved);
      if (!list.length) return;
      const sent = w.maxAlerts > 0 ? list.slice(0, w.maxAlerts) : list;
      const payload = {
        receiver: g.receiver,
        status: firing.length ? 'firing' : 'resolved',
        alerts: sent.map((x) => alertJson(x, t)),
        groupLabels: g.labels,
        commonLabels: common(list.map((x) => x.labels)),
        commonAnnotations: common(list.map((x) => x.annotations)),
        externalURL: externalUrl(state),
        version: '4',
        groupKey: g.key,
        truncatedAlerts: list.length - sent.length,
      };
      const raw = post(state, w.url, payload, 'POST', {}, `Alertmanager/${ALERTMANAGER_BUILD.version}`);
      const err = raw?.split(w.url).join('<redacted>');
      record(`webhook[${i}]`, list, err && (/^unexpected status code 4/.test(err) ? `notify retry canceled due to unrecoverable error after 1 attempts: ${err}` : `notify retry canceled after 16 attempts: ${err}`));
      notified = true;
    });
    rc.other.forEach((kind, i) => {
      if (!due(false)) return;
      record(`${kind}[${i}]`, firing, `opsipelago: ${kind} notifications are not simulated (email and webhook are)`);
      notified = true;
    });
  }
  if (notified || fps.join() !== lastFiring.join()) a.nflog[nk] = { at: notified ? t : (last?.at ?? t), firing: fps };
  // Resolved alerts leave the group once it has flushed.
  g.fps = g.fps.filter((fp) => a.alerts[fp] && firingAt(a.alerts[fp], t));
}

/** Group timings live on the route; look them up by the route's index path. */
function timings(c: AmConfig, path: string): EffRoute | undefined {
  let r = c.route;
  let eff = routesFor({ ...c, route: { ...c.route, routes: [] } }, {})[0];
  if (!path) return eff;
  for (const i of path.split('.')) {
    r = r.routes[Number(i)];
    if (!r) return undefined;
    eff = {
      ...eff,
      receiver: r.receiver ?? eff.receiver,
      groupBy: r.groupBy ?? eff.groupBy,
      groupWait: r.groupWait ?? eff.groupWait,
      groupInterval: r.groupInterval ?? eff.groupInterval,
      repeatInterval: r.repeatInterval ?? eff.repeatInterval,
    };
  }
  return eff;
}

// ------------------------------------------------------------------ the clock

/** Catch up from the last evaluation to now. */
export function advanceAm(state: SimState): void {
  const a = ensureAm(state);
  if (!a) return;
  const c = runningConfig(state);
  const now = sec(state);
  // Prometheus evaluates (and resends) every 15 s: nothing new happens in between.
  if (a.evalAt !== undefined && now - a.evalAt < STEP) return;
  const sends = !!promProcess(state) && promSendsHere(state);
  let t: number;
  if (a.evalAt === undefined) {
    t = now;
    // Alerts that were already firing when Alertmanager first looks: Prometheus knows since when.
    if (sends) for (const x of activeAlerts(state, now)) a.pending[pendingKey(x.labels)] = x.activeAt;
  } else t = a.evalAt + STEP;
  const gap = now - t;
  const step = gap > 2000 * STEP ? Math.ceil(gap / 2000) : STEP;
  if (gap > 14 * 86400) t = now - 14 * 86400;
  for (; t <= now; t += step) {
    stepAt(state, a, c, t, sends);
    a.evalAt = t;
  }
}

/** Key of a rule series by its alert labels (the rule's own key includes the expression). */
const pendingKey = (labels: Record<string, string>) => `L|${JSON.stringify(Object.entries(labels).sort())}`;

function stepAt(state: SimState, a: AmState, c: AmConfig | undefined, t: number, sends: boolean): void {
  if (sends) {
    const matches = ruleMatchesAt(state, t);
    const next: Record<string, number> = {};
    const firing = new Set<string>();
    for (const m of matches) {
      const k = pendingKey(m.labels);
      const since = a.pending[k] ?? t;
      next[k] = since;
      if (t - since >= m.forSec) {
        const al = receive(a, c, m.labels, m.annotations, t, { rule: m.key, startsAt: Math.max(since, Math.min(t, since + m.forSec)), generatorURL: `http://${state.hostname}:9090/graph?g0.expr=${encodeURIComponent(m.name)}&g0.tab=1` });
        firing.add(al.fp);
      }
    }
    a.pending = next;
    for (const al of Object.values(a.alerts)) if (al.rule && firingAt(al, t) && !firing.has(al.fp)) al.endsAt = t;
  } else {
    // Prometheus stopped sending: its last alerts resolve 4 minutes after it last sent them.
    for (const al of Object.values(a.alerts)) if (al.rule && al.endsAt === undefined && t >= al.seenAt + 240) al.endsAt = al.seenAt + 240;
  }
  for (const al of Object.values(a.alerts)) if (al.expiresAt !== undefined && al.endsAt === undefined && t >= al.expiresAt) al.endsAt = al.expiresAt;
  if (c) {
    for (const g of a.groups) {
      if (g.next > t) continue;
      const eff = timings(c, g.routePath) ?? { ...ROUTE_DEFAULTS, key: '', path: g.routePath, receiver: g.receiver, groupBy: [], continue: false, matchers: [] };
      flush(state, a, c, g, eff, t);
      g.next = t + eff.groupInterval;
    }
  }
  a.groups = a.groups.filter((g) => g.fps.length);
  // Forget alerts resolved a while ago that no group holds any more.
  for (const [fp, al] of Object.entries(a.alerts)) if (al.endsAt !== undefined && al.endsAt < t - 900 && !a.groups.some((g) => g.fps.includes(fp))) delete a.alerts[fp];
}

// ------------------------------------------------------------------ views used by the API, amtool, checks

export interface AlertView extends AmAlertRec {
  state: 'active' | 'suppressed';
  silencedBy: string[];
  inhibitedBy: string[];
  receivers: string[];
}

/** The alerts Alertmanager holds now (firing ones), with their status. */
export function amAlertViews(state: SimState): AlertView[] {
  advanceAm(state);
  const a = ensureAm(state);
  if (!a) return [];
  const c = runningConfig(state);
  const t = sec(state);
  return Object.values(a.alerts)
    .filter((x) => firingAt(x, t))
    .map((x) => {
      const s = silencedBy(state, x.labels, t);
      const i = inhibitedBy(a, c, x, t);
      return { ...x, silencedBy: s, inhibitedBy: i, state: s.length || i.length ? ('suppressed' as const) : ('active' as const), receivers: c ? [...new Set(routesFor(c, x.labels).map((r) => r.receiver))] : [] };
    })
    .sort((p, q) => p.startsAt - q.startsAt || p.fp.localeCompare(q.fp));
}

/** Add or update a silence. An active silence whose matchers stay the same is updated in place; otherwise the old one expires. */
export function putSilence(state: SimState, s: Omit<AmSilence, 'id' | 'updatedAt'> & { id?: string }): string {
  const list = silences(state);
  const now = state.clock;
  const old = s.id ? list.find((x) => x.id === s.id) : undefined;
  const same = old && JSON.stringify(old.matchers) === JSON.stringify(s.matchers) && silenceState(old, now) !== 'expired';
  if (old && same) {
    Object.assign(old, { endsAt: s.endsAt, comment: s.comment, createdBy: s.createdBy, updatedAt: now, ...(silenceState(old, now) === 'pending' ? { startsAt: s.startsAt } : {}) });
    return old.id;
  }
  if (old && silenceState(old, now) !== 'expired') expireSilence(state, old.id);
  const id = uuidFor(`silence:${now}:${list.length}:${JSON.stringify(s.matchers)}`);
  list.push({ id, matchers: s.matchers, startsAt: Math.max(s.startsAt, now), endsAt: s.endsAt, updatedAt: now, createdBy: s.createdBy, comment: s.comment });
  return id;
}

export function expireSilence(state: SimState, id: string): 'ok' | 'not found' | 'expired' {
  const s = silences(state).find((x) => x.id === id);
  if (!s) return 'not found';
  if (silenceState(s, state.clock) === 'expired') return 'expired';
  if (silenceState(s, state.clock) === 'pending') s.startsAt = state.clock;
  s.endsAt = state.clock;
  s.updatedAt = state.clock;
  return 'ok';
}

/** Validation of a new silence (the API's and amtool's messages). */
export function silenceProblem(state: SimState, s: { matchers: { name: string; value: string; isRegex: boolean; isEqual: boolean }[]; startsAt: number; endsAt: number }): string | undefined {
  if (!s.matchers.length) return 'at least one matcher required';
  for (const [i, m] of s.matchers.entries()) {
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(m.name)) return `invalid label matcher ${i}: invalid label name "${m.name}"`;
    if (m.isRegex) {
      try {
        new RegExp(`^(?:${m.value})$`);
      } catch {
        return `invalid label matcher ${i}: error parsing regexp: invalid regular expression: \`${m.value}\``;
      }
    }
  }
  if (s.matchers.every((m) => matchesAll([[m.name, m.isEqual === false ? (m.isRegex ? '!~' : '!=') : m.isRegex ? '=~' : '=', m.value]], {}))) return 'at least one matcher must not match the empty string';
  if (s.endsAt <= state.clock) return 'end time must not be in the past';
  if (s.endsAt <= s.startsAt) return 'start time must be before end time';
  return undefined;
}

export const AM_UPTIME = (state: SimState) => ensureAm(state)?.startedAt;
export { firingAt };
