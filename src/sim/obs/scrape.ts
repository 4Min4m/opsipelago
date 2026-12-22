/**
 * Live scrapes: a target in prometheus.yml that no metric model describes is scraped for real, over the
 * same HTTP stack as curl (a model server's /metrics, an exporter a learner started). Each scrape is kept
 * in `state.obs.scrapes`; a scrape's values hold until the next one, so queries see what Prometheus saw.
 * Scrapes happen when Prometheus is consulted (every query observes first), at most once per interval.
 */
import { parse as parseYaml } from 'yaml';
import { httpRequest, parseUrl } from '../net';
import type { SimState } from '../state';
import { Vfs } from '../vfs/vfs';
import type { LiveScrape } from './types';

export const PROM_CONFIG = '/etc/prometheus/prometheus.yml';
/** Scrapes kept per target (older ones are dropped; at 15 s that is about 2 hours of history). */
const KEEP = 500;

export function readPromConfig(state: SimState): string | null {
  try {
    return new Vfs(state.fs, { name: 'root', groups: ['root'] }).readFile(PROM_CONFIG);
  } catch {
    return null;
  }
}

export interface ConfigTarget {
  job: string;
  instance: string;
  labels: Record<string, string>;
  scrapeUrl: string;
  intervalSec: number;
}

interface ScrapeConfig {
  job_name?: string;
  scrape_interval?: string;
  metrics_path?: string;
  scheme?: string;
  static_configs?: { targets?: string[]; labels?: Record<string, string> }[];
}

function seconds(s: string): number {
  let total = 0;
  for (const m of s.matchAll(/(\d+(?:\.\d+)?)(ms|[smhdwy])/g)) total += Number(m[1]) * { ms: 0.001, s: 1, m: 60, h: 3600, d: 86400, w: 604800, y: 31536000 }[m[2] as 'ms']!;
  return total || 60;
}

const cache = new Map<string, ConfigTarget[] | string>();

/** Static targets of the configuration file, or its parse error. */
export function configTargets(text: string): ConfigTarget[] | string {
  const hit = cache.get(text);
  if (hit) return hit;
  let out: ConfigTarget[] | string;
  try {
    const cfg = (parseYaml(text) as { global?: { scrape_interval?: string }; scrape_configs?: ScrapeConfig[] } | null) ?? {};
    out = (cfg.scrape_configs ?? []).flatMap((sc) => {
      const job = sc.job_name ?? '';
      const intervalSec = seconds(sc.scrape_interval ?? cfg.global?.scrape_interval ?? '1m');
      return (sc.static_configs ?? []).flatMap((s) =>
        (s.targets ?? []).map((instance) => ({ job, instance, labels: { ...(s.labels ?? {}), instance, job }, scrapeUrl: `${sc.scheme ?? 'http'}://${instance}${sc.metrics_path ?? '/metrics'}`, intervalSec })),
      );
    });
  } catch (e) {
    out = (e as Error).message;
  }
  if (cache.size > 50) cache.clear();
  cache.set(text, out);
  return out;
}

const key = (t: { job: string; instance: string }) => `${t.job}|${t.instance}`;

/** A target is live when no metric model carries its instance (modelled targets keep their story). */
export function isLive(state: SimState, t: { job: string; instance: string }): boolean {
  if (t.job === 'prometheus') return false;
  return !(state.obs?.series ?? []).some((s) => s.labels?.instance === t.instance);
}

/**
 * Whether a live target's scrapes show: one on this machine always does (up or down); a remote one only
 * once it has answered (a name nothing serves stays "unknown", as lab targets without a model always did).
 */
export function shows(state: SimState, t: { job: string; instance: string }): boolean {
  if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:|$)/.test(t.instance)) return true;
  return !!state.obs?.scrapes?.[key(t)]?.some((s) => s.up);
}

