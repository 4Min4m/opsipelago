/**
 * Sending a notification: Grafana's default title and message templates, the webhook JSON payload, and the
 * integrations. Email goes out through the [smtp] settings of grafana.ini and lands in the workstation
 * user's mailbox (/var/mail/<user>); webhook, Slack, Discord, Teams and Google Chat POST over the
 * simulated network, so a wrong URL fails the way it would. Every attempt is recorded and logged.
 */
import { httpRequest, parseUrl } from '../../net';
import type { SimState } from '../../state';
import { Vfs } from '../../vfs/vfs';
import { glog } from '../config';
import type { AggGroup, AlertingState, AmAlert, Integration } from './types';
import { iso, sortedPairs } from './util';

export const rootUrl = (state: SimState) => `http://localhost:${state.grafana?.runtime?.port ?? 3000}/`;

const common = (maps: Record<string, string>[]) => {
  if (!maps.length) return {};
  return Object.fromEntries(Object.entries(maps[0]).filter(([k, v]) => maps.every((m) => m[k] === v)));
};

const silenceUrl = (root: string, labels: Record<string, string>) => `${root}alerting/silence/new?alertmanager=grafana&${sortedPairs(labels).map(([k, v]) => `matcher=${encodeURIComponent(`${k}=${v}`)}`).join('&')}&orgId=1`;

export interface Message {
  status: 'firing' | 'resolved';
  title: string;
  message: string;
  payload: Record<string, unknown>;
}

function alertJson(root: string, a: AmAlert, status: 'firing' | 'resolved') {
  return {
    status,
    labels: a.labels,
    annotations: a.annotations,
    startsAt: iso(a.startsAt),
    endsAt: a.endsAt !== undefined ? iso(a.endsAt) : '0001-01-01T00:00:00Z',
    generatorURL: `${root}alerting/grafana/${a.ruleUid}/view?orgId=1`,
    fingerprint: a.fingerprint,
    silenceURL: silenceUrl(root, a.labels),
    dashboardURL: '',
    panelURL: '',
    values: a.values,
    valueString: a.valueString,
  };
}

function textList(root: string, alerts: AmAlert[]): string {
  return alerts
    .map((a) => {
      const lines = [`Value: ${a.valueString || '[no value]'}`, 'Labels:', ...sortedPairs(a.labels).map(([k, v]) => ` - ${k} = ${v}`), 'Annotations:', ...sortedPairs(a.annotations).map(([k, v]) => ` - ${k} = ${v}`), `Source: ${root}alerting/grafana/${a.ruleUid}/view?orgId=1`, `Silence: ${silenceUrl(root, a.labels)}`];
      return '\n' + lines.join('\n') + '\n';
    })
    .join('');
}

/** default.title and default.message, as Grafana renders them. */
export function render(state: SimState, receiver: string, g: Pick<AggGroup, 'labels' | 'key'>, firing: AmAlert[], resolved: AmAlert[]): Message {
  const root = rootUrl(state);
  const status = firing.length ? 'firing' : 'resolved';
  const all = [...firing, ...resolved];
  const cl = common(all.map((a) => a.labels));
  const ca = common(all.map((a) => a.annotations));
  const groupVals = sortedPairs(g.labels).map(([, v]) => v);
  const extra = sortedPairs(cl).filter(([k]) => !(k in g.labels)).map(([, v]) => v);
  const title = `[${status.toUpperCase()}${status === 'firing' ? `:${firing.length}` : ''}] ${groupVals.join(' ')} ${extra.length ? `(${extra.join(' ')})` : ''}`;
  let message = '';
  if (firing.length) message += `**Firing**\n${textList(root, firing)}`;
  if (firing.length && resolved.length) message += '\n\n';
  if (resolved.length) message += `**Resolved**\n${textList(root, resolved)}`;
  const payload = {
    receiver,
    status,
    orgId: 1,
    alerts: [...firing.map((a) => alertJson(root, a, 'firing')), ...resolved.map((a) => alertJson(root, a, 'resolved'))],
    groupLabels: g.labels,
    commonLabels: cl,
    commonAnnotations: ca,
    externalURL: root,
    version: '1',
    groupKey: `{}:${sortedPairs(g.labels).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(', ').replace(/^/, '{').replace(/$/, '}')}`,
    truncatedAlerts: 0,
    title,
    state: status === 'firing' ? 'alerting' : 'ok',
    message,
  };
  return { status, title, message, payload };
}

