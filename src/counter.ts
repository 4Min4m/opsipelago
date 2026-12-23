/**
 * Anonymous usage counting with GoatCounter (step 134, decision D5): our own small sender to GoatCounter's documented
 * `/count` endpoint, no third-party script. Page views (reduced to the kind of page and the lesson) and a fixed list
 * of events (`EVENTS`). No cookies, no personal data, nothing typed. Off in development, when Do Not Track or Global
 * Privacy Control is on, and when the learner opts out (Privacy page, Profile → Settings): an opt-out applies at once.
 * The query parameters are GoatCounter's (`p` path or event name, `t` title, `r` referrer, `e` event, `q` query for
 * campaigns, `b` bot flag, `rnd` cache buster): https://www.goatcounter.com/help/pixel. Docs: docs/ops/analytics.md.
 */
import { COUNTER_URL } from './config/site';
import { ROUTE_EVENT } from './ui/router';

/** The path counted for a page: `/lessons/linux-basics/2` → `/lessons/linux-basics` (one entry per lesson, project, exam). */
export function countPath(pathname: string): string {
  const parts = pathname.split('/').filter(Boolean);
  if (['lessons', 'review', 'exams', 'projects', 'exam-sims', 'bosses', 'paths', 'sandbox', 'achievements'].includes(parts[0])) return `/${parts.slice(0, 2).join('/')}`;
  return `/${parts[0] ?? ''}`;
}

/** Whether counting is allowed for this visitor. */
export function countingAllowed(env: { prod: boolean; url: string; optedOut: boolean; dnt: boolean }): boolean {
  return env.prod && !!env.url && !env.optedOut && !env.dnt;
}

import type { EventName } from './counterEvents';

export type { EventName };


/** The counted name of an event: `exam-started:cka`. A parameter that is not a plain id is left out. */
export function eventPath(name: EventName, param?: string): string {
  return param && /^[a-z0-9][a-z0-9-]{0,63}$/.test(param) ? `${name}:${param}` : name;
}

const CAMPAIGN = /^(utm_[a-z]+|campaign|ref|src|source)$/i;

/** Only GoatCounter's campaign parameters of the address, never anything else in it. */
export function campaignQuery(search: string): string {
  const keep = new URLSearchParams();
  for (const [k, v] of new URLSearchParams(search)) if (/^(utm_campaign|campaign|utm_source|ref|src|source)$/i.test(k)) keep.append(k, v);
  const q = keep.toString();
  return q ? `?${q}` : '';
}

/** The address's query without the campaign tags (`''` when nothing is left). */
export function withoutCampaign(search: string): string {
  const keep = new URLSearchParams(search);
  for (const k of [...keep.keys()]) if (CAMPAIGN.test(k)) keep.delete(k);
  const q = keep.toString();
  return q ? `?${q}` : '';
}

/** The referring site's address without its path (another site only; nothing for our own pages). */
export function referrerOrigin(referrer: string, own: string): string {
  try {
    const u = new URL(referrer);
    return u.origin === own || !/^https?:$/.test(u.protocol) ? '' : u.origin;
  } catch {
    return '';
  }
}

/** The `/count` URL of one hit. */
export function hitUrl(endpoint: string, hit: { p: string; t?: string; r?: string; e?: boolean; q?: string; b?: number }, rnd: string): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(hit)) if (v !== undefined && v !== '' && v !== false && v !== 0) params.set(k, String(v));
  params.set('rnd', rnd);
  return `${endpoint}?${params}`;
}

let allowed: () => boolean = () => false;

function send(hit: Parameters<typeof hitUrl>[1]): void {
  if (!allowed()) return;
  // GoatCounter's own bot check: a WebDriver-driven browser is flagged (153), and dropped on its side.
  const url = hitUrl(COUNTER_URL, { ...hit, b: navigator.webdriver ? 153 : undefined }, Math.random().toString(36).slice(2, 7));
  if (!navigator.sendBeacon?.(url)) void fetch(url, { method: 'GET', mode: 'no-cors', keepalive: true, credentials: 'omit' }).catch(() => undefined);
}

/**
 * Start counting (once, from main.tsx). `optedOut` is read before every hit, so switching the counter off in the
 * settings stops it at once.
 */
export function startCounter(optedOut: () => boolean): void {
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
  const dnt = nav.doNotTrack === '1' || nav.globalPrivacyControl === true;
  allowed = () => countingAllowed({ prod: import.meta.env.PROD, url: COUNTER_URL, optedOut: optedOut(), dnt });
  let last = '';
  let first = true;
  const page = () => {
    const path = countPath(location.pathname);
    if (path === last) return;
    last = path;
    // The referrer and the campaign belong to the visit's first page only.
    send({ p: path, t: document.title, ...(first ? { r: referrerOrigin(document.referrer, location.origin), q: campaignQuery(location.search) } : {}) });
    first = false;
  };
  page();
  // Read once, the tags leave the address bar (counted or not), so a bookmark or a copied link does not carry them on.
  if (campaignQuery(location.search)) history.replaceState(history.state, '', location.pathname + withoutCampaign(location.search) + location.hash);
  window.addEventListener('popstate', page);
  window.addEventListener(ROUTE_EVENT, page);
}

/**
 * Count an event (no-op when counting is off). The titles are a chunk of their own, fetched only when counting is
 * on, so the first load does not carry them.
 */
export function countEvent(name: EventName, param?: string): void {
  if (!allowed()) return;
  void import('./counterEvents').then(
    (m) => send({ p: eventPath(name, param), t: m.EVENTS[name].title, e: true }),
    () => undefined,
  );
}