function running(state: SimState): boolean {
  return state.processes.some((p) => /(^|\/)prometheus$/.test(p.command.split(/\s+/)[0]) && p.ports?.includes(9090));
}

/** Parse the Prometheus text exposition format. */
export function parseExposition(text: string): { labels: Record<string, string>; value: number }[] {
  const out: { labels: Record<string, string>; value: number }[] = [];
  for (const line of text.split('\n')) {
    const m = /^([a-zA-Z_:][\w:]*)(\{([^}]*)\})?\s+(\S+)/.exec(line.trim());
    if (!m || line.trim().startsWith('#')) continue;
    const labels: Record<string, string> = { __name__: m[1] };
    for (const l of (m[3] ?? '').matchAll(/(\w+)="((?:[^"\\]|\\.)*)"/g)) labels[l[1]] = l[2].replace(/\\(.)/g, '$1');
    const v = m[4] === '+Inf' ? Infinity : m[4] === '-Inf' ? -Infinity : Number(m[4]);
    out.push({ labels, value: v });
  }
  return out;
}

/** Scrape every live target that is due. Called before queries. */
export function scrapeLive(state: SimState): void {
  const obs = state.obs;
  if (!obs || !running(state)) return;
  const text = readPromConfig(state);
  if (text === null) return;
  const targets = configTargets(text);
  if (typeof targets === 'string') return;
  for (const t of targets) {
    if (!isLive(state, t)) continue;
    const log = ((obs.scrapes ??= {})[key(t)] ??= []);
    const last = log[log.length - 1];
    if (last && state.clock - last.at < t.intervalSec * 1000) continue;
    log.push(scrapeOnce(state, t));
    if (log.length > KEEP) log.splice(0, log.length - KEEP);
  }
}

function scrapeOnce(state: SimState, t: ConfigTarget): LiveScrape {
  const req = parseUrl(t.scrapeUrl);
  if (!req) return { at: state.clock, up: 0, error: `parse "${t.scrapeUrl}": invalid URL` };
  const r = httpRequest(state, req, { silent: true });
  if (r.kind === 'error') return { at: state.clock, up: 0, error: `Get "${t.scrapeUrl}": dial tcp ${t.instance}: connect: connection refused` };
  if (r.res.status !== 200) return { at: state.clock, up: 0, error: `server returned HTTP status ${r.res.status}` };
  return { at: state.clock, up: 1, text: r.res.body };
}

/** The live samples in force at time t (ms): the latest scrape of each live target at or before t. */
export function liveSamplesAt(state: SimState, t: number): { labels: Record<string, string>; value: number }[] {
  const obs = state.obs;
  if (!obs?.scrapes) return [];
  const text = readPromConfig(state);
  const targets = text === null ? [] : configTargets(text);
  const out: { labels: Record<string, string>; value: number }[] = [];
  for (const [k, log] of Object.entries(obs.scrapes)) {
    let s: LiveScrape | undefined;
    for (const e of log) if (e.at <= t) s = e;
    else break;
    if (!s) continue;
    const [job, instance] = [k.slice(0, k.indexOf('|')), k.slice(k.indexOf('|') + 1)];
    const target = typeof targets === 'string' ? undefined : targets.find((x) => x.job === job && x.instance === instance);
    // A target removed from the configuration goes stale.
    if (typeof targets !== 'string' && !target) continue;
    if (!shows(state, { job, instance })) continue;
    const labels = target?.labels ?? { instance, job };
    out.push({ labels: { __name__: 'up', ...labels }, value: s.up });
    if (s.up && s.text) for (const x of parseExposition(s.text)) out.push({ labels: { ...x.labels, ...labels }, value: x.value });
  }
  return out;
}

/** The last scrape of a target (for the targets page). */
export function lastScrape(state: SimState, t: { job: string; instance: string }): LiveScrape | undefined {
  const log = state.obs?.scrapes?.[key(t)];
  return log?.[log.length - 1];
}