// ------------------------------------------------------------------ mail

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n: number) => String(n).padStart(2, '0');

/** Append a message to the workstation user's mbox. */
export function mailTo(state: SimState, from: string, to: string, subject: string, body: string, at = state.clock): void {
  const d = new Date(at);
  const hms = `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}`;
  const addr = /<([^>]+)>/.exec(from)?.[1] ?? from;
  const text = `From ${addr} ${DAYS[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2, ' ')} ${hms} ${d.getUTCFullYear()}\nFrom: ${from}\nTo: ${to}\nSubject: ${subject}\nDate: ${DAYS[d.getUTCDay()]}, ${two(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} ${hms} +0000\nContent-Type: text/plain; charset=UTF-8\n\n${body.replace(/^From /gm, '>From ')}\n\n`;
  const user = state.user === 'root' ? 'root' : state.user;
  const path = `/var/mail/${user}`;
  const v = new Vfs(state.fs, { name: 'root', groups: ['root'] }, () => state.clock);
  v.mkdir('/var/mail', { parents: true });
  const prev = v.exists(path) ? v.readFile(path) : '';
  v.writeFile(path, prev + text);
  if (!prev && user !== 'root') {
    try {
      v.chown(path, user, 'mail');
    } catch {
      v.chown(path, user, user);
    }
    v.chmod(path, 0o600);
  }
}

// ------------------------------------------------------------------ integrations

const SIMULATED = ['email', 'webhook', 'slack', 'discord', 'teams', 'googlechat'];

/** POST (or PUT) JSON over the simulated network; Go's error text, or undefined on a 2xx/3xx answer. */
export function post(state: SimState, url: string, body: unknown, method = 'POST', headers: Record<string, string> = {}, ua = 'Grafana'): string | undefined {
  const req = parseUrl(url, method);
  if (!url || !req || !/^https?:\/\//.test(url)) return `${method === 'PUT' ? 'Put' : 'Post'} "${url}": unsupported protocol scheme ""`;
  req.headers = { 'content-type': 'application/json', 'user-agent': ua, ...headers };
  (req as typeof req & { body?: string }).body = JSON.stringify(body);
  const r = httpRequest(state, req as typeof req & { body?: string }, { silent: false });
  const verb = method === 'PUT' ? 'Put' : 'Post';
  const addr = `${['localhost', '127.0.0.1'].includes(req.host) ? '127.0.0.1' : req.host}:${req.port}`;
  if (r.kind === 'error') {
    if (r.code === 6) return `${verb} "${url}": dial tcp: lookup ${req.host} on 127.0.0.53:53: no such host`;
    if (r.code === 7) return `${verb} "${url}": dial tcp ${addr}: connect: connection refused`;
    if (r.code === 28) return `${verb} "${url}": dial tcp ${addr}: i/o timeout`;
    return `${verb} "${url}": ${r.message}`;
  }
  if (r.res.status >= 400) return `unexpected status code ${r.res.status}`;
  return undefined;
}

/** Deliver one message through one integration; the error text, or undefined when it went out. */
export function send(state: SimState, i: Integration, m: Message, at = state.clock): string | undefined {
  const s = i.settings as Record<string, string | undefined>;
  if (!SIMULATED.includes(i.type)) return `opsipelago: the ${i.type} integration is not simulated (email, webhook, Slack, Discord, Teams and Google Chat are)`;
  if (i.type === 'email') {
    const smtp = state.grafana?.runtime?.smtp;
    if (!smtp?.enabled) return "SMTP not configured, check your grafana.ini config file's [smtp] section";
    const host = smtp.host.split(':')[0];
    if (!host) return 'dial tcp: missing address';
    if (!['localhost', '127.0.0.1'].includes(host) && !parseUrl(`http://${host}`)) return `dial tcp: lookup ${host} on 127.0.0.53:53: no such host`;
    const to = String(s.addresses ?? '').split(/[;,\n]/).map((x) => x.trim()).filter(Boolean);
    if (!to.length) return 'could not find addresses in settings';
    const subject = s.subject ? String(s.subject) : m.title;
    const body = s.message ? String(s.message) : m.message;
    const from = `${smtp.fromName} <${smtp.fromAddress}>`;
    if (s.singleEmail) mailTo(state, from, to.join(', '), subject, body, at);
    else for (const addr of to) mailTo(state, from, addr, subject, body, at);
    return undefined;
  }
  if (!s.url) return i.type === 'slack' ? 'opsipelago: Slack with a bot token is not simulated - use an incoming webhook URL' : 'could not find url property in settings';
  if (i.type === 'webhook') {
    const headers: Record<string, string> = {};
    if (s.username) headers.authorization = `Basic ${btoa(`${s.username}:${s.password ?? ''}`)}`;
    if (s.authorization_credentials) headers.authorization = `${s.authorization_scheme || 'Bearer'} ${s.authorization_credentials}`;
    return post(state, s.url, m.payload, s.httpMethod === 'PUT' ? 'PUT' : 'POST', headers);
  }
  if (i.type === 'slack') return post(state, s.url, { channel: s.recipient, username: s.username || 'Grafana', attachments: [{ color: m.status === 'firing' ? '#D63232' : '#36a64f', title: m.title, text: m.message, footer: 'Grafana v11.3.0' }] });
  if (i.type === 'discord') return post(state, s.url, { content: s.message || m.title, embeds: [{ title: m.title, description: m.message }] });
  if (i.type === 'teams') return post(state, s.url, { type: 'message', attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', content: { type: 'AdaptiveCard', body: [{ type: 'TextBlock', text: m.title }, { type: 'TextBlock', text: m.message }] } }] });
  return post(state, s.url, { text: `${m.title}\n${m.message}` });
}

/** Notify a group's receiver through each of its integrations. */
/** Send a group's notification to every integration of the contact point; true when all of them got it. */
export function notifyGroup(state: SimState, al: AlertingState, g: AggGroup, receiver: string, firing: AmAlert[], resolved: AmAlert[], t: number): boolean {
  const cp = al.contactPoints.find((c) => c.name === receiver);
  const m = render(state, receiver, g, firing, resolved);
  const names = [...new Set([...firing, ...resolved].map((a) => a.labels.alertname ?? ''))];
  if (!cp) {
    glog(state, 'ngalert.notifier.alertmanager', 'error', 'Notify for alerts failed', `org=1 component=dispatcher num_alerts=${firing.length + resolved.length} err="receiver ${receiver} not found"`);
    return false;
  }
  let ok = true;
  const perType: Record<string, number> = {};
  for (const i of cp.integrations) {
    const idx = (perType[i.type] = (perType[i.type] ?? -1) + 1);
    if (!firing.length && i.disableResolveMessage) continue;
    // Dated when the Alertmanager sent it (alerts replayed from history are not all sent "now").
    const error = send(state, i, m, t);
    if (error) ok = false;
    al.status[i.uid] = { at: t, ...(error ? { error } : {}) };
    al.notifications.push({ time: t, receiver, integration: i.uid, type: i.type, status: m.status, title: m.title, alerts: firing.length + resolved.length, ok: !error, ...(error ? { error } : {}), alertnames: names });
    if (error) glog(state, 'ngalert.notifier.alertmanager', 'error', 'Notify for alerts failed', `org=1 component=dispatcher num_alerts=${firing.length + resolved.length} err=${JSON.stringify(`${receiver}/${i.type}[${idx}]: notify retry canceled due to unrecoverable error after 1 attempts: ${error}`)}`);
  }
  if (al.notifications.length > 300) al.notifications.splice(0, al.notifications.length - 300);
  return ok;
}
